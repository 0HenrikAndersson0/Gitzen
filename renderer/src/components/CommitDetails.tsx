import { X, FileText, FilePlus, FileX, Copy, Check, History } from 'lucide-react';
import React, { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { parseDiff, FileChangeDiff } from '../lib/diffUtils';
import { DiffViewer } from './DiffViewer/DiffViewer';
import { BlameViewer } from './BlameViewer';

interface FileChange {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  additions: number;
  deletions: number;
  diff?: FileChangeDiff;
}

interface CommitDetailsProps {
  commit: {
    id: string;
    hash: string;
    message: string;
    author: string;
    timestamp: Date;
    branch?: string;
  };
  onClose: () => void;
}

export function CommitDetails({ commit, onClose }: CommitDetailsProps) {
  const [files, setFiles] = useState<FileChange[]>([]);
  const [selectedFile, setSelectedFile] = useState<FileChange | null>(null);
  const [copiedHash, setCopiedHash] = useState(false);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('unified');
  const [sidebarWidth, setSidebarWidth] = useState(300);
  const [showBlame, setShowBlame] = useState(false);
  const [showFullMessage, setShowFullMessage] = useState(false);
  const commitSubject = commit.message.split(/\r?\n/, 1)[0];
  const canExpandMessage = commit.message.length > 120 || commit.message !== commitSubject;

  // Reset blame view when switching files
  useEffect(() => {
    setShowBlame(false);
  }, [selectedFile]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    const loadDiff = async () => {
      setLoading(true);
      try {
        const result = await (window as any).electronAPI.getCommitDiff(commit.hash);
        if (result.success && result.files) {
          const parsedFiles = result.files.map((file: any) => {
            const diff = file.diff ? parseDiff(file.diff) : undefined;
            return {
              ...file,
              diff,
            };
          });
          setFiles(parsedFiles);
          if (parsedFiles.length > 0) {
            setSelectedFile(parsedFiles[0]);
          }
        } else {
          toast.error(result.error || 'Failed to load commit diff');
        }
      } catch (error) {
        console.error('Failed to load diff:', error);
        toast.error('Failed to load commit diff');
      } finally {
        setLoading(false);
      }
    };

    loadDiff();
  }, [commit.hash]);

  const handleCopyHash = () => {
    navigator.clipboard.writeText(commit.hash);
    setCopiedHash(true);
    setTimeout(() => setCopiedHash(false), 2000);
  };

  const startResizing = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.pageX;
    const startWidth = sidebarWidth;

    const onMouseMove = (moveEvent: MouseEvent) => {
      const delta = moveEvent.pageX - startX;
      // Constrain sidebar between 200px and 50% of the window width
      const maxWidth = window.innerWidth * 0.5;
      setSidebarWidth(Math.max(200, Math.min(startWidth + delta, maxWidth)));
    };

    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = 'default';
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    document.body.style.cursor = 'col-resize';
  };

  const getFileIcon = (status: FileChange['status']) => {
    switch (status) {
      case 'added':
        return <FilePlus className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
      case 'deleted':
        return <FileX className="h-4 w-4 text-red-600 dark:text-red-400" />;
      default:
        return <FileText className="h-4 w-4 text-foreground dark:text-foreground" />;
    }
  };

  const getStatusColor = (status: FileChange['status']) => {
    switch (status) {
      case 'added':
        return 'text-emerald-600 dark:text-emerald-400';
      case 'deleted':
        return 'text-red-600 dark:text-red-400';
      default:
        return 'text-foreground dark:text-foreground';
    }
  };

  if (loading) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-4 animate-in fade-in duration-200">
        <div className="rounded-lg border border-border bg-card p-6 shadow-lg flex items-center gap-3">
          <div className="h-5 w-5 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <div className="text-foreground font-medium">Loading commit diff...</div>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-sm p-2 sm:p-6 lg:p-8 animate-in fade-in duration-200">
      <div className="flex h-full w-full flex-col rounded-xl border border-border bg-card shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="z-10 flex max-h-[45%] shrink-0 items-start justify-between overflow-y-auto border-b border-border bg-muted/30 p-4 sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 className="line-clamp-2 break-words text-base font-semibold tracking-tight text-foreground sm:text-xl" title={commitSubject}>
              {commitSubject}
            </h2>
            {canExpandMessage && (
              <button
                type="button"
                onClick={() => setShowFullMessage(prev => !prev)}
                className="mt-1 text-xs font-medium text-primary hover:underline"
              >
                {showFullMessage ? 'Hide full message' : 'Show full message'}
              </button>
            )}
            {showFullMessage && (
              <p className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-background/50 p-2 text-xs text-muted-foreground">{commit.message}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground/80 sm:gap-3 sm:text-sm">
              <span className="text-foreground">{commit.author}</span>
              {commit.branch && (
                <span className="max-w-full truncate rounded-full bg-primary/10 px-2 py-0.5 text-xs text-primary" title={commit.branch}>{commit.branch}</span>
              )}
              <button
                onClick={handleCopyHash}
                className="flex items-center gap-1.5 rounded bg-secondary/50 px-2 py-1 font-mono text-xs text-foreground/80 transition-colors hover:bg-secondary"
              >
                <code>{commit.hash}</code>
                {copiedHash ? (
                  <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <Copy className="h-3.5 w-3.5" />
                )}
              </button>
              <span>{commit.timestamp.toLocaleString()}</span>
            </div>
          </div>
          <button
            onClick={onClose}
            className="ml-2 flex-none rounded-full p-2 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground sm:ml-4"
            aria-label="Close commit details"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto md:flex-row md:overflow-hidden">
          {/* File List Sidebar */}
          <div
            style={{ '--sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
            className="flex max-h-28 w-full shrink-0 flex-col border-b border-border bg-muted/10 md:max-h-none md:w-[var(--sidebar-width)] md:border-b-0 md:border-r"
          >
            <div className="z-10 shrink-0 border-b border-border bg-background p-2 shadow-sm md:p-4">
              <h3 className="font-semibold text-foreground flex items-center gap-2 text-sm">
                Changed Files
                <span className="bg-secondary px-2 py-0.5 rounded-full text-xs font-medium">{files.length}</span>
              </h3>
              <div className="mt-2 flex gap-4 text-xs font-medium">
                <span className="text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                  <span className="text-[10px] opacity-70">++</span>
                  {files.reduce((sum, f) => sum + f.additions, 0)}
                </span>
                <span className="text-red-600 dark:text-red-400 flex items-center gap-1">
                  <span className="text-[10px] opacity-70">--</span>
                  {files.reduce((sum, f) => sum + f.deletions, 0)}
                </span>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 p-2 space-y-1">
              {files.map((file, index) => (
                <button
                  key={index}
                  onClick={() => setSelectedFile(file)}
                  className={`flex w-full items-start gap-3 rounded-md p-3 text-left transition-all ${selectedFile?.path === file.path
                      ? 'bg-primary/10 border border-primary/20 shadow-sm'
                      : 'hover:bg-accent/50 border border-transparent'
                    }`}
                >
                  <div className="mt-0.5">{getFileIcon(file.status)}</div>
                  <div className="min-w-0 flex-1">
                    <div className={`truncate text-sm font-medium ${getStatusColor(file.status)}`}>
                      {file.path.split('/').pop()}
                    </div>
                    <div className="truncate text-[11px] text-muted-foreground/70 mt-0.5">{file.path}</div>
                    <div className="mt-1.5 flex gap-3 text-[11px] font-mono">
                      {file.additions > 0 && (
                        <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>
                      )}
                      {file.deletions > 0 && (
                        <span className="text-red-600 dark:text-red-400">-{file.deletions}</span>
                      )}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>

          <div
            className="group relative z-20 -ml-[3px] hidden w-1.5 shrink-0 cursor-col-resize items-center justify-center bg-transparent transition-colors hover:bg-primary/50 active:bg-primary md:flex"
            onMouseDown={startResizing}
          >
            <div className="absolute inset-y-0 -left-2 -right-2 bg-transparent" />
            <div className="h-8 w-1 rounded-full bg-border group-hover:bg-primary/50 transition-colors" />
          </div>

          {/* Diff Viewer Main Area */}
          <div className="flex min-h-[180px] min-w-0 flex-1 flex-col bg-background md:min-h-0">
            {selectedFile ? (
              <>
                <div className="z-10 flex shrink-0 flex-col gap-2 border-b border-border bg-card/50 px-3 py-2 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:px-5">
                  <div className="flex min-w-0 items-center gap-2.5">
                    {getFileIcon(selectedFile.status)}
                    <span className="truncate font-mono text-sm font-medium text-foreground" title={selectedFile.path}>{selectedFile.path}</span>
                  </div>
                  <div className="flex flex-none self-start rounded-md border border-border bg-secondary p-0.5 shadow-sm sm:self-auto">
                    <button
                      onClick={() => { setViewMode('split'); setShowBlame(false); }}
                      className={`whitespace-nowrap rounded px-3 py-1 text-xs font-medium transition-all ${!showBlame && viewMode === 'split'
                          ? 'bg-background shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      Side-by-Side
                    </button>
                    <button
                      onClick={() => { setViewMode('unified'); setShowBlame(false); }}
                      className={`whitespace-nowrap rounded px-3 py-1 text-xs font-medium transition-all ${!showBlame && viewMode === 'unified'
                          ? 'bg-background shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      Unified
                    </button>
                    <button
                      onClick={() => setShowBlame(true)}
                      className={`flex items-center gap-1 whitespace-nowrap rounded px-3 py-1 text-xs font-medium transition-all ${showBlame
                          ? 'bg-background shadow-sm text-foreground'
                          : 'text-muted-foreground hover:text-foreground'
                        }`}
                    >
                      <History className="h-3 w-3" />
                      Blame
                    </button>
                  </div>
                </div>

                <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
                  {showBlame ? (
                    <BlameViewer filePath={selectedFile.path} commitHash={commit.hash} />
                  ) : (
                    <DiffViewer
                      hunks={selectedFile.diff?.hunks || []}
                      viewMode={viewMode}
                      readOnly={true}
                    />
                  )}
                </div>
              </>
            ) : (
              <div className="flex flex-1 flex-col items-center justify-center text-muted-foreground gap-4">
                <div className="h-16 w-16 rounded-full bg-muted/50 flex items-center justify-center">
                  <FileText className="h-8 w-8 opacity-50" />
                </div>
                <p>Select a file to view its changes</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
