// Studio context-compaction policy. Threshold is a percentage of the selected
// model's context window; retention is counted in recent user turns, with an
// optional token cap (0 disables the cap) that trims the oldest retained text
// from the front when the selected turns exceed it.
export const COMPACTION_THRESHOLD_VALUES = [70, 80, 90];
export const COMPACTION_THRESHOLD_DEFAULT = 80;
export const COMPACTION_KEEP_TURNS_VALUES = [0, 1, 2, 3];
export const COMPACTION_KEEP_TURNS_DEFAULT = 2;
// 0 = no token cap. Values are estimated context tokens (chars / 4), matching
// the engine estimator used for the retained tail.
export const COMPACTION_RETAINED_TOKEN_CAP_VALUES = [0, 10000, 20000, 30000];
export const COMPACTION_RETAINED_TOKEN_CAP_DEFAULT = 20000;

export function normalizeCompactionThreshold(value) {
  return COMPACTION_THRESHOLD_VALUES.includes(value)
    ? value
    : COMPACTION_THRESHOLD_DEFAULT;
}

export function normalizeCompactionKeepTurns(value) {
  return COMPACTION_KEEP_TURNS_VALUES.includes(value)
    ? value
    : COMPACTION_KEEP_TURNS_DEFAULT;
}

export function normalizeCompactionRetainedTokenCap(value) {
  return COMPACTION_RETAINED_TOKEN_CAP_VALUES.includes(value)
    ? value
    : COMPACTION_RETAINED_TOKEN_CAP_DEFAULT;
}

export function compactionPolicyOf(preferences) {
  return {
    thresholdPercent: normalizeCompactionThreshold(preferences?.compactionThresholdPercent),
    keepRecentTurns: normalizeCompactionKeepTurns(preferences?.compactionKeepRecentTurns),
    retainedTokenCap: normalizeCompactionRetainedTokenCap(
      preferences?.compactionRetainedTokenCap,
    ),
  };
}