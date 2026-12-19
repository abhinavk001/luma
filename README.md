# luma

A CLI that uses a Git repository as a shared registry of agent skills (`SKILL.md`) and
agent definitions, so a team can pull them into workspaces and propose changes as pull requests.

**Status:** Phase 1 done: configure a registry, browse it, and pull skills and agents.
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
luma doctor                      # check git, auth and cache
```

Auth is whatever your `git` already uses (SSH keys, credential helpers, `gh auth login`).
Add `--offline` (or set `LUMA_OFFLINE=1`) to use the cached copy without fetching.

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
  workspace/    installs (manifest and lockfile in Phase 2)
  forge/        pull request creation           (Phase 3)
  util/         errors and helpers
test/
  fixtures/registry/   sample registry content
  helpers/             creates temp bare repos for integration tests
```
