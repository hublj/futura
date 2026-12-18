// Warm interactive sessions: a completed reply keeps its CLI/worker/kernel alive
// and the next message of the same conversation reuses it. Real installed Prime
// Agent + deterministic loopback provider; no user session or paid account.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, stat, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const runtimeRoot = process.env.PRIME_STUDIO_TEST_RUNTIME_ROOT || fileURLToPath(new URL('..', import.meta.url));
const { createAgentRuntime } = await import(pathToFileURL(join(runtimeRoot, 'lib/agent.mjs')).href);
const kernelRoot = process.env.PRIME_AGENT_GUI_KERNEL_ROOT;
assert.ok(process.env.PRIME_AGENT_CLI, 'Set PRIME_AGENT_CLI to the installed cli.js.');
assert.ok(kernelRoot, 'Set PRIME_AGENT_GUI_KERNEL_ROOT to the installed kernel root.');

const root = await mkdtemp(join(tmpdir(), 'studio-resident-native-'));
const cwd = join(root, 'project');
const agentHome = join(root, 'agent');
const sessionDir = join(agentHome, 'sessions');
const kernelPidFile = join(cwd, 'kernel-pid.txt');
await Promise.all([cwd, sessionDir].map((path) => mkdir(path, { recursive: true })));

const requests = [];
const pendingSlow = new Set();
const provider = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  requests.push(body);
  const lastUser = body.messages.findLastIndex((item) => item.role === 'user');
  const prompt = JSON.stringify(body.messages[lastUser]?.content || '');
  const hasTool = body.messages
    .slice(lastUser + 1)
    .some((item) => item.role === 'tool' && item.name !== 'question');
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const frame = (delta, finish_reason = null) =>
    res.write(
      `data: ${JSON.stringify({
        id: `resident-${requests.length}`,
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model,
        choices: [{ index: 0, delta, finish_reason }],
      })}\n\n`,
    );
  frame({ role: 'assistant' });
  if (prompt.includes('[slow]')) {
    frame({ content: 'En cours…' });
    pendingSlow.add(res);
    req.on('close', () => pendingSlow.delete(res));
    return;
  }
  if (prompt.includes('[py]') && !hasTool) {
    const code = [
      'import os',
      'from pathlib import Path',
      `Path(${JSON.stringify(kernelPidFile)}).write_text(str(os.getpid()))`,
      'print("KERNEL_PID", os.getpid())',
    ].join('\n');
    frame({
      tool_calls: [
        {
          index: 0,
          id: `kernel-${requests.length}`,
          type: 'function',
          function: { name: 'ipython', arguments: JSON.stringify({ code }) },
        },
      ],
    });
    frame({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
    return;
  }
  if (prompt.includes('[py]')) {
    const result = body.messages.slice(lastUser + 1).findLast((item) => item.role === 'tool');
    frame({ content: `PY_REPLY ${JSON.stringify(result?.content || '')}` });
    frame({}, 'stop');
    res.end('data: [DONE]\n\n');
    return;
  }
  frame({ content: `RESIDENT_REPLY_${requests.length}` });
  frame({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((done) => provider.listen(0, '127.0.0.1', done));
const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;
await writeFile(join(agentHome, 'auth.json'), '{}');
await writeFile(
  join(agentHome, 'models.json'),
  JSON.stringify({
    providers: {
      fixture: {
        api: 'openai-completions',
        baseUrl: providerUrl,
        apiKey: 'fixture-only',
        models: [
          {
            id: 'resident',
            name: 'Local resident fixture',
            reasoning: false,
            input: ['text'],
            contextWindow: 131072,
            maxTokens: 4096,
          },
        ],
      },
    },
  }),
);
await writeFile(
  join(agentHome, 'settings.json'),
  JSON.stringify({
    defaultProvider: 'fixture',
    defaultModel: 'resident',
    defaultThinkingLevel: 'off',
    autoRefine: { enabled: false },
    compaction: { enabled: false },
    retry: { enabled: false },
    telemetry: { enabled: false, noticeShown: true },
  }),
);

function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function until(check, timeout, message) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((done) => setTimeout(done, 60));
  }
  throw new Error(message || 'timed out');
}
function textOf(events) {
  return events
    .filter((event) => event.kind === 'text')
    .map((event) => event.delta)
    .join('');
}

const runtime = createAgentRuntime({
  agentHome,
  sessionDir,
  kernelRoot,
  env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
  residentIdleMs: 60000,
});
let secondRuntime;
try {
  // 1. First message cold-starts the session.
  const first = [];
  const firstStarted = Date.now();
  const handle1 = await runtime.start({
    cwd,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Premier message',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => first.push(event),
  });
  const result1 = await handle1.done;
  assert.equal(result1.status, 'completed', result1.error);
  assert.match(textOf(first), /RESIDENT_REPLY_1/);
  const sessionId = handle1.sessionId;
  assert.ok(sessionId, 'session id is known after the first reply');
  const sessionFile = join(sessionDir, `${sessionId}.jsonl`);
  await until(async () => !!(await stat(sessionFile).catch(() => null)), 10000, 'session file missing');
  assert.equal(pidAlive(handle1.pid), true, 'CLI stays alive after the reply');

  // 2. Second message is served by the same warm process (CLI + worker + kernel).
  const second = [];
  const startedAt = Date.now();
  let firstTextAt = 0;
  const handle2 = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Deuxième message',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => {
      second.push(event);
      if (!firstTextAt && event.kind === 'text') firstTextAt = Date.now();
    },
  });
  assert.equal(handle2.pid, handle1.pid, 'second message reuses the warm CLI process');
  const result2 = await handle2.done;
  assert.equal(result2.status, 'completed', result2.error);
  assert.match(textOf(second), /RESIDENT_REPLY_2/);
  const persisted = await readFile(sessionFile, 'utf8');
  assert.ok(persisted.includes('RESIDENT_REPLY_2'), 'reply is persisted when done fires');
  const warmLatency = firstTextAt - startedAt;
  const providerHistory = JSON.stringify(requests.at(-1).messages);
  assert.ok(providerHistory.includes('RESIDENT_REPLY_1'), 'second turn keeps the conversation history');
  assert.equal(requests.length, 2, 'one provider request per user message');
  assert.ok(warmLatency < 5000, `warm first text took ${warmLatency} ms`);
  console.log(`warm reuse ok: first text after ${warmLatency} ms (cold start ${firstStarted})`);

  // 3. Cancelling a warm turn kills its process and drops the resident handle.
  const slowEvents = [];
  const handle3 = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: '[slow] attends',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => slowEvents.push(event),
  });
  assert.equal(handle3.pid, handle1.pid);
  await until(() => slowEvents.some((event) => event.kind === 'text'), 20000, 'slow reply never started');
  await handle3.cancel();
  const result3 = await handle3.done;
  assert.equal(result3.status, 'stopped');
  await until(() => !pidAlive(handle1.pid), 10000, 'cancelled warm process still alive');

  // 4. Next message after a cancellation cold-starts cleanly again.
  const fourth = [];
  const handle4 = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Après annulation',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => fourth.push(event),
  });
  assert.notEqual(handle4.pid, handle1.pid, 'cancelled session must not be reused');
  assert.equal((await handle4.done).status, 'completed');
  assert.match(textOf(fourth), /RESIDENT_REPLY_\d+/);
  const residentPid = handle4.pid;
  assert.equal(pidAlive(residentPid), true);

  // 5. The Python kernel itself stays warm across messages of the same session.
  const pyEvents1 = [];
  const pyHandle1 = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: '[py] premier calcul',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => pyEvents1.push(event),
  });
  assert.equal(pyHandle1.pid, handle4.pid, 'python turn reuses the warm CLI process');
  const pyResult1 = await pyHandle1.done;
  assert.equal(pyResult1.status, 'completed', pyResult1.error);
  const kernelPid1 = Number((await readFile(kernelPidFile, 'utf8')).trim());
  assert.ok(kernelPid1 > 0, 'kernel reported its pid');
  assert.match(JSON.stringify(pyEvents1), /KERNEL_PID/);
  assert.equal(pidAlive(kernelPid1), true, 'Python kernel stays alive after the reply');

  const pyEvents2 = [];
  const pyHandle2 = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: '[py] deuxième calcul',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => pyEvents2.push(event),
  });
  assert.equal(pyHandle2.pid, handle4.pid);
  const pyResult2 = await pyHandle2.done;
  assert.equal(pyResult2.status, 'completed', pyResult2.error);
  const kernelPid2 = Number((await readFile(kernelPidFile, 'utf8')).trim());
  assert.equal(kernelPid2, kernelPid1, 'second message reuses the same Python kernel process');
  console.log(`warm python kernel ok: pid ${kernelPid1}`);

  // 6. Hot-session pool: switching conversations and coming back keeps the
  // warm process, until the configured slot count pushes the oldest one out.
  assert.equal(runtime.setResidentLimit(2), 2);
  const handleB1 = await runtime.start({
    cwd,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Session B',
    allowQuestions: true,
    sharedMemories: false,
  });
  assert.equal((await handleB1.done).status, 'completed');
  const sessionB = handleB1.sessionId;
  assert.equal(pidAlive(handleB1.pid), true, 'second conversation stays warm');
  // Switch back to A: same CLI (and therefore same worker and Python kernel).
  const handleAback = await runtime.start({
    cwd,
    sessionId,
    sessionFile,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Retour sur A',
    allowQuestions: true,
    sharedMemories: false,
  });
  assert.equal(handleAback.pid, residentPid, 'switching away and back keeps a hot session warm');
  assert.equal((await handleAback.done).status, 'completed');
  // Reusing A made it the most recent: starting C evicts B, not A.
  const handleC = await runtime.start({
    cwd,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Session C',
    allowQuestions: true,
    sharedMemories: false,
  });
  assert.equal((await handleC.done).status, 'completed');
  await until(() => !pidAlive(handleB1.pid), 15000, 'oldest warm session B was not evicted');
  assert.equal(pidAlive(residentPid), true, 'recent session A survives eviction');
  // B is out of the pool: its next message cold-starts, evicting now-oldest A.
  const handleB2 = await runtime.start({
    cwd,
    sessionId: sessionB,
    sessionFile: join(sessionDir, `${sessionB}.jsonl`),
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Session B après éviction',
    allowQuestions: true,
    sharedMemories: false,
  });
  assert.notEqual(handleB2.pid, handleB1.pid, 'evicted conversation cold-starts again');
  assert.equal((await handleB2.done).status, 'completed');
  await until(() => !pidAlive(residentPid), 15000, 'insertion over the pool limit did not evict A');
  assert.equal(pidAlive(handleC.pid), true, 'session C stays warm');
  // Lowering the limit releases the oldest idle session immediately.
  assert.equal(runtime.setResidentLimit(1), 1);
  await until(() => !pidAlive(handleC.pid), 15000, 'lowering the pool limit did not evict C');
  assert.equal(pidAlive(handleB2.pid), true, 'most recent session B stays warm');
  console.log('hot-session pool ok: LRU slot eviction + switch back reuse');

  // 7. Shutdown releases idle warm processes (CLI and its Python kernel).
  await runtime.close();
  await until(() => !pidAlive(handleB2.pid), 10000, 'warm process survived runtime.close()');
  await until(() => !pidAlive(kernelPid1), 10000, 'warm kernel survived runtime.close()');

  // 8. Idle timeout evicts an unused warm process (explicit opt-in setting).
  secondRuntime = createAgentRuntime({
    agentHome,
    sessionDir,
    kernelRoot,
    env: { ...process.env, PRIME_AGENT_TELEMETRY: '0' },
    residentIdleMs: 1600,
  });
  const idleEvents = [];
  const idle1 = await secondRuntime.start({
    cwd,
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Session inactive',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => idleEvents.push(event),
  });
  assert.equal((await idle1.done).status, 'completed', (await idle1.done).error);
  await until(() => !pidAlive(idle1.pid), 15000, 'idle warm process was not evicted');
  const idle2 = [];
  const idleHandle2 = await secondRuntime.start({
    cwd,
    sessionId: idle1.sessionId,
    sessionFile: join(sessionDir, `${idle1.sessionId}.jsonl`),
    model: 'fixture/resident',
    thinking: 'off',
    message: 'Réveil',
    allowQuestions: true,
    sharedMemories: false,
    onEvent: (event) => idle2.push(event),
  });
  assert.notEqual(idleHandle2.pid, idle1.pid, 'evicted session cold-starts again');
  assert.equal((await idleHandle2.done).status, 'completed');
  await secondRuntime.close();
  secondRuntime = undefined;
  console.log('resident-native: all checks passed');
} finally {
  await Promise.allSettled([runtime.close(), secondRuntime?.close()]);
  for (const res of pendingSlow) res.destroy();
  await new Promise((done) => provider.close(done));
  const { rm } = await import('node:fs/promises');
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}