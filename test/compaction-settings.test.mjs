import test from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';

function fakeRuntime() {
  return {
    async getStatus() {
      return { available: true, version: 'fixture', nodeVersion: process.versions.node };
    },
    async getModels() {
      return { models: [], default: { model: '', thinking: 'medium' } };
    },
    async start() {
      throw new Error('not used');
    },
    async close() {},
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'prime-compaction-settings-'));
  const cwd = join(root, 'project');
  const sessionDir = join(root, 'sessions');
  const dataDir = join(root, 'local');
  const agentHome = join(root, 'agent');
  await Promise.all([mkdir(cwd), mkdir(sessionDir), mkdir(agentHome)]);
  const app = createApp({
    agentHome,
    sessionDir,
    dataDir,
    initialCwd: cwd,
    runtime: fakeRuntime(),
  });
  await new Promise((done) => app.server.listen(0, '127.0.0.1', done));
  const port = app.server.address().port;
  let closed = false;
  t.after(async () => {
    if (!closed) {
      closed = true;
      await app.close();
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });
  function api(path, { method = 'GET', body } = {}) {
    return new Promise((done, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : undefined;
      const req = request(
        {
          hostname: '127.0.0.1',
          port,
          path,
          method,
          headers: {
            ...(payload !== undefined
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
          },
        },
        (response) => {
          let text = '';
          response.setEncoding('utf8');
          response.on('data', (chunk) => (text += chunk));
          response.on('error', reject);
          response.on('end', () => {
            let json;
            try {
              json = JSON.parse(text);
            } catch {}
            done({ status: response.statusCode, text, json });
          });
        },
      );
      req.on('error', reject);
      req.setTimeout(5000, () => req.destroy(new Error('Fixture HTTP request timed out.')));
      req.end(payload);
    });
  }
  return { app, api, dataDir };
}

test('compaction settings API persists prefs and writes the engine policy file', async (t) => {
  const { app, api, dataDir } = await fixture(t);
  const policyFile = join(dataDir, 'compaction-settings.json');
  const initial = await api('/api/studio-preferences');
  assert.equal(initial.status, 200);
  assert.equal(initial.json.compactionThresholdPercent, 80);
  assert.equal(initial.json.compactionKeepRecentTurns, 2);
  assert.equal(initial.json.compactionRetainedTokenCap, 20000);

  await app.applyCompactionPreferences(initial.json);
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')), {
    thresholdPercent: 80,
    keepRecentTurns: 2,
    retainedTokenCap: 20000,
  });

  const threshold = await api('/api/studio-preferences', {
    method: 'PATCH',
    body: { compactionThresholdPercent: 70 },
  });
  assert.equal(threshold.status, 200);
  assert.equal(threshold.json.compactionThresholdPercent, 70);
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')), {
    thresholdPercent: 70,
    keepRecentTurns: 2,
    retainedTokenCap: 20000,
  });

  const turns = await api('/api/studio-preferences', {
    method: 'PATCH',
    body: { compactionKeepRecentTurns: 0 },
  });
  assert.equal(turns.status, 200);
  assert.equal(turns.json.compactionKeepRecentTurns, 0);
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')), {
    thresholdPercent: 70,
    keepRecentTurns: 0,
    retainedTokenCap: 20000,
  });

  const cap = await api('/api/studio-preferences', {
    method: 'PATCH',
    body: { compactionRetainedTokenCap: 0 },
  });
  assert.equal(cap.status, 200);
  assert.equal(cap.json.compactionRetainedTokenCap, 0);
  assert.deepEqual(JSON.parse(await readFile(policyFile, 'utf8')), {
    thresholdPercent: 70,
    keepRecentTurns: 0,
    retainedTokenCap: 0,
  });

  for (const body of [
    { compactionThresholdPercent: 75 },
    { compactionKeepRecentTurns: 4 },
    { compactionRetainedTokenCap: 5000 },
  ])
    assert.equal((await api('/api/studio-preferences', { method: 'PATCH', body })).status, 400);
  const after = await api('/api/studio-preferences');
  assert.equal(after.json.compactionThresholdPercent, 70);
  assert.equal(after.json.compactionKeepRecentTurns, 0);
  assert.equal(after.json.compactionRetainedTokenCap, 0);
});