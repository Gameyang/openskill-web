# Setup and Pinned Dependencies

`rive-svg` stores all downloaded archives, binaries, model weights, and `manifest.json` under a user-owned data directory resolved from `OPENSKILL_RIVE_SVG_HOME` or `%LOCALAPPDATA%\OpenSkill\RiveSVG`. Nothing is downloaded automatically until you run `setup`.

## Platform and hardware requirements

- **Operating System**: Windows 10/11 x64 (`win32-x64`) with built-in PowerShell 5.1+, `.NET Framework 4.x System.Drawing`, and `tar.exe`.
- **Runtime**: Node.js `>= 20`.
- **Preview & Scoring**: Microsoft Edge or Google Chrome (`OPENSKILL_RIVE_SVG_BROWSER` overrides auto-detection) for SVG rasterization and SSIM scoring.
- **Rive Animation Build & Live Window (`rive-cli`)**: Official Rive CLI `1.14.1` (`rive.exe`). Installs into `OPENSKILL_RIVE_SVG_HOME` via `setup --tools rive-cli --verify`, or auto-detects an existing system install at `%USERPROFILE%\.rive\bin\rive.exe` (`OPENSKILL_RIVE_CLI` overrides). Offline local verification, `--screenshot`, `--commands`, `--bench`, and live interactive preview windows work with **no login**; `rive login` + `--publish` is only required when writing a signed `.riv` binary to disk or pushing to Rive cloud workspaces.
- **Optional Local VLM (`unlimited-svg`)**:
  - Vulkan 1.x GPU with at least `6 GiB` VRAM recommended (tested on AMD Radeon RX 6800 XT 16 GiB via `Vulkan0`).
  - At least `5.5 GiB` free disk space in `OPENSKILL_RIVE_SVG_HOME`.

Run hardware and installation inspection first:

```powershell
node scripts/rive-svg.mjs status
```

## Pinned upstream packages and licenses

Every remote download verifies exact byte size and SHA-256 digest during streaming download before moving `.part` files into place.

| Tool ID | Publisher / Repository | Version / Commit | License | Asset (`win32-x64`) | Exact Size (bytes) | Pinned SHA-256 |
| --- | --- | --- | --- | --- | --- | --- |
| `vtracer` | [visioncortex/vtracer](https://github.com/visioncortex/vtracer) | `1.0.0` | MIT | `vtracer-x86_64-pc-windows-msvc.zip` | `993,306` | `3aa7a15f816c75d551915c743c01a5b44f042c632a193dd1b2738def5cff2008` |
| `rekha` | [vexyl-ai/rekha](https://github.com/vexyl-ai/rekha) | `v0.2.3` | **AGPL-3.0-or-Commercial** | `rekha_0.2.3_windows_amd64.zip` | `4,764,690` | `b67ecedc1cea615252809acabc33c14efa38a9547ed411677065fb0192bd2f0b` |
| `unlimited-svg` (runtime) | [ggml-org/llama.cpp](https://github.com/ggml-org/llama.cpp) | `b13171` | MIT | `llama-b13171-bin-win-vulkan-x64.zip` | `39,010,051` | `71436f810fce3195ce5f90603184cc14da31f5401c60d1624ef8c723ff74a0cd` |
| `unlimited-svg` (model) | [markldn/Unlimited-SVG-GGUF](https://huggingface.co/markldn/Unlimited-SVG-GGUF) | `f54081ee` (`f54081eec87ea8d3d93a6103e026ef5bdd2ee8f8`) | MIT | `Unlimited-SVG-Q8_0.gguf` | `3,125,988,384` | `e35778a7dd13d9cf1fa2a506e918c3d665d90226a5054f36d1a410db0dcfcaa1` |
| `unlimited-svg` (vision) | [markldn/Unlimited-SVG-GGUF](https://huggingface.co/markldn/Unlimited-SVG-GGUF) | `f54081ee` (`f54081eec87ea8d3d93a6103e026ef5bdd2ee8f8`) | MIT | `mmproj-Unlimited-SVG-F16.gguf` | `825,245,696` | `e227ad3627b131b3cf6b3a97d15135f30cacd45df3925b377bfbd15d1805f13a` |
| `rive-cli` | [Rive CLI](https://rive.app/docs/cli) (`releases.rive.app/cli`) | `1.14.1` | **Proprietary** (Rive Terms of Service; local build/preview free offline, `--publish` needs login) | `rive-windows-x64.tar.gz` | `23,216,727` | `81b57062bd74795ffa12774324cab1bc252bf1f6ff844b31172e037bc90cd456` |

> **Licensing note**: `rekha` is dual-licensed under `AGPL-3.0-or-Commercial`, and `rive-cli` is proprietary under Rive's Terms of Service. If your project requires permissive-only vector tooling, install only `vtracer` (and optionally `unlimited-svg`), all of which are MIT-licensed.

## Installing subsets and reusing state

```powershell
# Recommended vectorization + Rive animation pair (~29 MiB)
node scripts/rive-svg.mjs setup --tools vtracer,rekha,rive-cli --verify

# Optional VLM semantic part planner (~3.8 GiB)
node scripts/rive-svg.mjs setup --tools unlimited-svg --verify
```

- `--verify` executes `vtracer.exe --version`, `rekha.exe -version`, `rive.exe --version`, checks `llama-server.exe --list-devices` Vulkan device visibility, and validates model weights against pinned SHA-256 digests.
- Re-running `setup` skips already verified binaries/archives cleanly and preserves other tools registered in `manifest.json`.
- Setting `OPENSKILL_RIVE_SVG_HOME` isolates caches cleanly per test or user workspace.

## Tested verification log

*(Verified by `Antigravity` on a copied `skills/rive-svg/` directory with an empty `OPENSKILL_RIVE_SVG_HOME` directory unless noted as pre-skill spike or unverified.)*

| Check | Agent / Platform / Runtime | GPU / Hardware | Outcome |
| --- | --- | --- | --- |
| `Discovery, empty status, setup --tools vtracer,rekha,rive-cli --verify`, and repeat cached reuse | `Antigravity` on Windows 11 x64 (`win32-x64`), Node `v24.12.0`, `vtracer 1.0.0`, `rekha v0.2.3`, `rive-cli 1.14.1` | AMD Ryzen 7 7800X3D (16 cores), 15.2 GiB RAM, AMD Radeon RX 6800 XT (16 GiB VRAM, `Vulkan 1.4.315`), `msedge.exe` | **Verified (copy + empty data dir)**: clean `status`, SHA-256 download (`rive-windows-x64.tar.gz`, `23,216,727` bytes) + `-version`/`--version` verification, repeat run hit `[cache]` with no re-download |
| `rive-build` (single SVG + 2-part manifest) & `rive-preview` | Same isolated copy + empty data dir (`rive 1.14.1` offline verify, `--bench=5`, `--commands`, detached `rive .`) | Same | **Verified**: single SVG (`48.2 FPS`, `0` errors) and 2-part manifest (`65,517` objects, automatic RML front-to-back reversal, `46.8 FPS`, `motionDelta MAE 3.27`); `rive-preview` spawned live window and confirmed active PID |
| Full 8-layer `VictorianMaid` animated Rive character (`scene.rml`, `240` frames @ `60fps`) | Installed skill (`~/.agents/skills/rive-svg`), mixed `high` pale foreground + `grad` backdrop layers | Same | **Verified**: `379,976` objects (`0` errors, `problems: []`), `bench render 89.45 ms`, Global SSIM `84.48%` at frame 0, visual keyframe checks `f000`–`f180` (`MAE 15.99`–`17.22`), live desktop preview opened via `rive .` |
| `trace --engine vtracer --profile 95 --score` (`864x1152` illustration) | Same isolated copy + empty data dir (`msedge.exe` preview + `.NET System.Drawing` C# SSIM) | Same | **Verified**: `2,328 ms`, `20,656` paths, Global SSIM `89.76%`, Foreground SSIM `80.76%`, BBox SSIM `86.73%`, PSNR `25.51 dB`, MAE `5.21` |
| `trace --engine rekha --profile 95 --score` (`864x1152` illustration) | Same isolated copy + empty data dir (`.NET HighQualityBicubic` `2x` pre-upscale) | Same | **Verified**: `88,555 ms`, `35,120` paths, `6` gradients, Global SSIM `95.09%`, Foreground SSIM `90.88%`, BBox SSIM `93.76%`, PSNR `29.77 dB`, MAE `3.71` |
| `normalize`, `plan-parts --svg`, and `score` (`maid-full-rive.svg`) | Same isolated copy | Same | **Verified**: expanded `105` `<use>` instances, renamed `3` colliding `<defs>` gradients (`face__def`, `bodice__def`, `fan__def`) preserving clean body group IDs, extracted `16` layers (`10` occluded), Global SSIM `62.66%` |
| `prep crop-part` + `prep matte-white` + `trace` + `assemble --score-ref` | Same isolated copy (VTracer `high` + Rekha `high --matte-white`) | Same | **Verified**: assembled `864x1152` Rive SVG (`29,095` paths, `20` gradients, `0` warnings, `0` duplicate IDs) |
| Live `unlimited-svg` Vulkan VLM download (`3.8 GiB`) & inference | Pre-skill spike (`exp/rive-svg-test`), `llama.cpp b13171` Vulkan + `Unlimited-SVG-Q8_0.gguf` | AMD Radeon RX 6800 XT (`Vulkan0`, `--no-mmproj-offload --flash-attn on`) | **Verified in pre-skill spike** (`82.8 s`, `20,034` tok, `273.05 tok/s`); isolated empty-dir release-copy re-download & live wrapper inference **not run** during release copy check to avoid `3.8 GiB` re-download |
| Non-Windows OS / NVIDIA CUDA / other GPUs | Non-`win32-x64` or non-Radeon Vulkan hosts | Other hardware | **Unverified** (scripts require Windows PowerShell `.NET System.Drawing` and Windows x64 binaries) |
