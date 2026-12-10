import { availableParallelism, freemem, totalmem } from 'node:os';

const gib = 1024 ** 3;

export function systemMemory() {
  return { totalBytes: totalmem(), freeBytes: freemem() };
}

export function optimization(device, memory, reason = '') {
  if (!device) return null;

  const sharedMemory = device.backend === 'metal' || ['igpu', 'integrated'].includes(String(device.type).toLowerCase());
  const gpuMemory = device.memory;
  if (!reason && sharedMemory) reason = 'accelerator shares system memory';
  if (!reason && (!(gpuMemory?.total_bytes >= 12 * gib) || !(gpuMemory?.free_bytes >= 10 * gib))) {
    reason = 'reported GPU memory is limited or unknown';
  }
  if (!reason && (memory.totalBytes < 12 * gib || memory.freeBytes < 4 * gib)) {
    reason = 'available system memory is limited';
  }

  if (!reason) return { profile: 'balanced', reason: 'dedicated accelerator has memory headroom', settings: 'runtime defaults' };
  return {
    profile: 'low-memory', reason, threads: Math.min(availableParallelism(), 4),
    memSaver: true, compactKv: true, narWindowFrames: 384, narOverlapFrames: 32, vaeTileFrames: 256,
  };
}

export function optimizationArgs(settings) {
  if (settings.profile !== 'low-memory') return [];
  return [
    '--threads', String(settings.threads),
    '--session-option', `yue2.mem_saver=${settings.memSaver}`,
    '--session-option', `yue2.compact_kv=${settings.compactKv}`,
    '--session-option', `yue2.nar_window_frames=${settings.narWindowFrames}`,
    '--session-option', `yue2.nar_overlap_frames=${settings.narOverlapFrames}`,
    '--session-option', 'yue2.nar_prefix_cache=true',
    '--session-option', `yue2.vae_tile_frames=${settings.vaeTileFrames}`,
  ];
}

export function memoryFailure(error) {
  return /out[_ -]of[_ -](?:(?:device|host)[_ -])?memory|outof(?:device|host)memory|(?:failed|unable|could not) to allocate|allocation failed|bad_alloc/i
    .test(error.diagnostics || '');
}
