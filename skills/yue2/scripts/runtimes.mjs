const repository = '0xShug0/audio.cpp';
const releases = `https://github.com/${repository}/releases`;
const releaseApi = `https://api.github.com/repos/${repository}/releases`;
const stableTag = /^v\d+\.\d+\.\d+$/;
const sha256 = /^[a-f0-9]{64}$/i;

export const platform = `${process.platform}-${process.arch}`;
export const target = {
  'win32-x64': {
    backend: 'vulkan',
    executable: 'audiocpp_cli.exe',
    archiveSuffix: 'bin-windows-x64-vulkan-portable.zip',
  },
  'darwin-arm64': {
    backend: 'metal',
    executable: 'audiocpp_cli',
    archiveSuffix: 'bin-macos-arm64-metal.tar.gz',
  },
}[platform];

export function normalizeRuntime(runtime) {
  const { version, archive } = runtime ?? {};
  if (!target || typeof version !== 'string' || !stableTag.test(version)) return null;
  const name = `audio-${version}-${target.archiveSuffix}`;
  if (archive?.name !== name || !Number.isSafeInteger(archive.size) || archive.size <= 0 ||
      typeof archive.sha256 !== 'string' || !sha256.test(archive.sha256)) return null;
  return {
    version,
    archive: {
      name, size: archive.size, sha256: archive.sha256.toLowerCase(),
      url: `${releases}/download/${version}/${name}`,
    },
    releaseUrl: `${releases}/tag/${version}`,
  };
}

const legacyVersion = 'v0.9.8';
const legacyArchive = {
  'win32-x64': {
    size: 57820788,
    sha256: '555af5f016e8bd7a00ec1f5d804f641fe48b52e757e9273b7eecebf3a43c35d4',
  },
  'darwin-arm64': {
    size: 44993254,
    sha256: '1382a6e0f0127e252b6fd2a9ceb1c7456d631b302b2c99ce7e1ef4183bb4b371',
  },
}[platform];

export const legacyRuntime = target ? normalizeRuntime({
  version: legacyVersion,
  archive: { name: `audio-${legacyVersion}-${target.archiveSuffix}`, ...legacyArchive },
}) : null;

export async function inspectRuntime(version) {
  if (version !== undefined && (typeof version !== 'string' || !stableTag.test(version))) {
    throw new Error('Use a stable audio.cpp tag such as v0.9.8');
  }
  if (version === legacyVersion && legacyRuntime) {
    return {
      version, releaseUrl: legacyRuntime.releaseUrl, publishedAt: null, candidate: legacyRuntime,
    };
  }

  const response = await fetch(`${releaseApi}/${version ? `tags/${version}` : 'latest'}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
    },
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Could not inspect audio.cpp releases (HTTP ${response.status})`);
  const release = await response.json();
  const tag = release?.tag_name;
  if (typeof tag !== 'string' || !stableTag.test(tag) || release.draft !== false ||
      release.prerelease !== false || (version && version !== tag)) {
    throw new Error('GitHub did not return the requested stable audio.cpp release');
  }

  const report = {
    version: tag, releaseUrl: `${releases}/tag/${tag}`,
    publishedAt: release.published_at ?? null, candidate: null,
  };
  if (!target) return { ...report, reason: `No packaged audio.cpp runtime for ${platform}` };

  const name = `audio-${tag}-${target.archiveSuffix}`;
  const asset = release.assets?.find(asset => asset.name === name && asset.state === 'uploaded');
  if (!asset) return { ...report, reason: `Release ${tag} has no uploaded ${name} archive` };
  const digest = typeof asset.digest === 'string' ? /^sha256:([a-f0-9]{64})$/i.exec(asset.digest) : null;
  if (!digest) return { ...report, reason: `GitHub did not publish a SHA-256 digest for ${name}` };

  const candidate = normalizeRuntime({ version: tag, archive: { name, size: asset.size, sha256: digest[1] } });
  if (!candidate || asset.browser_download_url !== candidate.archive.url) {
    return { ...report, reason: `GitHub returned inconsistent archive metadata for ${name}` };
  }
  return { ...report, candidate };
}
