import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import * as gitService from './gitService';

const run = (cmd: string, cwd: string) => execSync(cmd, { cwd, stdio: 'pipe' }).toString();
const lines = (cmd: string, cwd: string) => run(cmd, cwd).trim().split('\n');

describe('diff and file tooling', () => {
  let tempDir: string;

  const write = (name: string, content: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(tempDir, name)), { recursive: true });
    fs.writeFileSync(path.join(tempDir, name), content);
  };
  const read = (name: string) => fs.readFileSync(path.join(tempDir, name), 'utf8');
  const commitAll = (message: string) => {
    run('git add -A', tempDir);
    run(`git commit -q -m "${message}"`, tempDir);
  };

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitzen-diff-'));
    run('git init -q -b main', tempDir);
    run('git config user.email "test@example.com"', tempDir);
    run('git config user.name "Test User"', tempDir);
    write('a.txt', 'one\ntwo\nthree\n');
    write('src/app.ts', 'export const a = 1;\n');
    write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 1, 2]));
    commitAll('initial commit');
    gitService.openRepository(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  describe('parseDiffFiles', () => {
    it('recognizes renames, binaries and images', () => {
      const files = gitService.parseDiffFiles([
        'diff --git a/old name.txt b/new name.txt',
        'similarity index 90%',
        'rename from old name.txt',
        'rename to new name.txt',
        'index 1111111..2222222 100644',
        '--- a/old name.txt',
        '+++ b/new name.txt',
        '@@ -1 +1 @@',
        '-hello',
        '+hello world',
        'diff --git a/logo.png b/logo.png',
        'index 3333333..4444444 100644',
        'Binary files a/logo.png and b/logo.png differ',
        'diff --git a/data.bin b/data.bin',
        'index 5555555..6666666 100644',
        'GIT binary patch',
        'literal 10',
        '',
      ].join('\n').split('\n'));

      expect(files.map(f => [f.path, f.status])).toEqual([
        ['new name.txt', 'renamed'],
        ['logo.png', 'modified'],
        ['data.bin', 'modified'],
      ]);
      expect(files[0].oldPath).toBe('old name.txt');
      expect(files[0].additions).toBe(1);
      expect(files[0].deletions).toBe(1);
      expect(files[0].isImage).toBe(false);
      expect(files[1].isBinary).toBe(true);
      expect(files[1].isImage).toBe(true);
      expect(files[1].additions).toBe(0);
      expect(files[2].isBinary).toBe(true);
      expect(files[2].isImage).toBe(false);
    });
  });

  describe('getCommitDiff', () => {
    it('reports modified, added, deleted and binary files', async () => {
      write('a.txt', 'one\ntwo\nthree\nfour\n');
      write('src/new.ts', 'export const n = 2;\n');
      fs.unlinkSync(path.join(tempDir, 'logo.png'));
      write('logo.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 9, 9, 9, 9]));
      commitAll('mixed change');

      const result = await gitService.getCommitDiff(run('git rev-parse HEAD', tempDir).trim());
      expect(result.success).toBe(true);
      expect(result.files?.map(f => [f.path, f.status])).toEqual([
        ['a.txt', 'modified'],
        ['logo.png', 'modified'],
        ['src/new.ts', 'added'],
      ]);
      const text = result.files!.find(f => f.path === 'a.txt')!;
      expect(text.additions).toBe(1);
      expect(text.deletions).toBe(0);
      expect(text.diff).toContain('+four');
      expect(text.isBinary).toBe(false);
      const image = result.files!.find(f => f.path === 'logo.png')!;
      expect(image.isBinary).toBe(true);
      expect(image.isImage).toBe(true);
      expect(image.additions).toBe(0);
    });

    it('honors ignore-all-space and context line options', async () => {
      write('a.txt', 'one  \ntwo\nthree\n');
      commitAll('whitespace only');
      const hash = run('git rev-parse HEAD', tempDir).trim();

      const normal = await gitService.getCommitDiff(hash);
      expect(normal.files?.[0].additions).toBeGreaterThan(0);

      const ignoring = await gitService.getCommitDiff(hash, { ignoreWhitespace: true });
      expect(ignoring.files).toEqual([]);

      write('a.txt', 'one  \ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\n');
      write('src/app.ts', 'export const a = 2;\n');
      commitAll('several changes');
      const nextHash = run('git rev-parse HEAD', tempDir).trim();

      const withContext = await gitService.getCommitDiff(nextHash);
      const contextHunks = withContext.files!.find(f => f.path === 'a.txt')!.diff.split('\n').filter(l => l.startsWith('@@'));
      expect(contextHunks.length).toBe(1);

      const withoutContext = await gitService.getCommitDiff(nextHash, { contextLines: 0 });
      const zeroContextHunks = withoutContext.files!.find(f => f.path === 'a.txt')!.diff.split('\n').filter(l => l.startsWith('@@'));
      expect(zeroContextHunks.length).toBe(1);
      expect(zeroContextHunks[0]).toMatch(/@@ -3,0 \+4,8 @@ three/);
    });

    it('returns a single file diff on demand', async () => {
      write('a.txt', 'changed\n');
      write('src/app.ts', 'export const a = 3;\n');
      commitAll('two files');
      const hash = run('git rev-parse HEAD', tempDir).trim();

      const result = await gitService.getCommitFileDiff(hash, 'src/app.ts');
      expect(result.success).toBe(true);
      expect(result.truncated).toBe(false);
      expect(result.diff).toContain('src/app.ts');
      expect(result.diff).not.toContain('a.txt');
    });

    it('falls back to a file list instead of failing when the diff is too large', async () => {
      // About 55 MB of additions in a single text file
      const huge = `${'x'.repeat(79)}\n`.repeat(700000);
      write('huge.txt', huge);
      run('git add huge.txt', tempDir);
      run('git commit -q -m "huge file"', tempDir);

      const result = await gitService.getCommitDiff(run('git rev-parse HEAD', tempDir).trim());
      expect(result.success).toBe(true);
      expect(result.truncated).toBe(true);
      const hugeFile = result.files!.find(f => f.path === 'huge.txt')!;
      expect(hugeFile.truncated).toBe(true);
      expect(hugeFile.status).toBe('added');
      expect(hugeFile.additions).toBe(700000);
      expect(hugeFile.diff).toBe('');

      const single = await gitService.getCommitFileDiff(run('git rev-parse HEAD', tempDir).trim(), 'huge.txt');
      expect(single.success).toBe(true);
      expect(single.truncated).toBe(true);
    }, 60000);
  });

  describe('getFileDiff', () => {
    it('applies diff options to working tree diffs', async () => {
      write('a.txt', 'one\ntwo\nthree\nfour\n');
      const normal = await gitService.getFileDiff('a.txt', false);
      expect(normal.success).toBe(true);
      expect(normal.diff).toContain('+four');

      write('a.txt', 'one  \ntwo\nthree\n');
      const ignoring = await gitService.getFileDiff('a.txt', false, { ignoreWhitespace: true });
      expect(ignoring.success).toBe(true);
      expect(ignoring.diff?.trim()).toBe('');
    });

    it('shows untracked files as additions', async () => {
      write('notes.md', '# notes\n');
      const result = await gitService.getFileDiff('notes.md', false);
      expect(result.success).toBe(true);
      expect(result.diff).toContain('+++ b/notes.md');
      expect(result.diff).toContain('+# notes');
    });
  });

  describe('compareRefs', () => {
    it('lists the changes a branch made since it diverged, with ahead/behind counts', async () => {
      run('git checkout -q -b feature', tempDir);
      write('feature.txt', 'feature\n');
      write('src/app.ts', 'export const a = 10;\n');
      commitAll('feature work');
      run('git checkout -q main', tempDir);
      write('main-only.txt', 'main\n');
      commitAll('main work');
      run('git checkout -q feature', tempDir);

      const result = await gitService.compareRefs('main', 'feature');
      expect(result.success).toBe(true);
      expect(result.files?.map(f => f.path).sort()).toEqual(['feature.txt', 'src/app.ts']);
      expect(result.ahead).toBe(1);
      expect(result.behind).toBe(1);
    });

    it('compares a revision against the working tree', async () => {
      const head = run('git rev-parse HEAD', tempDir).trim();
      write('a.txt', 'changed in the working tree\n');
      write('untracked-but-staged.txt', 'staged\n');
      run('git add untracked-but-staged.txt', tempDir);

      const result = await gitService.compareRefs(head, gitService.WORKING_TREE_REF);
      expect(result.success).toBe(true);
      expect(result.files?.map(f => f.path).sort()).toEqual(['a.txt', 'untracked-but-staged.txt']);
      expect(result.ahead).toBeUndefined();
    });

    it('rejects missing revisions', async () => {
      const result = await gitService.compareRefs('', 'main');
      expect(result.success).toBe(false);
      expect(result.error).toContain('Choose both');
    });
  });

  describe('getBlob', () => {
    it('returns file content at a revision and from the working tree', async () => {
      const head = run('git rev-parse HEAD', tempDir).trim();
      const committed = await gitService.getBlob('a.txt', head);
      expect(committed.success).toBe(true);
      expect(Buffer.from(committed.data!, 'base64').toString()).toBe('one\ntwo\nthree\n');
      expect(committed.size).toBe(14);

      write('a.txt', 'working tree version\n');
      const fromDisk = await gitService.getBlob('a.txt', 'WORKTREE');
      expect(Buffer.from(fromDisk.data!, 'base64').toString()).toBe('working tree version\n');

      run('git add a.txt', tempDir);
      const staged = await gitService.getBlob('a.txt', 'INDEX');
      expect(Buffer.from(staged.data!, 'base64').toString()).toBe('working tree version\n');

      const binary = await gitService.getBlob('logo.png', head);
      expect(Buffer.from(binary.data!, 'base64').subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    });

    it('reports files that do not exist at the revision', async () => {
      write('later.txt', 'later\n');
      commitAll('add later');
      const before = run('git rev-parse HEAD~1', tempDir).trim();
      const result = await gitService.getBlob('later.txt', before);
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/does not exist/);
    });
  });

  describe('file actions', () => {
    it('adds an ignore rule to .gitignore and to the local exclude file', async () => {
      write('build/output.log', 'noise\n');

      const ignored = await gitService.ignoreFile('build/output.log');
      expect(ignored.success).toBe(true);
      expect(ignored.alreadyIgnored).toBe(false);
      expect(read('.gitignore')).toBe('/build/output.log\n');
      expect(run('git status --porcelain -u', tempDir)).not.toContain('output.log');

      const again = await gitService.ignoreFile('build/output.log');
      expect(again.alreadyIgnored).toBe(true);
      expect(read('.gitignore').split('\n').filter(l => l === '/build/output.log').length).toBe(1);

      write('secret.env', 'TOKEN=1\n');
      const excluded = await gitService.ignoreFile('secret.env', 'exclude');
      expect(excluded.success).toBe(true);
      expect(read('.git/info/exclude')).toContain('/secret.env');
      expect(run('git status --porcelain -u', tempDir)).not.toContain('secret.env');
    });

    it('keeps an existing .gitignore intact and terminates it with a newline', async () => {
      write('.gitignore', 'node_modules');
      write('dist/bundle.js', 'x');
      await gitService.ignoreFile('dist/bundle.js');
      expect(read('.gitignore')).toBe('node_modules\n/dist/bundle.js\n');
    });

    it('moves tracked files with git mv and untracked files with a rename', async () => {
      write('draft.txt', 'draft\n');
      const untracked = await gitService.moveFile('draft.txt', 'notes/draft.txt');
      expect(untracked.success).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'notes/draft.txt'))).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'draft.txt'))).toBe(false);

      const tracked = await gitService.moveFile('src/app.ts', 'src/application.ts');
      expect(tracked.success).toBe(true);
      expect(lines('git status --porcelain', tempDir).join('|')).toContain('src/application.ts');
      expect(lines('git diff --cached --name-status', tempDir).join('|')).toMatch(/^R100\tsrc\/app\.ts\tsrc\/application\.ts$/);

      const outside = await gitService.moveFile('notes/draft.txt', '../escape.txt');
      expect(outside.success).toBe(false);
      const ontoExisting = await gitService.moveFile('notes/draft.txt', 'a.txt');
      expect(ontoExisting.success).toBe(false);
    });

    it('reads and toggles assume-unchanged and skip-worktree', async () => {
      const initial = await gitService.getFileFlags('a.txt');
      expect(initial).toEqual({ success: true, assumeUnchanged: false, skipWorktree: false });

      await gitService.setFileFlag('a.txt', 'assume-unchanged', true);
      expect(await gitService.getFileFlags('a.txt')).toEqual({ success: true, assumeUnchanged: true, skipWorktree: false });
      write('a.txt', 'hidden change\n');
      expect(run('git status --porcelain', tempDir)).toBe('');

      await gitService.setFileFlag('a.txt', 'assume-unchanged', false);
      expect(run('git status --porcelain', tempDir)).toContain(' M a.txt');

      await gitService.setFileFlag('a.txt', 'skip-worktree', true);
      expect(await gitService.getFileFlags('a.txt')).toEqual({ success: true, assumeUnchanged: false, skipWorktree: true });
      expect(run('git status --porcelain', tempDir)).toBe('');

      const untracked = await gitService.getFileFlags('missing.txt');
      expect(untracked.success).toBe(false);
    });

    it('lists files whose changes are hidden by index flags', async () => {
      await gitService.setFileFlag('a.txt', 'assume-unchanged', true);
      await gitService.setFileFlag('src/app.ts', 'skip-worktree', true);

      const result = await gitService.listFlaggedFiles();
      expect(result.success).toBe(true);
      expect(result.files?.map(file => [file.path, file.assumeUnchanged, file.skipWorktree]).sort()).toEqual([
        ['a.txt', true, false],
        ['src/app.ts', false, true],
      ]);

      await gitService.setFileFlag('a.txt', 'assume-unchanged', false);
      expect((await gitService.listFlaggedFiles()).files?.map(file => file.path)).toEqual(['src/app.ts']);
    });
  });
});
