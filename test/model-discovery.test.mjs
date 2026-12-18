import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { fetchProviderModels } from '../lib/model-discovery.mjs';

async function stub(t, handler) {
  const server = createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}/v1`;
}

test('reads an OpenAI-compatible model list with the resolved key', async (t) => {
  let seen;
  const baseUrl = await stub(t, (req, res) => {
    seen = { url: req.url, authorization: req.headers.authorization };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'gpt-test' }, { id: 'gpt-test' }, { id: 'claude-test', name: 'ignored' }] }));
  });
  const result = await fetchProviderModels({ baseUrl, apiKey: 'sk-local', env: {} });
  assert.equal(seen.url, '/v1/models');
  assert.equal(seen.authorization, 'Bearer sk-local');
  assert.deepEqual(result.models.map((model) => model.id), ['claude-test', 'gpt-test']);
  assert.equal(result.count, 2);
});

test('resolves an environment variable credential', async (t) => {
  let authorization;
  const baseUrl = await stub(t, (req, res) => {
    authorization = req.headers.authorization;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ models: [{ id: 'a' }] }));
  });
  await fetchProviderModels({ baseUrl, credentialEnv: 'TEST_PROVIDER_KEY', env: { TEST_PROVIDER_KEY: 'sk-env' } });
  assert.equal(authorization, 'Bearer sk-env');
});

test('reports provider refusals and missing endpoints as readable errors', async (t) => {
  const unauthorized = await stub(t, (req, res) => {
    res.writeHead(401, { 'content-type': 'application/json' });
    res.end('{"error":"bad key"}');
  });
  await assert.rejects(fetchProviderModels({ baseUrl: unauthorized, apiKey: 'nope' }), (error) => {
    assert.equal(error.status, 400);
    assert.match(error.message, /401/);
    return true;
  });
  const missing = await stub(t, (req, res) => {
    res.writeHead(404);
    res.end('not found');
  });
  await assert.rejects(fetchProviderModels({ baseUrl: missing, apiKey: 'k' }), /HTTP 404/);
  const empty = await stub(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"data":[]}');
  });
  await assert.rejects(fetchProviderModels({ baseUrl: empty, apiKey: 'k' }), (error) => error.status === 404);
});

test('rejects plaintext remote endpoints and keeps loopback http', async (t) => {
  await assert.rejects(fetchProviderModels({ baseUrl: 'http://models.example.test/v1' }), /HTTPS/);
  const baseUrl = await stub(t, (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'local' }] }));
  });
  const result = await fetchProviderModels({ baseUrl });
  assert.deepEqual(result.models, [{ id: 'local', name: 'local' }]);
});