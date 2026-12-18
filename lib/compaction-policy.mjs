// Studio context-compaction policy. Threshold is a percentage of the selected
// model's context window; retention is counted in recent user turns.
export const COMPACTION_THRESHOLD_VALUES = [70, 80, 90];
export const COMPACTION_THRESHOLD_DEFAULT = 80;
export const COMPACTION_KEEP_TURNS_VALUES = [0, 1, 2, 3];
export const COMPACTION_KEEP_TURNS_DEFAULT = 2;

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

export function compactionPolicyOf(preferences) {
  return {
    thresholdPercent: normalizeCompactionThreshold(preferences?.compactionThresholdPercent),
    keepRecentTurns: normalizeCompactionKeepTurns(preferences?.compactionKeepRecentTurns),
  };
}