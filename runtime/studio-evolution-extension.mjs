// Studio self-evolution mode extension.
//
// Three modes, driven by Studio's preferences file (read fresh per event):
//  - normal     : self-evolution locked; prompt asks the model to change nothing
//                 unless the user explicitly requests it.
//  - standard   : long-interval auto refine allowed (engine settings), local
//                 memories/skill descriptions only; global scope blocked here.
//  - aggressive : engine defaults; prompt-note edits remain forbidden.
//
// The extension never changes the tools, MCP servers or skills of a session.
import {
  evolutionPolicyText,
  isCompactChildPrompt,
  readEvolutionConfig,
} from './evolution-config.mjs';

export default function studioEvolution(pi) {
  pi.on('before_agent_start', async (event) => {
    if (typeof event?.systemPrompt !== 'string') return undefined;
    if (isCompactChildPrompt(event.systemPrompt)) return undefined;
    const { evolutionMode } = readEvolutionConfig();
    return { systemPrompt: `${event.systemPrompt}\n\n${evolutionPolicyText(evolutionMode)}` };
  });

  pi.on('session_before_refine', async (event) => {
    const { evolutionMode } = readEvolutionConfig();
    const preparation = event?.preparation || {};
    const trigger = preparation.trigger;
    const scope = preparation.scope;
    // Normal mode never runs automatic refinement even if the engine
    // autoRefine setting was changed outside Studio.
    if (evolutionMode === 'normal' && trigger === 'auto') return { skip: true };
    // Global (cross-session) refinement is blocked outside aggressive mode.
    if (evolutionMode !== 'aggressive' && scope === 'global') return { skip: true };
    return undefined;
  });
}
