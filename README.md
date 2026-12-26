# luma

A CLI that uses a Git repository as a shared registry of agent skills (`SKILL.md`) and
agent definitions, so a team can pull them into workspaces and propose changes as pull requests.

**Status:** Phases 1 and 1.5 done: configure a registry, browse it, and pull skills and agents
for several agent tools.
Lockfile/status/update (Phase 2) and push (Phase 3) are next. See [PLAN.md](PLAN.md).

## Quick start

```bash
luma registry add team git@github.com:acme/agent-registry.git   # any URL git can clone
luma list                        # what's in the registry
luma search review               # search names, descriptions, tags
luma show pdf-extract            # details and files
luma pull pdf-extract            # → .claude/skills/pdf-extract/
luma pull agent/test-runner      # → .claude/agents/test-runner.md
luma pull code-review --global   # → ~/.claude/skills/code-review/
luma pull test-runner --target claude,bob   # one copy per tool
luma doctor                      # check git, auth and cache
```

Auth is whatever your `git` already uses (SSH keys, credential helpers, `gh auth login`).
Add `--offline` (or set `LUMA_OFFLINE=1`) to use the cached copy without fetching.

## Agent tools

`--target` takes `claude`, `codex`, `copilot`, `cursor`, `gemini`, `opencode` and `bob`. Without it,
luma uses `targets:` in the project's `luma.yaml`, then `defaultTargets:` in your config, then the tools
it finds in the project, then `claude`.

Skills are copied unchanged. Agents are written once in the registry, in Claude Code's format, and
converted for each tool. luma **never widens what an agent may do**: if a tool can't keep an agent's
limits (its `tools` list, for example), luma skips the agent there and tells you. Codex can't limit an
agent's tools at all, so agents with a `tools` list are skipped for it by default.

The registry can set values per tool:

```yaml
name: test-runner
description: Runs the test suite.
tools: Bash, Read
metadata:
  targets:
    bob:
      modelTier: fast
    codex:
      allowAllTools: true # accept that Codex can't apply the tools list
```

To change a folder or add a tool, edit luma's `config.yaml` (`luma doctor` shows where it is):

```yaml
targets:
  cursor:
    skills: .agents/skills
  my-tool:
    skills: .my-tool/skills
    agents: .my-tool/agents
    agentFormat: claude
```

## Development

Requires Node 22.12+ and git.

```bash
npm install
npm run dev -- --help     # run the CLI from source
npm test                  # unit + integration tests (uses temp local git repos, no network)
npm run build             # bundle to dist/cli.js
npm run lint && npm run typecheck
```

Try the built CLI globally with `npm link`, then `luma --help`.

## Layout

```
src/
  cli.ts        entry point
  program.ts    commander setup and error handling
  commands/     command definitions
  config/       global config and cache paths
  gitx/         wrapper around the system git
  item/         skill/agent frontmatter schemas (zod)
  registry/     registry cache, scan and lookup
  targets/      agent tools: folders, selection and agent conversion
  workspace/    installs (manifest and lockfile in Phase 2)
  forge/        pull request creation           (Phase 3)
  util/         errors and helpers
test/
  fixtures/registry/   sample registry content
  helpers/             creates temp bare repos for integration tests
```
