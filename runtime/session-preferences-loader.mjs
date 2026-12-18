import { register } from 'node:module';
import { realpathSync } from 'node:fs';
const packageRoot = process.env.PRIME_STUDIO_SESSION_PACKAGE;
if (packageRoot) {
  const data = { packageRoot: realpathSync(packageRoot) };
  register('./session-preferences.mjs', import.meta.url, { data });
  // Same native AgentSession scope, inherited by both RPC and print workers.
  register('./session-quiescence.mjs', import.meta.url, { data });
  // Per-conversation shared memories (default off). Same scope.
  register('./shared-memories.mjs', import.meta.url, { data });
  // Beta: implicit generation default follows model.maxTokens. Same scope,
  // inherited by both RPC and print workers (and their child processes).
  register('./model-output-budget.mjs', import.meta.url, { data });
  // Studio settings: percentage auto-compaction threshold and turn-based
  // recent-context retention. Same scope; reads its policy file on demand.
  if (process.env.PRIME_STUDIO_COMPACTION_CONFIG)
    register('./studio-compaction.mjs', import.meta.url, { data });
}
