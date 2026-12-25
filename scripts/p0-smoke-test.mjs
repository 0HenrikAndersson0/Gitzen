import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

// Drives the P0 workflows (init, commit options, branches, merge, reflog, stash, tags,
// upstream, pull strategy) through the real renderer UI and checks the resulting git state.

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

const git = (repo, command) => execSync(command, { cwd: repo, stdio: 'pipe' }).toString().trim();

async function serverIsReady() {
  try {
    return (await fetch(devServerUrl)).ok;
  } catch {
    return false;
  }
}

async function ensureDevServer() {
  if (await serverIsReady()) return;
  devServer = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js')], { cwd: root, stdio: 'ignore' });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await serverIsReady()) return;
    await delay(200);
  }
  throw new Error('Vite did not become ready on port 5173');
}

/** Waits until `check` returns true, polling the repository state */
async function waitForGit(check, label, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try {
      if (check()) return;
    } catch {
      // repository is not in the expected state yet
    }
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function createFixtureRepository() {
  workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitzen-p0-'));
  const remoteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitzen-p0-remote-'));
  git(remoteDir, 'git init --bare -b main');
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
  remotePath = remoteDir;
  await fs.writeFile(path.join(seed, 'tracked.txt'), 'tracked\n');
  git(seed, 'git add tracked.txt');
  git(seed, 'git commit -m "add tracked"');
  return seed;
}

async function setSize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('localhost:5173'));
    if (!win) throw new Error('Main window not found');
    win.setSize(size.width, size.height);
  }, { width, height });
  await page.waitForTimeout(400);
}

async function openRepository(repoPath) {
  const result = await page.evaluate(async repo => await window.electronAPI.gitOpen(repo), repoPath);
  assert.ok(result.success, result.error || 'Could not open repository');
  await page.reload();
  await page.waitForSelector('#tour-repo-selector', { state: 'visible', timeout: 30000 });
  await page.locator('#tour-commit-graph').waitFor({ state: 'visible', timeout: 30000 });
}

/** Opens the custom context menu of a row; rows of the current branch contain a disabled button, so dispatch the event directly */
async function openContextMenu(rowText) {
  await page.locator('#tour-branches-panel').getByText(rowText, { exact: true }).first().evaluate(element => {
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 10, clientY: rect.top + rect.height / 2 }));
  });
}

async function step(name, run) {
  process.stdout.write(`- ${name}... `);
  await run();
  process.stdout.write('ok\n');
}

try {
  await fs.mkdir(output, { recursive: true });
  await fs.rm(profile, { recursive: true, force: true });
  await ensureDevServer();
  const repoPath = await createFixtureRepository();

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

  await step('initialize a repository in a new folder', async () => {
    const target = path.join(workDir, 'fresh', 'repo');
    const result = await page.evaluate(async p => await window.electronAPI.gitInit(p, 'main'), target);
    assert.ok(result.success, result.error || 'gitInit failed');
    assert.equal(git(target, 'git symbolic-ref HEAD'), 'refs/heads/main');
  });

  await openRepository(repoPath);
  const ui = page;

  await step('commit with sign-off and a co-author through the Changes panel', async () => {
    await fs.appendFile(path.join(repoPath, 'a.txt'), 'changed\n');
    await ui.locator('#tour-commit-panel').getByText('a.txt', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await ui.locator('#tour-commit-panel').getByRole('button', { name: 'Stage All' }).click();
    await ui.locator('#commit-message').fill('smoke commit');
    await ui.locator('#signoff-commit').check();
    await ui.getByRole('button', { name: 'Author...' }).click();
    await ui.locator('#commit-coauthors').fill('Jane Doe <jane@example.com>');
    await ui.getByRole('button', { name: 'Commit', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git log -1 --format=%s') === 'smoke commit', 'the commit to be created');
    const body = git(repoPath, 'git log -1 --format=%B');
    assert.match(body, /Signed-off-by: Smoke Tester <smoke@example\.com>/);
    assert.match(body, /Co-authored-by: Jane Doe <jane@example\.com>/);
  });

  await step('create a branch from another branch via the New dialog', async () => {
    const featureHead = git(repoPath, 'git rev-parse feature');
    await ui.locator('#tour-branches-panel').getByRole('button', { name: 'New', exact: true }).first().click();
    await ui.getByRole('dialog').getByText('Create New Branch').waitFor({ state: 'visible' });
    await ui.locator('#branch-start-point').click();
    await ui.getByRole('option', { name: 'feature', exact: true }).click();
    await ui.getByRole('dialog').locator('input[placeholder="branch-name"]').fill('from-main');
    await ui.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git branch --show-current') === 'from-main', 'the new branch to be checked out');
    assert.equal(git(repoPath, 'git rev-parse HEAD'), featureHead);
  });

  await step('set an upstream through the branch context menu', async () => {
    await openContextMenu('from-main');
    await ui.getByText('Set upstream...', { exact: true }).click();
    await ui.getByRole('dialog').getByText('Set Upstream Branch').waitFor({ state: 'visible' });
    await ui.locator('input[placeholder="origin/branch-name"]').fill('origin/main');
    await ui.getByRole('button', { name: 'Set Upstream', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git rev-parse --abbrev-ref from-main@{upstream}') === 'origin/main', 'the upstream to be set');
  });

  await step('squash merge a branch through the Merge dialog', async () => {
    // Squash merge is only meaningful when the source is not already contained in HEAD
    await ui.locator('#tour-branches-panel').getByText('main', { exact: true }).first().click();
    await waitForGit(() => git(repoPath, 'git branch --show-current') === 'main', 'the switch to main');
    const head = git(repoPath, 'git rev-parse HEAD');
    await openContextMenu('feature');
    await ui.getByText('Merge into current branch...', { exact: true }).click();
    await ui.getByText('Merge into', { exact: false }).waitFor({ state: 'visible' });
    await ui.getByRole('button', { name: /Squash/ }).click();
    await ui.getByRole('button', { name: 'Merge', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git diff --cached --name-only') === 'feature-only.txt', 'squashed changes to be staged');
    assert.equal(git(repoPath, 'git rev-parse HEAD'), head, 'squash must not create a merge commit');
  });

  await step('commit the squashed changes, then recover the previous commit from the reflog', async () => {
    await ui.locator('#commit-message').fill('squashed feature');
    await ui.getByRole('button', { name: 'Commit', exact: true }).click();
    const squashedHead = git(repoPath, 'git rev-parse HEAD');
    await waitForGit(() => git(repoPath, 'git log -1 --format=%s') === 'squashed feature', 'the squash commit');
    await ui.getByTitle('Show where HEAD has been (reflog)').click();
    const reflog = ui.getByRole('dialog');
    await reflog.getByText('Reflog', { exact: true }).waitFor({ state: 'visible' });
    await reflog.getByText('commit: squashed feature').waitFor({ state: 'visible', timeout: 10000 });
    await reflog.getByTitle(`Create a branch at ${squashedHead.substring(0, 7)}`).first().click();
    await ui.getByRole('dialog').getByText('Create Branch at Commit').waitFor({ state: 'visible' });
    await ui.locator('input[placeholder="branch-name"]').fill('recovered');
    await ui.getByRole('button', { name: 'Create Branch', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git rev-parse recovered') === squashedHead, 'the branch to be created at the reflog commit');
    await ui.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click();
    await ui.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
  });

  await step('check out a commit in detached HEAD and label it in the header', async () => {
    await ui.getByTitle('Show where HEAD has been (reflog)').click();
    const reflog = ui.getByRole('dialog');
    await reflog.getByTitle(/Check out .* \(detached HEAD\)/).first().click();
    await waitForGit(() => git(repoPath, 'git status --porcelain').length === 0 && git(repoPath, 'git branch --show-current') === '', 'detached HEAD state');
    await ui.getByText(/^Detached @ /).waitFor({ state: 'visible', timeout: 10000 });
    await ui.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).first().click();
    await ui.getByRole('dialog').waitFor({ state: 'hidden', timeout: 10000 });
    // Back on a branch for the remaining steps
    await ui.locator('#tour-branches-panel').getByText('from-main', { exact: true }).click();
    await waitForGit(() => git(repoPath, 'git branch --show-current') === 'from-main', 'the branch switch');
  });

  await step('stash untracked files through the Stash dialog and pop them back', async () => {
    await fs.writeFile(path.join(repoPath, 'untracked.txt'), 'u\n');
    await fs.appendFile(path.join(repoPath, 'tracked.txt'), 'changed\n');
    await ui.locator('#tour-commit-panel').getByText('untracked.txt', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await ui.getByTitle('Stash changes').click();
    const stashDialog = ui.getByRole('dialog');
    await stashDialog.getByText('Stash Changes').waitFor({ state: 'visible' });
    await stashDialog.locator('#stash-message').fill('smoke stash');
    await stashDialog.locator('#stash-include-untracked').click();
    await stashDialog.getByRole('button', { name: 'Stash', exact: true }).click();
    await waitForGit(() => {
      try {
        return git(repoPath, 'git stash list --format=%gs').split('\n')[0].includes('smoke stash');
      } catch {
        return false;
      }
    }, 'the stash to be created');
    await assert.rejects(fs.access(path.join(repoPath, 'untracked.txt')), 'untracked file should be stashed');

    const stashRow = ui.locator('#tour-branches-panel').getByText('smoke stash', { exact: false }).first();
    await stashRow.click({ button: 'right' });
    await ui.getByText('Pop (apply and remove)').click();
    await waitForGit(() => git(repoPath, 'git stash list') === '', 'the stash to be popped');
    await fs.access(path.join(repoPath, 'untracked.txt'));
  });

  await step('create an annotated tag and push all tags', async () => {
    await ui.locator('#tour-branches-panel').getByRole('button', { name: 'New', exact: true }).nth(2).click();
    const tagDialog = ui.getByRole('dialog');
    await tagDialog.getByText('Create New Tag').waitFor({ state: 'visible' });
    await tagDialog.locator('input[placeholder="v1.0.0"]').fill('v1.0.0-smoke');
    await tagDialog.locator('textarea').fill('Smoke release');
    await tagDialog.getByRole('button', { name: 'Create Tag', exact: true }).click();
    await waitForGit(() => git(repoPath, 'git cat-file -t v1.0.0-smoke') === 'tag', 'the annotated tag');
    assert.equal(git(repoPath, 'git tag -l --format="%(contents:subject)" v1.0.0-smoke'), 'Smoke release');
    await ui.getByTitle(/Push all local tags/).click();
    await waitForGit(() => git(remotePath, 'git tag -l').includes('v1.0.0-smoke'), 'the tag to be pushed');
  });

  await step('save the pull strategy in Settings', async () => {
    await ui.locator('#tour-settings').click();
    const settings = ui.getByRole('dialog');
    await settings.locator('#pullStrategy').waitFor({ state: 'visible' });
    await settings.locator('#pullStrategy').selectOption('rebase');
    await settings.getByRole('button', { name: 'Save', exact: true }).click();
    await settings.waitFor({ state: 'hidden', timeout: 15000 });
    const strategy = await page.evaluate(async () => await window.electronAPI.getPullStrategy());
    assert.equal(strategy.strategy, 'rebase');
  });

  assert.deepEqual(consoleErrors, [], 'Renderer emitted console errors');
  console.log(`P0 workflow checks passed. Repository: ${workDir}`);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  if (devServer) devServer.kill('SIGTERM');
}
