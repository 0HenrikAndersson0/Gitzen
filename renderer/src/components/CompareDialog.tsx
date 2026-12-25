import { useEffect, useMemo, useState } from 'react';
import { ArrowLeftRight, FileText, FilePlus, FileX, ExternalLink, GitCompareArrows, X } from 'lucide-react';
import { toast } from 'sonner';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectSeparator, SelectTrigger, SelectValue } from './ui/select';
import { Button } from './ui/button';
import { parseDiff } from '../lib/diffUtils';
import { useDiffPreferences, toGenerationOptions, isImagePath } from '../lib/diffPreferences';
import { useDiffView } from '../hooks/useDiffView';
import { DiffViewer } from './DiffViewer/DiffViewer';
import { DiffToolbar } from './DiffViewer/DiffToolbar';
import { FileContentDiff } from './DiffViewer/FileContentDiff';
import { TruncatedDiffNotice } from './DiffViewer/TruncatedDiffNotice';

export const WORKING_TREE_REF = '__working_tree__';

interface RefOption {
  value: string;
  label: string;
  group: 'Commits' | 'Branches' | 'Remote branches' | 'Tags';
}

interface CompareDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Pre-selection, e.g. the commit the dialog was opened from */
  initialBase?: string;
  initialTarget?: string;
}

type CompareFile = DiffFile & { parsed?: import('../lib/diffUtils').FileChangeDiff };

const GROUP_ORDER: RefOption['group'][] = ['Commits', 'Branches', 'Remote branches', 'Tags'];

const isCommitHash = (value: string | undefined): value is string => !!value && /^[0-9a-f]{7,40}$/i.test(value);

/**
 * Picks sensible defaults: the main branch as the base and, as the target, the current
 * branch when it differs from main (otherwise the working tree).
 */
function initialSelection(options: RefOption[], currentBranch: string, initialBase?: string, initialTarget?: string) {
  const valid = (value: string | undefined) => !!value && (value === WORKING_TREE_REF || isCommitHash(value) || options.some(option => option.value === value));
  const mainBranch = options.find(option => option.group === 'Branches' && (option.value === 'main' || option.value === 'master'))?.value;
  const fallbackBase = mainBranch ?? options.find(option => option.group === 'Branches' && option.value !== currentBranch)?.value ?? options[0]?.value ?? '';
  const target = currentBranch && currentBranch !== fallbackBase ? currentBranch : WORKING_TREE_REF;
  return {
    base: valid(initialBase) ? initialBase! : fallbackBase,
    target: valid(initialTarget) ? initialTarget! : target,
  };
}

/**
 * Compares any two revisions (branches, tags, commits) or a revision against the working tree,
 * using the same diff viewer as the commit view.
 */
export function CompareDialog({ open, onOpenChange, initialBase, initialTarget }: CompareDialogProps) {
  const [options, setOptions] = useState<RefOption[]>([]);
  const [currentBranch, setCurrentBranch] = useState('');
  const [base, setBase] = useState('');
  const [target, setTarget] = useState('');
  const [files, setFiles] = useState<CompareFile[]>([]);
  const [selectedFile, setSelectedFile] = useState<CompareFile | null>(null);
  const [ahead, setAhead] = useState<number | undefined>(undefined);
  const [behind, setBehind] = useState<number | undefined>(undefined);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [loadedDiff, setLoadedDiff] = useState<{ path: string; parsed?: CompareFile['parsed']; truncated?: boolean; failed?: boolean } | null>(null);
  const [preferences, updatePreferences] = useDiffPreferences();
  const diffView = useDiffView();
  const { viewMode, selectViewMode, changeCount, setChangeCount, viewerRef, nextChange, previousChange } = diffView;
  const againstWorkingTree = target === WORKING_TREE_REF;

  const generationOptions = useMemo(() => toGenerationOptions(preferences), [preferences.ignoreWhitespace, preferences.contextLines]);
  const optionsKey = `${generationOptions.ignoreWhitespace}-${generationOptions.contextLines}`;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (async () => {
      try {
        const [branches, remotes, tags, current] = await Promise.all([
          window.electronAPI.gitGetBranchesDetailed(),
          window.electronAPI.getRemoteBranches(),
          window.electronAPI.getTags(),
          window.electronAPI.gitGetCurrentBranch(),
        ]);
        if (cancelled) return;
        const list: RefOption[] = [];
        for (const branch of branches.success && branches.branches ? branches.branches : []) {
          if (branch.name) list.push({ value: branch.name, label: branch.name, group: 'Branches' });
        }
        for (const remoteBranch of remotes.success && remotes.branches ? remotes.branches : []) {
          list.push({ value: `${remoteBranch.remote}/${remoteBranch.name}`, label: `${remoteBranch.remote}/${remoteBranch.name}`, group: 'Remote branches' });
        }
        for (const tag of tags.success && tags.tags ? tags.tags : []) {
          list.push({ value: tag.name, label: `${tag.name} (${tag.commit.substring(0, 7)})`, group: 'Tags' });
        }
        // A commit passed from the history context menu is not in any list; add it so the select can show it
        if (isCommitHash(initialBase) && !list.some(option => option.value === initialBase)) {
          list.unshift({ value: initialBase, label: `${initialBase.substring(0, 7)} (commit)`, group: 'Commits' });
        }
        setOptions(list);
        setCurrentBranch(current.branch || '');
        const selection = initialSelection(list, current.branch || '', initialBase, initialTarget);
        setBase(selection.base);
        setTarget(selection.target);
      } catch (error) {
        console.error('Failed to load revisions for compare:', error);
        toast.error('Could not list branches and tags to compare');
      }
    })();
    return () => { cancelled = true; };
  }, [open, initialBase, initialTarget]);

  useEffect(() => {
    if (!open || !base || !target) return;
    let cancelled = false;
    setLoading(true);
    setLoadedDiff(null);
    (async () => {
      try {
        const result = await window.electronAPI.compareRefs(base, target, {
          ignoreWhitespace: generationOptions.ignoreWhitespace,
          contextLines: generationOptions.contextLines,
        });
        if (cancelled) return;
        if (!result.success) {
          toast.error(result.error || 'Failed to compare revisions');
          setFiles([]);
          setSelectedFile(null);
          return;
        }
        setTruncated(!!result.truncated);
        setAhead(result.ahead);
        setBehind(result.behind);
        const parsed: CompareFile[] = (result.files || []).map(file => ({
          ...file,
          parsed: file.diff && !file.isBinary ? parseDiff(file.diff) : undefined,
        }));
        setFiles(parsed);
        setSelectedFile(parsed[0] ?? null);
      } catch (error) {
        console.error('Failed to compare:', error);
        toast.error('Failed to compare revisions');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // Re-compare when the revisions or the diff generation options change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, base, target, optionsKey]);

  // Load the diff of a selected file on demand when the compare result omitted it
  useEffect(() => {
    if (!selectedFile?.truncated || loadedDiff?.path === selectedFile.path) return;
    let cancelled = false;
    const path = selectedFile.path;
    setLoadedDiff({ path });
    (async () => {
      try {
        const result = await window.electronAPI.compareRefs(base, target, {
          ignoreWhitespace: generationOptions.ignoreWhitespace,
          contextLines: generationOptions.contextLines,
        }, path);
        if (cancelled) return;
        if (!result.success) {
          setLoadedDiff({ path, failed: true });
          return;
        }
        const file = result.files?.[0];
        setLoadedDiff({ path, truncated: !!result.truncated || !file?.diff, parsed: file?.diff ? parseDiff(file.diff) : undefined });
      } catch {
        if (!cancelled) setLoadedDiff({ path, failed: true });
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedFile?.path, optionsKey]);

  const swap = () => {
    if (againstWorkingTree) return;
    setBase(target);
    setTarget(base);
  };

  const loadBlob = async (filePath: string, side: 'old' | 'new') => {
    const ref = againstWorkingTree && side === 'new' ? 'WORKTREE' : side === 'old' ? base : target;
    const result = await window.electronAPI.getBlob(filePath, ref);
    if (!result.success || !result.data) return null;
    return { data: result.data, size: result.size ?? 0 };
  };

  const handleOpenDiffTool = async (file: CompareFile) => {
    const result = againstWorkingTree
      ? await window.electronAPI.openDiffTool({ path: file.path, baseRef: base })
      : await window.electronAPI.openDiffTool({ path: file.path, baseRef: base, targetRef: target });
    if (!result.success) toast.error(result.error || 'Failed to open the diff tool');
  };

  const describeTarget = () => (againstWorkingTree ? 'the working tree' : target);

  const renderRefSelect = (value: string, onChange: (value: string) => void, id: string, label: string, allowWorkingTree: boolean) => (
    <div className="min-w-0 flex-1">
      <label htmlFor={id} className="text-xs text-muted-foreground">{label}</label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id} className="mt-1 w-full bg-secondary border-border text-foreground font-mono text-xs">
          <SelectValue placeholder="Choose a revision" />
        </SelectTrigger>
        <SelectContent className="bg-card border-border max-h-72">
          {allowWorkingTree && (
            <SelectItem value={WORKING_TREE_REF}>
              <span className="font-sans">Working tree</span>
            </SelectItem>
          )}
          {GROUP_ORDER.map(group => {
            const items = options.filter(option => option.group === group);
            if (items.length === 0) return null;
            return (
              <SelectGroup key={group}>
                <SelectLabel className="text-xs text-muted-foreground">{group}</SelectLabel>
                {items.map(option => (
                  <SelectItem key={option.value} value={option.value}>
                    <span className="font-mono text-xs">{option.label}</span>
                  </SelectItem>
                ))}
              </SelectGroup>
            );
          })}
        </SelectContent>
      </Select>
    </div>
  );

  const renderFileDiff = (file: CompareFile) => {
    if (file.isBinary) {
      return (
        <FileContentDiff
          path={file.path}
          status={file.status}
          isImage={file.isImage || isImagePath(file.path)}
          loadOld={() => loadBlob(file.oldPath || file.path, 'old')}
          loadNew={() => loadBlob(file.path, 'new')}
        />
      );
    }
    if (file.parsed) {
      return (
        <DiffViewer
          ref={viewerRef}
          hunks={file.parsed.hunks}
          viewMode={viewMode}
          readOnly={true}
          wrapLines={preferences.wrapLines}
          fontSize={preferences.fontSize}
          onChangesCount={setChangeCount}
        />
      );
    }
    if (!loadedDiff || loadedDiff.path !== file.path) {
      return <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">Loading diff...</div>;
    }
    if (loadedDiff.parsed) {
      return (
        <DiffViewer
          ref={viewerRef}
          hunks={loadedDiff.parsed.hunks}
          viewMode={viewMode}
          readOnly={true}
          wrapLines={preferences.wrapLines}
          fontSize={preferences.fontSize}
          onChangesCount={setChangeCount}
        />
      );
    }
    return <TruncatedDiffNotice file={file} onOpenDiffTool={() => handleOpenDiffTool(file)} />;
  };

  const fileIcon = (status: DiffFileStatus) => {
    switch (status) {
      case 'added':
        return <FilePlus className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />;
      case 'deleted':
        return <FileX className="h-4 w-4 text-red-600 dark:text-red-400" />;
      default:
        return <FileText className="h-4 w-4 text-foreground dark:text-foreground" />;
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bg-card border-border max-w-[95vw] w-[95vw] h-[90vh] max-h-[90vh] flex flex-col p-0 overflow-hidden" aria-describedby="compare-description">
        <DialogHeader className="sr-only">
          <DialogTitle className="text-foreground">Compare revisions</DialogTitle>
          <DialogDescription id="compare-description">Compare two branches, tags or commits, or a revision with the working tree.</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-center gap-3 border-b border-border p-3">
          <div className="flex min-w-0 flex-1 flex-wrap items-end gap-2">
            {renderRefSelect(base, setBase, 'compare-base', 'Base', false)}
            <Button
              variant="outline"
              size="sm"
              onClick={swap}
              disabled={againstWorkingTree}
              className="mb-0.5 border-border bg-secondary/50 hover:bg-accent"
              title={againstWorkingTree ? 'The working tree cannot be the base' : 'Swap base and target'}
            >
              <ArrowLeftRight className="h-4 w-4" />
            </Button>
            {renderRefSelect(target, setTarget, 'compare-target', 'Target', true)}
          </div>
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={() => onOpenChange(false)}
            aria-label="Close compare"
          >
            <X className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
          <span className="truncate">
            {base && target ? (
              <>
                Changes in <span className="font-mono text-foreground">{describeTarget()}</span>
                {againstWorkingTree ? '' : ' since it diverged from '}
                {againstWorkingTree ? ' compared with ' : ''}
                {againstWorkingTree && <span className="font-mono text-foreground">{base}</span>}
                {truncated && <span className="ml-2 text-amber-500">· too large to show inline, diffs load per file</span>}
              </>
            ) : 'Choose two revisions to compare'}
          </span>
          {ahead !== undefined && behind !== undefined && (
            <span className="flex flex-none items-center gap-2">
              <span className="flex items-center gap-1 text-emerald-600 dark:text-emerald-400" title={`Commits only on ${target}`}>
                <GitCompareArrows className="h-3.5 w-3.5" />
                {ahead} ahead
              </span>
              <span className="text-red-600 dark:text-red-400" title={`Commits only on ${base}`}>{behind} behind</span>
            </span>
          )}
        </div>

        <div className="flex min-h-0 flex-1">
          <div className="flex w-[280px] flex-none flex-col border-r border-border bg-muted/10">
            <div className="border-b border-border p-2 text-xs font-semibold text-foreground">
              Changed files <span className="ml-1 rounded-full bg-secondary px-1.5 py-0.5 text-[10px]">{files.length}</span>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-2">
              {loading ? (
                <div className="p-4 text-center text-xs text-muted-foreground">Comparing...</div>
              ) : files.length === 0 ? (
                <div className="p-4 text-center text-xs text-muted-foreground">No differences</div>
              ) : (
                files.map((file, index) => (
                  <button
                    key={index}
                    onClick={() => setSelectedFile(file)}
                    className={`mb-1 flex w-full items-start gap-2 rounded-md p-2 text-left transition-colors ${selectedFile?.path === file.path ? 'bg-primary/10 border border-primary/20' : 'hover:bg-accent/50 border border-transparent'}`}
                  >
                    <div className="mt-0.5 flex-none">{fileIcon(file.status)}</div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs font-medium text-foreground" title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}>{file.path}</div>
                      <div className="mt-0.5 flex gap-2 font-mono text-[10px]">
                        {file.isBinary ? (
                          <span className="text-muted-foreground">binary</span>
                        ) : (
                          <>
                            {file.additions > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{file.additions}</span>}
                            {file.deletions > 0 && <span className="text-red-600 dark:text-red-400">-{file.deletions}</span>}
                          </>
                        )}
                      </div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col">
            {selectedFile ? (
              <>
                <DiffToolbar
                  viewMode={viewMode}
                  onViewModeChange={selectViewMode}
                  preferences={preferences}
                  onPreferenceChange={updatePreferences}
                  changeCount={changeCount}
                  onNextChange={nextChange}
                  onPreviousChange={previousChange}
                >
                  <button
                    className="flex items-center gap-2 rounded-md border border-border bg-secondary px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent whitespace-nowrap"
                    onClick={() => handleOpenDiffTool(selectedFile)}
                    title="Open this diff in your configured git diff tool (diff.tool)"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Diff tool
                  </button>
                </DiffToolbar>
                <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card/50 px-3 py-2" title={selectedFile.path}>
                  {fileIcon(selectedFile.status)}
                  <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                    {selectedFile.oldPath ? `${selectedFile.oldPath} → ${selectedFile.path}` : selectedFile.path}
                  </span>
                </div>
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
                  {renderFileDiff(selectedFile)}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-8 text-sm text-muted-foreground">
                {loading ? 'Comparing...' : 'Select a file to view its changes'}
              </div>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
