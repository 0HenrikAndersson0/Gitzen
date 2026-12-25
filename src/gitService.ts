import { exec, execSync, execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { shell, app } from 'electron';
import * as settingsService from './settingsService';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

let currentRepoPath: string | null = null;
let currentAbortController: AbortController | null = null;

export function parseGitError(error: any): { message: string; type?: string } {
  const message = error.message || error.stderr || String(error);

  if (
    message.includes('Authentication failed') ||
    message.includes('could not read Username') ||
    message.includes('could not read Password') ||
    message.includes('Permission denied') ||
    message.includes('401') ||
    message.includes('403') ||
    message.includes('Unauthorized')
  ) {
    return { message, type: 'NetworkAuthError' };
  }

  if (
    message.includes('conflict') ||
    message.includes('MERGE_HEAD exists') ||
    message.includes('Automatic merge failed') ||
    message.includes('resolve all conflicts')
  ) {
    return { message, type: 'MergeConflictError' };
  }

  if (message.includes('detached HEAD')) {
    return { message, type: 'DetachedHeadError' };
  }

  if (message.includes("'flow' is not a git command")) {
    return { 
      message: "Git Flow is not installed on your system. Please install it to use this feature. (e.g. 'brew install git-flow' on macOS or 'apt-get install git-flow' on Linux)", 
      type: 'CommandNotFoundError' 
    };
  }

  return { message };
}



export function cancelCurrentOperation(): { success: boolean } {
  if (currentAbortController) {
    currentAbortController.abort();
    currentAbortController = null;
    return { success: true };
  }
  return { success: false };
}

function startOperation(): AbortSignal {
  // If there's an existing operation, we don't automatically cancel it here
  // because multiple non-conflicting operations might be running (though rare)
  // but for "main" operations, the UI should manage this.
  const controller = new AbortController();
  currentAbortController = controller;
  return controller.signal;
}

export interface ConflictedFile {
  path: string;
  type: 'both-modified' | 'deleted-by-us' | 'deleted-by-them' | 'both-added' | 'both-deleted' | 'added-by-us' | 'added-by-them' | 'unknown';
}

function getAuthEnv(remoteUrl?: string): NodeJS.ProcessEnv {
  return {
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C'
  };
}

/**
 * Detects an operation that stopped on conflicts (merge / rebase / cherry-pick)
 * by looking at the state files git leaves in the repository.
 */
function getStoppedOperationType(): 'MergeConflictError' | 'RebaseConflictError' | 'CherryPickConflictError' | undefined {
  if (!currentRepoPath) return undefined;
  const gitDir = path.join(currentRepoPath, '.git');
  if (fs.existsSync(path.join(gitDir, 'rebase-merge')) || fs.existsSync(path.join(gitDir, 'rebase-apply'))) {
    return 'RebaseConflictError';
  }
  if (fs.existsSync(path.join(gitDir, 'CHERRY_PICK_HEAD'))) {
    return 'CherryPickConflictError';
  }
  if (fs.existsSync(path.join(gitDir, 'MERGE_HEAD'))) {
    return 'MergeConflictError';
  }
  return undefined;
}

export function initializeGitService() {
  // No initialization needed for git service
}

export interface GitOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  maxBuffer?: number;
  onProgress?: (progress: string) => void;
  signal?: AbortSignal;
}

interface GitExecResult {
  stdout: string;
  stderr: string;
}

/**
 * Core function to run git commands using spawn for better performance and streaming support.
 * Replaces runGitExecFile and runGitCommand internal implementations.
 */
async function runGitSpawn(args: string[], options: GitOptions = {}): Promise<GitExecResult> {
  const repoPath = options.cwd || currentRepoPath;
  if (!repoPath && !args.includes('clone') && !args.includes('config')) {
    throw new Error('No repository open');
  }

  const cmdStr = `git ${args.join(' ')}`;
  const maskedCmd = cmdStr.replace(/:\/\/[^:]+:([^@]+)@/, '://***:***@');
  console.log(`[GIT] ${maskedCmd}`);

  return new Promise((resolve, reject) => {
    if (options.signal?.aborted) {
      return reject(new Error('Operation aborted'));
    }

    const child = spawn('git', args, {
      cwd: repoPath || undefined,
      env: {
        ...fixPath(),
        GIT_TERMINAL_PROMPT: '0',
        LC_ALL: 'C',
        ...options.env
      },
      // Node.js v15.1.0+ supports signal in options
      signal: options.signal,
    });

    let stdout = '';
    let stderr = '';
    const maxBuffer = options.maxBuffer || 10 * 1024 * 1024; // 10MB default

    child.stdout.on('data', (data) => {
      stdout += data.toString();
      if (stdout.length > maxBuffer) {
        child.kill();
        reject(new Error('stdout maxBuffer exceeded'));
      }
    });

    child.stderr.on('data', (data) => {
      const dataStr = data.toString();
      stderr += dataStr;
      
      // Basic progress parsing (can be expanded)
      if (options.onProgress && (dataStr.includes('%') || dataStr.includes('Receiving') || dataStr.includes('Resolving') || dataStr.includes('remote: '))) {
        options.onProgress(dataStr.trim());
      }
      
      if (stderr.length > maxBuffer) {
        child.kill();
        reject(new Error('stderr maxBuffer exceeded'));
      }
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stdout, stderr });
      } else if (code === null && options.signal?.aborted) {
        // Process was killed by the signal
        reject(new Error('Operation aborted'));
      } else {
        const error = new Error(`Git command failed with code ${code}: ${stderr || stdout}`);
        (error as any).stdout = stdout;
        (error as any).stderr = stderr;
        (error as any).code = code;
        reject(error);
      }
    });

    child.on('error', (err) => {
      if (err.name === 'AbortError') {
        reject(new Error('Operation aborted'));
      } else {
        reject(err);
      }
    });

    if (options.signal) {
      options.signal.addEventListener('abort', () => {
        // Ensure the process is killed even if signal doesn't do it automatically
        child.kill();
      }, { once: true });
    }
  });
}

async function runGitExecFile(args: string[], options: GitOptions = {}): Promise<GitExecResult> {
  return runGitSpawn(args, options);
}

async function runGitCommand(command: string, cwd?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal, onProgress?: (p: string) => void): Promise<{ stdout: string; stderr: string }> {
  // Split command string into args, handling quotes simply for now
  // For complex commands, we should ideally use runGitExecFile with an array
  const args = command.match(/(?:[^\s"]+|"[^"]*")+/g)?.map(arg => arg.replace(/"/g, '')) || [];
  return runGitSpawn(args, { cwd, env, signal, onProgress });
}

export async function cloneRepository(url: string, localPath: string, onProgress?: (p: string) => void): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    const dir = path.dirname(localPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }

    const env = getAuthEnv(url);

    await runGitExecFile([
      'clone', url, localPath
    ], {
      maxBuffer: 10 * 1024 * 1024,
      env: {
        ...env
      },
      signal,
      onProgress
    });

    currentRepoPath = localPath;
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function initRepository(repoPath: string, initialBranch?: string): Promise<{ success: boolean; repoPath?: string; error?: string; errorType?: string }> {
  try {
    if (!repoPath || !repoPath.trim()) {
      return { success: false, error: 'No folder selected' };
    }

    const target = path.resolve(repoPath.trim());
    if (!fs.existsSync(target)) {
      fs.mkdirSync(target, { recursive: true });
    } else if (!fs.statSync(target).isDirectory()) {
      return { success: false, error: 'Selected path is not a folder' };
    }

    const args = ['init'];
    if (initialBranch && initialBranch.trim()) {
      args.push('-b', initialBranch.trim());
    }
    await runGitExecFile(args, { cwd: target });

    currentRepoPath = target;
    return { success: true, repoPath: target };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function applyPatch(patch: string, options: { reverse?: boolean, cached?: boolean } = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Create a temporary file for the patch
    const patchPath = path.join(os.tmpdir(), `gitzen-patch-${Date.now()}.diff`);
    fs.writeFileSync(patchPath, patch);

    const args = ['apply'];
    if (options.reverse) args.push('--reverse');
    if (options.cached) args.push('--cached');

    args.push(patchPath);

    try {
      await runGitExecFile(args, {
        cwd: currentRepoPath!,
        maxBuffer: 10 * 1024 * 1024,
      });
      return { success: true };
    } finally {
      // Clean up temp file
      if (fs.existsSync(patchPath)) {
        fs.unlinkSync(patchPath);
      }
    }
  } catch (error: any) {
    const errorMsg = error.stderr || error.message || 'Unknown error';
    return { success: false, error: errorMsg };
  }
}

export interface StashOptions {
  includeUntracked?: boolean;
  keepIndex?: boolean;
}

export async function createStash(message?: string, files?: string[], options: StashOptions = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const branchResult = await getCurrentBranch();
    const branchName = branchResult.branch || 'unknown';
    const stashMessage = message || `WIP on ${branchName}`;
    
    const args = ['stash', 'push', '-m', stashMessage];
    if (options.includeUntracked) args.push('--include-untracked');
    if (options.keepIndex) args.push('--keep-index');
    if (files && files.length > 0) {
      args.push('--', ...files);
    }
    await runGitExecFile(args, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getStashes(): Promise<{ success: boolean; stashes?: { name: string; message: string }[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('stash list --pretty=format:"%gD|%gs"');
    const stashes = stdout
      .split('\n')
      .filter((line: string) => line.trim())
      .map((line: string) => {
        const [name, message] = line.split('|');
        return {
          name: name || '',
          message: message || '',
        };
      });

    return { success: true, stashes };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function applyStash(stashRef: string, options: { index?: boolean } = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const args = ['stash', 'apply'];
    if (options.index) args.push('--index');
    args.push(stashRef);
    await runGitExecFile(args, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    const conflictResult = await getConflictedFiles();
    if (conflictResult.success && conflictResult.files && conflictResult.files.length > 0) {
      return {
        success: false,
        error: 'Stash applied with conflicts. Resolve the conflicted files to continue.',
        errorType: 'MergeConflictError'
      };
    }
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function popStash(stashRef: string, options: { index?: boolean } = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const args = ['stash', 'pop'];
    if (options.index) args.push('--index');
    args.push(stashRef);
    await runGitExecFile(args, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    const conflictResult = await getConflictedFiles();
    if (conflictResult.success && conflictResult.files && conflictResult.files.length > 0) {
      // git keeps the stash entry when the apply step fails with conflicts
      return {
        success: false,
        error: 'Stash applied with conflicts. The stash entry was kept; resolve the conflicted files to continue.',
        errorType: 'MergeConflictError'
      };
    }
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function deleteStash(stashRef: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitExecFile(['stash', 'drop', stashRef], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getStashDiff(stashRef: string): Promise<{ success: boolean; diff?: string; stat?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const cwd = currentRepoPath;
    // Untracked files live in a separate stash parent and are only shown with
    // --include-untracked (git >= 2.32); older git rejects the flag, so retry without it
    const show = async (format: '--stat' | '-p') => {
      try {
        const { stdout } = await runGitExecFile(['stash', 'show', format, '--include-untracked', stashRef], { cwd });
        return stdout.trim();
      } catch (error: any) {
        if (!/unknown option|unrecognized argument/i.test(error.message || '')) throw error;
        const { stdout } = await runGitExecFile(['stash', 'show', format, stashRef], { cwd });
        return stdout.trim();
      }
    };

    const [stat, diff] = await Promise.all([show('--stat'), show('-p')]);
    return { success: true, stat, diff };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function stashBranch(branchName: string, stashRef: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    // Creates the branch from the commit the stash was made on, then applies the stash there
    await runGitExecFile(['stash', 'branch', branchName, stashRef], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function openRepository(repoPath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!fs.existsSync(path.join(repoPath, '.git'))) {
      return { success: false, error: 'Not a git repository' };
    }
    currentRepoPath = repoPath;
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getStatus(): Promise<{ success: boolean; files?: Array<{ path: string; status: 'modified' | 'added' | 'deleted'; staged: boolean }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // -u ensures untracked files are shown individually, including those in new folders
    const { stdout } = await runGitCommand('status --porcelain -u');
    const files: Array<{ path: string; status: 'modified' | 'added' | 'deleted'; staged: boolean }> = [];

    for (const line of stdout.split('\n')) {
      if (!line || line.length < 4) continue;

      // Git porcelain format: XY filename
      const status = line.substring(0, 2);
      let filePath = line.substring(3).trim();

      // Handle renamed files: "R  old -> new"
      if (status.startsWith('R')) {
        const parts = filePath.split(' -> ');
        if (parts.length > 1) {
          filePath = parts[1];
        }
      }

      // Remove quotes if present
      if (filePath.startsWith('"') && filePath.endsWith('"')) {
        filePath = filePath.slice(1, -1);
      }

      const indexStatus = status[0];
      const worktreeStatus = status[1];

      let statusType: 'modified' | 'added' | 'deleted' = 'added';

      if (indexStatus === '?' || worktreeStatus === '?') {
        statusType = 'added'; // Untracked
      } else if (indexStatus === 'A' || worktreeStatus === 'A') {
        statusType = 'added';
      } else if (indexStatus === 'D' || worktreeStatus === 'D') {
        statusType = 'deleted';
      } else if (indexStatus === 'M' || worktreeStatus === 'M' || indexStatus === 'R') {
        statusType = 'modified';
      }

      files.push({
        path: filePath,
        status: statusType,
        staged: indexStatus !== ' ' && indexStatus !== '?',
      });
    }

    return { success: true, files };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function stageFiles(filePaths: string[]): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Get current status to check which files are deleted
    const statusResult = await getStatus();
    const statusFiles = statusResult.files || [];
    const fileStatusMap = new Map<string, 'modified' | 'added' | 'deleted'>();
    statusFiles.forEach(f => fileStatusMap.set(f.path, f.status));

    // Use execFile with argument array to avoid shell quoting issues with special characters
    // The -- separator tells git that everything after is a file path
    const toAdd: string[] = [];
    const toRm: string[] = [];

    for (const filePath of filePaths) {
      if (fileStatusMap.get(filePath) === 'deleted') {
        toRm.push(filePath);
      } else {
        toAdd.push(filePath);
      }
    }

    if (toRm.length > 0) {
      await runGitExecFile(['rm', '--', ...toRm], {
        cwd: currentRepoPath!,
        maxBuffer: 10 * 1024 * 1024,
      });
    }

    if (toAdd.length > 0) {
      await runGitExecFile(['add', '--', ...toAdd], {
        cwd: currentRepoPath!,
        maxBuffer: 10 * 1024 * 1024,
      });
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function stageAll(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitCommand('add -A');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function unstageAll(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitCommand('reset');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function unstageFiles(filePaths: string[]): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use execFile with argument array to avoid shell quoting issues with special characters
    // The -- separator tells git that everything after is a file path
    for (const filePath of filePaths) {
      await runGitExecFile(['reset', 'HEAD', '--', filePath], {
        cwd: currentRepoPath!,
        maxBuffer: 10 * 1024 * 1024,
      });
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface CommitOptions {
  /** Add a "Signed-off-by:" trailer (-s) */
  signoff?: boolean;
  /** Bypass pre-commit and commit-msg hooks (--no-verify) */
  noVerify?: boolean;
  /** Allow committing without staged changes (--allow-empty) */
  allowEmpty?: boolean;
  /** Override the author, as "Name <email>" */
  author?: string;
  /** Extra "Co-authored-by:" trailers, each as "Name <email>" */
  coAuthors?: string[];
}

function normalizeCoAuthors(coAuthors?: string[]): string[] {
  // Accept entries with or without the trailer prefix, e.g. "Co-authored-by: Jane <j@example.com>"
  return (coAuthors || [])
    .map(c => (c || '').trim())
    .filter(Boolean)
    .map(c => c.replace(/^co-authored-by:\s*/i, ''))
    .filter(Boolean)
    .map(c => `Co-authored-by: ${c}`);
}

export async function commit(message: string, amend: boolean = false, options: CommitOptions = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const args = ['commit'];
    if (amend) {
      args.push('--amend');
    }
    if (options.signoff) {
      args.push('--signoff');
    }
    if (options.noVerify) {
      args.push('--no-verify');
    }
    if (options.allowEmpty) {
      args.push('--allow-empty');
    }
    if (options.author && options.author.trim()) {
      args.push(`--author=${options.author.trim()}`);
    }

    // Trailers must be separated from the body by a blank line
    let finalMessage = message;
    const trailers = normalizeCoAuthors(options.coAuthors);
    if (trailers.length > 0) {
      finalMessage = `${message.replace(/\s+$/, '')}\n\n${trailers.join('\n')}\n`;
    }

    args.push('-m', finalMessage);
    await runGitExecFile(args, { cwd: currentRepoPath! });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function undoLastCommit(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    try {
      await runGitCommand('reset --soft HEAD~1');
    } catch (e: any) {
      // If it's the initial commit, HEAD~1 will not exist
      if (e.message && e.message.includes("ambiguous argument 'HEAD~1'")) {
        await runGitCommand('update-ref -d HEAD');
      } else {
        throw e;
      }
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface ReflogEntry {
  /** Commit HEAD pointed at after the entry was recorded */
  hash: string;
  /** Reflog index, e.g. "stash@{0}" style numbering: 0 is the most recent entry */
  index: number;
  /** When the entry was recorded, as an ISO-ish string ("2026-12-25 14:00:00 +0100") */
  date: string;
  /** What moved HEAD, e.g. "commit: Add feature" or "checkout: moving from main to feature" */
  message: string;
}

/**
 * Lists where HEAD has been (commits, checkouts, resets, merges, rebases...).
 * This is the safety net for recovering commits that are no longer on any branch.
 */
export async function getReflog(limit: number = 200): Promise<{ success: boolean; entries?: ReflogEntry[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const maxEntries = Math.max(1, Math.min(Math.floor(limit) || 200, 5000));
    // %gd with --date=iso renders "HEAD@{2026-12-25 14:00:00 +0100}", %gs is the reflog message.
    // Unit separators (0x1f) keep the fields apart even when messages contain pipes or newlines.
    const { stdout } = await runGitExecFile([
      'reflog', 'show', 'HEAD',
      '--date=iso',
      '--format=%H%x1f%gd%x1f%gs',
      '-n', `${maxEntries}`
    ], { cwd: currentRepoPath });

    const entries: ReflogEntry[] = [];
    stdout.split('\n').forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;
      const [hash, selector, message = ''] = line.split('\x1f');
      if (!hash) return;
      entries.push({
        hash: hash.trim(),
        index: entries.length,
        date: selector.replace(/^[^@]*@\{/, '').replace(/\}$/, '').trim(),
        message: message.trim()
      });
    });

    return { success: true, entries };
  } catch (error: any) {
    // An empty reflog (fresh clone with no local activity) is not an error
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function push(remote: string = 'origin', branch?: string, force: boolean = false, overwrite: boolean = false, onProgress?: (p: string) => void): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    const branchName = branch || await getCurrentBranch().then(r => r.branch || '');
    if (!branchName) {
      return { success: false, error: 'Cannot push in a detached HEAD state. Please create or checkout a branch.', errorType: 'DetachedHeadError' };
    }

    const pushArgs = ['push'];
    if (overwrite) {
      pushArgs.push('--force');
    } else if (force) {
      pushArgs.push('--force-with-lease');
    }
    pushArgs.push('-u', remote, branchName);

    await runGitExecFile(pushArgs, { env: authEnv, signal, onProgress });
    return { success: true };

  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function addRemote(name: string, url: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand(`remote add ${name} ${url}`);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function createGitHubRepo(token: string, name: string, isPrivate: boolean, description?: string): Promise<{ success: boolean; cloneUrl?: string; ownerLogin?: string; error?: string; errorType?: string }> {
  try {
    const response = await fetch('https://api.github.com/user/repos', {
      method: 'POST',
      headers: {
        'Authorization': `token ${token}`,
        'Content-Type': 'application/json',
        'Accept': 'application/vnd.github.v3+json',
      },
      body: JSON.stringify({
        name,
        private: isPrivate,
        description,
        auto_init: false, // We want an empty repo to push to
      }),
    });

    if (!response.ok) {
      const errorData: any = await response.json();
      return { success: false, error: errorData.message || 'Failed to create repository' };
    }

    const data: any = await response.json();
    return { success: true, cloneUrl: data.clone_url, ownerLogin: data.owner.login };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getBranchStatus(): Promise<{ success: boolean; ahead?: number; behind?: number; hasUpstream?: boolean; upstream?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Get upstream branch
    let upstream = '';
    try {
      const { stdout } = await runGitCommand('rev-parse --abbrev-ref --symbolic-full-name @{upstream}');
      upstream = stdout.trim();
    } catch (e) {
      return { success: true, ahead: 0, behind: 0, hasUpstream: false };
    }

    if (!upstream) {
      return { success: true, ahead: 0, behind: 0, hasUpstream: false };
    }

    // Get ahead/behind counts
    // git rev-list --left-right --count HEAD...@{upstream}
    // Output: "ahead    behind" (tab separated)
    const { stdout } = await runGitCommand('rev-list --left-right --count HEAD...@{upstream}');
    const parts = stdout.trim().split(/\s+/);

    if (parts.length >= 2) {
      const ahead = parseInt(parts[0], 10);
      const behind = parseInt(parts[1], 10);
      return { success: true, ahead, behind, hasUpstream: true, upstream };
    }

    return { success: true, ahead: 0, behind: 0, hasUpstream: true, upstream };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export type PullStrategy = 'merge' | 'rebase' | 'ff-only';

function buildPullArgs(strategy: PullStrategy, remote: string, branchName: string): string[] {
  switch (strategy) {
    case 'rebase':
      return ['pull', '--rebase', remote, branchName];
    case 'ff-only':
      return ['pull', '--no-rebase', '--ff-only', remote, branchName];
    case 'merge':
    default:
      return ['pull', '--no-rebase', remote, branchName];
  }
}

export async function pull(remote: string = 'origin', branch?: string, targetBranch?: string, strategy?: PullStrategy, onProgress?: (p: string) => void): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    const currentBranchResult = await getCurrentBranch();
    const currentBranch = currentBranchResult.branch;
    const remoteBranchName = branch || currentBranch || (targetBranch || '');

    // If targetBranch is specified and is NOT the current branch, we fetch to update it
    if (targetBranch && targetBranch !== currentBranch) {
      await runGitExecFile(['fetch', remote, `${remoteBranchName}:${targetBranch}`], { env: authEnv, signal, onProgress });
      return { success: true };
    }

    if (!remoteBranchName) {
      return { success: false, error: 'Cannot pull in a detached HEAD state. Please create or checkout a branch.', errorType: 'DetachedHeadError' };
    }

    // Fall back to the user's Gitzen preference when no strategy is given
    const pullStrategy: PullStrategy = strategy || settingsService.getPullStrategy();
    await runGitExecFile(buildPullArgs(pullStrategy, remote, remoteBranchName), { env: authEnv, signal, onProgress });
    return { success: true };
  } catch (error: any) {
    const stopped = getStoppedOperationType();
    if (stopped === 'MergeConflictError') {
      return { success: false, error: 'Pull resulted in merge conflicts. Please resolve them.', errorType: 'MergeConflictError' };
    }
    if (stopped === 'RebaseConflictError') {
      return { success: false, error: 'Pull (rebase) paused due to conflicts. Resolve them and continue the rebase.', errorType: 'RebaseConflictError' };
    }
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function getCurrentBranch(): Promise<{ success: boolean; branch?: string; detached?: boolean; commit?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('branch --show-current');
    const branch = stdout.trim();
    if (branch) {
      return { success: true, branch };
    }

    // Empty output means detached HEAD: report the commit so the UI can label the state
    try {
      const { stdout: headOut } = await runGitExecFile(['rev-parse', '--short', 'HEAD'], { cwd: currentRepoPath });
      return { success: true, branch: '', detached: true, commit: headOut.trim() };
    } catch (e) {
      // No commits yet (unborn branch) or any other failure: nothing to report
      return { success: true, branch: '' };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function hasUnpushedCommits(): Promise<{ success: boolean; hasUnpushed?: boolean; count?: number; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Try to count commits ahead of upstream
    // This will fail if there's no upstream branch, which we handle
    try {
      const { stdout: countOutput } = await runGitCommand('rev-list --count @{upstream}..HEAD');
      const count = parseInt(countOutput.trim(), 10);

      return { success: true, hasUnpushed: count > 0, count };
    } catch (error: any) {
      // No upstream branch configured, so no unpushed commits
      // This is not an error - it just means the branch doesn't track a remote
      return { success: true, hasUnpushed: false, count: 0 };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export type MergeStrategy = 'merge' | 'ff-only' | 'squash';

export interface MergeOptions {
  /**
   * - merge:   always create a merge commit (--no-ff)
   * - ff-only: fast-forward only, fail when the branches have diverged
   * - squash:  stage the merged changes on top of HEAD without a merge commit
   */
  strategy?: MergeStrategy;
  /** Custom merge commit message (ignored for squash) */
  message?: string;
}

export async function mergeBranchToCurrent(branchToMerge: string, options: MergeOptions = {}): Promise<{ success: boolean; hasConflicts?: boolean; squashed?: boolean; conflictedFiles?: ConflictedFile[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Get current branch to verify we're merging into the right branch
    const currentBranchResult = await getCurrentBranch();
    if (!currentBranchResult.success) {
      return { success: false, error: 'Could not determine current branch' };
    }
    if (!currentBranchResult.branch) {
      return { success: false, error: 'Cannot merge in a detached HEAD state. Please create or checkout a branch.', errorType: 'DetachedHeadError' };
    }
    const currentBranch = currentBranchResult.branch;

    // Check if there are uncommitted changes
    const { stdout: statusOut } = await runGitCommand('status --porcelain');
    if (statusOut.trim()) {
      return { success: false, error: 'You have uncommitted changes. Please commit or stash them before merging.' };
    }

    const strategy: MergeStrategy = options.strategy || 'merge';

    // Perform the merge
    try {
      const mergeMessage = options.message?.trim()
        || (currentBranch === branchToMerge
          ? `Merge branch '${branchToMerge}'`
          : `Merge branch '${branchToMerge}' into ${currentBranch}`);

      // Use execFile to avoid shell quoting issues
      const mergeArgs = ['merge'];
      if (strategy === 'ff-only') mergeArgs.push('--ff-only');
      if (strategy === 'squash') mergeArgs.push('--squash');
      if (strategy === 'merge') mergeArgs.push('--no-ff', '-m', mergeMessage);
      mergeArgs.push(branchToMerge);

      await runGitExecFile(mergeArgs, {
        cwd: currentRepoPath!,
        maxBuffer: 10 * 1024 * 1024,
      });
      return { success: true, squashed: strategy === 'squash' };
    } catch (mergeError: any) {
      // When a merge stops on conflicts, git leaves the files unmerged in the index.
      // This covers normal merges as well as squash merges (which don't create MERGE_HEAD).
      const conflictedFilesResult = await getConflictedFiles();
      if (conflictedFilesResult.success && conflictedFilesResult.files && conflictedFilesResult.files.length > 0) {
        return {
          success: false,
          hasConflicts: true,
          conflictedFiles: conflictedFilesResult.files,
          error: `Merge conflict occurred while merging ${branchToMerge}`,
          errorType: 'MergeConflictError'
        };
      }

      const mergeHeadPath = path.join(currentRepoPath!, '.git', 'MERGE_HEAD');
      if (fs.existsSync(mergeHeadPath)) {
        // In merge state but no conflicted files detected (shouldn't happen, but handle gracefully)
        return {
          success: false,
          hasConflicts: true,
          conflictedFiles: [],
          error: `Merge conflict occurred while merging ${branchToMerge}`,
          errorType: 'MergeConflictError'
        };
      }
      // Not in merge state, so this is a different kind of error
      const parsed = parseGitError(mergeError);
      return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface HistoryFilters {
  author?: string;
  since?: string;
  until?: string;
  file?: string;
  message?: string;
}

export async function getHistory(maxCount: number = 50, filters?: HistoryFilters): Promise<{
  success: boolean;
  commits?: Array<{
    id: string;
    message: string;
    author: string;
    timestamp: Date;
    branch?: string;
    hash: string;
    isMerge?: boolean;
    parents: string[];
    refs: string;
  }>;
  hasMore?: boolean;
  error?: string;
  errorType?: string;
}> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Try to fetch one more than requested to see if there are more
    const diagramMaxCount = Math.min(maxCount, 2000);
    const fetchCount = diagramMaxCount + 1;

    // Use --all to show all branches regardless of which branch is checked out
    // Use -z to separate commits with NUL byte to handle multi-line messages safely
    // Use %B for full body
    const delimiter = '|||';
    
    const args = [
      'log',
      `-n`, `${fetchCount}`,
      '--all',
      '--date-order',
      `--pretty=format:%H${delimiter}%B${delimiter}%an${delimiter}%ad${delimiter}%D${delimiter}%P`,
      '--date=iso',
      '-z'
    ];
    
    if (filters?.author) args.push(`--author=${filters.author}`);
    if (filters?.message) args.push(`--grep=${filters.message}`);
    if (filters?.since) args.push(`--since=${filters.since}`);
    if (filters?.until) args.push(`--until=${filters.until}`);
    if (filters?.file) {
      args.push('--');
      args.push(filters.file);
    }

    const { stdout } = await runGitExecFile(args, { cwd: currentRepoPath });

    // Split by NUL byte (the last entry might be empty if ends with NUL)
    const rawLines = stdout.split('\0').filter(line => line.trim());
    const hasMore = rawLines.length > diagramMaxCount;
    const lines = hasMore ? rawLines.slice(0, diagramMaxCount) : rawLines;

    // Build a map of commit hash to branch name
    const commitToBranch: Record<string, string> = {};

    // First pass: collect branch info from refs
    for (const line of lines) {
      const parts = line.split(delimiter);
      if (parts.length < 5) continue;

      const hash = parts[0].trim();
      const refs = (parts[4] || '').trim();

      if (refs) {
        const refParts = refs.split(',').map(r => r.trim());
        for (const ref of refParts) {
          if (ref.startsWith('tag:')) continue;
          if (ref.includes('HEAD -> ')) {
            const match = ref.match(/HEAD -> (.+)/);
            if (match) {
              const refBranch = match[1].trim();

              commitToBranch[hash] = refBranch;
              break;

            }
          }
          else if (ref && ref.trim() && !ref.startsWith('tag:')) {
            commitToBranch[hash] = ref.trim();
            break;
          }
        }
      }
    }

    const commits: Array<{
      id: string;
      message: string;
      author: string;
      timestamp: Date;
      branch?: string;
      hash: string;
      isMerge?: boolean;
      parents: string[];
      refs: string;
    }> = [];

    // Second pass: propagate branch info
    let changed = true;
    let iterations = 0;
    const maxIterations = 10;

    while (changed && iterations < maxIterations) {
      changed = false;
      iterations++;
      const parentToChildren: Record<string, string[]> = {};
      for (const line of lines) {
        const parts = line.split(delimiter);
        if (parts.length < 5) continue;
        const hash = parts[0].trim();
        const parents = (parts.length > 5 ? parts[5] : '').trim();
        const parentHashes = parents ? parents.split(' ').filter(p => p.trim()) : [];

        if (parentHashes.length > 0) {
          const firstParent = parentHashes[0].trim();
          if (!parentToChildren[firstParent]) {
            parentToChildren[firstParent] = [];
          }
          parentToChildren[firstParent].push(hash);
        }
      }
      for (const parentHash in parentToChildren) {
        if (commitToBranch[parentHash]) continue;
        for (const childHash of parentToChildren[parentHash]) {
          if (commitToBranch[childHash]) {
            commitToBranch[parentHash] = commitToBranch[childHash];
            changed = true;
            break;
          }
        }
      }
    }

    // Third pass: build commit list
    for (const line of lines) {
      const parts = line.split(delimiter);
      if (parts.length < 5) continue;

      const hash = parts[0].trim();
      const message = parts[1] || 'No message'; // Full message (subject + body)
      const author = parts[2] || 'Unknown';
      const dateStr = parts[3];
      const refs = parts[4] || '';
      const parents = (parts.length > 5 ? parts[5] : '').trim();

      const parentHashes = parents ? parents.split(' ').filter(p => p.trim()) : [];
      const isMerge = parentHashes.length > 1;

      let branchName: string | undefined = commitToBranch[hash];

      if (!branchName && isMerge) {
        const mergeMatch = message.match(/Merge branch ['"]([^'"]+)['"]/);
        if (mergeMatch) {
          branchName = mergeMatch[1];
          commitToBranch[hash] = branchName;
        }
      }

      commits.push({
        id: hash.substr(0, 7),
        message: message || 'No message',
        author: author || 'Unknown',
        timestamp: new Date(dateStr),
        branch: branchName,
        hash: hash.substr(0, 7),
        isMerge: isMerge,
        parents: parentHashes.map(p => p.substr(0, 7)),
        refs: refs
      });
    }

    return { success: true, commits, hasMore };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}


export async function getBranches(): Promise<{ success: boolean; branches?: string[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use --format option to get just the branch names, which is more reliable
    const { stdout } = await runGitCommand('branch --list --format="%(refname:short)"');
    const branches = stdout.trim().split('\n')
      .map(b => b.trim())
      .filter(b => b)
      // Remove duplicates by converting to Set and back to array
      .filter((b, index, self) => self.indexOf(b) === index);

    return { success: true, branches };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getBranchesDetailed(): Promise<{ success: boolean; branches?: Array<{ name: string; current: boolean; upstream?: string; ahead: number; behind: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // %(refname:short) - Branch name
    // %(upstream:short) - Upstream branch name
    // %(upstream:track) - Tracking status [ahead X, behind Y]
    // %(HEAD) - '*' if current branch
    const { stdout } = await runGitCommand('for-each-ref --format="%(refname:short)|%(upstream:short)|%(upstream:track)|%(HEAD)" refs/heads');

    const branches = stdout.trim().split('\n')
      .filter(line => line.trim())
      .map(line => {
        const [name, upstream, track, head] = line.split('|');

        let ahead = 0;
        let behind = 0;

        // Parse track info "[ahead 1, behind 2]"
        if (track) {
          const aheadMatch = track.match(/ahead (\d+)/);
          if (aheadMatch) ahead = parseInt(aheadMatch[1], 10);

          const behindMatch = track.match(/behind (\d+)/);
          if (behindMatch) behind = parseInt(behindMatch[1], 10);
        }

        return {
          name: name || '',
          current: head === '*',
          upstream: upstream || undefined,
          ahead,
          behind
        };
      });

    return { success: true, branches };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function fetchRemote(remote: string = 'origin', onProgress?: (p: string) => void): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    await runGitCommand(`fetch ${remote} --prune`, undefined, authEnv, signal, onProgress);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function createBranch(name: string, checkout: boolean = true, options: CreateBranchOptions = {}): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // startPoint lets the user base the new branch on another branch, tag or commit
    const startPoint = options?.startPoint?.trim();
    const branchArgs = checkout ? ['checkout', '-b', name] : ['branch', name];
    if (startPoint) branchArgs.push(startPoint);

    await runGitExecFile(branchArgs, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface CreateBranchOptions {
  /** Branch, remote branch, tag or commit to base the new branch on (default: HEAD) */
  startPoint?: string;
}

export async function checkoutCommit(ref: string): Promise<{ success: boolean; commit?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    if (!ref || !ref.trim()) {
      return { success: false, error: 'No commit specified' };
    }

    await runGitExecFile(['checkout', '--detach', ref.trim()], { cwd: currentRepoPath });
    const { stdout } = await runGitExecFile(['rev-parse', '--short', 'HEAD'], { cwd: currentRepoPath });
    return { success: true, commit: stdout.trim() };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function setUpstream(branch: string, upstream: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    if (!branch?.trim() || !upstream?.trim()) {
      return { success: false, error: 'Branch and upstream are required' };
    }
    await runGitExecFile(['branch', '--set-upstream-to', upstream.trim(), branch.trim()], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function unsetUpstream(branch: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitExecFile(['branch', '--unset-upstream', branch.trim()], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function checkoutBranch(name: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Check if this is a remote branch (format: origin/branchName or remote/branchName)
    // First, check if the first part is actually a remote name
    if (name.includes('/')) {
      const parts = name.split('/');
      const possibleRemote = parts[0];

      // Check if the first part is actually a remote
      let isRemoteBranch = false;
      try {
        const { stdout: remotes } = await runGitCommand('remote');
        const remoteList = remotes.trim().split('\n').map(r => r.trim()).filter(r => r);
        isRemoteBranch = remoteList.includes(possibleRemote);
      } catch (e) {
        // If we can't check remotes, assume it's not a remote branch
        isRemoteBranch = false;
      }

      if (isRemoteBranch) {
        // This is a remote branch - extract branch name properly
        const remoteName = parts[0];
        const branchName = parts.slice(1).join('/'); // Handle branch names with slashes

        // Check if the local branch already exists by trying to check it out
        // If it doesn't exist, Git will error, then we create it from remote
        try {
          // Try checkout first - if branch exists, this will work
          await runGitExecFile(['checkout', branchName], {
            cwd: currentRepoPath!,
            maxBuffer: 10 * 1024 * 1024,
          });
          return { success: true };
        } catch (checkoutError: any) {
          // If branch doesn't exist locally, create it from remote
          // Use -b to create a new branch and set up tracking
          await runGitExecFile(['checkout', '-b', branchName, `${remoteName}/${branchName}`], {
            cwd: currentRepoPath!,
            maxBuffer: 10 * 1024 * 1024,
          });
          return { success: true };
        }
      }
    }

    // Local branch checkout (either no slash, or slash but not a remote branch)
    await runGitExecFile(['checkout', name], {
      cwd: currentRepoPath!, maxBuffer: 10 * 1024 * 1024,
    });
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    // Check for specific error about branch already existing
    if (errorMsg.includes('already exists')) {
      return { success: false, error: `Branch already exists. Please use the existing branch or delete it first.` };
    }
    return { success: false, error: errorMsg };
  }
}





export async function getGitUserConfig(): Promise<{ success: boolean; name?: string; email?: string; isGlobal?: boolean; error?: string; errorType?: string }> {
  try {
    // Try to get name and email. If they are not set, git config returns error code 1.
    // We'll try to get them using runGitExecFile directly to handle cases where no repo is open.

    let name = '';
    let email = '';
    let isGlobal = true;

    try {
      const result = await (currentRepoPath
        ? runGitExecFile(['config', '--show-scope', 'user.name'], { cwd: currentRepoPath })
        : runGitExecFile(['config', '--global', 'user.name']));

      const stdout = (result.stdout as unknown as string).trim();
      if (currentRepoPath && stdout.includes('\t')) {
        const [scope, value] = stdout.split('\t');
        isGlobal = scope === 'global';
        name = value;
      } else {
        name = stdout;
        isGlobal = true;
      }
    } catch (e) {
      // Not set, ignore
    }

    try {
      const result = await (currentRepoPath
        ? runGitExecFile(['config', 'user.email'], { cwd: currentRepoPath })
        : runGitExecFile(['config', '--global', 'user.email']));
      email = (result.stdout as unknown as string).trim();
    } catch (e) {
      // Not set, ignore
    }

    return { success: true, name, email, isGlobal };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function setGitUserConfig(name: string, email: string, isGlobal: boolean): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!isGlobal && !currentRepoPath) {
      return { success: false, error: 'No repository open to save local configuration' };
    }

    const args = ['config'];
    if (isGlobal) {
      args.push('--global');
    } else {
      args.push('--local');
    }

    // Set user.name
    const nameArgs = [...args, 'user.name', name];
    await (isGlobal
      ? runGitExecFile(nameArgs)
      : runGitExecFile(nameArgs, { cwd: currentRepoPath! }));

    // Set user.email
    const emailArgs = [...args, 'user.email', email];
    await (isGlobal
      ? runGitExecFile(emailArgs)
      : runGitExecFile(emailArgs, { cwd: currentRepoPath! }));

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export function getRepoPath(): { success: boolean; path?: string; error?: string } {
  if (currentRepoPath) {
    return { success: true, path: currentRepoPath };
  }
  return { success: false, error: 'No repository open' };
}

export async function getRepoName(): Promise<{ success: boolean; name?: string; error?: string; errorType?: string }> {
  if (!currentRepoPath) {
    return { success: false, error: 'No repository open' };
  }

  try {
    const name = path.basename(currentRepoPath);
    return { success: true, name };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getSuperprojectPath(): Promise<{ success: boolean; path?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const { stdout } = await runGitCommand('rev-parse --show-superproject-working-tree');
    const pathOutput = stdout.trim();
    return { success: true, path: pathOutput || undefined };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getRemoteUrl(remote: string = 'origin'): Promise<{ success: boolean; url?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand(`remote get-url ${remote}`);
    return { success: true, url: stdout.trim() };
  } catch (error: any) {
    // Remote might not exist, that's okay
    return { success: false, error: error.message || 'Remote not found' };
  }
}

export async function setRemoteUrl(remote: string, url: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitCommand(`remote set-url ${remote} ${url}`);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function fetchAllRemotes(onProgress?: (p: string) => void): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Get list of remotes first
    const { stdout: remotesOutput } = await runGitCommand('remote');
    const remotes = remotesOutput.trim().split('\n').filter(r => r);

    // Fetch each remote individually with credentials
    let errors: string[] = [];
    for (const remote of remotes) {
      if (signal.aborted) throw new Error('Operation aborted');
      try {
        const { url } = await getRemoteUrl(remote);
        if (url) {
          const authEnv = getAuthEnv(url);
          if (onProgress) onProgress(`Fetching ${remote}...`);
          await runGitCommand(`fetch ${remote} --prune`, undefined, authEnv, signal, onProgress);
        }
      } catch (e: any) {
        if (e.message === 'Operation aborted') throw e;
        console.warn(`Failed to fetch remote ${remote}:`, e);
        errors.push(e.message || String(e));
      }
    }

    if (errors.length > 0) {
      return { success: false, error: errors[0] };
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function getRemoteBranches(): Promise<{ success: boolean; branches?: Array<{ name: string; remote: string }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('branch -r');
    const branches = stdout
      .split('\n')
      .map((line: string) => line.trim())
      .filter((line: string) => line && !line.includes('HEAD'))
      .map((line: string) => {
        const match = line.match(/^([^/]+)\/(.+)$/);
        if (match) {
          return { name: match[2], remote: match[1] };
        }
        return { name: line, remote: 'origin' };
      });

    return { success: true, branches };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getTags(): Promise<{ success: boolean; tags?: Array<{ name: string; commit: string; date: Date }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use %(*objectname:short) to get the commit hash for annotated tags.
    // If it's a lightweight tag, %(*objectname:short) is empty, so we fall back to %(objectname:short).
    const { stdout } = await runGitCommand('tag -l --format="%(refname:short)|%(objectname:short)|%(*objectname:short)|%(creatordate:iso8601)"');
    const tags = stdout
      .split('\n')
      .filter((line: string) => line.trim())
      .map((line: string) => {
        const [name, hash, dereferencedHash, dateStr] = line.split('|');
        return {
          name: name || '',
          commit: dereferencedHash || hash || '',
          date: dateStr ? new Date(dateStr) : new Date(),
        };
      })
      .sort((a, b) => b.date.getTime() - a.date.getTime());

    return { success: true, tags };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export type DiffFileStatus = 'modified' | 'added' | 'deleted' | 'renamed';

export interface DiffFile {
  path: string;
  /** Previous path for renames */
  oldPath?: string;
  status: DiffFileStatus;
  additions: number;
  deletions: number;
  /** Raw unified diff text for this file (empty for truncated or binary files) */
  diff: string;
  isBinary: boolean;
  isImage: boolean;
  /** The diff was too large to return inline; fetch it per file or open an external tool */
  truncated?: boolean;
}

export interface DiffGenerationOptions {
  /** Ignore all whitespace differences (git diff -w) */
  ignoreWhitespace?: boolean;
  /** Number of context lines shown around each change (git diff -U<n>), default 3 */
  contextLines?: number;
}

/** Diffs above this size are not returned inline; the UI offers per-file loading instead */
const DIFF_MAX_BUFFER = 50 * 1024 * 1024;

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.avif', '.ico', '.tif', '.tiff', '.svg', '.heic']);

export function isImagePath(filePath: string): boolean {
  return IMAGE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

function applyDiffOptions(args: string[], options?: DiffGenerationOptions): string[] {
  if (options?.ignoreWhitespace) args.push('--ignore-all-space');
  if (options?.contextLines !== undefined && Number.isFinite(options.contextLines)) {
    args.push(`-U${Math.max(0, Math.min(500, Math.floor(options.contextLines)))}`);
  }
  return args;
}

function isMaxBufferError(error: any): boolean {
  return typeof error?.message === 'string' && error.message.includes('maxBuffer exceeded');
}

/**
 * Splits a raw multi-file git diff into one entry per file.
 * Shared by commit diffs, branch diffs and the compare view so they all agree on
 * status, renames and binary detection.
 */
export function parseDiffFiles(diffLines: string[]): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let fileDiffStart = 0;

  const finish = (end: number) => {
    if (current && current.path) {
      files.push({ ...current, diff: diffLines.slice(fileDiffStart, end).join('\n') });
    }
  };

  for (let i = 0; i < diffLines.length; i++) {
    const line = diffLines[i];
    if (line.startsWith('diff --git')) {
      finish(i);
      fileDiffStart = i;

      // "diff --git a/path b/path" or quoted "a/path with spaces" "b/path with spaces".
      // The path is confirmed below from the +++/--- headers when they are present.
      const match = line.match(/^diff --git (?:a\/|"?a\/)(.+) (?:b\/|"?b\/)(.+?)(?:"?)$/);
      const guessedPath = match ? (match[2] || match[1]).replace(/^"|"$/g, '') : '';
      current = {
        path: guessedPath,
        status: 'modified',
        additions: 0,
        deletions: 0,
        diff: '',
        isBinary: false,
        isImage: isImagePath(guessedPath)
      };
      continue;
    }

    if (!current) continue;

    if (line.startsWith('new file mode')) {
      current.status = 'added';
    } else if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
    } else if (line.startsWith('rename from ')) {
      current.oldPath = line.substring(11).trim();
      current.status = 'renamed';
    } else if (line.startsWith('rename to ')) {
      current.path = line.substring(9).trim().replace(/^"|"$/g, '');
    } else if (line.startsWith('copy from ')) {
      current.oldPath = line.substring(9).trim();
    } else if (line.startsWith('+++ b/')) {
      current.path = line.substring(6).trim().replace(/^"|"$/g, '');
    } else if (line.startsWith('--- a/') && (!current.path || current.status === 'deleted')) {
      current.path = line.substring(6).trim().replace(/^"|"$/g, '');
    } else if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      current.isBinary = true;
    } else if (line.startsWith('+') && !line.startsWith('+++')) {
      current.additions++;
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      current.deletions++;
    }

    current.isImage = isImagePath(current.path);
  }

  finish(diffLines.length);
  return files;
}

/** Builds the file list from --numstat output when the full diff is too large to return */
function parseNumstatFiles(numstatLines: string[]): DiffFile[] {
  const files: DiffFile[] = [];
  for (const line of numstatLines) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const additions = parts[0];
    const deletions = parts[1];
    const rawPath = parts.slice(2).join('\t');
    let filePath = rawPath;
    let oldPath: string | undefined;
    // Renames show as "{old => new}" or "prefix/{old => new}"
    const renameMatch = rawPath.match(/^(.*?)\{(.*?) => (.*?)\}(.*)$/);
    if (renameMatch) {
      oldPath = `${renameMatch[1]}${renameMatch[2]}${renameMatch[4]}`;
      filePath = `${renameMatch[1]}${renameMatch[3]}${renameMatch[4]}`;
    }
    const isBinary = additions === '-' || deletions === '-';
    files.push({
      path: filePath,
      oldPath,
      status: oldPath ? 'renamed' : deletions !== '0' && additions === '0' ? 'deleted' : additions !== '0' && deletions === '0' ? 'added' : 'modified',
      additions: isBinary ? 0 : parseInt(additions, 10) || 0,
      deletions: isBinary ? 0 : parseInt(deletions, 10) || 0,
      diff: '',
      isBinary,
      isImage: isImagePath(filePath),
      truncated: true
    });
  }
  return files;
}

function isTrackedFile(filePath: string): Promise<boolean> {
  return runGitExecFile(['ls-files', '--error-unmatch', '--', filePath])
    .then(() => true)
    .catch(() => false);
}

export async function getCommitDiff(commitHash: string, options?: DiffGenerationOptions): Promise<{ success: boolean; files?: DiffFile[]; truncated?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // -m --first-parent handles merge commits uniformly (changes relative to the branch merged into);
    // --format= drops the commit message, which the UI already has
    const args = applyDiffOptions(['show', '--format=', '-m', '--first-parent', commitHash], options);

    try {
      const { stdout: fullDiff } = await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER });
      return { success: true, files: parseDiffFiles(fullDiff.split('\n')), truncated: false };
    } catch (error: any) {
      if (!isMaxBufferError(error)) throw error;
      // Too large to return inline (lock files, vendored dumps...): list the files and let
      // the UI load individual diffs on demand
      // No diff options here: -U<n> after --numstat turns the patch output back on
      const { stdout: numstat } = await runGitExecFile(
        ['show', '--format=', '-m', '--first-parent', '--numstat', commitHash],
        { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER }
      );
      return { success: true, files: parseNumstatFiles(numstat.split('\n')), truncated: true };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

/** Diff of a single file in a commit, for files whose diff was omitted from the full commit diff */
export async function getCommitFileDiff(commitHash: string, filePath: string, options?: DiffGenerationOptions): Promise<{ success: boolean; diff?: string; truncated?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const args = applyDiffOptions(['show', '--format=', '-m', '--first-parent', commitHash, '--', filePath], options);
    try {
      const { stdout } = await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER });
      return { success: true, diff: stdout, truncated: false };
    } catch (error: any) {
      if (isMaxBufferError(error)) {
        return { success: true, diff: '', truncated: true };
      }
      throw error;
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getFileDiff(filePath: string, staged: boolean, options?: DiffGenerationOptions): Promise<{ success: boolean; diff?: string; truncated?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Check if the file is untracked (new)
    // If it's untracked, 'git diff' normally shows nothing.
    // We want to show the whole file as an addition.
    let isUntracked = false;
    if (!staged) {
      const { stdout: checkUntracked } = await runGitExecFile(['ls-files', '--others', '--exclude-standard', '--', filePath], { cwd: currentRepoPath });
      if (checkUntracked.trim() === filePath) {
        isUntracked = true;
      }
    }

    let args: string[];
    if (isUntracked) {
      // Diff an untracked file against the null device so the whole file shows as an addition.
      // On Windows /dev/null does not exist, so use NUL there.
      const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
      args = applyDiffOptions(['diff', '--no-index', nullDevice, filePath], options);
    } else {
      args = ['diff'];
      if (staged) {
        args.push('--cached');
      }
      applyDiffOptions(args, options);
      args.push('--', filePath);
    }

    // `git diff` exits with code 1 when there are changes, which runGitSpawn treats as an error.
    // The diff text is then available on the error object.
    let diff = '';
    try {
      const { stdout } = await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER });
      diff = stdout;
    } catch (error: any) {
      if (isMaxBufferError(error)) {
        return { success: true, diff: '', truncated: true };
      }
      if (typeof error.stdout !== 'string') throw error;
      diff = error.stdout;
    }

    // Give untracked files a standard a/b header so the viewer and the patch generator agree
    if (isUntracked) {
      diff = diff.replace(/^--- (?:.*)$/m, `--- /dev/null`);
      diff = diff.replace(/^\+\+\+ (?:.*)$/m, `+++ b/${filePath}`);
    }
    return { success: true, diff };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export const WORKING_TREE_REF = '__working_tree__';

/**
 * Compares two revisions (branches, tags, commits) or a revision against the working tree.
 * With two revisions this uses the three-dot form (changes on target since it diverged from base).
 */
export async function compareRefs(baseRef: string, targetRef: string, options?: DiffGenerationOptions, filePath?: string): Promise<{ success: boolean; files?: DiffFile[]; truncated?: boolean; ahead?: number; behind?: number; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    if (!baseRef?.trim() || !targetRef?.trim()) {
      return { success: false, error: 'Choose both revisions to compare' };
    }

    const againstWorkingTree = targetRef === WORKING_TREE_REF;
    const args = ['diff'];
    applyDiffOptions(args, options);
    if (againstWorkingTree) {
      args.push(baseRef.trim());
    } else {
      args.push(`${baseRef.trim()}...${targetRef.trim()}`);
    }
    // Restricting to one file lets the UI load a diff that was omitted from a too large result
    if (filePath) {
      args.push('--', filePath);
    }

    let stdout = '';
    let truncated = false;
    try {
      stdout = (await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER })).stdout;
    } catch (error: any) {
      // git diff exits with 1 when --exit-code is set; keep the output in that case too
      if (isMaxBufferError(error)) {
        truncated = true;
        // Only --numstat: patch options such as -U<n> would turn the patch output back on
        const numstatArgs = filePath ? ['diff', '--numstat', ...args.slice(1, args.indexOf('--')), '--', filePath] : ['diff', '--numstat', ...args.slice(1)];
        stdout = (await runGitExecFile(numstatArgs, { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER })).stdout;
      } else if (typeof error.stdout === 'string') {
        stdout = error.stdout;
      } else {
        throw error;
      }
    }

    const files = truncated ? parseNumstatFiles(stdout.split('\n')) : parseDiffFiles(stdout.split('\n'));

    let ahead: number | undefined;
    let behind: number | undefined;
    if (!againstWorkingTree) {
      const { stdout: counts } = await runGitExecFile(['rev-list', '--left-right', '--count', `${baseRef.trim()}...${targetRef.trim()}`], { cwd: currentRepoPath });
      const [left, right] = counts.trim().split(/\s+/);
      behind = parseInt(left, 10) || 0; // commits only reachable from base
      ahead = parseInt(right, 10) || 0;  // commits only reachable from target
    }

    return { success: true, files, truncated, ahead, behind };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

/**
 * Returns the content of a file at a revision as base64, for image and binary diffs.
 * `ref` is a git revision ("HEAD", a hash, "HEAD^"), or one of:
 *   - 'INDEX'      the staged version
 *   - 'WORKTREE'   the file on disk
 */
export async function getBlob(filePath: string, ref: string): Promise<{ success: boolean; data?: string; size?: number; error?: string; errorType?: string }> {
  const BLOB_MAX_BYTES = 25 * 1024 * 1024;
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    if (!filePath || !ref) {
      return { success: false, error: 'File and revision are required' };
    }

    if (ref === 'WORKTREE') {
      const fullPath = path.join(currentRepoPath, filePath);
      if (!fs.existsSync(fullPath)) {
        return { success: false, error: 'File does not exist in the working tree' };
      }
      const stat = fs.statSync(fullPath);
      if (stat.size > BLOB_MAX_BYTES) {
        return { success: false, error: 'File is too large to preview' };
      }
      return { success: true, data: fs.readFileSync(fullPath).toString('base64'), size: stat.size };
    }

    const spec = ref === 'INDEX' ? `:${filePath}` : `${ref}:${filePath}`;
    const { stdout } = await execFileAsync('git', ['cat-file', 'blob', spec], {
      cwd: currentRepoPath,
      encoding: 'buffer',
      maxBuffer: BLOB_MAX_BYTES,
      env: { ...fixPath(), GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' }
    });
    const buffer = stdout as unknown as Buffer;
    return { success: true, data: buffer.toString('base64'), size: buffer.length };
  } catch (error: any) {
    // cat-file fails for files that do not exist at that revision (added or deleted files)
    const message = error?.stderr?.toString?.() || error.message || 'Unknown error';
    if (/exists on disk, but not in|Not a valid object|does not exist|path .* does not exist/i.test(message)) {
      return { success: false, error: 'File does not exist at this revision' };
    }
    return { success: false, error: message };
  }
}

/** Appends an ignore rule for the file to `.gitignore` (shared) or `.git/info/exclude` (local only) */
export async function ignoreFile(filePath: string, scope: 'gitignore' | 'exclude' = 'gitignore'): Promise<{ success: boolean; alreadyIgnored?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const ignorePath = scope === 'gitignore'
      ? path.join(currentRepoPath, '.gitignore')
      : path.join(currentRepoPath, '.git', 'info', 'exclude');

    // Root-relative patterns with a leading slash match exactly this path
    const entry = `/${filePath.replace(/\\/g, '/').replace(/^\/+/, '')}`;
    let existing = '';
    if (fs.existsSync(ignorePath)) {
      existing = fs.readFileSync(ignorePath, 'utf8');
      if (existing.split('\n').some(line => line.trim() === entry)) {
        return { success: true, alreadyIgnored: true };
      }
    }
    fs.mkdirSync(path.dirname(ignorePath), { recursive: true });
    const separator = existing.length === 0 || existing.endsWith('\n') ? '' : '\n';
    fs.appendFileSync(ignorePath, `${separator}${entry}\n`);
    return { success: true, alreadyIgnored: false };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error' };
  }
}

/** Shows the file in the system file manager (Finder, Explorer...) */
export async function revealInFileManager(filePath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    let target = path.join(currentRepoPath, filePath || '');
    // Deleted (or not yet created) files: reveal the nearest existing parent folder instead
    while (!fs.existsSync(target) && target !== currentRepoPath && target !== path.dirname(target)) {
      target = path.dirname(target);
    }
    if (!fs.existsSync(target)) {
      return { success: false, error: 'Path does not exist' };
    }
    if (fs.statSync(target).isDirectory()) {
      const error = await shell.openPath(target);
      return error ? { success: false, error } : { success: true };
    }
    shell.showItemInFolder(target);
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error' };
  }
}

/** Moves/renames a file, using `git mv` for tracked files so the rename is staged */
export async function moveFile(oldPath: string, newPath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const from = oldPath.trim().replace(/\\/g, '/');
    const to = newPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (!from || !to) {
      return { success: false, error: 'Both paths are required' };
    }
    if (to.split('/').some(part => part === '..') || path.isAbsolute(newPath.trim())) {
      return { success: false, error: 'The new path must stay inside the repository' };
    }
    if (from === to) {
      return { success: false, error: 'The new path is the same as the current path' };
    }
    const source = path.join(currentRepoPath, from);
    const destination = path.join(currentRepoPath, to);
    if (!fs.existsSync(source)) {
      return { success: false, error: 'File does not exist' };
    }
    if (fs.existsSync(destination)) {
      return { success: false, error: `A file already exists at ${to}` };
    }

    fs.mkdirSync(path.dirname(destination), { recursive: true });
    if (await isTrackedFile(from)) {
      await runGitExecFile(['mv', '--', from, to], { cwd: currentRepoPath });
    } else {
      fs.renameSync(source, destination);
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface FileIndexFlags {
  assumeUnchanged: boolean;
  skipWorktree: boolean;
}

/** Reads the index flags for a tracked file (both hide local changes from `git status`) */
export async function getFileFlags(filePath: string): Promise<{ success: boolean; assumeUnchanged?: boolean; skipWorktree?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const { stdout } = await runGitExecFile(['ls-files', '-v', '--', filePath], { cwd: currentRepoPath });
    // -v prints "H path" for a normal cached file, "S" for skip-worktree,
    // and a lowercase tag ("h", "s", ...) when assume-unchanged is set
    const tag = stdout.trim().charAt(0);
    if (!tag) {
      return { success: false, error: 'File is not tracked' };
    }
    return { success: true, assumeUnchanged: tag === tag.toLowerCase(), skipWorktree: tag.toLowerCase() === 's' };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

/**
 * Lists tracked files whose local changes git is hiding from `git status`
 * (assume-unchanged or skip-worktree), so the UI can offer to clear the flags.
 */
export async function listFlaggedFiles(): Promise<{ success: boolean; files?: Array<{ path: string; assumeUnchanged: boolean; skipWorktree: boolean }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const { stdout } = await runGitExecFile(['ls-files', '-v'], { cwd: currentRepoPath, maxBuffer: DIFF_MAX_BUFFER });
    const files: Array<{ path: string; assumeUnchanged: boolean; skipWorktree: boolean }> = [];
    for (const line of stdout.split('\n')) {
      if (line.length < 3) continue;
      const tag = line.charAt(0);
      const assumeUnchanged = tag === tag.toLowerCase() && tag !== '?';
      const skipWorktree = tag.toLowerCase() === 's';
      if (!assumeUnchanged && !skipWorktree) continue;
      files.push({ path: line.substring(2), assumeUnchanged, skipWorktree });
    }
    return { success: true, files };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function setFileFlag(filePath: string, flag: 'assume-unchanged' | 'skip-worktree', enabled: boolean): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const option = `${enabled ? '--' : '--no-'}${flag === 'assume-unchanged' ? 'assume-unchanged' : 'skip-worktree'}`;
    await runGitExecFile(['update-index', option, '--', filePath], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface DiffToolTarget {
  path: string;
  /** Compare the staged version with HEAD instead of the working tree */
  staged?: boolean;
  /** Compare two revisions (e.g. "abc123^" and "abc123") instead of the working tree */
  baseRef?: string;
  targetRef?: string;
}

const NO_DIFF_TOOL_MESSAGE = 'Could not open the diff tool. Configure one with "git config diff.tool <tool>" (e.g. opendiff, vimdiff, meld).';

/** Opens the file's diff in the user's configured git diff tool (diff.tool / diff.guitool) */
export async function openDiffTool(target: DiffToolTarget): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    // Run difftool only when a tool is configured: otherwise git falls back to a terminal
    // editor that waits for input the app cannot provide
    const configuredTool = await runGitExecFile(['config', '--get-regexp', '^(diff\\.guitool|diff\\.tool)$'], { cwd: currentRepoPath })
      .then(result => result.stdout.trim().length > 0)
      .catch(() => false);
    if (!configuredTool) {
      return { success: false, error: NO_DIFF_TOOL_MESSAGE };
    }
    const args = ['difftool', '--no-prompt'];
    if (target.staged && !target.baseRef) {
      args.push('--cached');
    }
    if (target.baseRef && target.targetRef) {
      args.push(target.baseRef, target.targetRef);
    } else if (target.baseRef) {
      args.push(target.baseRef);
    }
    args.push('--', target.path);
    const { stderr } = await runGitExecFile(args, { cwd: currentRepoPath, env: getAuthEnv() });
    // Without a configured tool git prints a notice and falls through to a default (often a
    // terminal editor), reporting success anyway
    if (/diff\.tool' is not configured|No such tool|unknown tool/i.test(stderr)) {
      return { success: false, error: NO_DIFF_TOOL_MESSAGE };
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    const message = parsed.message || 'Unknown error';
    if (/external diff driver|diff tool|not found|unknown tool/i.test(message)) {
      return { success: false, error: `${NO_DIFF_TOOL_MESSAGE} Git said: ${message}` };
    }
    return { success: false, error: message, errorType: parsed.type };
  }
}

export async function deleteBranch(branchName: string, force: boolean = false): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const currentResult = await getCurrentBranch();
    if (currentResult.success && currentResult.branch === branchName) {
      return { success: false, error: `Cannot delete branch '${branchName}' because it is currently checked out.` };
    }

    const command = force ? `branch -D ${branchName}` : `branch -d ${branchName}`;
    await runGitCommand(command);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function renameBranch(oldName: string, newName: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitCommand(`branch -m "${oldName}" "${newName}"`);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function deleteRemoteBranch(remoteBranchName: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Extract remote and branch name from remote/branch format
    const parts = remoteBranchName.split('/');
    if (parts.length < 2) {
      return { success: false, error: 'Invalid remote branch format. Expected format: remote/branch' };
    }

    const remoteName = parts[0];
    const branchName = parts.slice(1).join('/'); // Handle branch names with slashes

    const repoPath = currentRepoPath;

    // Delete remote branch using git push --delete
    try {
      const { url } = await getRemoteUrl(remoteName);
      if (url) {
        const authEnv = getAuthEnv(url);
        await runGitExecFile(['push', remoteName, '--delete', branchName], {
          cwd: repoPath,
          maxBuffer: 10 * 1024 * 1024,
          env: {
            ...authEnv
          },
        });
      }
    } catch (error: any) {
      const errorMsg = error.message || '';
      // If the branch is already gone from remote, we consider it a success for the user
      // but we still want to prune our local tracking branch
      if (!errorMsg.includes('unable to delete') && !errorMsg.includes('remote ref does not exist')) {
        throw error;
      }
    }

    // Also prune the local tracking branch to be sure
    try {
      await runGitCommand(`branch -dr ${remoteName}/${branchName}`);
    } catch (e) {
      // Ignore errors if local tracking ref is already gone
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function deleteTag(tagName: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitExecFile(['tag', '-d', tagName], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function createTag(name: string, commitHash?: string, message?: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // A message makes it an annotated tag (stored as a full object with tagger/date);
    // without one it's a lightweight tag that just points at the commit
    const args = ['tag'];
    if (message && message.trim()) {
      args.push('-a', '-m', message.trim());
    }
    args.push(name);
    if (commitHash) args.push(commitHash);

    await runGitExecFile(args, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('already exists')) {
      return { success: false, error: `Tag '${name}' already exists` };
    }
    return { success: false, error: errorMsg };
  }
}

export async function pushTag(tagName: string, remote: string = 'origin'): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    await runGitExecFile(['push', remote, tagName], { env: authEnv });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function pushTags(remote: string = 'origin'): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    await runGitExecFile(['push', remote, '--tags'], { env: authEnv, signal });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  } finally {
    if (currentAbortController?.signal === signal) {
      currentAbortController = null;
    }
  }
}

export async function getRemoteTags(remote: string = 'origin'): Promise<{ success: boolean; tags?: string[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use ls-remote to list tags on the remote
    const { url } = await getRemoteUrl(remote);
    if (!url) throw new Error(`Remote '${remote}' has no URL`);

    const authEnv = getAuthEnv(url);
    const { stdout } = await runGitCommand(`ls-remote --tags --refs ${remote}`, undefined, authEnv);

    const tags = stdout.split('\n')
      .map(line => {
        const parts = line.split('\t');
        if (parts.length > 1) {
          return parts[1].replace('refs/tags/', '');
        }
        return '';
      })
      .filter(t => t);

    return { success: true, tags };
  } catch (error: any) {
    // If remote doesn't exist or fails, just return empty list or error
    return { success: false, error: error.message || 'Unknown error' };
  }
}

export async function revertFileChanges(filePath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use git checkout to revert changes (works for both modified and deleted files)

    // The -- flag tells git that everything after is a file path

    await runGitExecFile(['checkout', '--', filePath], {

      cwd: currentRepoPath!,

      maxBuffer: 10 * 1024 * 1024,

    });

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getConflictedFiles(): Promise<{ success: boolean; files?: ConflictedFile[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Check if we're in a merge or rebase state
    const mergeHeadPath = path.join(currentRepoPath, '.git', 'MERGE_HEAD');
    const rebaseMergePath = path.join(currentRepoPath, '.git', 'rebase-merge');
    const rebaseApplyPath = path.join(currentRepoPath, '.git', 'rebase-apply');
    const cherryPickHeadPath = path.join(currentRepoPath, '.git', 'CHERRY_PICK_HEAD');

    if (!fs.existsSync(mergeHeadPath) && !fs.existsSync(rebaseMergePath) && !fs.existsSync(rebaseApplyPath) && !fs.existsSync(cherryPickHeadPath)) {
      // Not in a known conflict state, but we can still check for unmerged files
      // return { success: false, error: 'Not in a merge or rebase state' };
    }

    // Get conflicted files using git status --porcelain
    // Conflicted files have status codes like: UU (both modified), AA (both added), DD (both deleted), AU, UA, DU, UD, etc.
    const { stdout } = await runGitCommand('status --porcelain');
    const conflictedFiles: ConflictedFile[] = [];

    for (const line of stdout.trim().split('\n').filter(l => l)) {
      const match = line.match(/^(.{1,2})\s+(.+)$/);
      if (match) {
        let status = match[1];
        let filePath = match[2];

        // Remove quotes if present
        if ((filePath.startsWith('"') && filePath.endsWith('"')) ||
          (filePath.startsWith("'") && filePath.endsWith("'"))) {
          filePath = filePath.slice(1, -1);
        }

        // Ensure status is always 2 characters
        if (status.length === 1) {
          status = ' ' + status;
        }

        const indexStatus = status[0];
        const worktreeStatus = status[1];

        // Check if this is a conflicted file (unmerged)
        // U = unmerged, A = added, D = deleted
        // UU = both modified, AA = both added, DD = both deleted, AU/UA = one added one modified, etc.
        if ((indexStatus === 'U' || indexStatus === 'A' || indexStatus === 'D') &&
          (worktreeStatus === 'U' || worktreeStatus === 'A' || worktreeStatus === 'D')) {

          let type: ConflictedFile['type'] = 'unknown';

          if (indexStatus === 'D' && worktreeStatus === 'D') type = 'both-deleted';
          else if (indexStatus === 'A' && worktreeStatus === 'U') type = 'added-by-us'; // AU
          else if (indexStatus === 'U' && worktreeStatus === 'D') type = 'deleted-by-them'; // UD
          else if (indexStatus === 'U' && worktreeStatus === 'A') type = 'added-by-them'; // UA
          else if (indexStatus === 'D' && worktreeStatus === 'U') type = 'deleted-by-us'; // DU
          else if (indexStatus === 'A' && worktreeStatus === 'A') type = 'both-added'; // AA
          else if (indexStatus === 'U' && worktreeStatus === 'U') type = 'both-modified'; // UU

          // Skip if both are deleted (DD) as there's nothing to resolve? 
          // Actually user might want to acknowledge it. But typically git status handles it.
          // Let's include it so UI can show it if needed.

          conflictedFiles.push({ path: filePath, type });
        }
      }
    }

    return { success: true, files: conflictedFiles };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function resolveConflict(filePath: string, decision: 'keep' | 'delete'): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    if (decision === 'delete') {
      await runGitExecFile(['rm', '--', filePath], {
        cwd: currentRepoPath,
        maxBuffer: 10 * 1024 * 1024,
      });
    } else {
      // keep means we add the file (accepting the content currently in worktree or index)
      await runGitExecFile(['add', '--', filePath], {
        cwd: currentRepoPath,
        maxBuffer: 10 * 1024 * 1024,
      });
    }
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function abortMerge(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Check if we're in a merge state
    const mergeHeadPath = path.join(currentRepoPath, '.git', 'MERGE_HEAD');
    if (!fs.existsSync(mergeHeadPath)) {
      return { success: false, error: 'Not in a merge state' };
    }

    await runGitExecFile(['merge', '--abort'], {

      cwd: currentRepoPath!,

      maxBuffer: 10 * 1024 * 1024,

    });



    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function abortConflict(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const rebaseMergePath = path.join(currentRepoPath, '.git', 'rebase-merge');
    const rebaseApplyPath = path.join(currentRepoPath, '.git', 'rebase-apply');
    const cherryPickHeadPath = path.join(currentRepoPath, '.git', 'CHERRY_PICK_HEAD');
    const mergeHeadPath = path.join(currentRepoPath, '.git', 'MERGE_HEAD');

    if (fs.existsSync(rebaseMergePath) || fs.existsSync(rebaseApplyPath)) {
      await runGitExecFile(['rebase', '--abort'], { cwd: currentRepoPath, maxBuffer: 10 * 1024 * 1024 });
    } else if (fs.existsSync(cherryPickHeadPath)) {
      await runGitExecFile(['cherry-pick', '--abort'], { cwd: currentRepoPath, maxBuffer: 10 * 1024 * 1024 });
    } else if (fs.existsSync(mergeHeadPath)) {
      await runGitExecFile(['merge', '--abort'], { cwd: currentRepoPath, maxBuffer: 10 * 1024 * 1024 });
    } else {
      return { success: false, error: 'No active conflict operation found to abort' };
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function openFileInDefaultEditor(filePath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    const fullPath = path.join(currentRepoPath, filePath);
    const error = await shell.openPath(fullPath);
    if (error) throw new Error(error);
    return { success: true };
  } catch (openError: any) {
    try {
      if (!currentRepoPath) return { success: false, error: 'No repository open' };
      const fullPath = path.join(currentRepoPath, filePath);
      const platform = process.platform;
      const command = platform === 'win32' ? `start "" "${fullPath}"` : platform === 'darwin' ? `open "${fullPath}"` : `xdg-open "${fullPath}"`;
      await execAsync(command, { maxBuffer: 10 * 1024 * 1024 });
      return { success: true };
    } catch (e: any) {
      return { success: false, error: e.message || 'Failed to open file' };
    }
  }
}

export async function openFileInMergeTool(filePath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  const signal = startOperation();
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const fullPath = path.join(currentRepoPath, filePath);
    if (!fs.existsSync(fullPath)) {
      return { success: false, error: 'File does not exist' };
    }

    // First, check if user has configured a custom merge tool
    const customMergeToolPath = settingsService.getMergeToolPath();
    let handled = false;

    if (customMergeToolPath && fs.existsSync(customMergeToolPath)) {
      try {
        if (process.platform === 'darwin' && customMergeToolPath.endsWith('.app')) {
          await execAsync(`open -a "${customMergeToolPath}" "${fullPath}"`, { signal });
        } else {
          await execFileAsync(customMergeToolPath, [fullPath], { cwd: currentRepoPath!, maxBuffer: 10*1024*1024, signal });
        }
        return { success: true };
      } catch (customToolError: any) {
        if (signal?.aborted) throw new Error('Operation aborted');
        console.warn('Custom merge tool failed, trying alternatives:', customToolError.message);
      }
    }

    // Second, if no custom tool worked, check if a formal git merge.tool is configured
    try {
      const { stdout } = await runGitExecFile(['config', 'merge.tool'], { cwd: currentRepoPath! });
      if (stdout.trim()) {
        try {
          await runGitExecFile(['mergetool', '--no-prompt', '--', filePath], { cwd: currentRepoPath!, maxBuffer: 10*1024*1024, signal });
          return { success: true };
        } catch (mergetoolError: any) {
          if (signal?.aborted) throw new Error('Operation aborted');
          console.warn('git mergetool failed:', mergetoolError.message);
        }
      }
    } catch (e) {
      // Configuration not found, skip git mergetool completely so node doesn't hang on vimdiff
    }

    // Final Fallback: just open the file normally in the OS!
    try {
      const error = await shell.openPath(fullPath);
      if (error) throw new Error(error);
      return { success: true };
    } catch (openError: any) {
      const platform = process.platform;
      const command = platform === 'win32' ? `start "" "${fullPath}"` : platform === 'darwin' ? `open "${fullPath}"` : `xdg-open "${fullPath}"`;
      await execAsync(command, { maxBuffer: 10 * 1024 * 1024, signal });
      return { success: true };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function deleteFile(filePath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Delete the file from the filesystem
    const fullPath = path.join(currentRepoPath, filePath);
    if (fs.existsSync(fullPath)) {
      fs.unlinkSync(fullPath);
      return { success: true };
    } else {
      return { success: false, error: 'File does not exist' };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getTagsForCommit(commitHash: string): Promise<{ success: boolean; tags?: string[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand(`tag --points-at ${commitHash}`);
    const tags = stdout
      .split('\n')
      .map((line: string) => line.trim())
      .filter((line: string) => line);

    return { success: true, tags };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

/**
 * Tests if Git can authenticate to a remote using built-in credential mechanisms
 * (credential helper, SSH keys, etc.) without explicit credentials
 */
export async function testGitCredentials(remoteUrl: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Try git ls-remote without explicit credentials
    // Git will use credential helper, SSH keys, or prompt
    // We rely on getAuthEnv to inject known credentials if available, otherwise fallback to system.

    const authEnv = getAuthEnv(remoteUrl);

    await runGitCommand(`ls-remote "${remoteUrl}"`, undefined, authEnv);
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || String(error);
    const errorCode = error.code;

    // Check for authentication-related errors
    if (errorCode === 128 ||
      errorMsg.includes('Authentication failed') ||
      errorMsg.includes('fatal: could not read Username') ||
      errorMsg.includes('fatal: could not read Password') ||
      errorMsg.includes('Permission denied') ||
      errorMsg.includes('401') ||
      errorMsg.includes('403') ||
      errorMsg.includes('Unauthorized')) {
      return { success: false, error: 'Git credential system could not authenticate' };
    }

    // For other errors, return failure but don't assume it's auth-related
    return { success: false, error: errorMsg };
  }
}


export async function rebaseBranch(branch: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitExecFile(['rebase', branch], { cwd: currentRepoPath! });
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('conflict') || errorMsg.includes('resolve all conflicts')) {
      // This is expected for conflicts
      return { success: false, error: 'Rebase paused due to conflicts' };
    }
    return { success: false, error: errorMsg };
  }
}

export async function abortRebase(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('rebase --abort');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function continueRebase(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    // We need to set GIT_EDITOR to true (or cat) to handle "resolved" commits that might pop up an editor
    // but typically continue just goes.
    // However, if there are changes, it might ask for commit message.
    await runGitCommand('rebase --continue', undefined, { GIT_EDITOR: 'true' });
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('conflict') || errorMsg.includes('resolve all conflicts')) {
      return { success: false, error: 'Rebase paused due to conflicts' };
    }
    return { success: false, error: errorMsg };
  }
}

export async function getRebaseStatus(): Promise<{ success: boolean; inProgress: boolean; currentStep?: number; totalSteps?: number; stoppedMessage?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open', inProgress: false };
    }

    const rebaseMergePath = path.join(currentRepoPath, '.git', 'rebase-merge');
    const rebaseApplyPath = path.join(currentRepoPath, '.git', 'rebase-apply');

    if (fs.existsSync(rebaseMergePath)) {
      // Interactive or merge-based rebase
      let current = 0;
      let total = 0;
      let stoppedMessage: string | undefined;
      try {
        const msgNum = fs.readFileSync(path.join(rebaseMergePath, 'msgnum'), 'utf8').trim();
        const end = fs.readFileSync(path.join(rebaseMergePath, 'end'), 'utf8').trim();
        current = parseInt(msgNum, 10);
        total = parseInt(end, 10);
        
        try {
          const stoppedSha = fs.readFileSync(path.join(rebaseMergePath, 'stopped-sha'), 'utf8').trim();
          if (stoppedSha) {
            const { stdout } = await runGitExecFile(['log', '-1', '--pretty=%s', stoppedSha], { cwd: currentRepoPath! });
            stoppedMessage = stdout.trim();
          }
        } catch (e) { /* ignore */ }
      } catch (e) {
        // ignore parsing errors
      }
      return { success: true, inProgress: true, currentStep: current, totalSteps: total, stoppedMessage };
    } else if (fs.existsSync(rebaseApplyPath)) {
      // Apply based rebase
      let current = 0;
      let total = 0;
      let stoppedMessage: string | undefined;
      try {
        const next = fs.readFileSync(path.join(rebaseApplyPath, 'next'), 'utf8').trim();
        const last = fs.readFileSync(path.join(rebaseApplyPath, 'last'), 'utf8').trim();
        current = parseInt(next, 10);
        total = parseInt(last, 10);

        try {
          const originalCommit = fs.readFileSync(path.join(rebaseApplyPath, 'original-commit'), 'utf8').trim();
          if (originalCommit) {
            const { stdout } = await runGitExecFile(['log', '-1', '--pretty=%s', originalCommit], { cwd: currentRepoPath! });
            stoppedMessage = stdout.trim();
          }
        } catch (e) { /* ignore */ }
      } catch (e) {
        // ignore
      }
      return { success: true, inProgress: true, currentStep: current, totalSteps: total, stoppedMessage };
    }

    return { success: true, inProgress: false };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error', inProgress: false };
  }
}

export async function revertCommit(commitHash: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Attempt revert
    // Use --no-edit to avoid launching editor for commit message (uses default)
    try {
      await runGitCommand(`revert --no-edit ${commitHash}`);
      return { success: true };
    } catch (revertError: any) {
      // Check if we are in a conflict state
      const conflictedResult = await getConflictedFiles();

      if (conflictedResult.success && conflictedResult.files && conflictedResult.files.length > 0) {
        return { success: false, error: 'Revert conflict detected. Please resolve conflicts.' };
      }

      return { success: false, error: revertError.message || revertError.stderr || 'Revert failed' };
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function resetCommits(commitHash: string, mode: 'soft' | 'mixed' | 'hard'): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    await runGitCommand(`reset --${mode} ${commitHash}`);
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getRevertStatus(): Promise<{ success: boolean; inProgress: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open', inProgress: false };
    }
    const revertHeadPath = path.join(currentRepoPath, '.git', 'REVERT_HEAD');
    return { success: true, inProgress: fs.existsSync(revertHeadPath) };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error', inProgress: false };
  }
}

export async function abortRevert(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('revert --abort');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function continueRevert(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('revert --continue', undefined, { GIT_EDITOR: 'true' });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

/**
 * Cherry-picks a single commit, or every commit from `fromCommitHash` up to and
 * including `toCommitHash` (applied oldest first). The start commit is included,
 * so `A..B` here means "A through B" rather than git's exclusive range.
 */
export async function cherryPick(fromCommitHash: string, toCommitHash?: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    const cwd = currentRepoPath;
    const to = toCommitHash && toCommitHash.trim();

    // -x appends "(cherry picked from commit ...)" to the message
    if (!to) {
      await runGitExecFile(['cherry-pick', '-x', fromCommitHash], { cwd });
      return { success: true };
    }

    try {
      // "<from>^..<to>" includes <from> itself
      await runGitExecFile(['cherry-pick', '-x', `${fromCommitHash}^..${to}`], { cwd });
      return { success: true };
    } catch (rangeError: any) {
      const msg = rangeError.message || '';
      // A root commit has no parent, so "<from>^" does not resolve: build the list ourselves
      if (!/unknown revision|bad revision|ambiguous argument/i.test(msg)) {
        throw rangeError;
      }
      const { stdout } = await runGitExecFile(['rev-list', '--reverse', '--topo-order', `${fromCommitHash}..${to}`], { cwd });
      const hashes = stdout.split('\n').map(h => h.trim()).filter(Boolean);

      // Only include the root commit itself when it is not already on the current branch
      // (picking it again would produce an empty commit and stop the cherry-pick)
      let startIsOnHead = false;
      try {
        await runGitExecFile(['merge-base', '--is-ancestor', fromCommitHash, 'HEAD'], { cwd });
        startIsOnHead = true;
      } catch (e) {
        startIsOnHead = false;
      }
      const commits = startIsOnHead ? hashes : [fromCommitHash, ...hashes];
      if (commits.length === 0) {
        return { success: false, error: 'No commits found in the selected range' };
      }
      await runGitExecFile(['cherry-pick', '-x', ...commits], { cwd });
      return { success: true };
    }
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('conflict') || errorMsg.includes('after resolving the conflicts')) {
      return { success: false, error: 'Cherry-pick paused due to conflicts', errorType: 'CherryPickConflictError' };
    }
    return { success: false, error: errorMsg };
  }
}

export async function abortCherryPick(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('cherry-pick --abort');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function continueCherryPick(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('cherry-pick --continue', undefined, { GIT_EDITOR: 'true' });
    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('conflict') || errorMsg.includes('resolve all conflicts')) {
      // Check if it's actually an empty commit error which contains "conflict resolution" text
      if (errorMsg.includes('The previous cherry-pick is now empty')) {
        // If empty, we can't continue a commit, so we must skip/reset or allow empty.
        // Usually usually users want to skip if it's already included.
        // Let's try to run with --allow-empty? Or just fail with specific message?
        return { success: false, error: 'The cherry-pick resulted in an empty commit (changes already exist?). Try aborting.' };
      }
      return { success: false, error: 'Cherry-pick paused due to conflicts' };
    }
    return { success: false, error: errorMsg };
  }
}

export async function skipCherryPick(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }
    await runGitCommand('cherry-pick --skip');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getCherryPickStatus(): Promise<{ success: boolean; inProgress: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open', inProgress: false };
    }
    const cherryPickHeadPath = path.join(currentRepoPath, '.git', 'CHERRY_PICK_HEAD');
    return { success: true, inProgress: fs.existsSync(cherryPickHeadPath) };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error', inProgress: false };
  }
}

export interface RebaseTodoItem {
  action: 'pick' | 'reword' | 'edit' | 'squash' | 'fixup' | 'drop';
  hash: string;
  message: string;
}

export async function getCommitsForInteractiveRebase(targetBranch: string): Promise<{ success: boolean; commits?: RebaseTodoItem[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Get list of commits to be rebased: targetBranch..HEAD
    const { stdout } = await runGitCommand(`log ${targetBranch}..HEAD --pretty=format:"%H %s" --reverse`);

    const commits: RebaseTodoItem[] = stdout.split('\n').filter(l => l.trim()).map(line => {
      const parts = line.split(' ');
      const hash = parts[0];
      const message = parts.slice(1).join(' ');
      return {
        action: 'pick', // default action
        hash,
        message
      };
    });

    return { success: true, commits };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function performInteractiveRebase(targetBranch: string, todoLines: string[]): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Write todo list to temp file
    const tempTodoPath = path.join(currentRepoPath, '.git', 'rebase-todo-temp');
    fs.writeFileSync(tempTodoPath, todoLines.join('\n'));

    // Construct command to copy temp file to GIT_SEQUENCE_EDITOR argument
    // On Windows, use a node script to be safe across shells
    const nodeScript = `const fs = require('fs'); fs.copyFileSync('${tempTodoPath.replace(/\\/g, '\\\\')}', process.argv[2]);`;
    const editorCmd = `node -e "${nodeScript}"`;

    // We use process.argv[2] because git runs: EDITOR file
    // node -e "..." file
    // argv[0] is node, argv[1] is -e (or similar), argv[2] should be the file path?
    // Wait, node -e script_content arg1
    // inside script: process.argv[0] is node, process.argv[1] is the script content?
    // Let's verify node -e behavior.

    // Actually simpler: GIT_SEQUENCE_EDITOR="cp ${tempTodoPath} "
    // But cross platform...

    // Let's stick to node but be careful about argv.
    // node -e "console.log(process.argv)" a b
    // Output: [node_path, '-e', 'a', 'b']? No.
    // [node_path, a, b]?

    // I'll use a small intermediate JS file to be sure.
    const helperScriptPath = path.join(currentRepoPath, '.git', 'rebase-helper.js');
    const helperScript = `
      const fs = require('fs');
      const src = process.env.TEMP_TODO;
      const dest = process.argv[2]; // argv[0] is node, argv[1] is script path, argv[2] is the file passed by git
      fs.copyFileSync(src, dest);
    `;
    fs.writeFileSync(helperScriptPath, helperScript);

    const env = {
      TEMP_TODO: tempTodoPath,
      // Use our helper to replace the todo list
      GIT_SEQUENCE_EDITOR: `node "${helperScriptPath.replace(/\\/g, '\\\\')}"`,
      // Prevent git from opening an editor for squash/amend actions (auto-accept default)
      GIT_EDITOR: 'node -e "process.exit(0)"'
    };

    await runGitCommand(`rebase -i ${targetBranch}`, undefined, env);

    // Cleanup
    if (fs.existsSync(tempTodoPath)) fs.unlinkSync(tempTodoPath);
    if (fs.existsSync(helperScriptPath)) fs.unlinkSync(helperScriptPath);

    return { success: true };
  } catch (error: any) {
    const errorMsg = error.message || error.stderr || 'Unknown error';
    if (errorMsg.includes('conflict') || errorMsg.includes('resolve all conflicts')) {
      return { success: false, error: 'Rebase paused due to conflicts' };
    }
    return { success: false, error: errorMsg };
  }
}

export async function getFilesChurn(limit: number = 20): Promise<{ success: boolean; files?: Array<{ path: string; changes: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // Use git log with --name-only, empty format, and merge filter to count file occurrences
    const { stdout } = await runGitCommand('log --name-only --format="" --no-merges');

    const fileCountMap = new Map<string, number>();
    const lines = stdout.split('\n');

    for (const line of lines) {
      const filePath = line.trim();
      if (filePath) {
        fileCountMap.set(filePath, (fileCountMap.get(filePath) || 0) + 1);
      }
    }

    const sortedFiles = Array.from(fileCountMap.entries())
      .map(([path, changes]) => ({ path, changes }))
      .sort((a, b) => b.changes - a.changes)
      .slice(0, limit);

    return { success: true, files: sortedFiles };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getCommitActivity(): Promise<{ success: boolean; activity?: Array<{ day: number; hour: number; count: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('log --format="%ad" --date=iso');
    const lines = stdout.split('\n').filter(l => l.trim());

    const activityMap = new Map<string, number>();

    for (const line of lines) {
      const date = new Date(line);
      if (!isNaN(date.getTime())) {
        const day = date.getDay(); // 0 is Sunday, 6 is Saturday
        const hour = date.getHours();
        const key = `${day}-${hour}`;
        activityMap.set(key, (activityMap.get(key) || 0) + 1);
      }
    }

    const activity = Array.from(activityMap.entries()).map(([key, count]) => {
      const [day, hour] = key.split('-').map(Number);
      return { day, hour, count };
    });

    return { success: true, activity };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getTopContributors(limit: number = 10): Promise<{ success: boolean; contributors?: Array<{ name: string; commits: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('shortlog -sn --all');

    const contributors = stdout
      .split('\n')
      .filter(line => line.trim())
      .map(line => {
        const match = line.match(/^\s*(\d+)\s+(.+)$/);
        if (match) {
          return {
            commits: parseInt(match[1], 10),
            name: match[2].trim()
          };
        }
        return null;
      })
      .filter(c => c !== null)
      .slice(0, limit) as Array<{ name: string; commits: number }>;

    return { success: true, contributors };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getCodebaseGrowth(): Promise<{ success: boolean; growth?: Array<{ date: string; additions: number; deletions: number; totalLines: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // This command gets number of additions/deletions per file per commit, along with the date
    const { stdout } = await runGitCommand('log --numstat --format="%ad" --date=short --reverse');

    const lines = stdout.split('\n');
    let currentDate = '';

    // Group by date to reduce data points
    const growthMap = new Map<string, { additions: number; deletions: number }>();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // If the line looks like a date (e.g. 2023-10-25)
      if (/^\s*\d{4}-\d{2}-\d{2}\s*$/.test(trimmed)) {
        currentDate = trimmed;
        if (!growthMap.has(currentDate)) {
          growthMap.set(currentDate, { additions: 0, deletions: 0 });
        }
        continue;
      }

      // If it's a numstat line: "additions\tdeletions\tfile"
      const parts = trimmed.split(/\s+/);
      if (parts.length >= 2 && currentDate) {
        // - indicates binary files, which we ignore for line counts
        if (parts[0] === '-' || parts[1] === '-') continue;

        const additions = parseInt(parts[0], 10);
        const deletions = parseInt(parts[1], 10);

        if (!isNaN(additions) && !isNaN(deletions)) {
          const current = growthMap.get(currentDate)!;
          current.additions += additions;
          current.deletions += deletions;
        }
      }
    }

    let totalLines = 0;
    const growth = Array.from(growthMap.entries())
      .map(([date, stats]) => {
        totalLines += (stats.additions - stats.deletions);
        // Ensure totalLines doesn't go negative conceptually (though git could start with deletes if rebasing weirdly)
        if (totalLines < 0) totalLines = 0;
        return {
          date,
          additions: stats.additions,
          deletions: stats.deletions,
          totalLines
        };
      });

    return { success: true, growth };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function getFileTypeDistribution(): Promise<{ success: boolean; distribution?: Array<{ type: string; count: number }>; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const { stdout } = await runGitCommand('ls-tree -r HEAD --name-only');
    const lines = stdout.split('\n').filter(l => l.trim());

    const extMap = new Map<string, number>();

    for (const filePath of lines) {
      // Find the last dot to get extension
      const lastDotIndex = filePath.lastIndexOf('.');
      let type = 'Other';

      if (lastDotIndex > 0 && lastDotIndex < filePath.length - 1) {
        const ext = filePath.substring(lastDotIndex + 1).toLowerCase();
        // Ignore known hidden or binary or unimportant extensions if we want, but let's map them
        if (ext.length <= 5 && /^[a-z0-9]+$/.test(ext)) {
          type = '.' + ext;
        }
      }

      extMap.set(type, (extMap.get(type) || 0) + 1);
    }

    // Sort logic to handle "Other" and biggest first
    const distribution = Array.from(extMap.entries())
      .map(([type, count]) => ({ type, count }))
      .sort((a, b) => b.count - a.count);

    // Group small extensions into "Other"? Let's just return all or top 20
    const top20 = distribution.slice(0, 20);

    return { success: true, distribution: top20 };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface BlameLine {
  commitHash: string;
  author: string;
  date: string;
  lineNo: number;
  content: string;
}

export async function getFileBlame(filePath: string, commitHash?: string): Promise<{ success: boolean; blame?: BlameLine[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const command = commitHash
      ? `blame --line-porcelain ${commitHash} -- "${filePath}"`
      : `blame --line-porcelain -- "${filePath}"`;

    const { stdout } = await runGitCommand(command);
    if (!stdout.trim()) {
      return { success: true, blame: [] };
    }

    const lines = stdout.split('\n');
    const result: BlameLine[] = [];
    let currentLine: Partial<BlameLine> = {};

    for (const line of lines) {
      if (line.startsWith('\t')) {
        currentLine.content = line.substring(1);
        if (currentLine.commitHash && currentLine.lineNo) {
          result.push({
            commitHash: currentLine.commitHash,
            author: currentLine.author || 'Unknown',
            date: currentLine.date || new Date().toISOString(),
            lineNo: currentLine.lineNo,
            content: currentLine.content
          });
        }
        currentLine = {};
      } else if (!currentLine.commitHash && /^[0-9a-f]{40} \d+ \d+/.test(line)) {
        const parts = line.split(' ');
        currentLine.commitHash = parts[0];
        currentLine.lineNo = parseInt(parts[2], 10);
      } else if (line.startsWith('author ')) {
        currentLine.author = line.substring(7);
      } else if (line.startsWith('author-time ')) {
        const timestamp = parseInt(line.substring(12), 10);
        currentLine.date = new Date(timestamp * 1000).toISOString();
      }
    }

    return { success: true, blame: result };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

// -----------------------------------------------------------------------------
// Git Flow Integration
// -----------------------------------------------------------------------------

export async function checkGitFlowInitialized(): Promise<{ success: boolean; initialized?: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    try {
      // Check if gitflow prefixes are defined in the config
      const { stdout } = await runGitCommand('config --get-regexp ^gitflow\\.prefix');
      return { success: true, initialized: stdout.trim().length > 0 };
    } catch {
      return { success: true, initialized: false }; // Non-zero exit code means no config found
    }
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function initializeGitFlow(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    // Find the primary branch (main or master)
    let masterBranch = 'main';
    try {
      await runGitCommand('show-ref --verify refs/heads/main');
    } catch {
      try {
        await runGitCommand('show-ref --verify refs/heads/master');
        masterBranch = 'master';
      } catch {
        // Neither exists, maybe it's completely empty or another name. Default to main.
      }
    }

    // Set standard gitflow config variables
    await runGitCommand(`config gitflow.branch.master ${masterBranch}`);
    await runGitCommand('config gitflow.branch.develop develop');
    await runGitCommand('config gitflow.prefix.feature feature/');
    await runGitCommand('config gitflow.prefix.bugfix bugfix/');
    await runGitCommand('config gitflow.prefix.release release/');
    await runGitCommand('config gitflow.prefix.hotfix hotfix/');
    await runGitCommand('config gitflow.prefix.support support/');
    await runGitCommand('config gitflow.prefix.versiontag ""');

    // Create develop branch from master if it doesn't exist
    try {
      await runGitCommand('show-ref --verify refs/heads/develop');
    } catch {
      await runGitCommand(`branch develop ${masterBranch}`);
    }
    
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export type GitFlowBranchType = 'feature' | 'bugfix' | 'release' | 'hotfix' | 'support';

export async function startGitFlowBranch(type: GitFlowBranchType, name: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    let baseBranchCmd = "config --get gitflow.branch.develop";
    if (type === 'hotfix') {
      baseBranchCmd = "config --get gitflow.branch.master";
    }

    let baseBranch = 'develop';
    if (type === 'hotfix') baseBranch = 'main';

    try {
      const { stdout } = await runGitCommand(baseBranchCmd);
      if (stdout.trim()) baseBranch = stdout.trim();
    } catch {
      // Config not found, fallback to defaults
    }
    
    await runGitCommand(`checkout -b ${type}/${name} ${baseBranch}`);
    
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function finishGitFlowBranch(type: GitFlowBranchType, name: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    let developBranch = 'develop';
    let masterBranch = 'main';
    
    try {
      const { stdout: devOut } = await runGitCommand("config --get gitflow.branch.develop");
      if (devOut.trim()) developBranch = devOut.trim();
      const { stdout: masterOut } = await runGitCommand("config --get gitflow.branch.master");
      if (masterOut.trim()) masterBranch = masterOut.trim();
    } catch {}

    const env = { 
      GIT_MERGE_AUTOEDIT: 'no',
      GIT_EDITOR: 'node -e "process.exit(0)"' 
    };
    
    const targetBranch = `${type}/${name}`;

    if (type === 'feature' || type === 'bugfix' || type === 'support') {
      await runGitCommand(`checkout ${developBranch}`, currentRepoPath, env);
      await runGitCommand(`merge --no-ff "${targetBranch}"`, currentRepoPath, env);
      await runGitCommand(`branch -d "${targetBranch}"`, currentRepoPath, env);
    } else if (type === 'release' || type === 'hotfix') {
      await runGitCommand(`checkout ${masterBranch}`, currentRepoPath, env);
      await runGitCommand(`merge --no-ff "${targetBranch}"`, currentRepoPath, env);
      
      try {
        await runGitCommand(`tag -a "${name}" -m "Finish ${type} ${name}"`, currentRepoPath, env);
      } catch {}

      await runGitCommand(`checkout ${developBranch}`, currentRepoPath, env);
      await runGitCommand(`merge --no-ff "${targetBranch}"`, currentRepoPath, env);
      await runGitCommand(`branch -d "${targetBranch}"`, currentRepoPath, env);
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

// -----------------------------------------------------------------------------
// Git Submodules Integration
// -----------------------------------------------------------------------------

export interface SubmoduleStatus {
  name: string;
  path: string;
  url: string;
  commitHash: string;
  status: 'synced' | 'out-of-sync' | 'uninitialized' | 'conflict' | 'unknown';
}

export async function getSubmodules(): Promise<{ success: boolean; submodules?: SubmoduleStatus[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    const urlMap = new Map<string, string>();
    try {
      const { stdout: configOut } = await runGitCommand('config --file .gitmodules --get-regexp path');
      const lines = configOut.split('\n').filter(Boolean);
      for (const line of lines) {
        const match = line.match(/^submodule\.(.+)\.path\s+(.+)$/);
        if (match) {
          const [, name, smPath] = match;
          try {
            const { stdout: urlOut } = await runGitCommand(`config --file .gitmodules --get submodule.${name}.url`);
            urlMap.set(smPath.trim(), urlOut.trim());
          } catch {}
        }
      }
    } catch {
      // Likely no .gitmodules file present
      return { success: true, submodules: [] };
    }

    const { stdout: statusOut } = await runGitCommand('submodule status');
    const smLines = statusOut.split('\n').filter(Boolean);
    const submodules: SubmoduleStatus[] = smLines.map(line => {
      const statusChar = line.charAt(0);
      const parts = line.substring(1).trim().split(' ');
      const commitHash = parts[0] ? parts[0].substring(0, 7) : '';
      const smPath = parts[1] || '';
      
      let status: SubmoduleStatus['status'] = 'synced';
      if (statusChar === '+') status = 'out-of-sync';
      else if (statusChar === '-') status = 'uninitialized';
      else if (statusChar === 'U') status = 'conflict';
      else if (statusChar !== ' ') status = 'unknown';

      return {
        name: smPath.split('/').pop() || smPath,
        path: smPath,
        url: urlMap.get(smPath) || '',
        commitHash,
        status
      };
    });

    return { success: true, submodules };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function addSubmodule(url: string, smPath: string, applyConfigs: boolean = false): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    await runGitCommand(`submodule add "${url}" "${smPath}"`);
    
    if (applyConfigs) {
      await runGitCommand('config --local submodule.recurse true').catch(() => {});
      await runGitCommand('config --local push.recurseSubmodules on-demand').catch(() => {});
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function updateSubmodules(): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    await runGitCommand('submodule update --init --recursive');
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function removeSubmodule(smPath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    
    // 1. Deinit
    await runGitCommand(`submodule deinit -f -- "${smPath}"`).catch(() => {});
    
    // 2. Remove from index via git rm
    await runGitCommand(`rm -f "${smPath}"`).catch(() => {});
    
    // 3. Purge cache physically native to Node
    const absoluteDotGitModulesPath = path.join(currentRepoPath, '.git', 'modules', smPath);
    if (fs.existsSync(absoluteDotGitModulesPath)) {
      await fs.promises.rm(absoluteDotGitModulesPath, { recursive: true, force: true });
    }

    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface WorktreeInfo {
  path: string;
  head: string;
  branch?: string;
  bare: boolean;
  detached: boolean;
  main: boolean;
  current: boolean;
  locked?: string;
  prunable?: string;
}

export interface AddWorktreeOptions {
  path: string;
  branch?: string;
  newBranch?: string;
  startPoint?: string;
  detach?: boolean;
}

const noRepoError = { success: false, error: 'No repository open' } as const;

// Expand ~, resolve relative paths against the open repo, and normalize for comparisons
function resolveWorktreePath(p: string): string {
  let resolved = (p || '').trim();
  if (resolved.startsWith('~')) {
    resolved = path.join(os.homedir(), resolved.slice(1));
  }
  if (!path.isAbsolute(resolved) && currentRepoPath) {
    resolved = path.join(currentRepoPath, resolved);
  }
  return path.resolve(resolved);
}

function isSameDir(a: string, b: string): boolean {
  const norm = (p: string) => {
    try {
      return fs.realpathSync(p);
    } catch {
      return p;
    }
  };
  return norm(a) === norm(b);
}

export async function getWorktrees(): Promise<{ success: boolean; worktrees?: WorktreeInfo[]; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    const { stdout } = await runGitCommand('worktree list --porcelain');

    const worktrees: WorktreeInfo[] = [];
    let entry: WorktreeInfo | null = null;
    for (const rawLine of stdout.split('\n')) {
      const line = rawLine.trim();
      if (!line) {
        if (entry) {
          worktrees.push(entry);
          entry = null;
        }
        continue;
      }
      const spaceIdx = line.indexOf(' ');
      const key = spaceIdx === -1 ? line : line.slice(0, spaceIdx);
      const value = spaceIdx === -1 ? '' : line.slice(spaceIdx + 1);

      if (key === 'worktree') {
        if (entry) worktrees.push(entry);
        entry = {
          path: resolveWorktreePath(value),
          head: '',
          bare: false,
          detached: false,
          main: worktrees.length === 0,
          current: false,
        };
      } else if (entry) {
        switch (key) {
          case 'HEAD':
            entry.head = value;
            break;
          case 'branch':
            entry.branch = value.replace(/^refs\/heads\//, '');
            break;
          case 'detached':
            entry.detached = true;
            break;
          case 'bare':
            entry.bare = true;
            break;
          case 'locked':
            entry.locked = value;
            break;
          case 'prunable':
            entry.prunable = value;
            break;
        }
      }
    }
    if (entry) worktrees.push(entry);

    if (currentRepoPath) {
      for (const wt of worktrees) {
        wt.current = isSameDir(wt.path, currentRepoPath);
      }
    }

    return { success: true, worktrees };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function addWorktree(options: AddWorktreeOptions): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    const wtPath = resolveWorktreePath(options.path || '');
    if (!wtPath || wtPath === path.parse(wtPath).root) {
      return { success: false, error: 'A valid worktree path is required' };
    }

    const args = ['worktree', 'add'];
    if (options.detach) {
      args.push('--detach');
    } else if (options.newBranch) {
      args.push('-b', options.newBranch);
    }
    args.push(wtPath);
    if (options.startPoint) {
      args.push(options.startPoint);
    } else if (options.branch) {
      args.push(options.branch);
    }

    await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: 10 * 1024 * 1024 });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function removeWorktree(wtPath: string, force: boolean = false): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    const resolved = resolveWorktreePath(wtPath);
    if (isSameDir(resolved, currentRepoPath)) {
      return { success: false, error: 'Cannot remove the currently open worktree. Open a different worktree first.' };
    }

    const args = ['worktree', 'remove'];
    if (force) args.push('--force');
    args.push(resolved);
    await runGitExecFile(args, { cwd: currentRepoPath, maxBuffer: 10 * 1024 * 1024 });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function lockWorktree(wtPath: string, reason?: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    const args = ['worktree', 'lock'];
    if (reason && reason.trim()) args.push('--reason', reason.trim());
    args.push(resolveWorktreePath(wtPath));
    await runGitExecFile(args, { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function unlockWorktree(wtPath: string): Promise<{ success: boolean; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    await runGitExecFile(['worktree', 'unlock', resolveWorktreePath(wtPath)], { cwd: currentRepoPath });
    return { success: true };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export async function pruneWorktrees(): Promise<{ success: boolean; output?: string; error?: string; errorType?: string }> {
  try {
    if (!currentRepoPath) return { ...noRepoError };
    const { stdout } = await runGitCommand('worktree prune -v');
    return { success: true, output: stdout.trim() };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

export interface ScannedRepo {
  path: string;
  name: string;
  isWorktree: boolean;
}

const SCAN_SKIP_DIRS = new Set(['node_modules', '.cache', 'venv', '.venv', '__pycache__']);
const SCAN_MAX_DIRS = 5000;

export async function scanDirectoryForRepos(rootPath: string, maxDepth: number = 3): Promise<{ success: boolean; repos?: ScannedRepo[]; error?: string; errorType?: string }> {
  try {
    const root = resolveWorktreePath(rootPath || '');
    if (!fs.existsSync(root)) {
      return { success: false, error: 'Folder not found' };
    }
    if (!fs.statSync(root).isDirectory()) {
      return { success: false, error: 'Selected path is not a folder' };
    }

    const repos: ScannedRepo[] = [];
    const seen = new Set<string>([root]);
    const queue: Array<{ dir: string; depth: number }> = [{ dir: root, depth: 0 }];
    let visited = 0;

    while (queue.length > 0 && visited < SCAN_MAX_DIRS) {
      const { dir, depth } = queue.shift()!;
      if (depth > maxDepth) continue;
      visited++;

      const gitPath = path.join(dir, '.git');
      if (fs.existsSync(gitPath)) {
        repos.push({
          path: dir,
          name: path.basename(dir) || dir,
          isWorktree: fs.statSync(gitPath).isFile()
        });
        // A repository directory is not scanned deeper - nested repos inside a repo
        // are unusual and slow the scan down
        continue;
      }

      if (depth >= maxDepth) continue;
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
        if (entry.name.startsWith('.') || SCAN_SKIP_DIRS.has(entry.name)) continue;
        const child = path.join(dir, entry.name);
        if (seen.has(child)) continue;
        seen.add(child);
        queue.push({ dir: child, depth: depth + 1 });
      }
    }

    repos.sort((a, b) => a.name.localeCompare(b.name));
    return { success: true, repos };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error', errorType: parsed.type };
  }
}

function fixPath() {
  if (os.platform() === 'win32') return process.env;

  const home = os.homedir();
  const extraPaths = [
    '/usr/local/bin',
    '/opt/homebrew/bin',
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.local', 'share', 'gh', 'copilot'),
    '/usr/bin',
    '/bin',
    '/usr/sbin',
    '/sbin',
    path.join(home, '.local', 'bin'),
    path.join(home, 'bin'),
    path.join(home, 'go', 'bin'),
    path.join(home, '.cargo', 'bin')
  ];

  const currentPath = process.env.PATH || '';
  const pathSeparator = ':';
  const existingPaths = new Set(currentPath.split(pathSeparator));
  
  const newPaths = [...existingPaths];
  for (const p of extraPaths) {
    if (!existingPaths.has(p) && fs.existsSync(p)) {
      newPaths.push(p);
    }
  }

  return {
    ...process.env,
    PATH: newPaths.join(pathSeparator)
  };
}

function stripOpenCodeHeader(output: string): string {
  return output.replace(/\u001b\[[0-9;]*m/g, '').replace(/^(?:\s*>\s*.*\n?)+/, '').trim();
}

export async function generateCommitMessage(): Promise<{ success: boolean; message?: string; error?: string }> {
  let tempDiffFile: string | null = null;
  let provider = '';
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };

    // 1. Get staged changes
    const { stdout: diff } = await runGitCommand('diff --cached');
    if (!diff.trim()) {
      return { success: false, error: 'No staged changes found. Please stage changes before generating a commit message.' };
    }

    // 2. Write diff to a temporary file to avoid shell escaping issues
    tempDiffFile = path.join(os.tmpdir(), `gitzen-diff-${Date.now()}.txt`);
    fs.writeFileSync(tempDiffFile, diff);

    const prompt = "Write a concise commit message for these changes. Output ONLY the raw commit message without any markdown formatting, prefixes like 'Subject:', or explanations.";
    provider = settingsService.getAIProvider();
    let finalMessage = '';

    if (provider === 'ollama') {
      const host = settingsService.getOllamaHost();
      const model = settingsService.getOllamaModel();
      if (!model) {
        return { success: false, error: 'Please select an Ollama model in settings.' };
      }
      const ollamaPrompt = `${prompt}\n\nHere is the diff of the changes:\n${diff}`;
      finalMessage = await callOllama(ollamaPrompt, host, model);
    } else {
      const platform = os.platform();
      let command = '';
      const env = fixPath();

      if (platform === 'win32') {
        // PowerShell script reading from temp file
        const escapedTempPath = tempDiffFile.replace(/'/g, "''");
        if (provider === 'agy') {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } else { Write-Error 'agy CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'claude') {
          command = `powershell.exe -Command "if (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } else { Write-Error 'claude CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'copilot') {
          command = `powershell.exe -Command "if (Get-Command copilot -ErrorAction SilentlyContinue) { copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command gh -ErrorAction SilentlyContinue) { gh copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } else { Write-Error 'GitHub Copilot CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'opencode') {
          command = `powershell.exe -Command "if (Get-Command opencode -ErrorAction SilentlyContinue) { if ($env:GITZEN_OPENCODE_MODEL) { opencode run --agent gitzen --auto --model \"$env:GITZEN_OPENCODE_MODEL\" \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } } else { Write-Error 'opencode CLI not found in PATH.' }" < /dev/null`;
        } else {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } elseif (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } elseif (Get-Command copilot -ErrorAction SilentlyContinue) { copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command gh -ErrorAction SilentlyContinue) { gh copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command opencode -ErrorAction SilentlyContinue) { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { Write-Error 'No supported AI CLI found.' }" < /dev/null`;
        }
      } else {
        // Bash script reading from temp file
        if (provider === 'agy') {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" --dangerously-skip-permissions
else
  echo "Error: agy CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'claude') {
          command = `
if command -v claude &> /dev/null; then
  cat "${tempDiffFile}" | claude "$GITZEN_PROMPT"
else
  echo "Error: claude CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'copilot') {
          command = `
if command -v copilot &> /dev/null; then
  copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v gh &> /dev/null; then
  gh copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
else
  echo "Error: GitHub Copilot CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'opencode') {
          command = `
if command -v opencode &> /dev/null; then
  outfile="${tempDiffFile}.opencode.out"
  if [ -n "$GITZEN_OPENCODE_MODEL" ]; then
    opencode run --agent gitzen --auto --model "$GITZEN_OPENCODE_MODEL" "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "$outfile" 2>&1 < /dev/null
  else
    opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "$outfile" 2>&1 < /dev/null
  fi
  status=$?
  cat "$outfile"
  rm -f "$outfile"
  exit $status
else
  echo "Error: opencode CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" --dangerously-skip-permissions
elif command -v claude &> /dev/null; then
  cat "${tempDiffFile}" | claude "$GITZEN_PROMPT"
elif command -v copilot &> /dev/null; then
  copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v gh &> /dev/null; then
  gh copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v opencode &> /dev/null; then
  opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "${tempDiffFile}.opencode.out" 2>&1 < /dev/null
  cat "${tempDiffFile}.opencode.out"
  rm -f "${tempDiffFile}.opencode.out"
else
  echo "Error: No supported AI CLI found (agy, claude, copilot, or opencode)." >&2
  exit 1
fi`.trim();
        }
      }

      // Execute the constructed script with the prompt in an environment variable
      const { stdout: aiOutput } = await execAsync(command, {
        cwd: provider === 'opencode' ? settingsService.getOpenCodeConfigDir() : currentRepoPath,
        env: { ...env, GITZEN_PROMPT: prompt, GITZEN_OPENCODE_MODEL: settingsService.getOpenCodeModel() },
        maxBuffer: 10 * 1024 * 1024
      });
      
      finalMessage = stripOpenCodeHeader(aiOutput);
    }
    // Remove markdown code blocks if present
    finalMessage = finalMessage.replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1').trim();
    // Remove leading "Commit message:" or similar common prefixes if AI is talkative
    finalMessage = finalMessage.replace(/^(commit message|message|subject|title):\s*/i, '').trim();

    if (!finalMessage) {
      return { success: false, error: 'AI failed to generate a message.' };
    }

    return { success: true, message: finalMessage };
  } catch (error: any) {
    let errorDetail = String(error.stderr || error.stdout || error.message || 'Unknown error');
    if (provider === 'opencode') errorDetail = stripOpenCodeHeader(errorDetail) || errorDetail;
    return { success: false, error: errorDetail };
  } finally {
    // Clean up temporary file
    if (tempDiffFile && fs.existsSync(tempDiffFile)) {
      try {
        fs.unlinkSync(tempDiffFile);
      } catch (e) {
        console.error('Failed to delete temporary diff file:', e);
      }
    }
  }
}

export async function generateConflictResolution(filePath: string): Promise<{ success: boolean; explanation?: string; resolvedCode?: string; error?: string }> {
  let tempConflictFile: string | null = null;
  let provider = '';
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };

    const absolutePath = path.join(currentRepoPath, filePath);
    if (!fs.existsSync(absolutePath)) {
      return { success: false, error: `File not found: ${filePath}` };
    }

    const content = fs.readFileSync(absolutePath, 'utf8');
    if (!content.includes('<<<<<<<')) {
      return { success: false, error: 'No merge conflict markers found in file.' };
    }

    // Write content to a temporary file
    tempConflictFile = path.join(os.tmpdir(), `gitzen-conflict-${Date.now()}.txt`);
    fs.writeFileSync(tempConflictFile, content);

    const prompt = `
You are a git merge conflict resolver. Analyze the provided file content containing git merge conflict markers (<<<<<<< HEAD, =======, >>>>>>>).
Perform a logical merge of the changes.

Output your response EXACTLY in the following format:
EXPLANATION:
<A brief one or two sentence explanation of what you changed and why.>
---
CODE:
<The full resolved file content without any conflict markers and without any markdown code blocks.>
`.trim();

    provider = settingsService.getAIProvider();
    let aiOutput = '';

    if (provider === 'ollama') {
      const host = settingsService.getOllamaHost();
      const model = settingsService.getOllamaModel();
      if (!model) {
        return { success: false, error: 'Please select an Ollama model in settings.' };
      }
      const ollamaPrompt = `${prompt}\n\nHere is the file containing conflict markers:\n${content}`;
      aiOutput = await callOllama(ollamaPrompt, host, model);
    } else {
      const platform = os.platform();
      let command = '';
      const env = fixPath();
      if (platform === 'win32') {
        const escapedTempPath = tempConflictFile.replace(/'/g, "''");
        if (provider === 'agy') {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } else { Write-Error 'agy CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'claude') {
          command = `powershell.exe -Command "if (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } else { Write-Error 'claude CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'copilot') {
          command = `powershell.exe -Command "if (Get-Command copilot -ErrorAction SilentlyContinue) { copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command gh -ErrorAction SilentlyContinue) { gh copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } else { Write-Error 'GitHub Copilot CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'opencode') {
          command = `powershell.exe -Command "if (Get-Command opencode -ErrorAction SilentlyContinue) { if ($env:GITZEN_OPENCODE_MODEL) { opencode run --agent gitzen --auto --model \"$env:GITZEN_OPENCODE_MODEL\" \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } } else { Write-Error 'opencode CLI not found in PATH.' }" < /dev/null`;
        } else {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } elseif (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } elseif (Get-Command opencode -ErrorAction SilentlyContinue) { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { Write-Error 'No supported AI CLI found.' }" < /dev/null`;
        }
      } else {
        if (provider === 'agy') {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" --dangerously-skip-permissions
else
  echo "Error: agy CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'claude') {
          command = `
if command -v claude &> /dev/null; then
  cat "${tempConflictFile}" | claude "$GITZEN_PROMPT"
else
  echo "Error: claude CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'copilot') {
          command = `
if command -v copilot &> /dev/null; then
  copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" -s --yolo
elif command -v gh &> /dev/null; then
  gh copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" -s --yolo
else
  echo "Error: GitHub Copilot CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'opencode') {
          command = `
if command -v opencode &> /dev/null; then
  outfile="${tempConflictFile}.opencode.out"
  if [ -n "$GITZEN_OPENCODE_MODEL" ]; then
    opencode run --agent gitzen --auto --model "$GITZEN_OPENCODE_MODEL" "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" > "$outfile" 2>&1 < /dev/null
  else
    opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" > "$outfile" 2>&1 < /dev/null
  fi
  status=$?
  cat "$outfile"
  rm -f "$outfile"
  exit $status
else
  echo "Error: opencode CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" --dangerously-skip-permissions
elif command -v claude &> /dev/null; then
  cat "${tempConflictFile}" | claude "$GITZEN_PROMPT"
elif command -v opencode &> /dev/null; then
  opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempConflictFile}")" > "${tempConflictFile}.opencode.out" 2>&1 < /dev/null
  cat "${tempConflictFile}.opencode.out"
  rm -f "${tempConflictFile}.opencode.out"
else
  echo "Error: No supported AI CLI found (agy, claude, or opencode)." >&2
  exit 1
fi`.trim();
        }
      }

      const { stdout } = await execAsync(command, {
        cwd: provider === 'opencode' ? settingsService.getOpenCodeConfigDir() : currentRepoPath,
        env: { ...env, GITZEN_PROMPT: prompt, GITZEN_OPENCODE_MODEL: settingsService.getOpenCodeModel() },
        maxBuffer: 10 * 1024 * 1024
      });
      aiOutput = stripOpenCodeHeader(stdout);
    }

    const explanationMarker = 'EXPLANATION:';
    const codeMarker = 'CODE:';
    const separator = '---';

    let explanation = '';
    let resolvedCode = '';

    const expIndex = aiOutput.indexOf(explanationMarker);
    const codeIndex = aiOutput.indexOf(codeMarker);

    if (expIndex !== -1 && codeIndex !== -1) {
      explanation = aiOutput.substring(expIndex + explanationMarker.length, aiOutput.indexOf(separator, expIndex)).trim();
      resolvedCode = aiOutput.substring(codeIndex + codeMarker.length).trim();
      
      // Remove potential markdown code blocks if the AI ignored the instruction
      resolvedCode = resolvedCode.replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1').trim();
    } else {
      // Fallback if AI didn't follow the format strictly
      explanation = "AI could not provide a formatted explanation.";
      resolvedCode = aiOutput.replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1').trim();
    }

    if (!resolvedCode) {
      return { success: false, error: 'AI failed to generate resolved code.' };
    }

    return { success: true, explanation, resolvedCode };
  } catch (error: any) {
    let errorDetail = String(error.stderr || error.stdout || error.message || 'Unknown error');
    if (provider === 'opencode') errorDetail = stripOpenCodeHeader(errorDetail) || errorDetail;
    return { success: false, error: errorDetail };
  } finally {
    if (tempConflictFile && fs.existsSync(tempConflictFile)) {
      try {
        fs.unlinkSync(tempConflictFile);
      } catch (e) {
        console.error('Failed to delete temporary conflict file:', e);
      }
    }
  }
}

export async function applyConflictResolution(filePath: string, resolvedCode: string): Promise<{ success: boolean; error?: string }> {
  try {
    if (!currentRepoPath) return { success: false, error: 'No repository open' };
    const absolutePath = path.join(currentRepoPath, filePath);
    fs.writeFileSync(absolutePath, resolvedCode, 'utf8');
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || 'Unknown error' };
  }
}

const EXCLUDE_LOCK_FILES = [
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'composer.lock',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'mix.lock',
  '*.lock'
];

function getExcludePathspecs(): string {
  return EXCLUDE_LOCK_FILES.map(pattern => `":(exclude)*${pattern}"`).join(' ');
}

export async function getBaseBranch(): Promise<string> {
  try {
    await runGitCommand('show-ref --verify refs/heads/main');
    return 'main';
  } catch {
    try {
      await runGitCommand('show-ref --verify refs/heads/master');
      return 'master';
    } catch {
      return 'main';
    }
  }
}

export async function getBranchDiffFiles(branchName: string): Promise<{ success: boolean; baseBranch?: string; files?: any[]; error?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const baseBranch = await getBaseBranch();
    const excludeArgs = getExcludePathspecs();

    // Use triple-dot diff to get changes in target branch since it diverged from base, excluding lockfiles
    const { stdout: diffText } = await runGitCommand(`diff ${baseBranch}...${branchName} -- . ${excludeArgs}`);
    if (!diffText.trim()) {
      return { success: true, baseBranch, files: [] };
    }

    const files = parseDiffFiles(diffText.split('\n'));

    return { success: true, baseBranch, files };
  } catch (error: any) {
    const parsed = parseGitError(error);
    return { success: false, error: parsed.message || 'Unknown error' };
  }
}

export async function getAIBranchReview(branchName: string): Promise<{ success: boolean; summary?: string; explanation?: string; error?: string }> {
  let tempDiffFile: string | null = null;
  let provider = '';
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    const baseBranch = await getBaseBranch();
    const excludeArgs = getExcludePathspecs();
    const { stdout: rawDiffText } = await runGitCommand(`diff ${baseBranch}...${branchName} -- . ${excludeArgs}`);
    if (!rawDiffText.trim()) {
      return {
        success: true,
        summary: 'No changes found compared to the ' + baseBranch + ' branch.',
        explanation: 'No files were changed.'
      };
    }

    // Limit diff text size for AI review to prevent command/arguments overflow and save tokens
    const MAX_AI_DIFF_CHARACTERS = 200000; // ~200KB limit
    let diffText = rawDiffText;
    if (rawDiffText.length > MAX_AI_DIFF_CHARACTERS) {
      diffText = rawDiffText.substring(0, MAX_AI_DIFF_CHARACTERS) + '\n\n[Diff truncated for AI review because it exceeds size limits...]';
    }

    tempDiffFile = path.join(os.tmpdir(), `gitzen-review-${Date.now()}.txt`);
    fs.writeFileSync(tempDiffFile, diffText);

    const prompt = `You are a Senior Software Architect reviewing a Git branch.
Below is the git diff of the branch:
[DIFF]

Please analyze the diff and provide a review.
Your output must be formatted exactly as follows:

=== SUMMARY ===
[Provide a high-level summary of the overall changes in this branch and their intended purpose. Keep it clear, concise, and structured in Markdown.]

=== EXPLANATION ===
[Provide a detailed explanation of the changes, what they do, and how they work. Write it in clear Markdown.]`;

    provider = settingsService.getAIProvider();
    let aiOutput = '';

    if (provider === 'ollama') {
      const host = settingsService.getOllamaHost();
      const model = settingsService.getOllamaModel();
      if (!model) {
        return { success: false, error: 'Please select an Ollama model in settings.' };
      }
      const ollamaPrompt = `${prompt}\n\nHere is the branch diff to review:\n${diffText}`;
      aiOutput = await callOllama(ollamaPrompt, host, model);
    } else {
      const platform = os.platform();
      let command = '';
      const env = fixPath();

      if (platform === 'win32') {
        const escapedTempPath = tempDiffFile.replace(/'/g, "''");
        if (provider === 'agy') {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } else { Write-Error 'agy CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'claude') {
          command = `powershell.exe -Command "if (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } else { Write-Error 'claude CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'copilot') {
          command = `powershell.exe -Command "if (Get-Command copilot -ErrorAction SilentlyContinue) { copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command gh -ErrorAction SilentlyContinue) { gh copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } else { Write-Error 'GitHub Copilot CLI not found in PATH.' }" < /dev/null`;
        } else if (provider === 'opencode') {
          command = `powershell.exe -Command "if (Get-Command opencode -ErrorAction SilentlyContinue) { if ($env:GITZEN_OPENCODE_MODEL) { opencode run --agent gitzen --auto --model \"$env:GITZEN_OPENCODE_MODEL\" \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } } else { Write-Error 'opencode CLI not found in PATH.' }" < /dev/null`;
        } else {
          command = `powershell.exe -Command "if (Get-Command agy -ErrorAction SilentlyContinue) { $content = Get-Content -Raw -Path '${escapedTempPath}'; agy --prompt \\"$env:GITZEN_PROMPT\`n\`n$content\\" --dangerously-skip-permissions } elseif (Get-Command claude -ErrorAction SilentlyContinue) { Get-Content -Raw -Path '${escapedTempPath}' | claude $env:GITZEN_PROMPT } elseif (Get-Command copilot -ErrorAction SilentlyContinue) { copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command gh -ErrorAction SilentlyContinue) { gh copilot -p \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" -s --yolo } elseif (Get-Command opencode -ErrorAction SilentlyContinue) { opencode run --agent gitzen --auto \"$env:GITZEN_PROMPT\`n\`n$(Get-Content -Raw -Path '${escapedTempPath}')\" } else { Write-Error 'No supported AI CLI found.' }" < /dev/null`;
        }
      } else {
        if (provider === 'agy') {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" --dangerously-skip-permissions
else
  echo "Error: agy CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'claude') {
          command = `
if command -v claude &> /dev/null; then
  cat "${tempDiffFile}" | claude "$GITZEN_PROMPT"
else
  echo "Error: claude CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'copilot') {
          command = `
if command -v copilot &> /dev/null; then
  copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v gh &> /dev/null; then
  gh copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
else
  echo "Error: GitHub Copilot CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else if (provider === 'opencode') {
          command = `
if command -v opencode &> /dev/null; then
  outfile="${tempDiffFile}.opencode.out"
  if [ -n "$GITZEN_OPENCODE_MODEL" ]; then
    opencode run --agent gitzen --auto --model "$GITZEN_OPENCODE_MODEL" "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "$outfile" 2>&1 < /dev/null
  else
    opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "$outfile" 2>&1 < /dev/null
  fi
  status=$?
  cat "$outfile"
  rm -f "$outfile"
  exit $status
else
  echo "Error: opencode CLI not found in PATH." >&2
  exit 1
fi`.trim();
        } else {
          command = `
if command -v agy &> /dev/null; then
  agy --prompt "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" --dangerously-skip-permissions
elif command -v claude &> /dev/null; then
  cat "${tempDiffFile}" | claude "$GITZEN_PROMPT"
elif command -v copilot &> /dev/null; then
  copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v gh &> /dev/null; then
  gh copilot -p "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" -s --yolo
elif command -v opencode &> /dev/null; then
  opencode run --agent gitzen --auto "$GITZEN_PROMPT"$'\n\n'"$(cat "${tempDiffFile}")" > "${tempDiffFile}.opencode.out" 2>&1 < /dev/null
  cat "${tempDiffFile}.opencode.out"
  rm -f "${tempDiffFile}.opencode.out"
else
  echo "Error: No supported AI CLI found (agy, claude, copilot, or opencode)." >&2
  exit 1
fi`.trim();
        }
      }

      const { stdout } = await execAsync(command, {
        cwd: provider === 'opencode' ? settingsService.getOpenCodeConfigDir() : currentRepoPath,
        env: { ...env, GITZEN_PROMPT: prompt, GITZEN_OPENCODE_MODEL: settingsService.getOpenCodeModel() },
        maxBuffer: 10 * 1024 * 1024
      });
      aiOutput = stripOpenCodeHeader(stdout);
    }

    const summaryMarker = '=== SUMMARY ===';
    const explanationMarker = '=== EXPLANATION ===';

    const sumIndex = aiOutput.indexOf(summaryMarker);
    const expIndex = aiOutput.indexOf(explanationMarker);

    let summary = '';
    let explanation = '';

    if (sumIndex !== -1 && expIndex !== -1) {
      summary = aiOutput.substring(sumIndex + summaryMarker.length, expIndex).trim();
      explanation = aiOutput.substring(expIndex + explanationMarker.length).trim();
    } else {
      // Fallback
      summary = aiOutput.trim();
      explanation = "Detailed explanation could not be separated automatically.";
    }

    // Clean up markdown block formats if AI wrapped them
    summary = summary.replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1').trim();
    explanation = explanation.replace(/^```[a-z]*\n([\s\S]*)\n```$/i, '$1').trim();

    return { success: true, summary, explanation };
  } catch (error: any) {
    let errorDetail = String(error.stderr || error.stdout || error.message || 'Unknown error during AI generation');
    if (provider === 'opencode') errorDetail = stripOpenCodeHeader(errorDetail) || errorDetail;
    return { success: false, error: errorDetail };
  } finally {
    if (tempDiffFile && fs.existsSync(tempDiffFile)) {
      try {
        fs.unlinkSync(tempDiffFile);
      } catch (e) {
        console.error('Failed to delete temporary diff file:', e);
      }
    }
  }
}

export async function getBranchHeadIndex(branchName: string): Promise<{ success: boolean; index?: number; error?: string }> {
  try {
    if (!currentRepoPath) {
      return { success: false, error: 'No repository open' };
    }

    // 1. Get the commit hash of the selected branch head
    let branchHeadHash = '';
    try {
      const { stdout } = await runGitCommand(`rev-parse "${branchName}"`);
      branchHeadHash = stdout.trim();
    } catch (e) {
      // If we can't find the branch head, it might be a remote branch not tracked locally yet
      try {
        const { stdout } = await runGitCommand(`rev-parse "origin/${branchName}"`);
        branchHeadHash = stdout.trim();
      } catch (err) {
        return { success: false, error: `Branch ${branchName} not found` };
      }
    }

    if (!branchHeadHash) {
      return { success: false, error: `Could not parse commit hash for branch ${branchName}` };
    }

    // 2. Get the list of all commit hashes in --date-order up to 2000 commits
    const { stdout: logOutput } = await runGitCommand('log -n 2000 --all --date-order --pretty=format:%H');
    const hashes = logOutput.split('\n').map(h => h.trim()).filter(Boolean);

    // 3. Find the index of the branch head hash
    const index = hashes.indexOf(branchHeadHash);
    return { success: true, index };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to get branch head index' };
  }
}

export async function getOllamaModels(): Promise<{ success: boolean; models?: string[]; error?: string }> {
  try {
    const host = settingsService.getOllamaHost();
    const response = await fetch(`${host}/api/tags`);
    if (!response.ok) {
      throw new Error(`Ollama returned status ${response.status}`);
    }
    const data = (await response.json()) as { models?: Array<{ name: string }> };
    const models = (data.models || []).map(m => m.name);
    return { success: true, models };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to connect to Ollama. Make sure Ollama is running.' };
  }
}

export async function getOpenCodeModels(): Promise<{ success: boolean; models?: string[]; error?: string }> {
  try {
    const models = settingsService.getOpenCodeAvailableModels();
    if (models.length === 0) {
      return { success: false, error: 'No OpenCode models configured. Gitzen uses the Ollama provider (ensure Ollama is running at http://127.0.0.1:11434).' };
    }
    return { success: true, models };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to list OpenCode models.' };
  }
}

async function callOllama(prompt: string, host: string, model: string): Promise<string> {
  const response = await fetch(`${host}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      prompt,
      stream: false
    })
  });

  if (!response.ok) {
    throw new Error(`Ollama returned status ${response.status}`);
  }

  const data = (await response.json()) as { response: string };
  return data.response.trim();
}

export async function openTerminal(): Promise<{ success: boolean; error?: string }> {
  if (!currentRepoPath) return { success: false, error: 'No repository open' };
  try {
    const platform = process.platform;
    if (platform === 'darwin') {
      await execAsync(`open -a Terminal "${currentRepoPath}"`);
    } else if (platform === 'win32') {
      await execAsync(`start cmd`, { cwd: currentRepoPath });
    } else {
      await execAsync(`x-terminal-emulator`, { cwd: currentRepoPath });
    }
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to open terminal' };
  }
}

export async function createDemoRepo(): Promise<{ success: boolean; repoPath?: string; error?: string }> {
  try {
    const userDataPath = app.getPath('userData');
    const demoRepoPath = path.join(userDataPath, 'Gitzen-Demo-Repo');
    
    // Create or clear demo repo directory
    if (fs.existsSync(demoRepoPath)) {
      fs.rmSync(demoRepoPath, { recursive: true, force: true });
    }
    fs.mkdirSync(demoRepoPath, { recursive: true });

    // Initialize repo
    await execAsync(`git init`, { cwd: demoRepoPath });
    await execAsync(`git config user.name "Gitzen Explorer"`, { cwd: demoRepoPath });
    await execAsync(`git config user.email "explorer@gitzen.app"`, { cwd: demoRepoPath });

    // Create initial commit
    fs.writeFileSync(path.join(demoRepoPath, 'README.md'), '# Welcome to Gitzen Demo Repo\\n\\nThis is a sample repository to help you explore Gitzen features.');
    await execAsync(`git add . && git commit -m "Initial commit: Add README.md"`, { cwd: demoRepoPath });

    // Create a feature branch
    await execAsync(`git checkout -b feature/cool-new-feature`, { cwd: demoRepoPath });
    fs.writeFileSync(path.join(demoRepoPath, 'feature.txt'), 'This is a cool new feature.');
    await execAsync(`git add . && git commit -m "Add cool new feature"`, { cwd: demoRepoPath });
    
    // Create another commit on the feature branch
    fs.appendFileSync(path.join(demoRepoPath, 'feature.txt'), '\\nAdding more details to the feature.');
    await execAsync(`git add . && git commit -m "Update feature with details"`, { cwd: demoRepoPath });

    // Go back to main and create a commit
    await execAsync(`git checkout main || git checkout master`, { cwd: demoRepoPath });
    fs.writeFileSync(path.join(demoRepoPath, 'index.js'), 'console.log("Hello, Gitzen!");');
    await execAsync(`git add . && git commit -m "Add index.js entry point"`, { cwd: demoRepoPath });

    // Create an uncommitted change for staging
    fs.appendFileSync(path.join(demoRepoPath, 'README.md'), '\\n\\nTry staging and committing this change!');
    
    currentRepoPath = demoRepoPath;
    return { success: true, repoPath: demoRepoPath };
  } catch (error: any) {
    return { success: false, error: error.message || 'Failed to create demo repo' };
  }
}

