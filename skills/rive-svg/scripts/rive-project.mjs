import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { getImageSize, scoreFidelity } from './imaging.mjs';
import { exists, findRiveCli, resolveHome } from './install.mjs';
import { parseSvgDimensions } from './svg-tools.mjs';

const exec = promisify(execFile);

function xmlEscape(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

function sanitizeNodeName(value) {
  return String(value).replace(/[^A-Za-z0-9_.-]/g, '_');
}

function makeCubicProperty(propertyKey, keyframes) {
  const lines = keyframes.map((kf, idx) => {
    const val = Number(kf.v.toFixed(6));
    const frameAttr = kf.f === 0 ? '' : ` frame="${kf.f}"`;
    if (idx === keyframes.length - 1) {
      return `                    <KeyFrameDouble value="${val}"${frameAttr} interpolationType="linear"/>`;
    }
    return [
      `                    <KeyFrameDouble value="${val}"${frameAttr} interpolationType="cubic">`,
      `                        <CubicEaseInterpolator x1="0.42" y1="0" x2="0.58" y2="1"/>`,
      `                    </KeyFrameDouble>`,
    ].join('\n');
  });
  return `                <KeyedProperty propertyKey="${propertyKey}">\n${lines.join('\n')}\n                </KeyedProperty>`;
}

function makeKeyedObject(objectId, propEntries) {
  if (propEntries.length === 0) return null;
  const props = propEntries.map(([key, kfs]) => makeCubicProperty(key, kfs)).join('\n');
  return `            <KeyedObject objectId="${objectId}">\n${props}\n            </KeyedObject>`;
}

function buildRoleKeyframes({ role, id, py, duration, motion }) {
  if (role === 'background' || motion?.static === true) return [];

  const fAt = ratio => Math.max(1, Math.min(duration - 1, Math.round(duration * ratio)));
  const props = [];

  const customRot = typeof motion?.rotAmp === 'number' ? motion.rotAmp : null;
  const customY = typeof motion?.yAmp === 'number' ? motion.yAmp : null;
  const customScaleY = typeof motion?.scaleYAmp === 'number' ? motion.scaleYAmp : null;
  const customScaleX = typeof motion?.scaleXAmp === 'number' ? motion.scaleXAmp : null;

  if (customRot !== null || customY !== null || customScaleY !== null || customScaleX !== null) {
    if (customRot) {
      props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.32), v: customRot }, { f: fAt(0.75), v: -customRot }, { f: duration, v: 0 }]]);
    }
    if (customY) {
      props.push([14, [{ f: 0, v: py }, { f: fAt(0.5), v: py - customY }, { f: duration, v: py }]]);
    }
    if (customScaleY) {
      props.push([17, [{ f: 0, v: 1 }, { f: fAt(0.5), v: 1 + customScaleY }, { f: duration, v: 1 }]]);
    }
    if (customScaleX) {
      props.push([16, [{ f: 0, v: 1 }, { f: fAt(0.5), v: 1 + customScaleX }, { f: duration, v: 1 }]]);
    }
    return props;
  }

  if (role === 'torso') {
    props.push([17, [{ f: 0, v: 1 }, { f: fAt(0.48), v: 1.016 }, { f: duration, v: 1 }]]);
    props.push([16, [{ f: 0, v: 1 }, { f: fAt(0.48), v: 0.996 }, { f: duration, v: 1 }]]);
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.29), v: -0.012 }, { f: fAt(0.75), v: 0.012 }, { f: duration, v: 0 }]]);
    return props;
  }

  if (role === 'head_face' || role === 'hair_front' || role === 'headwear' || role === 'neck_collar') {
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.31), v: -0.042 }, { f: fAt(0.73), v: 0.036 }, { f: duration, v: 0 }]]);
    props.push([14, [{ f: 0, v: py }, { f: fAt(0.52), v: py - 4.5 }, { f: duration, v: py }]]);
    return props;
  }

  if (role === 'hair_back') {
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.375), v: 0.048 }, { f: fAt(0.81), v: -0.042 }, { f: duration, v: 0 }]]);
    props.push([16, [{ f: 0, v: 1 }, { f: fAt(0.42), v: 1.018 }, { f: fAt(0.79), v: 0.992 }, { f: duration, v: 1 }]]);
    props.push([14, [{ f: 0, v: py }, { f: fAt(0.52), v: py - 4 }, { f: duration, v: py }]]);
    return props;
  }

  if (role === 'arm_hand') {
    if (/left/i.test(id)) {
      props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.27), v: -0.028 }, { f: fAt(0.69), v: 0.022 }, { f: duration, v: 0 }]]);
      props.push([14, [{ f: 0, v: py }, { f: fAt(0.5), v: py - 3.5 }, { f: duration, v: py }]]);
    } else {
      props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.35), v: 0.038 }, { f: fAt(0.77), v: -0.025 }, { f: duration, v: 0 }]]);
      props.push([14, [{ f: 0, v: py }, { f: fAt(0.52), v: py - 4.5 }, { f: duration, v: py }]]);
    }
    return props;
  }

  if (role === 'prop') {
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.21), v: 0.105 }, { f: fAt(0.48), v: -0.085 }, { f: fAt(0.73), v: 0.075 }, { f: duration, v: 0 }]]);
    props.push([14, [{ f: 0, v: py }, { f: fAt(0.5), v: py - 3.5 }, { f: duration, v: py }]]);
    return props;
  }

  if (role === 'ornament') {
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.4), v: 0.085 }, { f: fAt(0.79), v: -0.072 }, { f: duration, v: 0 }]]);
    return props;
  }

  if (role === 'skirt_drapery') {
    props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.33), v: 0.014 }, { f: fAt(0.77), v: -0.014 }, { f: duration, v: 0 }]]);
    props.push([16, [{ f: 0, v: 1 }, { f: fAt(0.5), v: 1.008 }, { f: duration, v: 1 }]]);
    return props;
  }

  props.push([15, [{ f: 0, v: 0 }, { f: fAt(0.33), v: 0.018 }, { f: fAt(0.75), v: -0.018 }, { f: duration, v: 0 }]]);
  props.push([14, [{ f: 0, v: py }, { f: fAt(0.5), v: py - 3 }, { f: duration, v: py }]]);
  return props;
}

async function convertSvgToRmlFragment({ riveExe, svgPath, tempDir, tag }) {
  const absSvg = resolve(svgPath);
  const rawSvg = await readFile(absSvg, 'utf8');
  const dims = parseSvgDimensions(rawSvg);
  const outRml = join(tempDir, `${sanitizeNodeName(tag)}.rml`);

  await exec(
    riveExe,
    ['svg', absSvg, `--out=${outRml}`, '--fragment', '--force', '--quiet'],
    { timeout: 120_000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
  );

  const rmlText = await readFile(outRml, 'utf8');
  const abMatch = /<Artboard\b([^>]*)>([\s\S]*)<\/Artboard>/i.exec(rmlText);
  if (!abMatch) {
    throw new Error(`Unexpected RML output from "rive svg" for ${absSvg}`);
  }

  const attrs = abMatch[1];
  const artW = Number(/\bwidth\s*=\s*"([0-9.]+)"/i.exec(attrs)?.[1] ?? dims.w) || dims.w;
  const artH = Number(/\bheight\s*=\s*"([0-9.]+)"/i.exec(attrs)?.[1] ?? dims.h) || dims.h;
  const inner = abMatch[2].trim();

  // Check there are no internal id="..." collisions inside shapes converted from SVG
  const innerIds = [...inner.matchAll(/\bid="([^"]+)"/gi)].map(m => m[1]);
  if (innerIds.length > 0) {
    throw new Error(`Converted RML for ${basename(absSvg)} unexpectedly contains inner id(s): ${innerIds.join(', ')}`);
  }

  const shapeCount = (inner.match(/<Shape\b/gi) ?? []).length;
  return { inner, artW, artH, shapeCount };
}

function parseBenchMetrics(outputText) {
  const adv = /bench advance:\s*mean\s+([0-9.]+)ms\s+p50\s+([0-9.]+)ms\s+p95\s+([0-9.]+)ms\s+max\s+([0-9.]+)ms/i.exec(outputText);
  const rnd = /bench render:\s*mean\s+([0-9.]+)ms\s+p50\s+([0-9.]+)ms\s+p95\s+([0-9.]+)ms\s+max\s+([0-9.]+)ms/i.exec(outputText);
  const mem = /bench memory:\s*(.+)/i.exec(outputText);
  return {
    advanceMeanMs: adv ? Number(adv[1]) : null,
    advanceP95Ms: adv ? Number(adv[3]) : null,
    renderMeanMs: rnd ? Number(rnd[1]) : null,
    renderP95Ms: rnd ? Number(rnd[3]) : null,
    estimatedFps: rnd && Number(rnd[1]) > 0 ? Number((1000 / Number(rnd[1])).toFixed(1)) : null,
    memory: mem ? mem[1].trim() : null,
  };
}

export async function buildRiveProject({
  manifestPath = null,
  svgPath = null,
  outDir,
  name = null,
  bgColor = 'FFFFFFFF',
  duration = 240,
  fps = 60,
  verify = true,
  frames = [],
  benchFrames = 0,
  scoreRef = null,
  preview = false,
  home: overrideHome = null,
}) {
  if (!manifestPath && !svgPath) {
    throw new Error('Specify either manifestPath or svgPath for rive-build.');
  }
  if (!/^[0-9A-Fa-f]{8}$/.test(bgColor)) {
    throw new Error(`Invalid --bg color "${bgColor}". Expected 8-hex AARRGGBB (e.g. FFFFFFFF).`);
  }
  const safeDuration = Math.max(10, Math.round(duration));
  const safeFps = Math.max(1, Math.round(fps));
  const home = resolveHome(overrideHome);
  const riveInfo = await findRiveCli({ home });
  if (!riveInfo.path) {
    throw new Error(`Rive CLI (rive.exe) not found. Run "node scripts/rive-svg.mjs setup --tools rive-cli --verify" first.`);
  }
  const riveExe = riveInfo.path;

  const projDir = resolve(outDir);
  await mkdir(projDir, { recursive: true });
  const tempDir = await mkdtemp(join(tmpdir(), 'openskill-rive-build-'));

  try {
    let width;
    let height;
    let partsBackToFront;
    let baseDir;

    if (manifestPath) {
      const absManifest = resolve(manifestPath);
      baseDir = dirname(absManifest);
      const manifest = JSON.parse((await readFile(absManifest, 'utf8')).replace(/^\uFEFF/, ''));
      width = Number(manifest.width) || 1024;
      height = Number(manifest.height) || 1024;
      partsBackToFront = Array.isArray(manifest.parts) ? manifest.parts : [];
      if (partsBackToFront.length === 0) {
        throw new Error(`Manifest ${absManifest} contains no parts.`);
      }
    } else {
      const absSvg = resolve(svgPath);
      baseDir = dirname(absSvg);
      const raw = await readFile(absSvg, 'utf8');
      const dims = parseSvgDimensions(raw);
      width = Math.round(dims.w);
      height = Math.round(dims.h);
      const stem = basename(absSvg).replace(/(\.rive)?\.svg$/i, '');
      partsBackToFront = [
        {
          id: stem || 'artwork',
          role: 'torso',
          svgPath: absSvg,
          pivot: [Math.round(width / 2), Math.round(height * 0.65)],
          offsetX: 0,
          offsetY: 0,
          targetWidth: width,
          targetHeight: height,
        },
      ];
    }

    const projectName = sanitizeNodeName(name || basename(projDir) || 'rive_scene');
    // RML renders first sibling on top (opposite of SVG back-to-front order).
    const partsFrontToBack = partsBackToFront.slice().reverse();

    let nextId = 20;
    const layerBlocks = [];
    const layerSummaries = [];
    const keyedBlocks = [];

    const bodyRootX = Math.round(width / 2);
    const bodyRootY = Math.round(height * 0.76);
    const rootBreath = makeKeyedObject('0:10', [
      [17, [{ f: 0, v: 1 }, { f: Math.round(safeDuration * 0.48), v: 1.008 }, { f: safeDuration, v: 1 }]],
    ]);
    if (rootBreath) keyedBlocks.push(rootBreath);

    for (const part of partsFrontToBack) {
      const partSvgFull = resolve(baseDir, part.svgPath);
      const converted = await convertSvgToRmlFragment({
        riveExe,
        svgPath: partSvgFull,
        tempDir,
        tag: part.id,
      });

      const pivotIdNum = nextId;
      nextId += 1;
      const objectId = `0:${pivotIdNum}`;

      const ox = Number(part.offsetX || 0);
      const oy = Number(part.offsetY || 0);
      let sx = 1;
      let sy = 1;

      if (Number.isFinite(part.scale) && part.scale > 0) {
        sx = part.scale;
        sy = part.scale;
      } else if (Number.isFinite(part.targetWidth) && part.targetWidth > 0 && converted.artW > 0) {
        sx = part.targetWidth / converted.artW;
        sy = Number.isFinite(part.targetHeight) && part.targetHeight > 0
          ? part.targetHeight / converted.artH
          : sx;
      } else if (
        ox === 0 &&
        oy === 0 &&
        (converted.artW !== width || converted.artH !== height) &&
        Math.abs((converted.artW / converted.artH) - (width / height)) < 0.02
      ) {
        sx = width / converted.artW;
        sy = height / converted.artH;
      }

      const px = Array.isArray(part.pivot) && part.pivot.length === 2 ? Math.round(part.pivot[0]) : Math.round(width / 2);
      const py = Array.isArray(part.pivot) && part.pivot.length === 2 ? Math.round(part.pivot[1]) : Math.round(height / 2);
      const role = part.role ?? 'part';
      const safePartName = sanitizeNodeName(part.id);

      const needsPlacement =
        ox !== 0 ||
        oy !== 0 ||
        Math.abs(sx - 1) > 1e-5 ||
        Math.abs(sy - 1) > 1e-5;

      const bodyContent = needsPlacement
        ? `                    <Node x="${ox}" y="${oy}" scaleX="${Number(sx.toFixed(6))}" scaleY="${Number(sy.toFixed(6))}" name="Place_${safePartName}">\n${converted.inner}\n                    </Node>`
        : converted.inner;

      layerBlocks.push([
        `            <Node x="${px}" y="${py}" name="Pivot_${safePartName}" id="${objectId}">`,
        `                <Node x="${-px}" y="${-py}" name="Offset_${safePartName}">`,
        bodyContent,
        `                </Node>`,
        `            </Node>`,
      ].join('\n'));

      const partKeys = buildRoleKeyframes({
        role,
        id: part.id,
        py,
        duration: safeDuration,
        motion: part.motion ?? null,
      });
      const keyedObj = makeKeyedObject(objectId, partKeys);
      if (keyedObj) keyedBlocks.push(keyedObj);

      layerSummaries.push({
        id: part.id,
        objectId,
        role,
        pivot: [px, py],
        shapeCount: converted.shapeCount,
        animatedProps: partKeys.length,
      });
    }

    const sceneRml = `<Rive version="1" kind="fragment">
    <Artboard defaultStateMachineId="0:7" styleId="0:5" clip="true" width="${width}" height="${height}" name="${xmlEscape(projectName)}" id="0:2">
        <LayoutComponentStyle name="Artboard Style" id="0:5"/>

        <Fill name="Background">
            <SolidColor colorValue="${bgColor.toUpperCase()}" name="Color"/>
        </Fill>

        <Node x="${bodyRootX}" y="${bodyRootY}" name="BodyRoot" id="0:10">
            <Node x="${-bodyRootX}" y="${-bodyRootY}" name="BodySpace">
${layerBlocks.join('\n')}
            </Node>
        </Node>

        <StateMachine name="State Machine 1" id="0:7">
            <StateMachineLayer name="Layer 1" id="0:8">
                <AnyState x="200" y="-120"/>
                <ExitState x="400" y="-120"/>
                <EntryState>
                    <StateTransition stateToId="0:12"/>
                </EntryState>
                <AnimationState x="200" y="0" animationId="0:6" id="0:12"/>
            </StateMachineLayer>
        </StateMachine>

        <LinearAnimation loopValue="loop" fps="${safeFps}" duration="${safeDuration}" name="Idle" id="0:6">
${keyedBlocks.join('\n')}
        </LinearAnimation>
    </Artboard>
</Rive>
`;

    const riveYamlPath = join(projDir, 'rive.yaml');
    const sceneRmlPath = join(projDir, 'scene.rml');
    await writeFile(riveYamlPath, `name: ${projectName}\n`, 'utf8');
    await writeFile(sceneRmlPath, sceneRml, 'utf8');

    let verifyReport = null;
    let inspectSummary = null;
    if (verify) {
      const { stdout: vOut } = await exec(riveExe, ['.', '--verify', '--format=json'], {
        cwd: projDir,
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      const vJsonLine = vOut.split(/\r?\n/).find(l => l.trim().startsWith('{'));
      verifyReport = vJsonLine ? JSON.parse(vJsonLine) : { raw: vOut.trim() };

      const { stdout: iOut } = await exec(riveExe, ['inspect', '.', '--summary'], {
        cwd: projDir,
        timeout: 120_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      inspectSummary = JSON.parse(iOut.trim());
      if (Array.isArray(inspectSummary.problems) && inspectSummary.problems.length > 0) {
        throw new Error(`Rive inspect reported problems: ${JSON.stringify(inspectSummary.problems)}`);
      }
    }

    let benchStats = null;
    if (benchFrames > 0) {
      const { stdout: bOut, stderr: bErr } = await exec(riveExe, ['.', `--bench=${Math.round(benchFrames)}`], {
        cwd: projDir,
        timeout: 180_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });
      benchStats = parseBenchMetrics(`${bOut}\n${bErr}`);
    }

    const renderedFrames = [];
    let fidelity = null;
    let motionDelta = null;

    const sortedFrames = Array.from(new Set(frames.filter(n => Number.isFinite(n) && n >= 0).map(n => Math.round(n)))).sort((a, b) => a - b);
    if (sortedFrames.length > 0) {
      const framesDir = join(projDir, 'frames');
      await mkdir(framesDir, { recursive: true });
      const cmdLines = [];
      let prev = null;
      for (const f of sortedFrames) {
        if (prev === null) {
          cmdLines.push(`advance ${f === 0 ? 1 : f}`);
        } else {
          const step = f - prev;
          if (step > 0) cmdLines.push(`advance ${step}`);
        }
        const padName = `f${String(f).padStart(3, '0')}.png`;
        const relOut = `frames/${padName}`;
        cmdLines.push(`screenshot ${relOut}`);
        renderedFrames.push({ frame: f, path: join(framesDir, padName) });
        prev = f;
      }
      cmdLines.push('quit');

      const cmdPath = join(framesDir, 'render.cmds');
      await writeFile(cmdPath, `${cmdLines.join('\n')}\n`, 'utf8');
      await exec(riveExe, ['.', `--commands=${cmdPath}`], {
        cwd: projDir,
        timeout: 180_000,
        windowsHide: true,
        maxBuffer: 8 * 1024 * 1024,
      });

      if (scoreRef && renderedFrames.length > 0) {
        fidelity = await scoreFidelity(resolve(scoreRef), renderedFrames[0].path);
      }
      if (renderedFrames.length >= 2) {
        const midIdx = Math.min(renderedFrames.length - 1, Math.floor(renderedFrames.length / 2) || 1);
        const delta = await scoreFidelity(renderedFrames[0].path, renderedFrames[midIdx].path);
        motionDelta = {
          baseFrame: renderedFrames[0].frame,
          compareFrame: renderedFrames[midIdx].frame,
          ssimPct: delta.globalSsimPct,
          rgbMae: delta.rgbMae,
        };
      }
    }

    let previewResult = null;
    if (preview) {
      previewResult = await launchRivePreview({ projectDir: projDir, home });
    }

    const rmlStat = await stat(sceneRmlPath);

    return {
      command: 'rive-build',
      projectDir: projDir,
      riveYamlPath,
      sceneRmlPath,
      sceneMB: Number((rmlStat.size / (1024 * 1024)).toFixed(2)),
      riveCli: riveExe,
      width,
      height,
      fps: safeFps,
      duration: safeDuration,
      layers: layerSummaries,
      verified: verifyReport ? { buildMs: verifyReport.data?.buildMs ?? null, errors: verifyReport.errors ?? [], warnings: verifyReport.warnings ?? [] } : null,
      inspect: inspectSummary ? { artboards: inspectSummary.artboards, problemCount: inspectSummary.problems?.length ?? 0 } : null,
      bench: benchStats,
      renderedFrames,
      fidelity,
      motionDelta,
      preview: previewResult,
      exportNote: 'Live preview and headless rendering work offline without login. Export a signed .riv binary with "rive login" followed by "rive <projectDir> --publish".',
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function launchRivePreview({ projectDir, home: overrideHome = null }) {
  const projDir = resolve(projectDir);
  if (!(await exists(join(projDir, 'rive.yaml'))) || !(await exists(join(projDir, 'scene.rml')))) {
    throw new Error(`Invalid Rive project directory "${projDir}": expected rive.yaml and scene.rml.`);
  }

  const home = resolveHome(overrideHome);
  const riveInfo = await findRiveCli({ home });
  if (!riveInfo.path) {
    throw new Error(`Rive CLI (rive.exe) not found. Run "node scripts/rive-svg.mjs setup --tools rive-cli --verify" first.`);
  }

  const child = spawn(riveInfo.path, ['.'], {
    cwd: projDir,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();

  await new Promise(r => setTimeout(r, 1200));

  let alive = false;
  if (child.pid) {
    if (process.platform === 'win32') {
      try {
        const { stdout } = await exec(
          'powershell.exe',
          ['-NoProfile', '-Command', `if (Get-Process -Id ${child.pid} -ErrorAction SilentlyContinue) { 'ALIVE' }`],
          { timeout: 5_000, windowsHide: true },
        );
        alive = stdout.trim() === 'ALIVE';
      } catch {
        alive = false;
      }
    } else {
      try {
        process.kill(child.pid, 0);
        alive = true;
      } catch {
        alive = false;
      }
    }
  }

  if (!alive) {
    throw new Error(`Rive preview process failed to stay running in "${projDir}". Run "rive ." manually to inspect output.`);
  }

  return {
    command: 'rive-preview',
    launched: true,
    pid: child.pid,
    projectDir: projDir,
    riveExe: riveInfo.path,
    launchCommand: `"${riveInfo.path}" "${projDir}"`,
  };
}
