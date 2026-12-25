import { useEffect, useState } from 'react';
import { FileImage, FileQuestion } from 'lucide-react';
import { imageMimeType, formatBytes } from '../../lib/diffPreferences';

export interface BlobVersion {
  /** base64 encoded content */
  data: string;
  size: number;
}

interface FileContentDiffProps {
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed';
  isImage: boolean;
  /** Loads the previous version; resolves to null when the file did not exist before */
  loadOld: () => Promise<BlobVersion | null>;
  /** Loads the new version; resolves to null when the file was deleted */
  loadNew: () => Promise<BlobVersion | null>;
}

interface Loaded {
  old: BlobVersion | null;
  new: BlobVersion | null;
  error?: string;
}

const VERSION_STATES: Record<string, string> = {
  modified: 'old version',
  added: 'added',
  deleted: 'deleted',
  renamed: 'renamed',
};

/**
 * Shows image and other binary files that have no textual diff: images side by side
 * (old and new), other binaries with their sizes.
 */
export function FileContentDiff({ path, status, isImage, loadOld, loadNew }: FileContentDiffProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoaded(null);
    Promise.all([
      status === 'added' ? Promise.resolve(null) : loadOld().catch(() => null),
      status === 'deleted' ? Promise.resolve(null) : loadNew().catch(() => null),
    ])
      .then(([oldVersion, newVersion]) => {
        if (cancelled) return;
        setLoaded({
          old: oldVersion,
          new: newVersion,
          error: !oldVersion && !newVersion ? 'Neither version of this file could be loaded.' : undefined,
        });
      });
    return () => { cancelled = true; };
    // Loaders are re-created by the parent on every render; the file path is the real dependency
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, status]);

  if (!loaded) {
    return <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">Loading file contents...</div>;
  }

  if (loaded.error) {
    return <div className="flex flex-1 items-center justify-center p-8 text-sm text-red-400">{loaded.error}</div>;
  }

  if (isImage && (loaded.old || loaded.new)) {
    return (
      <div className="flex flex-1 flex-col gap-3 overflow-auto p-4">
        <div className={`grid flex-1 gap-4 ${loaded.old && loaded.new ? 'grid-cols-2' : 'grid-cols-1'}`}>
          {loaded.old && (
            <figure className="flex min-h-0 flex-col gap-2 rounded-md border border-border bg-background/50 p-3">
              <figcaption className="flex items-center justify-between text-xs text-muted-foreground">
                <span>Original</span>
                <span>{formatBytes(loaded.old.size)}</span>
              </figcaption>
              <img
                src={`data:${imageMimeType(path)};base64,${loaded.old.data}`}
                alt={`Original ${path}`}
                className="max-h-full min-h-0 flex-1 self-start contain object-contain"
              />
            </figure>
          )}
          {loaded.new && (
            <figure className="flex min-h-0 flex-col gap-2 rounded-md border border-border bg-background/50 p-3">
              <figcaption className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{status === 'added' ? 'Added image' : status === 'renamed' ? 'Renamed image' : 'Modified'}</span>
                <span>{formatBytes(loaded.new.size)}</span>
              </figcaption>
              <img
                src={`data:${imageMimeType(path)};base64,${loaded.new.data}`}
                alt={`New ${path}`}
                className="max-h-full min-h-0 flex-1 self-start contain object-contain"
              />
            </figure>
          )}
        </div>
        {loaded.old && loaded.new && loaded.old.size !== loaded.new.size && (
          <p className="text-xs text-muted-foreground">
            Size changed from {formatBytes(loaded.old.size)} to {formatBytes(loaded.new.size)}
            {loaded.old.data === loaded.new.data ? ' (the image content is identical)' : ''}.
          </p>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      {isImage ? (
        <FileImage className="size-10 text-muted-foreground/60" />
      ) : (
        <FileQuestion className="size-10 text-muted-foreground/60" />
      )}
      <div className="text-sm font-medium text-foreground">Binary file ({VERSION_STATES[status] || 'modified'})</div>
      <div className="text-xs text-muted-foreground">
        {loaded.old && loaded.new
          ? `${formatBytes(loaded.old.size)} → ${formatBytes(loaded.new.size)}`
          : loaded.new
            ? `${formatBytes(loaded.new.size)}`
            : loaded.old
              ? `Was ${formatBytes(loaded.old.size)}`
              : 'No content available'}
      </div>
      <div className="text-xs text-muted-foreground">Binary files have no line-based diff. Use the external diff tool to compare them.</div>
    </div>
  );
}
