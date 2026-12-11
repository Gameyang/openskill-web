# Rive SVG Workflow & Reference

## Command reference

### `trace` — Single-pass vectorization

```powershell
node scripts/rive-svg.mjs trace --in <imgPath> --out <rive.svg> [--engine rekha|vtracer] [--profile balanced|grad|high|95] [--matte-white] [--threshold 246] [--feather 2] [--preview <png>] [--score]
```

| Engine | Profile | Pre-upscale | Notes |
| --- | --- | --- | --- |
| `rekha` | `balanced` | `1x` | Poster preset, gradients, max 48 colors, lightweight output |
| `rekha` | `grad` | `1x` | Photo preset, unconstrained colors, smooth gradient curves |
| `rekha` | `high` | `1x` | High detail curve fitting, fine stroke & speckle filtering |
| `rekha` | `95` *(default)* | `2x` (`HighQualityBicubic`) | Highest fidelity target (~95%+ global SSIM on dense 2D illustrations) |
| `vtracer` | `balanced` | `1x` | Max 48 colors, fast spline simplification |
| `vtracer` | `grad` | `1x` | Precision 7, low gradient-step splines |
| `vtracer` | `high` | `1x` | Speckle 2, high detail splines |
| `vtracer` | `95` | `1x` | Speckle 1, color precision 8, tight simplify `0.5` (~90% SSIM) |

- Adding `--matte-white` applies border-connected white flood-fill matte removal before vectorization so exterior white canvas becomes transparent without punching out interior whites (eyes, white lace, teeth, shirts).

### `plan-parts` — Semantic Rive layer planning

```powershell
node scripts/rive-svg.mjs plan-parts --in <imgPath> --out-dir <dir> [--max-tokens 28000] [--temp 0] [--pad white|gray] [--mode chat|completion] [--size 1024] [--svg <existing.svg>]
```

Runs `Unlimited-SVG` (`llama-server.exe` on `Vulkan0`, `--no-mmproj-offload --flash-attn on`) or analyzes a provided `--svg`, producing:
- `<dir>/semantic.raw.svg` and `<dir>/semantic.rive.svg`
- `<dir>/parts-plan.json`:

```json
{
  "totalParts": 16,
  "occludedPartsCount": 10,
  "parts": [
    {
      "id": "face",
      "zIndex": 3,
      "role": "head_face",
      "box": [244, 150, 310, 320],
      "pivot": [399, 438],
      "pathCount": 24,
      "occludedBy": ["front-hair", "fan"],
      "needsHiddenRedraw": true,
      "editPrompt": "Isolate only the \"face\" (head_face) layer..."
    }
  ]
}
```

Use `needsHiddenRedraw` and `editPrompt` when preparing occluded layers with an image-editing model/tool so hidden shoulders, necklines, hair strands, and skirts look complete when animated in Rive.

### `prep` — Windows raster preparation helpers

```powershell
# Upscale 2x via HighQualityBicubic before tracing detailed crops
node scripts/rive-svg.mjs prep upscale --in part.png --out part.2x.png --scale 2

# Crop bounding box [x,y,w,h] plus safety pad pixels
node scripts/rive-svg.mjs prep crop-part --in illustration.jpg --out part.crop.png --box 244,150,310,320 --pad 24

# Flood-fill white exterior background from image edges with soft alpha feathering
node scripts/rive-svg.mjs prep matte-white --in part.edit.png --out part.rgba.png --threshold 246 --feather 2
```

### `assemble` — Multi-part ID-namespaced Rive assembly

Create an assembly manifest JSON ordered back-to-front (matching desired Rive draw order):

```json
{
  "width": 864,
  "height": 1152,
  "viewBox": "0 0 864 1152",
  "parts": [
    {
      "id": "back_hair",
      "role": "hair_back",
      "svgPath": "parts/back_hair.rive.svg",
      "pivot": [432, 180],
      "offsetX": 0,
      "offsetY": 0,
      "dropWhiteBackground": true
    },
    {
      "id": "face",
      "role": "head_face",
      "svgPath": "parts/face.rive.svg",
      "pivot": [399, 438],
      "offsetX": 220,
      "offsetY": 126,
      "targetWidth": 358,
      "targetHeight": 368,
      "dropWhiteBackground": true
    }
  ]
}
```

Manifest part fields:
- `svgPath`: Relative to the manifest file directory (or absolute).
- `offsetX`, `offsetY`: Layer placement on the root canvas (in root `viewBox` coordinates).
- `scale`, or `targetWidth` / `targetHeight`: Explicit scaling for cropped parts traced at `2x`/`4x` scale. Full-canvas parts (`offsetX: 0, offsetY: 0`) matching root aspect ratio automatically scale to fill `width x height`.
- `pivot`: `[x, y]` recorded on the outer `<g>` via `data-rive-pivot="x,y"` for manual Rive bone/group pivot alignment.
- `dropWhiteBackground` (default `true`): Strips full-canvas near-white background rectangles/paths inside each traced part so parts stack transparently.

Run assembly:

```powershell
node scripts/rive-svg.mjs assemble --manifest out\manifest.json --out out\rig.rive.svg --preview out\rig.png --score-ref reference.jpg
```

### `rive-build` and `rive-preview` — Native Rive RML project, keyframes & live window

Convert a multi-part manifest (or a single SVG) into a runnable Rive RML project (`rive.yaml` + `scene.rml`), verify it via `rive.exe`, optionally benchmark and render verification frames, and open the live Rive preview window:

```powershell
# From a multi-part manifest
node scripts/rive-svg.mjs rive-build --manifest out\manifest.json --out-dir out\rive-project --frames 0,50,115,180 --bench 20 --score-ref reference.jpg --preview

# From a single SVG
node scripts/rive-svg.mjs rive-build --svg out\art.rive.svg --out-dir out\rive-project --frames 0,60,120,180 --score-ref reference.jpg --preview

# Open or re-open an existing Rive project window without rebuilding
node scripts/rive-svg.mjs rive-preview --project out\rive-project
```

Key behaviors:
- **Draw order reversal**: SVG stacks back-to-front; Rive RML draws the **first** declared child on top. `rive-build` automatically reverses `manifest.parts` when emitting `scene.rml` so foreground layers always render in front.
- **Pivot groups**: Each layer wraps in `<Node x="px" y="py" name="Pivot_..." id="0:N"><Node x="-px" y="-py" ...>` so rotations and breaths swing cleanly around `part.pivot` without shifting artwork alignment.
- **Role-based seamless Idle loop (`fps=60`, `duration=240`)**: `CubicEaseInterpolator(0.42, 0, 0.58, 1)` curves animate `BodyRoot` (`0:10`), `torso`, `head_face`/`hair_front`/`headwear`/`neck_collar`, `hair_back`, `arm_hand`, `prop`, `ornament`, and `skirt_drapery` (`background` stays static). You can override any part's motion in `manifest.json` via `"motion": { "rotAmp": 0.05, "yAmp": 4, "scaleYAmp": 0.015, "scaleXAmp": 0.01 }` or `"motion": { "static": true }`.
- **Detail vs. performance profile mix**: Use `rekha --profile high` on pale skin, eyes, faces, and white lace/aprons so near-white fills stay solid; use `--profile grad` on darker hair/torso/backdrop layers to reduce total vector count and keep Rive playback smooth.
- **Offline vs. signed `.riv` export**: Verification, headless frame rendering (`--commands`), benchmarking, and the live preview window run offline with zero Rive login. To compile and save a signed `.riv` binary to disk for deployment, sign in once (`rive login`) and run `rive <project-dir> --publish`.

### `normalize` and `score`

`normalize` applies Rive compatibility transforms safely on any SVG:
1. Removes `<script>`, `<foreignObject>`, and `<filter>` elements/attributes.
2. Inlines simple CSS `.class { ... }` declarations onto elements as SVG presentation attributes.
3. Expands `<use href="#..."/>` / `xlink:href` referencing `<defs>` definitions into standalone `<g transform="...">` groups (needed for Unlimited-SVG repeating ornaments like buttons/lace), removing no-longer-referenced `<defs>` definitions and warning on dangling typos.
4. Deduplicates any remaining duplicate `id` attributes outside `<defs>`.
5. Ensures `xmlns="http://www.w3.org/2000/svg"` and valid numeric `viewBox`.

`score` renders the SVG via headless Microsoft Edge/Chrome at the exact reference pixel dimensions and evaluates per-channel `sigma=1.5` Gaussian SSIM (`globalSsimPct`, `foregroundSsimPct`, `bboxSsimPct`), `psnrDb`, and `rgbMae` natively via `.NET System.Drawing`.
