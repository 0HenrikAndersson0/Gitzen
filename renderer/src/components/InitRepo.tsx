import { useState } from 'react';
import { FolderPlus, FolderOpen } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Checkbox } from './ui/checkbox';

interface InitRepoProps {
  /** Called with the folder path once the repository has been created */
  onInitialized: (path: string) => void;
}

export function InitRepo({ onInitialized }: InitRepoProps) {
  const [folderPath, setFolderPath] = useState('');
  const [branchName, setBranchName] = useState('main');
  const [useCustomBranch, setUseCustomBranch] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);

  const handleBrowseFolder = async () => {
    try {
      const result = await window.electronAPI.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: 'Choose a Folder for the New Repository'
      });
      if (result.success && result.path) {
        setFolderPath(result.path);
      }
    } catch (error) {
      console.error('Failed to browse folder:', error);
    }
  };

  const handleInitialize = async () => {
    const target = folderPath.trim();
    if (!target) {
      toast.error('Choose a folder for the new repository');
      return;
    }

    const branch = useCustomBranch ? branchName.trim() : '';
    if (useCustomBranch && branch && !/^[a-zA-Z0-9/._-]+$/.test(branch)) {
      toast.error('Branch name contains invalid characters');
      return;
    }

    setIsInitializing(true);
    try {
      const result = await window.electronAPI.gitInit(target, branch || undefined);
      if (result.success && result.repoPath) {
        toast.success(`Initialized repository in ${result.repoPath.split(/[/\\]/).pop()}`);
        await window.electronAPI.addRecentRepo(result.repoPath);
        onInitialized(result.repoPath);
      } else {
        toast.error(result.error || 'Failed to initialize repository');
      }
    } catch (error) {
      console.error('Failed to initialize repository:', error);
      toast.error(error instanceof Error ? error.message : 'Unknown error while initializing repository');
    } finally {
      setIsInitializing(false);
    }
  };

  return (
    <div className="rounded-lg border border-border bg-card/50 p-6">
      <div className="mb-4 flex items-center gap-2">
        <FolderPlus className="size-5 text-foreground" />
        <h2>Initialize Repository</h2>
      </div>

      <div className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="init-folder-path">Folder</Label>
          <div className="flex gap-2">
            <Input
              id="init-folder-path"
              type="text"
              placeholder="/Users/username/projects/new-repository"
              value={folderPath}
              onChange={(e) => setFolderPath(e.target.value)}
              className="bg-background border-border flex-1"
            />
            <Button
              variant="outline"
              onClick={handleBrowseFolder}
              className="bg-secondary border-border hover:bg-muted px-3"
              title="Browse folder"
            >
              <FolderOpen className="size-4" />
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Creates a <code>.git</code> folder here. Existing files are left untouched and can be committed afterwards.
          </p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center space-x-2">
            <Checkbox
              id="init-custom-branch"
              checked={useCustomBranch}
              onCheckedChange={(checked) => setUseCustomBranch(checked === true)}
            />
            <label htmlFor="init-custom-branch" className="text-sm cursor-pointer">
              Use a custom initial branch name
            </label>
          </div>
          {useCustomBranch && (
            <Input
              id="init-branch-name"
              type="text"
              placeholder="main"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              className="bg-background border-border"
              autoFocus
            />
          )}
          {!useCustomBranch && (
            <p className="text-xs text-muted-foreground">
              Otherwise git uses its own default (configurable via <code>init.defaultBranch</code>).
            </p>
          )}
        </div>

        <Button
          onClick={handleInitialize}
          disabled={!folderPath.trim() || isInitializing}
          className="w-full bg-primary hover:bg-primary/90 text-primary-foreground"
        >
          <FolderPlus className="mr-2 size-4" />
          {isInitializing ? 'Initializing...' : 'Create Repository'}
        </Button>
      </div>
    </div>
  );
}
