import { relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformStudioResponsesImages } from './studio-rpc-hook.mjs';

let packageRoot;
export function initialize(data) {
  packageRoot = data.packageRoot;
}

export async function load(url, context, nextLoad) {
  const result = await nextLoad(url, context);
  if (!packageRoot || !url.startsWith('file:') || result.format !== 'module') return result;
  const path = relative(packageRoot, fileURLToPath(url)).replaceAll('\\', '/');
  if (!/^dist\/bundle\/[^/]+\.m?js$/.test(path)) return result;
  const source =
    typeof result.source === 'string' ? result.source : Buffer.from(result.source).toString('utf8');
  const images = transformStudioResponsesImages(source);
  return images.changed ? { ...result, source: images.source } : result;
}