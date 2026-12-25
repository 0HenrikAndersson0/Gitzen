import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { execSync } from 'child_process';
import * as gitService from './gitService';

const run = (cmd: string, cwd: string) => execSync(cmd, { cwd, stdio: 'pipe' }).toString();
const lines = (cmd: string, cwd: string) => run(cmd, cwd).trim().split('\n');

describe('git workflow (P0 features)', () => {
  let tempDir: string;
  let remoteDir: string;

  const write = (name: string, content: string) => {
    fs.writeFileSync(path.join(tempDir, name), content);
  };

  const commitAll = (message: string) => {
    run('git add -A', tempDir);
    run(`git commit -m "${message}"`, tempDir);
  };

  const currentBranch = async () => (await gitService.getCurrentBranch()).branch || '';

  beforeEach(() => {
    remoteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitzen-remote-'));
    run('git init --bare', remoteDir);

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitzen-local-'));
    run('git init -b main', tempDir);
    run('git config user.email "test@example.com"', tempDir);
    run('git config user.name "Test User"', tempDir);
    write('README.md', '# Test');
    commitAll('initial commit');
    run(`git remote add origin ${remoteDir}`, tempDir);
    run('git push -u origin main', tempDir);
    gitService.openRepository(tempDir);
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(remoteDir, { recursive: true, force: true });
  });

  describe('initRepository', () => {
    it('creates a repository in a new folder', async () => {
      const target = path.join(tempDir, 'nested', 'brand-new');
      const result = await gitService.initRepository(target, 'main');
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(target, '.git'))).toBe(true);

      gitService.openRepository(target);
      expect(await currentBranch()).toBe('main');
    });

    it('rejects a path that is a file', async () => {
      const filePath = path.join(tempDir, 'file.txt');
      fs.writeFileSync(filePath, 'x');
      const result = await gitService.initRepository(filePath);
      expect(result.success).toBe(false);
      expect(result.error).toContain('not a folder');
    });
  });

  describe('commit options', () => {
    it('adds a sign-off trailer', async () => {
      write('a.txt', 'a');
      await gitService.stageFiles(['a.txt']);
      const result = await gitService.commit('signed work', false, { signoff: true });
      expect(result.success).toBe(true);
      expect(run('git log -1 --format=%B', tempDir)).toContain('Signed-off-by: Test User <test@example.com>');
    });

    it('adds co-author trailers', async () => {
      write('a.txt', 'a');
      await gitService.stageFiles(['a.txt']);
      const result = await gitService.commit('pair work', false, {
        coAuthors: ['Jane Doe <jane@example.com>', 'Co-authored-by: Bob <bob@example.com>']
      });
      expect(result.success).toBe(true);
      const body = run('git log -1 --format=%B', tempDir);
      expect(body).toContain('pair work\n\nCo-authored-by: Jane Doe <jane@example.com>\nCo-authored-by: Bob <bob@example.com>');
    });

    it('overrides the author', async () => {
      write('a.txt', 'a');
      await gitService.stageFiles(['a.txt']);
      await gitService.commit('authored', false, { author: 'Someone Else <else@example.com>' });
      expect(run('git log -1 --format=%an', tempDir).trim()).toBe('Someone Else');
    });

    it('can skip a failing pre-commit hook', async () => {
      write('a.txt', 'a');
      await gitService.stageFiles(['a.txt']);
      const hook = path.join(tempDir, '.git', 'hooks', 'pre-commit');
      fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n');
      fs.chmodSync(hook, 0o755);

      const blocked = await gitService.commit('blocked');
      expect(blocked.success).toBe(false);

      const result = await gitService.commit('skips hook', false, { noVerify: true });
      expect(result.success).toBe(true);
    });

    it('can create an empty commit', async () => {
      const result = await gitService.commit('nothing to see', false, { allowEmpty: true });
      expect(result.success).toBe(true);
      expect(run('git rev-list --count HEAD', tempDir).trim()).toBe('2');
    });
  });

  describe('branches', () => {
    it('creates a branch from a start point', async () => {
      const head = run('git rev-parse HEAD', tempDir).trim();
      write('later.txt', 'later');
      commitAll('second commit');

      const result = await gitService.createBranch('from-before', true, { startPoint: head });
      expect(result.success).toBe(true);
      expect(run('git rev-parse HEAD', tempDir).trim()).toBe(head);
      expect(await currentBranch()).toBe('from-before');
    });

    it('checks out a commit in detached HEAD state', async () => {
      const head = run('git rev-parse HEAD', tempDir).trim();
      write('later.txt', 'later');
      commitAll('second commit');

      const result = await gitService.checkoutCommit(head);
      expect(result.success).toBe(true);
      expect(result.commit).toBe(head.substring(0, result.commit?.length));

      const branch = await gitService.getCurrentBranch();
      expect(branch.detached).toBe(true);
      expect(branch.branch).toBe('');
      expect(branch.commit).toBe(head.substring(0, branch.commit?.length));
    });

    it('pushing while detached fails with a detached HEAD error', async () => {
      await gitService.checkoutCommit('HEAD');
      const result = await gitService.push('origin', undefined);
      expect(result.success).toBe(false);
      expect(result.errorType).toBe('DetachedHeadError');
    });

    it('sets and unsets an upstream branch', async () => {
      await gitService.createBranch('feature/track', true);
      const set = await gitService.setUpstream('feature/track', 'origin/main');
      expect(set.success).toBe(true);

      const detailed = await gitService.getBranchesDetailed();
      expect(detailed.branches?.find(b => b.name === 'feature/track')?.upstream).toBe('origin/main');

      const unset = await gitService.unsetUpstream('feature/track');
      expect(unset.success).toBe(true);
      const after = await gitService.getBranchesDetailed();
      expect(after.branches?.find(b => b.name === 'feature/track')?.upstream).toBeUndefined();
    });

    it('cherry-picks a range of commits, including the start commit', async () => {
      // The start is the (root) commit the source branch was created from
      const start = run('git rev-parse main', tempDir).trim();
      await gitService.createBranch('source', true);
      write('one.txt', '1');
      commitAll('add one');
      write('two.txt', '2');
      commitAll('add two');
      write('three.txt', '3');
      commitAll('add three');
      const end = run('git rev-parse source', tempDir).trim();

      await gitService.checkoutBranch('main');
      const result = await gitService.cherryPick(start, end);
      expect(result.success).toBe(true);

      // Only the three source commits were picked; the start commit was already on main
      const messages = lines('git log --format=%s -3', tempDir);
      expect(messages).toEqual(['add three', 'add two', 'add one']);
      expect(fs.existsSync(path.join(tempDir, 'one.txt'))).toBe(true);
    });
  });

  describe('merge strategies', () => {
    it('fast-forwards when possible with ff-only', async () => {
      await gitService.createBranch('feature', true);
      write('feature.txt', 'f');
      commitAll('feature work');
      await gitService.checkoutBranch('main');

      const before = run('git rev-parse HEAD', tempDir).trim();
      const result = await gitService.mergeBranchToCurrent('feature', { strategy: 'ff-only' });
      expect(result.success).toBe(true);
      expect(run('git rev-parse HEAD', tempDir).trim()).not.toBe(before);
      // No merge commit was created: HEAD is now the feature commit itself
      expect(run('git log -1 --format=%s', tempDir).trim()).toBe('feature work');
    });

    it('refuses to merge diverged branches with ff-only', async () => {
      await gitService.createBranch('feature', true);
      write('feature.txt', 'f');
      commitAll('feature work');
      await gitService.checkoutBranch('main');
      write('main.txt', 'm');
      commitAll('main work');

      const result = await gitService.mergeBranchToCurrent('feature', { strategy: 'ff-only' });
      expect(result.success).toBe(false);
      expect(result.hasConflicts).toBeUndefined();
      expect(result.error?.toLowerCase()).toContain('fast-forward');
    });

    it('squash merge stages changes without a merge commit', async () => {
      await gitService.createBranch('feature', true);
      write('feature.txt', 'f');
      commitAll('feature work');
      await gitService.checkoutBranch('main');

      const headBefore = run('git rev-parse HEAD', tempDir).trim();
      const result = await gitService.mergeBranchToCurrent('feature', { strategy: 'squash' });
      expect(result.success).toBe(true);
      expect(result.squashed).toBe(true);

      expect(run('git rev-parse HEAD', tempDir).trim()).toBe(headBefore);
      const status = await gitService.getStatus();
      expect(status.files).toContainEqual(expect.objectContaining({ path: 'feature.txt', staged: true }));
    });

    it('creates a merge commit by default', async () => {
      await gitService.createBranch('feature', true);
      write('feature.txt', 'f');
      commitAll('feature work');
      await gitService.checkoutBranch('main');

      const result = await gitService.mergeBranchToCurrent('feature');
      expect(result.success).toBe(true);
      expect(result.squashed).toBe(false);
      expect(run('git log -1 --format=%s', tempDir).trim()).toBe("Merge branch 'feature' into main");
    });
  });

  describe('tags', () => {
    it('creates an annotated tag when a message is given', async () => {
      const result = await gitService.createTag('v1.0.0', undefined, 'First release');
      expect(result.success).toBe(true);
      expect(run('git cat-file -t v1.0.0', tempDir).trim()).toBe('tag');
      expect(run("git tag -l --format='%(contents:subject)' v1.0.0", tempDir).trim()).toBe('First release');

      const tags = await gitService.getTags();
      expect(tags.tags?.[0].commit).toBe(run('git rev-parse --short HEAD', tempDir).trim());
    });

    it('creates a lightweight tag without a message', async () => {
      const result = await gitService.createTag('v0.1.0');
      expect(result.success).toBe(true);
      expect(run('git cat-file -t v0.1.0', tempDir).trim()).toBe('commit');
    });

    it('pushes all tags to the remote', async () => {
      await gitService.createTag('v1.0.0', undefined, 'one');
      await gitService.createTag('v1.1.0', undefined, 'two');

      const result = await gitService.pushTags('origin');
      expect(result.success).toBe(true);
      expect(lines('git tag -l', remoteDir).sort()).toEqual(['v1.0.0', 'v1.1.0']);
    });
  });

  describe('stash', () => {
    it('includes untracked files when requested', async () => {
      write('README.md', '# Changed');
      write('untracked.txt', 'u');

      const result = await gitService.createStash('my stash', undefined, { includeUntracked: true });
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'untracked.txt'))).toBe(false);

      const list = await gitService.getStashes();
      expect(list.stashes?.[0].message).toContain('my stash');

      const diff = await gitService.getStashDiff(list.stashes![0].name);
      expect(diff.success).toBe(true);
      expect(diff.stat).toContain('README.md');
      expect(diff.diff).toContain('untracked.txt');

      const pop = await gitService.popStash(list.stashes![0].name);
      expect(pop.success).toBe(true);
      expect(fs.existsSync(path.join(tempDir, 'untracked.txt'))).toBe(true);
      expect((await gitService.getStashes()).stashes).toHaveLength(0);
    });

    it('keeps the stash when popping results in conflicts', async () => {
      write('README.md', '# Stashed');
      await gitService.createStash('conflicting');
      write('README.md', '# Local change');
      commitAll('local change');

      const list = await gitService.getStashes();
      const pop = await gitService.popStash(list.stashes![0].name);
      expect(pop.success).toBe(false);
      expect(pop.errorType).toBe('MergeConflictError');
      expect((await gitService.getStashes()).stashes).toHaveLength(1);
      expect((await gitService.getConflictedFiles()).files?.length).toBeGreaterThan(0);
    });

    it('applies a stash on a new branch', async () => {
      write('notes.txt', 'n');
      commitAll('add notes');
      write('notes.txt', 'n2');
      await gitService.createStash('to branch');
      write('other.txt', 'o');
      commitAll('other work');

      const list = await gitService.getStashes();
      const result = await gitService.stashBranch('stash-work', list.stashes![0].name);
      expect(result.success).toBe(true);
      expect(await currentBranch()).toBe('stash-work');
      expect(fs.readFileSync(path.join(tempDir, 'notes.txt'), 'utf8')).toBe('n2');
      expect(fs.existsSync(path.join(tempDir, 'other.txt'))).toBe(false);
      expect((await gitService.getStashes()).stashes).toHaveLength(0);
    });
  });

  describe('pull strategies', () => {
    const pushRemoteCommit = (name: string, content: string, message: string) => {
      const cloneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitzen-clone-'));
      run(`git clone -b main ${remoteDir} .`, cloneDir);
      run('git config user.email "remote@example.com"', cloneDir);
      run('git config user.name "Remote User"', cloneDir);
      fs.writeFileSync(path.join(cloneDir, name), content);
      run('git add -A', cloneDir);
      run(`git commit -m "${message}"`, cloneDir);
      run(`git push origin main`, cloneDir);
      fs.rmSync(cloneDir, { recursive: true, force: true });
    };

    it('fast-forwards with ff-only when there is nothing local', async () => {
      pushRemoteCommit('remote.txt', 'r', 'remote commit');

      const result = await gitService.pull('origin', 'main', undefined, 'ff-only');
      expect(result.success).toBe(true);
      expect(run('git log -1 --format=%s', tempDir).trim()).toBe('remote commit');
    });

    it('reports a merge conflict when a merge pull diverges', async () => {
      pushRemoteCommit('README.md', '# Remote', 'remote commit');
      write('README.md', '# Local');
      commitAll('local commit');

      const result = await gitService.pull('origin', 'main', undefined, 'merge');
      expect(result.success).toBe(false);
      expect(result.errorType).toBe('MergeConflictError');
    });

    it('rebases local commits with the rebase strategy', async () => {
      pushRemoteCommit('remote.txt', 'r', 'remote commit');
      write('local.txt', 'l');
      commitAll('local commit');

      const result = await gitService.pull('origin', 'main', undefined, 'rebase');
      expect(result.success).toBe(true);
      const log = lines('git log --format=%s -3', tempDir);
      expect(log).toEqual(['local commit', 'remote commit', 'initial commit']);
    });

    it('refuses to fast-forward diverged branches with ff-only', async () => {
      pushRemoteCommit('remote.txt', 'r', 'remote commit');
      write('local.txt', 'l');
      commitAll('local commit');

      const result = await gitService.pull('origin', 'main', undefined, 'ff-only');
      expect(result.success).toBe(false);
      expect(result.error?.toLowerCase()).toContain('fast-forward');
    });
  });

  describe('reflog', () => {
    it('lists where HEAD has been', async () => {
      write('a.txt', 'a');
      commitAll('add a');
      await gitService.undoLastCommit();

      const result = await gitService.getReflog(10);
      expect(result.success).toBe(true);
      const entries = result.entries || [];
      expect(entries.length).toBeGreaterThanOrEqual(2);
      expect(entries[0].message).toContain('reset');
      expect(entries[0].hash).toBe(run('git rev-parse HEAD', tempDir).trim());
      // The undone commit is still reachable through the reflog
      expect(entries.some(e => e.message.includes('commit: add a'))).toBe(true);
      expect(new Date(entries[0].date).getTime()).toBeGreaterThan(0);
    });
  });
});
