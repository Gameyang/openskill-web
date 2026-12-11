import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, mkdir, readFile, rename, rm, stat, statfs, writeFile, readdir } from 'node:fs/promises';
import { cpus, homedir, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { CATALOG, VALID_TOOLS } from './catalog.mjs';

const exec = promisify(execFile);
const GIB = 1024 ** 3;
const MIB = 1024 ** 2;

export function resolveHome(overrideHome = null) {
  if (overrideHome) return resolve(overrideHome);
  if (process.env.OPENSKILL_RIVE_SVG_HOME) {
    return resolve(process.env.OPENSKILL_RIVE_SVG_HOME);
  }
  const base = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : join(homedir(), '.local', 'share');
  return join(base, 'OpenSkill', 'RiveSVG');
}

export async function exists(targetPath) {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

export function getManifestPath(home = resolveHome()) {
  return join(home, 'manifest.json');
}

export async function loadManifest(home = resolveHome()) {
  const path = getManifestPath(home);
  if (!(await exists(path))) {
    return { schemaVersion: 1, updatedAt: null, tools: {} };
  }
  const raw = await readFile(path, 'utf8');
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  return {
    schemaVersion: parsed?.schemaVersion ?? 1,
    updatedAt: parsed?.updatedAt ?? null,
    tools: parsed?.tools && typeof parsed.tools === 'object' ? parsed.tools : {},
  };
}

export async function saveManifest(home, manifest) {
  await mkdir(home, { recursive: true });
  const path = getManifestPath(home);
  const tmp = `${path}.${process.pid}.tmp`;
  const payload = {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    tools: manifest.tools ?? {},
  };
  await writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  await rename(tmp, path);
  return payload;
}

export async function execAllowNonZero(file, args, timeout = 15_000) {
  try {
    const { stdout, stderr } = await exec(file, args, {
      timeout,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, stdout: stdout ?? '', stderr: stderr ?? '' };
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    return {
      code: typeof error?.code === 'number' ? error.code : 1,
      stdout: error?.stdout ?? '',
      stderr: error?.stderr ?? error?.message ?? '',
    };
  }
}

async function freeDiskBytes(targetPath) {
  let probe = resolve(targetPath);
  while (!(await exists(probe))) {
    const parent = dirname(probe);
    if (parent === probe) break;
    probe = parent;
  }
  try {
    const fsStat = await statfs(probe);
    return Number(fsStat.bavail) * Number(fsStat.bsize);
  } catch {
    return null;
  }
}

async function hashFileSha256(filePath) {
  const hash = createHash('sha256');
  await pipeline(
    createReadStream(filePath),
    new Transform({
      transform(chunk, _enc, cb) {
        hash.update(chunk);
        cb();
      },
    }),
  );
  return hash.digest('hex').toLowerCase();
}

async function verifyExistingFile(filePath, expectedSize, expectedSha256) {
  if (!(await exists(filePath))) return false;
  const st = await stat(filePath);
  if (typeof expectedSize === 'number' && st.size !== expectedSize) return false;
  if (!expectedSha256) return true;
  const actual = await hashFileSha256(filePath);
  return actual === expectedSha256.toLowerCase();
}

async function downloadVerified({ destPath, url, expectedSize, expectedSha256, label }) {
  if (await verifyExistingFile(destPath, expectedSize, expectedSha256)) {
    console.error(`[cache] ${label} matches pinned SHA-256; reusing.`);
    return { cached: true, path: destPath, size: expectedSize, sha256: expectedSha256 };
  }

  await mkdir(dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  await rm(partPath, { force: true });

  console.error(`[download] Fetching ${label} (${expectedSize ? `${(expectedSize / MIB).toFixed(1)} MiB` : 'unknown size'})...`);
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) {
    throw new Error(`HTTP ${response.status} ${response.statusText} while fetching ${url}`);
  }

  const hash = createHash('sha256');
  let received = 0;
  let lastReport = Date.now();

  try {
    await pipeline(
      response.body,
      new Transform({
        transform(chunk, _enc, cb) {
          hash.update(chunk);
          received += chunk.length;
          const now = Date.now();
          if (now - lastReport >= 3_000) {
            lastReport = now;
            const pct = expectedSize ? ` (${((received / expectedSize) * 100).toFixed(1)}%)` : '';
            console.error(`[download] ${label}: ${(received / MIB).toFixed(1)} MiB${pct}`);
          }
          cb(null, chunk);
        },
      }),
      createWriteStream(partPath),
    );

    const actualSha = hash.digest('hex').toLowerCase();
    if (typeof expectedSize === 'number' && received !== expectedSize) {
      throw new Error(`Size mismatch for ${label}: expected ${expectedSize}, got ${received}`);
    }
    if (expectedSha256 && actualSha !== expectedSha256.toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${label}: expected ${expectedSha256}, got ${actualSha}`);
    }

    await rm(destPath, { force: true });
    await rename(partPath, destPath);
    console.error(`[verified] ${label} SHA-256 ok (${actualSha.slice(0, 12)}...).`);
    return { cached: false, path: destPath, size: received, sha256: actualSha };
  } catch (error) {
    await rm(partPath, { force: true }).catch(() => {});
    throw error;
  }
}

async function findFileRecursive(rootDir, targetFile) {
  if (!(await exists(rootDir))) return null;
  const entries = await readdir(rootDir, { withFileTypes: true });
  const wanted = targetFile.toLowerCase();
  for (const entry of entries) {
    const full = join(rootDir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === wanted) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const found = await findFileRecursive(join(rootDir, entry.name), targetFile);
    if (found) return found;
  }
  return null;
}

async function extractArchive(archivePath, targetDir) {
  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });
  const tarCmd = process.platform === 'win32' ? 'tar.exe' : 'tar';
  const isTarGz = /\.(?:tar\.gz|tgz)$/i.test(archivePath);
  const tarFlags = isTarGz ? ['-xzf', archivePath, '-C', targetDir] : ['-xf', archivePath, '-C', targetDir];
  await exec(tarCmd, tarFlags, {
    timeout: 120_000,
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
}

function parseVulkanSummary(text) {
  const devices = [];
  let current = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^GPU\d+:/.test(line)) {
      if (current) devices.push(current);
      current = {};
      continue;
    }
    const match = /^(apiVersion|driverVersion|vendorID|deviceID|deviceType|deviceName|driverID|driverInfo)\s*=\s*(.+)$/.exec(line);
    if (!match) continue;
    if (!current) current = {};
    const [, key, val] = match;
    if (key === 'deviceName' && current.deviceName) {
      devices.push(current);
      current = {};
    }
    current[key] = val.trim();
  }
  if (current && current.deviceName) devices.push(current);

  const unique = [];
  const seen = new Set();
  for (const dev of devices) {
    if (!dev.deviceName) continue;
    const sig = `${dev.deviceName}|${dev.deviceID ?? ''}`;
    if (seen.has(sig)) continue;
    seen.add(sig);
    unique.push(dev);
  }
  return unique;
}

async function queryWindowsVram() {
  if (process.platform !== 'win32') return [];
  const psScript = [
    "$base = 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';",
    "$items = Get-ChildItem $base -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\\d{4}$' } | ForEach-Object {",
    "  $p = Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue;",
    "  $raw = $p.'HardwareInformation.qwMemorySize';",
    "  $bytes = $null;",
    "  if ($raw -is [byte[]] -and $raw.Length -ge 8) { $bytes = [BitConverter]::ToUInt64($raw, 0) }",
    "  elseif ($null -ne $raw) { try { $bytes = [uint64]$raw } catch {} }",
    "  if ($p.DriverDesc) {",
    "    [PSCustomObject]@{ name = [string]$p.DriverDesc; vramBytes = $bytes; driverVersion = [string]$p.DriverVersion }",
    "  }",
    "};",
    "$items | ConvertTo-Json -Compress",
  ].join(' ');

  const res = await execAllowNonZero('powershell.exe', ['-NoProfile', '-Command', psScript], 10_000);
  if (!res || res.code !== 0 || !res.stdout.trim()) return [];
  try {
    const clean = res.stdout.trim().replace(/^\uFEFF/, '');
    const parsed = JSON.parse(clean);
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

export async function probeGpus() {
  const [vulkanRes, regAdapters] = await Promise.all([
    execAllowNonZero('vulkaninfo', ['--summary'], 8_000),
    queryWindowsVram(),
  ]);

  const vulkanDevices = vulkanRes ? parseVulkanSummary(`${vulkanRes.stdout}\n${vulkanRes.stderr}`) : [];
  const regMap = new Map(regAdapters.map(item => [item.name.toLowerCase(), item]));

  const gpus = [];
  const matched = new Set();

  for (const vk of vulkanDevices) {
    const reg = regMap.get(vk.deviceName.toLowerCase());
    if (reg) matched.add(vk.deviceName.toLowerCase());
    const vramBytes = reg?.vramBytes ?? null;
    gpus.push({
      name: vk.deviceName,
      vramGiB: typeof vramBytes === 'number' && vramBytes > 0 ? Number((vramBytes / GIB).toFixed(1)) : null,
      vulkanApiVersion: vk.apiVersion ?? null,
      driverInfo: vk.driverInfo ?? null,
      driverVersion: reg?.driverVersion ?? vk.driverVersion ?? null,
      deviceType: vk.deviceType ?? null,
    });
  }

  for (const reg of regAdapters) {
    if (matched.has(reg.name.toLowerCase())) continue;
    const vramBytes = reg?.vramBytes ?? null;
    gpus.push({
      name: reg.name,
      vramGiB: typeof vramBytes === 'number' && vramBytes > 0 ? Number((vramBytes / GIB).toFixed(1)) : null,
      vulkanApiVersion: null,
      driverInfo: null,
      driverVersion: reg.driverVersion ?? null,
      deviceType: null,
    });
  }

  return gpus;
}

export async function findHeadlessBrowser() {
  const envPath = process.env.OPENSKILL_RIVE_SVG_BROWSER;
  if (envPath && (await exists(envPath))) {
    return { name: 'custom', path: resolve(envPath) };
  }

  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const localApp = process.env.LOCALAPPDATA || '';

  const candidates = [
    { name: 'msedge', path: join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { name: 'msedge', path: join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe') },
    { name: 'chrome', path: join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    { name: 'chrome', path: join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe') },
    ...(localApp ? [{ name: 'chrome', path: join(localApp, 'Google', 'Chrome', 'Application', 'chrome.exe') }] : []),
  ];

  for (const cand of candidates) {
    if (await exists(cand.path)) return cand;
  }

  if (process.platform === 'win32') {
    for (const exe of ['msedge.exe', 'chrome.exe']) {
      const res = await execAllowNonZero('where.exe', [exe], 4_000);
      const found = res?.code === 0 ? res.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) : null;
      if (found && (await exists(found))) return { name: exe.replace(/\.exe$/i, ''), path: found };
    }
  }

  return null;
}

export async function detectDiscreteVulkanDevice(llamaServerExe) {
  const res = await execAllowNonZero(llamaServerExe, ['--list-devices'], 15_000);
  if (!res || res.code !== 0) {
    return { devices: [], selected: null };
  }
  const combined = `${res.stdout}\n${res.stderr}`;
  const devices = [];
  for (const rawLine of combined.split(/\r?\n/)) {
    const match = /^\s*(Vulkan\d+)\s*:\s*(.+?)\s*(?:\((\d+)\s*MiB,\s*(\d+)\s*MiB free\))?\s*$/.exec(rawLine);
    if (!match) continue;
    devices.push({
      id: match[1],
      rawName: match[2].trim(),
      totalMiB: match[3] ? Number(match[3]) : null,
      freeMiB: match[4] ? Number(match[4]) : null,
    });
  }

  const preferred = devices.find(d => /rx\s*\d+|radeon\s*rx|nvidia|geforce|rtx|arc\s*a/i.test(d.rawName))
    ?? devices.slice().sort((a, b) => (b.totalMiB ?? 0) - (a.totalMiB ?? 0))[0]
    ?? null;

  return { devices, selected: preferred };
}

export async function findRiveCli({ home: overrideHome = null, manifest: providedManifest = null } = {}) {
  const home = resolveHome(overrideHome);
  const manifest = providedManifest ?? (await loadManifest(home));
  const managedPath = manifest?.tools?.['rive-cli']?.exePath;
  if (managedPath && (await exists(managedPath))) {
    return { source: 'managed', path: resolve(managedPath) };
  }

  const envPath = process.env.OPENSKILL_RIVE_CLI;
  if (envPath && (await exists(envPath))) {
    return { source: 'env', path: resolve(envPath) };
  }

  const defaultUserRive = join(homedir(), '.rive', 'bin', process.platform === 'win32' ? 'rive.exe' : 'rive');
  if (await exists(defaultUserRive)) {
    return { source: 'system', path: defaultUserRive };
  }

  if (process.platform === 'win32') {
    const res = await execAllowNonZero('where.exe', ['rive.exe'], 4_000);
    const found = res?.code === 0 ? res.stdout.split(/\r?\n/).map(s => s.trim()).find(Boolean) : null;
    if (found && (await exists(found))) return { source: 'system', path: found };
  }

  return { source: null, path: null };
}

export async function getStatus({ home: overrideHome = null } = {}) {
  const home = resolveHome(overrideHome);
  const manifest = await loadManifest(home);
  const [freeBytes, gpus, browser, detectedRive] = await Promise.all([
    freeDiskBytes(home),
    probeGpus(),
    findHeadlessBrowser(),
    findRiveCli({ home, manifest }),
  ]);

  const cpuList = cpus();
  const vtracerInfo = manifest.tools?.vtracer ?? null;
  const rekhaInfo = manifest.tools?.rekha ?? null;
  const unlimitedInfo = manifest.tools?.['unlimited-svg'] ?? null;
  const riveCliInfo = manifest.tools?.['rive-cli'] ?? null;

  let detectedRiveVersion = detectedRive.source === 'managed' ? (riveCliInfo?.version ?? null) : null;
  if (detectedRive.path && !detectedRiveVersion) {
    const verRes = await execAllowNonZero(detectedRive.path, ['--version'], 5_000);
    if (verRes?.code === 0) {
      const m = /rive\s+([0-9A-Za-z._-]+)/i.exec(verRes.stdout);
      detectedRiveVersion = m ? m[1] : verRes.stdout.trim();
    }
  }

  const toolStates = {
    vtracer: {
      installed: Boolean(vtracerInfo?.exePath && (await exists(vtracerInfo.exePath))),
      version: vtracerInfo?.version ?? null,
      license: CATALOG.vtracer.license,
      exePath: vtracerInfo?.exePath ?? null,
    },
    rekha: {
      installed: Boolean(rekhaInfo?.exePath && (await exists(rekhaInfo.exePath))),
      version: rekhaInfo?.version ?? null,
      license: CATALOG.rekha.license,
      exePath: rekhaInfo?.exePath ?? null,
    },
    'unlimited-svg': {
      installed: Boolean(
        unlimitedInfo?.llamaServerExe &&
        unlimitedInfo?.modelPath &&
        unlimitedInfo?.mmprojPath &&
        (await exists(unlimitedInfo.llamaServerExe)) &&
        (await exists(unlimitedInfo.modelPath)) &&
        (await exists(unlimitedInfo.mmprojPath)),
      ),
      llamaCppVersion: unlimitedInfo?.llamaCppVersion ?? null,
      modelCommit: unlimitedInfo?.modelCommit ?? null,
      license: CATALOG.unlimitedSvg.license,
      llamaServerExe: unlimitedInfo?.llamaServerExe ?? null,
      modelPath: unlimitedInfo?.modelPath ?? null,
      mmprojPath: unlimitedInfo?.mmprojPath ?? null,
      vulkanDevice: unlimitedInfo?.vulkanDevice ?? null,
    },
    'rive-cli': {
      installed: Boolean(detectedRive.path),
      source: detectedRive.source,
      version: detectedRiveVersion,
      license: CATALOG.riveCli.license,
      exePath: detectedRive.path,
    },
  };

  const hasGpuVram6Plus = gpus.some(g => (g.vramGiB ?? 0) >= 6);
  const recommendedTools = hasGpuVram6Plus
    ? ['vtracer', 'rekha', 'unlimited-svg', 'rive-cli']
    : ['vtracer', 'rekha', 'rive-cli'];

  return {
    home,
    homeExists: await exists(home),
    freeGiB: typeof freeBytes === 'number' ? Number((freeBytes / GIB).toFixed(1)) : null,
    platform: `${process.platform}-${process.arch}`,
    nodeVersion: process.version,
    cpu: {
      model: cpuList[0]?.model?.trim() ?? null,
      logicalCores: cpuList.length,
    },
    ramGiB: Number((totalmem() / GIB).toFixed(1)),
    gpus,
    browser,
    tools: toolStates,
    recommendedTools,
  };
}

async function installArchiveBinary(spec, home, verify) {
  const manifest = await loadManifest(home);
  const existing = manifest.tools?.[spec.id];
  const toolDir = join(home, 'tools', `${spec.id}-${spec.version}`);

  let exePath = existing?.exePath && existing?.sha256 === spec.sha256 && (await exists(existing.exePath))
    ? existing.exePath
    : await findFileRecursive(toolDir, spec.exeName);

  if (!exePath) {
    const archivePath = join(home, 'downloads', spec.assetName);
    await downloadVerified({
      destPath: archivePath,
      url: spec.url,
      expectedSize: spec.size,
      expectedSha256: spec.sha256,
      label: `${spec.id} ${spec.version}`,
    });
    await extractArchive(archivePath, toolDir);
    exePath = await findFileRecursive(toolDir, spec.exeName);
    if (!exePath) {
      throw new Error(`Extraction succeeded but ${spec.exeName} was not found under ${toolDir}`);
    }
  } else {
    console.error(`[cache] ${spec.id} ${spec.version} binary ready at ${exePath}`);
  }

  let versionOutput = null;
  if (verify) {
    const flag = spec.id === 'rekha' ? '-version' : '--version';
    const verRes = await execAllowNonZero(exePath, [flag], 10_000);
    if (!verRes || verRes.code !== 0) {
      throw new Error(`Verification failed for ${exePath} ${flag} (exit ${verRes?.code ?? 'ENOENT'})`);
    }
    versionOutput = (verRes.stdout || verRes.stderr).trim();
  }

  return {
    id: spec.id,
    repo: spec.repo,
    version: spec.version,
    license: spec.license,
    sha256: spec.sha256,
    exePath,
    verifiedVersionOutput: versionOutput,
  };
}

async function installUnlimitedSvg(home, verify) {
  const freeBytes = await freeDiskBytes(home);
  if (typeof freeBytes === 'number' && freeBytes < 5.5 * GIB) {
    throw new Error(`Need at least 5.5 GiB free in ${home} for llama.cpp + Unlimited-SVG GGUF (found ${(freeBytes / GIB).toFixed(1)} GiB).`);
  }

  const llamaSpec = CATALOG.llamaCpp;
  const runtimeDir = join(home, 'runtime', `llama-${llamaSpec.version}-win-vulkan-x64`);
  let llamaServerExe = await findFileRecursive(runtimeDir, llamaSpec.exeName);

  if (!llamaServerExe) {
    const zipPath = join(home, 'downloads', llamaSpec.assetName);
    await downloadVerified({
      destPath: zipPath,
      url: llamaSpec.url,
      expectedSize: llamaSpec.size,
      expectedSha256: llamaSpec.sha256,
      label: `llama.cpp ${llamaSpec.version}`,
    });
    await extractArchive(zipPath, runtimeDir);
    llamaServerExe = await findFileRecursive(runtimeDir, llamaSpec.exeName);
    if (!llamaServerExe) {
      throw new Error(`Missing ${llamaSpec.exeName} after extracting ${zipPath}`);
    }
  } else {
    console.error(`[cache] llama.cpp ${llamaSpec.version} ready at ${llamaServerExe}`);
  }

  const uSpec = CATALOG.unlimitedSvg;
  const modelDir = join(home, 'models', 'markldn-Unlimited-SVG-GGUF', uSpec.shortCommit);
  const modelPath = join(modelDir, uSpec.model.name);
  const mmprojPath = join(modelDir, uSpec.mmproj.name);

  const manifest = await loadManifest(home);
  const existing = manifest.tools?.['unlimited-svg'];

  const ensureModelFile = async (fileSpec, destPath, prevSha, prevSize) => {
    if (!verify && prevSha === fileSpec.sha256 && prevSize === fileSpec.size && (await exists(destPath))) {
      const st = await stat(destPath);
      if (st.size === fileSpec.size) {
        console.error(`[cache] ${fileSpec.name} matches recorded size + manifest SHA-256; reusing.`);
        return;
      }
    }
    await downloadVerified({
      destPath,
      url: fileSpec.url,
      expectedSize: fileSpec.size,
      expectedSha256: fileSpec.sha256,
      label: fileSpec.name,
    });
  };

  await ensureModelFile(uSpec.model, modelPath, existing?.modelSha256, existing?.modelSize);
  await ensureModelFile(uSpec.mmproj, mmprojPath, existing?.mmprojSha256, existing?.mmprojSize);

  const vulkanInfo = await detectDiscreteVulkanDevice(llamaServerExe);

  return {
    id: 'unlimited-svg',
    llamaCppVersion: llamaSpec.version,
    llamaCppSha256: llamaSpec.sha256,
    llamaServerExe,
    modelRepo: uSpec.repo,
    modelCommit: uSpec.commit,
    modelSha256: uSpec.model.sha256,
    modelSize: uSpec.model.size,
    modelPath,
    mmprojSha256: uSpec.mmproj.sha256,
    mmprojSize: uSpec.mmproj.size,
    mmprojPath,
    license: uSpec.license,
    vulkanDevices: vulkanInfo.devices,
    vulkanDevice: vulkanInfo.selected,
  };
}

export async function installTools(requestedTools, { home: overrideHome = null, verify = false } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error(`Pinned binaries target win32-x64 (detected ${process.platform}-${process.arch}).`);
  }

  const tools = Array.from(new Set(requestedTools.map(t => t.trim()).filter(Boolean)));
  if (tools.length === 0) {
    throw new Error(`No tools requested. Specify one or more of: ${VALID_TOOLS.join(', ')}`);
  }
  for (const t of tools) {
    if (!VALID_TOOLS.includes(t)) {
      throw new Error(`Unknown tool "${t}". Valid options: ${VALID_TOOLS.join(', ')}`);
    }
  }

  const home = resolveHome(overrideHome);
  await mkdir(home, { recursive: true });

  const freeBytes = await freeDiskBytes(home);
  if (typeof freeBytes === 'number' && freeBytes < 100 * MIB) {
    throw new Error(`Insufficient free disk space in ${home} (${(freeBytes / MIB).toFixed(1)} MiB free).`);
  }

  const manifest = await loadManifest(home);
  const installed = {};

  for (const tool of tools) {
    if (tool === 'vtracer') {
      installed.vtracer = await installArchiveBinary(CATALOG.vtracer, home, verify);
      manifest.tools.vtracer = installed.vtracer;
    } else if (tool === 'rekha') {
      installed.rekha = await installArchiveBinary(CATALOG.rekha, home, verify);
      manifest.tools.rekha = installed.rekha;
    } else if (tool === 'unlimited-svg') {
      installed['unlimited-svg'] = await installUnlimitedSvg(home, verify);
      manifest.tools['unlimited-svg'] = installed['unlimited-svg'];
    } else if (tool === 'rive-cli') {
      installed['rive-cli'] = await installArchiveBinary(CATALOG.riveCli, home, verify);
      manifest.tools['rive-cli'] = installed['rive-cli'];
    }
  }

  const saved = await saveManifest(home, manifest);
  return {
    home,
    manifestPath: getManifestPath(home),
    verified: Boolean(verify),
    installed,
    manifestUpdatedAt: saved.updatedAt,
  };
}
