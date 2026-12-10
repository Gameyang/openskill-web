const host = 'https://huggingface.co';
const repository = 'audio-cpp/Yue2-3B-GGUF';
const api = `${host}/api/models`;
const vaeName = 'yue2-vae-f16.gguf';
const variants = new Map([
  ['q4', 'yue2-3b-q4_0.gguf'],
  ['q8', 'yue2-3b-q8_0.gguf'],
  ['bf16', 'yue2-3b-bf16.gguf'],
]);
const sidecars = [
  'sidecars/yue2-model-config.json',
  'sidecars/yue2-generation-config.json',
  'sidecars/yue2-qwen.tiktoken',
  'sidecars/yue2-vae-config.json',
];
const sha1Pattern = /^[0-9a-f]{40}$/i;
const sha256Pattern = /^[0-9a-f]{64}$/i;
const gib = 1024 ** 3;

function digest(value, pattern) {
  return typeof value === 'string' && pattern.test(value) ? value.toLowerCase() : null;
}

function validSize(size) {
  return Number.isSafeInteger(size) && size > 0;
}

function assetNames(modelName) {
  return [modelName, vaeName, ...sidecars];
}

export function normalizeModel(model) {
  const revision = digest(model?.revision, sha1Pattern);
  const modelName = variants.get(model?.variant);
  if (model?.repository !== repository || !revision || !modelName ||
      model.modelName !== modelName || model.vaeName !== vaeName) {
    throw new Error('Invalid YuE2 desktop model selection');
  }

  const names = assetNames(modelName);
  if (!Array.isArray(model.assets) || model.assets.length !== names.length) {
    throw new Error('Invalid YuE2 asset list');
  }
  const byName = new Map(model.assets.map(asset => [asset?.name, asset]));
  const assets = names.map(name => {
    const asset = byName.get(name);
    const sha256 = digest(asset?.sha256, sha256Pattern);
    const gitBlobSha1 = digest(asset?.gitBlobSha1, sha1Pattern);
    if (!validSize(asset?.size) || (!sha256 && (name.endsWith('.gguf') || !gitBlobSha1)) ||
        (asset.sha256 != null && !sha256) || (asset.gitBlobSha1 != null && !gitBlobSha1)) {
      throw new Error(`Invalid YuE2 integrity metadata for ${name}`);
    }
    return {
      name, size: asset.size,
      ...(sha256 && { sha256 }),
      ...(gitBlobSha1 && { gitBlobSha1 }),
      url: `${host}/${repository}/resolve/${revision}/${name}?download=true`,
    };
  });
  return { repository, revision, variant: model.variant, modelName, vaeName, assets };
}

export const legacyModel = normalizeModel({
  repository, revision: 'cca74d8980c00f30ab8d52248a367c01ad633ec2',
  variant: 'q4', modelName: variants.get('q4'), vaeName,
  assets: [
    [variants.get('q4'), 2665641504, 'b80215b59a7fe41a4c76b6163c0ae1031672f892b5951d66fefaa2053a815029'],
    [vaeName, 265218656, 'd4f4a05d8f291ae820cd1e43609da3fa91b56465810091a2b08c3350b751719d'],
    [sidecars[0], 959, 'ad3477bbef890bf98ae196c1e4b44779494a6231c4ab66f32708eabadf265329',
      '9584e50ba9d6e487690544e14dd7555edbe27973'],
    [sidecars[1], 466, '203830cebde6e3644eb291925362990d198e66c3b6006cd11f1aaa21904bcc61',
      'f8214009f5bb5425319e4519b12e4853ad72acf3'],
    [sidecars[2], 2561218, 'b2b1b8dfb5cc5f024bafc373121c6aba3f66f9a5a0269e243470a1de16a33186',
      '9b9b0e0416d84d7c88333eb261c77e5fe2d7f7be'],
    [sidecars[3], 1378, 'f0191bb9694009956de44e0c361a6f1334760be4c8f848e599bde242a54a0970',
      'f68832bef1b99f53dd70460f6b0d336971a664b8'],
  ].map(([name, size, sha256, gitBlobSha1]) => ({ name, size, sha256, gitBlobSha1 })),
});

function assetChange(previous, current) {
  if (!previous) return 'added';
  if (!current) return 'removed';
  if (previous.size !== current.size) return 'changed';
  const common = ['sha256', 'gitBlobSha1'].filter(key => previous[key] && current[key]);
  if (!common.length) return 'unknown';
  return common.every(key => previous[key] === current[key]) ? 'unchanged' : 'changed';
}

function assetChanges(first, second) {
  const previous = new Map((first?.assets ?? []).map(asset => [asset.name, asset]));
  const current = new Map(second.assets.map(asset => [asset.name, asset]));
  return Array.from(new Set([...current.keys(), ...previous.keys()]), name => ({
    name, status: assetChange(previous.get(name), current.get(name)),
  }));
}

export function sameAssets(first, second) {
  return assetChanges(normalizeModel(first), normalizeModel(second))
    .every(({ status }) => status === 'unchanged');
}

function hardwareEstimate(variant, state) {
  if (variant === 'q4') return { eligible: true, reason: 'Lowest memory requirement of the desktop variants' };

  const { device, memory } = state ?? {};
  const type = String(device?.type ?? '').toLowerCase();
  if (device?.backend === 'metal' || ['igpu', 'integrated'].includes(type)) {
    return { eligible: false, reason: 'Shared accelerator memory. Inspect the unified memory budget before selecting this variant.' };
  }
  if (!['gpu', 'dgpu', 'discrete'].includes(type)) {
    return { eligible: false, reason: 'Dedicated accelerator memory could not be confirmed' };
  }

  const [gpuTotal, gpuFree, systemTotal, systemFree] = variant === 'q8' ? [16, 12, 12, 4] : [24, 20, 16, 6];
  const eligible = device.memory?.total_bytes >= gpuTotal * gib && device.memory?.free_bytes >= gpuFree * gib &&
    memory?.totalBytes >= systemTotal * gib && memory?.freeBytes >= systemFree * gib;
  const estimate = `Estimated headroom requires ${gpuTotal} GiB total and ${gpuFree} GiB free dedicated accelerator memory, ` +
    `plus ${systemTotal} GiB total and ${systemFree} GiB free system memory`;
  const reason = eligible ? `${estimate}. Current readings meet this estimate.` : `${estimate}. Current readings are below it or unknown.`;
  return { eligible, reason: variant === 'bf16' ? `${reason} Verify with a short generation before longer runs.` : reason };
}

async function fetchJson(url) {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(10_000), redirect: 'error', headers: { accept: 'application/json' },
  });
  if (!response.ok) throw new Error(`Could not read YuE2 catalog metadata at ${url} (HTTP ${response.status})`);
  return { data: await response.json(), nextPage: response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1] };
}

async function repositoryInfo(name, revision) {
  const url = `${api}/${name}${revision ? `/revision/${revision}` : ''}`;
  const { data } = await fetchJson(url);
  const sha = digest(data?.sha, sha1Pattern);
  if (data?.id !== name || !sha || (revision && revision !== sha)) {
    throw new Error(`Invalid Hugging Face repository metadata for ${name}`);
  }
  return {
    repository: name, revision: sha, url: `${host}/${name}`,
    lastModified: typeof data.lastModified === 'string' ? data.lastModified : null,
    license: typeof data.cardData?.license === 'string' ? data.cardData.license : null,
  };
}

async function upstreamInfo(name) {
  try {
    return await repositoryInfo(name);
  } catch (error) {
    return { repository: name, url: `${host}/${name}`, error: error.message };
  }
}

async function latestCommit(revision) {
  try {
    const { data } = await fetchJson(`${api}/${repository}/commits/${revision}?limit=1`);
    const commit = data?.[0];
    if (digest(commit?.id, sha1Pattern) !== revision) return null;
    return {
      revision,
      title: typeof commit.title === 'string' ? commit.title : null,
      date: typeof commit.date === 'string' ? commit.date : null,
      url: `${host}/${repository}/commit/${revision}`,
    };
  } catch {
    return null;
  }
}

async function treeFiles(revision) {
  const base = new URL(`${api}/${repository}/tree/${revision}?recursive=true`);
  let page = base;
  const files = new Map();
  const expected = new Set([...variants.values(), vaeName, ...sidecars]);
  for (let count = 0; count < 10; count++) {
    const { data, nextPage } = await fetchJson(page);
    if (!Array.isArray(data)) throw new Error('Invalid YuE2 catalog file list');
    for (const entry of data) {
      if (!expected.has(entry?.path)) continue;
      if (entry.type !== 'file' || files.has(entry.path)) throw new Error(`Invalid YuE2 catalog entry for ${entry.path}`);
      files.set(entry.path, entry);
    }
    if (!nextPage) return files;
    page = new URL(nextPage, page);
    if (page.origin !== base.origin || page.pathname !== base.pathname || page.username || page.password) {
      throw new Error('Invalid next page in the YuE2 catalog');
    }
  }
  throw new Error('YuE2 catalog file list exceeded the page limit');
}

function catalogAsset(entry) {
  const name = entry.path;
  if (entry.lfs != null) {
    const sha256 = digest(entry.lfs.oid, sha256Pattern);
    if (!sha256 || entry.size !== entry.lfs.size) throw new Error(`Invalid YuE2 LFS metadata for ${name}`);
    return { name, size: entry.lfs.size, sha256 };
  }
  return { name, size: entry.size, gitBlobSha1: entry.oid };
}

export async function inspectModels(state, requestedRevision) {
  const selected = digest(requestedRevision, sha1Pattern);
  if (requestedRevision !== undefined && !selected) throw new Error('YuE2 revision must be a full 40-character Git commit');
  const latest = await repositoryInfo(repository);
  const revision = selected ?? latest.revision;
  const [info, files, latestChange, upstream] = await Promise.all([
    revision === latest.revision ? latest : repositoryInfo(repository, revision),
    treeFiles(revision),
    latestCommit(latest.revision),
    Promise.all(['m-a-p/YuE2-3B', 'm-a-p/YuE2-Vae'].map(upstreamInfo)),
  ]);

  const candidates = [];
  for (const [variant, modelName] of variants) {
    const names = assetNames(modelName);
    if (!names.every(name => files.has(name))) continue;
    const model = normalizeModel({ repository, revision, variant, modelName, vaeName,
      assets: names.map(name => catalogAsset(files.get(name))),
    });
    candidates.push({ model, ...hardwareEstimate(variant, state), changes: assetChanges(state?.model, model) });
  }
  if (!candidates.length) throw new Error(`No complete supported desktop YuE2 model publishes at ${revision}`);

  const recommendedVariant = ['q8', 'q4'].find(variant =>
    candidates.some(candidate => candidate.model.variant === variant && candidate.eligible)) ?? null;
  return { ...info, latestRevision: latest.revision, latestChange, upstream, candidates, recommendedVariant };
}
