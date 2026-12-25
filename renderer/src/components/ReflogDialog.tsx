import { useEffect, useState } from 'react';
import { GitBranch, GitCommitHorizontal, History, RotateCcw } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import { CreateBranchDialog } from './CreateBranchDialog';

interface ReflogDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Check out the commit without moving a branch (detached HEAD) */
  onCheckoutCommit: (commitHash: string, shortHash: string) => void;
  /** Create a new branch at the commit and check it out */
  onCreateBranch: (commitHash: string, branchName: string) => Promise<boolean>;
  /** Move the current branch to the commit; the caller decides soft/mixed/hard */
  onResetTo: (commitHash: string) => void;
}

const formatTime = (value: string) => {
  const date = new Date(value);
  if (isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
};

/** Highlights the action verb in entries such as "commit: Add feature" or "reset: moving to HEAD~1" */
const Message = ({ text }: { text: string }) => {
  const index = text.indexOf(': ');
  if (index === -1) return <span className="truncate text-sm text-foreground">{text}</span>;
  return (
    <span className="truncate text-sm text-foreground">
      <span className="text-muted-foreground">{text.substring(0, index + 1)}</span>
      {text.substring(index + 1)}
    </span>
  );
};

export function ReflogDialog({ open, onOpenChange, onCheckoutCommit, onCreateBranch, onResetTo }: ReflogDialogProps) {
  const [entries, setEntries] = useState<ReflogEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [branchTarget, setBranchTarget] = useState<ReflogEntry | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    window.electronAPI.gitGetReflog(300)
      .then(result => {
        if (cancelled) return;
        if (result.success) {
          setEntries(result.entries || []);
        } else {
          setError(result.error || 'Failed to read the reflog');
        }
      })
      .catch(e => {
        if (!cancelled) setError(e instanceof Error ? e.message : 'Failed to read the reflog');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
    // Only refetch when the dialog is opened; the callbacks are read through the latest render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const shortHash = (hash: string) => hash.substring(0, 7);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-foreground flex items-center gap-2">
            <History className="size-5" />
            Reflog
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Everywhere HEAD has pointed recently. Commits that are no longer on a branch can be recovered from here.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto rounded-md border border-border bg-background/40">
          {loading ? (
            <div className="p-4 text-center text-sm text-muted-foreground">Loading reflog...</div>
          ) : error ? (
            <div className="p-4 text-center text-sm text-red-400">{error}</div>
          ) : entries.length === 0 ? (
            <div className="p-4 text-center text-sm text-muted-foreground">No reflog entries yet</div>
          ) : (
            <div className="divide-y divide-border">
              {entries.map((entry) => (
                <div key={`${entry.index}-${entry.hash}`} className="group flex items-center justify-between gap-2 px-3 py-2 hover:bg-accent/50">
                  <div className="min-w-0 flex-1">
                    <Message text={entry.message} />
                    <div className="flex flex-wrap items-center gap-x-2 text-[10px] text-muted-foreground">
                      <span className="font-mono text-foreground/80">{shortHash(entry.hash)}</span>
                      <span>HEAD@{'{'}{entry.index}{'}'}</span>
                      <span>{formatTime(entry.date)}</span>
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                    <button
                      className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                      title={`Check out ${shortHash(entry.hash)} (detached HEAD)`}
                      onClick={() => onCheckoutCommit(entry.hash, shortHash(entry.hash))}
                    >
                      <GitCommitHorizontal className="size-3.5" />
                    </button>
                    <button
                      className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-foreground"
                      title={`Create a branch at ${shortHash(entry.hash)}`}
                      onClick={() => setBranchTarget(entry)}
                    >
                      <GitBranch className="size-3.5" />
                    </button>
                    <button
                      className="p-1 rounded-md hover:bg-muted text-muted-foreground hover:text-red-400"
                      title="Reset the current branch to this commit..."
                      onClick={() => onResetTo(entry.hash)}
                    >
                      <RotateCcw className="size-3.5" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="bg-secondary border-border text-foreground hover:bg-muted">
            Close
          </Button>
        </div>
      </DialogContent>

      {branchTarget && (
        <CreateBranchDialog
          open={!!branchTarget}
          onOpenChange={(next) => !next && setBranchTarget(null)}
          startPointLabel={shortHash(branchTarget.hash)}
          onCreate={(name) => onCreateBranch(branchTarget.hash, name)}
        />
      )}
    </Dialog>
  );
}
