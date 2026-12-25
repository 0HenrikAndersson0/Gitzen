import { useState, useEffect } from 'react';
import { Settings, FolderOpen, User, Globe, Cpu } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Label } from './ui/label';
import { Checkbox } from './ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from './ui/dialog';

interface SettingsDialogProps {
  open: boolean;
  onClose: () => void;
}

export function SettingsDialog({ open, onClose }: SettingsDialogProps) {
  const [mergeToolPath, setMergeToolPath] = useState('');
  const [maxCommits, setMaxCommits] = useState(30);
  const [pullStrategy, setPullStrategy] = useState<PullStrategy>('merge');
  const [gitName, setGitName] = useState('');
  const [gitEmail, setGitEmail] = useState('');
  const [remoteUrl, setRemoteUrl] = useState('');
  const [isGlobalConfig, setIsGlobalConfig] = useState(true);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [aiProvider, setAIProvider] = useState<'agy' | 'claude' | 'ollama' | 'copilot' | 'opencode'>('agy');
  const [ollamaHost, setOllamaHost] = useState('http://localhost:11434');
  const [ollamaModel, setOllamaModel] = useState('');
  const [ollamaModels, setOllamaModels] = useState<string[]>([]);
  const [opencodeModel, setOpenCodeModel] = useState('');
  const [opencodeModels, setOpenCodeModels] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      loadSettings();
    }
  }, [open]);

  const loadOllamaModels = async () => {
    try {
      const result = await window.electronAPI.gitGetOllamaModels();
      if (result.success && result.models) {
        setOllamaModels(result.models);
        if (result.models.length > 0 && !result.models.includes(ollamaModel)) {
          if (!ollamaModel) {
            setOllamaModel(result.models[0]);
          }
        }
      } else {
        setOllamaModels([]);
      }
    } catch (e) {
      console.error('Failed to load Ollama models:', e);
      setOllamaModels([]);
    }
  };

  useEffect(() => {
    if (open && aiProvider === 'ollama') {
      loadOllamaModels();
    }
  }, [open, aiProvider]);

  const loadOpenCodeModels = async () => {
    try {
      const result = await window.electronAPI.gitGetOpenCodeModels();
      if (result.success && result.models) {
        setOpenCodeModels(result.models);
        if (result.models.length > 0 && !result.models.includes(opencodeModel)) {
          if (!opencodeModel) {
            setOpenCodeModel(result.models[0]);
          }
        }
      } else {
        setOpenCodeModels([]);
      }
    } catch (e) {
      console.error('Failed to load opencode models:', e);
      setOpenCodeModels([]);
    }
  };

  useEffect(() => {
    if (open && aiProvider === 'opencode') {
      loadOpenCodeModels();
    }
  }, [open, aiProvider]);

  const loadSettings = async () => {
    setLoading(true);
    try {
      const [
        mergeToolResult,
        maxCommitsResult,
        gitUserResult,
        remoteResult,
        aiProviderResult,
        ollamaHostResult,
        ollamaModelResult,
        opencodeModelResult,
        pullStrategyResult
      ] = await Promise.all([
        window.electronAPI.getMergeToolPath(),
        window.electronAPI.getMaxCommits(),
        window.electronAPI.getGitUserConfig(),
        window.electronAPI.getRemoteUrl('origin'),
        window.electronAPI.getAIProvider(),
        window.electronAPI.getOllamaHost(),
        window.electronAPI.getOllamaModel(),
        window.electronAPI.getOpenCodeModel(),
        window.electronAPI.getPullStrategy(),
      ]);
      if (mergeToolResult.success) {
        setMergeToolPath(mergeToolResult.mergeToolPath || '');
      }
      if (maxCommitsResult.success) {
        setMaxCommits(maxCommitsResult.maxCommits || 30);
      }
      if (pullStrategyResult.success && pullStrategyResult.strategy) {
        setPullStrategy(pullStrategyResult.strategy);
      }
      if (gitUserResult.success) {
        setGitName(gitUserResult.name || '');
        setGitEmail(gitUserResult.email || '');
        setIsGlobalConfig((gitUserResult as any).isGlobal !== false);
      }
      if (remoteResult.success) {
        setRemoteUrl(remoteResult.url || '');
      }
      if (aiProviderResult.success) {
        setAIProvider(aiProviderResult.provider || 'agy');
      }
      if (ollamaHostResult.success) {
        setOllamaHost(ollamaHostResult.host || 'http://localhost:11434');
      }
      if (ollamaModelResult.success) {
        setOllamaModel(ollamaModelResult.model || '');
      }
      if (opencodeModelResult.success) {
        setOpenCodeModel(opencodeModelResult.model || '');
      }
    } catch (error) {
      console.error('Failed to load settings:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleBrowse = async () => {
    try {
      // Note: We'll need to add a file picker dialog for executables
      // For now, we'll use a simple input. In a real implementation,
      // you'd want to use dialog.showOpenDialog with filters for executables
      const result = await window.electronAPI.showOpenDialog({
        properties: ['openFile'],
        title: 'Select Merge Tool Executable',
      });
      if (result.success && result.path) {
        setMergeToolPath(result.path);
      }
    } catch (error) {
      console.error('Failed to browse for merge tool:', error);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      const [
        mergeToolResult,
        maxCommitsResult,
        gitUserResult,
        remoteResult,
        aiProviderResult,
        ollamaHostResult,
        ollamaModelResult,
        opencodeModelResult,
        pullStrategyResult
      ] = await Promise.all([
        window.electronAPI.setMergeToolPath(mergeToolPath),
        window.electronAPI.setMaxCommits(maxCommits),
        window.electronAPI.setGitUserConfig(gitName, gitEmail, isGlobalConfig),
        remoteUrl ? window.electronAPI.setRemoteUrl('origin', remoteUrl) : Promise.resolve({ success: true }),
        window.electronAPI.setAIProvider(aiProvider),
        window.electronAPI.setOllamaHost(ollamaHost),
        window.electronAPI.setOllamaModel(ollamaModel),
        window.electronAPI.setOpenCodeModel(opencodeModel),
        window.electronAPI.setPullStrategy(pullStrategy),
      ]);

      const errors: string[] = [];
      if (!mergeToolResult.success) errors.push(`Merge Tool: ${mergeToolResult.error}`);
      if (!maxCommitsResult.success) errors.push(`Max Commits: ${maxCommitsResult.error}`);
      if (!pullStrategyResult.success) errors.push(`Pull Strategy: ${pullStrategyResult.error}`);
      if (!gitUserResult.success) errors.push(`Git User: ${gitUserResult.error}`);
      if (!remoteResult.success) errors.push(`Remote URL: ${(remoteResult as any).error}`);
      if (!aiProviderResult.success) errors.push(`AI Provider: ${aiProviderResult.error}`);
      if (!ollamaHostResult.success) errors.push(`Ollama Host: ${ollamaHostResult.error}`);
      if (!ollamaModelResult.success) errors.push(`Ollama Model: ${ollamaModelResult.error}`);
      if (!opencodeModelResult.success) errors.push(`OpenCode Model: ${opencodeModelResult.error}`);

      if (errors.length === 0) {
        toast.success('Settings saved successfully');
        onClose();
      } else {
        console.error('Failed to save settings:', errors.join(', '));
        toast.error(`Failed to save: ${errors[0]}`); // Show first error
      }
    } catch (error) {
      console.error('Failed to save settings:', error);
      toast.error('An unexpected error occurred while saving settings');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(isOpen) => !isOpen && onClose()}>
      <DialogContent className="bg-card border-border max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-2">
            <Settings className="size-5 text-foreground" />
            <DialogTitle>Settings</DialogTitle>
          </div>
          <DialogDescription>
            Configure your Git identity, remotes, and preferences.
          </DialogDescription>
        </DialogHeader>
        
        <div className="space-y-6 py-4 max-h-[60vh] overflow-y-auto pr-2">
          <div className="space-y-4 border-b border-border pb-6">
            <div className="flex items-center gap-2 mb-2">
              <User className="size-4 text-foreground" />
              <h3 className="text-sm font-medium text-foreground">Git Identity</h3>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="gitName">User Name</Label>
                <Input
                  id="gitName"
                  type="text"
                  placeholder="John Doe"
                  value={gitName}
                  onChange={(e) => setGitName(e.target.value)}
                  className="bg-background border-border"
                  disabled={loading}
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="gitEmail">User Email</Label>
                <Input
                  id="gitEmail"
                  type="email"
                  placeholder="john@example.com"
                  value={gitEmail}
                  onChange={(e) => setGitEmail(e.target.value)}
                  className="bg-background border-border"
                  disabled={loading}
                />
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <Checkbox
                id="isGlobal"
                checked={isGlobalConfig}
                onCheckedChange={(checked) => setIsGlobalConfig(!!checked)}
                disabled={loading}
              />
              <label
                htmlFor="isGlobal"
                className="text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70 text-muted-foreground"
              >
                Save as global configuration
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              This will update your user.name and user.email in your Git configuration.
            </p>
          </div>

          <div className="space-y-4 border-b border-border pb-6">
            <div className="flex items-center gap-2 mb-2">
              <Globe className="size-4 text-foreground" />
              <h3 className="text-sm font-medium text-foreground">Remote</h3>
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="remoteUrl">Remote URL (origin)</Label>
              <Input
                id="remoteUrl"
                type="text"
                placeholder="https://github.com/username/repo.git"
                value={remoteUrl}
                onChange={(e) => setRemoteUrl(e.target.value)}
                className="bg-background border-border font-mono text-xs"
                disabled={loading}
              />
              <p className="text-xs text-muted-foreground">
                The URL for the 'origin' remote. Change this to update where you push/pull from.
              </p>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="mergeToolPath">Merge Tool Path</Label>
            <div className="flex gap-2">
              <Input
                id="mergeToolPath"
                type="text"
                placeholder="/usr/bin/meld or C:\\Program Files\\Meld\\meld.exe"
                value={mergeToolPath}
                onChange={(e) => setMergeToolPath(e.target.value)}
                className="bg-background border-border flex-1"
                disabled={loading}
              />
              <Button
                onClick={handleBrowse}
                variant="outline"
                className="bg-secondary border-border hover:bg-muted"
                disabled={loading}
              >
                <FolderOpen className="size-4 mr-2" />
                Browse
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              Path to your preferred merge tool executable. Leave empty to use Git's default mergetool or system default.
            </p>
          </div>
          
          <div className="space-y-2">
            <Label htmlFor="maxCommits">Max Commits in Graph</Label>
            <Input
              id="maxCommits"
              type="number"
              min="10"
              max="200"
              value={maxCommits}
              onChange={(e) => {
                const value = parseInt(e.target.value, 10);
                if (!isNaN(value) && value >= 10 && value <= 200) {
                  setMaxCommits(value);
                }
              }}
              className="bg-background border-border"
              disabled={loading}
            />
            <p className="text-xs text-muted-foreground">
              Maximum number of commits to display in the commit graph. Higher values may impact performance. (10-200)
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="pullStrategy">Pull Strategy</Label>
            <select
              id="pullStrategy"
              value={pullStrategy}
              onChange={(e) => setPullStrategy(e.target.value as PullStrategy)}
              className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
              disabled={loading}
            >
              <option value="merge">Merge (git pull --no-rebase)</option>
              <option value="rebase">Rebase (git pull --rebase)</option>
              <option value="ff-only">Fast-forward only (fail when branches diverged)</option>
            </select>
            <p className="text-xs text-muted-foreground">
              How the Pull button integrates remote changes into the current branch.
            </p>
          </div>

          <div className="space-y-4 border-t border-border pt-6">
            <div className="flex items-center gap-2 mb-2">
              <Cpu className="size-4 text-foreground" />
              <h3 className="text-sm font-medium text-foreground">AI Assistant</h3>
            </div>

            <div className="space-y-2">
              <Label htmlFor="aiProvider">AI Provider</Label>
              <select
                id="aiProvider"
                value={aiProvider}
                onChange={(e) => setAIProvider(e.target.value as any)}
                className="flex h-9 w-full rounded-md border border-border bg-background px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                disabled={loading}
              >
                <option value="agy">Antigravity (agy CLI)</option>
                <option value="claude">Claude (claude CLI)</option>
                <option value="ollama">Ollama (Local LLM)</option>
                <option value="copilot">GitHub Copilot (gh CLI)</option>
                <option value="opencode">OpenCode (opencode CLI)</option>
              </select>
              <p className="text-xs text-muted-foreground">
                Choose the AI model provider to use for commit messages, conflict resolution, and code reviews.
              </p>
            </div>

            {aiProvider === 'ollama' && (
              <div className="space-y-4 border-l-2 border-border pl-4 ml-1">
                <div className="space-y-2">
                  <Label htmlFor="ollamaHost">Ollama Host</Label>
                  <Input
                    id="ollamaHost"
                    type="text"
                    placeholder="http://localhost:11434"
                    value={ollamaHost}
                    onChange={(e) => setOllamaHost(e.target.value)}
                    className="bg-background border-border font-mono text-xs"
                    disabled={loading}
                  />
                  <p className="text-xs text-muted-foreground">
                    The URL where your local Ollama server is running (default: http://localhost:11434).
                  </p>
                </div>

                <div className="space-y-2">
                  <Label htmlFor="ollamaModel">Ollama Model</Label>
                  <div className="flex gap-2">
                    <select
                      id="ollamaModel"
                      value={ollamaModel}
                      onChange={(e) => setOllamaModel(e.target.value)}
                      className="flex h-9 flex-1 rounded-md border border-border bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={loading}
                    >
                      {ollamaModels.length === 0 ? (
                        <option value="">No models found. Check if Ollama is running.</option>
                      ) : (
                        ollamaModels.map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))
                      )}
                    </select>
                    <Button
                      onClick={loadOllamaModels}
                      variant="outline"
                      type="button"
                      className="bg-secondary border-border hover:bg-muted text-xs h-9"
                      disabled={loading}
                    >
                      Refresh
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Select the local model to run. Use 'Refresh' to reload pulled models from your Ollama server.
                  </p>
                </div>
              </div>
            )}

            {aiProvider === 'opencode' && (
              <div className="space-y-4 border-l-2 border-border pl-4 ml-1">
                <div className="space-y-2">
                  <Label htmlFor="opencodeModel">OpenCode Model</Label>
                  <div className="flex gap-2">
                    <select
                      id="opencodeModel"
                      value={opencodeModel}
                      onChange={(e) => setOpenCodeModel(e.target.value)}
                      className="flex h-9 flex-1 rounded-md border border-border bg-background px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                      disabled={loading}
                    >
                      {opencodeModels.length === 0 ? (
                        <option value="">No models found. Check that opencode is installed and authenticated.</option>
                      ) : (
                        opencodeModels.map((model) => (
                          <option key={model} value={model}>
                            {model}
                          </option>
                        ))
                      )}
                    </select>
                    <Button
                      onClick={loadOpenCodeModels}
                      variant="outline"
                      type="button"
                      className="bg-secondary border-border hover:bg-muted text-xs h-9"
                      disabled={loading}
                    >
                      Refresh
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Select the model to use with the opencode CLI. Use 'Refresh' to reload the available models.
                  </p>
                </div>
              </div>
            )}
          </div>

          <div className="space-y-4 border-t border-border pt-6">
            <div className="flex items-center gap-2 mb-2">
              <Settings className="size-4 text-foreground" />
              <h3 className="text-sm font-medium text-foreground">Preferences</h3>
            </div>
            
            <div className="space-y-2">
              <Label>Tutorial Tour</Label>
              <div className="flex items-center justify-between gap-4">
                <p className="text-xs text-muted-foreground">
                  Reset the tutorial to see the welcome tour again on your next visit or reload.
                </p>
                <Button 
                  onClick={async () => {
                    try {
                      await window.electronAPI.setHasSeenTour(false);
                      toast.success('Tutorial reset successfully. Reload the app to view it again.');
                    } catch (e) {
                      toast.error('Failed to reset tutorial.');
                    }
                  }}
                  variant="outline" 
                  size="sm"
                  className="bg-secondary border-border hover:bg-muted whitespace-nowrap"
                  disabled={loading || saving}
                >
                  Reset Tutorial
                </Button>
              </div>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button
            onClick={onClose}
            variant="outline"
            className="bg-secondary border-border hover:bg-muted"
            disabled={saving}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSave}
            className="bg-primary hover:bg-primary/90 text-primary-foreground"
            disabled={saving || loading}
          >
            {saving ? 'Saving...' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

