import { AlertTriangle, ExternalLink } from 'lucide-react';

interface TruncatedDiffNoticeProps {
  /** Shown when the whole commit/compare diff was too large; individual files can still be loaded */
  file?: { path: string };
  onLoad?: () => void;
  onOpenDiffTool?: () => void;
}

const ACTION = 'flex items-center gap-1.5 rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent';

/** Replaces a diff that git produced but that is too large to show inline */
export function TruncatedDiffNotice({ file, onLoad, onOpenDiffTool }: TruncatedDiffNoticeProps) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <AlertTriangle className="size-8 text-amber-500" />
      <div className="text-sm font-medium text-foreground">
        {file ? `The diff of ${file.path} is too large to display inline.` : 'This diff is too large to display inline.'}
      </div>
      <div className="max-w-md text-xs text-muted-foreground">
        Large diffs (lock files, generated code, data dumps) are expensive to render. You can still load this one file, or open it in your external diff tool.
      </div>
      <div className="flex flex-wrap justify-center gap-2">
        {onLoad && (
          <button type="button" className={`${ACTION} bg-primary text-primary-foreground hover:bg-primary/90`} onClick={onLoad}>
            Load this file's diff
          </button>
        )}
        {onOpenDiffTool && (
          <button type="button" className={ACTION} onClick={onOpenDiffTool}>
            <ExternalLink className="h-3.5 w-3.5" />
            Open in diff tool
          </button>
        )}
      </div>
    </div>
  );
}
