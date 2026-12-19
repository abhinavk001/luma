# luma: a Git-backed registry CLI for SKILL.md and agent files

> Working name `luma` (from the repo name). Rename freely.

## 1. Goal

A team keeps a single Git repository (GitHub, GitLab, Bitbucket, or self-hosted) as the
**central registry** of agent skills (`SKILL.md`) and agent definitions (`*.md`).
Each team member uses one CLI to:

1. **Configure** the registry once (URL + branch; auth comes from Git).
2. **Browse** what's available (`list`, `search`, `show`).
3. **Pull** a skill or agent into a workspace path.
4. **Push** a new or changed skill back to the registry, through a reviewed PR.
5. **Keep in sync**: see what's outdated or locally modified, and update.

---

## 2. Key design decisions (with recommendations)

| Decision | Recommendation | Why |
|---|---|---|
| Language | **TypeScript on Node ≥ 22.12** (ESM, strict mode) | Install with `npm i -g luma` or run with `npx luma`. Node is usually already present for people using AI coding tools. `zod` schemas give runtime validation and static types from one definition. A standalone binary is possible later via `bun build --compile`. |
| CLI stack | `commander`, `@clack/prompts`, `picocolors`, `execa`, `yaml`, `gray-matter`, `zod`, `@octokit/rest`; `tsup` to build, `vitest` to test | Small, well-maintained, fast startup. |
| Git access | **Shell out to the system `git`**, keeping a local cache clone | Reuses the auth people already have (SSH keys, credential helpers, `gh auth`, SSO). Works with any Git host. No tokens for us to store. |
| Fetch strategy | Partial clone (`--filter=blob:none`) + sparse checkout into a cache dir (`~/.cache/luma/<registry>`) | Fast even for big registries; `list` works offline from the cache. |
| Auth | Delegate to git. For the PR-creation API call, reuse `gh auth token` or `GITHUB_TOKEN`, or store a token in the OS keychain (`@napi-rs/keyring`) | Never write secrets to plain-text config. |
| Unit of distribution | **A skill is a directory**, not a single file | Skills often ship helper scripts, templates, and reference docs next to `SKILL.md`. Agents are single `.md` files. |
| Versioning | Every install pinned to a **commit SHA** in a workspace lockfile | Reproducible, lets you see what's outdated, and catches local edits. |
| Push model | **Branch + Pull Request by default**, never a direct push to `main` | Registry content is effectively code that agents execute. It needs review. |
| Config | Global: `~/.config/luma/config.yaml`. Per-workspace: `luma.yaml` (manifest) + `luma.lock` | Same idea as package.json + lockfile. |

### Clarify first: what is "agent.md"?
There are two different conventions, and the CLI should be explicit about which it supports:
- **Subagent definitions**, e.g. `.claude/agents/<name>.md` (frontmatter: `name`, `description`, `tools`, ...). These fit the registry model naturally, since there are many per workspace.
- **`AGENTS.md`**, the repo-level instructions file (one per project). This is a poor fit for "pull by name". If it's needed, support it as a *template* (`luma pull template/agents-md --to ./AGENTS.md`).

The plan below assumes **subagent definitions**, with templates as an optional extension.

---

## 3. Registry repository layout (convention)

```
registry-repo/
├── luma-registry.yaml          # optional: registry metadata, owners, schema version
├── skills/
│   ├── pdf-extract/
│   │   ├── SKILL.md            # required; YAML frontmatter: name, description
│   │   ├── scripts/extract.py
│   │   └── reference.md
│   └── code-review/
│       └── SKILL.md
├── agents/
│   ├── test-runner.md          # YAML frontmatter: name, description, tools...
│   └── security-auditor.md
├── templates/                  # optional: AGENTS.md / CLAUDE.md starters
└── .github/
    ├── CODEOWNERS              # who reviews which skills
    └── workflows/validate.yml  # CI runs `luma validate` on every PR
```

Rules:
- Name = folder name (skills) or file stem (agents), and must match the frontmatter `name`.
- Names are `kebab-case`, unique within each type.
- The optional `metadata` in frontmatter: `version`, `tags`, `owner`, `targets`.

---

## 4. Workspace layout

```
my-project/
├── luma.yaml        # manifest: which registry and items this workspace wants
├── luma.lock        # generated: exact commit SHA + content hash per item
└── .claude/
    ├── skills/pdf-extract/SKILL.md ...
    └── agents/test-runner.md
```

`luma.yaml`
```yaml
registry: team            # name of a configured registry
target: claude            # install-path preset (claude | custom)
skills:
  - pdf-extract
  - code-review@v1.2.0    # optional pin to a tag / branch / sha
agents:
  - test-runner
```

`luma.lock` (generated, commit it)
```yaml
items:
  - type: skill
    name: pdf-extract
    registry: team
    path: skills/pdf-extract
    commit: 3f9c2e1...
    hash: sha256:ab12...     # hash of installed files, used to detect local edits
    installed_to: .claude/skills/pdf-extract
```

Install path presets (overridable with `--to`):
| Target | Skills | Agents |
|---|---|---|
| `claude` (project) | `.claude/skills/<name>/` | `.claude/agents/<name>.md` |
| `claude --global` | `~/.claude/skills/<name>/` | `~/.claude/agents/<name>.md` |
| `custom` | `--to <path>` | `--to <path>` |

---

## 5. Command surface

```text
luma registry add <name> <git-url> [--branch main] [--default]   # configure
luma registry list | remove <name> | set-default <name>
luma doctor                     # checks git present, auth works, cache healthy

luma list [--type skill|agent] [--tag x] [--registry r]
luma search <query>             # matches name, description, tags
luma show <name>                # frontmatter, file list, last commit, author

luma pull <name>[@ref] [--to path] [--global] [--force]   # install + record in lock + manifest
luma install                    # install everything in luma.yaml (new teammate onboarding)
luma status                     # per item: up-to-date | outdated | locally-modified | missing
luma diff <name>                # local vs locked vs remote HEAD
luma update [name] [--all]      # move to latest, refuse to overwrite local edits without --force
luma remove <name>

luma new skill|agent <name>     # scaffold with valid frontmatter
luma validate [path]            # lint frontmatter/naming (also used in registry CI)
luma push <path> [--name n] [-m msg] [--no-pr] [--draft]
```

### `push` flow (the hard part)
1. Validate the local item (`luma validate`).
2. Fetch the registry. If the item exists, compare the remote version with the lock's base commit.
   If the remote changed since you pulled → stop, show a diff, and ask the user to `update` and merge first (or `--force`).
3. Create a branch `luma/<user>/<name>-<shortsha>` in the cache clone, copy files in, commit.
4. `git push -u origin <branch>`.
5. Open a PR: use `gh pr create` if available, otherwise the host API with the keychain token, otherwise print the compare URL.
6. Print the PR URL. The lock is updated only after merge (on the next `status`/`update`).

---

## 6. Improvements over the basic idea

1. **Lockfile + content hash**: reproducible installs, `status` shows outdated and locally modified items, and pull never silently overwrites edits.
2. **Manifest + `luma install`**: onboarding a teammate takes one command, and the workspace's skill set can be reviewed in code review.
3. **PR-based push + CODEOWNERS + CI `validate`**: a governance layer for content that agents execute.
4. **Multiple registries** (e.g. `team`, `org-public`), with explicit `registry/name` when names clash.
5. **Version pins** (`name@tag`): registry maintainers tag releases and consumers pin when they need to.
6. **Scaffold + validate**: keeps registry quality high and lowers the barrier to contributing.
7. **Offline mode**: list/show/pull from the cache when the network is down (with a staleness warning).
8. **Target adapters (later)**: render the same skill into other tools' formats (Cursor rules, Codex, Copilot instructions) so the registry is tool-agnostic.
9. **Machine-readable output**: `--json` on list/status/show for scripting and CI.

---

## 7. Drawbacks, risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Supply-chain / prompt-injection risk.** Skills can contain scripts and instructions that agents follow. A malicious or careless push affects everyone. | High | PR-only pushes, CODEOWNERS, branch protection, CI validation, `luma pull` shows a diff before overwriting, optional "only install from commits on protected branch". Never auto-execute anything on pull. |
| Overwriting local edits | Medium | Content hash in lock, refuse without `--force`, `luma diff`. |
| Drift: people pull once and never update | Medium | `luma status` in a pre-commit hook or CI, staleness warning on any command. |
| Name collisions / renames | Low–Med | Unique-name CI check, `registry/name` qualifier, `luma validate` on rename. |
| Auth differences between hosts and SSO setups | Medium | Delegate to git. `luma doctor` explains failures. |
| Large registry slows clones | Low | Partial + sparse clone, cache reuse, `git fetch` only. |
| Overlap with existing tools. Claude Code **plugin marketplaces** already distribute skills/agents from a Git repo, and git submodules/subtrees can do basic syncing. | Strategic | Check before building. Differentiators worth having: per-item pull into any path, push-with-PR flow, lockfile/status, tool-agnostic targets. Consider making the registry layout plugin-marketplace compatible as well. |
| Should pulled files be committed to the project repo? | Design | Default: **commit them** along with the lock (reviewable, works for teammates without luma). Option: gitignore them and run `luma install` (node_modules style). |
| Concurrent edits to the same skill | Low | Base-commit check on push. Git/PR handles the merge. |

---

## 8. Implementation steps

Each phase ends with something usable. Check boxes as you go.

### Phase 0: Setup (½ day)
- [ ] Settle the open questions in §9.
- [x] `npm init`. Set `"type": "module"`, `"bin": { "luma": "dist/cli.js" }`, `"engines": { "node": ">=22.12" }`.
- [x] Dependencies: `commander`, `@clack/prompts`, `picocolors`, `execa`, `yaml`, `gray-matter`, `zod`, `env-paths`, `fast-glob`, `diff`. Dev dependencies: `typescript`, `tsup`, `vitest`, `@types/node`, `eslint` + `typescript-eslint`, `prettier`.
- [x] `tsconfig.json`: `strict`, `module: NodeNext`, `target: ES2022`.
- [x] Project skeleton:
  ```
  src/
    cli.ts               # entry: #!/usr/bin/env node, commander program
    commands/            # one file per command (thin: parse args → call core)
    config/              # global config load/save (env-paths → ~/.config/luma)
    gitx/                # execa wrapper around `git`: clone, fetch, sparse, show, log, push
    registry/            # cache mgmt, index (list items), resolve name@ref → commit
    item/                # Skill/Agent model, zod schemas, frontmatter parse, validate, hash
    workspace/           # manifest, lockfile, install paths, copy/diff
    forge/               # PR creation: gh CLI → Octokit/GitLab API → print URL
    util/                # errors (typed LumaError with hints), logging, fs helpers
  test/
    fixtures/            # sample registry content
    helpers/             # create temp bare repos for integration tests
  ```
- [x] package.json scripts: `build` (tsup), `dev` (`tsx src/cli.ts`), `test` (vitest), `lint`, `typecheck` (`tsc --noEmit`). CI on GitHub Actions with a matrix for macOS, Linux and Windows.
- [ ] Create a **sample registry repo** with 2 skills + 2 agents for manual testing. (Local fixture done in `test/fixtures/registry`; a real hosted repo is still to do.)

### Phase 1: MVP: configure, list, pull ✅ done
- [x] `src/gitx`: run `git` via `execa` with a timeout, capture stderr, map common failures (auth, not found, missing branch) to a typed `LumaError` with a hint. Set `GIT_TERMINAL_PROMPT=0` so commands fail fast instead of hanging.
- [x] `luma registry add/list/remove/set-default`: write `~/.config/luma/config.yaml`. On add, `git ls-remote` checks auth and the branch before anything is saved. The first registry becomes the default.
- [x] Cache: partial (`--filter=blob:none`) + sparse (`skills/`, `agents/`) clone into the cache dir, made in a temp dir and renamed so a failed clone leaves nothing behind. `fetch` + `reset --hard` on each use; `--offline` / `LUMA_OFFLINE=1` skips the fetch. A changed registry URL triggers a fresh clone.
- [x] `src/registry/scan.ts`: zod schemas for skill and agent frontmatter, glob `skills/*/` and `agents/*.md`, parse with `gray-matter`. Invalid entries (no SKILL.md, bad YAML, name mismatch, not kebab-case) are skipped and reported, never fatal.
- [x] `luma list [--type] [--tag] [--json]`, `luma search <words...>`, `luma show <name> [--json]`. Names can be qualified as `skill/x` or `agent/x` when both exist; typos get "Did you mean" suggestions.
- [x] `luma pull <names...> [--to <dir>] [--global] [--force]`: checks every item first, refuses to overwrite local changes unless `--force`, removes stale files on replace, keeps scripts executable. `name@ref` gives a "Phase 2" error.
- [x] `luma doctor`: git version (≥ 2.27), config, access to each registry, cache state.
- [x] **Tests** (vitest, 61 tests): unit tests for config, scan, name lookup and install; an end-to-end test that runs the CLI from source in a sandbox (own HOME, config and cache) against a temp bare repo. No network needed.
- ✅ *Done when:* a teammate can configure the registry and pull a skill into `.claude/skills/`.

### Phase 2: Lockfile, status, update (2 days)
- [ ] Write `luma.lock` on pull (commit SHA, path, sha256 of the files via `node:crypto`, with sorted paths and normalized line endings so Windows checkouts don't show false "modified").
- [ ] Add to `luma.yaml` on pull, and implement `luma install` from the manifest.
- [ ] `name@ref` resolution (tag/branch/sha → commit), using `git show <sha>:<path>` / `git archive` to extract at a given commit.
- [ ] `luma status`: compare local hash vs lock vs remote HEAD.
- [ ] `luma diff`, `luma update`, `luma remove`.
- ✅ *Done when:* `status` correctly reports outdated / modified / missing, and `update` never clobbers local edits silently.

### Phase 3: Authoring and push (3 days)
- [ ] `luma new skill|agent <name>` scaffolding.
- [ ] `luma validate`: frontmatter present, required keys, name matches path, kebab-case, size limits, no binaries/secrets (simple regex scan for keys/tokens).
- [ ] `luma push`: validate → base-commit conflict check → branch → commit → push → PR.
- [ ] `src/forge`: try `gh pr create`, then `@octokit/rest` with a token from `gh auth token` / `GITHUB_TOKEN` / the keychain (`@napi-rs/keyring`), then the GitLab API, then fall back to printing the compare URL.
- [ ] Registry CI template: GitHub Action that runs `luma validate` on PRs. Ship it via `luma registry init` to bootstrap a new registry repo with layout + CODEOWNERS + workflow.
- ✅ *Done when:* a teammate edits a skill locally, runs `luma push`, and gets a PR link. A conflicting remote change is detected.

### Phase 4: Polish and distribution (2 days)
- [ ] `--json` output, `--quiet`, colored and TTY-aware output (`picocolors` respects `NO_COLOR`), helpful error hints, interactive prompts only when stdin is a TTY.
- [ ] Shell completions (`@pnpm/tabtab` or a small hand-written generator).
- [ ] Release: `changesets` for versioning and changelog, publish to npm (public, or a private registry such as GitHub Packages). Optional: `bun build --compile` standalone binaries attached to GitHub Releases + a Homebrew tap for people without Node.
- [ ] README: quickstart, registry layout, security model.
- [ ] Optional: `luma status --check` exit code for pre-commit/CI.

### Phase 5: Extensions (later)
- [ ] Multiple registries with priority and `registry/name` qualifiers.
- [ ] Target adapters (Cursor, Codex, Copilot formats).
- [ ] `templates/` support for AGENTS.md / CLAUDE.md starters.
- [ ] Signed-commit verification on pull.
- [ ] Usage telemetry (opt-in) or a simple `luma who-uses <skill>` via lockfiles across repos.
- [ ] Plugin-marketplace-compatible export.

**Rough total for a solid v1 (Phases 0–4): ~2 weeks for one developer.**

---

## 9. Open questions (decide before Phase 1)

1. **Distribution**: public npm, a private npm registry, or GitHub-only?
2. **"agent.md"**: subagent definitions (assumed), `AGENTS.md` templates, or both?
3. **Hosts**: GitHub only, or GitLab/Bitbucket/self-hosted too? (This affects `src/forge` only. Everything else is plain git.)
4. **Push policy**: always a PR, or allow `--no-pr` direct push for registry admins?
5. **Pulled files**: commit them to project repos (recommended) or gitignore and `luma install`?
6. **Primary agent tool**: Claude Code only for now, or multi-tool from day one?
