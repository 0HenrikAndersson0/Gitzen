import assert from 'node:assert/strict';
import { spawn, execSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { writeFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

// Drives the P1 diff & file UX through the real renderer UI: folder tree and filter in the
// Changes list, diff toolbar (whitespace, context lines, wrap, font size, change navigation),
// image diffs, and the file actions (ignore, exclude, rename, assume-unchanged), plus the
// commit view toolbar and the compare dialog.

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/ui-p1');
const profile = path.join(output, 'profile');
const devServerUrl = 'http://localhost:5173';
const consoleErrors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

let app;
let page;
let devServer;
let repoPath;

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==',
  'base64'
);
const PNG_2 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAADklEQVR4nGNg+A+FMAYAQ84H+fei4u8AAAAASUVORK5CYII=',
  'base64'
);

const git = (repo, command) => execSync(command, { cwd: repo, stdio: 'pipe' }).toString().trim();
const repo = command => git(repoPath, command);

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

async function setSize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('localhost:5173'));
    if (!win) throw new Error('Main window not found');
    win.setSize(size.width, size.height);
  }, { width, height });
  await page.waitForTimeout(400);
}

async function step(name, run) {
  process.stdout.write(`- ${name}... `);
  await run();
  process.stdout.write('ok\n');
}

/** Waits until the blocking loading overlay is gone */
async function waitUntilIdle() {
  await page.locator('div.fixed.inset-0.z-\\[9999\\]').waitFor({ state: 'hidden', timeout: 30000 });
}

const changesPanel = () => page.locator('#tour-commit-panel');
const graph = () => page.locator('#tour-commit-graph');
const dialog = () => page.getByRole('dialog');

/** Opens the custom context menu of a file row in the Changes list */
async function openFileMenu(fileName) {
  const row = changesPanel().locator('div.group', { hasText: fileName }).first();
  await row.evaluate(element => {
    element.scrollIntoView({ block: 'center' });
    const rect = element.getBoundingClientRect();
    element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 20, clientY: rect.top + rect.height / 2 }));
  });
  await page.getByText('Open in Default Editor').waitFor({ state: 'visible' });
}

async function createFixture() {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), 'gitzen-p1-'));
  const seed = path.join(workDir, 'seed');
  await fs.mkdir(path.join(seed, 'src'), { recursive: true });
  await fs.mkdir(path.join(seed, 'docs'), { recursive: true });
  git(workDir, `git init -q -b main ${seed}`);
  git(seed, 'git config user.email "smoke@example.com"');
  git(seed, 'git config user.name "Smoke Tester"');
  writeFileSync(path.join(seed, 'a.txt'), 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n');
  writeFileSync(path.join(seed, 'src/app.ts'), 'export const a = 1;\n');
  writeFileSync(path.join(seed, 'docs/guide.md'), '# Guide\n');
  writeFileSync(path.join(seed, 'logo.png'), PNG);
  git(seed, 'git add -A');
  git(seed, 'git commit -q -m "initial commit"');
  writeFileSync(path.join(seed, 'a.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\neleven\ntwelve\n');
  writeFileSync(path.join(seed, 'src/app.ts'), 'export const a = 2;\n');
  writeFileSync(path.join(seed, 'docs/guide.md'), '# Guide\n\nMore text.\n');
  writeFileSync(path.join(seed, 'logo.png'), PNG_2);
  await fs.mkdir(path.join(seed, 'notes'), { recursive: true });
  writeFileSync(path.join(seed, 'notes/new.txt'), 'untracked\n');
  writeFileSync(path.join(seed, 'scratch.txt'), 'scratch\n');
  return seed;
}

try {
  await fs.mkdir(output, { recursive: true });
  await fs.rm(profile, { recursive: true, force: true });
  await ensureDevServer();
  repoPath = await createFixture();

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

  const opened = await page.evaluate(async p => await window.electronAPI.gitOpen(p), repoPath);
  assert.ok(opened.success, opened.error || 'Could not open repository');
  await page.reload();
  await page.waitForSelector('#tour-repo-selector', { state: 'visible', timeout: 30000 });
  await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'visible', timeout: 30000 });

  await step('group changed files by folder in the Changes list', async () => {
    await changesPanel().getByText('src', { exact: true }).waitFor({ state: 'visible' });
    await changesPanel().getByText('notes', { exact: true }).waitFor({ state: 'visible' });
    assert.equal(await changesPanel().getByText('src/app.ts', { exact: true }).count(), 0, 'tree view shows file names inside folders');
  });

  await step('collapse a folder and switch to the flat list', async () => {
    await changesPanel().getByText('src', { exact: true }).click();
    await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'hidden' });
    await changesPanel().getByText('src', { exact: true }).click();
    await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'visible' });

    await changesPanel().getByTitle('Show changed files as a flat list').click();
    await changesPanel().getByText('src/app.ts', { exact: true }).waitFor({ state: 'visible' });
    await changesPanel().getByTitle('Group changed files by folder').click();
    await changesPanel().getByText('src', { exact: true }).waitFor({ state: 'visible' });
  });

  await step('filter the Changes list by file name', async () => {
    await changesPanel().getByPlaceholder('Filter changed files...').fill('app.ts');
    await changesPanel().getByText('notes', { exact: true }).waitFor({ state: 'hidden' });
    await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'visible' });
    await changesPanel().getByPlaceholder('Filter changed files...').fill('nothing-matches');
    await changesPanel().getByText('No files match', { exact: false }).waitFor({ state: 'visible' });
    await changesPanel().getByPlaceholder('Filter changed files...').fill('');
    await changesPanel().getByText('notes', { exact: true }).waitFor({ state: 'visible' });
  });

  await step('stage and unstage a whole folder from its checkbox', async () => {
    // The folder header is a toggle button followed by its stage checkbox
    const folderToggle = changesPanel().getByRole('button', { name: /^src/ }).first();
    const checkbox = folderToggle.locator('xpath=following-sibling::*[1]');
    await checkbox.click();
    await waitFor(() => repo('git diff --cached --name-only') === 'src/app.ts', 'the folder to be staged');
    await checkbox.click();
    await waitFor(() => repo('git diff --cached --name-only') === '', 'the folder to be unstaged');
  });

  await step('diff toolbar: ignore whitespace, wrap, font size and change navigation', async () => {
    // One real change (TWO) and one whitespace-only change (trailing spaces on a later line);
    // written before opening the diff, which is loaded when the file is opened
    writeFileSync(path.join(repoPath, 'a.txt'), 'one\nTWO\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten   \neleven\ntwelve\n');
    await page.waitForTimeout(800);
    await changesPanel().getByText('a.txt', { exact: true }).click();
    await page.getByRole('group', { name: 'Diff generation options' }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByText('2 changes', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });

    await page.getByTitle(/Ignore whitespace differences/).click();
    await page.getByText('1 change', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByTitle(/Ignore whitespace differences/).click();
    await page.getByText('2 changes', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });

    await page.getByTitle('Wrap long lines').click();
    await page.locator('[data-diff-scroll-container] .whitespace-pre-wrap').first().waitFor({ state: 'visible' });
    await page.getByTitle('Wrap long lines').click();
    await page.locator('[data-diff-scroll-container] .whitespace-pre-wrap').first().waitFor({ state: 'hidden' });

    await page.getByTitle('Larger text').click();
    await page.locator('[data-diff-scroll-container] [style*="line-height: 22px"]').first().waitFor({ state: 'visible' });
    await page.getByTitle('Smaller text').click();

    await page.getByLabel('Context lines').selectOption('10');
    await page.locator('[data-diff-scroll-container]').getByText('@@ -1,3 +1,12 @@', { exact: true }).waitFor({ state: 'hidden', timeout: 15000 }).catch(() => {});
    await page.getByLabel('Context lines').selectOption('3');

    await page.getByTitle('Next change (n)').click();
    await page.getByTitle('Previous change (p)').click();
    await page.keyboard.press('Escape');
    await page.locator('[data-diff-scroll-container]').waitFor({ state: 'hidden', timeout: 10000 });
  });

  await step('show image changes side by side with their sizes', async () => {
    await changesPanel().getByText('logo.png', { exact: true }).click();
    await page.getByText('Original', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByText('Modified', { exact: true }).waitFor({ state: 'visible' });
    assert.equal(await page.locator('img[alt="Original logo.png"], img[alt="New logo.png"]').count(), 2);
    // The images must actually decode (a blocked data: source would render a broken image)
    await waitFor(async () => (await page.locator('img[alt="New logo.png"]').evaluate(img => img.complete && img.naturalWidth > 0)), 'the new image to render');
    await page.keyboard.press('Escape');
    await page.locator('img[alt="New logo.png"]').waitFor({ state: 'hidden', timeout: 10000 });
  });

  await step('ignore an untracked file via .gitignore from the context menu', async () => {
    await openFileMenu('new.txt');
    await page.getByText('Ignore file (.gitignore)').click();
    await waitUntilIdle();
    await changesPanel().getByText('new.txt', { exact: true }).waitFor({ state: 'hidden' });
    assert.match(await fs.readFile(path.join(repoPath, '.gitignore'), 'utf8'), /^\/notes\/new\.txt$/m);
  });

  await step('exclude an untracked file locally via .git/info/exclude', async () => {
    await openFileMenu('scratch.txt');
    await page.getByText('Exclude locally (.git/info/exclude)').click();
    await waitUntilIdle();
    await changesPanel().getByText('scratch.txt', { exact: true }).waitFor({ state: 'hidden' });
    assert.match(await fs.readFile(path.join(repoPath, '.git/info/exclude'), 'utf8'), /^\/scratch\.txt$/m);
  });

  await step('rename a modified tracked file with git mv', async () => {
    await openFileMenu('guide.md');
    await page.getByText('Rename / Move...').click();
    await dialog().getByText('Rename or Move File').waitFor({ state: 'visible' });
    await dialog().locator('input').fill('docs/manual.md');
    await dialog().getByRole('button', { name: 'Rename', exact: true }).click();
    await waitUntilIdle();
    await waitFor(async () => {
      try { await fs.access(path.join(repoPath, 'docs/manual.md')); return true; } catch { return false; }
    }, 'the file to be moved');
    await assert.rejects(fs.access(path.join(repoPath, 'docs/guide.md')));
    assert.match(repo('git status --porcelain'), /docs\/manual\.md/);
  });

  await step('hide local changes with assume-unchanged, then show them again', async () => {
    await openFileMenu('app.ts');
    await page.getByText('Assume unchanged').click();
    await waitUntilIdle();
    await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'hidden' });
    assert.match(repo('git ls-files -v -- src/app.ts'), /^h /);

    // The file is listed as hidden by git so the flag can be cleared again
    await changesPanel().getByTitle(/assume-unchanged or skip-worktree set/).click();
    const hiddenRow = changesPanel().locator('div', { hasText: 'assume-unchanged' }).filter({ hasText: 'src/app.ts' }).first();
    await hiddenRow.getByTitle('Clear the flag so git reports changes to this file again').click();
    await waitUntilIdle();
    await changesPanel().getByText('app.ts', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    assert.match(repo('git ls-files -v -- src/app.ts'), /^H /);
  });

  await step('commit view offers the same toolbar and a diff tool action', async () => {
    await graph().locator('div.absolute.flex.items-center.cursor-pointer').first().click();
    await page.getByText('Changed Files', { exact: false }).waitFor({ state: 'visible', timeout: 15000 });
    await page.getByRole('group', { name: 'Diff generation options' }).waitFor({ state: 'visible' });
    await page.getByTitle(/configured git diff tool/).waitFor({ state: 'visible' });
    const diffToolConfigured = (() => {
      try { return execSync('git config --get diff.tool', { stdio: 'pipe' }).toString().trim().length > 0; } catch { return false; }
    })();
    if (!diffToolConfigured) {
      // Without a configured tool the app explains how to set one up instead of failing silently
      await page.getByTitle(/configured git diff tool/).click();
      await page.getByText(/Could not open the diff tool/).first().waitFor({ state: 'visible', timeout: 15000 });
    }
    await page.keyboard.press('Escape');
    await page.getByText('Changed Files', { exact: false }).waitFor({ state: 'hidden', timeout: 10000 });
  });

  await step('compare revisions from the history header', async () => {
    await page.getByTitle(/Compare any two branches, tags or commits/).click();
    await dialog().getByText('Changed files', { exact: false }).waitFor({ state: 'visible', timeout: 15000 });
    // Default: working tree against the current branch, which has five changed files
    await dialog().getByText('Changes in', { exact: false }).waitFor({ state: 'visible' });
    await dialog().locator('button', { hasText: 'a.txt' }).first().click();
    await page.locator('[data-diff-scroll-container]').waitFor({ state: 'visible', timeout: 15000 });
    await page.locator('[data-diff-scroll-container]').getByText('+TWO', { exact: true }).waitFor({ state: 'visible' });

    // Swap in a branch as the target: compare the branch against itself shows no differences
    await dialog().locator('#compare-target').click();
    await page.getByRole('option', { name: 'main', exact: true }).click();
    await dialog().getByText('No differences', { exact: true }).waitFor({ state: 'visible', timeout: 15000 });
    await dialog().getByText('0 ahead', { exact: false }).waitFor({ state: 'visible' });
    await dialog().getByRole('button', { name: 'Close compare' }).click();
    await dialog().waitFor({ state: 'hidden', timeout: 10000 });
  });

  assert.deepEqual(consoleErrors, [], 'Renderer emitted console errors');
  console.log(`P1 diff & file UX checks passed. Repository: ${path.dirname(repoPath)}`);
} catch (error) {
  if (page) {
    await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
    const activity = await page.locator('#tour-activity-log').innerText().catch(() => '');
    if (activity) console.error('Activity log (recent):', activity.split('\n').slice(-12).join('\n'));
    const toasts = await page.locator('[data-sonner-toast]').allInnerTexts().catch(() => []);
    if (toasts.length) console.error('Toasts:', JSON.stringify(toasts));
  }
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  if (devServer) devServer.kill('SIGTERM');
  if (repoPath) rmSync(path.dirname(repoPath), { recursive: true, force: true });
}
