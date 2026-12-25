import { forwardRef, useState, useEffect } from 'react';
import { GitCommitHorizontal, RotateCcw } from 'lucide-react';
import { Button } from './ui/button';
import { Textarea } from './ui/textarea';
import { Label } from './ui/label';
import { FileStaging } from './FileStaging';

interface FileChange {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  staged: boolean;
}

interface CommitPanelProps {
  files: FileChange[];
onStageFiles?: (paths: string[]) => void;
onUnstageFiles?: (paths: string[]) => void;
onRevertFiles?: (paths: string[]) => void;
onStashFiles?: (paths: string[]) => void;
onStageAll?: () => void;
onUnstageAll?: () => void;
  onCommit: (message: string, amend?: boolean, options?: CommitOptions) => void;
  onGenerateCommitMessage?: () => void;
  onRevertFile?: (path: string) => void;
  onDeleteFile?: (path: string) => void;
  onIgnoreFile?: (path: string, scope: 'gitignore' | 'exclude') => void;
  onMoveFile?: (oldPath: string, newPath: string) => Promise<boolean> | void;
  onToggleFileFlag?: (path: string, flag: 'assume-unchanged' | 'skip-worktree', enabled: boolean) => void;
  onRefresh?: () => void;
  commitMessage: string;
  onCommitMessageChange: (message: string) => void;
  selectedFileIndex?: number;
  onUndoCommit?: () => void;
  lastCommitMessage?: string;
  hasCommits?: boolean;
}

export const CommitPanel = forwardRef<HTMLTextAreaElement, CommitPanelProps>(({
  files,
  onStageFiles,
  onUnstageFiles,
  onRevertFiles,
  onStashFiles,
  onStageAll,
  onUnstageAll,
  onCommit,
  onGenerateCommitMessage,
  onRevertFile,
  onDeleteFile,
  onIgnoreFile,
  onMoveFile,
  onToggleFileFlag,
  onRefresh,
  commitMessage,
  onCommitMessageChange,
  selectedFileIndex,
  onUndoCommit,
  lastCommitMessage,
  hasCommits,
}, ref) => {
  const [isAmending, setIsAmending] = useState(false);
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const [signoff, setSignoff] = useState(false);
  const [noVerify, setNoVerify] = useState(false);
  const [allowEmpty, setAllowEmpty] = useState(false);
  const [showAuthorOptions, setShowAuthorOptions] = useState(false);
  const [author, setAuthor] = useState('');
  const [coAuthors, setCoAuthors] = useState('');

  useEffect(() => {
    if (isAmending && lastCommitMessage && !commitMessage.trim()) {
      onCommitMessageChange(lastCommitMessage);
    }
  }, [isAmending, lastCommitMessage, commitMessage, onCommitMessageChange]);

  // "Jane Doe <jane@example.com>, Bob <bob@example.com>" -> separate co-author entries
  const buildCommitOptions = (): CommitOptions => {
    const options: CommitOptions = {};
    if (signoff) options.signoff = true;
    if (noVerify) options.noVerify = true;
    if (allowEmpty) options.allowEmpty = true;
    if (author.trim()) options.author = author.trim();
    const parsedCoAuthors = coAuthors.split(/[\n,]+/).map(entry => entry.trim()).filter(Boolean);
    if (parsedCoAuthors.length > 0) options.coAuthors = parsedCoAuthors;
    return options;
  };

  const handleCommit = () => {
    if (commitMessage.trim()) {
      onCommit(commitMessage, isAmending, buildCommitOptions());
      setIsAmending(false);
      setAllowEmpty(false);
    }
  };

  const hasAuthorOptions = !!author.trim() || !!coAuthors.trim();

  const stagedFiles = files.filter((f) => f.staged);
  const unstagedFiles = files.filter((f) => !f.staged);

  return (
    <div className="rounded-lg border border-border bg-card/50 p-4 xl:p-6 flex flex-col h-full overflow-hidden">
      <div className="mb-4 flex items-center gap-2 flex-none">
        <GitCommitHorizontal className="size-5 text-foreground" />
        <h2 className="font-semibold">Changes</h2>
      </div>

      <div className="flex-1 flex flex-col gap-4 min-h-0">
        <div className="flex-1 flex flex-col min-h-[80px] border border-border/50 rounded-md overflow-hidden bg-card/50">
          <div className="flex-1 overflow-y-auto min-h-0">
            <FileStaging
              files={files}
              onStageFiles={onStageFiles}
              onUnstageFiles={onUnstageFiles}
              onRevertFiles={onRevertFiles}
              onStashFiles={onStashFiles}
              onRevertFile={onRevertFile}
              onDeleteFile={onDeleteFile}
              onIgnoreFile={onIgnoreFile}
              onMoveFile={onMoveFile}
              onToggleFileFlag={onToggleFileFlag}
              onRefresh={onRefresh}
              selectedFileIndex={selectedFileIndex}
              selectedPaths={selectedPaths}
              onSelectionChange={setSelectedPaths}
            />
          </div>
{files.length > 0 && (
  <div className="p-3 border-t border-border/50 flex gap-4 flex-wrap">
    {selectedPaths.size > 0 ? (
      <span className="text-xs text-muted-foreground flex items-center mr-2">
        {selectedPaths.size} selected
      </span>
    ) : (
      <>
        {unstagedFiles.length > 0 && (
          <button
            onClick={onStageAll}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
          >
            Stage All
          </button>
        )}
        {stagedFiles.length > 0 && (
          <button
            onClick={onUnstageAll}
            className="text-xs text-muted-foreground hover:text-foreground transition-colors flex items-center gap-1"
          >
            Unstage All
          </button>
        )}
      </>
    )}
  </div>
)}
        </div>

        <div className="space-y-2 flex-none">
          <div className="flex items-center justify-between">
            <Label htmlFor="commit-message">Commit Message</Label>
            {onGenerateCommitMessage && (
              <button
                onClick={(e) => {
                  e.preventDefault();
                  onGenerateCommitMessage();
                }}
                className="text-xs text-primary hover:text-primary/80 transition-colors flex items-center gap-1 font-medium"
              >
                <span>✨ Auto-generate</span>
              </button>
            )}
          </div>
          <Textarea
            ref={ref}
            id="commit-message"
            placeholder="Enter your commit message..."
            value={commitMessage}
            onChange={(e) => onCommitMessageChange(e.target.value)}
            className="h-16 xl:h-20 bg-background border-border font-mono resize-none"
          />
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-2 flex-none items-center">
          <div className="flex items-center space-x-2">
            <input 
              type="checkbox" 
              id="amend-commit" 
              checked={isAmending} 
              onChange={(e) => setIsAmending(e.target.checked)} 
              disabled={!hasCommits} 
              className="rounded border-border text-primary focus:ring-primary bg-background w-4 h-4 cursor-pointer" 
            />
            <label htmlFor="amend-commit" className={`text-sm cursor-pointer transition-opacity ${hasCommits ? 'opacity-80 hover:opacity-100' : 'opacity-40'}`}>
              Amend previous commit
            </label>
          </div>
          <div className="flex items-center space-x-2">
            <input
              type="checkbox"
              id="signoff-commit"
              checked={signoff}
              onChange={(e) => setSignoff(e.target.checked)}
              className="rounded border-border text-primary focus:ring-primary bg-background w-4 h-4 cursor-pointer"
            />
            <label htmlFor="signoff-commit" className="text-sm cursor-pointer opacity-80 hover:opacity-100 transition-opacity" title="Add a Signed-off-by line (git commit -s)">
              Sign off
            </label>
          </div>
        </div>

        <div className="flex flex-wrap gap-x-4 gap-y-2 flex-none items-center">
          <div className="flex items-center space-x-2">
            <input
              type="checkbox"
              id="allow-empty-commit"
              checked={allowEmpty}
              onChange={(e) => setAllowEmpty(e.target.checked)}
              className="rounded border-border text-primary focus:ring-primary bg-background w-4 h-4 cursor-pointer"
            />
            <label htmlFor="allow-empty-commit" className="text-sm cursor-pointer opacity-80 hover:opacity-100 transition-opacity" title="Allow committing without any staged changes (git commit --allow-empty)">
              Allow empty
            </label>
          </div>
          <div className="flex items-center space-x-2">
            <input
              type="checkbox"
              id="no-verify-commit"
              checked={noVerify}
              onChange={(e) => setNoVerify(e.target.checked)}
              className="rounded border-border text-primary focus:ring-primary bg-background w-4 h-4 cursor-pointer"
            />
            <label htmlFor="no-verify-commit" className="text-sm cursor-pointer opacity-80 hover:opacity-100 transition-opacity" title="Bypass pre-commit and commit-msg hooks (git commit --no-verify)">
              Skip hooks
            </label>
          </div>
          <button
            type="button"
            onClick={() => setShowAuthorOptions(!showAuthorOptions)}
            className={`text-sm underline-offset-2 transition-colors ${showAuthorOptions || hasAuthorOptions ? 'text-primary underline' : 'text-muted-foreground hover:text-foreground hover:underline'}`}
          >
            Author...
          </button>
        </div>

        {showAuthorOptions && (
          <div className="space-y-2 flex-none border-l-2 border-border pl-3">
            <div>
              <label htmlFor="commit-author" className="text-xs text-muted-foreground">Override author</label>
              <input
                id="commit-author"
                type="text"
                placeholder="Name <email@example.com>"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
            <div>
              <label htmlFor="commit-coauthors" className="text-xs text-muted-foreground">Co-authors (comma separated)</label>
              <input
                id="commit-coauthors"
                type="text"
                placeholder="Jane Doe <jane@example.com>, Bob <bob@example.com>"
                value={coAuthors}
                onChange={(e) => setCoAuthors(e.target.value)}
                className="mt-1 w-full h-8 rounded-md border border-border bg-background px-2 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              />
            </div>
          </div>
        )}

        <div className="flex gap-2 flex-none mt-1">
          {onUndoCommit && hasCommits && (
            <Button
              onClick={onUndoCommit}
              variant="outline"
              title="Undo Last Commit"
              className="flex-none px-3 border-border hover:bg-secondary text-muted-foreground hover:text-foreground"
            >
              <RotateCcw className="size-4" />
            </Button>
          )}
          <Button
            onClick={handleCommit}
            disabled={(stagedFiles.length === 0 && !isAmending && !allowEmpty) || !commitMessage.trim()}
            className="flex-1 bg-primary hover:bg-primary/90 text-primary-foreground font-medium"
          >
            <GitCommitHorizontal className="mr-2 size-4" />
            {isAmending ? 'Amend Commit' : 'Commit'}
          </Button>
        </div>
      </div>
    </div>
  );
});

CommitPanel.displayName = 'CommitPanel';
