import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compactionPolicyOf,
  normalizeCompactionKeepTurns,
  normalizeCompactionThreshold,
} from '../lib/compaction-policy.mjs';
import { transformStudioCompaction } from '../runtime/studio-compaction.mjs';

test('compaction policy normalizes allowed thresholds and turn counts', () => {
  assert.deepEqual(compactionPolicyOf({}), { thresholdPercent: 80, keepRecentTurns: 2 });
  assert.deepEqual(
    compactionPolicyOf({ compactionThresholdPercent: 70, compactionKeepRecentTurns: 0 }),
    { thresholdPercent: 70, keepRecentTurns: 0 },
  );
  assert.equal(normalizeCompactionThreshold(90), 90);
  assert.equal(normalizeCompactionThreshold(75), 80);
  assert.equal(normalizeCompactionKeepTurns(3), 3);
  assert.equal(normalizeCompactionKeepTurns(4), 2);
});

test('compaction adapter applies percentage thresholds and turn-based cut points', async (t) => {
  const sample = `var COMPACT_SKILL_NAME = "compact";
function shouldCompact(contextTokens, contextWindow, settings) {
  if (!settings.enabled)
    return false;
  if (contextWindow <= 0)
    return false;
  return contextTokens > contextWindow - settings.reserveTokens;
}
function findCutPoint(entries, startIndex, endIndex, keepRecentTokens) {
  return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
}
function prepareCompaction(pathEntries, settings) {
  const boundaryStart = 0;
  const boundaryEnd = pathEntries.length;
  const cutPoint = findCutPoint(pathEntries, boundaryStart, boundaryEnd, settings.keepRecentTokens);
  const firstKeptEntry = pathEntries[cutPoint.firstKeptEntryIndex];
  if (!firstKeptEntry?.id) {
    return void 0;
  }
  const firstKeptEntryId = firstKeptEntry.id;
  return { firstKeptEntryId, cutPoint };
}
`;
  const transformed = transformStudioCompaction(sample, { required: true });
  assert.equal(transformed.changed, true);
  assert.match(transformed.source, /__studioFindCompactionCutPoint/);
  assert.equal(transformStudioCompaction(transformed.source, { required: true }).changed, false);

  const root = await mkdtemp(join(tmpdir(), 'prime-compaction-policy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const config = join(root, 'compaction.json');
  const previous = process.env.PRIME_STUDIO_COMPACTION_CONFIG;
  process.env.PRIME_STUDIO_COMPACTION_CONFIG = config;
  t.after(() => {
    if (previous === undefined) delete process.env.PRIME_STUDIO_COMPACTION_CONFIG;
    else process.env.PRIME_STUDIO_COMPACTION_CONFIG = previous;
  });
  const executable = `${transformed.source}\nexport { shouldCompact, prepareCompaction, __studioFindCompactionCutPoint };\n`;
  const module = await import(`data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`);
  const settings = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };

  await writeFile(config, JSON.stringify({ thresholdPercent: 70, keepRecentTurns: 0 }));
  assert.equal(module.shouldCompact(700, 1000, settings), false);
  assert.equal(module.shouldCompact(701, 1000, settings), true);
  const entries = [
    { id: 'u1', type: 'message', message: { role: 'user' } },
    { id: 'a1', type: 'message', message: { role: 'assistant' } },
    { id: 'u2', type: 'message', message: { role: 'user' } },
    { id: 'a2', type: 'message', message: { role: 'assistant' } },
    { id: 'u3', type: 'message', message: { role: 'user' } },
    { id: 'a3', type: 'message', message: { role: 'assistant' } },
  ];
  assert.equal(module.prepareCompaction(entries, settings).firstKeptEntryId, '__studio_summary_only__');

  await writeFile(config, JSON.stringify({ thresholdPercent: 90, keepRecentTurns: 1 }));
  assert.equal(module.shouldCompact(900, 1000, settings), false);
  assert.equal(module.shouldCompact(901, 1000, settings), true);
  assert.equal(module.prepareCompaction(entries, settings).firstKeptEntryId, 'u3');

  await writeFile(config, JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 2 }));
  assert.equal(module.prepareCompaction(entries, settings).firstKeptEntryId, 'u2');

  await writeFile(config, JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 3 }));
  assert.equal(module.prepareCompaction(entries, settings).firstKeptEntryId, 'u1');

  // Invalid or missing policy falls back to the engine's native token budget.
  await writeFile(config, JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 9 }));
  assert.equal(module.prepareCompaction(entries, settings).firstKeptEntryId, 'u1');
  await writeFile(config, '{broken');
  const nativeSettings = { enabled: true, reserveTokens: 100, keepRecentTokens: 20000 };
  assert.equal(module.shouldCompact(1000, 1200, nativeSettings), false);
  assert.equal(module.shouldCompact(1101, 1200, nativeSettings), true);
});