<p align="center">
  <img src="docs/assets/logo.svg" width="96" height="96" alt="Launchpad logo">
</p>

<h1 align="center">Launchpad</h1>

<p align="center">
  <b>Every project on your PC, one window.</b><br>
  A zero-config, zero-dependency project launcher for Windows. It finds every project in your folder, works out how to run it, and lets you start, stop and watch dev servers, desktop apps and scripts from one place.
</p>

<p align="center">
  <a href="https://github.com/248Tech/Launchpad/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/248Tech/Launchpad?label=download&color=8b5cf6"></a>
  <a href="https://github.com/248Tech/Launchpad/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/248Tech/Launchpad/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%C2%B7%2011-0078d4">
  <img alt="Node 18+, zero dependencies" src="https://img.shields.io/badge/node-18%2B%20%C2%B7%20zero%20deps-339933">
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/github/license/248Tech/Launchpad?color=22d3ee"></a>
  <a href="https://248tech.github.io/Launchpad/"><img alt="Website" src="https://img.shields.io/badge/site-248tech.github.io%2FLaunchpad-1d9bf0"></a>
</p>

<p align="center">
  <img src="docs/assets/hero.webp" alt="Launchpad window: three running dev servers with live status, local ports and git branches, above more projects grouped by category" width="900">
</p>

If you keep a folder full of projects, you know the routine: open a terminal, `cd`, remember whether it's `npm run dev` or `pnpm dev` or `python server.py`, find the port, repeat. Launchpad turns that folder into a dashboard. Each subfolder is a card with the right button, live logs and a link to the running app.

## Features

- **Zero config.** Detects npm / pnpm / yarn / bun scripts, `dev:api` + `dev:web` monorepos, Python entry points and virtualenvs, Tk/Qt Python apps, built `.exe` files, Go, Cargo, Docker Compose, .NET, static sites and launcher scripts.
- **Live logs.** Server output streams into a side panel with errors and warnings highlighted.
- **Knows when it's up.** Picks the local URL out of the output, checks the port quietly (no requests in your access log), and shows **Open** when it answers. Servers started elsewhere show as *Up (external)*.
- **Clean stops.** Stop kills the whole process tree, so the port is free again.
- **Git at a glance.** Branch, changed files and ahead/behind on every card.
- **One click to anywhere.** Folder, VS Code, Windows Terminal, and custom tasks (build, install, migrate…) in a new console.
- **Fast to drive.** `Ctrl+K` search, Enter launches the top hit, favorites and filters.
- **Tiny.** One Node script plus one HTML page, Node built-ins only. Opens as a borderless Edge app window and exits on its own when the window is closed and nothing is running.

<p align="center">
  <img src="docs/assets/drawer.webp" alt="Details panel for a dev server with Stop, Open, Restart and VS Code buttons, its command, URL, PID and git status, and live output" width="900">
</p>

## Install

Needs Windows 10 or 11 and [Node.js 18+](https://nodejs.org/).

1. Put Launchpad **inside the folder that holds your projects** (it lists the folder it sits in):

   ```powershell
   cd $HOME\Projects
   git clone https://github.com/248Tech/Launchpad
   ```

   Or unzip [`Launchpad.zip`](https://github.com/248Tech/Launchpad/releases/latest/download/Launchpad.zip) there.

2. Add Desktop and Start menu shortcuts:

   ```powershell
   .\Launchpad\Install-Shortcut.ps1          # -Remove to undo
   ```

3. Click **Launchpad**. Or run `npm start` in the folder, or `node server.js` and open http://127.0.0.1:4848.

## What it detects

Checked in this order. Wrapper folders (`App/App/`) and apps in `website/`, `web/`, `app/`, `site/` or `frontend/` are looked into too.

| Finds | Runs | Card |
|---|---|---|
| `package.json` with `dev`, `start`, `serve` or `preview` | `npm run dev`, or pnpm / yarn / bun per lockfile | Server |
| `dev:api`, `dev:web`, `dev:server`… scripts | all of them side by side | Server |
| `.pyw`, or a `.py` importing tkinter / Qt / wx / pygame… | `pythonw app.py` | App |
| `.exe` in the folder, `dist`, `release`, `build`, `bin` | the one named like the folder, else the newest | App |
| `main.py`, `app.py`, `server.py`, `run.py`, `manage.py`, `<folder>.py` | with `venv` / `.venv` Python if present | Server |
| `go.mod` / `Cargo.toml` / `docker-compose.yml` | `go run .` / `cargo run` / `docker compose up` | Server |
| `.csproj` / `.fsproj` | `dotnet run` | Console |
| `index.html` only | static server on a stable port | Server |
| a single launcher `.ps1` / `.bat` / `.cmd` | opens it in PowerShell | Console |

Anything else becomes a folder card (open folder, VS Code, terminal).

## Configure (optional)

Copy [`apps.example.json`](apps.example.json) to `apps.json`. Entries replace what was detected for that folder; everything else is still auto-detected. Changes apply live.

```jsonc
{
  "root": "..",                       // projects folder, relative to this file
  "ignore": ["old-backups"],
  "categories": ["Work", "Web & Node", "Servers", "Python", "Desktop Apps", "Scripts", "Other"],
  "apps": [
    { "name": "Company Site", "dir": "company-site", "cwd": "website", "cat": "Work",
      "kind": "service", "run": "npm run dev", "url": "http://localhost:3000/",
      "actions": [{ "label": "Production build", "run": "npm run build" }] },
    { "name": "Booking Platform", "dir": "booking-platform", "kind": "service",
      "run": ["pnpm dev:api", "pnpm dev:web"], "env": { "NODE_ENV": "development" } },
    { "name": "Screenshot Tool", "dir": "snapcrop", "kind": "gui", "exe": "dist\\SnapCrop.exe" },
    { "name": "Deploy", "dir": "deploy-tools", "kind": "terminal", "run": "& .\\deploy.ps1" }
  ]
}
```

| Field | Meaning |
|---|---|
| `dir` | folder under the root (required) |
| `kind` | `service` (tracked process, logs), `gui` (desktop app), `terminal` (new PowerShell window), `folder` |
| `run` | command, or a list of commands run together (`service`, `terminal`) |
| `exe`, `args` | program for `gui`: relative, absolute, on `PATH`, or with `%ENV%` vars |
| `cwd` | subfolder to run in |
| `url` | fixed URL (otherwise it's read from the output) |
| `env` | extra environment variables |
| `actions` | `[{ "label", "run", "cwd"? }]`, each opens in a console |
| `name`, `desc`, `note`, `cat`, `mono`, `hue` | display: title, description, warning note, category, tile letters, tile color |

Top level: `root`, `ignore`, `categories`, `autoDetect` (default `true`).
Environment: `LAUNCHPAD_ROOT`, `LAUNCHPAD_CONFIG`, `LAUNCHPAD_PORT` (default `4848`).

## Keyboard

| Key | Action |
|---|---|
| `Ctrl+K` or `/` | search |
| `Enter` (in search) | launch the top result |
| `Esc` | close panel, clear search |

## Security

The server binds to `127.0.0.1` only. It rejects requests whose `Host` isn't `127.0.0.1:<port>` / `localhost:<port>` (DNS rebinding) and any `POST` without its custom header or from another `Origin` (CSRF), so web pages can't trigger launches. It only runs commands that come from your own folders and `apps.json`.

## Development

```powershell
npm test        # smoke test: detection, guards, start/log/stop cycle on a temp folder
npm run serve   # server without opening a window
```

## License

[MIT](LICENSE) © 248Tech
