---
name: rive-svg
description: Convert 2D illustrations into high-fidelity (~95% SSIM) Rive-ready layered SVGs, rigged multi-layer animated Rive RML projects, and live Rive desktop previews on Windows. Uses Rekha or VTracer for precision vectorization, Unlimited-SVG (via Vulkan llama.cpp) for semantic layer planning, zero-Python raster prep helpers for occlusion redraws, and the official Rive CLI for building, keyframe verification, and live animation playback. Use when the user gives an image and asks to convert it for Rive, animate a character or illustration in Rive, split parts/layers for rigging, or launch a live Rive preview.
license: MIT
compatibility: Windows x64, Node.js 20+, Edge or Chrome for headless SVG rendering; Rive CLI 1.14.1 for Rive RML build and live preview; Vulkan GPU (6+ GiB VRAM) optional for Unlimited-SVG part planning
---

# Rive SVG

Convert static 2D illustrations into high-fidelity vector SVGs, animated Rive RML projects (`scene.rml`), and live interactive Rive desktop previews on Windows with zero Python or npm dependencies. Runs standalone from any copied skill directory and keeps downloaded runtimes, weights, and default outputs outside the skill directory under `OPENSKILL_RIVE_SVG_HOME` (default `%LOCALAPPDATA%\OpenSkill\RiveSVG`).

## Prerequisites and licenses

- **OS and runtime**: Windows 10/11 x64 (`win32-x64`), PowerShell 5.1+ (.NET `System.Drawing`), `tar.exe`, and Node.js 20+.
- **Network access**: Only during `setup` to fetch pinned upstream releases from GitHub (`visioncortex/vtracer`, `vexyl-ai/rekha`, `ggml-org/llama.cpp`), Hugging Face (`markldn/Unlimited-SVG-GGUF`), and Rive (`releases.rive.app/cli`), verified against pinned SHA-256 digests.
- **Browser**: Microsoft Edge or Google Chrome (auto-detected, or set `OPENSKILL_RIVE_SVG_BROWSER`) for SVG preview renders and `score`.
- **Optional GPU**: Vulkan-capable discrete GPU (`>= 6 GiB` VRAM recommended) for local `unlimited-svg` semantic decomposition (~3.8 GiB GGUF weights).
- **Upstream licenses**:
  - Skill instructions and scripts: [MIT License](LICENSE)
  - `vtracer` `1.0.0`, `llama.cpp` `b13171`, `markldn/Unlimited-SVG-GGUF`: **MIT**
  - `rekha` `v0.2.3`: **AGPL-3.0-or-Commercial** (only downloaded when you include `rekha` in `--tools`; omit `rekha` and use `--engine vtracer` for a permissive-only vector pipeline)
  - `rive-cli` `1.14.1` (`rive.exe`): **Proprietary** ([Rive Terms of Service](https://rive.app/legal); offline local RML compile, headless PNG capture, and native live preview window run locally without signing in; `rive login` + `--publish` is only needed to export a signed `.riv` binary file or push to a Rive cloud workspace).

Read [setup reference](references/setup.md) before installing tools and [Rive workflow reference](references/rive-workflow.md) for manifests, trace profiles, RML choreography presets, and command options.

## Workflow

Run all commands from the skill directory (where `SKILL.md` lives):

### 1. Inspect machine capabilities and installed tools

```powershell
node scripts/rive-svg.mjs status
```

Reports CPU, RAM, 64-bit GPU VRAM, Vulkan devices, headless browser path, `rive.exe` detection (managed or `%USERPROFILE%\.rive\bin\rive.exe`), free disk space, and installed engines.

### 2. Install selected local tools

Install only the engines you need (every download is verified against its pinned SHA-256 digest before registration):

```powershell
# Vectorizers + official Rive CLI for building and launching live previews (~29 MiB total)
node scripts/rive-svg.mjs setup --tools vtracer,rekha,rive-cli --verify

# Permissive vector baseline + Rive CLI (skipping AGPL-3.0 Rekha)
node scripts/rive-svg.mjs setup --tools vtracer,rive-cli --verify

# Optional local VLM layer decomposition (~3.8 GiB download, Vulkan GPU)
node scripts/rive-svg.mjs setup --tools unlimited-svg --verify
```

All managed runtimes, archives, and `manifest.json` live under `OPENSKILL_RIVE_SVG_HOME` (`%LOCALAPPDATA%\OpenSkill\RiveSVG`). Repeat runs reuse verified caches cleanly.

### 3. Single-image path: ~95% SVG + animated Rive preview

When the user supplies an image and wants a faithful vector Rive animation quickly without part splitting:

```powershell
# 1. Vectorize at ~95% SSIM (use --engine vtracer --profile 95 for MIT-only ~90% SSIM)
node scripts/rive-svg.mjs trace --in art.jpg --out out\art.rive.svg --engine rekha --profile 95 --matte-white --preview out\art.preview.png --score

# 2. Build a runnable animated Rive project (breathing/sway loop), verify, render keyframes, and launch live window
node scripts/rive-svg.mjs rive-build --svg out\art.rive.svg --out-dir out\rive-project --frames 0,60,120,180 --score-ref art.jpg --preview
```

Inspect `frames\f000.png` and `frames\f120.png` visually to verify clean edges and animation playback.

### 4. Multi-part animated Rive character pipeline

For full Spine/Rive character rigging where overlapping limbs, hair, props, and clothing animate independently around anatomical pivots:

1. **Plan semantic parts** (uses local `unlimited-svg` VLM or an existing `--svg`):
   ```powershell
   node scripts/rive-svg.mjs plan-parts --in character.jpg --out-dir out\parts
   ```
   Generates `semantic.rive.svg` and `parts-plan.json` containing z-order, pixel `box`, inferred `role`, `pivot`, `occludedBy`, `needsHiddenRedraw`, and per-part `editPrompt` values.
2. **Isolate and redraw occluded parts**:
   - Use an image-editing model/subagent with the reference illustration and each part's `editPrompt` on a solid `#FFFFFF` background, strictly locking aspect ratio and pixel framing (`Do NOT zoom, crop, shift, or recenter`).
   - Run `prep matte-white --in <part.jpg> --out <part.matte.png> --threshold 246 --feather 2` to strip exterior white background via border flood-fill while keeping interior whites intact. (Use `prep crop-part` or `prep upscale` when tracing tight crops.)
3. **Trace each part for Rive**:
   - **Important fidelity rule**: Use `--profile high` on pale skin, white lace cuffs/aprons, faces, and fine props (`head_face`, `arm_hand`, `prop`, delicate white `skirt_drapery`); `--profile grad` (`-color-tolerance 0.035`) can drop near-white highlights and thin finger contours on transparent cutouts. Use `--profile grad` only on darker/heavier backdrop layers (`hair_back`, `torso`, `ornament`) to balance frame rate.
   ```powershell
   node scripts/rive-svg.mjs trace --in out\parts\face.matte.png --out out\parts\face.rive.svg --engine rekha --profile high
   ```
4. **Assemble SVG and build animated Rive project**:
   - Author an `assemble-manifest.json` ordered **back-to-front** (each part specifying `id`, `role`, `svgPath`, `pivot: [x, y]`, placement, and optional `motion` amplitudes).
   ```powershell
   # Optional: produce a single combined Rive-normalized layered SVG
   node scripts/rive-svg.mjs assemble --manifest out\manifest.json --out out\rig.rive.svg --preview out\rig.preview.png --score-ref character.jpg

   # Convert all manifest layers into an animated Rive project (`rive.yaml` + `scene.rml`), verify, render frames, and launch Rive preview
   node scripts/rive-svg.mjs rive-build --manifest out\manifest.json --out-dir out\rive-project --frames 0,50,115,180 --bench 20 --score-ref character.jpg --preview
   ```
   `rive-build` automatically reverses manifest order into RML's front-to-back draw order, wraps every layer in centered `Pivot_<id>` / `Offset_<id>` nodes, adds `StateMachine` auto-play + `LinearAnimation` cubic-eased keyframes, runs `rive --verify` and `rive inspect --summary`, renders verification keyframes, and opens the live Rive window.

### 5. Launch live preview or normalize/score standalone files

```powershell
# Open or reopen the interactive native Rive preview window on Windows
node scripts/rive-svg.mjs rive-preview --project out\rive-project

# Clean/normalize any standalone SVG for Rive import or score fidelity
node scripts/rive-svg.mjs normalize --in raw.svg --out clean.rive.svg
node scripts/rive-svg.mjs score --ref character.jpg --svg clean.rive.svg --preview verify.png
```

To export a signed binary `.riv` file to disk for app/web distribution, sign in once with `rive login` and run `rive <project-dir> --publish`.

## Expected outputs

- Every command prints structured JSON to `stdout` and human-readable progress to `stderr`, exiting non-zero on failure.
- `trace --score`, `assemble --score-ref`, `rive-build --score-ref`, and `score` report `globalSsimPct`, `foregroundSsimPct`, `bboxSsimPct`, `psnrDb`, and `rgbMae` via `.NET System.Drawing`.
- `rive-build --frames ...` additionally reports `motionDelta` between rendered animation keyframes, `bench` FPS metrics, and `preview.pid` when `--preview` is enabled.
