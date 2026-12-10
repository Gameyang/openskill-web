---
name: yue2
description: Install YuE2 locally and generate WAV songs, instrumental tracks, or short game themes from lyrics and style prompts. Use for YuE2 setup, model updates, music generation, or rerendering a saved preset.
license: MIT
compatibility: Requires native Node.js 22 or newer, system tar, and internet access for downloads. Targets Windows x64 with Vulkan and Apple Silicon macOS with Metal.
---

# YuE2

Run the commands from the directory containing this file, or pass the absolute path to `scripts/yue2.mjs` to Node.js. Keep requests and results in the user's workspace or user data directory.

## Workflow

1. Run `node scripts/yue2.mjs status` when Node.js is available. Use a working installation for ordinary generation and preset reuse. If setup was interrupted, run `setup --verify` for the agreed selection and check the result before generating a track.
2. Before a fresh install, update, or model change, inspect the user's device, research current YuE2 model and runtime releases, and present a recommended plan. Ask whether to prioritize quality or performance when the user has yet to choose. Use the confirmed selection and check the verification WAV. [Setup and decision workflow](references/setup.md)
3. For a new track, translate the user's musical brief into a UTF-8 JSON request with `style` and optional `lyrics`, `seed`, `seconds`, and `cot`. The default `"cot": "full"` plans melody and chords. Omit `lyrics` for instrumental music. For writing or revising lyrics and checking vocal pronunciation, follow the songwriting guide. [Prompting and generation parameters](references/prompting.md), [Songwriting and vocal diction](references/songwriting.md)
4. Run one of the generation commands below. Add `--preset <name>` to save a successful request for reuse. Add `--out <new-directory>` when the user specifies an output location. The default gives each run a separate directory in user-local storage.
5. Read stdout as JSON and return `wav` and `durationSeconds` from a successful generation. The `error` field and stderr provide diagnostics on failure. The CLI retries a balanced-profile memory failure with smaller windows and tiles. If that retry also fails, use the diagnostic to guide recovery.

## Generate and reuse a preset

Save this sample as `request.json` for a short instrumental track.

```json
{
  "style": "Instrumental exploration game theme, picked guitar, soft hand drum, steady tempo",
  "seed": 42,
  "seconds": 12
}
```

```text
node scripts/yue2.mjs generate --request request.json --preset game-theme
node scripts/yue2.mjs generate --preset game-theme
```
