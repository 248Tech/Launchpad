'use strict';
// Launchpad: a zero-dependency local launcher for every project in a folder.
// Run: node server.js [--open]   (Launchpad.vbs starts it hidden and opens the app window)
//
// Env: LAUNCHPAD_ROOT   folder whose subfolders are your projects (default: the folder Launchpad sits in)
//      LAUNCHPAD_CONFIG launch config (default: apps.json next to this file; optional, everything is auto-detected)
//      LAUNCHPAD_PORT   default 4848

const http = require('http');
const net = require('net');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { spawn, execFile, execFileSync } = require('child_process');

const VERSION = require('./package.json').version;
const HOST = '127.0.0.1';
const PORT = Number(process.env.LAUNCHPAD_PORT) || 4848;
const SELF = `http://${HOST}:${PORT}`;
const CONFIG = path.resolve(process.env.LAUNCHPAD_CONFIG || path.join(__dirname, 'apps.json'));
const ROOT = (() => {
  if (process.env.LAUNCHPAD_ROOT) return path.resolve(process.env.LAUNCHPAD_ROOT);
  try {
    const r = JSON.parse(fs.readFileSync(CONFIG, 'utf8')).root;
    if (r) return path.resolve(path.dirname(CONFIG), r.replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? m));
  } catch {}
  return path.resolve(__dirname, '..');
})();
const PUBLIC = path.join(__dirname, 'public');
const HOME = os.homedir();
const SHELL = (() => { try { execFileSync('where', ['pwsh'], { stdio: 'ignore', windowsHide: true }); return 'pwsh'; } catch { return 'powershell'; } })();
const DEFAULT_CATS = ['Web & Node', 'Servers', 'Python', 'Desktop Apps', 'Scripts', 'Other'];
const LOG_MAX = 1000;
const IDLE_EXIT_MS = 2 * 60 * 1000; // exit when no window is open and no servers run
const OPEN = process.argv.includes('--open');

const procs = new Map();    // id -> { children:Set<ChildProcess>, startedAt, kind }
const lastExit = new Map(); // id -> exit code
const logs = new Map();     // id -> [{ t, s, line }]
const detected = new Map(); // id -> url seen in output
const upState = new Map();  // id -> bool (url answers)
const clients = new Set();  // SSE responses
let lastClientAt = Date.now();

const tilde = (p) => (HOME && p.toLowerCase().startsWith(HOME.toLowerCase()) ? '~' + p.slice(HOME.length) : p);
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const expand = (s) => String(s).replace(/%([^%]+)%/g, (m, k) => process.env[k] ?? m);
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*(?:\x07|\x1b\\)/g;

// ---------- config ----------
let cache = { at: 0, cfg: null, apps: [] };
function load() {
  if (Date.now() - cache.at < 1500 && cache.cfg) return cache;
  let cfg;
  try { cfg = JSON.parse(fs.readFileSync(CONFIG, 'utf8')); }
  catch (e) {
    if (e.code !== 'ENOENT') console.error(`${path.basename(CONFIG)}:`, e.message);
    cfg = e.code === 'ENOENT' ? {} : cache.cfg || {};
  }
  const ignore = new Set((cfg.ignore || []).concat('node_modules').map((s) => s.toLowerCase()));
  ignore.add(path.basename(__dirname).toLowerCase());
  const list = (cfg.apps || []).map((a) => ({ ...a, id: a.id || slug(a.dir) }));
  const known = new Set(list.map((a) => a.dir.split(/[\\/]/)[0].toLowerCase()));
  let entries = [];
  try { entries = fs.readdirSync(ROOT, { withFileTypes: true }); } catch {}
  for (const e of entries) {
    const n = e.name.toLowerCase();
    if (!e.isDirectory() || n.startsWith('.') || n.startsWith('$') || known.has(n) || ignore.has(n)) continue;
    const auto = cfg.autoDetect === false ? null : detect(e.name);
    list.push({ id: slug(e.name), name: e.name, dir: e.name, cat: 'Other', kind: 'folder', ...auto, auto: true });
  }
  cache = { at: Date.now(), cfg, apps: list };
  return cache;
}

// ---------- auto-detection (folders without an apps.json entry) ----------
const detectCache = new Map(); // dir -> { at, result }
const has = (d, f) => fs.existsSync(path.join(d, f));
const ls = (d) => { try { return fs.readdirSync(d, { withFileTypes: true }); } catch { return []; } };
const SKIP_EXE = /unins|setup|install|updater|redist|crashpad|helper|elevate/i;

function firstReadmeLine(d) {
  const f = ['README.md', 'readme.md', 'README.txt', 'README'].map((x) => path.join(d, x)).find((x) => fs.existsSync(x));
  if (!f) return '';
  try {
    for (let l of fs.readFileSync(f, 'utf8').split(/\r?\n/).slice(0, 60)) {
      l = l.trim();
      if (!l || /^(#|<|!\[|\[!|>|---|```|\||-\s*\[)/.test(l) || /shields\.io|badge/i.test(l)) continue;
      l = l.replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
      return l.length > 180 ? l.slice(0, 177).replace(/\s+\S*$/, '') + '…' : l;
    }
  } catch {}
  return '';
}
const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// Best .exe: named like the folder wins, then newest.
function pickExe(d, base) {
  const dirs = ['', 'dist', 'dist/release', 'release', 'build', 'bin', 'bin/Release'];
  const want = norm(base);
  let best = null;
  for (const sub of dirs) {
    const full = path.join(d, sub);
    for (const f of ls(full)) {
      if (!f.isFile() || !/\.exe$/i.test(f.name) || SKIP_EXE.test(f.name)) continue;
      const p = path.join(full, f.name);
      const n = norm(f.name.replace(/\.exe$/i, ''));
      const score = n === want ? 2 : n.startsWith(want) || want.startsWith(n) ? 1 : 0;
      const m = fs.statSync(p).mtimeMs;
      if (!best || score > best.score || (score === best.score && m > best.m)) best = { p, m, score };
    }
  }
  return best && path.relative(d, best.p);
}
const GUI_PY = /^\s*(import|from)\s+(tkinter|customtkinter|PySide[26]|PyQt[56]|wx|kivy|pygame|dearpygui|flet)\b/m;
function head(f, n = 6000) {
  try { const fd = fs.openSync(f, 'r'); const b = Buffer.alloc(n); const r = fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); return b.toString('utf8', 0, r); }
  catch { return ''; }
}
function hashPort(name) { let h = 0; for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0; return 8400 + (h % 500); }

function detectIn(base, d) {
  const desc = firstReadmeLine(d);
  // Node / Bun
  if (has(d, 'package.json')) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')); } catch {}
    const pm = has(d, 'pnpm-lock.yaml') ? 'pnpm' : has(d, 'bun.lock') || has(d, 'bun.lockb') ? 'bun' : has(d, 'yarn.lock') ? 'yarn' : 'npm';
    const s = pkg.scripts || {};
    const cmd = (k) => (pm === 'npm' ? (k === 'start' ? 'npm start' : `npm run ${k}`) : `${pm} ${k === 'start' ? 'start' : `run ${k}`}`);
    const script = ['dev', 'start', 'serve', 'preview'].find((k) => s[k]);
    // monorepos that split dev into dev:api + dev:web etc. run them side by side
    const split = Object.keys(s).filter((k) => /^dev:(api|web|server|client|app|backend|frontend|ui)$/.test(k)).slice(0, 3);
    const run = script ? cmd(script) : split.length ? split.map(cmd) : null;
    if (run) {
      return { kind: 'service', run, cat: 'Web & Node', desc: pkg.description || desc,
        actions: [{ label: 'Install dependencies', run: `${pm} install` }] };
    }
  }
  const files = ls(d).filter((f) => f.isFile());
  // Python GUI
  const pyw = files.find((f) => /\.pyw$/i.test(f.name));
  if (pyw) return { kind: 'gui', exe: 'pythonw', args: [pyw.name], cat: 'Python', desc };
  // Built Windows app
  const exe = pickExe(d, base);
  if (exe) return { kind: 'gui', exe, cat: 'Desktop Apps', desc };
  // Python: entry point, or a script named after the folder
  const named = files.find((f) => /\.py$/i.test(f.name) && norm(f.name.replace(/\.py$/i, '')) === norm(base));
  const py = ['main.py', 'app.py', 'server.py', 'run.py', 'manage.py'].find((f) => has(d, f)) || named?.name;
  if (py && GUI_PY.test(head(path.join(d, py)))) return { kind: 'gui', exe: 'pythonw', args: [py], cat: 'Python', desc };
  if (py) {
    const venv = ['venv', '.venv', 'env'].map((v) => path.join(v, 'Scripts', 'python.exe')).find((v) => has(d, v));
    const run = `${venv || 'python'} ${py}${py === 'manage.py' ? ' runserver' : ''}`;
    return { kind: 'service', run, cat: 'Python', desc, ...(py === 'manage.py' && { url: 'http://127.0.0.1:8000/' }),
      ...(has(d, 'requirements.txt') && { actions: [{ label: 'Install requirements', run: 'pip install -r requirements.txt' }] }) };
  }
  if (has(d, 'go.mod')) return { kind: 'service', run: 'go run .', cat: 'Servers', desc };
  if (has(d, 'Cargo.toml')) return { kind: 'service', run: 'cargo run', cat: 'Servers', desc };
  if (has(d, 'docker-compose.yml') || has(d, 'compose.yml')) return { kind: 'service', run: 'docker compose up', cat: 'Servers', desc };
  const proj = files.find((f) => /\.(csproj|fsproj)$/i.test(f.name));
  if (proj) return { kind: 'terminal', run: 'dotnet run', cat: 'Desktop Apps', desc };
  // Static site
  if (has(d, 'index.html')) {
    const port = hashPort(base);
    return { kind: 'service', run: `python -m http.server ${port} --bind 127.0.0.1`, url: `http://127.0.0.1:${port}/`, cat: 'Web & Node', desc: desc || 'Static site' };
  }
  // A single obvious launcher script
  const scripts = files.filter((f) => /\.(ps1|bat|cmd)$/i.test(f.name) && !/build|install|setup|test|package/i.test(f.name));
  if (scripts.length === 1) return { kind: 'terminal', run: `& .\\${scripts[0].name}`, cat: 'Scripts', desc };
  return null;
}
function detect(name) {
  const hit = detectCache.get(name);
  if (hit && Date.now() - hit.at < 30000) return hit.result;
  const d = path.join(ROOT, name);
  let result = detectIn(name, d);
  if (!result) {
    // wrapper folders like Foo/Foo/ (portable zips, nested repos), or an app in website/, web/, app/…
    const kids = ls(d).filter((f) => f.isDirectory() && !f.name.startsWith('.') && f.name !== 'node_modules');
    const files = ls(d).filter((f) => f.isFile() && f.name.toLowerCase() !== 'desktop.ini');
    const sub = kids.length === 1 && files.length === 0 ? kids[0].name
      : (kids.find((k) => /^(website|web|app|site|frontend)$/i.test(k.name) && has(path.join(d, k.name), 'package.json')) || {}).name;
    if (sub) {
      const r = detectIn(name, path.join(d, sub));
      if (r) result = { ...r, cwd: sub, desc: r.desc || firstReadmeLine(d) };
    }
  }
  if (!result) result = { kind: 'folder', cat: 'Other', desc: firstReadmeLine(d) };
  detectCache.set(name, { at: Date.now(), result });
  return result;
}
const apps = () => load().apps;
const byId = (id) => apps().find((a) => a.id === id);
function paths(a) {
  const dir = path.join(ROOT, a.dir);
  return { dir, cwd: a.cwd ? path.join(dir, a.cwd) : dir };
}
function exePath(a, cwd) {
  const e = expand(a.exe || '');
  if (path.isAbsolute(e)) return e;
  return /[\\/]/.test(e) || /\.exe$/i.test(e) ? path.resolve(cwd, e) : e; // bare name -> PATH
}
function gitDir(a) {
  const { dir, cwd } = paths(a);
  return [cwd, dir].find((d) => fs.existsSync(path.join(d, '.git'))) || null;
}

function health(a) {
  const { dir, cwd } = paths(a);
  if (!fs.existsSync(dir)) return { missing: true, empty: false, warn: ['Folder not found'] };
  const warn = [];
  if (a.kind === 'gui' && a.exe) {
    const e = exePath(a, cwd);
    if (path.isAbsolute(e) && !fs.existsSync(e)) warn.push('Executable not found. Build it first');
  }
  if (a.kind === 'service' && fs.existsSync(path.join(cwd, 'package.json')) && !fs.existsSync(path.join(cwd, 'node_modules'))) {
    warn.push('Dependencies not installed');
  }
  let empty = false;
  try { empty = fs.readdirSync(dir).filter((f) => f.toLowerCase() !== 'desktop.ini').length === 0; } catch {}
  return { missing: false, empty, warn };
}

function view(a) {
  const p = procs.get(a.id);
  const pid = p ? [...p.children].map((c) => c.pid).find(Boolean) || null : null;
  const run = a.kind === 'gui'
    ? [a.exe, ...(a.args || [])].filter(Boolean).join(' ')
    : [].concat(a.run || []).join('   +   ');
  return {
    id: a.id, name: a.name, dir: a.dir, cwd: a.cwd || '', path: tilde(paths(a).cwd), auto: !!a.auto,
    cat: a.cat || 'Other', kind: a.kind || 'folder', desc: a.desc || '', note: a.note || '',
    mono: a.mono || '', hue: a.hue ?? null, run,
    actions: (a.actions || []).map((x) => x.label),
    url: a.url || detected.get(a.id) || '',
    running: !!p, pid, startedAt: p ? p.startedAt : null,
    exitCode: lastExit.has(a.id) ? lastExit.get(a.id) : null,
    up: !!upState.get(a.id), git: !!gitDir(a),
    ...health(a),
  };
}

// ---------- events ----------
function broadcast(obj) {
  const msg = `data: ${JSON.stringify(obj)}\n\n`;
  for (const c of clients) c.write(msg);
}
function changed(id) {
  const a = byId(id);
  if (a) broadcast({ type: 'app', app: view(a) });
}
function toast(msg, level = 'info') { broadcast({ type: 'toast', msg, level }); }

const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])(?::\d+)?(?:\/[^\s'"<>)\]]*)?/i;
function pushLog(id, s, raw) {
  const line = String(raw).replace(ANSI, '').replace(/\s+$/, '');
  if (!line.trim()) return;
  let arr = logs.get(id);
  if (!arr) logs.set(id, (arr = []));
  const e = { t: Date.now(), s, line };
  arr.push(e);
  if (arr.length > LOG_MAX) arr.splice(0, arr.length - LOG_MAX);
  broadcast({ type: 'log', id, e });
  if (s !== 'sys' && !detected.has(id)) {
    const m = line.match(URL_RE);
    if (m) {
      detected.set(id, m[0].replace('0.0.0.0', 'localhost').replace(/[.,;:]+$/, ''));
      const a = byId(id);
      if (a && !a.url) { changed(id); probeOne(a); }
    }
  }
}
function pipeLines(id, stream, s) {
  let buf = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => {
    buf += d;
    const parts = buf.split(/\r?\n|\r/);
    buf = parts.pop();
    for (const l of parts) pushLog(id, s, l);
    if (buf.length > 8000) { pushLog(id, s, buf); buf = ''; }
  });
  stream.on('end', () => { if (buf) pushLog(id, s, buf); });
}

// ---------- process control ----------
function entry(a) {
  const p = { children: new Set(), startedAt: Date.now(), kind: a.kind };
  procs.set(a.id, p);
  lastExit.delete(a.id);
  return p;
}
function onExit(a, p, child, code) {
  if (!p.children.has(child)) return;
  p.children.delete(child);
  if (p.children.size === 0 && procs.get(a.id) === p) {
    procs.delete(a.id);
    lastExit.set(a.id, code ?? null);
    if (a.kind === 'service') pushLog(a.id, 'sys', `■ exited${code != null ? ` with code ${code}` : ''}`);
    if (a.kind === 'service' && a.url === undefined) detected.delete(a.id);
    changed(a.id);
  }
}

function startGui(a, cwd) {
  const exe = exePath(a, cwd);
  let child;
  try {
    child = spawn(exe, a.args || [], { cwd, detached: true, stdio: 'ignore', windowsHide: false });
  } catch (e) { return { ok: false, error: e.message }; }
  const p = entry(a);
  p.children.add(child);
  child.on('error', (e) => { toast(`${a.name}: ${e.message}`, 'error'); onExit(a, p, child, null); });
  child.on('exit', (code) => onExit(a, p, child, code));
  child.unref();
  changed(a.id);
  return { ok: true };
}

function startService(a, cwd) {
  const cmds = [].concat(a.run || []);
  if (!cmds.length) return { ok: false, error: 'No command configured' };
  const env = { ...process.env, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', FORCE_COLOR: '0', NO_COLOR: '1', BROWSER: 'none', ...(a.env || {}) };
  const p = entry(a);
  pushLog(a.id, 'sys', `▶ ${cmds.join('   +   ')}    in ${path.relative(ROOT, cwd) || '.'}`);
  for (const cmd of cmds) {
    const child = spawn(cmd, { cwd, env, shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    p.children.add(child);
    pipeLines(a.id, child.stdout, 'out');
    pipeLines(a.id, child.stderr, 'err');
    child.on('error', (e) => { pushLog(a.id, 'sys', `✖ ${e.message}`); onExit(a, p, child, null); });
    child.on('exit', (code) => onExit(a, p, child, code));
  }
  changed(a.id);
  setTimeout(() => probeOne(a), 1500);
  return { ok: true };
}

function cmdStart(args, cwd) {
  // cmd /s /c "<line>" with verbatim args so quoting survives; used for `start` and .cmd shims
  const c = spawn('cmd.exe', ['/d', '/s', '/c', `"${args}"`], {
    cwd, windowsVerbatimArguments: true, windowsHide: true, detached: true, stdio: 'ignore',
  });
  c.on('error', () => {});
  c.unref();
}
function openConsole(cwd, cmd, title) {
  const t = String(title).replace(/["^&|<>%]/g, '');
  const c = String(cmd).replace(/"/g, "'");
  cmdStart(`start "${t}" ${SHELL} -NoExit -NoProfile -ExecutionPolicy Bypass -Command "${c}"`, cwd);
}

function start(a) {
  if (procs.has(a.id)) return { ok: false, error: 'Already running' };
  const { cwd } = paths(a);
  if (!fs.existsSync(cwd)) return { ok: false, error: 'Folder not found' };
  if (a.kind === 'terminal') { openConsole(cwd, a.run, a.name); return { ok: true }; }
  if (a.kind === 'gui') return startGui(a, cwd);
  if (a.kind === 'service') return startService(a, cwd);
  return { ok: false, error: 'Nothing to launch' };
}
const killTree = (pid) => new Promise((r) =>
  execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => r()));
async function stop(a) {
  const p = procs.get(a.id);
  if (!p) return { ok: false, error: 'Not running' };
  if (a.kind === 'service') pushLog(a.id, 'sys', '■ stopping…');
  await Promise.all([...p.children].filter((c) => c.pid).map((c) => killTree(c.pid)));
  return { ok: true };
}
async function restart(a) {
  if (procs.has(a.id)) {
    await stop(a);
    for (let i = 0; i < 40 && procs.has(a.id); i++) await new Promise((r) => setTimeout(r, 100));
  }
  return start(a);
}
function runAction(a, idx) {
  const x = (a.actions || [])[idx];
  if (!x) return { ok: false, error: 'Unknown action' };
  const { cwd } = paths(a);
  openConsole(x.cwd ? path.join(paths(a).dir, x.cwd) : cwd, x.run, `${a.name}: ${x.label}`);
  return { ok: true };
}
function openFolder(a) {
  const { cwd } = paths(a);
  spawn('explorer.exe', [cwd], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
  return { ok: true };
}
function openCode(a) { cmdStart(`code "${paths(a).cwd}"`, ROOT); return { ok: true }; }
function openTerminal(a) {
  const { cwd } = paths(a);
  const c = spawn('wt.exe', ['-d', cwd], { detached: true, stdio: 'ignore' });
  c.on('error', () => cmdStart(`start "" ${SHELL} -NoExit -NoProfile`, cwd));
  c.unref();
  return { ok: true };
}

// ---------- probes ----------
// TCP connect only: no HTTP request, so probes never show up in the app's own access log.
function probeUrl(u) {
  return new Promise((res) => {
    let host, port;
    try {
      const x = new URL(u);
      host = x.hostname.replace(/^\[|\]$/g, '');
      if (host === 'localhost') host = '127.0.0.1';
      port = Number(x.port) || (x.protocol === 'https:' ? 443 : 80);
    } catch { return res(false); }
    const s = net.connect({ host, port });
    const done = (ok) => { s.destroy(); res(ok); };
    s.setTimeout(800, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });
}
async function probeOne(a) {
  const u = a.url || detected.get(a.id);
  if (!u) { if (upState.get(a.id)) { upState.set(a.id, false); changed(a.id); } return; }
  const ok = await probeUrl(u);
  if (ok !== !!upState.get(a.id)) { upState.set(a.id, ok); changed(a.id); }
}
setInterval(() => { if (clients.size) apps().forEach(probeOne); }, 4000);

// ---------- git ----------
let gitCache = { at: 0, data: {} }, gitBusy = null;
function gitOne(d) {
  return new Promise((res) => execFile('git', ['-C', d, 'status', '--porcelain=v1', '-b'],
    { windowsHide: true, timeout: 10000, maxBuffer: 8 << 20 }, (err, out) => {
      if (err) return res(null);
      const lines = out.split(/\r?\n/).filter(Boolean);
      const head = (lines[0] || '').replace(/^## /, '');
      let branch = head.split('...')[0].replace(/^No commits yet on /, '').replace(/^HEAD \(no branch\)$/, 'detached');
      const ahead = +(head.match(/ahead (\d+)/) || [0, 0])[1];
      const behind = +(head.match(/behind (\d+)/) || [0, 0])[1];
      res({ branch, changes: Math.max(0, lines.length - 1), ahead, behind });
    }));
}
function gitAll(force) {
  if (!force && Date.now() - gitCache.at < 20000) return Promise.resolve(gitCache.data);
  if (gitBusy) return gitBusy;
  gitBusy = (async () => {
    const data = {};
    await Promise.all(apps().map(async (a) => { const d = gitDir(a); if (d) data[a.id] = await gitOne(d); }));
    gitCache = { at: Date.now(), data };
    gitBusy = null;
    return data;
  })();
  return gitBusy;
}

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
const ALLOWED_HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
const ALLOWED_ORIGINS = new Set([SELF, `http://localhost:${PORT}`]);

async function stopAllServices() {
  const tasks = [];
  for (const [id, p] of procs) if (p.kind === 'service') { const a = byId(id); if (a) tasks.push(stop(a)); }
  await Promise.all(tasks);
}

const server = http.createServer(async (req, res) => {
  try {
    // DNS-rebinding + CSRF guard: only this origin may drive the launcher
    if (!ALLOWED_HOSTS.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(403); return res.end('forbidden'); }
    const u = new URL(req.url, SELF);
    const parts = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);

    if (req.method === 'POST') {
      const origin = req.headers.origin;
      if (req.headers['x-launchpad'] !== '1' || (origin && !ALLOWED_ORIGINS.has(origin))) { res.writeHead(403); return res.end(); }
      req.resume();
      if (parts[0] === 'api' && parts[1] === 'quit') {
        json(res, 200, { ok: true });
        await stopAllServices();
        broadcast({ type: 'bye' });
        return setTimeout(() => process.exit(0), 400);
      }
      if (parts[0] === 'api' && parts[1] === 'git') return json(res, 200, await gitAll(true));
      if (parts[0] === 'api' && parts[1] === 'apps' && parts[2]) {
        const a = byId(parts[2]);
        if (!a) return json(res, 404, { ok: false, error: 'Unknown app' });
        const verb = parts[3];
        let r;
        switch (verb) {
          case 'start': r = start(a); break;
          case 'stop': r = await stop(a); break;
          case 'restart': r = await restart(a); break;
          case 'folder': r = openFolder(a); break;
          case 'code': r = openCode(a); break;
          case 'terminal': r = openTerminal(a); break;
          case 'action': r = runAction(a, Number(parts[4])); break;
          case 'clear': logs.set(a.id, []); r = { ok: true }; break;
          default: r = { ok: false, error: 'Unknown verb' };
        }
        return json(res, 200, r);
      }
      return json(res, 404, { ok: false, error: 'Not found' });
    }

    if (parts[0] === 'api') {
      switch (parts[1]) {
        case 'ping': return json(res, 200, { ok: true, app: 'launchpad' });
        case 'apps': {
          const { cfg, apps: list } = load();
          return json(res, 200, { version: VERSION, root: tilde(ROOT), categories: cfg.categories || DEFAULT_CATS, apps: list.map(view) });
        }
        case 'git': return json(res, 200, await gitAll(false));
        case 'logs': return json(res, 200, logs.get(parts[2]) || []);
        case 'events': {
          res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
          res.write('retry: 1500\n\n');
          clients.add(res);
          lastClientAt = Date.now();
          apps().forEach(probeOne);
          req.on('close', () => { clients.delete(res); lastClientAt = Date.now(); });
          return;
        }
      }
      return json(res, 404, { ok: false, error: 'Not found' });
    }

    // static
    const rel = parts.length ? parts.join(path.sep) : 'index.html';
    const f = path.join(PUBLIC, rel);
    if (!f.startsWith(PUBLIC + path.sep)) { res.writeHead(404); return res.end(); }
    fs.readFile(f, (err, buf) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(f).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  } catch (e) {
    console.error(e);
    if (!res.headersSent) json(res, 500, { ok: false, error: e.message });
  }
});

setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 20000);
setInterval(() => {
  if (clients.size) { lastClientAt = Date.now(); return; }
  const servicesRunning = [...procs.values()].some((p) => p.kind === 'service');
  if (!servicesRunning && Date.now() - lastClientAt > IDLE_EXIT_MS) process.exit(0);
}, 10000);

function openWindow() {
  const bases = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const browsers = [
    ...bases.map((d) => path.join(d, 'Microsoft', 'Edge', 'Application', 'msedge.exe')),
    ...bases.map((d) => path.join(d, 'Google', 'Chrome', 'Application', 'chrome.exe')),
  ];
  const b = browsers.find((f) => fs.existsSync(f));
  if (b) spawn(b, [`--app=${SELF}/`, '--window-size=1380,900'], { detached: true, stdio: 'ignore' }).unref();
  else cmdStart(`start "" ${SELF}/`, ROOT);
}

process.on('uncaughtException', (e) => console.error('uncaught:', e));
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    if (OPEN) { openWindow(); setTimeout(() => process.exit(0), 300); }
    else { console.error(`Port ${PORT} busy. Launchpad already running? Open ${SELF}`); process.exit(1); }
  } else { console.error(e); process.exit(1); }
});
server.listen(PORT, HOST, () => {
  console.log(`Launchpad running at ${SELF}  (root: ${ROOT})`);
  if (OPEN) openWindow();
});
