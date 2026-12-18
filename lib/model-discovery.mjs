import { formatMessage as tr } from '../public/i18n-core.js';
import { HttpError } from './store.mjs';

const MAX_MODELS = 4000;
const MAX_BYTES = 8 * 1024 * 1024;
const ENV_NAME = /^[A-Z][A-Z0-9_]{1,127}$/;

function cleanUrl(value) {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x20\x7f]/.test(value))
    throw new HttpError(400, tr('server.adresse_api_invalide'));
  let url;
  try {
    url = new URL(value.trim());
  } catch {
    throw new HttpError(400, tr('server.adresse_api_invalide'));
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
    throw new HttpError(400, tr('server.utilisez_une_adresse_http_s_sans_identifiants_parametres_ni_frag'));
  const hostname = url.hostname
      .replace(/^\[|\]$/g, '')
      .replace(/\.$/, '')
      .toLowerCase(),
    loopback =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname === '::1' ||
      hostname.startsWith('127.');
  if (url.protocol === 'http:' && !loopback)
    throw new HttpError(400, 'HTTPS est requis, sauf pour un service local sur cet ordinateur.');
  return url.toString().replace(/\/$/, '');
}

function resolveSecret(value, env = {}) {
  if (typeof value !== 'string' || !value) return '';
  if (ENV_NAME.test(value)) return typeof env[value] === 'string' ? env[value] : '';
  return value;
}

function modelsEndpoint(baseUrl, api) {
  const base = baseUrl.replace(/\/+$/, '');
  if (api === 'google-generative-ai') return base.endsWith('/v1') ? `${base}/models` : `${base}/v1beta/models`;
  if (api === 'anthropic-messages') return base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
  return `${base}/models`;
}

function modelList(payload, api) {
  const rows = Array.isArray(payload)
    ? payload
    : Array.isArray(payload?.data)
      ? payload.data
      : Array.isArray(payload?.models)
        ? payload.models
        : Array.isArray(payload?.result?.data)
          ? payload.result.data
          : [];
  const seen = new Set(),
    models = [];
  for (const row of rows) {
    const raw = typeof row === 'string' ? row : row?.id ?? row?.name ?? row?.model;
    if (typeof raw !== 'string') continue;
    let id = raw.trim();
    if (api === 'google-generative-ai') id = id.replace(/^models\//, '');
    if (!id || id.length > 300 || /[\s\x00-\x1f\x7f]/u.test(id) || seen.has(id)) continue;
    seen.add(id);
    const label =
      (typeof row === 'object' && (row.display_name || row.displayName || row.name)) || id;
    models.push({ id, name: String(label).slice(0, 200) });
    if (models.length >= MAX_MODELS) break;
  }
  return models.sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Read the model list a provider exposes. Never throws raw network errors:
 * every failure becomes an HttpError with a message the UI can show.
 */
export async function fetchProviderModels({
  baseUrl,
  api = 'openai-completions',
  apiKey,
  credentialEnv,
  env = process.env,
  timeoutMs = 25_000,
} = {}) {
  const url = cleanUrl(baseUrl);
  const key = resolveSecret(apiKey, env) || (typeof credentialEnv === 'string' ? env[credentialEnv] || '' : '');
  const endpoint = new URL(modelsEndpoint(url, api));
  const headers = { accept: 'application/json' };
  if (api === 'anthropic-messages') {
    if (key) headers['x-api-key'] = key;
    headers['anthropic-version'] = '2023-06-01';
    endpoint.searchParams.set('limit', '1000');
  } else if (api === 'google-generative-ai') {
    if (key) endpoint.searchParams.set('key', key);
    endpoint.searchParams.set('pageSize', '1000');
  } else if (key) headers.authorization = `Bearer ${key}`;

  let response;
  try {
    response = await fetch(endpoint, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const timeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
    throw new HttpError(504, tr(timeout ? 'server.delai_depasse_pour_la_liste_des_modeles' : 'server.impossible_de_lire_la_liste_des_modeles'));
  }
  if (!response.ok) {
    const hint =
      response.status === 401 || response.status === 403
        ? 'server.la_cle_est_refusee_par_le_fournisseur'
        : response.status === 404
          ? 'server.cette_adresse_n_expose_pas_de_liste_de_modeles'
          : 'server.le_fournisseur_a_refuse_la_liste_des_modeles';
    throw new HttpError(response.status >= 500 ? 502 : 400, tr(hint, { value1: String(response.status) }));
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new HttpError(502, tr('server.reponse_du_fournisseur_trop_volumineuse'));
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new HttpError(502, tr('server.reponse_du_fournisseur_invalide'));
  }
  const models = modelList(payload, api);
  if (!models.length) throw new HttpError(404, tr('server.aucun_modele_renvoye_par_le_fournisseur'));
  return { baseUrl: url, models, count: models.length };
}