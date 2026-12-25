import { useState, useRef, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import {
  FileCheck,
  FileCode2,
  FileImage,
  FileJson,
  FileText,
  FileX,
  Folder,
  FolderOpen,
  FolderSearch,
  ExternalLink,
  EyeOff,
  FilePen,
  ListTree,
  List,
  Search,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { Checkbox } from './ui/checkbox';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { FileDiff } from './FileDiff';

interface FileChange {
  path: string;
  status: 'modified' | 'added' | 'deleted';
  staged: boolean;
}

export type FileIndexFlag = 'assume-unchanged' | 'skip-worktree';

interface FileStagingProps {
  files: FileChange[];
  onStageFiles?: (paths: string[]) => void;
  onUnstageFiles?: (paths: string[]) => void;
  onRevertFiles?: (paths: string[]) => void;
  onStashFiles?: (paths: string[]) => void;
  onRevertFile?: (path: string) => void;
  onDeleteFile?: (path: string) => void;
  onIgnoreFile?: (path: string, scope: 'gitignore' | 'exclude') => void;
  onMoveFile?: (oldPath: string, newPath: string) => Promise<boolean> | void;
  onToggleFileFlag?: (path: string, flag: FileIndexFlag, enabled: boolean) => void;
  onRefresh?: () => void;
  selectedFileIndex?: number;
  selectedPaths?: Set<string>;
  onSelectionChange?: (paths: Set<string>) => void;
}

interface TreeNode {
  name: string;
  /** Repository-relative path of the folder ('' for the root) */
  path: string;
  folders: Map<string, TreeNode>;
  files: FileChange[];
}

const VIEW_STORAGE_KEY = 'gitzen-changes-view';

function loadViewMode(): 'tree' | 'list' {
  try {
    return localStorage.getItem(VIEW_STORAGE_KEY) === 'list' ? 'list' : 'tree';
  } catch {
    return 'tree';
  }
}

/** Groups files by folder into a tree, preserving the order of the files */
function buildTree(files: FileChange[]): TreeNode {
  const root: TreeNode = { name: '', path: '', folders: new Map(), files: [] };
  for (const file of files) {
    const parts = file.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const name = parts[i];
      let child = node.folders.get(name);
      if (!child) {
        child = { name, path: parts.slice(0, i + 1).join('/'), folders: new Map(), files: [] };
        node.folders.set(name, child);
      }
      node = child;
    }
    node.files.push(file);
  }
  return root;
}

const CODE_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'css', 'scss', 'less', 'html', 'htm', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'sh', 'sql', 'yml', 'yaml', 'toml', 'xml', 'php', 'dart', 'lua']);
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'avif', 'ico', 'tif', 'tiff', 'svg', 'heic']);
const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt', 'rst', 'log']);

function FileIcon({ path, className }: { path: string; className?: string }) {
  const extension = path.split('.').pop()?.toLowerCase() || '';
  if (IMAGE_EXTENSIONS.has(extension)) return <FileImage className={className} />;
  if (extension === 'json') return <FileJson className={className} />;
  if (CODE_EXTENSIONS.has(extension)) return <FileCode2 className={className} />;
  if (TEXT_EXTENSIONS.has(extension)) return <FileText className={className} />;
  return <FileText className={className} />;
}

function fileManagerLabel(): string {
  const platform = navigator.platform || '';
  if (/win/i.test(platform)) return 'Reveal in Explorer';
  if (/mac/i.test(platform)) return 'Reveal in Finder';
  return 'Show in file manager';
}

export function FileStaging({
  files,
  onStageFiles,
  onUnstageFiles,
  onRevertFiles,
  onStashFiles,
  onRevertFile,
  onDeleteFile,
  onIgnoreFile,
  onMoveFile,
  onToggleFileFlag,
  onRefresh,
  selectedFileIndex,
  selectedPaths: externalSelectedPaths,
  onSelectionChange,
}: FileStagingProps) {
  const [viewMode, setViewMode] = useState<'tree' | 'list'>(loadViewMode);
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; file: FileChange } | null>(null);
  const [menuFlags, setMenuFlags] = useState<{ assumeUnchanged: boolean; skipWorktree: boolean } | null>(null);
  const [selectedFile, setSelectedFile] = useState<FileChange | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ open: boolean; file: FileChange | null; newPath: string }>({ open: false, file: null, newPath: '' });
  // Tracked files whose changes git hides (assume-unchanged / skip-worktree); shown so the flags can be cleared
  const [flaggedFiles, setFlaggedFiles] = useState<Array<{ path: string; assumeUnchanged: boolean; skipWorktree: boolean }>>([]);
  const [showFlagged, setShowFlagged] = useState(false);
  const [internalSelectedPaths, setInternalSelectedPaths] = useState<Set<string>>(new Set());
  const selectedPaths = externalSelectedPaths !== undefined ? externalSelectedPaths : internalSelectedPaths;
  const setSelectedPaths = (paths: Set<string>) => {
    if (externalSelectedPaths === undefined) {
      setInternalSelectedPaths(paths);
    }
    onSelectionChange?.(paths);
  };
  const menuRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    if (!onToggleFileFlag) return;
    let cancelled = false;
    window.electronAPI.listFlaggedFiles()
      .then(result => {
        if (!cancelled && result.success) setFlaggedFiles(result.files || []);
      })
      .catch(() => { /* the section is simply not shown */ });
    return () => { cancelled = true; };
  }, [files, onToggleFileFlag]);

  // Update selectedFile when files change to keep diff view in sync
  useEffect(() => {
    if (selectedFile) {
      const updatedFile = files.find(f => f.path === selectedFile.path);
      if (updatedFile && updatedFile !== selectedFile) {
        setSelectedFile(updatedFile);
      } else if (!updatedFile) {
        setSelectedFile(null);
      }
    }
  }, [files, selectedFile]);

  // Scroll selected item into view (keyboard navigation)
  useEffect(() => {
    if (selectedFileIndex !== undefined && selectedFileIndex >= 0 && selectedFileIndex < files.length) {
      itemRefs.current[selectedFileIndex]?.scrollIntoView({
        behavior: 'smooth',
        block: 'nearest',
      });
    }
  }, [selectedFileIndex, files.length]);

  const visibleFiles = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) return files;
    return files.filter(file => file.path.toLowerCase().includes(query));
  }, [files, filter]);

  const tree = useMemo(() => buildTree(visibleFiles), [visibleFiles]);

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders(prev => {
      const next = new Set(prev);
      if (next.has(folderPath)) {
        next.delete(folderPath);
      } else {
        next.add(folderPath);
      }
      return next;
    });
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'modified':
        return 'text-warning';
      case 'added':
        return 'text-success';
      case 'deleted':
        return 'text-destructive';
      default:
        return 'text-muted-foreground';
    }
  };

  const getStatusLabel = (status: string) => {
    switch (status) {
      case 'added':
        return 'A';
      case 'deleted':
        return 'D';
      default:
        return 'M';
    }
  };

  const handleContextMenu = async (e: React.MouseEvent, file: FileChange) => {
    e.preventDefault();
    e.stopPropagation();
    setMenuFlags(null);
    setContextMenu({
      x: e.clientX,
      y: e.clientY,
      file,
    });
    // Index flags only apply to tracked files; read them when the menu opens
    if (onToggleFileFlag && file.status !== 'added') {
      try {
        const result = await window.electronAPI.getFileFlags(file.path);
        if (result.success) {
          setMenuFlags({ assumeUnchanged: !!result.assumeUnchanged, skipWorktree: !!result.skipWorktree });
        }
      } catch {
        // Flags are optional; the menu simply does not show them
      }
    }
  };

  const handleMenuAction = async (action: 'revert' | 'delete' | 'open' | 'stage' | 'unstage' | 'stash' | 'reveal' | 'difftool' | 'ignore' | 'exclude' | 'rename' | 'assume-unchanged' | 'skip-worktree') => {
    if (!contextMenu) return;

    const file = contextMenu.file;
    const targets = selectedPaths.has(file.path) ? Array.from(selectedPaths) : [file.path];

    if (action === 'stage' && onStageFiles) {
      onStageFiles(targets);
      setSelectedPaths(new Set());
    } else if (action === 'unstage' && onUnstageFiles) {
      onUnstageFiles(targets);
      setSelectedPaths(new Set());
    } else if (action === 'revert') {
      if (onRevertFiles) {
        onRevertFiles(targets);
      } else if (onRevertFile) {
        targets.forEach(t => onRevertFile(t));
      }
      setSelectedPaths(new Set());
    } else if (action === 'stash' && onStashFiles) {
      onStashFiles(targets);
      setSelectedPaths(new Set());
    } else if (action === 'delete' && onDeleteFile) {
      targets.forEach(t => onDeleteFile(t));
      setSelectedPaths(new Set());
    } else if (action === 'open') {
      targets.forEach(t => window.electronAPI.openFileInDefaultEditor(t));
    } else if (action === 'reveal') {
      const result = await window.electronAPI.revealInFileManager(file.path);
      if (!result.success) toast.error(result.error || 'Could not show the file');
    } else if (action === 'difftool') {
      const result = await window.electronAPI.openDiffTool({ path: file.path, staged: file.staged });
      if (!result.success) toast.error(result.error || 'Failed to open the diff tool');
    } else if (action === 'ignore' && onIgnoreFile) {
      onIgnoreFile(file.path, 'gitignore');
    } else if (action === 'exclude' && onIgnoreFile) {
      onIgnoreFile(file.path, 'exclude');
    } else if (action === 'rename') {
      setRenameDialog({ open: true, file, newPath: file.path });
    } else if ((action === 'assume-unchanged' || action === 'skip-worktree') && onToggleFileFlag && menuFlags) {
      onToggleFileFlag(file.path, action, !(action === 'assume-unchanged' ? menuFlags.assumeUnchanged : menuFlags.skipWorktree));
    }
    setContextMenu(null);
  };

  // Close context menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };

    if (contextMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => {
        document.removeEventListener('mousedown', handleClickOutside);
      };
    }
  }, [contextMenu]);

  const handleNextFile = () => {
    if (!selectedFile) return;
    const currentIndex = files.findIndex(f => f.path === selectedFile.path);
    if (currentIndex === -1) return;
    const nextIndex = (currentIndex + 1) % files.length;
    setSelectedFile(files[nextIndex]);
  };

  const handlePrevFile = () => {
    if (!selectedFile) return;
    const currentIndex = files.findIndex(f => f.path === selectedFile.path);
    if (currentIndex === -1) return;
    const prevIndex = (currentIndex - 1 + files.length) % files.length;
    setSelectedFile(files[prevIndex]);
  };

  const submitRename = async () => {
    const { file, newPath } = renameDialog;
    if (!file) return;
    const target = newPath.trim();
    if (!target || target === file.path) {
      setRenameDialog({ open: false, file: null, newPath: '' });
      return;
    }
    if (path.isAbsoluteLike(target)) {
      toast.error('The new path must be relative to the repository root');
      return;
    }
    if (!onMoveFile) return;
    const success = await onMoveFile(file.path, target);
    if (success !== false) {
      setRenameDialog({ open: false, file: null, newPath: '' });
    }
  };

  const renderFileRow = (file: FileChange, index: number) => {
    const isChecked = selectedPaths.has(file.path);
    return (
      <div
        key={file.path}
        ref={(el) => { itemRefs.current[index] = el; }}
        className={`group flex items-center gap-3 rounded-md border p-2 transition-colors cursor-pointer ${
          isChecked
            ? 'border-primary bg-primary/10'
            : selectedFileIndex === index
              ? 'border-border bg-accent'
              : 'border-border bg-background/50 hover:bg-card/50'
        }`}
        onContextMenu={(e) => handleContextMenu(e, file)}
        onClick={(e) => {
          e.preventDefault();
          setSelectedFile(file);
        }}
        title={file.path}
      >
        <Checkbox
          checked={isChecked}
          onCheckedChange={(checked) => {
            const newPaths = new Set(selectedPaths);
            if (checked) {
              newPaths.add(file.path);
            } else {
              newPaths.delete(file.path);
            }
            setSelectedPaths(newPaths);
          }}
          onClick={(e) => e.stopPropagation()}
          className="border-border"
        />
        <FileIcon path={file.path} className="size-4 flex-none text-muted-foreground" />
        <span className={`font-mono text-xs ${getStatusColor(file.status)} w-3 flex-none`}>
          {getStatusLabel(file.status)}
        </span>
        {viewMode === 'tree' ? (
          // Inside a folder only the file name is needed
          <span className="font-mono text-sm truncate text-foreground">{file.path.split('/').pop()}</span>
        ) : (
          <span className="font-mono text-sm truncate text-foreground">{file.path}</span>
        )}
        {file.staged && (
          <span className="ml-auto flex-none text-[10px] bg-primary/20 text-primary px-1.5 py-0.5 rounded uppercase font-bold tracking-wider">
            Staged
          </span>
        )}
        {file.status === 'deleted' && (
          <FileX className={`${file.staged ? 'ml-1' : 'ml-auto'} flex-none size-4 text-destructive`} />
        )}
      </div>
    );
  };

  const collectFiles = (node: TreeNode): FileChange[] => {
    const result: FileChange[] = [...node.files];
    for (const child of node.folders.values()) {
      result.push(...collectFiles(child));
    }
    return result;
  };

  const renderFolder = (node: TreeNode, indexRef: { value: number }): React.ReactNode => {
    const descendants = collectFiles(node);
    if (descendants.length === 0) return null;
    const allStaged = descendants.every(file => file.staged);
    const someStaged = descendants.some(file => file.staged);
    const collapsed = collapsedFolders.has(node.path);

    return (
      <div key={node.path} className="ml-1 border-l border-border/60 pl-1 first:ml-0 first:border-0 first:pl-0">
        <div className="flex items-center gap-2 rounded-md px-1 py-1 text-muted-foreground hover:bg-accent/30">
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
            onClick={() => toggleFolder(node.path)}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronRight className="size-3.5 flex-none" /> : <ChevronDown className="size-3.5 flex-none" />}
            {collapsed ? <Folder className="size-4 flex-none text-amber-500/80" /> : <FolderOpen className="size-4 flex-none text-amber-500/80" />}
            <span className="truncate text-xs font-medium">{node.name}</span>
            <span className="text-[10px]">{descendants.length}</span>
            {allStaged && descendants.length > 0 && (
              <span className="flex-none text-[9px] bg-primary/20 text-primary px-1 rounded uppercase font-bold">Staged</span>
            )}
          </button>
          {/* The folder checkbox is a staging toggle: checked when every file below it is staged */}
          <Checkbox
            checked={allStaged ? true : someStaged ? 'indeterminate' : false}
            onCheckedChange={() => {
              const paths = descendants.map(file => file.path);
              if (allStaged && onUnstageFiles) {
                onUnstageFiles(paths);
              } else if (onStageFiles) {
                onStageFiles(paths);
              }
            }}
            onClick={(e) => e.stopPropagation()}
            className="border-border"
            title={allStaged ? 'Unstage this folder' : 'Stage this folder'}
          />
        </div>
        {!collapsed && (
          <div className="mt-0.5 space-y-1">
            {Array.from(node.folders.values()).map(child => renderFolder(child, indexRef))}
            {node.files.map(file => renderFileRow(file, indexRef.value++))}
          </div>
        )}
      </div>
    );
  };

  const treeIndexRef = { value: 0 };

  const flaggedSection = onToggleFileFlag && flaggedFiles.length > 0 && (
    <div className="mt-3 border-t border-border/60 pt-2">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-xs text-muted-foreground hover:bg-accent/30"
        onClick={() => setShowFlagged(prev => !prev)}
        aria-expanded={showFlagged}
        title="Files with assume-unchanged or skip-worktree set: git does not report their local changes"
      >
        {showFlagged ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
        <EyeOff className="size-3.5" />
        Hidden by git
        <span className="text-[10px]">{flaggedFiles.length}</span>
      </button>
      {showFlagged && (
        <div className="mt-1 space-y-1">
          {flaggedFiles.map(file => (
            <div
              key={file.path}
              className="flex items-center gap-2 rounded-md border border-dashed border-border p-2 text-xs text-muted-foreground hover:bg-accent/30"
              title={`${file.path}: ${file.assumeUnchanged ? 'assume-unchanged' : 'skip-worktree'} is set`}
            >
              <FileIcon path={file.path} className="size-4 flex-none" />
              <span className="min-w-0 flex-1 truncate font-mono">{file.path}</span>
              <span className="flex-none text-[10px] uppercase tracking-wide">{file.assumeUnchanged ? 'assume-unchanged' : 'skip-worktree'}</span>
              <button
                type="button"
                className="flex-none rounded px-1.5 py-0.5 text-[10px] text-primary hover:bg-primary/10"
                onClick={(e) => { e.stopPropagation(); onToggleFileFlag(file.path, file.assumeUnchanged ? 'assume-unchanged' : 'skip-worktree', false); }}
                title="Clear the flag so git reports changes to this file again"
              >
                Unhide
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  if (files.length === 0 && !(onToggleFileFlag && flaggedFiles.length > 0)) {
    return (
      <div className="py-8 text-center text-muted-foreground">
        <FileCheck className="mx-auto mb-2 size-8" />
        <p>No changes to commit</p>
      </div>
    );
  }

  const hasVisibleChanges = files.length > 0;

  const menuItem = "px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2";
  const untracked = contextMenu?.file.status === 'added' && !contextMenu.file.staged;

  return (
    <div className="space-y-2">
      {hasVisibleChanges && <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <Search className="absolute left-2 top-1/2 -translate-y-1/2 size-3 text-muted-foreground" />
          <Input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter changed files..."
            className="h-7 pl-7 text-xs bg-secondary/50 border-border text-foreground placeholder:text-muted-foreground"
          />
        </div>
        <div className="flex rounded-md border border-border bg-secondary p-0.5" role="group" aria-label="Changes layout">
          <button
            type="button"
            onClick={() => { setViewMode('tree'); try { localStorage.setItem(VIEW_STORAGE_KEY, 'tree'); } catch { /* ignore */ } }}
            className={`rounded p-1 ${viewMode === 'tree' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            title="Group changed files by folder"
            aria-pressed={viewMode === 'tree'}
          >
            <ListTree className="size-3.5" />
          </button>
          <button
            type="button"
            onClick={() => { setViewMode('list'); try { localStorage.setItem(VIEW_STORAGE_KEY, 'list'); } catch { /* ignore */ } }}
            className={`rounded p-1 ${viewMode === 'list' ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            title="Show changed files as a flat list"
            aria-pressed={viewMode === 'list'}
          >
            <List className="size-3.5" />
          </button>
        </div>
      </div>}

      {hasVisibleChanges && (visibleFiles.length === 0 ? (
        <div className="py-6 text-center text-xs text-muted-foreground">No files match "{filter}"</div>
      ) : viewMode === 'tree' ? (
        <div>
          {tree.files.map(file => renderFileRow(file, treeIndexRef.value++))}
          {Array.from(tree.folders.values()).map(node => renderFolder(node, treeIndexRef))}
        </div>
      ) : (
        visibleFiles.map((file, index) => renderFileRow(file, index))
      ))}

      {flaggedSection}

      {/* Context Menu */}
      {contextMenu && (() => {
        const targetsCount = selectedPaths.has(contextMenu.file.path) ? selectedPaths.size : 1;
        const countStr = targetsCount > 1 ? ` (${targetsCount})` : '';

        return (
          <div
            ref={menuRef}
            className="fixed z-50 max-h-[70vh] overflow-y-auto bg-secondary border border-border rounded-md shadow-xl overflow-hidden py-1 min-w-[190px]"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <div className={menuItem} onClick={() => handleMenuAction('open')}>
              <FilePen className="size-3.5 text-muted-foreground" />
              Open in Default Editor
            </div>
            <div className={menuItem} onClick={() => handleMenuAction('reveal')}>
              <FolderSearch className="size-3.5 text-muted-foreground" />
              {fileManagerLabel()}
            </div>
            {contextMenu.file.status !== 'deleted' && (
              <div className={menuItem} onClick={() => handleMenuAction('difftool')}>
                <ExternalLink className="size-3.5 text-muted-foreground" />
                Open in Diff Tool
              </div>
            )}
            <div className="border-t border-border/50 my-1" />
            <div className={menuItem} onClick={() => handleMenuAction('stage')}>
              Stage{countStr}
            </div>
            <div className={menuItem} onClick={() => handleMenuAction('unstage')}>
              Unstage{countStr}
            </div>
            <div className={menuItem} onClick={() => handleMenuAction('stash')}>
              Stash{countStr}
            </div>
            {untracked && onIgnoreFile && (
              <>
                <div className={menuItem} onClick={() => handleMenuAction('ignore')} title="Add a rule for this file to .gitignore (shared with everyone)">
                  <EyeOff className="size-3.5 text-muted-foreground" />
                  Ignore file (.gitignore)
                </div>
                <div className={menuItem} onClick={() => handleMenuAction('exclude')} title="Exclude this file from git in this repository only">
                  <EyeOff className="size-3.5 text-muted-foreground/60" />
                  Exclude locally (.git/info/exclude)
                </div>
              </>
            )}
            {contextMenu.file.status !== 'deleted' && onMoveFile && (
              <div className={menuItem} onClick={() => handleMenuAction('rename')}>
                <FilePen className="size-3.5 text-muted-foreground" />
                Rename / Move...
              </div>
            )}
            <div className="border-t border-border/50 my-1" />
            {contextMenu.file.status === 'added' ? (
              onDeleteFile && (
                <div className={menuItem} onClick={() => handleMenuAction('delete')}>
                  Delete file{countStr}
                </div>
              )
            ) : (
              <div className={menuItem} onClick={() => handleMenuAction('revert')}>
                Revert changes{countStr}
              </div>
            )}
            {onToggleFileFlag && menuFlags && contextMenu.file.status !== 'added' && (
              <>
                <div className="border-t border-border/50 my-1" />
                <div className={menuItem} onClick={() => handleMenuAction('assume-unchanged')} title="Hide local changes to this file from git status (git update-index --assume-unchanged)">
                  <span className={`w-3.5 text-center ${menuFlags.assumeUnchanged ? 'text-emerald-500' : 'text-muted-foreground/40'}`}>{menuFlags.assumeUnchanged ? '✓' : '○'}</span>
                  Assume unchanged
                </div>
                <div className={menuItem} onClick={() => handleMenuAction('skip-worktree')} title="Tell git to never touch this file in the working tree (git update-index --skip-worktree)">
                  <span className={`w-3.5 text-center ${menuFlags.skipWorktree ? 'text-emerald-500' : 'text-muted-foreground/40'}`}>{menuFlags.skipWorktree ? '✓' : '○'}</span>
                  Skip worktree
                </div>
              </>
            )}
          </div>
        );
      })()}

      {/* Rename / Move Dialog */}
      <Dialog open={renameDialog.open} onOpenChange={(open) => !open && setRenameDialog({ open: false, file: null, newPath: '' })}>
        <DialogContent className="bg-card border-border">
          <DialogHeader>
            <DialogTitle className="text-foreground">Rename or Move File</DialogTitle>
            <DialogDescription className="text-muted-foreground">
              Enter the new path of <span className="font-mono font-semibold text-foreground">{renameDialog.file?.path}</span>, relative to the repository root.
              {renameDialog.file && isTrackedHint(renameDialog.file) ? ' The rename is staged with git mv.' : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              value={renameDialog.newPath}
              onChange={(e) => setRenameDialog({ ...renameDialog, newPath: e.target.value })}
              placeholder="folder/new-name.txt"
              className="bg-secondary border-border text-foreground font-mono"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  submitRename();
                }
              }}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setRenameDialog({ open: false, file: null, newPath: '' })}
                className="bg-secondary border-border text-foreground hover:bg-muted"
              >
                Cancel
              </Button>
              <Button
                onClick={submitRename}
                className="bg-primary hover:bg-primary/90 text-primary-foreground"
                disabled={!renameDialog.newPath.trim() || renameDialog.newPath.trim() === renameDialog.file?.path}
              >
                Rename
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* File Diff Modal */}
      {selectedFile && (
        <FileDiff
          file={selectedFile}
          onClose={() => setSelectedFile(null)}
          onRefresh={onRefresh}
          onNext={files.length > 1 ? handleNextFile : undefined}
          onPrevious={files.length > 1 ? handlePrevFile : undefined}
        />
      )}
    </div>
  );
}

/** Path helpers kept outside the component for clarity */
const path = {
  isAbsoluteLike: (value: string) => /^([a-zA-Z]:[\\/]|\/|\\)/.test(value) || value.split(/[\\/]/).some(part => part === '..'),
};

function isTrackedHint(file: FileChange): boolean {
  return file.status !== 'added' || file.staged;
}
