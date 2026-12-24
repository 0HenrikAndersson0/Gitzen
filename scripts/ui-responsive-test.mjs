import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import { _electron as electron } from 'playwright-core';

const require = createRequire(import.meta.url);
const electronExecutable = require('electron');
const root = path.resolve(import.meta.dirname, '..');
const output = path.join(root, 'test-results/ui-responsive');
const profile = path.join(output, 'profile');
const sampleName = 'ui-responsive-test.txt';
const samplePath = path.join(root, sampleName);
const devServerUrl = 'http://localhost:5173';
const sizes = [
  [1440, 900],
  [1280, 720],
  [1200, 800],
  [1024, 768],
  [800, 600],
  [640, 480],
  [480, 700],
];

let app;
let page;
let devServer;
let createdSample = false;
const consoleErrors = [];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

async function serverIsReady() {
  try {
    const response = await fetch(devServerUrl);
    return response.ok;
  } catch {
    return false;
  }
}

async function ensureDevServer() {
  if (await serverIsReady()) return;
  devServer = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js')], {
    cwd: root,
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await serverIsReady()) return;
    await delay(200);
  }
  throw new Error('Vite did not become ready on port 5173');
}

async function setSize(width, height) {
  await app.evaluate(({ BrowserWindow }, size) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('localhost:5173'));
    if (!win) throw new Error('Main window not found');
    win.setSize(size.width, size.height);
  }, { width, height });
  await page.waitForTimeout(400);
}

async function screenshot(name) {
  await page.screenshot({ path: path.join(output, `${name}.png`) });
}

async function expectNoPageOverflow(label) {
  const dimensions = await page.evaluate(() => ({
    viewport: innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  assert.ok(
    dimensions.document <= dimensions.viewport,
    `${label}: document width ${dimensions.document}px exceeds viewport ${dimensions.viewport}px`,
  );
}

async function expectHeaderInsideViewport(label) {
  const outside = await page.evaluate(() => {
    return [...document.querySelectorAll('#tour-repo-header button')]
      .filter(element => {
        const style = getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
      })
      .map(element => {
        const rect = element.getBoundingClientRect();
        return { title: element.title || element.textContent?.trim(), left: rect.left, right: rect.right };
      })
      .filter(rect => rect.left < -1 || rect.right > innerWidth + 1);
  });
  assert.deepEqual(outside, [], `${label}: header controls extend outside the viewport`);
}

async function expectCommitControlsDoNotOverlap(label) {
  const commit = page.getByRole('button', { name: 'Commit', exact: true });
  const activity = page.locator('#tour-activity-log');
  const commitRect = await commit.boundingBox();
  const activityRect = await activity.boundingBox();
  assert.ok(commitRect && activityRect, `${label}: commit controls or Activity Log are missing`);
  assert.ok(
    commitRect.y + commitRect.height <= activityRect.y + 1,
    `${label}: commit controls overlap Activity Log`,
  );
}

try {
  await fs.mkdir(output, { recursive: true });
  await fs.rm(profile, { recursive: true, force: true });
  await fs.writeFile(samplePath, 'Responsive UI test fixture.\nThis line deliberately contains enough text to require horizontal scrolling at narrow sizes.\n', { flag: 'wx' });
  createdSample = true;
  await ensureDevServer();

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
  await page.waitForTimeout(700);

  const skipTour = page.getByRole('button', { name: 'Skip Tour' });
  if (await skipTour.isVisible().catch(() => false)) await skipTour.click();

  const openResult = await page.evaluate(async repoPath => await window.electronAPI.gitOpen(repoPath), root);
  assert.ok(openResult.success, openResult.error || 'Could not open repository');
  await page.reload();
  await setSize(1440, 900);
  await page.waitForSelector('#tour-repo-selector', { state: 'visible', timeout: 30000 });
  await page.getByText(sampleName, { exact: true }).waitFor({ state: 'visible', timeout: 30000 });

  for (const [width, height] of sizes) {
    const label = `${width}x${height}`;
    await setSize(width, height);
    await expectNoPageOverflow(label);
    await expectHeaderInsideViewport(label);
    const graph = await page.locator('#tour-commit-graph').boundingBox();
    assert.ok(graph && graph.width >= 320, `${label}: commit history is narrower than 320px`);

    if (width < 1280) {
      await page.locator('#compact-panel-branches').click();
      const branches = await page.locator('#tour-branches-panel').boundingBox();
      assert.ok(branches && branches.width >= 320, `${label}: compact Branches panel is not usable`);
      await page.locator('#compact-panel-changes').click();
      await page.getByText(sampleName, { exact: true }).waitFor({ state: 'visible' });
      await expectCommitControlsDoNotOverlap(`${label} compact Changes`);
      await screenshot(`changes-${label}`);
      await page.locator('#compact-panel-history').click();
    } else {
      await page.getByText(sampleName, { exact: true }).waitFor({ state: 'visible' });
      await expectCommitControlsDoNotOverlap(`${label} Changes`);
    }
    await screenshot(`repository-${label}`);
  }

  await setSize(800, 600);
  const moreButton = page.getByRole('button', { name: 'More repository actions' });
  await moreButton.click();
  await page.getByRole('button', { name: 'Push', exact: true }).waitFor({ state: 'visible' });
  await screenshot('repository-actions-800x600');
  await moreButton.click();

  await setSize(1440, 900);
  await page.locator('#tour-commit-graph div.absolute.flex.items-center.cursor-pointer').first().click();
  const commitOverlay = page.locator('.fixed.inset-0.z-50').last();
  await commitOverlay.locator('h3').filter({ hasText: 'Changed Files' }).waitFor({ state: 'visible', timeout: 15000 });
  for (const [width, height] of [[800, 600], [640, 480]]) {
    await setSize(width, height);
    await expectNoPageOverflow(`commit details ${width}x${height}`);
    const header = await commitOverlay.locator(':scope > div > div').first().boundingBox();
    const changedFiles = await commitOverlay.locator('h3').filter({ hasText: 'Changed Files' }).boundingBox();
    assert.ok(header && changedFiles, `${width}x${height}: commit header or Changed Files is missing`);
    assert.ok(header.height <= height * 0.45, `${width}x${height}: commit header is too tall`);
    assert.ok(changedFiles.y >= 0 && changedFiles.y < height, `${width}x${height}: Changed Files is not reachable`);
    await screenshot(`commit-details-${width}x${height}`);
  }
  await page.keyboard.press('Escape');

  await setSize(1440, 900);
  await page.getByTitle('Toggle Agent Sessions').click();
  await page.getByRole('button', { name: 'Start Code Review' }).waitFor({ state: 'visible' });
  for (const [width, height] of [[640, 600], [480, 700]]) {
    await setSize(width, height);
    for (const name of ['Start Code Review', 'Start Agent', 'Restart Session']) {
      const locator = name === 'Restart Session' ? page.getByTitle(name) : page.getByRole('button', { name });
      const rect = await locator.boundingBox();
      assert.ok(rect && rect.x >= 0 && rect.x + rect.width <= width, `${width}x${height}: ${name} is outside the viewport`);
    }
    const titleRect = await page.getByText('Agent Session', { exact: true }).boundingBox();
    const reviewRect = await page.getByRole('button', { name: 'Start Code Review' }).boundingBox();
    assert.ok(titleRect && reviewRect, `${width}x${height}: Agent title or review action is missing`);
    assert.ok(
      titleRect.x + titleRect.width <= reviewRect.x + 1 || titleRect.y + titleRect.height <= reviewRect.y + 1,
      `${width}x${height}: Agent title overlaps its actions`,
    );
    await expectNoPageOverflow(`agent ${width}x${height}`);
    await screenshot(`agent-${width}x${height}`);
  }

  await page.locator('#tour-settings').click();
  await page.getByRole('dialog').waitFor({ state: 'visible' });
  await expectNoPageOverflow('settings 480x700');
  await page.getByRole('button', { name: 'Save', exact: true }).waitFor({ state: 'visible' });
  await screenshot('settings-480x700');
  await page.keyboard.press('Escape');

  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows().find(window => window.webContents.getURL().includes('localhost:5173'));
    win?.webContents.send('menu:show-shortcuts');
  });
  await page.getByRole('dialog').waitFor({ state: 'visible' });
  await expectNoPageOverflow('shortcuts 480x700');
  await page.getByText('Open keyboard shortcuts', { exact: true }).waitFor({ state: 'visible' });
  await screenshot('shortcuts-480x700');
  await page.keyboard.press('Escape');

  assert.deepEqual(consoleErrors, [], 'Renderer emitted console errors');
  console.log(`Responsive UI checks passed at ${sizes.length} window sizes. Screenshots: ${path.relative(root, output)}`);
} catch (error) {
  if (page) await page.screenshot({ path: path.join(output, 'failure.png') }).catch(() => {});
  console.error(error);
  process.exitCode = 1;
} finally {
  if (app) await app.close().catch(() => {});
  if (devServer) devServer.kill('SIGTERM');
  if (createdSample) await fs.unlink(samplePath).catch(() => {});
}
