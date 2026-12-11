#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { CATALOG, VALID_ENGINES, VALID_PROFILES, VALID_TOOLS, buildTracePreset } from './catalog.mjs';
import {
  cropPart,
  getImageSize,
  matteWhite,
  renderSvgPreview,
  scoreFidelity,
  upscaleImage,
} from './imaging.mjs';
import { exists, getStatus, installTools, loadManifest, resolveHome } from './install.mjs';
import { assembleRiveSvg, extractPartsPlan, normalizeSvgForRive } from './svg-tools.mjs';
import { buildRiveProject, launchRivePreview } from './rive-project.mjs';
import { runUnlimitedSvg } from './unlimited-svg.mjs';

const exec = promisify(execFile);

function printHelp() {
  console.log(`Rive SVG OpenSkill CLI

Usage:
  node scripts/rive-svg.mjs <command> [options]

Commands:
  status
      Inspect hardware (GPU VRAM, Vulkan, CPU, RAM), browser availability, and installed tools.

  setup --tools <vtracer,rekha,unlimited-svg,rive-cli> [--verify] [--home <dir>]
      Download, SHA-256 verify, and register pinned local runtimes, weights, and Rive CLI.

  trace --in <imgPath> --out <rive.svg> [--engine rekha|vtracer] [--profile balanced|grad|high|95]
        [--matte-white] [--threshold 246] [--feather 2] [--preview <png>] [--score] [--home <dir>]
      Vectorize an illustration or part bitmap and normalize the output SVG for Rive.

  plan-parts --in <imgPath> --out-dir <dir> [--max-tokens 28000] [--temp 0]
             [--pad white|gray] [--mode chat|completion] [--size 1024] [--svg <existing.svg>] [--home <dir>]
      Generate or read a semantic Unlimited-SVG layer decomposition and output parts-plan.json.

  prep upscale --in <img> --out <png> [--scale 2]
  prep crop-part --in <img> --out <png> --box x,y,w,h [--pad 24]
  prep matte-white --in <img> --out <rgba.png> [--threshold 246] [--feather 2]
      Run zero-Python Windows raster prep helpers for part isolation and matte cleanup.

  assemble --manifest <parts.json> --out <rive.svg> [--preview <png>] [--score-ref <origImg>]
      Merge isolated part SVGs into a single z-ordered, ID-namespaced Rive SVG.

  rive-build (--manifest <parts.json> | --svg <file.svg>) --out-dir <dir>
             [--name <scene>] [--bg FFFFFFFF] [--duration 240] [--fps 60]
             [--frames 0,50,115,180] [--bench 0] [--score-ref <origImg>]
             [--no-verify] [--preview] [--home <dir>]
      Convert vector SVG(s) into a runnable Rive RML animation project, verify, render frames,
      and optionally open the native live Rive preview window.

  rive-preview --project <dir> [--home <dir>]
      Launch the native interactive Rive preview window for an existing Rive project directory.

  normalize --in <raw.svg> --out <rive.svg>
      Inline simple CSS classes, expand <defs> <use> symbols, deduplicate IDs, and ensure viewBox.

  score --ref <origImg> --svg <cand.svg> [--preview <png>]
      Render SVG via local Edge/Chrome headless and compute SSIM/PSNR/MAE fidelity metrics.
`);
}

function parseFlags(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith('--')) {
      if (token === '-h') {
        flags.help = true;
      } else {
        positionals.push(token);
      }
      continue;
    }
    const key = token.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i += 1;
    }
  }
  return { positionals, flags };
}

function requireStringFlag(flags, name) {
  const val = flags[name];
  if (typeof val !== 'string' || !val.trim()) {
    throw new Error(`Missing required option --${name}`);
  }
  return val.trim();
}

async function handleStatus(flags) {
  const home = typeof flags.home === 'string' ? flags.home : null;
  return getStatus({ home });
}

async function handleSetup(flags) {
  const rawTools = typeof flags.tools === 'string'
    ? flags.tools.split(',').map(s => s.trim()).filter(Boolean)
    : [];
  if (rawTools.length === 0) {
    throw new Error(`Specify --tools <${VALID_TOOLS.join('|')}>`);
  }
  const home = typeof flags.home === 'string' ? flags.home : null;
  const verify = Boolean(flags.verify);
  return installTools(rawTools, { home, verify });
}

async function handleTrace(flags) {
  const inputPath = resolve(requireStringFlag(flags, 'in'));
  const outputPath = resolve(requireStringFlag(flags, 'out'));
  const engine = typeof flags.engine === 'string' ? flags.engine.trim().toLowerCase() : 'rekha';
  const profile = typeof flags.profile === 'string' ? flags.profile.trim().toLowerCase() : '95';
  const doMatte = Boolean(flags['matte-white']);
  const threshold = flags.threshold !== undefined ? Number(flags.threshold) : 246;
  const feather = flags.feather !== undefined ? Number(flags.feather) : 2;
  const previewPath = typeof flags.preview === 'string' ? resolve(flags.preview) : null;
  const doScore = Boolean(flags.score);
  const home = resolveHome(typeof flags.home === 'string' ? flags.home : null);

  if (!VALID_ENGINES.includes(engine)) {
    throw new Error(`Unsupported --engine "${engine}". Expected: ${VALID_ENGINES.join(', ')}`);
  }
  if (!VALID_PROFILES.includes(profile)) {
    throw new Error(`Unsupported --profile "${profile}". Expected: ${VALID_PROFILES.join(', ')}`);
  }

  const manifest = await loadManifest(home);
  const toolInfo = manifest.tools?.[engine];
  if (!toolInfo?.exePath || !(await exists(toolInfo.exePath))) {
    throw new Error(`Engine "${engine}" is not installed in ${home}. Run "node scripts/rive-svg.mjs setup --tools ${engine} --verify" first.`);
  }

  const preset = buildTracePreset(engine, profile);
  const refSize = await getImageSize(inputPath);
  const rawOutPath = outputPath.replace(/\.svg$/i, '.raw.svg');

  await mkdir(dirname(outputPath), { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'openskill-trace-'));
  const started = Date.now();

  try {
    let sourceForTrace = inputPath;

    if (doMatte) {
      const mattedPath = join(tempDir, 'matted.png');
      console.error(`[trace] Running white-background flood-fill matte (threshold=${threshold}, feather=${feather})...`);
      await matteWhite({ input: sourceForTrace, output: mattedPath, threshold, feather });
      sourceForTrace = mattedPath;
    }

    if (preset.upscale && preset.upscale > 1) {
      const upPath = join(tempDir, `upscaled-${preset.upscale}x.png`);
      console.error(`[trace] Upscaling input ${preset.upscale}x prior to ${engine} vectorization...`);
      await upscaleImage({ input: sourceForTrace, output: upPath, scale: preset.upscale });
      sourceForTrace = upPath;
    }

    const args = preset.buildArgs(sourceForTrace, rawOutPath);
    console.error(`[trace] Running ${engine} (profile=${profile}, license=${CATALOG[engine].license})...`);
    await exec(toolInfo.exePath, args, {
      timeout: 300_000,
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    });

    const rawSvg = await readFile(rawOutPath, 'utf8');
    const normalized = normalizeSvgForRive(rawSvg, { expandUse: true });
    await writeFile(outputPath, normalized.svg, 'utf8');
    const elapsedMs = Date.now() - started;
    const outStat = await stat(outputPath);

    let renderedPreview = null;
    let fidelity = null;
    if (previewPath || doScore) {
      const targetPreview = previewPath || join(tempDir, 'score-preview.png');
      renderedPreview = await renderSvgPreview({
        input: outputPath,
        output: targetPreview,
        width: refSize.width,
        height: refSize.height,
      });
      if (doScore) {
        fidelity = await scoreFidelity(inputPath, targetPreview);
      }
    }

    return {
      command: 'trace',
      engine,
      profile,
      license: CATALOG[engine].license,
      input: inputPath,
      rawSvgPath: rawOutPath,
      output: outputPath,
      svgBytes: outStat.size,
      svgSizeKB: Number((outStat.size / 1024).toFixed(1)),
      elapsedMs,
      refSize,
      matteWhite: doMatte,
      metrics: normalized.metrics,
      warnings: normalized.warnings,
      previewPath: previewPath ? renderedPreview?.output : null,
      fidelity,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handlePlanParts(flags) {
  const inputPath = resolve(requireStringFlag(flags, 'in'));
  const outDir = resolve(requireStringFlag(flags, 'out-dir'));
  await mkdir(outDir, { recursive: true });

  const existingSvg = typeof flags.svg === 'string' ? resolve(flags.svg) : null;
  const rawSvgOut = join(outDir, 'semantic.raw.svg');
  const riveSvgOut = existingSvg || join(outDir, 'semantic.rive.svg');
  const planOut = join(outDir, 'parts-plan.json');

  let unlimitedStats = null;
  if (!existingSvg) {
    unlimitedStats = await runUnlimitedSvg({
      input: inputPath,
      rawSvgOut,
      riveSvgOut,
      mode: typeof flags.mode === 'string' ? flags.mode : 'chat',
      temp: flags.temp !== undefined ? Number(flags.temp) : 0,
      maxTokens: flags['max-tokens'] !== undefined ? Number(flags['max-tokens']) : 28_000,
      size: flags.size !== undefined ? Number(flags.size) : 1024,
      pad: typeof flags.pad === 'string' ? flags.pad : 'white',
      mmprojOffload: Boolean(flags['mmproj-offload']),
      crop: !flags['no-crop'],
      home: typeof flags.home === 'string' ? flags.home : null,
    });
  }

  const plan = await extractPartsPlan({ svgPath: riveSvgOut, refPath: inputPath });
  await writeFile(planOut, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');

  return {
    command: 'plan-parts',
    outDir,
    semanticSvg: riveSvgOut,
    planPath: planOut,
    unlimitedSvg: unlimitedStats,
    totalParts: plan.totalParts,
    occludedPartsCount: plan.occludedPartsCount,
    parts: plan.parts,
  };
}

async function handlePrep(positionals, flags) {
  const sub = positionals[0];
  if (!sub || !['upscale', 'crop-part', 'matte-white'].includes(sub)) {
    throw new Error('Specify a prep subcommand: upscale | crop-part | matte-white');
  }
  const input = requireStringFlag(flags, 'in');
  const output = requireStringFlag(flags, 'out');

  if (sub === 'upscale') {
    const scale = flags.scale !== undefined ? Number(flags.scale) : 2;
    return upscaleImage({ input, output, scale });
  }
  if (sub === 'crop-part') {
    const boxRaw = requireStringFlag(flags, 'box');
    const box = boxRaw.split(',').map(s => Number(s.trim()));
    const pad = flags.pad !== undefined ? Number(flags.pad) : 24;
    return cropPart({ input, output, box, pad });
  }
  const threshold = flags.threshold !== undefined ? Number(flags.threshold) : 246;
  const feather = flags.feather !== undefined ? Number(flags.feather) : 2;
  return matteWhite({ input, output, threshold, feather });
}

async function handleAssemble(flags) {
  const manifestPath = resolve(requireStringFlag(flags, 'manifest'));
  const outputPath = resolve(requireStringFlag(flags, 'out'));
  const previewPath = typeof flags.preview === 'string' ? resolve(flags.preview) : null;
  const scoreRefPath = typeof flags['score-ref'] === 'string' ? resolve(flags['score-ref']) : null;

  const result = await assembleRiveSvg({ manifestPath, outputPath });
  const tempDir = (scoreRefPath && !previewPath)
    ? await mkdtemp(join(tmpdir(), 'openskill-assemble-'))
    : null;

  try {
    let fidelity = null;
    let renderedPreview = null;
    if (previewPath || scoreRefPath) {
      const targetPreview = previewPath || join(tempDir, 'assembled-preview.png');
      const refSize = scoreRefPath ? await getImageSize(scoreRefPath) : { width: result.width, height: result.height };
      renderedPreview = await renderSvgPreview({
        input: outputPath,
        output: targetPreview,
        width: refSize.width,
        height: refSize.height,
      });
      if (scoreRefPath) {
        fidelity = await scoreFidelity(scoreRefPath, targetPreview);
      }
    }
    return {
      command: 'assemble',
      ...result,
      previewPath: previewPath ? renderedPreview?.output : null,
      fidelity,
    };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleNormalize(flags) {
  const inputPath = resolve(requireStringFlag(flags, 'in'));
  const outputPath = resolve(requireStringFlag(flags, 'out'));
  const rawSvg = await readFile(inputPath, 'utf8');
  const { svg, metrics, warnings } = normalizeSvgForRive(rawSvg, { expandUse: true });
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, svg, 'utf8');
  const outStat = await stat(outputPath);
  return {
    command: 'normalize',
    input: inputPath,
    output: outputPath,
    svgBytes: outStat.size,
    svgSizeKB: Number((outStat.size / 1024).toFixed(1)),
    metrics,
    warnings,
  };
}

async function handleScore(flags) {
  const refPath = resolve(requireStringFlag(flags, 'ref'));
  const svgPath = resolve(requireStringFlag(flags, 'svg'));
  const previewPath = typeof flags.preview === 'string' ? resolve(flags.preview) : null;
  const refSize = await getImageSize(refPath);
  const tempDir = previewPath ? null : await mkdtemp(join(tmpdir(), 'openskill-score-'));

  try {
    const targetPreview = previewPath || join(tempDir, 'score-preview.png');
    const render = await renderSvgPreview({
      input: svgPath,
      output: targetPreview,
      width: refSize.width,
      height: refSize.height,
    });
    const fidelity = await scoreFidelity(refPath, targetPreview);
    return {
      command: 'score',
      ref: refPath,
      svg: svgPath,
      previewPath: previewPath ? render.output : null,
      fidelity,
    };
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function handleRiveBuild(flags) {
  const manifestPath = typeof flags.manifest === 'string' ? resolve(flags.manifest) : null;
  const svgPath = typeof flags.svg === 'string' ? resolve(flags.svg) : null;
  if (!manifestPath && !svgPath) {
    throw new Error('Specify either --manifest <parts.json> or --svg <file.svg> for rive-build.');
  }
  const outDir = resolve(requireStringFlag(flags, 'out-dir'));
  const framesRaw = typeof flags.frames === 'string' ? flags.frames : '';
  const frames = framesRaw
    ? framesRaw.split(',').map(s => Number(s.trim())).filter(n => Number.isFinite(n))
    : [];

  return buildRiveProject({
    manifestPath,
    svgPath,
    outDir,
    name: typeof flags.name === 'string' ? flags.name : null,
    bgColor: typeof flags.bg === 'string' ? flags.bg : 'FFFFFFFF',
    duration: flags.duration !== undefined ? Number(flags.duration) : 240,
    fps: flags.fps !== undefined ? Number(flags.fps) : 60,
    verify: !Boolean(flags['no-verify']),
    frames,
    benchFrames: flags.bench !== undefined ? Number(flags.bench) : 0,
    scoreRef: typeof flags['score-ref'] === 'string' ? resolve(flags['score-ref']) : null,
    preview: Boolean(flags.preview),
    home: typeof flags.home === 'string' ? flags.home : null,
  });
}

async function handleRivePreview(flags) {
  const projectDir = resolve(requireStringFlag(flags, 'project'));
  const home = typeof flags.home === 'string' ? flags.home : null;
  return launchRivePreview({ projectDir, home });
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    printHelp();
    return;
  }

  const command = argv[0];
  const { positionals, flags } = parseFlags(argv.slice(1));
  if (flags.help) {
    printHelp();
    return;
  }

  let output;
  if (command === 'status') output = await handleStatus(flags);
  else if (command === 'setup') output = await handleSetup(flags);
  else if (command === 'trace') output = await handleTrace(flags);
  else if (command === 'plan-parts') output = await handlePlanParts(flags);
  else if (command === 'prep') output = await handlePrep(positionals, flags);
  else if (command === 'assemble') output = await handleAssemble(flags);
  else if (command === 'rive-build') output = await handleRiveBuild(flags);
  else if (command === 'rive-preview') output = await handleRivePreview(flags);
  else if (command === 'normalize') output = await handleNormalize(flags);
  else if (command === 'score') output = await handleScore(flags);
  else throw new Error(`Unknown command "${command}". Run --help for usage.`);

  console.log(JSON.stringify(output, null, 2));
}

main().catch(error => {
  console.error(JSON.stringify({ error: error?.message ?? String(error) }, null, 2));
  process.exitCode = 1;
});
