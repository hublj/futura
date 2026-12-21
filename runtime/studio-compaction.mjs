import { relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MARKER = '/* Studio: percentage compaction policy with turn-based retention and token cap. */';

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
function __studioRetainedTokenCap() {
  const value = Number(__studioCompactionPolicy()?.retainedTokenCap);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
}
function __studioCapRetainedTail(entries, startIndex, endIndex, cap) {
  const items = [];
  for (let i = startIndex; i < endIndex; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const message = getMessageFromEntry(entry);
    if (!message) continue;
    items.push({ index: i, entry, message, tokens: estimateTokens(message) });
  }
  if (items.length === 0)
    return { firstKeptEntryIndex: startIndex, turnStartIndex: -1, isSplitTurn: false };
  let acc = 0;
  let first = items.length;
  let trimEntryIndex = -1;
  let keepChars = 0;
  for (let k = items.length - 1; k >= 0; k--) {
    const item = items[k];
    if (acc + item.tokens <= cap) {
      acc += item.tokens;
      first = k;
      continue;
    }
    const room = cap - acc;
    if (room > 0 && item.entry.type === "message" && item.tokens > 0) {
      first = k;
      trimEntryIndex = item.index;
      keepChars = room * 4;
    }
    break;
  }
  if (first >= items.length) first = items.length - 1;
  const kept = items.slice(first);
  const callIds = new Set();
  for (const item of kept) {
    const msg = item.message;
    if (msg?.role === "assistant" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type === "toolCall" && block.id) callIds.add(block.id);
      }
    }
  }
  const skipEntryIds = [];
  const survivors = [];
  for (const item of kept) {
    const msg = item.message;
    if (msg?.role === "toolResult" && msg.toolCallId && !callIds.has(msg.toolCallId)) {
      skipEntryIds.push(item.entry.id);
      continue;
    }
    survivors.push(item);
  }
  if (survivors.length === 0) {
    survivors.push(kept[kept.length - 1]);
    skipEntryIds.length = 0;
  }
  const firstSurvivor = survivors[0];
  const trim =
    firstSurvivor.index === trimEntryIndex &&
    firstSurvivor.entry.type === "message" &&
    keepChars > 0;
  if (trim || skipEntryIds.length > 0) {
    return {
      firstKeptEntryIndex: firstSurvivor.index,
      turnStartIndex: -1,
      isSplitTurn: false,
      studioRetainedTail: { keepChars: trim ? keepChars : null, skipEntryIds },
    };
  }
  return { firstKeptEntryIndex: firstSurvivor.index, turnStartIndex: -1, isSplitTurn: false };
}
function __studioSummarizableHead(message, keepChars) {
  if (!message || typeof message !== "object") return undefined;
  const pieces = [];
  const pushText = (value) => {
    if (typeof value === "string" && value) pieces.push(value);
  };
  const content = message.content;
  if (message.role === "assistant") {
    if (Array.isArray(content)) {
      for (const block of content) {
        if (block?.type === "text") pushText(block.text);
        else if (block?.type === "thinking") pushText(block.thinking);
        else if (block?.type === "toolCall") pushText(block.name + " " + JSON.stringify(block.arguments));
      }
    }
  } else if (typeof content === "string") {
    pushText(content);
  } else if (Array.isArray(content)) {
    for (const block of content) if (block?.type === "text") pushText(block.text);
  }
  if (message.role === "bashExecution") {
    pushText(message.command);
    pushText(message.output);
  }
  if (message.role === "branchSummary" || message.role === "compactionSummary")
    pushText(message.summary);
  const text = pieces.join("\\n");
  if (!text) return undefined;
  const budget = text.length - Math.max(0, Number(keepChars) || 0);
  if (budget <= 0) return undefined;
  const head = text.slice(0, budget);
  if (!head.trim()) return undefined;
  return {
    role: "user",
    content: [
      {
        type: "text",
        text: "[Earlier part of the oldest retained message, trimmed by the retained token cap]\\n" + head,
      },
    ],
  };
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
  const turnStart = starts[Math.max(0, starts.length - turns)];
  const cap = __studioRetainedTokenCap();
  if (cap === null)
    return { firstKeptEntryIndex: turnStart, turnStartIndex: -1, isSplitTurn: false };
  return __studioCapRetainedTail(entries, turnStart, endIndex, cap);
}
`;

const REPLAY_MARKER = '/* Studio: token-capped retained tail replay. */';

const REPLAY_HELPERS = `${REPLAY_MARKER}
function __studioRetainedTailShape(compaction) {
  const shape = compaction && compaction.details && compaction.details.studioRetainedTail;
  return shape && typeof shape === "object" ? shape : null;
}
function __studioTrimRetainedMessage(message, keepChars) {
  const limit = Math.max(0, Math.floor(Number(keepChars) || 0));
  if (!message || typeof message !== "object") return message;
  const tailOf = (text, budget) => {
    if (typeof text !== "string" || text.length === 0) return "";
    if (budget <= 0) return "";
    if (text.length <= budget) return text;
    return text.slice(text.length - budget);
  };
  const role = message.role;
  if (role === "user") {
    if (typeof message.content === "string")
      return { ...message, content: tailOf(message.content, limit) };
    if (!Array.isArray(message.content)) return message;
    let budget = limit;
    const out = new Array(message.content.length);
    for (let i = message.content.length - 1; i >= 0; i--) {
      const block = message.content[i];
      if (block && block.type === "text" && typeof block.text === "string") {
        const kept = tailOf(block.text, budget);
        budget -= kept.length;
        out[i] = kept.length > 0 ? { ...block, text: kept } : null;
      } else {
        out[i] = block;
      }
    }
    return { ...message, content: out.filter((item) => item !== null) };
  }
  if (role === "assistant") {
    if (!Array.isArray(message.content)) return message;
    let fixed = 0;
    for (const block of message.content) {
      if (block && block.type === "toolCall")
        fixed += (block.name || "").length + JSON.stringify(block.arguments).length;
    }
    let budget = Math.max(0, limit - fixed);
    const out = new Array(message.content.length);
    for (let i = message.content.length - 1; i >= 0; i--) {
      const block = message.content[i];
      if (block && block.type === "text" && typeof block.text === "string") {
        const kept = tailOf(block.text, budget);
        budget -= kept.length;
        out[i] = kept.length > 0 ? { ...block, text: kept } : null;
      } else if (block && block.type === "thinking" && typeof block.thinking === "string") {
        const kept = tailOf(block.thinking, budget);
        budget -= kept.length;
        out[i] = kept.length > 0 ? { ...block, thinking: kept } : null;
      } else {
        out[i] = block;
      }
    }
    return { ...message, content: out.filter((item) => item !== null) };
  }
  if (role === "toolResult" || role === "custom") {
    if (typeof message.content === "string")
      return { ...message, content: tailOf(message.content, limit) };
    if (!Array.isArray(message.content)) return message;
    const keepImage = new Set();
    let imageChars = 0;
    for (let i = message.content.length - 1; i >= 0; i--) {
      const block = message.content[i];
      if (block && block.type === "image" && imageChars + 4800 <= limit) {
        imageChars += 4800;
        keepImage.add(i);
      }
    }
    let budget = Math.max(0, limit - imageChars);
    const out = new Array(message.content.length);
    for (let i = message.content.length - 1; i >= 0; i--) {
      const block = message.content[i];
      if (block && block.type === "image") {
        out[i] = keepImage.has(i) ? block : null;
      } else if (block && block.type === "text" && typeof block.text === "string") {
        const kept = tailOf(block.text, budget);
        budget -= kept.length;
        out[i] = kept.length > 0 ? { ...block, text: kept } : null;
      } else {
        out[i] = block;
      }
    }
    return { ...message, content: out.filter((item) => item !== null) };
  }
  if (role === "bashExecution") {
    const command = typeof message.command === "string" ? message.command : "";
    const budget = Math.max(0, limit - command.length);
    return { ...message, output: tailOf(message.output || "", budget) };
  }
  if (role === "branchSummary" || role === "compactionSummary")
    return { ...message, summary: tailOf(message.summary || "", limit) };
  return message;
}
`;

function patchRetainedReplay(source) {
  const replayPattern =
    /if \(entry\.id === compaction\.firstKeptEntryId\) \{\s*foundFirstKept = true;\s*\}\s*if \(foundFirstKept\) \{\s*appendMessage\(entry, retainedMessages\);\s*\}/;
  const matches = source.match(new RegExp(replayPattern.source, 'g'));
  if (!matches || matches.length !== 1) return null;
  const replacement = `if (entry.id === compaction.firstKeptEntryId) {
      foundFirstKept = true;
    }
    if (foundFirstKept) {
      const __studioRetainedShape = __studioRetainedTailShape(compaction);
      if (__studioRetainedShape && Array.isArray(__studioRetainedShape.skipEntryIds) && __studioRetainedShape.skipEntryIds.indexOf(entry.id) !== -1) continue;
      if (__studioRetainedShape && entry.type === "message" && entry.id === compaction.firstKeptEntryId && typeof __studioRetainedShape.keepChars === "number") {
        retainedMessages.push(__studioTrimRetainedMessage(entry.message, __studioRetainedShape.keepChars));
        continue;
      }
      appendMessage(entry, retainedMessages);
    }`;
  return source.replace(replayPattern, replacement);
}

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

  const prepareReturnPattern = /return \{\r?\n(\s*)firstKeptEntryId,\r?\n\s*messagesToSummarize,/;
  const prepareReturns = [...patched.matchAll(new RegExp(prepareReturnPattern.source, 'g'))];
  if (prepareReturns.length !== 1) throw unsupported();
  patched = patched.replace(
    prepareReturnPattern,
    (_, indent) =>
      `return {\n${indent}studioRetainedTail: cutPoint.studioRetainedTail,\n${indent}firstKeptEntryId,\n${indent}messagesToSummarize,`,
  );

  const detailsMatch = 'details: { readFiles, modifiedFiles },';
  if (patched.split(detailsMatch).length !== 2) throw unsupported();
  patched = patched.replace(
    detailsMatch,
    'details: { readFiles, modifiedFiles, ...(preparation.studioRetainedTail ? { studioRetainedTail: preparation.studioRetainedTail } : {}) },',
  );

  const emptyCheck =
    'if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0 && !previousSummary) {';
  if (patched.split(emptyCheck).length !== 2) throw unsupported();
  patched = patched.replace(
    emptyCheck,
    `if (cutPoint.studioRetainedTail && typeof cutPoint.studioRetainedTail.keepChars === "number" && pathEntries[historyEnd]?.type === "message") {
    const __studioTrimmedHead = __studioSummarizableHead(pathEntries[historyEnd].message, cutPoint.studioRetainedTail.keepChars);
    if (__studioTrimmedHead) messagesToSummarize.push(__studioTrimmedHead);
  }
  ${emptyCheck}`,
  );

  let replay = null;
  if (patched.includes('foundFirstKept = true;')) {
    replay = patchRetainedReplay(patched);
    if (!replay) throw unsupported();
  }

  const body = replay ?? patched;
  const helpers = replay ? `${HELPERS}\n${REPLAY_HELPERS}` : HELPERS;
  return { source: `${helpers}\n${body}`, changed: true };
}

export function transformStudioRetainedReplay(source, { required = false } = {}) {
  if (source.includes(REPLAY_MARKER)) return { source, changed: false };
  const patched = patchRetainedReplay(source);
  if (!patched) {
    if (required)
      throw new Error('Prime Agent session replay layout changed; update the Studio adapter.');
    return { source, changed: false };
  }
  return { source: `${REPLAY_HELPERS}\n${patched}`, changed: true };
}

let packageRoot;
export function initialize(data) {
  packageRoot = resolve(data.packageRoot);
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!packageRoot || !url.startsWith('file:') || result.format !== 'module') return result;
  const path = relative(packageRoot, fileURLToPath(url)).replaceAll('\\', '/');
  const isCompactionFile = path === 'dist/core/compaction/compaction.js';
  const isSessionFile = path === 'dist/core/session-manager.js';
  const isBundle = /^dist\/bundle\/[^/]+\.m?js$/.test(path);
  if (!isCompactionFile && !isSessionFile && !isBundle) return result;
  const source =
    typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  let transformed;
  if (isSessionFile) {
    if (!source.includes('foundFirstKept = true;')) return result;
    transformed = transformStudioRetainedReplay(source, { required: true });
  } else if (source.includes('function shouldCompact(contextTokens, contextWindow, settings)')) {
    transformed = transformStudioCompaction(source, { required: true });
  } else if (isBundle && source.includes('foundFirstKept = true;')) {
    transformed = transformStudioRetainedReplay(source, { required: true });
  } else {
    return result;
  }
  return transformed.changed ? { ...result, source: transformed.source } : result;
}