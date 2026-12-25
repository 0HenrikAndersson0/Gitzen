import { ReactNode } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  History,
  Space,
  WrapText,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { DiffPreferences, CONTEXT_LINE_CHOICES, MAX_FONT_SIZE, MIN_FONT_SIZE } from '../../lib/diffPreferences';

interface DiffToolbarProps {
  viewMode: 'split' | 'unified';
  onViewModeChange: (mode: 'split' | 'unified') => void;
  showBlame?: boolean;
  onToggleBlame?: () => void;
  preferences: DiffPreferences;
  onPreferenceChange: (patch: Partial<DiffPreferences>) => void;
  /** Number of change blocks in the diff */
  changeCount?: number;
  onNextChange?: () => void;
  onPreviousChange?: () => void;
  /** Extra actions shown at the right end (open in editor, external diff tool...) */
  children?: ReactNode;
}

const GROUP = 'flex items-center rounded-md border border-border bg-secondary p-0.5 shadow-sm';
const SEGMENT = 'whitespace-nowrap rounded px-2.5 py-1 text-xs font-medium transition-colors';
const SEGMENT_ON = 'bg-background text-foreground shadow-sm';
const SEGMENT_OFF = 'text-muted-foreground hover:text-foreground';
const ICON_BUTTON = 'rounded p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-muted-foreground';

/**
 * Shared toolbar for every diff surface: view mode, change navigation and the
 * display/generation preferences (whitespace, context lines, wrap, font size).
 */
export function DiffToolbar({
  viewMode,
  onViewModeChange,
  showBlame,
  onToggleBlame,
  preferences,
  onPreferenceChange,
  changeCount,
  onNextChange,
  onPreviousChange,
  children,
}: DiffToolbarProps) {
  const hasChanges = (changeCount ?? 0) > 0;

  return (    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className={GROUP} role="group" aria-label="Diff view mode">
          <button
            onClick={() => onViewModeChange('split')}
            className={`${SEGMENT} ${!showBlame && viewMode === 'split' ? SEGMENT_ON : SEGMENT_OFF}`}
          >
            Side-by-Side
          </button>
          <button
            onClick={() => onViewModeChange('unified')}
            className={`${SEGMENT} ${!showBlame && viewMode === 'unified' ? SEGMENT_ON : SEGMENT_OFF}`}
          >
            Unified
          </button>
          {onToggleBlame && (
            <button
              onClick={onToggleBlame}
              className={`flex items-center gap-1 ${SEGMENT} ${showBlame ? SEGMENT_ON : SEGMENT_OFF}`}
            >
              <History className="h-3 w-3" />
              Blame
            </button>
          )}
        </div>

        {onNextChange && onPreviousChange && (
          <div className={GROUP} aria-label="Navigate between changes">
            <button
              className={ICON_BUTTON}
              onClick={onPreviousChange}
              disabled={!hasChanges}
              title="Previous change (p)"
            >
              <ChevronUp className="h-4 w-4" />
            </button>
            <span className="min-w-[70px] px-1 text-center text-xs tabular-nums text-muted-foreground" title={hasChanges ? 'Blocks of changes in this diff' : undefined}>
              {hasChanges ? `${changeCount} ${changeCount === 1 ? 'change' : 'changes'}` : 'No changes'}
            </span>
            <button
              className={ICON_BUTTON}
              onClick={onNextChange}
              disabled={!hasChanges}
              title="Next change (n)"
            >
              <ChevronDown className="h-4 w-4" />
            </button>
          </div>
        )}

        <div className={GROUP} role="group" aria-label="Diff generation options">
          <button
            onClick={() => onPreferenceChange({ ignoreWhitespace: !preferences.ignoreWhitespace })}
            className={`flex items-center gap-1 ${SEGMENT} ${preferences.ignoreWhitespace ? SEGMENT_ON : SEGMENT_OFF}`}
            title="Ignore whitespace differences (git diff -w). Reloads the diff."
          >
            <Space className="h-3.5 w-3.5" />
            Ignore whitespace
          </button>
          <label className="flex items-center gap-1 pl-1 pr-2 text-xs text-muted-foreground" title="Number of context lines around each change (git diff -U<n>). Reloads the diff.">
            <span className="sr-only">Context lines</span>
            <ArrowUp className="h-3 w-3" />
            <ArrowDown className="-ml-1 h-3 w-3" />
            <select
              aria-label="Context lines"
              value={preferences.contextLines}
              onChange={(e) => onPreferenceChange({ contextLines: Number(e.target.value) })}
              className="h-5 rounded border-border bg-background text-xs text-foreground focus-visible:outline-none"
            >
              {CONTEXT_LINE_CHOICES.map(value => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
        </div>

        <div className={GROUP} role="group" aria-label="Diff display options">
          <button
            onClick={() => onPreferenceChange({ wrapLines: !preferences.wrapLines })}
            className={`${SEGMENT} ${preferences.wrapLines ? SEGMENT_ON : SEGMENT_OFF}`}
            title="Wrap long lines"
          >
            <WrapText className="h-3.5 w-3.5" />
          </button>
          <button
            onClick={() => onPreferenceChange({ fontSize: preferences.fontSize - 1 })}
            disabled={preferences.fontSize <= MIN_FONT_SIZE}
            className={ICON_BUTTON}
            title="Smaller text"
          >
            <ZoomOut className="h-4 w-4" />
          </button>
          <span className="min-w-[18px] text-center text-xs tabular-nums text-muted-foreground" title="Font size">{preferences.fontSize}</span>
          <button
            onClick={() => onPreferenceChange({ fontSize: preferences.fontSize + 1 })}
            disabled={preferences.fontSize >= MAX_FONT_SIZE}
            className={ICON_BUTTON}
            title="Larger text"
          >
            <ZoomIn className="h-4 w-4" />
          </button>
        </div>
      </div>

      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
