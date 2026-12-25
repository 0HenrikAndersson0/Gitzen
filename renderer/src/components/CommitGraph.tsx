import { GitBranch, Tag, ArrowRight, GitMerge, GitCommitHorizontal, X, GitCompareArrows } from 'lucide-react';
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo, memo, useCallback, forwardRef } from 'react';
import { CommitDetails } from './CommitDetails';
import { CreateTagDialog } from './CreateTagDialog';
import { CreateBranchDialog } from './CreateBranchDialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select';
import { Button } from './ui/button';
import { FixedSizeList as List } from 'react-window';

interface Commit {
  id: string;
  message: string;
  author: string;
  timestamp: Date;
  branch?: string;
  hash: string;
  isMerge?: boolean;
  parents?: string[];
  refs?: string;
  tags?: string[];
}

interface CommitGraphProps {
  commits?: Commit[];
  currentBranch: string;
  hasMore?: boolean;
  onStashAction?: () => void;
  onLoadMore?: (amount: number) => void;
  onCherryPick?: (fromCommitHash: string, toCommitHash?: string) => void;
  /** Check out a commit without moving a branch (detached HEAD) */
  onCheckoutCommit?: (commitHash: string, shortHash: string) => void;
  /** Create and check out a new branch at a commit; resolve false to keep the dialog open */
  onCreateBranchAt?: (commitHash: string, branchName: string) => Promise<boolean>;
  onRevertCommit?: (commitHash: string) => void;
  onResetCommits?: (commitHash: string) => void;
  /** Opens the compare view; with a commit hash that commit is pre-selected as the base */
  onCompare?: (baseCommitHash?: string) => void;
  onBranchDropAction?: (source: string, target: string, action: 'merge' | 'rebase') => void;
}

// Layout Engine
interface GraphNode {
  id: string;
  x: number;
  y: number;
  color: string;
  commit: Commit;
  parentLanes: number[];
}

interface GraphEdge {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  color: string;
}

const COLORS = [
  '#10b981', // emerald
  '#3b82f6', // blue
  '#a855f7', // purple
  '#f97316', // orange
  '#ec4899', // pink
  '#06b6d4', // cyan
  '#84cc16', // lime
  '#f43f5e', // rose
];

const STORAGE_KEY = 'gitzen-commit-columns';
const MIN_COL_WIDTHS = { author: 80, date: 70 };
const DEFAULT_COL_WIDTHS = { author: 160, date: 110 };

function loadColumnWidths(): { author: number; date: number } {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      return {
        author: Math.max(MIN_COL_WIDTHS.author, parsed.author ?? DEFAULT_COL_WIDTHS.author),
        date: Math.max(MIN_COL_WIDTHS.date, parsed.date ?? DEFAULT_COL_WIDTHS.date),
      };
    }
  } catch { /* ignore */ }
  return { ...DEFAULT_COL_WIDTHS };
}

function saveColumnWidths(widths: { author: number; date: number }) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(widths)); } catch { /* ignore */ }
}

// Factory for column drag-resize handlers — returns an onMouseDown for the header cell
function createColumnDragHandler(
  onResize: (delta: number) => void,
  onDragStart?: () => void,
  onDragEnd?: () => void,
) {
  return (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    onDragStart?.();
    const onMouseMove = (ev: MouseEvent) => {
      onResize(ev.clientX - startX);
    };
    const onMouseUp = () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      onDragEnd?.();
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  };
}

function useGraphLayout(commits: Commit[], spacingX: number = 24, spacingY: number = 40) {
  return useMemo(() => {
    const nodes: GraphNode[] = [];
    const edges: GraphEdge[] = [];
    const activeLanes: (string | null)[] = [];

    commits.forEach((commit, index) => {
      const expectingLanes: number[] = [];
      activeLanes.forEach((hash, idx) => {
        if (hash === commit.id) expectingLanes.push(idx);
      });

      let laneIndex: number;
      if (expectingLanes.length === 0) {
        laneIndex = activeLanes.findIndex(l => l === null);
        if (laneIndex === -1) {
          laneIndex = activeLanes.length;
          activeLanes.push(null);
        }
      } else {
        laneIndex = Math.min(...expectingLanes);
        expectingLanes.forEach(idx => { activeLanes[idx] = null; });
      }

      const color = COLORS[laneIndex % COLORS.length];
      
      const parents = commit.parents || [];
      const pLanes: number[] = [];
      if (parents.length > 0) {
        activeLanes[laneIndex] = parents[0];
        pLanes.push(laneIndex);
        for (let i = 1; i < parents.length; i++) {
          let pLane = activeLanes.findIndex(l => l === null);
          if (pLane === -1) {
            pLane = activeLanes.length;
            activeLanes.push(null);
          }
          activeLanes[pLane] = parents[i];
          pLanes.push(pLane);
        }
      }

      nodes.push({
        id: commit.id,
        x: laneIndex * spacingX + 10,
        y: index * spacingY + spacingY / 2,
        color,
        commit,
        parentLanes: pLanes
      });
    });

    commits.forEach((commit, index) => {
      const sourceNode = nodes[index];
      const parents = commit.parents || [];
      parents.forEach((parentId, pIdx) => {
        const targetNode = nodes.find(n => n.id === parentId);
        const pLane = sourceNode.parentLanes[pIdx];
        const edgeColor = COLORS[pLane % COLORS.length];
        const targetX = pLane * spacingX + 10;
        
        if (targetNode) {
          edges.push({ fromX: sourceNode.x, fromY: sourceNode.y, toX: targetNode.x, toY: targetNode.y, color: edgeColor });
        } else {
          edges.push({ fromX: sourceNode.x, fromY: sourceNode.y, toX: targetX, toY: (commits.length + 1) * spacingY, color: edgeColor });
        }
      });
    });

    return { nodes, edges, width: activeLanes.length * spacingX + 40, height: commits.length * spacingY + 40 };
  }, [commits, spacingX, spacingY]);
}

const GraphContext = React.createContext<{
  width: number; height: number; edges: GraphEdge[]; nodes: GraphNode[]; currentBranchHeadId: string | null | undefined;
  colWidths: { author: number; date: number };
  resizingColumn: string | null;
}>({ width: 0, height: 0, edges: [], nodes: [], currentBranchHeadId: null, colWidths: DEFAULT_COL_WIDTHS, resizingColumn: null });

const InnerElement = forwardRef<HTMLDivElement, React.HTMLProps<HTMLDivElement>>(({ children, style, ...rest }, ref) => {
  const { width, height, edges, nodes, currentBranchHeadId } = React.useContext(GraphContext);
  return (
    <div ref={ref} style={{ ...style, position: 'relative', overflow: 'visible', minWidth: '100%' }} {...rest}>
      <svg width={width + 20} height={height} className="absolute top-0 left-0 pointer-events-none z-10">
        {edges.map((edge, i) => (
          <path key={`edge-${i}`} d={`M ${edge.fromX} ${edge.fromY} L ${edge.fromX} ${edge.fromY + 10} L ${edge.toX} ${edge.fromY + 25} L ${edge.toX} ${edge.toY}`} stroke={edge.color} strokeWidth="2" fill="none" opacity="0.6" />
        ))}
        {nodes.map((node) => (
          <g key={`node-${node.id}`}>
            {node.id === currentBranchHeadId && <circle cx={node.x} cy={node.y} r="8" fill="none" stroke={node.color} strokeWidth="2" className="animate-pulse" opacity="0.8" />}
            <circle cx={node.x} cy={node.y} r="4" fill={node.color} stroke="#18181b" strokeWidth="2" />
          </g>
        ))}
      </svg>
      {children}
    </div>
  );
});

export const CommitGraph = memo(function CommitGraph({
  commits = [],
  hasMore = false,
  onLoadMore,
  onCherryPick,
  onCheckoutCommit,
  onCreateBranchAt,
  onRevertCommit,
  onResetCommits,
  onCompare,
  onBranchDropAction,
  currentBranch,
}: CommitGraphProps) {
  const [selectedCommit, setSelectedCommit] = useState<Commit | null>(null);
  const [commitsWithTags, setCommitsWithTags] = useState<Commit[]>(commits);
  const [hoveredCommitId, setHoveredCommitId] = useState<string | null>(null);
  const [loadAmount, setLoadAmount] = useState('50');
  const listRef = useRef<List>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const [dimensions, setDimensions] = useState({ height: 0, width: 0 });
  const showDate = dimensions.width >= 480;
  const showAuthor = dimensions.width >= 650;
  const showRefs = dimensions.width >= 520;

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; commitHash: string } | null>(null);
  const [dropMenu, setDropMenu] = useState<{ x: number; y: number; source: string; target: string } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const dropMenuRef = useRef<HTMLDivElement>(null);
  const [showTagDialog, setShowTagDialog] = useState(false);
  const [tagTargetCommit, setTagTargetCommit] = useState<string | undefined>(undefined);
  const [branchTargetCommit, setBranchTargetCommit] = useState<string | undefined>(undefined);
  // First commit of a cherry-pick range; the next "Cherry-pick to here" picks everything from here on
  const [cherryPickStart, setCherryPickStart] = useState<string | null>(null);

  // Column widths state (persisted to localStorage)
  const [colWidths, setColWidths] = useState(loadColumnWidths);
  const colWidthsStartRef = useRef(colWidths);
  const [resizingColumn, setResizingColumn] = useState<string | null>(null);

  const handleAuthorResize = useCallback((delta: number) => {
    setColWidths(prev => {
      const updated = { ...prev, author: Math.max(MIN_COL_WIDTHS.author, colWidthsStartRef.current.author + delta) };
      saveColumnWidths(updated);
      return updated;
    });
  }, []);

  const handleDateResize = useCallback((delta: number) => {
    setColWidths(prev => {
      const updated = { ...prev, date: Math.max(MIN_COL_WIDTHS.date, colWidthsStartRef.current.date + delta) };
      saveColumnWidths(updated);
      return updated;
    });
  }, []);

  // Drag handlers for header cells
  const authorDragDown = useMemo(() => createColumnDragHandler(
    handleAuthorResize, () => setResizingColumn('author'), () => setResizingColumn(null)
  ), [handleAuthorResize]);
  const dateDragDown = useMemo(() => createColumnDragHandler(
    handleDateResize, () => setResizingColumn('date'), () => setResizingColumn(null)
  ), [handleDateResize]);

  // Update start ref on mousedown (used by ResizeHandle's delta-based approach)
  useEffect(() => {
    const onMouseDown = () => { colWidthsStartRef.current = colWidths; };
    document.addEventListener('mousedown', onMouseDown);
    return () => document.removeEventListener('mousedown', onMouseDown);
  }, [colWidths]);

  const spacingX = 20;
  const spacingY = 36;
  const { nodes, edges, width, height } = useGraphLayout(commits, spacingX, spacingY);
  const graphColWidth = width + 20; // auto-sized to fit all lanes

  useLayoutEffect(() => {
    const updateSize = () => {
      if (measureRef.current) {
        const { offsetHeight, offsetWidth } = measureRef.current;
        if (offsetHeight !== dimensions.height || offsetWidth !== dimensions.width) {
          setDimensions({ height: offsetHeight, width: offsetWidth });
        }
      }
    };

    const observer = new ResizeObserver(updateSize);
    if (measureRef.current) observer.observe(measureRef.current);
    updateSize();

    // Polling fallback for edge cases where ResizeObserver doesn't fire immediately
    const interval = setInterval(updateSize, 500);
    return () => {
      observer.disconnect();
      clearInterval(interval);
    };
  }, [dimensions]);

  const currentBranchHeadId = useMemo(() => {
    if (!currentBranch || !commits.length) return null;
    return commits.find(c => {
        if (!c.refs) return false;
        const refs = c.refs.split(',').map(r => r.trim());
        return refs.includes(`HEAD -> ${currentBranch}`) || refs.includes(currentBranch);
    })?.id;
  }, [commits, currentBranch]);

  useEffect(() => {
    if (currentBranchHeadId && listRef.current && nodes.length > 0) {
      const index = nodes.findIndex(n => n.id === currentBranchHeadId);
      if (index !== -1) {
        listRef.current.scrollToItem(index, 'center');
      }
    }
  }, [currentBranchHeadId, nodes]);

  const loadTags = async () => {
    try {
      const result = await window.electronAPI.getTags();
      if (result.success && result.tags) {
        const tagsMap = new Map<string, string[]>();
        result.tags.forEach(tag => {
          if (tag.commit) {
            const existing = tagsMap.get(tag.commit) || [];
            existing.push(tag.name);
            tagsMap.set(tag.commit, existing);
          }
        });
        const commitsWithTagsData = commits.map(commit => {
          let tags = tagsMap.get(commit.id) || [];
          if (tags.length === 0 && commit.hash) {
             const fullHashTags = tagsMap.get(commit.hash);
             if (fullHashTags) tags = fullHashTags;
          }
          return tags.length > 0 ? { ...commit, tags } : commit;
        });
        setCommitsWithTags(commitsWithTagsData);
      }
    } catch (error) { console.error('Failed to load tags:', error); }
  };

  useEffect(() => { if (commits.length > 0) loadTags(); }, [commits]);

  const handleContextMenu = (e: React.MouseEvent, commitHash: string) => {
    e.preventDefault(); e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, commitHash });
  };

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => { 
      if (menuRef.current && !menuRef.current.contains(event.target as globalThis.Node)) setContextMenu(null); 
      if (dropMenuRef.current && !dropMenuRef.current.contains(event.target as globalThis.Node)) setDropMenu(null);
    };
    if (contextMenu || dropMenu) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [contextMenu, dropMenu]);

  const formatTime = useCallback((date: Date) => {
    const now = new Date();
    const diffMs = now.getTime() - date.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    const diffHours = Math.floor(diffMins / 60);
    const diffDays = Math.floor(diffHours / 24);
    if (diffDays > 0) return `${diffDays}d ago`;
    if (diffHours > 0) return `${diffHours}h ago`;
    if (diffMins > 0) return `${diffMins}m ago`;
    if (diffMins > 0) return `${diffMins}m ago`;
    return 'just now';
  }, []);

  const getBranchBadgeStyle = (branchName: string) => {
    if (branchName.startsWith('feature/')) return 'bg-blue-100 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-200 dark:border-blue-500/20';
    if (branchName.startsWith('bugfix/')) return 'bg-orange-100 dark:bg-orange-500/10 text-orange-600 dark:text-orange-400 border-orange-200 dark:border-orange-500/20';
    if (branchName.startsWith('release/')) return 'bg-purple-100 dark:bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-200 dark:border-purple-500/20';
    if (branchName.startsWith('hotfix/')) return 'bg-red-100 dark:bg-red-500/10 text-red-600 dark:text-red-400 border-red-200 dark:border-red-500/20';
    if (branchName.startsWith('support/')) return 'bg-cyan-100 dark:bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 border-cyan-200 dark:border-cyan-500/20';
    return 'bg-emerald-100 dark:bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-200 dark:border-emerald-500/20';
  };

  const Row = useCallback(({ index, style }: { index: number, style: React.CSSProperties }) => {
    const node = nodes[index];
    if (!node) return null;
    const commit = commitsWithTags.find(c => c.id === node.id) || node.commit;
    const commitSubject = commit.message.split(/\r?\n/, 1)[0];
    const isCurrentHead = node.id === currentBranchHeadId;

    return (
      <div
        className={`absolute flex items-center transition-colors border-b border-border/30 cursor-pointer ${
          selectedCommit?.id === commit.id
            ? 'bg-primary/15 dark:bg-primary/20 border-l-2 border-l-primary'
            : isCurrentHead
            ? 'bg-emerald-100/70 dark:bg-emerald-950/30 border-l-2 border-l-emerald-500 dark:border-l-emerald-600'
            : hoveredCommitId === commit.id
            ? 'bg-secondary/50'
            : 'hover:bg-accent/30'
        }`}
        style={{ ...style, left: 0, boxSizing: 'border-box' }}
        onClick={() => setSelectedCommit(commit)}
        onContextMenu={(e) => handleContextMenu(e, commit.hash)}
        onMouseEnter={() => setHoveredCommitId(commit.id)}
        onMouseLeave={() => setHoveredCommitId(null)}
      >
        {/* Graph column — auto-sized, transparent (SVG overlay renders beneath) */}
        <div className="flex-shrink-0" style={{ width: graphColWidth }} />

        {/* Message column — takes remaining space */}
        <div className="flex-1 min-w-0 flex items-center gap-2 px-2 overflow-hidden">
          <p className="min-w-0 flex-1 truncate text-sm font-medium text-foreground" title={commitSubject}>{commitSubject}</p>
          {showRefs && (
            <div className="flex max-w-[55%] min-w-0 flex-shrink-0 items-center gap-1.5 overflow-hidden">
              {commit.branch && (
              <span
                title={commit.branch}
                className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 text-[10px] border cursor-move transition-transform active:scale-95 ${getBranchBadgeStyle(commit.branch)}`}
                draggable
                onDragStart={(e) => {
                  e.dataTransfer.setData('application/gitzen-branch', commit.branch!);
                  e.dataTransfer.effectAllowed = 'copyMove';
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  e.currentTarget.classList.add('ring-2', 'ring-primary');
                }}
                onDragLeave={(e) => {
                  e.currentTarget.classList.remove('ring-2', 'ring-primary');
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.currentTarget.classList.remove('ring-2', 'ring-primary');
                  const draggedBranch = e.dataTransfer.getData('application/gitzen-branch');
                  if (draggedBranch && draggedBranch !== commit.branch) {
                    setDropMenu({ x: e.clientX, y: e.clientY, source: draggedBranch, target: commit.branch! });
                  }
                }}
              >
                {commit.branch}
              </span>
            )}
              {commit.tags && commit.tags.map(tag => (
                <span key={tag} className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-amber-200 bg-amber-100 px-1.5 py-0.5 text-[10px] text-amber-600 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-400"><Tag className="h-2 w-2" />{tag}</span>
              ))}
            </div>
          )}
        </div>

        {/* Author column — resizable when there is enough room */}
        {showAuthor && (
          <div
            className={`flex-shrink-0 px-2 text-xs text-muted-foreground truncate border-l border-border/20 transition-colors ${resizingColumn === 'author' ? 'bg-primary/8' : ''}`}
            style={{ width: colWidths.author }}
            title={commit.author}
          >
            {commit.author}
          </div>
        )}

        {/* Date column — resizable when there is enough room */}
        {showDate && (
          <div
            className={`flex-shrink-0 px-2 pr-4 text-xs text-muted-foreground text-right border-l border-border/20 transition-colors ${resizingColumn === 'date' ? 'bg-primary/8' : ''}`}
            style={{ width: colWidths.date }}
          >
            {formatTime(commit.timestamp)}
          </div>
        )}
      </div>
    );
  }, [nodes, commitsWithTags, currentBranchHeadId, hoveredCommitId, graphColWidth, colWidths, resizingColumn, formatTime, showAuthor, showDate, showRefs]);

  if (commits.length === 0) {
    return (
      <div className="rounded-lg border border-border bg-card/50 p-6 h-full">
        <div className="flex items-center gap-2 mb-4"><GitBranch className="h-5 w-5 text-emerald-600 dark:text-emerald-400" /><h2 className="font-semibold text-foreground">Commit History</h2></div>
        <div className="text-center text-muted-foreground py-8">No commits to display</div>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-border bg-card/50 overflow-hidden flex flex-col h-full">
      <div className="flex flex-none items-center gap-2 border-b border-border p-4 xl:p-6 xl:pb-4">
        <GitBranch className="h-5 w-5 flex-none text-emerald-600 dark:text-emerald-400" />
        <h2 className="whitespace-nowrap font-semibold text-foreground">Commit History</h2>
        {onCompare && (
          <button
            type="button"
            onClick={() => onCompare()}
            className="ml-auto inline-flex flex-none items-center gap-1.5 rounded-md border border-border bg-secondary/50 px-2 py-1 text-xs font-medium text-foreground transition-colors hover:bg-accent"
            title="Compare any two branches, tags or commits, or a revision with the working tree"
          >
            <GitCompareArrows className="h-3.5 w-3.5" />
            Compare
          </button>
        )}
        <span className={`${onCompare ? 'ml-2' : 'ml-auto'} flex-none whitespace-nowrap text-xs text-muted-foreground sm:text-sm`}>{commits.length} commit{commits.length !== 1 ? 's' : ''}</span>
      </div>

      {/* Column header row */}
      <div className="flex items-center h-7 bg-muted/40 border-b border-border flex-none text-[11px] font-medium text-muted-foreground uppercase tracking-wider select-none">
        <div className="flex-shrink-0" style={{ width: graphColWidth }}>
          <span className="px-2">Graph</span>
        </div>
        <div className="flex-1 min-w-0 px-2">Message</div>
        {showAuthor && (
          <div
            className={`flex-shrink-0 px-2 border-l border-border/20 cursor-col-resize transition-colors hover:bg-muted/60 ${resizingColumn === 'author' ? 'bg-primary/15 text-foreground' : ''}`}
            style={{ width: colWidths.author }}
            onMouseDown={authorDragDown}
          >
            Author
          </div>
        )}
        {showDate && (
          <div
            className={`flex-shrink-0 px-2 pr-4 border-l border-border/20 text-right cursor-col-resize transition-colors hover:bg-muted/60 ${resizingColumn === 'date' ? 'bg-primary/15 text-foreground' : ''}`}
            style={{ width: colWidths.date }}
            onMouseDown={dateDragDown}
          >
            Date
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 bg-background relative" ref={measureRef}>
        {dimensions.height > 0 && (
          <GraphContext.Provider value={{ width, height, edges, nodes, currentBranchHeadId, colWidths, resizingColumn }}>
            <List
              ref={listRef}
              height={dimensions.height}
              itemCount={nodes.length}
              itemSize={spacingY}
              width={dimensions.width || '100%'}
              innerElementType={InnerElement}
              className="scrollbar-thin scrollbar-thumb-border scrollbar-track-transparent"
            >
              {Row}
            </List>
          </GraphContext.Provider>
        )}

        {onLoadMore && hasMore && (
          <div className="absolute bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 p-2 bg-secondary/90 backdrop-blur rounded-full border border-border shadow-lg z-30">
            <span className="text-xs text-muted-foreground ml-2">Load</span>
            <Select value={loadAmount} onValueChange={setLoadAmount}>
              <SelectTrigger className="w-[70px] h-7 bg-card border-border text-xs"><SelectValue /></SelectTrigger>
              <SelectContent className="bg-card border-border">
                <SelectItem value="50">50</SelectItem><SelectItem value="100">100</SelectItem><SelectItem value="200">200</SelectItem><SelectItem value="500">500</SelectItem>
              </SelectContent>
            </Select>
            <Button variant="outline" size="sm" onClick={() => onLoadMore(parseInt(loadAmount))} className="h-7 px-3 bg-primary text-primary-foreground hover:bg-primary/90 border-none text-xs">More</Button>
          </div>
        )}
        {cherryPickStart && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 rounded-full border border-blue-500/40 bg-secondary/90 backdrop-blur px-4 py-1.5 text-xs text-foreground shadow-lg">
            <span>
              Cherry-pick range starts at <span className="font-mono font-semibold">{cherryPickStart.substring(0, 7)}</span>. Right-click the last commit to pick.
            </span>
            <button className="rounded-full p-0.5 hover:bg-muted text-muted-foreground hover:text-foreground" title="Cancel range selection" onClick={() => setCherryPickStart(null)}>
              <X className="size-3.5" />
            </button>
          </div>
        )}
      </div>

      {selectedCommit && <CommitDetails commit={selectedCommit} onClose={() => setSelectedCommit(null)} />}

      {contextMenu && (
        <div ref={menuRef} className="fixed z-50 bg-secondary border border-border rounded-md shadow-xl overflow-hidden py-1 min-w-[150px]" style={{ left: contextMenu.x, top: contextMenu.y }}>
          <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { setTagTargetCommit(contextMenu.commitHash); setShowTagDialog(true); setContextMenu(null); }}>
            <Tag className="size-3.5 text-amber-600 dark:text-amber-400" /> Add Tag...
          </div>
          {onCheckoutCommit && (
            <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { onCheckoutCommit(contextMenu.commitHash, contextMenu.commitHash.substring(0, 7)); setContextMenu(null); }}>
              <GitCommitHorizontal className="size-3.5 text-muted-foreground" /> Checkout Commit (detached)
            </div>
          )}
          {onCreateBranchAt && (
            <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { setBranchTargetCommit(contextMenu.commitHash); setContextMenu(null); }}>
              <GitBranch className="size-3.5 text-emerald-500" /> Create Branch Here...
            </div>
          )}
          {onCherryPick && (!cherryPickStart || cherryPickStart === contextMenu.commitHash) && (
            <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { onCherryPick(contextMenu.commitHash); setContextMenu(null); }}>
              <ArrowRight className="size-3.5 text-blue-400" /> Cherry Pick Commit
            </div>
          )}
          {onCherryPick && (!cherryPickStart || cherryPickStart === contextMenu.commitHash) && (
            <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { setCherryPickStart(contextMenu.commitHash); setContextMenu(null); }}>
              <ArrowRight className="size-3.5 text-blue-400" /> Cherry-pick Range: Start Here
            </div>
          )}
          {onCherryPick && cherryPickStart && cherryPickStart !== contextMenu.commitHash && (
            <>
              <div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { onCherryPick(cherryPickStart, contextMenu.commitHash); setCherryPickStart(null); setContextMenu(null); }}>
                <ArrowRight className="size-3.5 text-blue-400" /> Cherry-pick {cherryPickStart.substring(0, 7)} through This Commit
              </div>
              <div className="px-4 py-2 text-sm text-muted-foreground hover:bg-muted cursor-pointer transition-colors" onClick={() => { setCherryPickStart(null); setContextMenu(null); }}>
                Cancel range selection
              </div>
            </>
          )}
          {onCompare && (<div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { onCompare(contextMenu.commitHash); setContextMenu(null); }}><GitCompareArrows className="size-3.5 text-muted-foreground" /> Compare with other revision...</div>)}
          {onRevertCommit && (<div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" onClick={() => { onRevertCommit(contextMenu.commitHash); setContextMenu(null); }}><div className="size-3.5 flex items-center justify-center font-bold text-red-400 text-xs">R</div> Revert Commit</div>)}
          {onResetCommits && (<div className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2 border-t border-border mt-1 pt-1" onClick={() => { onResetCommits(contextMenu.commitHash); setContextMenu(null); }}><div className="size-3.5 flex items-center justify-center font-bold text-orange-400 text-xs">X</div> Reset Branch to Here...</div>)}
        </div>
      )}

      {onCreateBranchAt && (
        <CreateBranchDialog
          open={!!branchTargetCommit}
          onOpenChange={(open) => !open && setBranchTargetCommit(undefined)}
          startPointLabel={(branchTargetCommit || '').substring(0, 7)}
          onCreate={(name) => branchTargetCommit ? onCreateBranchAt(branchTargetCommit, name) : Promise.resolve(false)}
        />
      )}

      {dropMenu && (
        <div ref={dropMenuRef} className="fixed z-50 bg-secondary border border-border rounded-md shadow-xl overflow-hidden py-1 min-w-[200px]" style={{ left: dropMenu.x, top: dropMenu.y }}>
          <div className="px-4 py-2 text-xs font-semibold text-muted-foreground border-b border-border mb-1 bg-muted/30">
            Action: {dropMenu.source} → {dropMenu.target}
          </div>
          <div 
            className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" 
            onClick={() => { 
              onBranchDropAction?.(dropMenu.source, dropMenu.target, 'merge'); 
              setDropMenu(null); 
            }}
          >
            <GitMerge className="size-3.5 text-emerald-500" /> Merge {dropMenu.source} into {dropMenu.target}
          </div>
          <div 
            className="px-4 py-2 text-sm text-foreground hover:bg-muted cursor-pointer transition-colors flex items-center gap-2" 
            onClick={() => { 
              onBranchDropAction?.(dropMenu.source, dropMenu.target, 'rebase'); 
              setDropMenu(null); 
            }}
          >
            <ArrowRight className="size-3.5 text-blue-400" /> Rebase {dropMenu.source} onto {dropMenu.target}
          </div>
        </div>
      )}

      <CreateTagDialog open={showTagDialog} onOpenChange={setShowTagDialog} commitHash={tagTargetCommit} onTagCreated={() => { loadTags(); setTagTargetCommit(undefined); }} />
    </div>
  );
});