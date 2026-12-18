import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '/* Studio: percentage compaction policy with turn-based retention. */';

const HELPERS = `${MARKER}
import { readFileSync as __studioCompactionReadFileSync } from "node:fs";
function __studioCompactionPolicy() {
  const file = process.env.PRIME_STUDIO_COMPACTION_CONFIG;
  if (!file) return null;
  try {
    const value = JSON.parse(__studioCompactionReadFileSync(file, "utf8"));
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}
function __studioCompactionThresholdPercent() {
  const value = Number(__studioCompactionPolicy()?.thresholdPercent);
  return Number.isFinite(value) && value > 0 && value < 100 ? value : null;
}
function __studioFindCompactionCutPoint(entries, startIndex, endIndex, keepRecentTokens) {
  const policy = __studioCompactionPolicy();
  const turns = policy?.keepRecentTurns;
  if (!Number.isInteger(turns) || turns < 0 || turns > 10)
    return findCutPoint(entries, startIndex, endIndex, keepRecentTokens);
  if (turns === 0)
    return { firstKeptEntryIndex: endIndex, turnStartIndex: -1, isSplitTurn: false };
  const starts = [];
  for (let i = startIndex; i < endIndex; i++) {
    const entry = entries[i];
    if (entry?.type === "message" && entry.message?.role === "user") starts.push(i);
  }
  if (starts.length === 0)
    return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  return {
    firstKeptEntryIndex: starts[Math.max(0, starts.length - turns)],
    turnStartIndex: -1,
    isSplitTurn: false,
  };
}
`;

export function transformStudioCompaction(source, { required = false } = {}) {
  if (!source.includes('function shouldCompact(contextTokens, contextWindow, settings)')) {
    if (required) throw new Error('Prime Agent compaction layout changed; update the Studio adapter.');
    return { source, changed: false };
  }
  if (source.includes(MARKER)) return { source, changed: false };
  const unsupported = () =>
    new Error('Prime Agent compaction layout changed; update the Studio adapter.');

  const thresholdMatch = 'return contextTokens > contextWindow - settings.reserveTokens;';
  if (source.split(thresholdMatch).length !== 2) throw unsupported();
  let patched = source.replace(
    thresholdMatch,
    `{
    const __studioPercent = __studioCompactionThresholdPercent();
    if (__studioPercent !== null)
      return contextTokens > Math.floor(contextWindow * __studioPercent / 100);
    return contextTokens > contextWindow - settings.reserveTokens;
  }`,
  );

  const cutMatch =
    'const cutPoint = findCutPoint(pathEntries, boundaryStart, boundaryEnd, settings.keepRecentTokens);';
  if (patched.split(cutMatch).length !== 2) throw unsupported();
  patched = patched.replace(
    cutMatch,
    'const cutPoint = __studioFindCompactionCutPoint(pathEntries, boundaryStart, boundaryEnd, settings.keepRecentTokens);',
  );

  const firstKeptPattern =
    /const firstKeptEntry = pathEntries\[cutPoint\.firstKeptEntryIndex\];\r?\n\s*if \(!firstKeptEntry\?\.id\) \{\r?\n\s*return (?:undefined|void 0);[^\r\n]*\r?\n\s*\}\r?\n\s*const firstKeptEntryId = firstKeptEntry\.id;/;
  const matches = [...patched.matchAll(new RegExp(firstKeptPattern.source, 'g'))];
  if (matches.length !== 1) throw unsupported();
  patched = patched.replace(
    firstKeptPattern,
    `const firstKeptEntry = pathEntries[cutPoint.firstKeptEntryIndex];
  if (!firstKeptEntry?.id && cutPoint.firstKeptEntryIndex < pathEntries.length) {
    return undefined;
  }
  const firstKeptEntryId = firstKeptEntry?.id || "__studio_summary_only__";`,
  );

  return { source: `${HELPERS}\n${patched}`, changed: true };
}

let packageRoot;
export function initialize(data) {
  packageRoot = resolve(data.packageRoot);
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!packageRoot || !url.startsWith('file:') || result.format !== 'module') return result;
  const path = relative(packageRoot, fileURLToPath(url)).replaceAll('\\', '/');
  if (
    path !== 'dist/core/compaction/compaction.js' &&
    !/^dist\/bundle\/[^/]+\.m?js$/.test(path)
  )
    return result;
  const source =
    typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  if (!source.includes('function shouldCompact(contextTokens, contextWindow, settings)')) return result;
  const transformed = transformStudioCompaction(source, { required: true });
  return transformed.changed ? { ...result, source: transformed.source } : result;
}