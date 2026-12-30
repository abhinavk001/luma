# luma: instructions for coding agents

luma is a TypeScript CLI that uses a Git repository as a shared registry of agent skills (`skills/<name>/SKILL.md`) and subagents (`agents/<name>.md`). Teams install items into their projects, for one or more agent tools (Claude Code, Codex, Copilot, Cursor and others), and keep them up to date.

This file is about changing luma's own code. Read more when you need it:

- [README.md](README.md): how luma is used.
- [PLAN.md](PLAN.md): the design and the reasons for it. §4 covers project files, agent tools and the lockfile; §5 commands and how they behave; §8 what is done and what is next; §9 decisions already made.

If the code and PLAN.md disagree, point it out instead of picking one silently.

## Commands

Needs Node 22.12+ and git. Use npm.

```bash
npm install
npm run dev -- --help                # run the CLI from source
npx vitest run test/convert.test.ts  # one test file
npm run format                       # fix formatting
```

When you try commands by hand, work in a temporary folder and set `LUMA_CONFIG` (a file) and `LUMA_CACHE_DIR` (a folder) to temporary paths. Otherwise luma uses the developer's real config and cache. `--global` also writes to their home folder, so set `HOME` too.

## Before you finish

1. All of these must pass. CI runs them on Linux, macOS and Windows:

   ```bash
   npm run typecheck && npm run lint && npm run format:check && npm run build && npm test && npm run docs:check
   ```

2. Go through your whole diff and update the docs it affects, as described in [Documentation](#documentation).
3. In your final message, say which docs you updated, or that none needed it and why.

## Behaviour luma must keep

These are promises to luma's users. Don't weaken one to make a feature or a test work: ask first.

- **Converting an agent never gives it more access.** If a tool can't keep an agent's limits (`tools`, `disallowedTools`, `hooks`, `permissionMode: plan`), `convertAgent` returns `ok: false` and luma skips that tool. The skip is deliberate, not a missing feature. Leaving out a tool the agent could use is fine; leaving out a limit is not. Only the registry can accept fewer limits, through `metadata.targets.<tool>`.
- **luma never overwrites or deletes a copy the user edited** unless they pass `--force`.
- **luma never commits, stages or rewrites history in the user's project.** It prints the git command for the user to run. The planned `luma migrate` is the only exception, and it will ask first.
- **`luma.yaml` and `luma.lock` are untrusted input**, because they come with cloned projects. Validate every field when it is read, and call `assertInProject` before writing to or deleting a path in a project. luma never contacts a registry only because a project names it.
- **`luma install --hook` never fails and never changes `luma.yaml`, `luma.lock` or `.gitignore`.** Git may be in the middle of a rebase.
- **luma never puts credentials in a project.** Registry URLs can contain a token, so pass them through `publicUrl()` before writing them to `luma.lock`. Signing in is left to git and `gh`.

## How the code works

Commands follow the same steps: `openWorkspace()` loads the project, a planning function works out every change without writing, the command checks for conflicts, then `applyPlans()` and `saveWorkspace()` write.

| Path              | What it does                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/program.ts`  | Commander setup, the global `--offline` option, error printing                                                                                      |
| `src/commands/`   | Options and output. `browse.ts` has list, search and show; `manage.ts` has status, diff, update and remove; `index.ts` registers everything         |
| `src/workspace/`  | Project state. `sync.ts` plans and applies changes; `manifest.ts` is `luma.yaml`; `lock.ts` is `luma.lock`; `state.ts` is what this clone installed |
| `src/registry/`   | `cache.ts` keeps the cached clone; `session.ts` reads items at any commit; `scan.ts` finds and validates items; `find.ts` parses `name@ref`         |
| `src/targets/`    | Agent tools. `table.ts` has their folders, `select.ts` chooses between them, `convert.ts` converts agents                                           |
| `src/item/`       | Schemas for skill and agent frontmatter                                                                                                             |
| `src/config/`     | The user's global config                                                                                                                            |
| `src/gitx/git.ts` | Runs the system git                                                                                                                                 |
| `src/util/`       | `LumaError`, output and prompt helpers                                                                                                              |
| `scripts/`        | Generates the command reference in `docs/`                                                                                                          |
| `src/forge/`      | Opening pull requests (not built yet)                                                                                                               |

## Conventions

- Keep commands thin: logic belongs in the other modules.
- Check everything before writing anything, so a failed command leaves the project as it was.
- For failures the user can cause, throw `LumaError(message, hint)`, where the hint says what to do next. Any other error is reported as a bug in luma.
- Print with the helpers in `src/util/output.ts`. Warnings go to stderr, so that `--json` and piped output stay clean.
- Prompt only when `canPrompt()` is true. Every prompt needs a flag or a default for scripts.
- Run git only through `git()` in `src/gitx/git.ts`. It clears variables such as `GIT_DIR`, which would otherwise point cache commands at the user's own repository when luma runs in a git hook.
- Never keep work in the registry cache: every sync runs `reset --hard` and `clean` there. For a separate checkout, copy the approach of `RegistrySession.at()`, which uses a temporary index and work tree.
- Edit `luma.yaml` through the `Manifest` class, which keeps the user's comments.
- It has to work on Windows: use `node:path` for paths on disk and `/` in stored paths, and expect CRLF.
- End relative imports in `.js`, also for TypeScript files.

## Tests

- Tests use local temporary git repositories. They must not need the network or touch the real home folder.
- `test/helpers/registry.ts` creates a registry, and `test/helpers/cli.ts` runs the CLI in a sandbox. `test/helpers/project.ts` combines them for end-to-end tests.
- `test/fixtures/registry/` is the sample registry. Many tests depend on its contents.
- Add a test with every change in behaviour. A bug fix needs one that fails without the fix.

## Common changes

**Add or change a command**

1. Put it in `src/commands/` and register it in `src/commands/index.ts`. Read options with `cmd.optsWithGlobals()`, or `--offline` is lost.
2. Add an end-to-end test.
3. Update the docs.

**Add an agent tool**

1. Read the vendor's current docs for its folders, its agent format and how it limits an agent. Don't rely on memory: these change often.
2. Add it to `AGENT_FORMATS` and `BUILT_IN` in `src/targets/table.ts`, and to `FORMATS` in `src/targets/convert.ts`. If its agent files don't end in `.md`, add it to `AGENT_SUFFIX` as well.
3. If it can't limit an agent's tools, leave out `limitKey`, `limit` and `tools`, as `codex` does. luma then skips agents that have limits.
4. Add it to `test/targets.test.ts` and `test/convert.test.ts`, then to the tool lists in README.md and PLAN.md §4.

**Change how agents are converted**

A test in `test/convert.test.ts` compares a hash of the converted output.

- If an existing tool's output changed, raise `CONVERTER_VERSION` and update the version and hash in the test. This affects users: `luma.lock` changes the next time luma writes those agents, and `luma install --frozen` fails if it has to write one before the new lock is committed.
- If you only added a tool, update the hash and keep the version, because no installed file changes.

Two formats have traps. IBM Bob ignores lists written as `[read]` and then allows read, edit and execute, so lists must have one item per line. Codex agents are TOML and can't be limited at all.

## Documentation

Docs are part of the change, not a later task: update them in the same commit or pull request as the code.

| If you changed                                                  | Update                                                                   |
| --------------------------------------------------------------- | ------------------------------------------------------------------------ |
| What users see or do: options, file formats, defaults, messages | README.md, and the page in `docs/guide/` that covers it                  |
| A command or its options                                        | Its `--help` text, then run `npm run docs:commands`                      |
| The design, or how a command is meant to behave                 | PLAN.md §4 or §5                                                         |
| Progress on a planned step                                      | Its checkbox in PLAN.md §8, and the status in README.md                  |
| A decision the developer made or changed                        | PLAN.md §9, with the reason                                              |
| Code structure, conventions, npm scripts, or a promise to users | This file, and README.md if it shows them. Ask before changing a promise |

Refactoring, tests and fixes that bring the code back to what the docs say usually need no update.

- **Look for text that is now wrong**, not only for something to add. Search the Markdown files for the names you changed. When you finish a planned feature, remove the notes that say it isn't built.
- **Describe only what works today.** Planned features belong in PLAN.md §8. For now, `new`, `validate` and `push` appear in `--help` but are not built.
- **Keep each fact in one place** and link to it from elsewhere.
- **Check what you write**: run the commands and examples, and compare claims with the code.
- **Write for the reader.** README.md is mainly for people using luma, so explain how the code works here instead. AGENTS.md file loads in every agent session, so add only what most changes need, and keep it under 200 lines.
- **Use Mermaid for diagrams**, so they can be reviewed and edited as text.

`docs/` is the VitePress site, published to <https://abhinavk001.github.io/luma/> from `main`:

- `docs/reference/commands.md` is generated from the command definitions. Never edit it by hand.
- Add new pages to the sidebar in `docs/.vitepress/config.ts`.
- `npm run docs:dev` previews the site. `npm run docs:check` builds it, and fails on broken links between pages or an outdated command reference.
- `overrides` in package.json gives VitePress a patched Vite, because VitePress 1 asks for Vite 5, whose dev server has a known security hole. Remove it when moving to VitePress 2.
- More guides, and pages for registry maintainers and human developers, are planned in PLAN.md §8. Don't start them as part of other work.

## Working in this repository

- Commit, push or open a pull request only when asked.
- Ask before reopening a decision in PLAN.md §9.
