import { useCallback, useEffect, useRef, useState } from 'react';
import { DiffViewerHandle } from '../components/DiffViewer/DiffViewer';

/**
 * State shared by every diff surface: view mode, change navigation and the n/p shortcuts.
 * Display preferences live in useDiffPreferences; this wires them to a DiffViewer.
 */
export function useDiffView() {
  const [viewMode, setViewMode] = useState<'split' | 'unified'>('unified');
  const [showBlame, setShowBlame] = useState(false);
  const [changeCount, setChangeCount] = useState(0);
  const viewerRef = useRef<DiffViewerHandle>(null);

  const nextChange = useCallback(() => viewerRef.current?.next(), []);
  const previousChange = useCallback(() => viewerRef.current?.prev(), []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      // Ignore keys typed into inputs, textareas and selects
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'n') {
        event.preventDefault();
        nextChange();
      } else if (event.key === 'p') {
        event.preventDefault();
        previousChange();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [nextChange, previousChange]);

  return {
    viewMode,
    setViewMode,
    showBlame,
    setShowBlame,
    changeCount,
    setChangeCount,
    viewerRef,
    nextChange,
    previousChange,
    /** Switching the view mode always leaves blame */
    selectViewMode: (mode: 'split' | 'unified') => {
      setShowBlame(false);
      setViewMode(mode);
    },
    toggleBlame: () => setShowBlame(prev => !prev),
  };
}
