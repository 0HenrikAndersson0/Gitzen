import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Input } from './ui/input';
import { Textarea } from './ui/textarea';
import { Button } from './ui/button';
import { Checkbox } from './ui/checkbox';

interface CreateTagDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onTagCreated: () => void;
  commitHash?: string; // Optional: if provided, creates tag at this commit
}

export function CreateTagDialog({ open, onOpenChange, onTagCreated, commitHash }: CreateTagDialogProps) {
  const [newTagName, setNewTagName] = useState('');
  const [annotate, setAnnotate] = useState(true);
  const [tagMessage, setTagMessage] = useState('');

  useEffect(() => {
    if (open) {
      setNewTagName('');
      setAnnotate(true);
      setTagMessage('');
    }
  }, [open]);

  const handleCreateTag = async () => {
    const name = newTagName.trim();
    if (!name) {
      toast.error('Tag name cannot be empty');
      return;
    }

    if (!/^[a-zA-Z0-9/._-]+$/.test(name)) {
        toast.error('Tag name contains invalid characters');
        return;
    }

    const message = annotate ? tagMessage.trim() : '';
    if (annotate && !message) {
      toast.error('Annotated tags need a message (or uncheck "Annotated")');
      return;
    }

    try {
      const result = await window.electronAPI.createTag(name, commitHash, message || undefined);
      if (result.success) {
        toast.success(`Created ${annotate ? 'annotated ' : ''}tag ${name}${commitHash ? ` at ${commitHash.substring(0, 7)}` : ''}`);
        onOpenChange(false);
        onTagCreated();
      } else {
        toast.error(result.error || 'Failed to create tag');
      }
    } catch (error) {
      toast.error('Failed to create tag');
      console.error('Create tag error:', error);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border">
        <DialogHeader>
          <DialogTitle className="text-foreground">Create New Tag</DialogTitle>
          <DialogDescription className="text-muted-foreground">
            Enter a name for the new tag. {commitHash ? `It will be created at commit ${commitHash.substring(0, 7)}.` : 'It will be created at the current HEAD.'}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <Input
            value={newTagName}
            onChange={(e) => setNewTagName(e.target.value)}
            placeholder="v1.0.0"
            className="bg-secondary border-border text-foreground"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !annotate) {
                handleCreateTag();
              }
            }}
            autoFocus
          />
          <div className="flex items-start space-x-2">
            <Checkbox
              id="annotate-tag"
              checked={annotate}
              onCheckedChange={(checked) => setAnnotate(checked === true)}
              className="mt-0.5"
            />
            <label htmlFor="annotate-tag" className="grid gap-1 text-sm font-normal cursor-pointer">
              <span>Annotated tag</span>
              <span className="text-xs font-normal text-muted-foreground">
                Stores a message, tagger and date (git tag -a). Release tags are usually annotated.
              </span>
            </label>
          </div>
          {annotate && (
            <Textarea
              value={tagMessage}
              onChange={(e) => setTagMessage(e.target.value)}
              placeholder="Release v1.0.0"
              className="h-20 bg-secondary border-border text-foreground resize-none"
            />
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              onClick={() => onOpenChange(false)}
              className="bg-secondary border-border text-foreground hover:bg-muted"
            >
              Cancel
            </Button>
            <Button
              onClick={handleCreateTag}
              className="bg-amber-600 hover:bg-amber-700 text-white"
              disabled={!newTagName.trim() || (annotate && !tagMessage.trim())}
            >
              Create Tag
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
