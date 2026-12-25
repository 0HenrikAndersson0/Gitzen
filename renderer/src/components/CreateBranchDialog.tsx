import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Input } from './ui/input';
import { Button } from './ui/button';

interface CreateBranchDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Short label of the commit the branch will point at, e.g. "abc1234" */
  startPointLabel: string;
  /** Called with the branch name; return false (or throw) to keep the dialog open */
  onCreate: (name: string) => boolean | void | Promise<boolean | void>;
}

export function CreateBranchDialog({ open, onOpenChange, startPointLabel, onCreate }: CreateBranchDialogProps) {
  const [branchName, setBranchName] = useState('');
  const [isCreating, setIsCreating] = useState(false);

  useEffect(() => {
    if (open) setBranchName('');
  }, [open]);

  const handleCreate = async () => {
    const name = branchName.trim();
    if (!name) {
      toast.error('Branch name cannot be empty');
      return;
    }
    if (!/^[a-zA-Z0-9/._-]+$/.test(name)) {
      toast.error('Branch name contains invalid characters');
      return;
    }

    setIsCreating(true);
    try {
      const created = await onCreate(name);
      if (created !== false) {
        onOpenChange(false);
      }
    } catch (error) {
      console.error('Failed to create branch:', error);
      toast.error(error instanceof Error ? error.message : 'Failed to create branch');
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onOpenChange(false)}>
      <DialogContent className="bg-card border-border">
        <DialogHeader>
          <DialogTitle className="text-foreground">Create Branch at Commit</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Create and check out a new branch pointing at <span className="font-mono font-semibold text-foreground">{startPointLabel}</span>.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Input
            value={branchName}
            onChange={(e) => setBranchName(e.target.value)}
            placeholder="branch-name"
            className="bg-secondary border-border text-foreground"
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                handleCreate();
              }
            }}
            autoFocus
          />
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="bg-secondary border-border text-foreground hover:bg-muted"
            >
              Cancel
            </Button>
            <Button
              onClick={handleCreate}
              className="bg-emerald-600 hover:bg-emerald-700 text-white"
              disabled={!branchName.trim() || isCreating}
            >
              Create Branch
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
