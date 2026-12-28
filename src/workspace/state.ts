import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { git } from '../gitx/git.js';

interface ProjectState {
  /** Project path → hash of what luma last wrote there in this clone. */
  files: Record<string, string>;
  /** The user said no to git hooks, so don't ask again. */
  hooksDeclined?: boolean;
}

export interface GitInfo {
  gitDir: string;
  /** The project's folder in the repository: '' or e.g. `packages/app/`. */
  prefix: string;
}

export async function gitInfo(root: string): Promise<GitInfo | undefined> {
  try {
    const out = await git(['rev-parse', '--absolute-git-dir', '--show-prefix'], { cwd: root });
    const [gitDir = '', prefix = ''] = out.split(/\r?\n/);
    return { gitDir, prefix };
  } catch {
    return undefined;
  }
}

/**
 * What luma installed in this clone, kept in the git folder and never shared. When files are
 * gitignored, a teammate's update changes luma.lock but not the local copy; this tells such an
 * old copy apart from one the user edited. Outside a git repository nothing is remembered.
 */
export class CloneState {
  private constructor(
    readonly git: GitInfo | undefined,
    private readonly projects: Record<string, ProjectState>,
  ) {}

  static async load(root: string): Promise<CloneState> {
    const info = await gitInfo(root);
    let projects: Record<string, ProjectState> = {};
    if (info) {
      try {
        const raw = JSON.parse(await readFile(stateFile(info), 'utf8')) as {
          projects?: Record<string, ProjectState>;
        };
        projects = raw.projects ?? {};
      } catch {
        // Missing or damaged: luma only forgets which old copies are safe to replace.
      }
    }
    return new CloneState(info, projects);
  }

  get project(): ProjectState {
    return (this.projects[this.git?.prefix ?? ''] ??= { files: {} });
  }

  async save(): Promise<void> {
    if (!this.git) return;
    const file = stateFile(this.git);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify({ projects: this.projects }, null, 2)}\n`);
  }
}

const stateFile = (info: GitInfo): string => path.join(info.gitDir, 'luma', 'state.json');
