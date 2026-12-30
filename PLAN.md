# luma: a Git-backed registry CLI for SKILL.md and agent files

> Working name `luma` (from the repo name). Rename freely.

## 1. Goal

A team keeps a single GitHub repository as the **central registry** of agent skills (`SKILL.md`)
and subagent definitions (`agents/*.md`).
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
| Language | **TypeScript on Node ≥ 22.12** (ESM, strict mode) | `zod` schemas give runtime validation and static types from one definition. Shipped as standalone binaries (`bun build --compile`), so users don't need Node. |
| Distribution | **GitHub Releases only** (for now) | Standalone binaries for macOS, Linux and Windows, plus an `npm pack` tarball for people who prefer `npm i -g <tarball-url>`. No npm registry publishing yet. |
| CLI stack | `commander`, `@clack/prompts`, `picocolors`, `execa`, `yaml`, `gray-matter`, `zod`; `tsup` to build, `vitest` to test | Small, well-maintained, fast startup. |
| Hosts | **GitHub only** (for now) | Reading and pushing use plain git, so other hosts would mostly work, but PR creation and docs target GitHub. |
| Git access | **Shell out to the system `git`**, keeping a local cache clone | Reuses the auth people already have (SSH keys, credential helpers, `gh auth`, SSO). No tokens for us to store. |
| Fetch strategy | Partial clone (`--filter=blob:none`) + sparse checkout into a cache dir (`~/.cache/luma/<registry>`) | Fast even for big registries; `list` works offline from the cache. |
| Auth | Delegate to git, and to `gh` for opening PRs | luma never reads or stores credentials. |
| Opening PRs | `gh` if installed and logged in, otherwise a prefilled GitHub page in the browser, otherwise a printed link | `gh` is recommended, not required. Pushing only needs git access. |
| Unit of distribution | **A skill is a directory**, not a single file | Skills often ship helper scripts, templates, and reference docs next to `SKILL.md`. Agents are single `.md` files. |
| Scope of "agents" | **Subagent definitions only** | Repo-level instruction files (`AGENTS.md`, `CLAUDE.md`) describe one codebase, so they stay in that codebase's repo. luma does not manage them. |
| Versioning | Every install pinned to a **commit SHA** in a workspace lockfile | Reproducible, lets you see what's outdated, and catches local edits. |
| Push model | **Always a branch + Pull Request**, never a direct push (no opt-out flag) | Registry content is effectively code that agents execute. It needs review. |
| Agent tools | **Multi-tool from day one**: Claude Code, Codex, Copilot, Cursor, Gemini CLI, OpenCode, IBM Bob | Skills are copied as-is to each tool's folder; agents are converted per tool. See §4. |
| Installed files in git | **Committed by default**, with an opt-in `commitFiles: false` | Projects choose between vendoring and a package.json-style install. See §4. |
| Config | Global: `~/.config/luma/config.yaml`. Per-workspace: `luma.yaml` (manifest) + `luma.lock` | Same idea as package.json + lockfile. |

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
├── luma.yaml        # manifest: registry, agent tools and items this workspace wants
├── luma.lock        # generated: exact commit SHA + content hash per installed copy
├── .claude/
│   ├── skills/pdf-extract/SKILL.md ...
│   └── agents/test-runner.md
└── .bob/
    ├── skills/pdf-extract/SKILL.md ...
    └── agents/test-runner.md
```

`luma.yaml` (always commit it)
```yaml
registry: team            # name of a configured registry
targets: [claude, bob]    # agent tools to install for
commitFiles: true         # false = gitignore installed files, run `luma install` instead
skills:
  - pdf-extract
  - code-review@v1.2.0    # optional pin to a tag / branch / sha
  - name: report-writer   # settings for one item
    to: tools/skills      # folder to install into, inside the project
agents:
  - name: test-runner
    targets: [claude]     # instead of the project's targets
```

`luma.lock` (generated, always commit it)
```yaml
version: 1
registries:                  # where each registry is, without credentials
  team:
    url: git@github.com:acme/agent-registry.git
    branch: main
items:
  - type: agent
    name: test-runner
    registry: team
    path: agents/test-runner.md
    commit: 3f9c2e1...
    installs:                # one entry per copy
      - targets: [claude]    # several when tools share a folder
        path: .claude/agents/test-runner.md
        hash: sha256:ab12... # hash of the copy as written, used to detect local edits
      - targets: [bob]
        path: .bob/agents/test-runner.md
        hash: sha256:cd34...
        converter: 1         # version of luma's agent conversion that made it
    skipped:                 # tools that can't keep the agent's limits
      - target: codex
        reason: ...
```

- **Registry URL.** If the registry isn't configured on a machine, luma prints the `luma registry add` command to run. It never connects to a URL from a cloned project by itself, and it refuses a registry of the same name with a different URL.
- **`converter`** goes up whenever conversion output changes. A newer luma updates the lock on `install`; an older one asks for an upgrade; `--frozen` fails.
- **Skips** are recorded, so `install` succeeds with a warning and `--frozen` accepts them. An agent that fits no target is an error. An update that would turn an installed copy into a skip is refused.
- **Paths stay inside the project** (also through symlinks) and out of `.git`. `pull --to` outside the project works, but is not tracked.
- **`--global` pulls** are recorded in `global.lock`, next to `config.yaml`. There is no global manifest.
- **What this clone has installed** is kept in `.git/luma/state.json`. With `commitFiles: false`, a teammate's update changes the lock but not your copy, and this is how luma tells an old copy from an edited one.

### Targets (agent tools)

| Target | Project skills | Project agents | User-level folders (`--global`) | How an agent's `tools` limit is kept |
|---|---|---|---|---|
| `claude` | `.claude/skills/` | `.claude/agents/<name>.md` | `~/.claude/` | Copied unchanged |
| `codex` | `.agents/skills/` | `.codex/agents/<name>.toml` | `~/.agents/skills/`, `~/.codex/agents/` | **Can't be**: Codex agents inherit the session's tools and sandbox |
| `copilot` | `.github/skills/` | `.github/agents/<name>.agent.md` | `~/.copilot/` | `tools` |
| `cursor` | `.cursor/skills/` | `.cursor/agents/<name>.md` | `~/.cursor/` | `readonly: true`, for read-only agents only |
| `gemini` | `.gemini/skills/` | `.gemini/agents/<name>.md` | `~/.gemini/` | `tools` |
| `opencode` | `.opencode/skills/` | `.opencode/agents/<name>.md` | `~/.config/opencode/` | `permissions` (OpenCode 2 or newer) |
| `bob` | `.bob/skills/` | `.bob/agents/<name>.md` | `~/.bob/` | `groups` |

Checked against each vendor's docs in December 2026. Cursor's docs now redirect to docs.grok.com, which still describes the `.cursor/` folders.

- **Choosing targets**, first match wins: `--target claude,bob` → `targets:` in `luma.yaml` → default in the global config → folders already in the project (`.claude/`, `.bob/`, ...) → `claude`.
- With `--global`, `luma.yaml` and project folders are ignored: flag → global config → `claude`.
- **Targets are data.** The table lives in `src/targets/table.ts`; `config.yaml` can override paths or add targets, since tools change them between releases.
- **Skills** are copied unchanged. If several targets share a folder, it is written once.
- **Agents** are written in the registry in Claude-style frontmatter (`name`, `description`, `tools`, `model`), and one converter per target renders the right file.
  - Per-tool values go under `metadata.targets.<tool>` and win over converted ones.
  - Fields with no equivalent, such as `model`, are dropped with a warning.
  - **Limits are never dropped.** If a target can't keep an agent's limits, luma skips it there and says how to allow it. This covers `tools`, `disallowedTools`, limits within a tool such as `Bash(git *)`, `hooks` and `permissionMode: plan`.
  - To install it anyway, the registry sets that tool's own field (for example `metadata.targets.bob.groups`), or `metadata.targets.<tool>.allowAllTools: true` to accept no limits.
- **IBM Bob specifics:** `model` is rejected (use `modelTier`), and lists must be block style (`groups: [read]` is ignored and falls back to read, edit and execute). Custom agents work in Bob Desktop and the VS Code extension, not the CLI.
- **`--to <dir>`** replaces the target's folder. For agents it needs a single target, since formats differ.

### Commit or gitignore the installed files

| | `commitFiles: true` (default) | `commitFiles: false` |
|---|---|---|
| Works like | Copying a library into your repo | `package.json` + `node_modules/` |
| After cloning | Works immediately | Run `luma install` first |
| Choose it when | You have a few items, some teammates don't use luma, or you want skill changes visible in PRs | You have dozens of items, many repos share them, or CI and agent setups can run an install step |
| Watch out for | Larger diffs, and copies that get edited by hand | CI and every teammate need registry access; agents have no skills until the install runs |

- `luma.yaml` and `luma.lock` are committed in both modes.
- With `false`, luma lists only the paths it installed in a marked block in `.gitignore` (`# luma:start` ... `# luma:end`), so skills written in the project stay tracked.
- luma never changes git history, and only stages or untracks files in `luma migrate` (Phase 5), after asking. Otherwise, if files are already tracked, it prints the `git rm --cached` command to run.

### Automatic install after a pull

With `commitFiles: false`, luma offers to add git hooks (`post-merge` and `post-checkout`) to the clone, so files come back by themselves after pulling or switching branches.

- Git doesn't share hooks, so each clone needs them once. `luma init` and `luma install` ask; `luma hooks add` / `luma hooks remove` do it directly.
- The hook installs what `luma.lock` says, from the local cache when possible. It never overwrites local edits, never changes `luma.yaml`, `luma.lock` or `.gitignore`, and never makes a git command fail.
- Existing hooks and `core.hooksPath` (husky and similar) are respected: luma prints the line to add instead of replacing anything.

### `luma init`

Creates `luma.yaml`. It asks for the registry, the agent tools (detected ones preselected), and then:

```text
How should this project store installed skills and agents?

> Commit them to git (recommended)
    Everyone who clones the repo has them right away, and changes show up in PRs.
    Best for a few items, or when some teammates don't use luma.

  Gitignore them and run `luma install`
    Like package.json and node_modules: only luma.yaml and luma.lock are committed.
    Best for dozens of items, or many repos sharing them. CI needs registry access.

Tip: not sure? Keep "Commit". You can change commitFiles in luma.yaml later.
```

The answer is saved as `commitFiles`. Flags for scripts: `--registry`, `--target`, `--commit` / `--gitignore`, `--yes`. Without a terminal, luma uses the defaults and does not prompt. Without `luma init`, `commitFiles` is `true`.

---

## 5. Command surface

```text
luma registry add <name> <git-url> [--branch main] [--default]   # configure
luma registry list | remove <name> | set-default <name>
luma doctor                     # checks git, registry access, cache, gh and CODEOWNERS

luma list [--type skill|agent] [--tag x] [--registry r]
luma search <query>             # matches name, description, tags
luma show <name>                # frontmatter, file list, last commit, author

luma init [--target x,y] [--commit | --gitignore] [--yes]   # create luma.yaml
luma pull <name>[@ref] [--target x,y] [--to path] [--global] [--force]   # install + record in lock + manifest
luma hooks add | remove         # run luma install automatically after git pull / switch (this clone only)
luma install [--frozen]         # install everything in luma.yaml; --frozen never changes the lock and fails if it doesn't match
luma status [--json]            # per copy: up to date | outdated | modified | missing | older than luma.lock
luma diff <name>                # local edits since the locked version, and what changed in the registry
luma update <names...> | --all [--force]   # move to latest; pinned items stay on their version
luma remove <names...> [--force]           # delete the files and take the item out of luma.yaml
                                # status, diff, update and remove also take --global

luma new skill|agent <name>     # scaffold with valid frontmatter
luma validate [path]            # lint frontmatter/naming (also used in registry CI)
luma push <path> [--name n] [-m msg] [--draft]   # always opens a PR
```

How these behave:

- **Project root** is the nearest folder with a `luma.yaml`, up to the root of the git repository, so commands work from subfolders.
- **The first `pull`** creates `luma.yaml` and saves the tools it used as the project's `targets`. After that, tool folders in the project are no longer detected.
- **`pull --target` on an installed item** adds a tool to it. To take one away, edit its `targets` and run `luma install`.
- **`install` uses the network only if a file is missing** and its commit is not in the cache. Editing `luma.yaml` never changes versions; only `pull` and `update` do.
- **Taking an item out of `luma.yaml`** and running `install` deletes its files, except copies with local edits.
- **An item counts as outdated only if its own files changed**, not on every registry commit.
- **`update --all` skips items it can't update** (local edits, or a limit that can't be kept), updates the rest and exits with 1. `pull` and `install` check everything first and write nothing on a problem.

### `push` flow (the hard part)
1. Validate the local item (`luma validate`).
2. Fetch the registry. If the item exists, compare the remote version with the lock's base commit.
   If the remote changed since you pulled → stop, show a diff, and ask the user to `update` and merge first (or `--force`).
3. Create a branch `luma/<user>/<name>-<shortsha>` in the cache clone, copy files in, commit.
4. `git push -u origin <branch>`.
5. Open a PR, using the first option that works:
   1. `gh pr create`, if `gh` is installed and `gh auth status` passes.
   2. GitHub's new-PR page in the browser, with the title and description prefilled. The user clicks **Create pull request**.
   3. Print that link, when there is no browser (SSH session, CI).
6. Print the PR URL (or the link). The lock is updated only after merge (on the next `status`/`update`).

Details:
- **`gh` checks happen in `push` and `doctor` only**, as a short note, not an error: suggest installing `gh`, or `gh auth login` if it isn't logged in. No note on install or `init`, since most users only pull.
- **The push is never lost.** If `gh pr create` fails after the branch is pushed, fall back to the link.
- **Reviewers** come from `CODEOWNERS`: GitHub requests them when the PR opens, so no manual step is needed. `CODEOWNERS` must be on the registry's base branch; `luma doctor` warns if it is missing.
- **`--draft`** prints a note that code owners are only requested once the PR is marked ready. In the browser, the user picks "Create draft pull request" themselves.
- **Scripts and CI** need `gh` to open PRs unattended.

---

## 6. Improvements over the basic idea

1. **Lockfile + content hash**: reproducible installs, `status` shows outdated and locally modified items, and pull never silently overwrites edits.
2. **Manifest + `luma install`**: onboarding a teammate takes one command, and the workspace's skill set can be reviewed in code review.
3. **PR-based push + CODEOWNERS + CI `validate`**: a governance layer for content that agents execute.
4. **Multiple registries** (e.g. `team`, `org-public`), with explicit `registry/name` when names clash.
5. **Version pins** (`name@tag`): registry maintainers tag releases and consumers pin when they need to.
6. **Scaffold + validate**: keeps registry quality high and lowers the barrier to contributing.
7. **Offline mode**: list/show/pull from the cache when the network is down (with a staleness warning).
8. **Multi-tool targets**: one registry serves Claude Code, Codex, Copilot, Cursor, Gemini CLI, OpenCode and IBM Bob.
9. **Machine-readable output**: `--json` on list/status/show for scripting and CI.

---

## 7. Drawbacks, risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| **Supply-chain / prompt-injection risk.** Skills can contain scripts and instructions that agents follow. A malicious or careless push affects everyone. | High | PR-only pushes, CODEOWNERS, branch protection, CI validation, `luma pull` refuses to overwrite edits and `luma diff` shows registry changes before an update, optional "only install from commits on protected branch". Never auto-execute anything on pull. |
| Overwriting local edits | Medium | Content hash in lock, refuse without `--force`, `luma diff`. |
| Drift: people pull once and never update | Medium | `luma status` in a pre-commit hook or CI, staleness warning on any command. |
| Name collisions / renames | Low–Med | Unique-name CI check, `registry/name` qualifier, `luma validate` on rename. |
| Auth differences (SSH vs HTTPS, SSO) | Medium | Delegate to git. `luma doctor` explains failures. |
| Large registry slows clones | Low | Partial + sparse clone, cache reuse, `git fetch` only. |
| Overlap with existing tools. Claude Code **plugin marketplaces** already distribute skills/agents from a Git repo, and git submodules/subtrees can do basic syncing. | Strategic | Check before building. Differentiators worth having: per-item pull into any path, push-with-PR flow, lockfile/status, tool-agnostic targets. Consider making the registry layout plugin-marketplace compatible as well. |
| Several tools also read `.claude/skills/`, so a skill installed for both may be listed twice | Low | Harmless duplicates. Install for `claude` only if the other tools read that folder. |
| With `commitFiles: false`, agents run without their skills until `luma install` has run | Medium | Commit is the default, `luma init` explains the trade-off, `luma status` reports missing items, and CI uses `luma install --frozen`. |
| Converting an agent loosens its tool restrictions | High | Skip the target unless the restriction can be expressed (§4). |
| Agent tools change their folders or formats | Medium | Targets are data and can be overridden in `config.yaml`. |
| Concurrent edits to the same skill | Low | Base-commit check on push. Git/PR handles the merge. |

---

## 8. Implementation steps

Each phase ends with something usable. Check boxes as you go.

### Phase 0: Setup (½ day)
- [x] Settle the open questions in §9. (All decided.)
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
    targets/             # per-tool folders and agent converters
    workspace/           # manifest, lockfile, install paths, copy/diff
    forge/               # PR creation: gh CLI → prefilled browser page → print link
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
- [x] `luma pull <names...> [--to <dir>] [--global] [--force]`: checks every item first, refuses to overwrite local changes unless `--force`, removes stale files on replace, keeps scripts executable. (`name@ref` came in Phase 2.)
- [x] `luma doctor`: git version (≥ 2.27), config, access to each registry, cache state.
- [x] **Tests** (vitest): unit tests for config, scan, name lookup and install; an end-to-end test that runs the CLI from source in a sandbox (own HOME, config and cache) against a temp bare repo. No network needed.
- ✅ *Done when:* a teammate can configure the registry and pull a skill into `.claude/skills/`.

### Phase 1.5: Multi-tool targets ✅ done
- [x] Check every path and agent format in the §4 table against the vendor's own docs, including global folders.
- [x] `src/targets/`: target table, overrides from `config.yaml`, and target selection (flag → `luma.yaml` → config → detection → `claude`).
- [x] Agent converters for all 7 targets, with `metadata.targets.<tool>` overrides, warnings for dropped fields, and the tool-restriction check.
- [x] `--target` on `luma pull`: check every item and target before writing anything, and write shared folders once.
- [x] Tests: expected output per converter, target selection order, multi-target pulls, and a read-only agent that must not gain access.
- ✅ *Done when:* `luma pull test-runner --target claude,bob` writes a valid agent file for each tool.

### Phase 2: Lockfile, status, update ✅ done
- [x] `luma init`: registry, targets and the commit-or-gitignore question with its tip (§4), saved to `luma.yaml`; flags and defaults when there is no terminal.
- [x] `commitFiles: false`: maintain the marked `.gitignore` block on pull, install, update and remove; print `git rm --cached` for files already tracked.
- [x] `luma hooks add/remove` (§4), offered by `init` and `install`. Test merge pulls, rebase pulls, branch switches, existing hooks and being offline.
- [x] `luma install --frozen` for CI: install exactly what `luma.lock` says, and fail if it doesn't match `luma.yaml`.
- [x] Write `luma.lock` on pull (commit SHA, plus target, path and hash for every installed copy; sha256 via `node:crypto`, with sorted paths and normalized line endings so Windows checkouts don't show false "modified").
- [x] Add to `luma.yaml` on pull, and implement `luma install` from the manifest.
- [x] `name@ref` resolution (tag/branch/sha → commit), by checking the item out of the cache into a temp folder with its own index. Found refs are kept in the cache under `refs/luma/` for `--offline`.
- [x] `luma status`: compare local hash vs lock vs remote HEAD, for every installed copy.
- [x] `luma diff`, `luma update`, `luma remove`.
- [x] Record the registry's URL and branch in the lock, without credentials, and print the `registry add` command when it isn't configured.
- [x] Track `--global` pulls in `global.lock`, and per-item `to` and `targets` in `luma.yaml`.
- [x] Clear `GIT_DIR` and similar variables for every git command, so running inside a git hook can't point cache commands (`reset --hard`) at the user's repository.
- [x] CI passes on macOS, Linux and Windows with Node 22 and 24.
- ✅ *Done when:* `status` correctly reports outdated / modified / missing, and `update` never clobbers local edits silently.

### Phase 3: Authoring and push (3 days)
- [ ] `luma new skill|agent <name>` scaffolding.
- [ ] `luma validate`: frontmatter present, required keys, name matches path, kebab-case, size limits, no binaries/secrets (simple regex scan for keys/tokens).
- [ ] `luma push`: validate → base-commit conflict check → branch → commit → push → PR.
- [ ] `src/forge`: `gh pr create` → prefilled browser page → printed link (§5). GitHub only.
- [ ] `luma doctor`: check that `gh` is installed and logged in (a note, not a failure), and that the registry has a `CODEOWNERS` file.
- [ ] Docs: list `gh` as recommended for `luma push`, and describe the browser fallback.
- [ ] Tests: `gh` missing, logged out, and failing after the push.
- [ ] Registry CI template: GitHub Action that runs `luma validate` on PRs. Ship it via `luma registry init` to bootstrap a new registry repo with layout + CODEOWNERS + workflow.
- ✅ *Done when:* a teammate edits a skill locally, runs `luma push`, and gets a PR link. A conflicting remote change is detected.

### Phase 4: Polish and distribution (2 days)
- [ ] `--json` output, `--quiet`, colored and TTY-aware output (`picocolors` respects `NO_COLOR`), helpful error hints, interactive prompts only when stdin is a TTY.
- [ ] Shell completions (`@pnpm/tabtab` or a small hand-written generator).
- [ ] Release: `changesets` for versioning and changelog. A tag-triggered GitHub Action builds `bun build --compile` binaries (macOS arm64/x64, Linux x64/arm64, Windows x64) plus an `npm pack` tarball and attaches them, with checksums, to a GitHub Release. Add an install script (`curl … | sh`) that downloads the right binary. No npm registry publishing for now.
- [ ] README: quickstart, registry layout, security model.
- [ ] Optional: `luma status --check` exit code for pre-commit/CI.

### Documentation (alongside the other phases)
- [x] `AGENTS.md` and `CLAUDE.md` for coding agents.
- [x] Documentation site in `docs/` with starter pages, a command reference generated from the CLI, a GitHub Pages workflow and checks in CI.
- [ ] User docs: guides for setting up and joining a project, updating, local edits, pinning, committing or gitignoring, hooks and CI; reference for `luma.yaml`, `luma.lock`, `config.yaml` and the supported tools; troubleshooting and the security model. Then shorten the README.
- [ ] Docs for human developers: `CONTRIBUTING.md`, architecture diagrams, a guide to adding an agent tool, and decision records made from §9.
- [ ] Docs for registry maintainers, together with Phase 3.
- [ ] Install page for the packaged release, together with Phase 4.

### Phase 5: Extensions (later)
- [ ] `luma migrate --gitignore`: move a project from committed to gitignored files **without deleting anyone's files**.
  - By default, files already in git stay tracked and only new installs are gitignored. Nobody loses files on pull, even without luma. Updates to the tracked items still show up as diffs.
  - Set `commitFiles: false` and list only untracked luma paths in the `.gitignore` block.
- [ ] `luma migrate --gitignore --untrack`: also stop tracking the existing files, for teams that want a fully clean repo.
  - Git deletes these files from teammates' folders when they pull, and nothing in the commit can prevent that. The hooks (§4) restore them automatically; clones without the hooks need one `luma install`.
  - So the command explains this first, and recommends that everyone runs `luma hooks add` before the change is merged. CI needs an install step.
  - Stop if an installed item has local edits or is missing from `luma.lock`, since it could not be restored.
  - Run `git rm --cached` on luma-installed paths only. Skills and agents luma didn't install stay tracked and are listed.
- [ ] `luma migrate --commit`: the reverse. Remove the `.gitignore` block, set `commitFiles: true`, and stage the installed files.
- [ ] All three: show the changes and ask first (`--dry-run`, `--yes`), stage them, and leave the commit to the user.
- [ ] Multiple registries with priority and `registry/name` qualifiers.
- [ ] Signed-commit verification on pull.
- [ ] Usage telemetry (opt-in) or a simple `luma who-uses <skill>` via lockfiles across repos.
- [ ] Plugin-marketplace-compatible export.

**Rough total for a solid v1 (Phases 0–4): 2–3 weeks for one developer.**

---

## 9. Decisions

| # | Question | Decision |
|---|---|---|
| 1 | Distribution | **GitHub Releases only** for now (binaries + tarball). |
| 2 | What "agent.md" means | **Subagent definitions only.** `AGENTS.md`/`CLAUDE.md` stay with each project's source. |
| 3 | Hosts | **GitHub only** for now. |
| 4 | Push policy | **Always a PR.** No `--no-pr` flag. |
| 5 | Should projects commit the files luma installs? | **Yes by default**, with an opt-in to gitignore them (`commitFiles: false`). `luma init` asks and explains both. |
| 6 | Which agent tools to support | **Multi-tool from day one**: Claude Code, Codex, Copilot, Cursor, Gemini CLI, OpenCode and IBM Bob. Falls back to `claude`; registry agents use Claude-style frontmatter. |
| 7 | What if a newer luma converts an agent differently? | The lock stores a converter version per converted copy (§4). |
| 8 | Are `--global` pulls tracked? | **Yes**, in `global.lock` next to `config.yaml`. |
| 9 | How are `--to` and one-off `--target` recorded? | Per-item `to` and `targets` in `luma.yaml`. |
| 10 | Does an agent skipped for a tool fail the install? | **No.** It warns, and the skip is recorded in the lock. |
| 11 | How does a new teammate find the registry? | The lock stores its URL and branch. luma prints the command to add it, and never adds it by itself. |
| 12 | Where do the docs live? | In `docs/`, published with **VitePress on GitHub Pages**. Not in the wiki, where a pull request can't change code and docs together. |
