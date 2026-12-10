import { createHash, randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { link, mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { systemMemory } from './optimization.mjs';
import { legacyModel, normalizeModel } from './models.mjs';
import { legacyRuntime, normalizeRuntime, platform, target } from './runtimes.mjs';

const exec = promisify(execFile);
const appData = process.platform === 'win32'
  ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  : join(homedir(), 'Library', 'Application Support');
export const home = resolve(process.env.OPENSKILL_YUE2_HOME || join(appData, 'OpenSkill', 'YuE2'));
const selectionPath = join(home, 'selection.json');
const modelPath = model => join(home, 'models', model.revision);
function runtimePath(runtime) {
  const digest = runtime.archive.sha256 === legacyRuntime?.archive.sha256 ? '' : `-${runtime.archive.sha256.slice(0, 24)}`;
  return join(home, 'runtime', `${runtime.version}-${platform}${digest}`);
}

async function fileSize(path) {
  try {
    const info = await stat(path);
    return info.isFile() ? info.size : null;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

async function matches(path, source) {
  if (await fileSize(path) !== source.size) return false;
  const hash = createHash(source.sha256 ? 'sha256' : 'sha1');
  if (!source.sha256) hash.update(`blob ${source.size}\0`);
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex') === (source.sha256 ?? source.gitBlobSha1);
}

async function download(directory, source, reusablePath) {
  const path = join(directory, source.name);
  if (await matches(path, source)) return path;
  await mkdir(dirname(path), { recursive: true });
  if (reusablePath && await matches(reusablePath, source)) {
    try {
      await link(reusablePath, path);
      return path;
    } catch (error) {
      if (!['EEXIST', 'EXDEV', 'ENOTSUP', 'EPERM'].includes(error.code)) throw error;
      if (await matches(path, source)) return path;
    }
  }
  if (await freeBytes(directory) < source.size) throw new Error(`Insufficient disk space for ${source.name} in ${directory}`);
  const temporary = `${path}.${randomUUID()}.part`;
  console.error(`Downloading ${source.name} (${source.size} bytes)`);
  try {
    const response = await fetch(source.url, { signal: AbortSignal.timeout(45 * 60 * 1000) });
    if (!response.ok || !response.body) throw new Error(`Download failed for ${source.name} (HTTP ${response.status})`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(temporary, { flags: 'wx' }));
    if (!await matches(temporary, source)) throw new Error(`Size or digest mismatch for ${source.name}`);
    try {
      if (!await matches(path, source)) await rename(temporary, path);
    } catch (error) {
      if (!await matches(path, source)) throw error;
    }
    return path;
  } finally {
    await rm(temporary, { force: true });
  }
}

async function locateRuntime(directory) {
  const executable = join(directory, target.executable);
  return await fileSize(executable) ? executable : null;
}

export async function run(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, windowsHide: true, stdio: ['ignore', process.stderr, 'pipe'] });
    let diagnostics = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      process.stderr.write(chunk);
      diagnostics = (diagnostics + chunk).slice(-16000);
    });
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) resolve();
      else {
        const error = new Error(`${command} exited with ${signal || code}`);
        error.diagnostics = diagnostics;
        reject(error);
      }
    });
  });
}

async function installRuntime(runtime) {
  const runtimeDirectory = runtimePath(runtime);
  if (await locateRuntime(runtimeDirectory)) return;
  const archive = await download(join(home, 'downloads'), runtime.archive);
  await mkdir(dirname(runtimeDirectory), { recursive: true });
  const scratch = await mkdtemp(join(dirname(runtimeDirectory), 'extract-'));
  try {
    await run(process.platform === 'win32' ? 'tar.exe' : 'tar', ['-xf', archive, '-C', scratch]);
    if (!await locateRuntime(scratch)) throw new Error('The audio.cpp archive did not contain its CLI');
    try {
      await rename(scratch, runtimeDirectory);
    } catch (error) {
      if (await locateRuntime(runtimeDirectory)) return;
      if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(error.code)) throw error;
      const backup = `${runtimeDirectory}.incomplete-${randomUUID()}`;
      await rename(runtimeDirectory, backup);
      await rename(scratch, runtimeDirectory);
      console.error(`Previous incomplete runtime was moved to ${backup}`);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function accelerator(executable) {
  try {
    const { stdout } = await exec(executable, ['--list-devices', '--json'], {
      cwd: dirname(executable), timeout: 30_000, windowsHide: true,
    });
    const { devices } = JSON.parse(stdout);
    const matching = devices.filter(device => device.backend === target.backend);
    matching.sort((first, second) => (second.memory?.total_bytes || 0) - (first.memory?.total_bytes || 0));
    if (matching.length) return { device: matching[0] };
    return { device: null, diagnostic: `No ${target.backend} accelerator detected. Check the GPU driver.` };
  } catch (error) {
    return { device: null, diagnostic: `Could not query ${target.backend} devices: ${error.message}` };
  }
}

async function freeBytes(path) {
  for (let directory = path;; directory = dirname(directory)) {
    try {
      const disk = await statfs(directory);
      return disk.bavail * disk.bsize;
    } catch (error) {
      if (error.code !== 'ENOENT' || dirname(directory) === directory) throw error;
    }
  }
}

async function activeSelection() {
  const json = await readFile(selectionPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (json === null) return { model: legacyModel, runtime: legacyRuntime };
  const selection = JSON.parse(json);
  const runtime = normalizeRuntime(selection.runtime);
  if (target && !runtime) throw new Error(`Installed audio.cpp selection is invalid: ${selectionPath}`);
  return { model: normalizeModel(selection.model), runtime };
}

export async function status(selection) {
  const { model, runtime } = selection ?? await activeSelection();
  const modelDirectory = modelPath(model);
  const executable = runtime ? await locateRuntime(runtimePath(runtime)) : null;
  const missing = [];
  for (const asset of model.assets) {
    if (await fileSize(join(modelDirectory, asset.name)) !== asset.size) missing.push(asset.name);
  }
  const modelBytes = model.assets.reduce((bytes, asset) => bytes + asset.size, 0);
  const hardware = executable ? await accelerator(executable) : { device: null };
  if (!target) hardware.diagnostic = `No packaged runtime for ${platform}. Use Windows x64 or native Apple Silicon Node.js.`;
  const installed = Boolean(executable && missing.length === 0);
  return {
    platform, home, backend: target?.backend ?? null, runtimeVersion: runtime?.version ?? null,
    modelRevision: model.revision, modelVariant: model.variant, modelName: model.modelName, modelDirectory,
    model, runtime,
    freeBytes: await freeBytes(home), modelBytes, executable, missing, installed,
    ...hardware, memory: systemMemory(), ready: installed && Boolean(hardware.device),
  };
}

export async function prepareRuntime({ runtime, model }) {
  if (!target) throw new Error(`No packaged runtime for ${platform}. Use Windows x64 or native Apple Silicon Node.js.`);
  await mkdir(home, { recursive: true });
  if (!await locateRuntime(runtimePath(runtime)) && await freeBytes(home) < runtime.archive.size * 3) {
    throw new Error(`Insufficient disk space to extract ${runtime.archive.name} in ${home}`);
  }
  await installRuntime(runtime);
  const state = await status({ runtime, model });
  if (!state.device) throw new Error(state.diagnostic);
  return state;
}

export async function installModel(selection, previous) {
  const directory = modelPath(selection.model);
  for (const asset of selection.model.assets) {
    const cached = previous.model.revision === selection.model.revision
      ? undefined : join(previous.modelDirectory, asset.name);
    await download(directory, asset, cached);
  }
  return status(selection);
}

export async function activateModel({ model, runtime }) {
  const temporary = `${selectionPath}.${randomUUID()}.part`;
  try {
    await writeFile(temporary, `${JSON.stringify({ model, runtime }, null, 2)}\n`, { flag: 'wx' });
    await rename(temporary, selectionPath);
  } finally {
    await rm(temporary, { force: true });
  }
}
