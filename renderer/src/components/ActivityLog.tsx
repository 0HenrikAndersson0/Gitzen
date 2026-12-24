import { ChevronDown, ChevronRight, Terminal } from 'lucide-react';
import { ScrollArea } from './ui/scroll-area';

interface LogEntry {
  timestamp: Date;
  type: 'info' | 'success' | 'error' | 'warning';
  message: string;
}

interface ActivityLogProps {
  logs: LogEntry[];
  collapsed?: boolean;
  onToggleCollapse?: () => void;
}

export function ActivityLog({ logs, collapsed = false, onToggleCollapse }: ActivityLogProps) {
  const getTypeColor = (type: string) => {
    switch (type) {
      case 'success':
        return 'text-foreground';
      case 'error':
        return 'text-red-400';
      case 'warning':
        return 'text-foreground';
      default:
        return 'text-muted-foreground';
    }
  };

  const getTypePrefix = (type: string) => {
    switch (type) {
      case 'success':
        return '✓';
      case 'error':
        return '✗';
      case 'warning':
        return '⚠';
      default:
        return '→';
    }
  };

  return (
    <div className={`rounded-lg border border-border bg-card/50 ${collapsed ? 'p-3' : 'p-4'} flex flex-col h-full overflow-hidden`}>
      <div className={`${collapsed ? '' : 'mb-3'} flex items-center gap-2 flex-none`}>
        <Terminal className="size-5 flex-none text-foreground" />
        <h2 className="min-w-0 flex-1 truncate font-semibold">Activity Log</h2>
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title={collapsed ? 'Expand Activity Log' : 'Collapse Activity Log'}
            aria-label={collapsed ? 'Expand Activity Log' : 'Collapse Activity Log'}
            aria-expanded={!collapsed}
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
          </button>
        )}
      </div>

      {!collapsed && (
        <ScrollArea className="flex-1 rounded-md border border-border bg-background p-3 min-h-0">
          <div className="space-y-1 font-mono text-sm">
            {logs.length === 0 ? (
              <div className="text-muted-foreground">No activity yet...</div>
            ) : (
              logs.map((log, index) => (
                <div key={index} className="flex gap-2">
                  <span className="text-muted-foreground">
                    {log.timestamp.toLocaleTimeString()}
                  </span>
                  <span className={getTypeColor(log.type)}>
                    {getTypePrefix(log.type)}
                  </span>
                  <span className={getTypeColor(log.type)}>{log.message}</span>
                </div>
              ))
            )}
          </div>
        </ScrollArea>
      )}
    </div>
  );
}

