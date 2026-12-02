# Changelog

## 1.0.0 (2026-12-02)

First public release.

- One window for every project in a folder: dev servers, desktop apps, scripts and plain folders.
- Zero-config auto-detection: npm/pnpm/yarn/bun scripts (including `dev:api` + `dev:web` monorepos), built `.exe` files, `.pyw` and Tk/Qt Python apps, Python servers with their virtualenv, Go, Cargo, Docker Compose, .NET projects, static sites and lone launcher scripts.
- Optional `apps.json` to override anything; edits apply live.
- Live log streaming for servers, local URL detection, silent TCP health checks, "Up (external)" for servers started elsewhere.
- Stop kills the whole process tree. Restart, extra tasks in a console, open folder / VS Code / Windows Terminal.
- Git branch, changed files and ahead/behind on every card.
- Search (`Ctrl+K`), favorites, category and running filters.
- Localhost-only server with Host and Origin checks; exits on its own when the window is closed and nothing is running.
- `Install-Shortcut.ps1` adds Desktop and Start menu shortcuts with an icon.
