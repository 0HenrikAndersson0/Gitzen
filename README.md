<p align="center">
  <img src="logo.png" alt="Gitzen Logo" width="150"/>
</p>

<h1 align="center">Gitzen</h1>

<p align="center">
  <strong>A modern, fast, and beautifully designed Git GUI application.</strong>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/License-MIT-blue.svg" alt="License: MIT">
  <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs Welcome">
</p>

![Gitzen Screenshot](sample.png)

## Overview

Gitzen aims to provide a reliable and efficient interface for managing Git repositories. Unlike many other GUI clients that bundle their own Git implementations, Gitzen directly utilizes your system's native `git` binary, guaranteeing absolute compatibility with your existing configurations, hooks, and SSH setups.

📚 **[Read the official Gitzen Documentation](https://gitzen-web.henrikandersson84.workers.dev/docs)**

## ✨ Key Features

- **Intuitive Commit History:** Clear commit history tree with robust branch and tag visualization.
- **Rich Diff Viewer:** Inspect file changes with a fluid side-by-side or unified diff viewer, featuring full character and word-level diffing.
- **Selective Staging:** Easily stage and unstage specific hunks, or even individual lines of code directly from the UI.
- **Diff Controls:** Ignore whitespace, choose context lines, wrap long lines, adjust text size and jump between changes. Image changes are shown side by side; very large diffs degrade to per-file loading instead of failing.
- **File Actions:** A folder tree and filter for the Changes list, staging whole folders, and ignore/exclude, rename/move, reveal and assume-unchanged actions.
- **Compare Anything:** Diff any two branches, tags or commits — or a revision against your working tree — in the same viewer.
- **Flexible Commits:** Sign-off, co-authors, author override, empty commits, or skipping hooks with a click.
- **Branches & Merges:** Create branches from any branch or commit, set upstream tracking, and merge with a merge commit, fast-forward only, or squash.
- **Pull Your Way:** Choose merge, rebase, or fast-forward-only pulls in Settings; conflicts open the conflict resolver.
- **Reflog & Recovery:** Browse where HEAD has been, check out any commit, or create a branch there to recover lost work.
- **Tags & Stashes:** Annotated tags, push all tags, stashes with untracked files, pop, inspect changes, or apply a stash to a new branch.
- **Repository Analytics:** Visualize repository churn, file types, and code activity using built-in interactive charts.
- **Modern UI & Themes:** Hand-crafted, modern themes (Dark & Light) optimized for minimal eye strain, built with Tailwind CSS and Radix UI.
- **Native Git Integration:** Explicitly shells out to your local system's `git` binary—no outdated NodeGit dependencies.
- **Secure Credentials:** Secure storage of git credentials using system keychains.

## 🤖 Built-in AI Features

Gitzen deeply integrates with agentic and local LLMs to accelerate your Git workflow:
- **Auto-Generated Commits:** Instantly generate concise, accurate commit messages based on your currently staged changes.
- **Smart Conflict Resolution:** Analyze `<<<<<<< HEAD` merge conflict markers and intelligently resolve them with logical explanations.
- **Branch Reviews:** Generate comprehensive, PR-style summaries of all unmerged changes on your branch.
- **Agent Sessions:** Interactive AI agent sessions to collaborate on code changes, analyze your repository, and execute Git operations autonomously.
- **Flexible Providers:** Run completely offline with **Ollama** (local models), or utilize powerful CLI tools if installed: **Antigravity (`agy`)**, **Anthropic (`claude`)**, **GitHub Copilot (`gh copilot`)**, and **OpenCode (`opencode`)**.

## 🚀 Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) (v16 or higher)
- npm or yarn
- **Git** must be installed and accessible in your system's `PATH`.

### Installation

1. **Clone the repository:**
   ```bash
   git clone https://github.com/0HenrikAndersson0/git_gui.git
   cd git_gui
   ```
   *(Note: Adjust the repository URL based on where it is hosted.)*

2. **Install dependencies:**
   ```bash
   npm install
   ```

### Development

To start the development environment (which runs the Vite dev server for the frontend and the Electron app concurrently):

```bash
npm run dev
```

TSC will automatically watch for changes in the main process. If you only need to compile the main process:

```bash
npm run compile
```

### Testing

Run the unit tests with `npm test`. The responsive Electron UI checks can be run with:

```bash
npm run test:ui
```

The UI test starts Vite if needed, launches Electron with an isolated profile, checks seven window sizes, and saves screenshots to `test-results/ui-responsive/`. The P0 workflow smoke test (`npm run test:ui:p0`) drives the commit, branch, merge, reflog, stash, tag, and settings dialogs through the real UI against a temporary repository, and `npm run test:ui:p1` does the same for the Changes list, diff toolbar, image diffs, file actions and the compare view.

## 🛠 Architecture & Tech Stack

- **Runtime (Main Process):** Electron, Node.js (`/src`)
  - Handles file system accesses, `gitService` command operations, and secure `CredentialManager`.
- **Frontend (Renderer Process):** React, TypeScript, Vite, Tailwind CSS (`/renderer/src`)
  - Features functional modular UI components for panes.
- **UI Components:** Radix UI, Lucide React, Recharts (for analytics), Sonner (for localized toasts).
- **Bridge:** Secure IPC via `contextBridge` in `preload.js`.

## 📦 Building for Production

Compile the TypeScript main process, build the Vite renderer bundle, and package the overall Electron app using `electron-builder`:

```bash
# General production build
npm run build

# Platform-specific builds
npm run build:mac
npm run build:linux
npm run build:win
```

## 🔒 Security

This project implements Electron's recommended security and sandboxing best practices:
- **Context Isolation:** Enabled
- **Node Integration:** Disabled in renderer
- **Preload Script:** Used to expose a strictly controlled, secure API layer to the renderer environment, masking command logs for sensitive URLs or credentials.

## 🤝 Contributing

Gitzen is an open-source project, and contributions are welcome! Whether it's reporting a bug, proposing a feature, or submitting a pull request, your input helps make Gitzen better.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

Please make sure to ask for confirmation or discuss large changes in an issue before making a significant pull request.

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file or `package.json` for details.
