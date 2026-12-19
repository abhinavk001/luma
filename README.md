# luma

A CLI that uses a Git repository as a shared registry of agent skills (`SKILL.md`) and
agent definitions, so a team can pull them into workspaces and propose changes as pull requests.

**Status:** Phase 0 (project skeleton). Commands are listed but not implemented yet.
See [PLAN.md](PLAN.md) for the design and roadmap.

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
  cli.ts        entry point (commander)
  commands/     command definitions
  config/       global config and cache paths
  gitx/         wrapper around the system git
  item/         skill/agent frontmatter schemas (zod)
  registry/     registry cache and index        (Phase 1)
  workspace/    manifest, lockfile, installs    (Phases 1–2)
  forge/        pull request creation           (Phase 3)
  util/         errors and helpers
test/
  fixtures/registry/   sample registry content
  helpers/             creates temp bare repos for integration tests
```
