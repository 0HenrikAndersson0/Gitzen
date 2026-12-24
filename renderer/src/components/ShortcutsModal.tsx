import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from './ui/dialog';

interface ShortcutsModalProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutsModal({ open, onClose }: ShortcutsModalProps) {
  const shortcuts = [
    { action: 'Create branch', mac: '⌘B', win: 'Ctrl+B' },
    { action: 'Fetch all', mac: '⌘L', win: 'Ctrl+L' },
    { action: 'Stage all files', mac: '⌘ShiftS', win: 'Ctrl+Shift+S' },
    { action: 'Unstage all files', mac: '⌘ShiftU', win: 'Ctrl+Shift+U' },
    { action: 'Commit staged files', mac: '⌘Enter', win: 'Ctrl+Enter' },
    { action: 'Stage all & Commit', mac: '⌘ShiftEnter', win: 'Ctrl+Shift+Enter' },
    { action: 'Focus commit message', mac: '⌘ShiftM', win: 'Ctrl+Shift+M' },
    { action: 'Open keyboard shortcuts', mac: '⌘/', win: 'Ctrl+/' },
  ];
  const isMac = navigator.platform.toUpperCase().includes('MAC');

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="bg-card border-border max-w-2xl text-foreground">
        <DialogHeader>
          <DialogTitle className="text-xl font-bold mb-4">Keyboard Shortcuts</DialogTitle>
          <DialogDescription className="sr-only">
             List of available keyboard shortcuts for Gitzen.
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-y-2">
          <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 border-b border-border pb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground sm:grid-cols-[minmax(0,1fr)_100px_140px] sm:gap-4 sm:text-sm">
            <div>Action</div>
            <div>{isMac ? 'macOS' : 'Windows/Linux'}</div>
            <div className="hidden sm:block">{isMac ? 'Windows/Linux' : 'macOS'}</div>
          </div>
          <div className="max-h-[60vh] space-y-1 overflow-y-auto pr-1 custom-scrollbar">
            {shortcuts.map((shortcut) => {
              const currentShortcut = isMac ? shortcut.mac : shortcut.win;
              const otherShortcut = isMac ? shortcut.win : shortcut.mac;
              return (
                <div key={shortcut.action} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded px-1 py-2 transition-colors hover:bg-accent/50 sm:grid-cols-[minmax(0,1fr)_100px_140px] sm:gap-4 sm:px-2">
                  <div className="min-w-0 text-sm font-medium text-foreground">{shortcut.action}</div>
                  <div>
                    <span className="inline-flex min-w-[2rem] items-center justify-center whitespace-nowrap rounded border border-border bg-secondary px-2 py-1 font-mono text-xs font-medium text-muted-foreground shadow-sm">
                      {currentShortcut}
                    </span>
                  </div>
                  <div className="hidden sm:block">
                    <span className="inline-flex min-w-[2rem] items-center justify-center whitespace-nowrap rounded border border-border bg-secondary px-2 py-1 font-mono text-xs font-medium text-muted-foreground shadow-sm">
                      {otherShortcut}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
