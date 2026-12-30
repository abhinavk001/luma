# Getting started

Install luma, connect it to your team's registry and add a skill to a project.

## Before you start

You need:

- [Node.js](https://nodejs.org) 22.12 or newer
- Git 2.27 or newer
- the URL of a registry that you can already `git clone`

## Install luma

There is no packaged release yet, so build luma from source:

```bash
git clone https://github.com/abhinavk001/luma.git
cd luma
npm install
npm run build
npm link
```

`npm link` makes the `luma` command available everywhere. Check that it works:

```bash
luma --version
```

## Connect to a registry

Give the registry a short name, such as `team`:

```bash
luma registry add team git@github.com:acme/agent-registry.git
```

luma signs in the way `git` does on your machine and doesn't ask for a password. If this fails, make sure `git clone` works with the same URL.

See what the registry has:

```bash
luma list
luma show pdf-extract
```

## Add a skill to your project

In your project's folder:

```bash
luma pull pdf-extract
```

This installs the skill for the agent tools luma finds in your project, or for Claude Code if it finds none. To choose the tools yourself, use `--target`:

```bash
luma pull pdf-extract --target claude,cursor
```

luma also creates `luma.yaml` and `luma.lock`. Commit them together with the installed files.

## Keep it up to date

```bash
luma status        # what is outdated, edited or missing
luma diff pdf-extract
luma update --all
```

## If something goes wrong

`luma doctor` checks Git, your settings and access to each registry.

See [all commands](../reference/commands) for every option.
