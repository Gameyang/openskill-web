# OpenSkill

OpenSkill is a library of standalone [Agent Skills](https://agentskills.io/specification). Each skill lives at `skills/<name>/` and includes a `SKILL.md` entry point and any resources needed for its workflow.

## Skill index

| Skill | Use for | Entry point |
| --- | --- | --- |
| `yue2` | Install YuE2, generate music locally, and reuse generation presets | [YuE2 skill](skills/yue2/SKILL.md) |
| `rive-svg` | Convert 2D illustrations into high-fidelity Rive SVGs, animated Rive projects, and live previews | [Rive SVG skill](skills/rive-svg/SKILL.md) |

## Install and invoke a skill

1. Find a matching skill in the index or read the `name` and `description` in each `skills/<name>/SKILL.md`. Check the selected skill's requirements before running it.
2. Copy `skills/<name>/` into your agent's skill directory with the same name, including its bundled files. For a project-scoped Codex installation, use `.agents/skills/<name>/` in the consuming project. [Codex skill locations](https://learn.chatgpt.com/docs/build-skills#where-codex-loads-local-skills)
3. Invoke the skill by name, or give the agent the path to its `SKILL.md`. Follow the entry point for setup, execution, and expected results.

## Contributing

Create one directory per skill under `skills/` and add an entry to the index. [Repository instructions](AGENTS.md)

Repository-authored code and instructions use the [MIT License](LICENSE). Consult each skill for terms that apply to its external dependencies.
