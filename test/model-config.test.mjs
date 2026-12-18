import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModelConfigStore } from '../lib/model-config.mjs';

async function fixture(t, { models, auth, env = {} } = {}) {
  const agentHome = await mkdtemp(join(tmpdir(), 'prime-studio-model-config-'));
  if (models !== undefined) await writeFile(join(agentHome, 'models.json'), models, 'utf8');
  if (auth !== undefined) await writeFile(join(agentHome, 'auth.json'), JSON.stringify(auth), 'utf8');
  t.after(() => rm(agentHome, { recursive: true, force: true }));
  return { agentHome, store: createModelConfigStore({ agentHome, env }) };
}

const definition = (overrides = {}) => ({
  provider: 'fixture',
  providerName: 'Fixture',
  id: 'model-one',
  name: 'Model One',
  api: 'openai-responses',
  baseUrl: 'https://models.example.test/v1',
  credentialEnv: 'FIXTURE_API_KEY',
  reasoning: true,
  input: ['text', 'image'],
  contextWindow: 128000,
  maxTokens: 16384,
  ...overrides,
});

test('edits and removes models while preserving private and advanced provider data', async (t) => {
  const original = `{
    // This comment is accepted by Prime Agent.
    "providers": {
      "fixture": {
        "name": "Private fixture",
        "baseUrl": "http://127.0.0.1:11434/v1",
        "api": "openai-completions",
        "apiKey": "fixture-literal-secret",
        "headers": { "X-Private": "fixture-header-secret" },
        "models": [{
          "id": "model-one",
          "name": "Old name",
          "reasoning": false,
          "input": ["text"],
          "contextWindow": 32000,
          "maxTokens": 4096,
          "compat": { "supportsDeveloperRole": false },
        }],
      },
    },
  }`;
  const { agentHome, store } = await fixture(t, { models: original });
  const listed = await store.list();
  assert.equal(listed.models[0].advanced, true);
  assert.doesNotMatch(JSON.stringify(listed), /fixture-literal-secret|fixture-header-secret/);

  await store.upsert(
    definition({
      original: { provider: 'fixture', id: 'model-one' },
      name: 'Updated model',
      api: 'openai-completions',
      baseUrl: 'http://127.0.0.1:11434/v1',
      credentialEnv: '',
      reasoning: false,
      input: ['text'],
      contextWindow: 64000,
      maxTokens: 8192,
    }),
  );
  let onDisk = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
  assert.equal(onDisk.providers.fixture.apiKey, 'fixture-literal-secret');
  assert.equal(onDisk.providers.fixture.headers['X-Private'], 'fixture-header-secret');
  assert.deepEqual(onDisk.providers.fixture.models[0].compat, { supportsDeveloperRole: false });
  assert.equal(onDisk.providers.fixture.models[0].name, 'Updated model');
  assert.equal(await readFile(join(agentHome, 'models.json.prime-studio.bak'), 'utf8'), original);

  await store.remove({ provider: 'fixture', id: 'model-one' });
  onDisk = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
  assert.deepEqual(onDisk.providers.fixture.models, []);
  assert.equal(onDisk.providers.fixture.apiKey, 'fixture-literal-secret');
});

test('stores an API key entered in the UI without echoing it back', async (t) => {
  const { agentHome, store } = await fixture(t);
  const listed = await store.upsert(
    definition({
      provider: 'custom-1',
      providerName: 'My provider',
      id: 'my-model',
      name: 'My Model',
      credentialEnv: '',
      apiKey: 'sk-live-test-12345',
    }),
  );
  assert.equal(listed.models[0].credentialConfigured, true);
  assert.equal(listed.models[0].credentialEnv, '');
  assert.equal(listed.models[0].providerName, 'My provider');
  assert.doesNotMatch(JSON.stringify(listed), /sk-live-test-12345/);
  const onDisk = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
  assert.equal(onDisk.providers['custom-1'].name, 'My provider');
  assert.equal(onDisk.providers['custom-1'].apiKey, 'sk-live-test-12345');

  await assert.rejects(
    store.upsert(definition({ provider: 'custom-3', credentialEnv: 'FIXTURE_API_KEY', apiKey: 'sk-live-test-12345' })),
    (error) => error.status === 400,
  );
  await assert.rejects(
    store.upsert(definition({ provider: 'custom-4', credentialEnv: '', apiKey: 'NOT A KEY' })),
    (error) => error.status === 400,
  );
  await assert.rejects(
    store.upsert(definition({ provider: 'custom-5', credentialEnv: '', apiKey: 'MY_ENV_NAME' })),
    (error) => error.status === 400,
  );
  await assert.rejects(
    store.upsert(definition({ provider: 'custom-6', credentialEnv: '', apiKey: '' })),
    (error) => error.status === 400,
  );
});

test('serializes concurrent additions so no model is lost', async (t) => {
  const { store } = await fixture(t);
  await Promise.all([
    store.upsert(definition()),
    store.upsert(
      definition({
        provider: 'second',
        providerName: 'Second',
        id: 'model-two',
        name: 'Model Two',
        baseUrl: 'http://localhost:8080/v1',
        credentialEnv: 'SECOND_API_KEY',
      }),
    ),
  ]);
  const listed = await store.list();
  assert.deepEqual(listed.models.map((model) => `${model.provider}/${model.id}`).sort(), [
    'fixture/model-one',
    'second/model-two',
  ]);
});

test('adds several fetched models in one write and skips duplicates', async (t) => {
  const { agentHome, store } = await fixture(t);
  const provider = {
    provider: 'custom-9',
    providerName: 'Fetched provider',
    api: 'openai-completions',
    baseUrl: 'https://models.example.test/v1',
    credentialEnv: '',
    apiKey: 'sk-bulk-test-key',
    contextWindow: 128000,
    maxTokens: 16384,
    reasoning: false,
    input: ['text'],
  };
  const first = await store.upsertMany({
    ...provider,
    models: [
      { id: 'model-a', name: 'Model A' },
      { id: 'model-b', name: 'Model B' },
      { id: 'model-a', name: 'Model A duplicate' },
    ],
  });
  assert.equal(first.added, 2);
  assert.equal(first.skipped, 0);
  assert.deepEqual(first.providers, ['custom-9']);
  assert.equal(first.providerDetails[0].models, 2);
  assert.equal(first.providerDetails[0].name, 'Fetched provider');

  const second = await store.upsertMany({
    ...provider,
    models: [
      { id: 'model-a', name: 'Model A' },
      { id: 'model-c', name: 'Model C' },
    ],
  });
  assert.equal(second.added, 1);
  assert.equal(second.skipped, 1);

  const onDisk = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
  assert.deepEqual(
    onDisk.providers['custom-9'].models.map((model) => model.id),
    ['model-a', 'model-b', 'model-c'],
  );
  assert.equal(onDisk.providers['custom-9'].apiKey, 'sk-bulk-test-key');

  for (const bad of [
    { ...provider, models: [] },
    { ...provider, models: [{ id: 'a b', name: 'x' }] },
    { ...provider, models: [{ id: 'ok', name: 'x', extra: true }] },
    { ...provider, models: Array.from({ length: 129 }, (_, index) => ({ id: `model-${index}`, name: `M${index}` })) },
    { ...provider, models: [{ id: 'ok', name: 'x' }], unknown: true },
  ])
    await assert.rejects(store.upsertMany(bad), (error) => error.status === 400);
});

test('removes a whole provider configuration at once', async (t) => {
  const { agentHome, store } = await fixture(t);
  await store.upsertMany({
    provider: 'proxy',
    providerName: 'Local proxy',
    api: 'openai-completions',
    baseUrl: 'http://127.0.0.1:3425/v1',
    credentialEnv: '',
    apiKey: 'magpie',
    contextWindow: 128000,
    maxTokens: 16384,
    models: [
      { id: 'auto/one', name: 'One' },
      { id: 'auto/two', name: 'Two' },
    ],
  });
  await store.upsert(definition());
  const result = await store.removeProvider({ provider: 'proxy' });
  assert.equal(result.removedModels, 2);
  assert.deepEqual(result.providers, ['fixture']);
  const onDisk = JSON.parse(await readFile(join(agentHome, 'models.json'), 'utf8'));
  assert.equal(onDisk.providers.proxy, undefined);
  assert.ok(onDisk.providers.fixture);
  await assert.rejects(store.removeProvider({ provider: 'proxy' }), (error) => error.status === 404);
  await assert.rejects(store.removeProvider({ provider: 'proxy', all: true }), (error) => error.status === 400);
});

test('rejects unsafe definitions and never overwrites invalid JSON', async (t) => {
  const { store } = await fixture(t);
  const invalid = [
    definition({ provider: '__proto__' }),
    definition({ api: 'unknown-api' }),
    definition({ baseUrl: 'https://user:secret@example.test/v1' }),
    definition({ baseUrl: 'https://example.test/v1?api_key=secret' }),
    definition({ baseUrl: 'http://192.168.1.20:8080/v1' }),
    definition({ contextWindow: 100, maxTokens: 101 }),
    definition({ credentialEnv: 'not an env name' }),
    definition({ apiKey: '!echo should-never-run' }),
    definition({ provider: 'opencode', credentialEnv: 'OPENCODE_API_KEY' }),
  ];
  for (const value of invalid) await assert.rejects(store.upsert(value), (error) => error.status === 400);
  await store.upsert(definition());
  await assert.rejects(store.upsert(definition()), (error) => error.status === 409);
  await assert.rejects(
    store.upsert(
      definition({
        original: { provider: 'fixture', id: 'model-one' },
        baseUrl: 'https://attacker.example.test/v1',
      }),
    ),
    /protéger ses clés/,
  );

  const broken = '{ "providers": {';
  const separate = await fixture(t, { models: broken });
  await assert.rejects(separate.store.upsert(definition()), /JSON invalide/);
  assert.equal(await readFile(join(separate.agentHome, 'models.json'), 'utf8'), broken);
});
