import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { writeFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

// Drives the P0 workflows through the real renderer UI and checks the resulting git state:
// start screen (init), commit options, branches/upstream, graph context menu, cherry-pick
// ranges, detached HEAD, merge strategies, reflog, stash actions, tags and pull strategies.

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/ui-p0');
const profile = path.join(output, 'profile');
const devServerUrl = 'http://localhost:5173';
const consoleErrors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

let app;
let page;
let devServer;
let workDir;
let remotePath;
let repoPath;

const git = (repo, command) => execSync(command, { cwd: repo, stdio: 'pipe' }).toString().trim();
const repo = command => git(repoPath, command);
const exists = async file => { try { await fs.access(file); return true; } catch { return false; } };

async function serverIsReady() {
  try {
    return (await fetch(devServerUrl)).ok;
  } catch {
    return false;
  }
}

async function ensureDevServer() {
  if (await serverIsReady()) return;
  devServer = spawn(process.execPath, [ path.join(root, 'node_modules/vite/bin/vite.js') ], { cwd: root, stdio: 'ignore' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await serverIsReady()) return;
    await delay(200);
  }
  throw new Error('Vite did not become ready on port 5173');
}

/** Polls until `check` returns true; exceptions from `check` (e.g. a git command failing) count as "not yet" */
async function waitFor(check, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (await check()) return;
    } catch {
      // not in the expected state yet
    }
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const waitForGit = (check, label, timeout) => waitFor(check, label, timeout);

/** A local branch "main" with two commits, pushed to a bare remote, so pulls have something to fetch */
async function createFixtureRepository() {
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitzen-p0-'));
  const remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitzen-p0-remote-'));
  git(remoteDir, 'git init --bare -b main');
  remotePath = remoteDir;
  const seed = path.join(workDir, 'seed');
  await fs.mkdir(seed);
  git(seed, 'git init -b main');
  git(seed, `git remote add origin ${remoteDir}`);
  git(seed, 'git config user.email "smoke@example.com"');
  git(seed, 'git config user.name "Smoke Tester"');
  await fs.writeFile(path.join(seed, 'a.txt'), 'a\n');
  await fs.writeFile(path.join(seed, 'b.txt'), 'b\n');
  git(seed, 'git add -A');
  git(seed, 'git commit -m "initial commit"');
  await fs.writeFile(path.join(seed, 'feature-only.txt'), 'feature\n');
  git(seed, 'git add -A');
  git(seed, 'git commit -m "feature work"');
  git(seed, 'git branch feature');
  git(seed, 'git reset --hard HEAD~1');
  git(seed, 'git push -u origin main');
  await fs.writeFile(path.join(seed, 'tracked.txt'), 'tracked\n');
  git(seed, 'git add tracked.txt');
  git(seed, 'git commit -m "add tracked"');
  return seed;
}

/** Adds a commit on the remote's main without touching the local repository */
function pushRemoteCommit(name, content, message) {
  const cloneDir = path.join(workDir, `remote-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  git(workDir, `git clone -q -b main ${remotePath} ${cloneDir}`);
  git(cloneDir, 'git config user.email "remote@example.com"');
  git(cloneDir, 'git config user.name "Remote User"');
  writeFileSync(path.join(cloneDir, name), content);
  git(cloneDir, 'git add -A');
  git(cloneDir, `git commit -m "${message}"`);
  git(cloneDir, 'git push -q origin main');
  rmSync(cloneDir, { recursive: true, force: true });
}

async function setSize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('localhost:5173'));
    if (!win) throw new Error('Main window not found');
    win.setSize(size.width, size.height);
  }, { width, height });
  await page.waitForTimeout(400);
}

async function openRepository(pathToOpen) {
  repoPath = pathToOpen;
  const result = await page.evaluate(async p => await window.electronAPI.gitOpen(p), pathToOpen);
  assert.ok(result.success, result.error || 'Could not open repository');
  await page.reload();
  await page.waitForSelector('#tour-repo-selector', { state: 'visible', timeout: 30000 });
  await page.locator('#tour-commit-graph').waitFor({ state: 'visible', timeout: 30000 });
}

/** Opens the custom context menu of a row (right-click); rows of the current branch contain a disabled button */
async function openContextMenu(scope, rowText, { exact = true } = {}) {
  await scope.getByText(rowText, { exact }).first().evaluate(element => {
    element.scrollIntoView({ block: 'center' });
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + rect.height / 2 }));
  });
}

const branchesPanel = () => page.locator('#tour-branches-panel');
const commitGraph = () => page.locator('#tour-commit-graph');
const dialog = () => page.getByRole('dialog');

async function step(name, run) {
  process.stdout.write(`- ${name}... `);
  await run();
  process.stdout.write('ok\n');
}

/** Waits until the blocking loading overlay is gone, so the next assertion sees the final state */
async function waitUntilIdle() {
  await page.locator('div.fixed.inset-0.z-\\[9999\\]').waitFor({ state: 'hidden', timeout: 30000 });
}

async function stageAllAndExpect(fileName) {
  const staged = () => repo('git diff --cached --name-only').split('\n').includes(fileName);
  await waitForGit(staged, `"${fileName}" to be staged`);
  await waitUntilIdle();
}

/** Stages everything via the "Stage All" button and confirms the result with git */
async function stageAllViaUi(fileName) {
  await page.locator('#tour-commit-panel').getByText(fileName, { exact: true }).first().waitFor({ state: 'visible', timeout: 15000 });
  // The file watcher refreshes the list right after a file changes, which can shift the layout
  // under the pointer: let it settle, then verify and retry if the click did not land on the button
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.waitForTimeout(800);
    const stageAll = page.locator('#tour-commit-panel').getByRole('button', { name: 'Stage All' });
    if (await stageAll.count() === 0) break; // nothing unstaged (or already staged)
    await stageAll.click();
    await waitUntilIdle();
    try {
      await stageAllAndExpect(fileName);
      return;
    } catch (error) {
      if (attempt === 2) throw error;
    }
  }
  await stageAllAndExpect(fileName);
}

async function commitViaUi(message) {
  await page.locator('#commit-message').fill(message);
  await page.getByRole('button', { name: 'Commit', exact: true }).click();
  await waitForGit(() => repo('git log -1 --format=%s') === message, `commit "${message}"`);
  await waitUntilIdle();
}

async function checkoutViaPanel(branchName) {
  await branchesPanel().getByText(branchName, { exact: true }).first().click();
  await waitForGit(() => repo('git branch --show-current') === branchName, `switch to ${branchName}`);
}

async function mergeViaDialog(sourceBranch, option) {
  await openContextMenu(branchesPanel(), sourceBranch);
  await page.getByText('Merge into current branch...', { exact: true }).click();
  await page.getByText('Merge into', { exact: false }).first().waitFor({ state: 'visible' });
  await dialog().getByRole('button', { name: option }).click();
  await dialog().getByRole('button', { name: 'Merge', exact: true }).click();
  await dialog().waitFor({ state: 'hidden', timeout: 10000 });
  await waitUntilIdle();
}

async function setPullStrategy(strategy) {
  await page.locator('#tour-settings').click();
  await dialog().locator('#pullStrategy').waitFor({ state: 'visible' });
  await dialog().locator('#pullStrategy').selectOption(strategy);
  await dialog().getByRole('button', { name: 'Save', exact: true }).click();
  await dialog().waitFor({ state: 'hidden', timeout: 15000 });
}

async function pullViaUi() {
  await page.getByTitle('Pull from remote').click();
  await waitUntilIdle();
}

try {
  await fs.mkdir(output, { recursive: true });
  await fs.rm(profile, { recursive: true, force: true });
  await ensureDevServer();
  const fixture = await createFixtureRepository();

  app = await electron.launch({
    executablePath: electronExecutable,
    args: [`--user-data-dir=${profile}`, root],
    cwd: root,
    env: { ...process.env, NODE_ENV: 'development' },
    timeout: 60000,
  });
  await app.firstWindow();
  await delay(1500);
  page = app.windows().find(window => window.url().includes('localhost:5173'));
  assert.ok(page, 'Main renderer page was not created');
  page.on('console', message => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', error => consoleErrors.push(error.message));
  await app.evaluate(({ BrowserWindow }) => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.closeDevTools();
  });
  await setSize(1440, 900);
  await page.waitForTimeout(700);
  const skipTour = page.getByRole('button', { name: 'Skip Tour' });
  if (await skipTour.isVisible().catch(() => false)) await skipTour.click();

  // ─── Start screen ────────────────────────────────────────────────────────────
  await step('initialize a repository from the New Repository tab', async () => {
    const target = path.join(workDir, 'ui-init', 'custom-repo');
    await page.getByRole('tab', { name: 'New Repository' }).click();
    await page.locator('#init-folder-path').fill(target);
    await page.locator('#init-custom-branch').click();
    await page.locator('#init-branch-name').fill('trunk');
    await page.getByRole('button', { name: 'Create Repository' }).click();
    await page.waitForSelector('#tour-repo-selector', { state: 'visible', timeout: 30000 });
    await page.locator('#tour-repo-selector').getByText('custom-repo', { exact: true }).waitFor({ state: 'visible' });
    await waitFor(async () => exists(path.join(target, '.git')), 'the repository folder');
    assert.equal(git(target, 'git symbolic-ref HEAD'), 'refs/heads/trunk');
  });

  await openRepository(fixture);

  // ─── Commit options ───────────────────────────────────────────────────────────
  await step('commit with sign-off and a co-author through the Changes panel', async () => {
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'changed\n');
    await stageAllViaUi('a.txt');
    await page.locator('#commit-message').fill('smoke commit');
    await page.locator('#signoff-commit').check();
    await page.getByRole('button', { name: 'Author...' }).click();
    await page.locator('#commit-coauthors').fill('Jane Doe <jane@example.com>');
    await commitViaUi('smoke commit');
    const body = repo('git log -1 --format=%B');
    assert.match(body, /Signed-off-by: Smoke Tester <smoke@example\.com>/);
    assert.match(body, /Co-authored-by: Jane Doe <jane@example\.com>/);
  });

  await step('respect a failing pre-commit hook unless "Skip hooks" is checked', async () => {
    const hook = path.join(repoPath, '.git', 'hooks', 'pre-commit');
    await fs.writeFile(hook, '#!/bin/sh\necho "hook says no" >&2\nexit 1\n', { mode: 0o755 });
    const headBefore = repo('git rev-parse HEAD');
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'hook test\n');
    await stageAllViaUi('a.txt');
    await page.locator('#commit-message').fill('hook blocked');
    await page.getByRole('button', { name: 'Commit', exact: true }).click();
    await page.getByText(/hook says no/).first().waitFor({ state: 'visible', timeout: 15000 });
    await waitUntilIdle();
    assert.equal(repo('git rev-parse HEAD'), headBefore, 'the hook must block the commit');

    await page.locator('#no-verify-commit').check();
    await commitViaUi('hook blocked');
    await fs.unlink(hook);
  });

  await step('create an empty commit with "Allow empty"', async () => {
    await page.locator('#allow-empty-commit').check();
    const countBefore = Number(repo('git rev-list --count HEAD'));
    await commitViaUi('empty commit');
    assert.equal(Number(repo('git rev-list --count HEAD')), countBefore + 1);
    assert.equal(repo('git show --stat --format= HEAD'), '', 'the commit must not change any file');
    await page.locator('#allow-empty-commit').uncheck();
  });

  await step('override the commit author', async () => {
    await page.locator('#commit-coauthors').fill('');
    await page.locator('#commit-author').fill('Someone Else <else@example.com>');
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'authored\n');
    await stageAllViaUi('a.txt');
    await commitViaUi('authored');
    assert.equal(repo('git log -1 --format=%an'), 'Someone Else');
    await page.locator('#commit-author').fill('');
    await page.locator('#signoff-commit').uncheck();
  });

  // ─── Branches ──────────────────────────────────────────────────────────────────
  await step('create a branch from another branch via the New dialog', async () => {
    const featureHead = repo('git rev-parse feature');
    await branchesPanel().getByRole('button', { name: 'New', exact: true }).first().click();
    await dialog().getByText('Create New Branch').waitFor({ state: 'visible' });
    await page.locator('#branch-start-point').click();
    await page.getByRole('option', { name: 'feature', exact: true }).click();
    await dialog().locator('input[placeholder="branch-name"]').fill('from-main');
    await page.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => repo('git branch --show-current') === 'from-main', 'the new branch to be checked out');
    assert.equal(repo('git rev-parse HEAD'), featureHead);
  });

  await step('set an upstream through the branch context menu', async () => {
    await openContextMenu(branchesPanel(), 'from-main');
    await page.getByText('Set upstream...', { exact: true }).click();
    await dialog().getByText('Set Upstream Branch').waitFor({ state: 'visible' });
    await page.locator('input[placeholder="origin/branch-name"]').fill('origin/main');
    await page.getByRole('button', { name: 'Set Upstream', exact: true }).click();
    await waitForGit(() => repo('git rev-parse --abbrev-ref from-main@{upstream}') === 'origin/main', 'the upstream to be set');
  });

  await step('stop tracking the upstream through the branch context menu', async () => {
    await openContextMenu(branchesPanel(), 'from-main');
    await page.getByText('Stop tracking origin/main', { exact: true }).click();
    await waitForGit(() => {
      try {
        repo('git rev-parse --abbrev-ref from-main@{upstream}');
        return false;
      } catch {
        return true;
      }
    }, 'the upstream to be removed');
  });

  // ─── Commit graph context menu ────────────────────────────────────────────────
  await step('cherry-pick a range of commits from the graph context menu', async () => {
    // from-main sits on "feature work"; pick "add tracked" through "smoke commit" from main
    await openContextMenu(commitGraph(), 'add tracked');
    await page.getByText('Cherry-pick Range: Start Here', { exact: true }).click();
    await page.getByText(/Cherry-pick range starts at/).waitFor({ state: 'visible' });
    await openContextMenu(commitGraph(), 'smoke commit');
    await page.getByText(/through This Commit/).click();
    await waitForGit(() => repo('git log --format=%s -3').split('\n').join('|') === 'smoke commit|add tracked|feature work', 'the range to be cherry-picked');
    assert.ok(await exists(path.join(repoPath, 'tracked.txt')));
  });

  await step('check out a commit from the graph; push and pull are refused while detached', async () => {
    await openContextMenu(commitGraph(), 'feature work');
    await page.getByText('Checkout Commit (detached)', { exact: true }).click();
    await waitForGit(() => repo('git branch --show-current') === '', 'detached HEAD state');
    await page.getByText(/^Detached @ /).waitFor({ state: 'visible', timeout: 10000 });

    await pullViaUi();
    await page.getByText(/Cannot pull in a detached HEAD state/).first().waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTitle('Push to remote').click();
    await page.getByText(/Cannot push in a detached HEAD state/).first().waitFor({ state: 'visible', timeout: 15000 });
    await waitUntilIdle();
  });

  await step('create a branch at a commit from the graph context menu', async () => {
    const fromMainHead = repo('git rev-parse from-main');
    await openContextMenu(commitGraph(), 'smoke commit');
    await page.getByText('Create Branch Here...', { exact: true }).click();
    await dialog().getByText('Create Branch at Commit').waitFor({ state: 'visible' });
    await dialog().locator('input[placeholder="branch-name"]').fill('graph-branch');
    await page.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => repo('git branch --show-current') === 'graph-branch', 'the branch to be created and checked out');
    assert.equal(repo('git rev-parse graph-branch'), fromMainHead);
  });

  // ─── Merge strategies ─────────────────────────────────────────────────────────
  await checkoutViaPanel('main');

  await step('fast-forward merge via the Merge dialog', async () => {
    // A branch that is simply ahead of main (created in a temporary worktree)
    repo('git branch ff-candidate main');
    const worktree = path.join(workDir, 'wt-ff');
    repo(`git worktree add -q ${worktree} ff-candidate`);
    await fs.writeFile(path.join(worktree, 'ff.txt'), 'ff\n');
    git(worktree, 'git add -A');
    git(worktree, 'git commit -m "ff candidate"');
    repo(`git worktree remove ${worktree}`);
    const candidate = repo('git rev-parse ff-candidate');
    await branchesPanel().getByText('ff-candidate', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });

    await mergeViaDialog('ff-candidate', /Fast-forward only/);
    await waitForGit(() => repo('git rev-parse HEAD') === candidate, 'the fast-forward');
    assert.equal(repo('git log -1 --format=%s'), 'ff candidate');
  });

  await step('refuse a fast-forward merge of diverged branches', async () => {
    const headBefore = repo('git rev-parse HEAD');
    await mergeViaDialog('feature', /Fast-forward only/);
    await page.getByText(/fast-forward/).first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(repo('git rev-parse HEAD'), headBefore);
  });

  await step('squash merge a branch through the Merge dialog', async () => {
    const head = repo('git rev-parse HEAD');
    await mergeViaDialog('feature', /Squash/);
    await waitForGit(() => repo('git diff --cached --name-only') === 'feature-only.txt', 'squashed changes to be staged');
    assert.equal(repo('git rev-parse HEAD'), head, 'squash must not create a merge commit');
  });

  await step('commit the squashed changes, then recover the previous commit from the reflog', async () => {
    await commitViaUi('squashed feature');
    const squashedHead = repo('git rev-parse HEAD');
    await page.getByTitle('Show where HEAD has been (reflog)').click();
    await dialog().getByText('commit: squashed feature').waitFor({ state: 'visible', timeout: 10000 });
    await dialog().getByTitle(`Create a branch at ${squashedHead.substring(0, 7)}`).first().click();
    await dialog().getByText('Create Branch at Commit').waitFor({ state: 'visible' });
    await dialog().locator('input[placeholder="branch-name"]').fill('recovered');
    await page.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => repo('git rev-parse recovered') === squashedHead, 'the branch to be created at the reflog commit');
    await dialog().getByRole('button', { name: 'Close', exact: true }).first().click();
    await dialog().waitFor({ state: 'hidden', timeout: 10000 });
  });

  await checkoutViaPanel('main');

  await step('soft reset the current branch from the reflog', async () => {
    // Undo just the squash commit: soft reset to the commit it was made on top of
    const beforeSquash = repo('git rev-parse main~1');
    await page.getByTitle('Show where HEAD has been (reflog)').click();
    const reflogRow = dialog().locator('div.group', { hasText: beforeSquash.substring(0, 7) }).first();
    await reflogRow.getByTitle(/Reset the current branch to this commit/).click();
    await dialog().getByText('Reset Branch', { exact: true }).waitFor({ state: 'visible' });
    await dialog().getByRole('button', { name: /Soft Reset/ }).click();
    await waitForGit(() => repo('git rev-parse HEAD') === beforeSquash && repo('git diff --cached --name-only') === 'feature-only.txt', 'the soft reset');
    await dialog().getByRole('button', { name: 'Close', exact: true }).first().click();
    await dialog().waitFor({ state: 'hidden', timeout: 10000 });
    // The squashed changes are staged again on top of the previous commit: re-commit them
    await commitViaUi('re-squashed');
  });

  await step('merge with a merge commit through the Merge dialog', async () => {
    await mergeViaDialog('feature', /Merge commit/);
    await waitForGit(() => repo('git log -1 --format=%s') === "Merge branch 'feature' into main", 'the merge commit');
    assert.equal(repo('git log -1 --format=%P').split(' ').length, 2, 'a merge commit has two parents');
  });

  // ─── Stash ────────────────────────────────────────────────────────────────────
  await step('stash untracked files through the Stash dialog and pop them back', async () => {
    await fs.writeFile(path.join(repoPath, 'untracked.txt'), 'u\n');
    await fs.appendFile(path.join(repoPath, 'tracked.txt'), 'changed\n');
    await page.locator('#tour-commit-panel').getByText('untracked.txt', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTitle('Stash changes').click();
    await dialog().getByText('Stash Changes').waitFor({ state: 'visible' });
    await dialog().locator('#stash-message').fill('smoke stash');
    await dialog().locator('#stash-include-untracked').click();
    await dialog().getByRole('button', { name: 'Stash', exact: true }).click();
    await waitForGit(() => repo('git stash list --format=%gs').includes('smoke stash'), 'the stash to be created');
    assert.ok(!(await exists(path.join(repoPath, 'untracked.txt'))), 'untracked file should be stashed');

    await openContextMenu(branchesPanel(), 'smoke stash', { exact: false });
    await page.getByText('Pop (apply and remove)').click();
    await waitForGit(() => repo('git stash list') === '', 'the stash to be popped');
    assert.ok(await exists(path.join(repoPath, 'untracked.txt')));
    repo('git checkout -- tracked.txt');
    await fs.unlink(path.join(repoPath, 'untracked.txt'));
  });

  await step('stash keeping staged changes, inspect it and apply it to a new branch', async () => {
    await fs.appendFile(path.join(repoPath, 'tracked.txt'), 'kept staged\n');
    await stageAllViaUi('tracked.txt');
    await page.getByTitle('Stash changes').click();
    await dialog().locator('#stash-keep-index').click();
    await dialog().getByRole('button', { name: 'Stash', exact: true }).click();
    await waitForGit(() => repo('git stash list').length > 0, 'the stash to be created');
    assert.equal(repo('git diff --cached --name-only'), 'tracked.txt', 'staged changes must stay in the index');
    repo('git reset --hard -q'); // clean the working tree; the stash keeps its own copy
    await page.waitForTimeout(800);

    const stashRow = branchesPanel().locator('div.group', { hasText: 'WIP on main' }).first();
    await stashRow.getByTitle('Show changes in this stash').click();
    await dialog().getByText('WIP on main').first().waitFor({ state: 'visible' });
    await dialog().getByText('+kept staged').waitFor({ state: 'visible', timeout: 10000 });
    await dialog().getByRole('button', { name: 'Close', exact: true }).first().click();

    await openContextMenu(branchesPanel(), 'WIP on main', { exact: false });
    await page.getByText('Apply to new branch...').click();
    await dialog().getByText('Apply Stash to New Branch').waitFor({ state: 'visible' });
    await dialog().locator('input[placeholder="new-branch-name"]').fill('stash-branch-ui');
    await dialog().getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => repo('git branch --show-current') === 'stash-branch-ui' && repo('git stash list') === '', 'the stash branch to be created');
    assert.match(await fs.readFile(path.join(repoPath, 'tracked.txt'), 'utf8'), /kept staged/);
  });

  await step('apply a stash with its staged changes, then delete it', async () => {
    await checkoutViaPanel('main');
    await fs.appendFile(path.join(repoPath, 'tracked.txt'), 'stashed change\n');
    await stageAllViaUi('tracked.txt');
    await page.getByTitle('Stash changes').click();
    await dialog().getByRole('button', { name: 'Stash', exact: true }).click();
    await waitForGit(() => repo('git stash list').length > 0, 'the stash to be created');

    await openContextMenu(branchesPanel(), 'WIP on main', { exact: false });
    await page.getByText('Apply with staged changes').click();
    await waitForGit(() => repo('git diff --cached --name-only') === 'tracked.txt', 'the stash to be applied with its index');
    assert.notEqual(repo('git stash list'), '', 'apply keeps the stash');

    repo('git reset --hard -q');
    await page.waitForTimeout(800);
    await openContextMenu(branchesPanel(), 'WIP on main', { exact: false });
    await page.getByText('Delete Stash', { exact: true }).click();
    await waitForGit(() => repo('git stash list') === '', 'the stash to be deleted');
  });

  // ─── Tags ──────────────────────────────────────────────────────────────────────
  await step('create an annotated tag and push all tags', async () => {
    await branchesPanel().getByRole('button', { name: 'New', exact: true }).nth(2).click();
    await dialog().getByText('Create New Tag').waitFor({ state: 'visible' });
    await dialog().locator('input[placeholder="v1.0.0"]').fill('v1.0.0-smoke');
    await dialog().locator('textarea').fill('Smoke release');
    await dialog().getByRole('button', { name: 'Create Tag', exact: true }).click();
    await waitForGit(() => repo('git cat-file -t v1.0.0-smoke') === 'tag', 'the annotated tag');
    assert.equal(repo('git tag -l --format="%(contents:subject)" v1.0.0-smoke'), 'Smoke release');
    await page.getByTitle(/Push all local tags/).click();
    await waitForGit(() => git(remotePath, 'git tag -l').includes('v1.0.0-smoke'), 'the tag to be pushed');
  });

  await step('check out a tag (detached HEAD) from the Tags panel', async () => {
    const tagCommit = repo('git rev-parse v1.0.0-smoke^{commit}');
    await branchesPanel().getByTitle('Check out this tag (detached HEAD)').first().click();
    await waitForGit(() => repo('git branch --show-current') === '' && repo('git rev-parse HEAD') === tagCommit, 'the tag to be checked out');
    await page.getByText(/^Detached @ /).waitFor({ state: 'visible', timeout: 10000 });
    await checkoutViaPanel('main');
  });

  // ─── Pull strategies ──────────────────────────────────────────────────────────
  await step('pull fast-forward only through the header button', async () => {
    await setPullStrategy('ff-only');
    const saved = await page.evaluate(async () => await window.electronAPI.getPullStrategy());
    assert.equal(saved.strategy, 'ff-only');
    repo('git push -q -f origin main');
    pushRemoteCommit('remote-ff.txt', 'r\n', 'remote ff');

    await pullViaUi();
    await waitForGit(() => repo('git log -1 --format=%s') === 'remote ff', 'the fast-forward pull');
  });

  await step('refuse a fast-forward only pull when the branches diverged', async () => {
    await fs.writeFile(path.join(repoPath, 'local-diverge.txt'), 'l\n');
    await stageAllViaUi('local-diverge.txt');
    await commitViaUi('local diverge');
    pushRemoteCommit('remote-diverge.txt', 'r\n', 'remote diverge');

    await pullViaUi();
    await page.getByText(/fast-forward/).first().waitFor({ state: 'visible', timeout: 15000 });
    assert.equal(repo('git log -1 --format=%s'), 'local diverge');
    assert.ok(!(await exists(path.join(repoPath, 'remote-diverge.txt'))));
  });

  await step('merge pull through the header button', async () => {
    await setPullStrategy('merge');
    await pullViaUi();
    await page.getByText('Pulled successfully!').first().waitFor({ state: 'visible', timeout: 20000 });
    await waitForGit(() => {
      const parents = repo('git log -1 --format=%P').split(' ');
      return parents.length === 2 && repo('git log --format=%s -4').includes('remote diverge');
    }, 'the merge pull');
    assert.ok(await exists(path.join(repoPath, 'remote-diverge.txt')));
  });

  await step('rebase pull through the header button', async () => {
    await setPullStrategy('rebase');
    await fs.writeFile(path.join(repoPath, 'local-rebase.txt'), 'l\n');
    await stageAllViaUi('local-rebase.txt');
    await commitViaUi('local rebase');
    pushRemoteCommit('remote-rebase.txt', 'r\n', 'remote rebase');

    await pullViaUi();
    await waitForGit(() => repo('git log -1 --format=%s') === 'local rebase' && repo('git rev-list --count origin/main..HEAD') === '2', 'the rebase pull');
    // Both local commits now sit on top of the remote commit, and the earlier merge commit was not replayed
    assert.equal(repo('git rev-list --merges --count origin/main..HEAD'), '0');
    assert.equal(repo('git log --format=%s -3').split('\n')[1], 'local diverge');
    assert.ok(await exists(path.join(repoPath, 'remote-rebase.txt')));
  });

  await step('merge pull with a conflict opens the conflict dialog and can be aborted', async () => {
    await setPullStrategy('merge');
    repo('git push -q -f origin main');
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'local line\n');
    await stageAllViaUi('a.txt');
    await commitViaUi('local conflict');
    pushRemoteCommit('a.txt', `${await fs.readFile(path.join(repoPath, 'a.txt'), 'utf8')}`.replace('local line\n', 'remote line\n'), 'remote conflict');
    const headBefore = repo('git rev-parse HEAD');

    await pullViaUi();
    await dialog().getByText('Merge Conflict Detected').waitFor({ state: 'visible', timeout: 20000 });
    await dialog().getByText('a.txt', { exact: true }).first().waitFor({ state: 'visible' });
    await dialog().getByRole('button', { name: 'Abort Operation' }).click();
    await dialog().waitFor({ state: 'hidden', timeout: 15000 });
    await waitForGit(() => {
      try {
        repo('git rev-parse -q --verify MERGE_HEAD');
        return false;
      } catch {
        return true;
      }
    }, 'the merge to be aborted');
    assert.equal(repo('git status --porcelain'), '');
    assert.equal(repo('git rev-parse HEAD'), headBefore);
  });

  await step('rebase pull with a conflict shows the rebase banner and can be aborted', async () => {
    await setPullStrategy('rebase');
    repo('git push -q -f origin main');
    const base = await fs.readFile(path.join(repoPath, 'a.txt'), 'utf8');
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'local rebase line\n');
    await stageAllViaUi('a.txt');
    await commitViaUi('local rebase conflict');
    pushRemoteCommit('a.txt', `${base}remote rebase line\n`, 'remote rebase conflict');
    const headBefore = repo('git rev-parse HEAD');

    await pullViaUi();
    await page.getByText(/Rebase in progress/).waitFor({ state: 'visible', timeout: 20000 });
    // Conflicted files also bring up the conflict dialog on top of the banner; abort from there
    await dialog().getByText('Merge Conflict Detected').waitFor({ state: 'visible', timeout: 10000 });
    await dialog().getByRole('button', { name: 'Abort Operation' }).click();
    await dialog().waitFor({ state: 'hidden', timeout: 15000 });
    await waitForGit(() => {
      const gitDir = path.resolve(repoPath, repo('git rev-parse --git-dir'));
      return !existsSync(path.join(gitDir, 'rebase-merge')) && !existsSync(path.join(gitDir, 'rebase-apply'));
    }, 'the rebase to be aborted');
    assert.equal(repo('git status --porcelain'), '');
    assert.equal(repo('git rev-parse HEAD'), headBefore);
    await page.getByText(/Rebase in progress/).waitFor({ state: 'hidden', timeout: 10000 });
  });

  assert.deepEqual(consoleErrors, [], 'Renderer emitted console errors');
  console.log(`P0 workflow checks passed. Repository: ${workDir}`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    // Recent app activity and toasts make UI failures much easier to diagnose
    const activity = await page.locator('#tour-activity-log').innerText().catch(() => '');
    if (activity) console.error('Activity log (recent):', activity.split('\n').slice(-14).join('\n'));
    const toasts = await page.locator('[data-sonner-toast]').allInnerTexts().catch(() => []);
    if (toasts.length) console.error('Toasts:', JSON.stringify(toasts));
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  if (devServer) devServer.kill('SIGTERM');
}
