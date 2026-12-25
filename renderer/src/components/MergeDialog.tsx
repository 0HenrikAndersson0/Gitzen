import { useEffect, useState } from 'react';
import { GitMerge } from 'lucide-react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Button } from './ui/button';
import { Input } from './ui/input';

interface MergeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Branch that gets merged in */
  sourceBranch: string;
  /** Currently checked out branch the source is merged into */
  targetBranch: string;
  onConfirm: (options: MergeOptions) => void;
}

type Choice = NonNullable<MergeOptions['strategy']> | 'default';

const OPTIONS: Array<{ value: Choice; title: string; description: string }> = [
  {
    value: 'default',
    title: 'Merge commit',
    description: 'Always creates a merge commit (git merge --no-ff) that records the source branch in history.',
  },
  {
    value: 'ff-only',
    title: 'Fast-forward only',
    description: 'Only moves the branch pointer if it has not diverged (git merge --ff-only). Fails otherwise.',
  },
  {
    value: 'squash',
    title: 'Squash',
    description: 'Combines the source changes into a single commit that you create afterwards (git merge --squash).',
  },
];

export function MergeDialog({ open, onOpenChange, sourceBranch, targetBranch, onConfirm }: MergeDialogProps) {
  const [choice, setChoice] = useState<Choice>('default');
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (open) {
      setChoice('default');
      setMessage('');
    }
  }, [open]);

  const handleConfirm = () => {
    const options: MergeOptions = {};
    if (choice === 'squash' || choice === 'ff-only') {
      options.strategy = choice;
    }
    if (message.trim()) options.message = message.trim();
    onConfirm(options);
    onOpenChange(false);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-md">
        <DialogHeader>
          <DialogTitle className="text-foreground flex items-center gap-2">
            <GitMerge className="size-5" />
            Merge into <span className="font-mono text-info">{targetBranch}</span>
          </DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Choose how to integrate <span className="font-mono font-semibold text-foreground">{sourceBranch}</span>.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          {OPTIONS.map(option => (
            <button
              key={option.value}
              type="button"
              onClick={() => setChoice(option.value)}
              className={`flex flex-col items-start gap-1 p-4 rounded-lg border text-left transition-colors ${
                choice === option.value
                  ? 'border-primary bg-primary/10'
                  : 'border-border bg-card/50 hover:bg-accent'
              }`}
            >
              <span className="flex items-center gap-2">
                <span className={`size-3 rounded-full border ${choice === option.value ? 'border-primary bg-primary' : 'border-muted-foreground/40'}`} />
                <span className="font-semibold text-foreground">{option.title}</span>
              </span>
              <span className="text-xs text-muted-foreground">{option.description}</span>
            </button>
          ))}
        </div>

        {choice !== 'squash' && (
          <div>
            <label htmlFor="merge-message" className="text-xs text-muted-foreground">Merge commit message (optional)</label>
            <Input
              id="merge-message"
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder={`Merge branch '${sourceBranch}'${targetBranch !== sourceBranch ? ` into ${targetBranch}` : ''}`}
              className="mt-1 bg-secondary border-border text-foreground font-mono text-xs"
            />
          </div>
        )}

        <div className="flex justify-end gap-2 mt-2">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="bg-secondary border-border text-foreground hover:bg-muted"
          >
            Cancel
          </Button>
          <Button
            onClick={handleConfirm}
            className="bg-emerald-600 hover:bg-emerald-700 text-white"
          >
            <GitMerge className="mr-2 size-4" />
            Merge
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
