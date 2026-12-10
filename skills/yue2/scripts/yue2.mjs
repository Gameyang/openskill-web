import { randomInt, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { activateModel, home, installModel, prepareRuntime, run, status } from './install.mjs';
import { inspectModels, sameAssets } from './models.mjs';
import { memoryFailure, optimization, optimizationArgs } from './optimization.mjs';
import { inspectRuntime } from './runtimes.mjs';

const usage = `Usage:
  node scripts/yue2.mjs status
  node scripts/yue2.mjs models [--probe] [--revision <commit>]
  node scripts/yue2.mjs setup [--latest] [--revision <commit>] [--variant q4|q8|bf16] [--runtime <tag>] [--verify]
  node scripts/yue2.mjs generate --request <json> [--preset <name>] [--out <new-directory>] [--profile auto|low-memory]
  node scripts/yue2.mjs generate --preset <name> [--out <new-directory>] [--profile auto|low-memory]`;

const tuningPath = join(home, 'low-memory-device.json');
const defaultCot = 'full';

async function readRequest(path) {
  const request = JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Request must be a JSON object');
  for (const key of Object.keys(request)) {
    if (!['style', 'lyrics', 'seed', 'seconds', 'cot'].includes(key)) throw new Error(`Unknown request field: ${key}`);
  }
  if (typeof request.style !== 'string' || !request.style.trim()) throw new Error('Request needs a nonempty style');
  if (request.lyrics !== undefined && typeof request.lyrics !== 'string') throw new Error('lyrics must be a string');
  const cot = request.cot === undefined ? defaultCot : request.cot;
  if (!['full', 'melody', 'off'].includes(cot)) throw new Error('cot must be full, melody, or off');
  const seed = request.seed === undefined ? randomInt(2 ** 31) : request.seed;
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('seed must be a nonnegative safe integer');
  if (request.seconds !== undefined) {
    const tokens = Math.round(request.seconds * 25);
    if (typeof request.seconds !== 'number' || !Number.isSafeInteger(tokens) || tokens < 1) {
      throw new Error('seconds must be a positive number covering at least one 25 Hz codec frame');
    }
  }
  return { style: request.style.trim(), lyrics: request.lyrics?.trim() || '[Instrumental]', cot, seed,
    ...(request.seconds === undefined ? {} : { seconds: request.seconds }) };
}

function presetLocation(name) {
  if (name === undefined) return null;
  if (!/^[a-z0-9][a-z0-9-]{0,47}$/i.test(name) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) {
    throw new Error('Preset names use 1–48 letters, digits, or hyphens and start with a letter or digit');
  }
  return join(home, 'presets', `${name.toLowerCase()}.json`);
}

const asJson = value => `${JSON.stringify(value, null, 2)}\n`;

async function writeJsonAtomically(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${randomUUID()}.part`;
  try {
    await writeFile(temporary, asJson(value), { flag: 'wx' });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function deviceKey(state) {
  const key = [state.platform, state.backend, state.device.name, state.device.description,
    state.device.memory?.total_bytes, state.runtimeVersion, state.modelRevision];
  if (state.modelVariant !== 'q4') key.push(state.modelVariant);
  return key.join('|');
}

async function chooseOptimization(state, requested = 'auto') {
  if (!state.device) return null;
  if (requested === 'low-memory') return optimization(state.device, state.memory, 'requested low-memory profile');
  const saved = await readFile(tuningPath, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  let reason = '';
  if (saved.trim() === JSON.stringify(deviceKey(state))) reason = 'previous low-memory retry succeeded on this device';
  return optimization(state.device, state.memory, reason);
}

async function outputDirectory(path) {
  if (path !== undefined) {
    if (!path) throw new Error('--out needs a new directory path');
    const output = resolve(path);
    await mkdir(dirname(output), { recursive: true });
    await mkdir(output);
    return output;
  }
  const runs = join(home, 'runs');
  await mkdir(runs, { recursive: true });
  return mkdtemp(join(runs, 'song-'));
}

async function waveDuration(path) {
  const file = await open(path, 'r');
  try {
    const size = (await file.stat()).size;
    const header = Buffer.alloc(12);
    await file.read(header, 0, header.length, 0);
    if (header.toString('ascii', 0, 4) !== 'RIFF' || header.toString('ascii', 8, 12) !== 'WAVE') {
      throw new Error(`Runtime did not produce a RIFF WAV at ${path}`);
    }
    const chunk = Buffer.alloc(8);
    let byteRate;
    let dataBytes;
    for (let offset = 12; offset + 8 <= size && (!byteRate || !dataBytes);) {
      await file.read(chunk, 0, 8, offset);
      const type = chunk.toString('ascii', 0, 4);
      const length = chunk.readUInt32LE(4);
      if (offset + 8 + length > size) break;
      if (type === 'fmt ' && length >= 16) {
        await file.read(chunk, 0, 4, offset + 16);
        byteRate = chunk.readUInt32LE(0);
      }
      if (type === 'data') dataBytes = length;
      offset += 8 + length + (length % 2);
    }
    if (!byteRate || !dataBytes) throw new Error(`WAV is incomplete or empty: ${path}`);
    return dataBytes / byteRate;
  } finally {
    await file.close();
  }
}

async function render(state, request, options = {}) {
  if (!state.ready) throw new Error(state.diagnostic || 'YuE2 runtime or model is missing. Run status and setup first.');
  const output = await outputDirectory(options.out);
  const requestPath = join(output, 'request.json');
  const wav = join(output, 'song.wav');
  await writeFile(requestPath, asJson(request), { flag: 'wx' });

  const args = [
    '--task', 'gen', '--family', 'yue2', '--model', state.modelDirectory, '--backend', state.backend,
    '--device-name', state.device.name,
    '--session-option', `yue2.model_gguf=${state.modelName}`,
    '--session-option', `yue2.vae_gguf=${state.model.vaeName}`,
    '--lyrics', request.lyrics, '--request-option', `style=${request.style}`,
    '--request-option', `cot=${request.cot}`, '--seed', String(request.seed), '--out', wav,
  ];
  if (request.seconds !== undefined) {
    const tokens = Math.round(request.seconds * 25);
    args.push('--request-option', `semantic_max_tokens=${tokens}`,
      '--request-option', `semantic_min_tokens=${Math.min(200, tokens)}`);
  }
  let settings = await chooseOptimization(state, options.profile);
  const attempt = () => {
    console.error(`Generating with ${state.backend}, ${settings.profile}, cot=${request.cot}. Output directory: ${output}`);
    return run(state.executable, [...args, ...optimizationArgs(settings)], { cwd: dirname(state.executable) });
  };
  const started = performance.now();
  let retriedForMemory = false;
  try {
    try {
      await attempt();
    } catch (error) {
      if (settings.profile === 'low-memory' || !memoryFailure(error)) throw error;
      console.error('Memory allocation failed. Retrying with smaller windows and tiles.');
      settings = optimization(state.device, state.memory, 'memory allocation failure on balanced profile');
      retriedForMemory = true;
      await rm(wav, { force: true });
      await attempt();
    }
  } catch (error) {
    if (memoryFailure(error)) {
      throw new Error('YuE2 could not allocate memory with the low-memory profile. Free GPU or system memory, or try a shorter request.');
    }
    throw error;
  }
  const result = {
    wav, durationSeconds: await waveDuration(wav), cot: request.cot, seed: request.seed, request: requestPath,
    generationSeconds: (performance.now() - started) / 1000, optimization: settings, retriedForMemory,
    runtimeVersion: state.runtimeVersion, modelRevision: state.modelRevision,
    modelVariant: state.modelVariant, modelName: state.modelName, backend: state.backend,
  };
  if (retriedForMemory) {
    await writeJsonAtomically(tuningPath, deviceKey(state)).catch(error => {
      console.error(`Could not save the low-memory preference: ${error.message}`);
    });
  }
  return result;
}

async function catalog(options) {
  validateModelOptions(options);
  const initial = await status();
  const state = options.probe ? await prepareRuntime(initial).catch(error => ({
    ...initial, probeError: error.message,
  })) : initial;
  const [models, release] = await Promise.all([
    inspectModels({ ...state, model: state.installed ? state.model : null }, options.revision),
    inspectRuntime().catch(error => ({ candidate: null, reason: error.message })),
  ]);
  return {
    ...models, release, platform: state.platform, device: state.device, memory: state.memory, freeBytes: state.freeBytes,
    ...(state.probeError ? { probeError: state.probeError } : {}),
    active: state.installed ? { modelRevision: state.modelRevision, modelVariant: state.modelVariant,
      runtimeVersion: state.runtimeVersion } : null,
  };
}

function validateModelOptions({ revision, variant }) {
  if (revision !== undefined && !/^[a-f0-9]{40}$/i.test(revision)) {
    throw new Error('YuE2 revision must be a full 40-character Git commit');
  }
  if (variant !== undefined && !['q4', 'q8', 'bf16'].includes(variant)) {
    throw new Error('Use --variant q4, q8, or bf16');
  }
}

async function setup(options) {
  validateModelOptions(options);
  const previous = await status();
  let runtime = previous.runtime;
  if (options.runtime) {
    const release = await inspectRuntime(options.runtime);
    if (!release.candidate) throw new Error(release.reason || `No verified platform archive for ${options.runtime}`);
    runtime = release.candidate;
  }
  const probed = await prepareRuntime({ runtime, model: previous.model });
  let model = previous.model;
  let evaluatedRevision = null;
  let selectionReason = previous.installed ? 'reuse the installed model selection' : 'use the pinned baseline model';
  const explicitModel = options.latest || options.revision || options.variant;
  if (explicitModel) {
    const models = await inspectModels(probed, options.revision);
    evaluatedRevision = models.revision;
    const variant = options.variant || models.recommendedVariant;
    const candidate = models.candidates.find(entry => entry.model.variant === variant);
    if (!candidate) throw new Error(`No complete supported ${variant || 'model'} package at Hugging Face revision ${models.revision}`);
    model = candidate.model;
    selectionReason = options.variant ? `agent selected ${variant}: ${candidate.reason}` : candidate.reason;
    if (previous.installed && !options.revision && sameAssets(previous.model, model)) {
      model = previous.model;
      selectionReason = 'latest evaluated package uses the installed artifact contents';
    }
  }
  const changed = !previous.ready || model.revision !== previous.modelRevision || model.variant !== previous.modelVariant
    || runtime.version !== previous.runtimeVersion || runtime.archive.sha256 !== previous.runtime.archive.sha256;
  const state = await installModel({ runtime, model }, previous);
  const verification = changed || options.verify ? await render(state, {
    style: 'Instrumental game theme, soft plucked strings and light hand drum',
    lyrics: '[Instrumental]', cot: defaultCot, seed: 42, seconds: 4,
  }) : null;
  if (changed || (explicitModel && verification)) await activateModel({ runtime, model });
  return { ...state, evaluatedRevision, selectionReason,
    optimization: verification?.optimization ?? await chooseOptimization(state), verification };
}

async function generate(options) {
  if (options.profile && !['auto', 'low-memory'].includes(options.profile)) throw new Error('Use --profile auto or low-memory');
  const preset = presetLocation(options.preset);
  const input = options.request || preset;
  if (!input) throw new Error('Pass --request <json> or --preset <name>');
  const request = await readRequest(input).catch(error => {
    if (error.code === 'ENOENT' && !options.request) {
      throw new Error(`Preset ${options.preset} is missing. Create it with generate --request <json> --preset ${options.preset}.`);
    }
    throw error;
  });
  const result = { ...await render(await status(), request, options), preset };
  const output = dirname(result.wav);
  await writeFile(join(output, 'result.json'), asJson(result), { flag: 'wx' });
  if (preset && options.request) await writeJsonAtomically(preset, request);
  return result;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === '--help') {
    console.log(usage);
    return;
  }
  if (command === 'status' && args.length === 0) {
    const state = await status();
    console.log(asJson({ ...state, optimization: await chooseOptimization(state) }).trimEnd());
  } else if (command === 'models') {
    const { values } = parseArgs({ args, options: { probe: { type: 'boolean' }, revision: { type: 'string' } } });
    console.log(asJson(await catalog(values)).trimEnd());
  } else if (command === 'setup') {
    const { values } = parseArgs({ args, options: {
      verify: { type: 'boolean' }, latest: { type: 'boolean' }, revision: { type: 'string' },
      variant: { type: 'string' }, runtime: { type: 'string' },
    } });
    console.log(asJson(await setup(values)).trimEnd());
  } else if (command === 'generate') {
    const { values } = parseArgs({ args, options: {
      request: { type: 'string' }, preset: { type: 'string' }, out: { type: 'string' }, profile: { type: 'string' },
    } });
    console.log(asJson(await generate(values)).trimEnd());
  } else throw new Error(usage);
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  console.log(asJson({ error: error.message }).trimEnd());
  process.exitCode = 1;
}
