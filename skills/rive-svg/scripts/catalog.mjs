/**
 * Pinned upstream tool digests, licensing metadata, and vectorization presets
 * for the standalone OpenSkill Rive SVG pipeline.
 */

export const UNLIMITED_SVG_COMMIT = 'f54081eec87ea8d3d93a6103e026ef5bdd2ee8f8';

export const CATALOG = Object.freeze({
  vtracer: {
    id: 'vtracer',
    repo: 'visioncortex/vtracer',
    version: '1.0.0',
    license: 'MIT',
    exeName: 'vtracer.exe',
    assetName: 'vtracer-x86_64-pc-windows-msvc.zip',
    size: 993306,
    sha256: '3aa7a15f816c75d551915c743c01a5b44f042c632a193dd1b2738def5cff2008',
    url: 'https://github.com/visioncortex/vtracer/releases/download/1.0.0/vtracer-x86_64-pc-windows-msvc.zip',
  },
  rekha: {
    id: 'rekha',
    repo: 'vexyl-ai/rekha',
    version: 'v0.2.3',
    license: 'AGPL-3.0-or-Commercial',
    exeName: 'rekha.exe',
    assetName: 'rekha_0.2.3_windows_amd64.zip',
    size: 4764690,
    sha256: 'b67ecedc1cea615252809acabc33c14efa38a9547ed411677065fb0192bd2f0b',
    url: 'https://github.com/vexyl-ai/rekha/releases/download/v0.2.3/rekha_0.2.3_windows_amd64.zip',
  },
  llamaCpp: {
    id: 'llamaCpp',
    repo: 'ggml-org/llama.cpp',
    version: 'b13171',
    license: 'MIT',
    exeName: 'llama-server.exe',
    assetName: 'llama-b13171-bin-win-vulkan-x64.zip',
    size: 39010051,
    sha256: '71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd',
    url: 'https://github.com/ggml-org/llama.cpp/releases/download/b13171/llama-b13171-bin-win-vulkan-x64.zip',
  },
  unlimitedSvg: {
    id: 'unlimitedSvg',
    repo: 'markldn/Unlimited-SVG-GGUF',
    commit: UNLIMITED_SVG_COMMIT,
    shortCommit: UNLIMITED_SVG_COMMIT.slice(0, 8),
    license: 'MIT',
    model: {
      name: 'Unlimited-SVG-Q8_0.gguf',
      size: 3125988384,
      sha256: 'e35778a7dd13d9cf1fa2a506e918c3d665d90226a5054f36d1a410db0dcfcaa1',
      url: `https://huggingface.co/markldn/Unlimited-SVG-GGUF/resolve/${UNLIMITED_SVG_COMMIT}/Unlimited-SVG-Q8_0.gguf`,
    },
    mmproj: {
      name: 'mmproj-Unlimited-SVG-F16.gguf',
      size: 825245696,
      sha256: 'e227ad3627b131b3cf6b3a97d15135f30cacd45df3925b377bfbd15d1805f13a',
      url: `https://huggingface.co/markldn/Unlimited-SVG-GGUF/resolve/${UNLIMITED_SVG_COMMIT}/mmproj-Unlimited-SVG-F16.gguf`,
    },
  },
  riveCli: {
    id: 'rive-cli',
    repo: 'rive-app/cli (releases.rive.app)',
    version: '1.14.1',
    license: 'Proprietary (Rive Terms of Service; offline local build/preview free, login required only for --publish/--rev/push)',
    exeName: 'rive.exe',
    assetName: 'rive-windows-x64.tar.gz',
    size: 23216727,
    sha256: '81b57062bd74795ffa12774324cab1bc252bf1f6ff844b31172e037bc90cd456',
    url: 'https://releases.rive.app/cli/v1.14.1/rive-windows-x64.tar.gz',
  },
});

export const VALID_TOOLS = Object.freeze(['vtracer', 'rekha', 'unlimited-svg', 'rive-cli']);
export const VALID_ENGINES = Object.freeze(['vtracer', 'rekha']);
export const VALID_PROFILES = Object.freeze(['balanced', 'grad', 'high', '95']);

/**
 * Build CLI arguments for VTracer or Rekha given a profile name.
 */
export function buildTracePreset(engine, profile) {
  if (!VALID_ENGINES.includes(engine)) {
    throw new Error(`Unsupported engine "${engine}". Expected one of: ${VALID_ENGINES.join(', ')}`);
  }
  if (!VALID_PROFILES.includes(profile)) {
    throw new Error(`Unsupported profile "${profile}". Expected one of: ${VALID_PROFILES.join(', ')}`);
  }

  if (engine === 'vtracer') {
    const presets = {
      balanced: {
        upscale: 1,
        buildArgs: (srcPath, rawOut) => [
          '--clustering', 'color-cluster',
          '--hierarchical', 'stacked',
          '--mode', 'spline',
          '--filter-speckle', '6',
          '--color-precision', '6',
          '--gradient-step', '16',
          '--simplify', '1.8',
          '--max-colors', '48',
          '--optimize', '2',
          '-i', srcPath,
          '-o', rawOut,
        ],
      },
      grad: {
        upscale: 1,
        buildArgs: (srcPath, rawOut) => [
          '--clustering', 'color-cluster',
          '--hierarchical', 'stacked',
          '--mode', 'spline',
          '--filter-speckle', '4',
          '--color-precision', '7',
          '--gradient-step', '4',
          '--simplify', '1.2',
          '--optimize', '2',
          '-i', srcPath,
          '-o', rawOut,
        ],
      },
      high: {
        upscale: 1,
        buildArgs: (srcPath, rawOut) => [
          '--clustering', 'color-cluster',
          '--hierarchical', 'stacked',
          '--mode', 'spline',
          '--filter-speckle', '2',
          '--color-precision', '7',
          '--gradient-step', '8',
          '--simplify', '1.0',
          '--optimize', '2',
          '-i', srcPath,
          '-o', rawOut,
        ],
      },
      95: {
        upscale: 1,
        buildArgs: (srcPath, rawOut) => [
          '--clustering', 'color-cluster',
          '--hierarchical', 'stacked',
          '--mode', 'spline',
          '--filter-speckle', '1',
          '--color-precision', '8',
          '--gradient-step', '3',
          '--simplify', '0.5',
          '--optimize', '2',
          '-i', srcPath,
          '-o', rawOut,
        ],
      },
    };
    return presets[profile];
  }

  const rekhaPresets = {
    balanced: {
      upscale: 1,
      buildArgs: (srcPath, rawOut) => [
        '-preset', 'poster',
        '-hierarchical', 'stacked',
        '-mode', 'spline',
        '-gradients',
        '-gradient-tolerance', '0.04',
        '-color-tolerance', '0.06',
        '-max-colors', '48',
        '-filter-speckle', '6',
        '-fit-tolerance', '1.2',
        '-simplify', '0.8',
        '-refine',
        '-o', rawOut,
        srcPath,
      ],
    },
    grad: {
      upscale: 1,
      buildArgs: (srcPath, rawOut) => [
        '-preset', 'photo',
        '-hierarchical', 'stacked',
        '-mode', 'spline',
        '-gradients',
        '-gradient-tolerance', '0.03',
        '-color-tolerance', '0.035',
        '-max-colors', '0',
        '-filter-speckle', '4',
        '-fit-tolerance', '1.0',
        '-simplify', '0.6',
        '-refine',
        '-o', rawOut,
        srcPath,
      ],
    },
    high: {
      upscale: 1,
      buildArgs: (srcPath, rawOut) => [
        '-preset', 'photo',
        '-hierarchical', 'stacked',
        '-mode', 'spline',
        '-gradients',
        '-gradient-tolerance', '0.015',
        '-color-precision', '8',
        '-color-tolerance', '0.018',
        '-max-colors', '0',
        '-filter-speckle', '1',
        '-fit-tolerance', '0.45',
        '-simplify', '0.3',
        '-stroke', '0.5',
        '-refine',
        '-o', rawOut,
        srcPath,
      ],
    },
    95: {
      upscale: 2,
      buildArgs: (srcPath, rawOut) => [
        '-preset', 'photo',
        '-hierarchical', 'stacked',
        '-mode', 'spline',
        '-gradients',
        '-gradient-tolerance', '0.012',
        '-color-precision', '8',
        '-color-tolerance', '0.014',
        '-max-colors', '0',
        '-filter-speckle', '4',
        '-fit-tolerance', '0.6',
        '-simplify', '0.35',
        '-stroke', '0.6',
        '-scale', '2',
        '-refine',
        '-o', rawOut,
        srcPath,
      ],
    },
  };
  return rekhaPresets[profile];
}
