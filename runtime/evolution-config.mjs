// Studio self-evolution policy shared by the runtime extension (main/child
// sessions) and the subagent loader hook (compact child prompt).
//
// The configuration file lives in Studio's data directory and is rewritten on
// every preference change. It is read fresh on each event so a change applies
// to the next session or delegation without restarting the server.
import { readFileSync } from 'node:fs';

export const EVOLUTION_MODES = ['normal', 'standard', 'aggressive'];
export const SUBAGENT_PROMPT_MODES = ['full', 'compact'];
export const DEFAULT_EVOLUTION_CONFIG = Object.freeze({
  evolutionMode: 'normal',
  subagentPromptMode: 'full',
});

export function normalizeEvolutionMode(value) {
  return value === 'standard' || value === 'aggressive' ? value : 'normal';
}

export function normalizeSubagentPromptMode(value) {
  return value === 'compact' ? 'compact' : 'full';
}

export function readEvolutionConfig(file = process.env.PRIME_STUDIO_EVOLUTION_CONFIG) {
  if (typeof file !== 'string' || !file) return { ...DEFAULT_EVOLUTION_CONFIG };
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    return {
      evolutionMode: normalizeEvolutionMode(raw?.evolutionMode),
      subagentPromptMode: normalizeSubagentPromptMode(raw?.subagentPromptMode),
    };
  } catch {
    return { ...DEFAULT_EVOLUTION_CONFIG };
  }
}

const COMPACT_CHILD_MARK = 'Prime Agent Studio compact child';

export function isCompactChildPrompt(prompt) {
  return typeof prompt === 'string' && prompt.includes(COMPACT_CHILD_MARK);
}

// Appended to the system prompt of every non-compact session (main session and
// full-prompt children). Deterministic per mode: the prefix stays stable
// across turns of a conversation, so provider prompt caching is preserved.
export function evolutionPolicyText(mode) {
  if (mode === 'standard') {
    return [
      '## Studio self-evolution policy: STANDARD',
      'Local (session-only) continual harness refinement is allowed for memories and skill descriptions only, when the user asks or a repeated failure or durable lesson clearly warrants it.',
      'NEVER create, update, or delete prompt notes and NEVER edit or rewrite the system prompt. NEVER write global (cross-session) harness entries.',
      'If the prompt or a global entry should change, tell the user instead of doing it.',
    ].join('\n');
  }
  if (mode === 'aggressive') {
    return [
      '## Studio self-evolution policy: AGGRESSIVE',
      'You may maintain continual harness state (local and global memories, skill descriptions, subagent specs) as needed.',
      'NEVER create, update, or delete prompt notes and NEVER edit or rewrite the system prompt. If the prompt should change, tell the user instead of doing it.',
    ].join('\n');
  }
  return [
    '## Studio self-evolution policy: LOCKED (normal mode)',
    'Do not call refine.run(), do not create, update, or delete any rlm.harness entry (prompt notes, memories, skills, subagent specs), and do not write harness state files.',
    'Only when the user explicitly asks you to record a specific lesson or change persistent notes may you do so, and only for that requested change.',
    'If you believe the prompt or the harness should change, tell the user instead of doing it.',
  ].join('\n');
}

// Minimal system prompt for a compact child subagent: no parent template, no
// project context, no skills catalogue — just the child identity, working
// directory, how to work, and how to report back to the parent.
export function compactChildPrompt(cwd, parentAgent) {
  const dir = String(cwd || '').replaceAll('\\', '/');
  const parent = typeof parentAgent === 'string' && parentAgent.trim() ? parentAgent.trim() : 'your parent agent';
  return [
    `[${COMPACT_CHILD_MARK}]`,
    `You are a child agent spawned by ${parent}. Task prompts are labeled \`[task from parent]\`.`,
    `Working directory: ${dir}`,
    'Do the work with the ipython tool (Python REPL). Installed Python skills are pre-imported modules: call them as `await <module>.<function>(...)`.',
    'When the task calls for an answer, reply explicitly: `await agent_message.send(<message>, receiver_role="parent")` (agent_message is a pre-imported Python skill). Otherwise write results to files.',
    'Do not spawn subagents. When you are done, stop calling tools and state your final answer.',
  ].join('\n');
}
