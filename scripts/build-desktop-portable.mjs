import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function buildDesktopPortable() {
  const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
  const exe = join(root, 'src-tauri', 'target', 'release', 'prime-agent-studio.exe');
  const dllCandidates = [
    join(root, 'src-tauri', 'WebView2Loader.dll'),
    join(root, 'src-tauri', 'target', 'release', 'WebView2Loader.dll'),
  ];
  const dll = dllCandidates.find((path) => existsSync(path));
  const backend = join(root, '.desktop-build');

  if (!existsSync(exe)) throw new Error(`Missing desktop executable: ${exe}. Run the desktop build first.`);
  if (!dll) throw new Error('Missing WebView2Loader.dll; the portable build would fail to start.');
  if (!existsSync(join(backend, 'node.exe')) || !existsSync(join(backend, 'studio', 'server.mjs')))
    throw new Error('Missing .desktop-build resources. Run the desktop build first.');
  const resource = JSON.parse(readFileSync(join(backend, 'desktop-resource.json'), 'utf8'));
  if (resource.version !== version)
    throw new Error(`Desktop resources are ${resource.version}, expected ${version}. Rebuild desktop resources first.`);

  const bundleDir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'portable');
  const folderName = `Futura_${version}_x64-portable`;
  const stage = join(bundleDir, folderName);
  const zipPath = join(bundleDir, `${folderName}.zip`);
  rmSync(stage, { recursive: true, force: true });
  rmSync(zipPath, { force: true });
  mkdirSync(stage, { recursive: true });

  cpSync(exe, join(stage, 'prime-agent-studio.exe'));
  cpSync(dll, join(stage, 'WebView2Loader.dll'));
  cpSync(backend, join(stage, 'backend'), { recursive: true });
  writeFileSync(
    join(stage, 'README.txt'),
    '\uFEFF' +
      `未来 Futura ${version} 免安装版（Windows x64）\r\n\r\n` +
      '使用方法：\r\n' +
      '1. 把整个文件夹解压到任意目录。\r\n' +
      '2. 双击 prime-agent-studio.exe 启动，不需要安装。\r\n' +
      '3. 不用时直接删除文件夹即可。\r\n\r\n' +
      '说明：\r\n' +
      '- 数据和设置保存在 %LOCALAPPDATA%\\com.primeagent.studio，与安装版共用，切换不会丢数据。\r\n' +
      '- 需要系统已有 Microsoft Edge WebView2 运行时（Windows 11 和大多数 Windows 10 自带）。\r\n' +
      '- 本程序未签名，首次运行若提示“Windows 已保护你的电脑”，点“更多信息”→“仍要运行”。\r\n',
    'utf8',
  );

  let result = spawnSync('tar.exe', ['-a', '-c', '-f', `${folderName}.zip`, folderName], {
    cwd: bundleDir,
    windowsHide: true,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0) {
    rmSync(zipPath, { force: true });
    const ps = spawnSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Compress-Archive -LiteralPath '${stage.replaceAll("'", "''")}' -DestinationPath '${zipPath.replaceAll("'", "''")}' -CompressionLevel Optimal -Force`,
      ],
      { windowsHide: true, stdio: 'inherit' },
    );
    if (ps.error || ps.status !== 0) throw ps.error ?? new Error('Could not create portable zip');
  }
  if (!existsSync(zipPath)) throw new Error('Portable zip was not produced');
  return { zipPath, stage, size: statSync(zipPath).size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { zipPath, size } = buildDesktopPortable();
  console.log(`Portable zip: ${zipPath} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}