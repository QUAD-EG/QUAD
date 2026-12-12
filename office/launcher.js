'use strict';
// QUAD office launcher (adapted from the maint system launcher). Opens the office in an Edge app window and runs the server only while that window is open.
// Closing the window stops the server. Stdlib only. Log: %TEMP%\quad-office-launcher-PORT.log

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn, spawnSync } = require('child_process');

const PORT_ENV = /^\d{1,5}$/.test(process.env.PORT || '') ? Number(process.env.PORT) : 8765;
const PORT = PORT_ENV >= 1 && PORT_ENV <= 65535 ? PORT_ENV : 8765;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PROBE_URL = `${BASE_URL}/api/agents`;
const PROJECT_DIR = path.join(__dirname, '..');
const LOG_FILE = path.join(process.env.TEMP || os.tmpdir(), `quad-office-launcher-${PORT}.log`);
const PROFILE_DIR = path.join(process.env.LOCALAPPDATA || os.tmpdir(), 'QuadOffice', `profile-${PORT}`);
const LOCK_FILE = path.join(PROFILE_DIR, 'lockfile');
const READY_TIMEOUT_MS = 60000;

let server = null;
let serverExited = false;
let stopping = false;

const DATA_LOG = path.join(__dirname, 'data', 'launcher.log');
const SERVER_LOG = path.join(__dirname, 'data', 'server.log');

// Visible error: a message box (no console exists), plus the details in office/data/launcher.log.
function fatal(text) {
  log('FATAL ' + text);
  try { fs.writeFileSync(path.join(path.dirname(DATA_LOG), 'launcher-error.log'), new Date().toISOString() + '\n' + String(text) + '\n'); } catch (_) { /* best effort */ }
  try {
    const f = path.join(os.tmpdir(), 'quad-error.vbs');
    fs.writeFileSync(f, 'MsgBox "' + String(text).replace(/"/g, "'").replace(/\r?\n/g, '" & vbCrLf & "') + '", 16, "QUAD"');
    spawn('wscript.exe', [f], { windowsHide: false, stdio: 'ignore', detached: true }).unref();
  } catch (_) { /* best effort */ }
}

function log(msg) {
  try { fs.mkdirSync(path.dirname(DATA_LOG), { recursive: true }); fs.appendFileSync(DATA_LOG, `${new Date().toISOString()} ${msg}\n`); } catch (_) { /* best effort */ }
  try { fs.appendFileSync(LOG_FILE, `${new Date().toISOString()} ${msg}\n`); } catch (_) { /* best effort */ }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Any HTTP answer means a server is up.
function probe(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      res.resume();
      resolve(true);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function busy() {
  return new Promise((resolve) => {
    const req = http.get(`${BASE_URL}/api/active`, { timeout: 3000 }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b).busy === true); } catch (_) { resolve(false); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function findBrowser() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const local = process.env.LOCALAPPDATA || '';
  const candidates = [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  return candidates.find((p) => fs.existsSync(p)) || null;
}

function browserArgs() {
  return [
    `--app=${BASE_URL}`,
    `--user-data-dir=${PROFILE_DIR}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-features=msEdgeStartupBoost',
  ];
}

function openLog() {
  try { fs.mkdirSync(path.dirname(SERVER_LOG), { recursive: true }); return fs.openSync(SERVER_LOG, 'a'); } catch (_) { return 'ignore'; }
}

const rb = require('./rollback.js');
// After an in-app update the new server must answer its health check; otherwise the old files come back and the old version starts again.
let expectRestart = false;
function failUpdate(why) {
  log(`update failed (${why}): rolling back`);
  const r = rb.rollback(PROJECT_DIR, why); log(`rollback restored=${r.restored} deleted=${r.deleted} failed=${r.failed.length}`);
}
async function superviseUpdate(proc) {
  if (!rb.pending(PROJECT_DIR)) return;
  const t0 = Date.now();
  while (Date.now() - t0 < READY_TIMEOUT_MS) {
    if (proc !== server || proc.exitCode !== null || proc.signalCode) return; // the exit handler decides
    if (await probe(PROBE_URL, 1000)) { rb.confirm(PROJECT_DIR); log('update verified'); return; }
    await sleep(1000);
  }
  if (proc !== server || !rb.pending(PROJECT_DIR)) return;
  failUpdate('health check timeout'); expectRestart = true;
  try { spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); } catch (_) { /* not windows */ }
  try { proc.kill(); } catch (_) { /* gone */ }
}
let restarts = 0, startedAt = 0;
function startServer() {
  startedAt = Date.now();
  server = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: PROJECT_DIR,
    env: Object.assign({}, process.env, { NODE_USE_SYSTEM_CA: '1', QUAD_SUPERVISED: '1', QUAD_LAUNCHER_PID: String(process.pid) }),
    windowsHide: true,
    stdio: ['ignore', openLog(), openLog()],
  });
  log(`server spawned pid=${server.pid}`);
  superviseUpdate(server).catch((e) => log(`update supervision error: ${e.message}`));
  server.once('exit', (code, signal) => {
    log(`server exited code=${code} signal=${signal}`);
    if (stopping) { serverExited = true; return; } // launcher is shutting down: never roll back or respawn then
    if (expectRestart) { expectRestart = false; setTimeout(startServer, 800); return; }
    if (rb.pending(PROJECT_DIR) && code !== 0 && code !== 75 && restarts < 5) { restarts += 1; failUpdate(`server crashed code=${code}`); setTimeout(startServer, 800); return; }
    // Exit 75 = the server asked for a restart (an in-app update changed its code): start it again, the window reloads by itself.
    if (Date.now() - startedAt > 600000) restarts = 0; // stable for 10 min: the counter starts over
    if (code === 75 && restarts < 5) { restarts += 1; log('restarting server after update'); setTimeout(startServer, 800); return; }
    serverExited = true;
  });
  server.once('error', (e) => {
    serverExited = true;
    log(`server spawn error: ${e.message}`);
  });
}

async function waitReady() {
  // An unverified update gets a rollback + restart after READY_TIMEOUT_MS: keep waiting through that second start.
  const deadline = Date.now() + READY_TIMEOUT_MS + (rb.pending(PROJECT_DIR) ? READY_TIMEOUT_MS + 15000 : 0);
  while (Date.now() < deadline) {
    if (serverExited) return false;
    if (await probe(PROBE_URL, 1000)) return true;
    await sleep(500);
  }
  return false;
}

async function stopServer() {
  if (!server || serverExited) return;
  const pid = server.pid;
  // Tree kill.
  spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  const end = Date.now() + 3000;
  while (!serverExited && Date.now() < end) await sleep(200);
  log(serverExited ? `server pid=${pid} stopped (taskkill /T /F)` : `server pid=${pid} still alive after 3s`);
}

async function shutdown(code) {
  if (stopping) return;
  stopping = true;
  await stopServer();
  log(`launcher exit code=${code}`);
  process.exit(code);
}

function openDefaultBrowser() {
  spawn('rundll32', ['url.dll,FileProtocolHandler', BASE_URL], { windowsHide: true, stdio: 'ignore' }).unref();
}

// Build id of the server.js that ships with this launcher.
function expectedBuild() {
  try { return /const BUILD = '([^']+)'/.exec(fs.readFileSync(path.join(__dirname, 'server.js'), 'utf8'))[1]; } catch (_) { return null; }
}

function expectedCode() { try { return require('./buildid.js').codeStamp(__dirname); } catch (_) { return null; } }

// Open the app window; if no page pings the server within 10s (Edge handed off to a hidden/stale instance), open the default browser instead.
async function openWindow(exe) {
  const before = (await getJson(`${BASE_URL}/api/active`, 1500) || {}).loads || 0;
  if (exe) spawn(exe, browserArgs(), { stdio: 'ignore', windowsHide: true }).unref();
  else { openDefaultBrowser(); return; }
  for (let i = 0; i < 20; i++) {
    await sleep(500);
    const a = await getJson(`${BASE_URL}/api/active`, 1500);
    if (a && (a.loads || 0) > before) return;
  }
  log('no window pinged the server in 10s; opening default browser');
  openDefaultBrowser();
}

// Closing the window ends everything: clean quit through the server, then tree-kill whatever still listens on the port.
async function watchWindowThenStop() {
  const appearBy = Date.now() + 20000;
  while (!fs.existsSync(LOCK_FILE) && Date.now() < appearBy) await sleep(500);
  if (!fs.existsSync(LOCK_FILE)) {
    // Browser reused another profile or the default browser opened: no lockfile to watch.
    // Detach and let the server stop itself when the page goes quiet (it waits for jobs/phone sessions).
    log('no window lockfile; server stops itself when the page goes quiet');
    server = null;
    return;
  }
  let missing = 0;
  while (missing < 3 && !serverExited) {
    await sleep(1000);
    missing = fs.existsSync(LOCK_FILE) ? 0 : missing + 1;
  }
  // Window gone: if a job or phone session is still active, wait for it to end before stopping.
  if (await shouldKeepServer()) {
    log('browser window closed but a job or phone session is active; waiting');
    while (!serverExited && await shouldKeepServer()) await sleep(5000);
    if (serverExited) { await shutdown(0); return; }
  }
  log('browser window closed; stopping everything');
  await new Promise((res) => {
    const r = http.request(`${BASE_URL}/api/quit`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 }, timeout: 3000 }, (x) => { x.resume(); x.on('end', res); });
    r.on('error', res); r.on('timeout', () => { r.destroy(); res(); }); r.end('{}');
  });
  await sleep(1500);
  await freePort();
  await shutdown(0);
}

// True while an agent job runs or a phone session is enabled: the server must not be killed then.
async function shouldKeepServer() {
  return (await busy()) || (await remoteOn());
}

async function remoteOn() {
  const s = await getJson(`${BASE_URL}/api/remote/status`, 2000);
  return Boolean(s && s.hasPassword && s.enabled);
}

function getJson(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (_) { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

// Stop whatever process is listening on our port (an older office server that did not stop with its tab).
// Only kill a listener that is this office's server. No PowerShell: ask the server itself (/api/whoami reports its pid),
// and for an older server without that route accept a node.exe listener that still answers the QUAD /api/agents probe.
async function isOurServer(pid) {
  // NOTE: probe() only says "something answered"; JSON bodies need getJson().
  const who = await getJson(`${BASE_URL}/api/whoami`, 1000);
  if (who && who.app === 'quad-office') return Number(who.pid) === Number(pid);
  // Older servers have no /api/whoami: whatever listens on our port and answers the QUAD routes is the old office server.
  const ver = await getJson(`${BASE_URL}/api/version`, 1000);
  if (ver && typeof ver.build === 'string') return true;
  return Array.isArray(await getJson(PROBE_URL, 1000));
}

async function freePort() {
  const out = spawnSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8', windowsHide: true }).stdout || '';
  const pids = new Set();
  for (const line of out.split(/\r?\n/)) {
    if (!/LISTENING/.test(line)) continue;
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 5 && cols[1].endsWith(`:${PORT}`)) pids.add(cols[cols.length - 1]);
  }
  for (const pid of pids) {
    if (!/^\d+$/.test(pid) || Number(pid) <= 4 || Number(pid) === process.pid) continue;
    if (!(await isOurServer(pid))) { log(`pid=${pid} on port ${PORT} is not a QUAD office server; leaving it alone`); continue; }
    log(`stopping old server pid=${pid} on port ${PORT}`);
    spawnSync('taskkill', ['/PID', pid, '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  }
  const end = Date.now() + 5000;
  while (Date.now() < end && await probe(PROBE_URL, 500)) await sleep(250);
}

async function main() {
  log(`launcher start port=${PORT} url=${BASE_URL}`);
  const exe = findBrowser();

  if (await probe(PROBE_URL, 1000)) {
    const running = await getJson(`${BASE_URL}/api/version`, 1000);
    const want = expectedBuild();
    const wantCode = expectedCode();
    if (want && running && running.build === want && (!wantCode || running.code === wantCode)) {
      log('server already running with this build; opening window');
      await openWindow(exe);
      await watchWindowThenStop();
      return;
    }
    // Same build label but different code = an update landed: only a running job keeps the old server (a phone session just reconnects).
    // A different build LABEL (older release) is always replaced, even when it claims to be busy: an old build can carry
    // removed code (e.g. the PowerShell token store) and a stuck 'busy' flag must not keep it alive forever.
    const oldBuild = Boolean(want && (!running || running.build !== want));
    if (!oldBuild && await busy()) {
      log(`running server build=${running ? running.build : 'none'} differs from ${want}, but a job is active; keeping it`);
      await openWindow(exe);
      await watchWindowThenStop();
      return;
    }
    log(`running server build=${running ? running.build : 'none'} differs from ${want}; replacing it`);
    await freePort();
  }

  startServer();
  // A stale server can still hold the port: our new child then dies at once (EADDRINUSE) while the OLD one answers the probe.
  await sleep(1200);
  const rv = serverExited ? await getJson(`${BASE_URL}/api/version`, 1000) : null;
  if (serverExited && !(rv && rv.build === expectedBuild() && (!expectedCode() || rv.code === expectedCode()))) {
    log('new server exited at once (port busy?); freeing the port and retrying once');
    serverExited = false;
    await freePort();
    startServer();
    await sleep(1200);
    if (serverExited) {
      let tail = '';
      try { tail = fs.readFileSync(SERVER_LOG, 'utf8').slice(-600); } catch (_) { /* none */ }
      fatal('The office server could not start (port ' + PORT + ' is held by another program).\nSee office\\data\\server.log\n\n' + tail);
      await shutdown(1);
      return;
    }
  }
  if (!(await waitReady())) {
    if (serverExited && await probe(PROBE_URL, 1000)) {
      // Another launcher started at the same moment and owns the server: just open a window.
      log('another launcher owns the server; opening window only');
      await openWindow(exe);
      await watchWindowThenStop();
      return;
    }
    let tail = '';
    try { tail = fs.readFileSync(SERVER_LOG, 'utf8').slice(-600); } catch (_) { /* none */ }
    fatal('The office server did not start.\nSee office\\data\\server.log\n\n' + tail);
    await shutdown(1);
    return;
  }
  log('server ready');

  if (!exe) {
    log('no Edge/Chrome found; opening default browser, server stays running');
    openDefaultBrowser();
    server = null;
    return;
  }

  try { fs.mkdirSync(PROFILE_DIR, { recursive: true }); } catch (_) { /* browser creates it anyway */ }

  spawn(exe, browserArgs(), { stdio: 'ignore', windowsHide: true }).unref();
  log('browser started; watching profile lockfile');
  // Edge keeps LOCK_FILE while any window of this profile is open, even after a process handoff.
  const appearBy = Date.now() + 20000;
  while (!fs.existsSync(LOCK_FILE) && Date.now() < appearBy) await sleep(500);
  if (!fs.existsSync(LOCK_FILE)) {
    log('browser window never appeared (20s); opening default browser, server stays running');
    openDefaultBrowser();
    server = null; // detach: the server stops itself 150 s after the page closes
    return;
  }
  await watchWindowThenStop();
}

if (require.main === module) {
  process.on('SIGINT', () => { shutdown(0); });
  process.on('SIGTERM', () => { shutdown(0); });
  process.on('exit', () => {
    if (server && server.pid && !serverExited) {
      spawnSync('taskkill', ['/PID', String(server.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    }
  });

  main().catch((e) => {
    fatal(`Launcher error: ${e && e.message}`);
    shutdown(1);
  });
}

module.exports = { expectedCode, shouldKeepServer, busy, remoteOn, watchWindowThenStop, main, BASE_URL, PORT };
