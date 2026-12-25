import { useEffect, useState } from 'react';
import { Archive } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';

interface StashDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Number of changed files that will be stashed */
  changedFileCount: number;
  onStash: (message: string | undefined, options: StashOptions) => void;
}

export function StashDialog({ open, onOpenChange, changedFileCount, onStash }: StashDialogProps) {
  const [message, setMessage] = useState('');
  const [includeUntracked, setIncludeUntracked] = useState(false);
  const [keepIndex, setKeepIndex] = useState(false);

  useEffect(() => {
    if (open) {
      setMessage('');
      setIncludeUntracked(false);
      setKeepIndex(false);
    }
  }, [open]);

  const handleStash = () => {
    const options: StashOptions = {};
    if (includeUntracked) options.includeUntracked = true;
    if (keepIndex) options.keepIndex = true;
    onStash(message.trim() || undefined, options);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="text-foreground flex items-center gap-2">
            <Archive className="size-5" />
            Stash Changes
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Temporarily shelve {changedFileCount === 1 ? 'the changed file' : `${changedFileCount} changed files`} so the working tree can be restored later.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div>
            <label htmlFor="stash-message" className="text-xs text-muted-foreground">Message (optional)</label>
            <Input
              id="stash-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="WIP on current branch"
              className="mt-1 bg-secondary border-border text-foreground font-mono text-xs"
              autoFocus
            />
          </div>

          <div className="space-y-3">
            <div className="flex items-start space-x-2">
              <Checkbox
                id="stash-include-untracked"
                checked={includeUntracked}
                onCheckedChange={(checked) => setIncludeUntracked(checked === true)}
                className="mt-0.5"
              />
              <label htmlFor="stash-include-untracked" className="grid gap-1 text-sm font-normal cursor-pointer">
                <span>Include untracked files</span>
                <span className="text-xs font-normal text-muted-foreground">Also stash new files that have not been added yet (git stash -u)</span>
              </label>
            </div>
            <div className="flex items-start space-x-2">
              <Checkbox
                id="stash-keep-index"
                checked={keepIndex}
                onCheckedChange={(checked) => setKeepIndex(checked === true)}
                className="mt-0.5"
              />
              <label htmlFor="stash-keep-index" className="grid gap-1 text-sm font-normal cursor-pointer">
                <span>Keep staged changes</span>
                <span className="text-xs font-normal text-muted-foreground">Leave everything that is already staged in the index (git stash --keep-index)</span>
              </label>
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="bg-secondary border-border text-foreground hover:bg-muted"
            >
              Cancel
            </Button>
            <Button
              onClick={handleStash}
              className="bg-amber-600 hover:bg-amber-700 text-white"
            >
              <Archive className="mr-2 size-4" />
              Stash
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
