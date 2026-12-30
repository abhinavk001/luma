# What is luma?

luma is a command-line tool for sharing **skills** and **subagents** for coding agents. Your team keeps them in one Git repository, called the **registry**, and luma installs them into your projects.

```mermaid
flowchart LR
  registry[("Registry<br>a Git repository")]
  subgraph project["Your project"]
    record["luma.yaml<br>luma.lock"]
    claude[".claude/"]
    cursor[".cursor/"]
    more["other tools"]
  end
  registry -- "luma pull" --> record
  registry -- "luma pull" --> claude
  registry -- "luma pull" --> cursor
  registry -- "luma pull" --> more
```

## Terms

| Term         | Meaning                                                                                |
| ------------ | -------------------------------------------------------------------------------------- |
| **Skill**    | A folder with a `SKILL.md` file and anything it needs, such as scripts                 |
| **Agent**    | A subagent: one Markdown file with a prompt and settings, such as the tools it may use |
| **Registry** | The Git repository that holds your team's skills and agents                            |
| **Target**   | An agent tool to install for, such as `claude` or `cursor`                             |

## What luma does for you

- **Puts files where each tool looks for them.** Skills are copied unchanged. Agents are converted to each tool's format.
- **Records what is installed.** `luma.yaml` lists what the project uses, and `luma.lock` has the exact versions. Commit both, so your team gets the same files.
- **Protects your edits.** luma never overwrites or deletes a copy you edited unless you pass `--force`.
- **Keeps agents within their limits.** If a tool can't keep an agent's limits, such as its list of allowed tools, luma doesn't install the agent there and tells you why.

::: warning Skills and agents are instructions that your tools follow
Skills can also contain scripts. Only add registries you trust, and review changes to them as you would review code.
:::

Next: [install luma and pull your first skill](./getting-started).
