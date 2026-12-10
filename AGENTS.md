# OpenSkill repository instructions

OpenSkill distributes standalone skills for agents.

## Repository layout

- Keep each skill at `skills/<name>/`. Match the `name` in `SKILL.md` to the directory and use `description` to state what the skill does and when to invoke it. [Agent Skills specification](https://agentskills.io/specification)
- Use the root [README](README.md) as the skill index and repository-wide installation guide. Update the index when adding, renaming, or removing a skill. Keep each skill's setup, examples, compatibility, and verification details in its own directory.

## Skill authoring

- Write documentation and user-facing messages in English. Put the prerequisites, workflow, and expected results in `SKILL.md`. Use relative paths for bundled scripts, references, and assets.
- Keep the skill usable from a copy of its directory. Declare any required tools, permissions, or network access in the skill. Store installation state, user inputs, and generated output in user-owned locations when the workflow creates them.
- Obtain external dependencies from their publishers. Document tested versions, available integrity checks, and applicable licenses in the skill. Repository-authored instructions and code use the [MIT License](LICENSE).

## Release verification

- Verify a copy of the skill directory through its documented entry point. Test discovery, setup, execution, and reuse where those steps apply. If the skill persists state, include a test with an empty data directory.
- Record the tested agent, platform, runtime, and outcome in the skill documentation as applicable. Mark other compatibility claims with their verification status.
