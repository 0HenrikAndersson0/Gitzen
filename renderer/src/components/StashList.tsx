
import { Archive, ChevronDown, ChevronRight, Eye, Search } from 'lucide-react';
import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';

interface Stash {
  name: string;
  message: string;
}

interface StashListProps {
  stashes: Stash[];
  onApplyStash: (name: string, options?: { index?: boolean }) => void;
  onPopStash?: (name: string) => void;
  onStashBranch?: (branchName: string, name: string) => void;
  onDeleteStash: (name: string) => void;
}

/** Colors a unified diff by line prefix so stashes can be inspected without a file list */
const renderDiffLines = (diff: string) => {
  if (!diff) {
    return <div className="p-4 text-center text-sm text-muted-foreground">No changes in this stash</div>;
  }
  return diff.split('\n').map((line, i) => {
    let cls = 'text-foreground';
    if (line.startsWith('+') && !line.startsWith('+++')) cls = 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10';
    else if (line.startsWith('-') && !line.startsWith('---')) cls = 'text-red-600 dark:text-red-400 bg-red-500/10';
    else if (line.startsWith('@@')) cls = 'text-sky-600 dark:text-sky-400';
    else if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('---') || line.startsWith('+++')) cls = 'text-muted-foreground';
    return (
      <div key={i} className={`px-3 whitespace-pre-wrap break-all font-mono text-xs leading-5 ${cls}`}>
        {line || ' '}
      </div>
    );
  });
};

function StashDiffDialog({ stash, open, onOpenChange }: { stash: Stash | null; open: boolean; onOpenChange: (open: boolean) => void }) {
  const [stat, setStat] = useState('');
  const [diff, setDiff] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !stash) return;
    let cancelled = false;
    setLoading(true);
    setStat('');
    setDiff('');
    window.electronAPI.getStashDiff(stash.name)
      .then(result => {
        if (cancelled) return;
        if (result.success) {
          setStat(result.stat || '');
          setDiff(result.diff || '');
        }
      })
      .catch(error => console.error('Failed to load stash diff:', error))
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [open, stash]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-3xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="text-foreground font-mono text-base truncate">{stash?.name}</DialogTitle>
          <DialogDescription className="text-muted-foreground truncate">
            {stash?.message}
          </DialogDescription>
        </DialogHeader>
        {loading ? (
          <div className="p-4 text-center text-sm text-muted-foreground">Loading changes...</div>
        ) : (
          <div className="min-h-0 flex-1 flex flex-col gap-2 overflow-hidden">
            {stat && <pre className="text-xs text-muted-foreground font-mono whitespace-pre-wrap">{stat}</pre>}
            <div className="flex-1 min-h-0 overflow-auto rounded-md border border-border bg-background/50">
              {renderDiffLines(diff)}
            </div>
          </div>
        )}
        <div className="flex justify-end">
          <Button variant="outline" onClick={() => onOpenChange(false)} className="bg-secondary border-border text-foreground hover:bg-muted">
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function StashList({ stashes, onApplyStash, onPopStash, onStashBranch, onDeleteStash }: StashListProps) {
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; stash: Stash } | null>(null);
  const [isExpanded, setIsExpanded] = useState(true);
  const [filter, setFilter] = useState('');
  const [diffStash, setDiffStash] = useState<Stash | null>(null);
  const [branchDialog, setBranchDialog] = useState<{ isOpen: boolean; stash: Stash | null; branchName: string }>({ isOpen: false, stash: null, branchName: '' });
  const menuRef = useRef<HTMLDivElement>(null);

  const handleContextMenu = (e: React.MouseEvent, stash: Stash) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY, stash });
  };

  const handleCloseContextMenu = () => {
    setContextMenu(null);
  };

  const openBranchDialog = (stash: Stash) => {
    setBranchDialog({ isOpen: true, stash, branchName: `stash-${stash.name.replace(/[^a-zA-Z0-9._/-]+/g, '-')}` });
    setContextMenu(null);
  };

  const submitBranchDialog = () => {
    const name = branchDialog.branchName.trim();
    if (!branchDialog.stash) return;
    if (!name) {
      toast.error('Branch name cannot be empty');
      return;
    }
    if (!/^[a-zA-Z0-9/._-]+$/.test(name)) {
      toast.error('Branch name contains invalid characters');
      return;
    }
    onStashBranch?.(name, branchDialog.stash.name);
    setBranchDialog({ isOpen: false, stash: null, branchName: '' });
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };

    if (contextMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [contextMenu]);

  const menuItem = "px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2";

  return (
    <>
      <div className="border-b border-border p-3 flex items-center gap-2 text-foreground cursor-pointer hover:bg-accent/30 transition-colors"
           onClick={() => setIsExpanded(!isExpanded)}>
        {isExpanded ? <ChevronDown className="size-4 text-muted-foreground" /> : <ChevronRight className="size-4 text-muted-foreground" />}
        <Archive className="size-4" />
        <h3 className="font-semibold text-sm">Stashes</h3>
      </div>
      {isExpanded && (
        <div className="flex flex-col">
          <div className="p-2 border-b border-border">
            <div className="relative">
              <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3 text-muted-foreground" />
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter stashes..."
                className="h-7 pl-7 text-xs bg-secondary/50 border-border text-foreground placeholder:text-muted-foreground focus-visible:ring-zinc-700"
              />
            </div>
          </div>
          <div className="">
            {stashes.length === 0 ? (
              <div className="p-4 text-center text-sm text-muted-foreground">No stashes</div>
            ) : (
              <div className="divide-y divide-border">
                {stashes
                  .filter(s => s.message.toLowerCase().includes(filter.toLowerCase()) || s.name.toLowerCase().includes(filter.toLowerCase()))
                  .map((stash) => (
                    <div
                      key={stash.name}
                      className="group flex items-center justify-between p-2.5 transition-colors hover:bg-accent/50"
                      onContextMenu={(e) => handleContextMenu(e, stash)}
                    >
                      <div className="flex min-w-0 flex-1 items-start gap-2.5">
                        <Archive className="size-3.5 flex-shrink-0 mt-0.5 text-amber-400" />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-foreground">{stash.message}</div>
                          <div className="text-[10px] text-muted-foreground">{stash.name}</div>
                        </div>
                      </div>
                      <button
                        className="p-1 rounded-md opacity-0 transition-opacity group-hover:opacity-100 hover:bg-muted text-muted-foreground hover:text-foreground"
                        title="Show changes in this stash"
                        onClick={(e) => { e.stopPropagation(); setDiffStash(stash); }}
                      >
                        <Eye className="size-3.5" />
                      </button>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
      {contextMenu && (
        <div
          ref={menuRef}
          className="fixed z-50 bg-secondary border border-border rounded-md shadow-xl overflow-hidden py-1 min-w-[170px]"
          style={{ left: contextMenu.x, top: contextMenu.y }}
        >
          <div className={menuItem} onClick={() => { setDiffStash(contextMenu.stash); handleCloseContextMenu(); }}>
            <Eye className="size-3.5 text-muted-foreground" /> Show changes...
          </div>
          <div className={menuItem} onClick={() => { onApplyStash(contextMenu.stash.name); handleCloseContextMenu(); }}>
            <Archive className="size-3.5 text-muted-foreground" /> Apply (keep stash)
          </div>
          <div className={menuItem} onClick={() => { onApplyStash(contextMenu.stash.name, { index: true }); handleCloseContextMenu(); }}>
            <Archive className="size-3.5 text-muted-foreground" /> Apply with staged changes
          </div>
          {onPopStash && (
            <div className={menuItem} onClick={() => { onPopStash(contextMenu.stash.name); handleCloseContextMenu(); }}>
              <Archive className="size-3.5 text-muted-foreground" /> Pop (apply and remove)
            </div>
          )}
          {onStashBranch && (
            <div className={`${menuItem} border-t border-border/50`} onClick={() => openBranchDialog(contextMenu.stash)}>
              <Archive className="size-3.5 text-muted-foreground" /> Apply to new branch...
            </div>
          )}
          <div className={`${menuItem} text-red-400 border-t border-border/50`} onClick={() => { onDeleteStash(contextMenu.stash.name); handleCloseContextMenu(); }}>
            <Archive className="size-3.5" /> Delete Stash
          </div>
        </div>
      )}

      <StashDiffDialog stash={diffStash} open={!!diffStash} onOpenChange={(open) => !open && setDiffStash(null)} />

      <Dialog open={branchDialog.isOpen} onOpenChange={(open) => {
        if (!open) setBranchDialog({ isOpen: false, stash: null, branchName: '' });
      }}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="text-foreground">Apply Stash to New Branch</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Creates a branch at the commit where <span className="font-mono text-foreground">{branchDialog.stash?.name}</span> was made and applies the stash there.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              value={branchDialog.branchName}
              onChange={(e) => setBranchDialog({ ...branchDialog, branchName: e.target.value })}
              placeholder="new-branch-name"
              className="bg-secondary border-border text-foreground font-mono"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  submitBranchDialog();
                }
              }}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setBranchDialog({ isOpen: false, stash: null, branchName: '' })}
                className="bg-secondary border-border text-foreground hover:bg-muted"
              >
                Cancel
              </Button>
              <Button
                onClick={submitBranchDialog}
                className="bg-emerald-600 hover:bg-emerald-700 text-white"
                disabled={!branchDialog.branchName.trim()}
              >
                Create Branch
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
