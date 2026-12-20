import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
// The GNU-built Windows exe loads WebView2Loader.dll at runtime. It must ship
// next to prime-agent-studio.exe, so tauri.conf.json bundles this tracked copy.
const webview2Dll = join(root, 'src-tauri', 'WebView2Loader.dll');
if (!existsSync(webview2Dll)) {
  const fallback = join(root, 'src-tauri', 'target', 'release', 'WebView2Loader.dll');
  if (!existsSync(fallback))
    throw new Error(`Missing ${webview2Dll}; the installer would crash without WebView2Loader.dll.`);
  const { copyFileSync } = await import('node:fs');
  copyFileSync(fallback, webview2Dll);
}
const env = { ...process.env };
env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD ??= '';
// Updater signing is optional: without a key (and with
// createUpdaterArtifacts=false in tauri.conf.json) the build produces a
// plain unsigned installer, just like the upstream releases.
const localKey = join(homedir(), '.tauri', 'prime-agent-studio.key');
if (!env.TAURI_SIGNING_PRIVATE_KEY && existsSync(localKey)) env.TAURI_SIGNING_PRIVATE_KEY = localKey;
const result = spawnSync(
  process.execPath,
  [join(root, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', ...args],
  { cwd: root, env, stdio: 'inherit', windowsHide: true },
);
if (result.error) throw result.error;
if (result.status === 0 && !args.includes('--no-bundle') && !args.includes('--help') && !args.includes('-h')) {
  const nsi = join(root, 'src-tauri', 'target', 'release', 'nsis', 'x64', 'installer.nsi');
  if (!existsSync(nsi) || !readFileSync(nsi, 'utf8').includes('WebView2Loader.dll'))
    throw new Error('Desktop build finished without bundling WebView2Loader.dll; installer would crash on start.');
  const { buildDesktopPortable } = await import('./build-desktop-portable.mjs');
  const portable = buildDesktopPortable();
  console.log(`Portable zip: ${portable.zipPath} (${(portable.size / 1024 / 1024).toFixed(1)} MB)`);
}
process.exitCode = result.status ?? 1;
