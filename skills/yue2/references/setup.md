# YuE2 setup

Use this workflow before a first install, update, or change of model variant. Start with read-only checks, then present a device-specific plan and get the user's choice before installing.

## 1. Inspect the user's device

| Platform | Native Node.js | Accelerator |
| --- | --- | --- |
| Windows x64 | `win32-x64` | GPU and driver with Vulkan support |
| Apple Silicon macOS | `darwin-arm64` | Apple GPU with Metal |

Check the OS, CPU architecture, GPU and driver, dedicated or shared memory, available system RAM, and free space on the intended data volume. Use Node.js 22 or newer and the system `tar`. When Node.js is available, run these commands from the directory containing `SKILL.md` or use the script's absolute path.

```text
node --version
node -p "process.platform + '-' + process.arch"
tar --version
node scripts/yue2.mjs status
```

- On Windows, use `[System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture` and `Get-CimInstance Win32_VideoController | Select-Object Name, DriverVersion`. Use `Get-CimInstance Win32_OperatingSystem` for OS and system memory readings when needed. If a vendor utility reports VRAM, collect both total and free values.
- On macOS, use `uname -sm`, `system_profiler SPDisplaysDataType`, and `sysctl -n hw.memsize`. Use native arm64 Node.js and treat unified memory as shared with the OS and other apps.
- Use `status.memory` and `status.freeBytes` for available RAM and disk space. On an existing installation, `status.device` can provide accelerator and memory readings. For a clean device, use OS readings and label unavailable figures as unknown. If only a remote execution environment is accessible, ask for the relevant device details or run the checks in a local session.

If Node.js is missing, use the OS checks, check space on the target volume with `Get-PSDrive` on Windows or `df -k <existing-parent-directory>` on macOS, and include portable Node.js in the plan. The target table lists the runtime combinations packaged by this skill. Return the platform or driver diagnostic if there is no suitable target.

## 2. Research current releases

Run `node scripts/yue2.mjs models` for read-only catalog metadata when Node.js is available. Review the current upstream YuE2 and VAE revisions, GGUF conversion history, stable audio.cpp releases, and the runtime documentation for the candidate tag. Check which archive supports the device's backend, whether its publisher supplies a SHA-256 digest, and whether the GGUF revision has all files for the chosen model. An upstream model update can precede a compatible GGUF conversion. [YuE2 model and revision history](https://huggingface.co/m-a-p/YuE2-3B/commits/main), [VAE revision history](https://huggingface.co/m-a-p/YuE2-Vae/commits/main), [GGUF revision history](https://huggingface.co/audio-cpp/Yue2-3B-GGUF/commits/main), [audio.cpp releases](https://github.com/0xShug0/audio.cpp/releases)

Compare those candidates with the installed selection or the pinned baseline. Use `models --revision <full-GGUF-commit-SHA>` to inspect a specific conversion. Treat `eligible` as an estimate, especially when GPU readings are unavailable or memory is shared. If a newer combination lacks compatibility evidence, recommend a verified combination and explain the difference. When current metadata is unavailable, report the research gap and offer the pinned baseline where it fits. `models --probe` can download and unpack the active runtime or the pinned runtime on a fresh install. Include that step in the proposed plan if an actual runtime probe is needed. [Baseline audio.cpp YuE2 documentation](https://github.com/0xShug0/audio.cpp/blob/v0.9.8/docs/models/yue2.md)

## 3. Propose a plan and ask for the user's priority

Summarize the device, existing installation, requested use, any known track length, and memory or disk constraints. Review the model terms for the intended use while choosing candidates. For each viable option, name the runtime tag and backend, full GGUF commit, model variant, estimated download and disk needs, and the expected tradeoff. Add the archive's `size` to the total size of the chosen candidate's `model.assets` for the uncached download. Allow space for the extracted runtime, new model files, and WAV output. Include the source links and disclose which combinations have test evidence on comparable hardware. [Distribution sources and model terms](#distribution-sources)

| User priority | Candidate to consider | Explain the tradeoff |
| --- | --- | --- |
| Quality first | Q8_0 (`q8`), or BF16 (`bf16`) when there is ample headroom and fidelity to the original weights is the goal | Higher weight precision increases download size and memory demand. Compare representative audio to judge the audible difference. |
| Performance first | Q4_0 (`q4`) when download size, memory headroom, or iteration time is the priority | Q4_0 has the smallest weights of these variants. Actual generation speed depends on the hardware, backend, and request. Use measured `generationSeconds` for a representative comparison. |

Recommend one option for the user's device and explain why. If both options fit, ask which priority the user wants. If only one fits, explain the limiting resource and ask whether to proceed with that plan. Honor a priority the user already stated and show the resulting plan. When a choice is needed, wait for the answer before downloading or installing.

> Your available GPU memory makes the Q4_0 plan the safer first trial. Q8_0 gives higher weight precision and needs a larger download and more GPU memory. Would you like to try the quality-first plan or start with the performance-first plan?

## 4. Install and verify the selected plan

If the plan includes Node.js, download the supported LTS Windows x64 ZIP or macOS arm64 archive, verify it against that release's `SHASUMS256.txt`, and extract it to a user-owned directory. Call the extracted `node.exe` or `bin/node` by its absolute path. [Official Node.js downloads and checksums](https://nodejs.org/dist/)

If the agreed plan includes a runtime probe, run `node scripts/yue2.mjs models --probe` before downloading weights. Revisit the recommendation with the user if the probe shows a material change in accelerator support or available memory.

Install a selected runtime and model using the exact tag, GGUF commit, and variant shown to the user. Review the model terms for the requested use and follow the publisher's acceptance process if required. [Distribution sources and model terms](#distribution-sources)

```text
node scripts/yue2.mjs setup --runtime <tag> --revision <full-GGUF-commit-SHA> --variant <q4|q8|bf16> --verify
node scripts/yue2.mjs status
```

On a fresh device, `node scripts/yue2.mjs setup --verify` installs the pinned audio.cpp v0.9.8 runtime and Q4_0 model with F16 VAE, about 3 GB of downloads. On an existing installation, the same command verifies the current selection. Use the command that matches the user's plan.

`setup --verify` checks downloaded file sizes and hashes, identifies a supported accelerator, and generates a four-second WAV using `cot=full`. Check `verification.wav`, `verification.durationSeconds`, and the subsequent `status` before starting the user's track. Check a representative short render if the recommendation depends on measured quality or speed. On interruption, rerun the same setup command to reuse completed, verified downloads. Setup records a changed selection after generation succeeds.

The default data directory is `%LOCALAPPDATA%\OpenSkill\YuE2` on Windows and `~/Library/Application Support/OpenSkill/YuE2` on macOS. Set `OPENSKILL_YUE2_HOME` to the same user-owned directory for inspection, installation, and generation if the user chooses a different location. It holds downloads, models, runtime files, presets, and per-run outputs. After setup, `status` and `generate` can run offline.

## Generation on memory-constrained devices

The balanced profile uses runtime defaults. Automatic selection can start with the low-memory profile for shared-memory devices or when memory headroom is limited. The low-memory profile uses smaller NAR windows and VAE tiles. To choose it for a single generation, run `node scripts/yue2.mjs generate --request request.json --profile low-memory`.

If the balanced profile hits an allocation error, the CLI retries once with the low-memory profile, preserving the request and seed, and remembers a successful retry for the detected device and selection. If it still fails, free accelerator or system memory, or try a shorter request. A change in profile can change the audio produced by the same seed.

## Verification

| Target | Verification |
| --- | --- |
| Windows 11 x64, Node.js 24.12.0, Radeon RX 6800 XT | With audio.cpp v0.9.8, Vulkan, and Q4_0/F16, a fresh `setup --verify` using `cot=full` produced a 3.999-second WAV in 104.7 seconds. The sample request and its preset produced separate 11.999-second WAVs with matching SHA-256 digests. Earlier `cot=off` tests verified the same durations and reuse of downloaded files on repeat setup. |
| Apple Silicon macOS | Verified the v0.9.8 Metal archive's SHA-256 and the arm64 CLI inside it. Installation and generation on Apple Silicon hardware are pending. |

Codex CLI 0.172.0 discovered the copied skill under `.agents/skills/yue2`.

## Distribution sources

- The runtime archives come from audio.cpp. Its v0.9.8 source is under Apache-2.0. Consult the release's notices for bundled components. [v0.9.8 release](https://github.com/0xShug0/audio.cpp/releases/tag/v0.9.8), [Runtime license](https://github.com/0xShug0/audio.cpp/blob/v0.9.8/LICENSE)
- The runtime-compatible GGUFs, VAE, and sidecar files come from the audio.cpp model repository. The baseline revision is `cca74d8980c00f30ab8d52248a367c01ad633ec2`. The YuE2-3B and VAE weights are under CC BY-NC 4.0. The GGUF publisher follows the same license. Check the upstream terms for your intended use. [Pinned GGUF revision](https://huggingface.co/audio-cpp/Yue2-3B-GGUF/tree/cca74d8980c00f30ab8d52248a367c01ad633ec2), [GGUF model card](https://huggingface.co/audio-cpp/Yue2-3B-GGUF#license), [Upstream weight license](https://huggingface.co/m-a-p/YuE2-3B/blob/main/LICENSE)
