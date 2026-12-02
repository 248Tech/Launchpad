// Smoke test: builds a throwaway projects folder, starts Launchpad against it and checks
// detection, the request guards and a full service start -> log -> URL -> stop cycle.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-test-'));
const PORT = 48000 + Math.floor(Math.random() * 1000);
const SVC_PORT = PORT + 1000;
const B = `http://127.0.0.1:${PORT}`;
const w = (p, s) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), s); };

w('web-app/package.json', JSON.stringify({ description: 'A web app', scripts: { dev: 'node dev.js' } }));
w('web-app/dev.js', `require('http').createServer((q,r)=>r.end('ok')).listen(${SVC_PORT},()=>console.log('Local: http://localhost:${SVC_PORT}/'))`);
fs.mkdirSync(path.join(root, 'web-app/node_modules'));
w('mono/package.json', JSON.stringify({ scripts: { 'dev:api': 'x', 'dev:web': 'y' } }));
w('mono/pnpm-lock.yaml', '');
w('tk-tool/tk-tool.py', 'import tkinter\n');
w('tray/tray.pyw', '');
w('api/server.py', 'print(1)\n');
w('site/index.html', '<h1>hi</h1>');
w('cli/run.ps1', '');
w('cli/README.md', '# cli\n\n![badge](x)\n\nDoes **useful** things.\n');
w('desk/dist/Desk.exe', '');
w('desk/dist/Desk-updater.exe', '');
w('wrapped/Inner/Inner.exe', '');
w('notes/todo.txt', '');

const srv = spawn(process.execPath, [path.join(here, '..', 'server.js')], {
  env: { ...process.env, LAUNCHPAD_PORT: String(PORT), LAUNCHPAD_ROOT: root, LAUNCHPAD_CONFIG: path.join(root, 'none.json') },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '';
srv.stdout.on('data', (d) => (out += d)); srv.stderr.on('data', (d) => (out += d));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const post = (p, headers = { 'X-Launchpad': '1' }) => fetch(B + p, { method: 'POST', headers }).then(async (r) => ({ status: r.status, body: await r.text() }));
const apps = async () => (await (await fetch(`${B}/api/apps`)).json()).apps;
const byId = async (id) => (await apps()).find((a) => a.id === id);

try {
  for (let i = 0; i < 50; i++) { try { await fetch(`${B}/api/ping`); break; } catch { await sleep(100); } }

  const list = await apps();
  const get = (id) => list.find((a) => a.id === id);
  assert.equal(get('web-app').kind, 'service');
  assert.equal(get('web-app').run, 'npm run dev');
  assert.equal(get('web-app').desc, 'A web app');
  assert.equal(get('mono').run, 'pnpm run dev:api   +   pnpm run dev:web');
  assert.equal(get('tk-tool').kind, 'gui');
  assert.equal(get('tray').run, 'pythonw tray.pyw');
  assert.equal(get('api').run, 'python server.py');
  assert.match(get('site').run, /http\.server \d+/);
  assert.ok(get('site').url);
  assert.equal(get('cli').kind, 'terminal');
  assert.equal(get('cli').desc, 'Does useful things.');
  assert.equal(get('desk').run, 'dist\\Desk.exe');
  assert.equal(get('wrapped').cwd, 'Inner');
  assert.equal(get('notes').kind, 'folder');
  assert.ok(list.every((a) => a.auto));
  console.log(`ok  detection (${list.length} folders)`);

  // fetch() drops a custom Host header, so use node:http for the DNS-rebinding check
  const hostStatus = await new Promise((res, rej) => http.get({ host: '127.0.0.1', port: PORT, path: '/api/apps', headers: { Host: 'evil.example' } },
    (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
  assert.equal(hostStatus, 403);
  assert.equal((await post('/api/apps/web-app/start', {})).status, 403);
  assert.equal((await post('/api/apps/web-app/start', { 'X-Launchpad': '1', Origin: 'https://evil.example' })).status, 403);
  console.log('ok  host/origin/header guards');

  assert.deepEqual(JSON.parse((await post('/api/apps/web-app/start')).body), { ok: true });
  let a;
  for (let i = 0; i < 60; i++) { a = await byId('web-app'); if (a.up) break; await sleep(250); }
  assert.ok(a.running, 'service running');
  assert.equal(a.url, `http://localhost:${SVC_PORT}/`);
  assert.ok(a.up, 'url detected and probed');
  const logs = await (await fetch(`${B}/api/logs/web-app`)).json();
  assert.ok(logs.some((e) => e.line.includes(`Local: http://localhost:${SVC_PORT}/`)));
  console.log('ok  start, log stream, url detection, probe');

  await post('/api/apps/web-app/stop');
  for (let i = 0; i < 60; i++) { a = await byId('web-app'); if (!a.running) break; await sleep(250); }
  assert.equal(a.running, false);
  let refused = false;
  try { await fetch(`http://127.0.0.1:${SVC_PORT}/`); } catch { refused = true; }
  assert.ok(refused, 'process tree killed');
  console.log('ok  stop kills the process tree');

  await post('/api/quit');
  console.log('\nall smoke tests passed');
} catch (e) {
  console.error(out);
  console.error(e);
  process.exitCode = 1;
} finally {
  srv.kill();
  await sleep(300);
  fs.rmSync(root, { recursive: true, force: true });
}
