import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { git } from '../src/gitx/git.js';
import { publicUrl, sameRepo } from '../src/registry/url.js';
import {
  findProjectRoot,
  hashFiles,
  isInside,
  isSafeRelative,
  Manifest,
  parseLock,
  withBlock,
} from '../src/workspace/index.js';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'luma-ws-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('hashFiles', () => {
  const h = (files: Record<string, string>) =>
    hashFiles(Object.entries(files).map(([p, s]) => [p, Buffer.from(s, 'latin1')]));

  it('ignores order, line endings and junk files', () => {
    const base = h({ a: 'x\ny\n', b: '1' });
    expect(h({ b: '1', a: 'x\r\ny\r\n' })).toBe(base);
    expect(h({ a: 'x\ny\n', b: '1', '.DS_Store': 'z', 'scripts/__pycache__/a.pyc': 'z' })).toBe(
      base,
    );
  });

  it('notices other changes, also in binary files', () => {
    const base = h({ a: 'x' });
    const others: Record<string, string>[] = [{ a: 'y' }, { b: 'x' }, { a: 'x', b: '' }];
    for (const other of others) {
      expect(h(other)).not.toBe(base);
    }
    expect(h({ a: '\0\r\n' })).not.toBe(h({ a: '\0\n' }));
    expect(h({ a: '\xff\r\n' })).toBe(h({ a: '\xff\n' }));
  });
});

describe('registry URLs', () => {
  it.each([
    ['https://user:tok@github.com/a/b.git', 'https://github.com/a/b.git'],
    ['https://tok@github.com/a/b.git', 'https://github.com/a/b.git'],
    ['https://u:p@ss@github.com/a/b', 'https://github.com/a/b'],
    ['ssh://git:pw@github.com/a/b', 'ssh://git@github.com/a/b'],
    ['git@github.com:a/b.git', 'git@github.com:a/b.git'],
    ['file:///tmp/a@b.git', 'file:///tmp/a@b.git'],
  ])('%s is stored as %s', (url, stored) => expect(publicUrl(url)).toBe(stored));

  it('knows the same repository over SSH and HTTPS', () => {
    expect(sameRepo('git@github.com:Acme/reg.git', 'https://x@github.com/acme/reg/')).toBe(true);
    expect(sameRepo('ssh://git@github.com:22/acme/reg', 'git@github.com:acme/reg.git')).toBe(true);
    expect(sameRepo('git@github.com:acme/reg.git', 'git@github.com:evil/reg.git')).toBe(false);
    expect(sameRepo('file:///C:/a.git', 'file:///C:/b.git')).toBe(false);
  });
});

describe('luma.yaml', () => {
  const file = () => path.join(dir, 'luma.yaml');
  const TEXT = `# our setup
registry: team
targets: [claude]
skills:
  # needed by the docs job
  - pdf-extract # keep
  - code-review@v1
`;

  it('keeps comments when items change', async () => {
    const m = Manifest.parse(file(), TEXT);
    m.upsert({ type: 'skill', name: 'pdf-extract', to: 'tools', targets: ['claude', 'bob'] });
    m.upsert({ type: 'agent', name: 'test-runner' });
    m.remove('skill', 'code-review');
    await m.save();
    expect(await readFile(file(), 'utf8')).toBe(`# our setup
registry: team
targets: [claude]
skills:
  # needed by the docs job
  - name: pdf-extract # keep
    to: tools
    targets: [claude, bob]
agents:
  - test-runner
`);
  });

  it('does not touch the file when nothing changed', async () => {
    const odd = 'skills:   [ pdf-extract ]\n';
    await writeFile(file(), odd);
    const m = Manifest.parse(file(), odd);
    m.upsert({ type: 'skill', name: 'pdf-extract' });
    await m.save();
    expect(await readFile(file(), 'utf8')).toBe(odd);
  });

  it('accepts empty lists', () => {
    expect(Manifest.parse(file(), 'skills:\nagents:\n').items).toEqual([]);
  });

  it.each([
    'skills: [../../evil]',
    'skills: [Bad_Name]',
    'skills: ["x@--upload-pack=evil"]',
    'skills: [x, x@v1]',
    'skills: [agent/x]',
    'skills: [{ name: x, to: ../outside }]',
    'skills: [{ name: x, to: /etc }]',
    'skills: [{ name: x, to: "C:/x" }]',
    'skills: [{ name: x, to: .git/hooks }]',
    'skills: [{ name: x, too: y }]',
  ])('rejects %s', (text) => expect(() => Manifest.parse(file(), text)).toThrow());
});

describe('luma.lock', () => {
  const lock = (over: { path?: string; commit?: string; url?: string; version?: number }) => `
version: ${over.version ?? 1}
registries: { team: { url: ${JSON.stringify(over.url ?? 'https://x.test/r')}, branch: main } }
items:
  - type: skill
    name: x
    registry: team
    path: skills/x
    commit: ${over.commit ?? 'a'.repeat(40)}
    installs: [{ targets: [claude], path: ${JSON.stringify(over.path ?? '.claude/skills/x')}, hash: "sha256:1" }]
`;
  it('reads a valid lock', () => {
    expect(parseLock(lock({}), 'luma.lock', true).items).toHaveLength(1);
  });
  it.each([
    { path: '../x' },
    { path: '/etc/x' },
    { path: 'a/../../x' },
    { path: '.GIT/hooks' },
    { path: 'a\\..\\..\\x' },
    { commit: '--output=x' },
    { url: '--upload-pack=x' },
    { url: 'https://x\nrm -rf' },
    { version: 2 },
  ])('rejects %j', (over) => {
    expect(() => parseLock(lock(over), 'luma.lock', true)).toThrow();
  });
  it('explains merge conflicts', () => {
    expect(() => parseLock('<<<<<<< HEAD\na: 1\n=======\n', 'luma.lock', true)).toThrow(
      /Could not parse|Invalid/,
    );
  });
});

describe('.gitignore block', () => {
  it('adds, updates and removes only its own lines', () => {
    const one = withBlock('node_modules', ['/a/']);
    expect(one).toMatch(/^node_modules\n\n# luma:start.*\n\/a\/\n# luma:end\n$/);
    const two = withBlock(`${one}dist\n`, ['/b/']);
    expect(two).toContain('/b/\n# luma:end\ndist\n');
    expect(two).not.toContain('/a/');
    expect(withBlock(two, [])).toBe('node_modules\n\ndist\n');
    expect(withBlock(one, [])).toBe('node_modules\n');
    expect(withBlock('x\r\n', ['/a/'])).toContain('\r\n/a/\r\n');
  });
});

describe('project paths', () => {
  it('only accepts plain relative paths', () => {
    expect(isSafeRelative('.claude/skills/x')).toBe(true);
    for (const p of ['', '.', '..', 'a//b', './a', 'a/..']) expect(isSafeRelative(p)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('sees through symlinks out of the project', async () => {
    const [project, outside] = [path.join(dir, 'p'), path.join(dir, 'o')];
    await mkdir(project);
    await mkdir(outside);
    await symlink(outside, path.join(project, 'link'));
    expect(await isInside(project, path.join(project, 'a/b/c'))).toBe(true);
    expect(await isInside(project, path.join(project, 'link/x'))).toBe(false);
  });

  it('finds luma.yaml up to the root of the repository, and not above', async () => {
    const sub = path.join(dir, 'repo/a/b');
    await mkdir(sub, { recursive: true });
    await writeFile(path.join(dir, 'luma.yaml'), '');
    expect(await findProjectRoot(sub)).toBe(sub);
    await mkdir(path.join(dir, 'repo/.git'));
    expect(await findProjectRoot(sub)).toBe(sub);
    await writeFile(path.join(dir, 'repo/luma.yaml'), '');
    expect(await findProjectRoot(sub)).toBe(path.join(dir, 'repo'));
  });
});

it('git() ignores the repository that git hooks point at', async () => {
  const [mine, cache] = [path.join(dir, 'mine'), path.join(dir, 'cache')];
  await git(['init', '-q', mine]);
  await git(['init', '-q', cache]);
  process.env.GIT_DIR = path.join(mine, '.git');
  try {
    const top = await git(['rev-parse', '--show-toplevel'], { cwd: cache });
    expect(path.basename(top.trim())).toBe('cache');
  } finally {
    delete process.env.GIT_DIR;
  }
});
