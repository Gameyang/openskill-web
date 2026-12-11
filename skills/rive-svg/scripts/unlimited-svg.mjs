import { execFile, spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { preprocessSquarePng } from './imaging.mjs';
import { exists, loadManifest, resolveHome } from './install.mjs';
import { normalizeSvgForRive } from './svg-tools.mjs';

const exec = promisify(execFile);

function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(err => (err ? reject(err) : resolvePort(port)));
    });
  });
}

async function stopProcessTree(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    child.kill('SIGTERM');
  } catch {}
  await new Promise(r => setTimeout(r, 800));
  if (child.exitCode === null && process.platform === 'win32' && child.pid) {
    await exec('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {
      timeout: 5_000,
      windowsHide: true,
    }).catch(() => {});
  }
}

async function startLlamaServer({ toolInfo, port, flashAttn, mmprojOffload }) {
  const args = [
    '-m', toolInfo.modelPath,
    '--mmproj', toolInfo.mmprojPath,
    '--host', '127.0.0.1',
    '--port', String(port),
    '-ngl', '999',
    '--ctx-size', '32768',
    '--flash-attn', flashAttn,
    '--parallel', '1',
    '--no-webui',
  ];
  if (toolInfo.vulkanDevice?.id) {
    args.push('--device', toolInfo.vulkanDevice.id);
  }
  if (!mmprojOffload) {
    args.push('--no-mmproj-offload');
  }

  const logs = [];
  const child = spawn(toolInfo.llamaServerExe, args, {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const appendLog = chunk => {
    logs.push(chunk.toString('utf8'));
    if (logs.length > 200) logs.shift();
  };
  child.stdout.on('data', appendLog);
  child.stderr.on('data', appendLog);

  const deadline = Date.now() + 120_000;
  const startMs = Date.now();

  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`llama-server exited early (code=${child.exitCode}) with --flash-attn ${flashAttn}:\n${logs.join('').slice(-1500)}`);
    }
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
      if (resp.ok) {
        return { child, logs, loadMs: Date.now() - startMs };
      }
    } catch {}
    await new Promise(r => setTimeout(r, 500));
  }

  await stopProcessTree(child);
  throw new Error(`llama-server health timeout after 120s:\n${logs.join('').slice(-1500)}`);
}

class RepetitionGuard {
  constructor() {
    this.lineCarry = '';
    this.lastLine = '';
    this.lineRepeats = 0;
    this.tailBuffer = '';
  }

  push(delta) {
    this.tailBuffer = (this.tailBuffer + delta).slice(-4096);

    const combined = this.lineCarry + delta;
    const lines = combined.split(/\r?\n/);
    this.lineCarry = lines.pop() ?? '';
    for (const raw of lines) {
      const line = raw.trim();
      if (line.length < 16) continue;
      if (line === this.lastLine) {
        this.lineRepeats += 1;
        if (this.lineRepeats >= 10) return true;
      } else {
        this.lastLine = line;
        this.lineRepeats = 1;
      }
    }

    return /(.{20,160}?)\1{9,}/.test(this.tailBuffer);
  }
}

async function streamInference({ port, mode, base64Png, temp, maxTokens }) {
  const controller = new AbortController();
  const guard = new RepetitionGuard();
  let endpoint;
  let body;

  if (mode === 'completion') {
    let marker = '<__media__>';
    try {
      const propsResp = await fetch(`http://127.0.0.1:${port}/props`, { signal: AbortSignal.timeout(5_000) });
      if (propsResp.ok) {
        const props = await propsResp.json();
        marker = props?.media_marker || props?.default_generation_settings?.media_marker || marker;
      }
    } catch {}
    endpoint = `http://127.0.0.1:${port}/completion`;
    body = {
      prompt: {
        prompt_string: `${marker} SVG:`,
        multimodal_data: [base64Png],
      },
      temperature: temp,
      n_predict: maxTokens,
      stream: true,
    };
  } else {
    endpoint = `http://127.0.0.1:${port}/v1/chat/completions`;
    body = {
      messages: [
        {
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: `data:image/png;base64,${base64Png}` } },
            { type: 'text', text: 'SVG:' },
          ],
        },
      ],
      temperature: temp,
      max_tokens: maxTokens,
      stream: true,
    };
  }

  const startMs = Date.now();
  const response = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal,
  });
  if (!response.ok || !response.body) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Inference HTTP ${response.status}: ${errText.slice(0, 600)}`);
  }

  const decoder = new TextDecoder();
  let sseBuffer = '';
  let content = '';
  let chunkTokens = 0;
  let reportedTokens = null;
  let reportedSpeed = null;
  let loopDetected = false;
  let lastProgressAt = Date.now();

  const reader = response.body.getReader();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const events = sseBuffer.split(/\r?\n/);
      sseBuffer = events.pop() ?? '';

      for (const rawLine of events) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;

        let parsed;
        try {
          parsed = JSON.parse(payload);
        } catch {
          continue;
        }

        const delta = mode === 'completion'
          ? (parsed.content ?? '')
          : (parsed.choices?.[0]?.delta?.content ?? '');

        if (delta) {
          content += delta;
          chunkTokens += 1;
          if (guard.push(delta)) {
            loopDetected = true;
            controller.abort();
            break;
          }
        }

        if (typeof parsed.timings?.predicted_n === 'number') {
          reportedTokens = parsed.timings.predicted_n;
        }
        if (typeof parsed.timings?.predicted_per_second === 'number') {
          reportedSpeed = Number(parsed.timings.predicted_per_second.toFixed(2));
        }
        if (typeof parsed.usage?.completion_tokens === 'number') {
          reportedTokens = parsed.usage.completion_tokens;
        }

        if (Date.now() - lastProgressAt >= 5_000) {
          lastProgressAt = Date.now();
          console.error(`[unlimited-svg] tokens~=${reportedTokens ?? chunkTokens}, chars=${content.length}, elapsed=${((Date.now() - startMs) / 1000).toFixed(1)}s`);
        }
      }

      if (loopDetected) break;
    }
  } catch (error) {
    if (!(loopDetected && error?.name === 'AbortError')) throw error;
  } finally {
    await reader.cancel().catch(() => {});
  }

  const inferMs = Date.now() - startMs;
  const tokensGenerated = reportedTokens ?? chunkTokens;
  const tokensPerSec = reportedSpeed ?? (inferMs > 0 ? Number(((tokensGenerated * 1000) / inferMs).toFixed(2)) : 0);

  return { content, tokensGenerated, tokensPerSec, inferMs, loopDetected };
}

function extractSvgBlock(rawText) {
  const startIdx = rawText.search(/<svg\b/i);
  if (startIdx === -1) return null;
  const sliced = rawText.slice(startIdx);
  const endMatch = /<\/svg\s*>/i.exec(sliced);
  if (endMatch) {
    return sliced.slice(0, endMatch.index + endMatch[0].length);
  }
  const lastClose = sliced.lastIndexOf('>');
  if (lastClose === -1) return null;
  let body = sliced.slice(0, lastClose + 1);
  const openGroups = (body.match(/<g\b[^>]*[^/]>/gi) ?? []).length;
  const closeGroups = (body.match(/<\/g\s*>/gi) ?? []).length;
  const missingCloses = Math.max(0, openGroups - closeGroups);
  if (missingCloses > 0) body += `\n${'</g>'.repeat(missingCloses)}`;
  return `${body}\n</svg>\n`;
}

function applyContentCrop(svg, drawBox, canvasSize) {
  const [destX, destY, destW, destH] = drawBox;
  const svgTagMatch = /<svg\b([^>]*)>/i.exec(svg);
  if (!svgTagMatch) return { svg, cropViewBox: null };

  const attrsText = svgTagMatch[1];
  const viewBoxMatch = /\bviewBox\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attrsText);
  let vbW = 1024;
  let vbH = 1024;
  let vbX = 0;
  let vbY = 0;

  if (viewBoxMatch) {
    const nums = (viewBoxMatch[1] ?? viewBoxMatch[2] ?? '').trim().split(/[\s,]+/).map(Number);
    if (nums.length === 4 && nums.every(Number.isFinite) && nums[2] > 0 && nums[3] > 0) {
      [vbX, vbY, vbW, vbH] = nums;
    }
  } else {
    const wMatch = /\bwidth\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrsText);
    const hMatch = /\bheight\s*=\s*(?:"([0-9.]+)(?:px)?"|'([0-9.]+)(?:px)?')/i.exec(attrsText);
    if (wMatch && hMatch) {
      vbW = Number(wMatch[1] ?? wMatch[2]);
      vbH = Number(hMatch[1] ?? hMatch[2]);
    }
  }

  const cropX = Number((vbX + (destX / canvasSize) * vbW).toFixed(2));
  const cropY = Number((vbY + (destY / canvasSize) * vbH).toFixed(2));
  const cropW = Number(((destW / canvasSize) * vbW).toFixed(2));
  const cropH = Number(((destH / canvasSize) * vbH).toFixed(2));
  const cropViewBox = `${cropX} ${cropY} ${cropW} ${cropH}`;

  let updatedAttrs = attrsText;
  if (/\bviewBox\s*=/i.test(updatedAttrs)) {
    updatedAttrs = updatedAttrs.replace(/\bviewBox\s*=\s*(?:"[^"]*"|'[^']*')/i, `viewBox="${cropViewBox}"`);
  } else {
    updatedAttrs = `${updatedAttrs} viewBox="${cropViewBox}"`;
  }
  if (/\bwidth\s*=/i.test(updatedAttrs)) {
    updatedAttrs = updatedAttrs.replace(/\bwidth\s*=\s*(?:"[^"]*"|'[^']*')/i, `width="${cropW}"`);
  }
  if (/\bheight\s*=/i.test(updatedAttrs)) {
    updatedAttrs = updatedAttrs.replace(/\bheight\s*=\s*(?:"[^"]*"|'[^']*')/i, `height="${cropH}"`);
  }

  const updatedSvg = svg.replace(/<svg\b[^>]*>/i, `<svg${updatedAttrs}>`);
  return { svg: updatedSvg, cropViewBox };
}

export async function runUnlimitedSvg({
  input,
  rawSvgOut,
  riveSvgOut,
  mode = 'chat',
  temp = 0,
  maxTokens = 28_000,
  size = 1024,
  pad = 'white',
  mmprojOffload = false,
  crop = true,
  home: overrideHome = null,
}) {
  if (!['chat', 'completion'].includes(mode)) {
    throw new Error(`Invalid Unlimited-SVG mode "${mode}". Expected chat or completion.`);
  }

  const home = resolveHome(overrideHome);
  const manifest = await loadManifest(home);
  const toolInfo = manifest.tools?.['unlimited-svg'];

  if (
    !toolInfo ||
    !(await exists(toolInfo.llamaServerExe)) ||
    !(await exists(toolInfo.modelPath)) ||
    !(await exists(toolInfo.mmprojPath))
  ) {
    throw new Error(`Unlimited-SVG is not installed in ${home}. Run "node scripts/rive-svg.mjs setup --tools unlimited-svg --verify" first.`);
  }

  const inputPath = resolve(input);
  const resolvedRawOut = resolve(rawSvgOut);
  const resolvedRiveOut = resolve(riveSvgOut);
  await mkdir(dirname(resolvedRawOut), { recursive: true });
  await mkdir(dirname(resolvedRiveOut), { recursive: true });

  const workDir = await mkdtemp(join(tmpdir(), 'openskill-unlimited-svg-'));
  const prepPngPath = join(workDir, 'prep.png');
  let server = null;

  try {
    const prepInfo = await preprocessSquarePng({
      input: inputPath,
      output: prepPngPath,
      size,
      pad,
      autoCrop: false,
    });
    const base64Png = (await readFile(prepPngPath)).toString('base64');
    const port = await getFreePort();

    try {
      server = await startLlamaServer({ toolInfo, port, flashAttn: 'on', mmprojOffload });
    } catch (firstErr) {
      console.error(`[unlimited-svg] Flash attention fallback to auto (${firstErr.message.split('\n')[0]})`);
      server = await startLlamaServer({ toolInfo, port, flashAttn: 'auto', mmprojOffload });
    }

    const infer = await streamInference({
      port,
      mode,
      base64Png,
      temp,
      maxTokens,
    });

    const extracted = extractSvgBlock(infer.content);
    if (!extracted) {
      throw new Error(`Model output did not contain an <svg> block (tokens=${infer.tokensGenerated}, sample=${infer.content.slice(0, 300)})`);
    }

    let finalRawSvg = extracted;
    let cropViewBox = null;
    if (crop) {
      const cropped = applyContentCrop(finalRawSvg, prepInfo.drawBox, prepInfo.outputSize);
      finalRawSvg = cropped.svg;
      cropViewBox = cropped.cropViewBox;
    }

    await writeFile(resolvedRawOut, finalRawSvg, 'utf8');
    const normalized = normalizeSvgForRive(finalRawSvg, { expandUse: true });
    await writeFile(resolvedRiveOut, normalized.svg, 'utf8');

    return {
      input: inputPath,
      rawSvgOut: resolvedRawOut,
      riveSvgOut: resolvedRiveOut,
      device: toolInfo.vulkanDevice?.id ?? 'auto',
      mode,
      temp,
      pad,
      loadMs: server.loadMs,
      inferMs: infer.inferMs,
      tokensGenerated: infer.tokensGenerated,
      tokensPerSec: infer.tokensPerSec,
      loopDetected: infer.loopDetected,
      cropViewBox,
      metrics: normalized.metrics,
      warnings: normalized.warnings,
    };
  } finally {
    if (server?.child) {
      await stopProcessTree(server.child);
    }
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
