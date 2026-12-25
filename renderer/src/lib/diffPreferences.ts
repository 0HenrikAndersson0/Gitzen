import { useCallback, useState } from 'react';

/** Options that change how diffs are generated on the git side */
export interface DiffGenerationPreferences {
  ignoreWhitespace: boolean;
  contextLines: number;
}

/** Everything the user can tune when looking at a diff */
export interface DiffPreferences extends DiffGenerationPreferences {
  wrapLines: boolean;
  fontSize: number;
}

const STORAGE_KEY = 'gitzen-diff-preferences';

export const CONTEXT_LINE_CHOICES = [3, 5, 10, 20];
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 20;

const DEFAULT_PREFERENCES: DiffPreferences = {
  ignoreWhitespace: false,
  contextLines: 3,
  wrapLines: false,
  fontSize: 13,
};

function clampFontSize(value: number): number {
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(value)));
}

function loadPreferences(): DiffPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const parsed = JSON.parse(raw);
    return {
      ignoreWhitespace: typeof parsed.ignoreWhitespace === 'boolean' ? parsed.ignoreWhitespace : DEFAULT_PREFERENCES.ignoreWhitespace,
      contextLines: CONTEXT_LINE_CHOICES.includes(parsed.contextLines) ? parsed.contextLines : DEFAULT_PREFERENCES.contextLines,
      wrapLines: typeof parsed.wrapLines === 'boolean' ? parsed.wrapLines : DEFAULT_PREFERENCES.wrapLines,
      fontSize: typeof parsed.fontSize === 'number' ? clampFontSize(parsed.fontSize) : DEFAULT_PREFERENCES.fontSize,
    };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

function savePreferences(preferences: DiffPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Storage may be unavailable (private mode); preferences then only last for the session
  }
}

/** Diff display preferences, persisted in localStorage so they carry over between sessions */
export function useDiffPreferences(): [DiffPreferences, (patch: Partial<DiffPreferences>) => void] {
  const [preferences, setPreferences] = useState<DiffPreferences>(loadPreferences);

  const update = useCallback((patch: Partial<DiffPreferences>) => {
    setPreferences(prev => {
      const next: DiffPreferences = { ...prev, ...patch };
      if (patch.fontSize !== undefined) next.fontSize = clampFontSize(patch.fontSize);
      savePreferences(next);
      return next;
    });
  }, []);

  return [preferences, update];
}

/** The subset of preferences that has to be sent to git when (re)generating a diff */
export function toGenerationOptions(preferences: DiffGenerationPreferences): { ignoreWhitespace: boolean; contextLines: number } {
  return { ignoreWhitespace: preferences.ignoreWhitespace, contextLines: preferences.contextLines };
}

/** Detects binary files from the raw diff text git prints for them */
export function isBinaryDiffText(diffText: string): boolean {
  return /^Binary files .* differ$/m.test(diffText) || diffText.includes('GIT binary patch');
}

const MIME_BY_EXTENSION: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  svg: 'image/svg+xml',
  heic: 'image/heic',
};

export function imageMimeType(filePath: string): string {
  const extension = filePath.split('.').pop()?.toLowerCase() || '';
  return MIME_BY_EXTENSION[extension] || 'application/octet-stream';
}

export function isImagePath(filePath: string): boolean {
  const extension = filePath.split('.').pop()?.toLowerCase() || '';
  return extension in MIME_BY_EXTENSION;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
