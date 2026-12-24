import React from 'react';
import { Search, User, FileText, Calendar, X } from 'lucide-react';
import { Input } from './ui/input';
import { Button } from './ui/button';
import { HistoryFilters } from '../electron';

interface HistoryFilterBarProps {
  filters: HistoryFilters;
  onChange: (filters: HistoryFilters) => void;
  onApply: () => void;
  onClear: () => void;
}

export function HistoryFilterBar({ filters, onChange, onApply, onClear }: HistoryFilterBarProps) {
  const hasFilters = Object.values(filters).some(val => val !== undefined && val !== '');

  const handleChange = (key: keyof HistoryFilters, value: string) => {
    onChange({ ...filters, [key]: value });
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      onApply();
    }
  };

  return (
    <div className="grid max-h-[50%] grid-cols-1 items-center gap-2 overflow-y-auto border-b border-border bg-card p-3 text-sm shadow-sm transition-all sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-[minmax(200px,1.5fr)_repeat(4,minmax(140px,1fr))_auto]">
      <div className="flex min-w-0 items-center gap-2">
        <Search className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          placeholder="Search commit messages..."
          value={filters.message || ''}
          onChange={(e) => handleChange('message', e.target.value)}
          onKeyDown={handleKeyDown}
          className="h-8 text-xs bg-background"
        />
      </div>
      
      <div className="flex min-w-0 items-center gap-2">
        <User className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          placeholder="Author"
          value={filters.author || ''}
          onChange={(e) => handleChange('author', e.target.value)}
          onKeyDown={handleKeyDown}
          className="h-8 text-xs bg-background"
        />
      </div>

      <div className="flex min-w-0 items-center gap-2">
        <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          placeholder="Changed File Path"
          value={filters.file || ''}
          onChange={(e) => handleChange('file', e.target.value)}
          onKeyDown={handleKeyDown}
          className="h-8 text-xs bg-background"
        />
      </div>

      <div className="flex w-full min-w-0 items-center gap-2">
        <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          type="date"
          placeholder="Since"
          value={filters.since || ''}
          onChange={(e) => handleChange('since', e.target.value)}
          onKeyDown={handleKeyDown}
          title="Since Date"
          style={{ colorScheme: 'dark' }}
          className="h-8 text-xs bg-background px-2" // Reduced padding for date input
        />
      </div>

      <div className="flex w-full min-w-0 items-center gap-2">
        <Calendar className="h-4 w-4 text-muted-foreground shrink-0" />
        <Input
          type="date"
          placeholder="Until"
          value={filters.until || ''}
          onChange={(e) => handleChange('until', e.target.value)}
          onKeyDown={handleKeyDown}
          title="Until Date"
          style={{ colorScheme: 'dark' }}
          className="h-8 text-xs bg-background px-2"
        />
      </div>

      <div className="flex min-w-0 items-center justify-end gap-2 2xl:border-l 2xl:border-border 2xl:pl-2">
        {hasFilters && (
          <Button 
            variant="ghost" 
            size="sm" 
            onClick={onClear} 
            className="h-8 px-2 text-xs text-muted-foreground hover:text-foreground"
            title="Clear Filters"
          >
            <X className="h-4 w-4 mr-1" />
            Clear
          </Button>
        )}
        <Button 
          variant="secondary" 
          size="sm" 
          onClick={onApply}
          className="h-8 text-xs px-4"
        >
          Apply Filters
        </Button>
      </div>
    </div>
  );
}
