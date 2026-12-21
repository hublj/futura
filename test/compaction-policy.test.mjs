import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  compactionPolicyOf,
  normalizeCompactionKeepTurns,
  normalizeCompactionRetainedTokenCap,
  normalizeCompactionThreshold,
} from '../lib/compaction-policy.mjs';
import {
  transformStudioCompaction,
  transformStudioRetainedReplay,
} from '../runtime/studio-compaction.mjs';

test('compaction policy normalizes allowed thresholds, turn counts and token caps', () => {
  assert.deepEqual(compactionPolicyOf({}), {
    thresholdPercent: 80,
    keepRecentTurns: 2,
    retainedTokenCap: 20000,
  });
  assert.deepEqual(
    compactionPolicyOf({
      compactionThresholdPercent: 70,
      compactionKeepRecentTurns: 0,
      compactionRetainedTokenCap: 0,
    }),
    { thresholdPercent: 70, keepRecentTurns: 0, retainedTokenCap: 0 },
  );
  assert.equal(normalizeCompactionThreshold(90), 90);
  assert.equal(normalizeCompactionThreshold(75), 80);
  assert.equal(normalizeCompactionKeepTurns(3), 3);
  assert.equal(normalizeCompactionKeepTurns(4), 2);
  assert.equal(normalizeCompactionRetainedTokenCap(10000), 10000);
  assert.equal(normalizeCompactionRetainedTokenCap(30000), 30000);
  assert.equal(normalizeCompactionRetainedTokenCap(5000), 20000);
});

const COMPACTION_SAMPLE = `var COMPACT_SKILL_NAME = "compact";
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
function getMessageFromEntry(entry) {
  return entry && entry.type === "message" ? entry.message : undefined;
}
function estimateTokens(message) {
  let chars = 0;
  if (typeof message.content === "string") chars = message.content.length;
  else if (Array.isArray(message.content))
    for (const block of message.content) if (block.type === "text" && block.text) chars += block.text.length;
  return Math.ceil(chars / 4);
}
function prepareCompaction(pathEntries, settings) {
  const boundaryStart = 0;
  const boundaryEnd = pathEntries.length;
  const previousSummary = undefined;
  const cutPoint = findCutPoint(pathEntries, boundaryStart, boundaryEnd, settings.keepRecentTokens);
  const firstKeptEntry = pathEntries[cutPoint.firstKeptEntryIndex];
  if (!firstKeptEntry?.id) {
    return void 0;
  }
  const firstKeptEntryId = firstKeptEntry.id;
  const historyEnd = cutPoint.isSplitTurn ? cutPoint.turnStartIndex : cutPoint.firstKeptEntryIndex;
  const messagesToSummarize = [];
  const turnPrefixMessages = [];
  for (let i = boundaryStart; i < historyEnd; i++) {
    const msg = getMessageFromEntry(pathEntries[i]);
    if (msg) messagesToSummarize.push(msg);
  }
  if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0 && !previousSummary) {
    return void 0;
  }
  return {
    firstKeptEntryId,
    messagesToSummarize,
    turnPrefixMessages,
    isSplitTurn: cutPoint.isSplitTurn,
    settings,
  };
}
async function compact(preparation, model) {
  const { firstKeptEntryId, tokensBefore } = preparation;
  const readFiles = [];
  const modifiedFiles = [];
  return {
    summary: "s",
    firstKeptEntryId,
    tokensBefore,
    details: { readFiles, modifiedFiles },
    usage: {},
  };
}
`;

async function loadTransformedPolicyModule(t) {
  const transformed = transformStudioCompaction(COMPACTION_SAMPLE, { required: true });
  assert.equal(transformed.changed, true);
  assert.match(transformed.source, /__studioFindCompactionCutPoint/);
  assert.match(transformed.source, /studioRetainedTail: cutPoint\.studioRetainedTail/);
  assert.match(transformed.source, /preparation\.studioRetainedTail/);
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
  const executable = `${transformed.source}\nexport { shouldCompact, prepareCompaction, compact, __studioFindCompactionCutPoint };\n`;
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`
  );
  return { module, config };
}

test('compaction adapter applies percentage thresholds and turn-based cut points', async (t) => {
  const { module, config } = await loadTransformedPolicyModule(t);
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
  // All 3 turns would be kept, so there is nothing to summarize: the engine guard skips.
  assert.equal(module.prepareCompaction(entries, settings), undefined);

  // Invalid policy falls back to the engine's native token-budget cut point.
  await writeFile(config, JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 11 }));
  assert.equal(
    module.__studioFindCompactionCutPoint(entries, 0, entries.length, 20000).firstKeptEntryIndex,
    0,
  );
  await writeFile(config, '{broken');
  const nativeSettings = { enabled: true, reserveTokens: 100, keepRecentTokens: 20000 };
  assert.equal(module.shouldCompact(1000, 1200, nativeSettings), false);
  assert.equal(module.shouldCompact(1101, 1200, nativeSettings), true);
});

test('retained token cap trims from the newest message backwards and is stored in details', async (t) => {
  const { module, config } = await loadTransformedPolicyModule(t);
  const settings = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
  const user = (id, chars) => ({
    id,
    type: 'message',
    message: { role: 'user', content: 'u'.repeat(chars) },
  });
  const assistant = (id, chars) => ({
    id,
    type: 'message',
    message: { role: 'assistant', content: [{ type: 'text', text: 'a'.repeat(chars) }] },
  });
  // Tokens: u0 100, a0 100, u1 200, a1 100, u2 200, a2 100, u3 200, a3 100.
  const entries = [
    user('u0', 400),
    assistant('a0', 400),
    user('u1', 800),
    assistant('a1', 400),
    user('u2', 800),
    assistant('a2', 400),
    user('u3', 800),
    assistant('a3', 400),
  ];

  // 0 disables the cap: 3 turns stay verbatim.
  await writeFile(
    config,
    JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 3, retainedTokenCap: 0 }),
  );
  const unlimited = module.prepareCompaction(entries, settings);
  assert.equal(unlimited.firstKeptEntryId, 'u1');
  assert.equal(unlimited.studioRetainedTail, undefined);

  // Cap 500: a3(100)+u3(200)+a2(100)=400 fits, u2(200) crosses -> only its tail (100 tokens = 400 chars).
  await writeFile(
    config,
    JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 3, retainedTokenCap: 500 }),
  );
  const capped = module.prepareCompaction(entries, settings);
  assert.equal(capped.firstKeptEntryId, 'u2');
  assert.deepEqual(capped.studioRetainedTail, { keepChars: 400, skipEntryIds: [] });
  assert.equal(capped.messagesToSummarize.at(-1).content[0].text.includes('Earlier part'), true);
  assert.equal(capped.messagesToSummarize.at(-1).content[0].text.endsWith('u'.repeat(400)), true);
  const compacted = await module.compact(capped, 'model');
  assert.deepEqual(compacted.details.studioRetainedTail, { keepChars: 400, skipEntryIds: [] });

  // Cap 350: a3(100)+u3(200)=300 fits, a2(100) crosses with 50 tokens = 200 chars kept.
  await writeFile(
    config,
    JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 3, retainedTokenCap: 350 }),
  );
  const partial = module.prepareCompaction(entries, settings);
  assert.equal(partial.firstKeptEntryId, 'a2');
  assert.deepEqual(partial.studioRetainedTail, { keepChars: 200, skipEntryIds: [] });

  // A single newest message larger than the cap is trimmed to the cap itself.
  await writeFile(
    config,
    JSON.stringify({ thresholdPercent: 80, keepRecentTurns: 1, retainedTokenCap: 50 }),
  );
  const single = module.prepareCompaction(entries, settings);
  assert.equal(single.firstKeptEntryId, 'a3');
  assert.deepEqual(single.studioRetainedTail, { keepChars: 200, skipEntryIds: [] });
});

test('retained tail replay trims the first kept message and skips dropped orphans', async () => {
  const sessionSample = `function appendMessage(entry, target) {
  target.push(entry.message);
}
export function buildSessionContext(entries) {
  const path = entries;
  const compaction = path.find((entry) => entry.type === "compaction");
  const compactionIdx = path.indexOf(compaction);
  const messages = [];
  if (compaction) {
    const retainedMessages = [];
    let foundFirstKept = false;
    for (let i = 0; i < compactionIdx; i++) {
      const entry = path[i];
      if (entry.id === compaction.firstKeptEntryId) {
        foundFirstKept = true;
      }
      if (foundFirstKept) {
        appendMessage(entry, retainedMessages);
      }
    }
    messages.push({ role: "compactionSummary", summary: compaction.summary }, ...retainedMessages);
  }
  return { messages };
}
`;
  const transformed = transformStudioRetainedReplay(sessionSample, { required: true });
  assert.equal(transformed.changed, true);
  assert.equal(transformStudioRetainedReplay(transformed.source, { required: true }).changed, false);
  const executable = `${transformed.source}\nexport { __studioTrimRetainedMessage };\n`;
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(executable).toString('base64')}`
  );

  const entries = [
    { id: 'u1', type: 'message', message: { role: 'user', content: 'OLD_HISTORY' } },
    { id: 'u2', type: 'message', message: { role: 'user', content: '0123456789ABCDEF' } },
    { id: 'orphan', type: 'message', message: { role: 'toolResult', toolCallId: 'gone', content: 'SKIP_ME' } },
    { id: 'a2', type: 'message', message: { role: 'assistant', content: [{ type: 'text', text: 'ANSWER' }] } },
    {
      id: 'c1',
      type: 'compaction',
      summary: 'SUMMARY_MARK',
      firstKeptEntryId: 'u2',
      details: { studioRetainedTail: { keepChars: 8, skipEntryIds: ['orphan'] } },
    },
  ];
  const { messages } = module.buildSessionContext(entries);
  assert.deepEqual(
    messages.map((message) => message.role),
    ['compactionSummary', 'user', 'assistant'],
  );
  assert.equal(messages[1].content, '89ABCDEF');
  assert.equal(messages[2].content[0].text, 'ANSWER');

  // Without a stored shape, replay stays verbatim (legacy checkpoints untouched).
  const legacy = module.buildSessionContext([
    { id: 'u2', type: 'message', message: { role: 'user', content: 'FULL' } },
    { id: 'c2', type: 'compaction', summary: 'S', firstKeptEntryId: 'u2' },
  ]);
  assert.equal(legacy.messages[1].content, 'FULL');

  // Assistant trimming keeps tool calls intact and only shortens text/thinking.
  const trimmed = module.__studioTrimRetainedMessage(
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 't'.repeat(40) },
        { type: 'text', text: 'x'.repeat(100) },
        { type: 'toolCall', id: 't1', name: 'read', arguments: { a: 1 } },
      ],
    },
    40,
  );
  const keptText = trimmed.content.find((block) => block.type === 'text');
  assert.ok(keptText && keptText.text.length > 0 && keptText.text.length < 100);
  assert.ok(trimmed.content.some((block) => block.type === 'toolCall' && block.id === 't1'));
});