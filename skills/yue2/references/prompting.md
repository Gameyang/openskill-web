# YuE2 prompting and generation parameters

Use this reference to turn a musical brief into a request for `scripts/yue2.mjs`, audition the result, and make controlled revisions.

## Write the prompt

- Put the intended sound in `style`. Describe the track's role, genre, mood, tempo, lead instrument or vocal character, and two or three supporting instruments. Add one production or arrangement cue if it matters, such as a dry vocal, a sparse opening, or a fuller chorus. A short comma-separated description works well for revisions because each cue is easy to identify.
- For a vocal track, put the language and vocal character in `style` and the sung words in `lyrics`. Use section markers such as `[Verse]` and `[Chorus]` when they help organize the words. Match the amount of text to the requested length and use a compact section for a short preview. Use the user's lyrics or write original lyrics when asked. [YuE2 model card](https://huggingface.co/m-a-p/YuE2-3B#create), [YuE2 prompt example](https://github.com/babysor/YuE2/blob/main/skills/yue2-music/assets/prompt.json)
- For an instrumental, omit `lyrics` and describe the lead instrument and arrangement in `style`. The wrapper supplies `[Instrumental]` for missing or blank lyrics. Audition a preview to check for vocalization and confirm how the ending sounds if the track is intended for a loop.
- Treat BPM, key, meter, section changes, and production details in `style` as musical cues. For exact timings or loop points, inspect the rendered audio before using it in the project.

For writing original lyrics, fitting words to a melody, or checking language-specific pronunciation, use [Songwriting and vocal diction](songwriting.md).

## Request JSON

Save a UTF-8 JSON object. The default generation uses symbolic melody and chord planning before audio synthesis.

| Field | Value | How to use it |
| --- | --- | --- |
| `style` | Required nonempty string | Describe the audible result. |
| `lyrics` | Optional string | Include the sung words and section markers. Use `\n` inside the JSON string for line breaks. |
| `seed` | Optional nonnegative safe integer | Fix a seed when comparing prompt changes. Omitting it selects a random seed, which the result and any saved preset record. |
| `seconds` | Optional positive number that rounds to at least one 25 Hz frame | Set a duration ceiling by rounding `seconds * 25` to a codec frame count. The runtime can finish earlier for longer requests. Omit it to use the selected model and runtime defaults. Report the actual `durationSeconds` from the WAV result. |
| `cot` | Optional string with value `full`, `melody`, or `off` | `full` plans melody and chords and is the default. `melody` plans melody only. `off` uses direct audio generation. The planner runs before audio synthesis and can add rendering time to short previews. |

This request asks for a short instrumental exploration cue.

```json
{
  "style": "Instrumental exploration game cue, calm and curious, 84 BPM, felt piano motif, plucked strings, soft hand percussion, sparse opening, gentle lift",
  "seed": 42,
  "seconds": 12
}
```

This request asks for a vocal pop preview with a short verse and chorus.

```json
{
  "style": "English indie pop, close warm lead vocal, muted electric guitar, rounded bass, light handclaps, 92 BPM, fuller chorus",
  "lyrics": "[Verse]\nThe station clock has lost its hands\nWe count the lights in empty stands\n\n[Chorus]\nLeave a lamp beside the door\nWe can find our way once more",
  "seed": 73,
  "seconds": 24
}
```

## Render and revise

Save the chosen example or a user-specific request as `request.json` and run the command from the skill directory.

```text
node scripts/yue2.mjs generate --request request.json --preset exploration
node scripts/yue2.mjs generate --preset exploration
node scripts/yue2.mjs generate --request request.json --out <new-directory> --profile low-memory
```

- `--preset` with a request saves the normalized request and its `cot` mode after a successful render. With a preset name alone, it copies the saved request settings into a new run. Presets created before the `cot` field was introduced use `full` when replayed. To use the earlier direct mode, add `"cot": "off"` to a copy of the original request and generate from that file. Use a name of 1–48 letters, digits, or hyphens beginning with a letter or digit. Names are stored in lowercase.
- `--profile auto` is the default. It can select the balanced or low-memory profile. `--profile low-memory` explicitly chooses the smaller-memory generation settings for that run. Choose the model variant during [setup](setup.md#3-propose-a-plan-and-ask-for-the-users-priority).
- Read stdout as JSON. Return `wav`, `durationSeconds`, and the seed when useful. Use `cot` for the planning mode, `generationSeconds` for rendering time, and `optimization.profile` for the memory profile. The output directory contains the effective `request.json` and `result.json` from the run.
- For an A/B comparison, hold the seed, model, runtime, profile, duration, and planning mode steady and change one cue. To compare planning modes, change only `cot`. Change the seed when the overall prompt fits and the user wants another interpretation. Keep earlier WAV files for comparison. Presets reuse request settings with the currently selected model and runtime, so keep `result.json` for the original version and profile details.

## Advanced YuE2 capabilities

For supplying, exporting, or editing an ABC score, transcribing a reference track for a cover, or tuning sampling, guidance, inference steps, or LoRA, consult the relevant upstream workflow and the documentation for the installed runtime tag. Those interfaces have their own inputs and prerequisites. [YuE2 create, cover, and edit workflows](https://huggingface.co/m-a-p/YuE2-3B#-quick-start), [audio.cpp v0.9.8 YuE2 options](https://github.com/0xShug0/audio.cpp/blob/v0.9.8/docs/models/yue2.md)
