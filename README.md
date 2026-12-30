# luma

A CLI that uses a Git repository as a shared registry of agent skills (`SKILL.md`) and
agent definitions, so a team can pull them into workspaces and propose changes as pull requests.

**Status:** Phases 1 and 2 done: configure a registry, browse it, install skills and agents for
several agent tools, and keep them up to date. Pushing changes back (Phase 3) is next.
See [PLAN.md](PLAN.md).

**Documentation:** <https://abhinavk001.github.io/luma/>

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
luma pull code-review@v1.2.0     # stay on a tag, branch or commit
luma status                      # outdated, modified or missing?
luma diff pdf-extract            # local edits, and what changed in the registry
luma update --all                # move to the latest versions
luma remove pdf-extract
luma doctor                      # check git, auth and cache
```

Auth is whatever your `git` already uses (SSH keys, credential helpers, `gh auth login`).
Add `--offline` (or set `LUMA_OFFLINE=1`) to use the cached copy without fetching.

## Projects

`luma pull` records what it installs in two files. Commit both:

- `luma.yaml` lists what the project uses. You can edit it, then run `luma install`.
- `luma.lock` has the exact commit and a hash of every copy, plus the registry's URL so a new teammate can
  find it.

```yaml
registry: team
targets: [claude, bob]
commitFiles: true
skills:
  - pdf-extract
  - code-review@v1.2.0
  - name: report-writer
    to: tools/skills # install somewhere else
agents:
  - name: test-runner
    targets: [claude] # only for this tool
```

luma never overwrites or deletes a copy you edited unless you pass `--force`.

`luma init` creates `luma.yaml` and asks whether to commit the installed files (the default) or
gitignore them. With `commitFiles: false`, teammates run `luma install` after cloning, and
`luma hooks add` makes that automatic after `git pull` and `git switch` in that clone. In CI, use
`luma install --frozen`: it never changes the lock, and fails if it doesn't match `luma.yaml`. Use the same
luma version there as in the project, because a new version may convert agents differently.

`--global` pulls are tracked apart from projects; `status`, `diff`, `update` and `remove` take `--global` too.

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
npm run docs:dev          # preview the documentation site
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
  workspace/    luma.yaml, luma.lock, installs, .gitignore block and git hooks
  forge/        pull request creation           (Phase 3)
  util/         errors and helpers
docs/           documentation site (VitePress)
scripts/        generates the command reference
test/
  fixtures/registry/   sample registry content
  helpers/             creates temp bare repos for integration tests
```
