// dsh-computer/vm: owns the lifecycle of the agent's persistent computer.
// Backend: a microsandbox microVM by default (bundled, no Docker needed), Docker as fallback.
// Her hands use it through the host's `bash` (routed in by subprocess.js) and the three browser tools registered here
// (browser.js over browser-cdp.js), each saying in src/lands.js what a call would land on.
// The service is provided immediately so tools register at boot; `ready` settles once the VM
// answers. Disposal never stops the machine: files, logins and running apps outlive dsh restarts.
import { readJson, writeJson } from '../fsstore.js';
import { COMPUTER_TOOLS } from '../tool-prefixes.js';
import { registerLands } from '../lands.js';
import { registerVisualTools, registerKeeper } from '../pictures.js';
import { createBrowserTools, toolDefs, said } from './browser.js';
import { createCdpBrowser, cdpEndpoint } from './browser-cdp.js';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, resolve, isAbsolute, sep } from 'node:path';
import { createMicrosandboxBackend } from './backends/microsandbox.js';
import { createDockerBackend } from './backends/docker.js';
import { createAudit, withFileLog } from './audit.js';
import { computerApiKey, keyHeaders, KEY_HEADER } from './key.js';
import { mountComputerView, LIVE_VIEW_PAGE } from './live-view.js';
import { localUrl, publicUrlOf } from '../web-auth.js';
import { componentFiles, dshHome, sectionOf, settingPath, setValues, writeSections } from '../settings.js';

export const name = 'dot-computer';

export const defaults = {
  backend: 'auto', // auto | microsandbox | docker
  // The power switch (the dot page, /computer on|off): false = her computer is shut down and stays
  // down across dsh restarts until it is switched on. The component stays loaded either way.
  power: true,
  name: 'dsh-computer',
  // The same image, mirrored by its authors for mainland China (most users); 'ghcr.io/agent-infra/sandbox:latest' is the origin.
  image: 'enterprise-public-cn-beijing.cr.volces.com/vefaas-public/all-in-one-sandbox:latest',
  port: 18080,
  user: 'gem',
  memory: '4G',
  cpus: 2,
  // Managed msb root disks grow to this size on startup. Smaller settings never shrink them.
  rootDisk: '16G',
  // microsandbox only: the folder msb keeps the image and her disk in (MSB_HOME of every msb it runs); '' = msb's own
  // default (MSB_HOME from the environment, else ~/.microsandbox). A computer made elsewhere is not moved: a new one is made here.
  home: '',
  mounts: [],
  // Share a folder with the VM because a command was run in it (the old behaviour)? Off: only `mounts` (or, with none
  // set, ~/dsh-computer/workspace) is ever shared, and a folder shared before that is not on it is taken back at the
  // next boot. 11-26: six folders had piled up this way — her own home (~/dot) and ~/Documents/okx among them —
  // inside a computer whose browser and QQ read what strangers send.
  autoShare: false,
  readyTimeoutMs: 240_000,
  // Public origin of *dsh itself* (your own exposure, e.g. `tailscale serve` → https://my-mac.tailnet.ts.net):
  // the live view lives on dsh's web server behind dsh's login. Used in approval messages and status.
  publicUrl: '',
  // Gateway key handed to the VM as SANDBOX_API_KEY; '' = one generated per machine ($DSH_HOME/dsh-computer.key).
  apiKey: '',
  // Turn off AIO services the agent does not use (Jupyter, code-server, Node REPLs).
  slim: true,
  // docker backend only
  homeVolume: 'dsh-computer-home',
  shmSize: '2g',
};

const PROFILE_DIR = '/home/gem/.config/browser';

/** What a call of the shell lands on (src/lands.js): its command, and the folder it runs in when one is named. */
export const bashLands = (a = {}) => (typeof a.command === 'string' ? said(a.workdir ? 'lands.bash.in' : 'lands.bash', { command: a.command, workdir: String(a.workdir ?? '') }) : null);

/** Where the pictures her look tools make are kept (src/pictures.js), in her computer, and how many of them. */
export const PICTURES = '/home/gem/screenshots', PICTURES_KEPT = 30;
// Written whole before it gets its name (so a file there is never half a picture), then all but the newest `keep` go.
let lastStamp = { at: '', n: 0 };
// Keep the file we just wrote even if the clock moved back. A cleanup error cannot undo a successful save.
const KEEP_SCRIPT = String.raw`set -e
mkdir -p "$1"
cd "$1"
cat > ".$2"
mv ".$2" "$2"
n=1
ls -1tb | LC_ALL=C grep -Ex '(phone-screen|phone-zoom|browser-page)-[0-9]{8}-[0-9]{6}-[0-9]{3}(-[0-9]+)?\.(jpg|png)' |
while IFS= read -r f; do
  [ "$f" != "$2" ] && [ -f "$f" ] && [ ! -L "$f" ] || continue
  n=$((n+1))
  if [ "$n" -gt "$3" ]; then rm -f -- "$f" || :; fi
done`;
/**
 * Keep one picture as a file in her computer, the bytes through the exec's stdin: there her QQ backend reads a path she
 * sends and her hands' shell runs. → the path, once the file is there.
 */
export function keepPictureIn({ backend, user }, { data, mediaType, name }, { dir = PICTURES, keep = PICTURES_KEPT, now = new Date(), warn } = {}) {
  const p = (n, w = 2) => String(n).padStart(w, '0');
  let stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}-${p(now.getMilliseconds(), 3)}`;
  stamp = stamp === lastStamp.at ? `${stamp}-${++lastStamp.n}` : ((lastStamp = { at: stamp, n: 0 }), stamp); // two in one millisecond are two files
  const file = `${String(name || 'picture').replace(/[^\w-]/g, '')}-${stamp}.${/jpe?g/.test(String(mediaType)) ? 'jpg' : 'png'}`;
  const [bin, ...args] = backend.execArgv({ user, cwd: '/home/gem', argv: ['/bin/sh', '-c', KEEP_SCRIPT, 'dot-picture', dir, file, String(keep)] });
  return new Promise((ok, fail) => {
    const child = spawn(bin, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) return fail(new Error(err.trim() || `exit ${code}`));
      if (err.trim()) warn?.(err.trim());
      ok(`${dir}/${file}`);
    });
    child.stdin.on('error', () => {}); // a child that died early says so on close
    child.stdin.end(Buffer.from(data));
  });
}

const { readSettingsFile, auditFile, logFile } = componentFiles('computer');
export { readSettingsFile, auditFile };

const stateFile = () => join(dshHome(), 'dsh-computer-state.json');
export const lockFile = () => join(dshHome(), 'dsh-computer.remount.lock');

function readState() {
  return readJson(stateFile(), {}).value; // a broken one is copied aside first (fsstore.js): its mounts are what a rebind reconciles against
}
function writeState(state) {
  try { writeJson(stateFile(), state); } catch {}
}

const inside = (root, p) => { const r = relative(root, p); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/**
 * May this host folder be shared with the VM automatically? Only real directories under the
 * user's home, never the home itself, and never credential/app-data locations.
 */
export function shareable(dir) {
  const home = homedir();
  if (!isAbsolute(dir) || dir === home || !inside(home, dir)) return false;
  const top = relative(home, dir).split(sep)[0];
  if (top.startsWith('.') || ['Library', 'Applications'].includes(top)) return false;
  try { return statSync(dir).isDirectory(); } catch { return false; }
}

/** GET a loopback URL without any proxy; resolves to the HTTP status (0 on error). */
function probe(url, headers = {}) {
  return new Promise((done) => {
    const req = http.get(url, { timeout: 3000, headers }, (res) => { res.resume(); done(res.statusCode ?? 0); });
    req.on('error', () => done(0));
    req.on('timeout', () => { req.destroy(); done(0); });
  });
}

async function waitFor(url, ms, headers = {}, current = () => true) {
  const end = Date.now() + ms;
  do {
    if (!current()) return false;
    const status = await probe(url, headers);
    if (!current()) return false;
    if (status === 200) return true;
    await new Promise((r) => setTimeout(r, 1000));
  } while (Date.now() < end);
  return false;
}

/** Host folders shared with the VM. Defaults to the folder dsh starts in, or ~/dsh-computer/workspace. */
export function resolveMounts(config) {
  if (config.mounts?.length) return config.mounts.map((m) => resolve(m.replace(/^~(?=$|[\\/])/, homedir())));
  // The desktop app's Host runs inside $DSH_HOME/profiles/desktop: only share a cwd that passes the same rules.
  const cwd = process.cwd();
  if (shareable(cwd)) return [cwd];
  const fallback = join(homedir(), 'dsh-computer', 'workspace');
  mkdirSync(fallback, { recursive: true });
  return [fallback];
}

function pickBackend(config, logger) {
  let kind = config.backend;
  if (kind === 'auto') {
    // microsandbox ships for Apple silicon, Linux (KVM) and Windows (WHP); Intel Macs fall back to Docker.
    kind = process.platform === 'darwin' && process.arch !== 'arm64' ? 'docker' : 'microsandbox';
  }
  return kind === 'docker' ? createDockerBackend(config, logger) : createMicrosandboxBackend(config, logger);
}

const waitForGateway = computer => ms => waitFor(`${computer.baseUrl}/v1/sandbox`, ms, computer.authHeaders());

/** Phase 1 (gates shell tools): VM exists, runs and accepts commands. */
export async function ensureShell(config, computer, logger) {
  return computer.backend.ensure({ mounts: computer.mounts, port: config.port, waitHealthy: waitForGateway(computer), onStage: (stage) => computer.setStage?.(stage) });
}

// Probe inside the guest. A service can be stopped while its browser, or a
// second browser using the same profile, is still alive. Never infer absence
// from an unreadable process table, an unrecognised lock or a failed query.
const browserCheck = String.raw`
import hashlib, os, re, stat, subprocess, time
from pathlib import Path
profile = Path('${PROFILE_DIR}')
proc = Path('/proc')
sv = ['supervisorctl', '-c', '/opt/gem/supervisord.conf']
def status(name):
    result = subprocess.run(sv + ['status', name], capture_output=True, text=True, timeout=5)
    words = result.stdout.split()
    if len(words) < 2 or words[0] != name or result.returncode not in (0, 3):
        raise ValueError()
    return words[1]
def stopped(name):
    return status(name) in ('STOPPED', 'EXITED', 'FATAL')
def present(path):
    try:
        path.lstat()
    except FileNotFoundError:
        return False
    return True
def gone(pid):
    return bool(re.fullmatch(r'[1-9][0-9]{0,6}', pid)) and not present(proc / pid)
lock = profile / 'SingletonLock'
xlock = Path('/tmp/.X99-lock')
xsock = Path('/tmp/.X11-unix/X99')
def identity(path):
    if not present(path):
        return None
    s = path.lstat()
    value = os.readlink(path) if stat.S_ISLNK(s.st_mode) else None
    return (s.st_dev, s.st_ino, s.st_ctime_ns, value)
def snapshot():
    return hashlib.sha256(repr([identity(p) for p in (lock, xlock, xsock)]).encode()).hexdigest()
def idle_lock():
    if not present(lock):
        return True
    owner, _, pid = os.readlink(lock).rpartition('-')
    return owner == os.uname().nodename and gone(pid)
def rows(table):
    try:
        lines = (proc / 'net' / table).read_text().splitlines()
    except FileNotFoundError:
        if table == 'tcp6':
            return []
        raise
    if not lines or ('Path' if table == 'unix' else 'local_address') not in lines[0]:
        raise ValueError()
    return lines[1:]
def idle():
    if not stopped('agent-browser'):
        return False
    if os.geteuid() != 0 or not (proc / '1/comm').read_text().strip():
        raise ValueError()
    for entry in proc.iterdir():
        if not entry.name.isdecimal():
            continue
        try:
            name = (entry / 'comm').read_text().strip().lower()
            args = (entry / 'cmdline').read_bytes().split(b'\0')
        except FileNotFoundError:
            if gone(entry.name):
                continue
            raise
        if name.startswith(('chrome', 'chromium', 'agent-browser')) or any(
            arg.removeprefix(b'--user-data-dir=') == os.fsencode(profile) for arg in args):
            return False
    for table in ('tcp', 'tcp6'):
        for row in rows(table):
            if int(row.split()[1].split(':')[-1], 16) == 9222:
                return False
    if profile.resolve() != profile or not idle_lock():
        return False
    sock = profile / 'SingletonSocket'
    if present(sock):
        target = os.readlink(sock)
        if not os.path.isabs(target) or any(target in line for line in rows('unix')):
            return False
    return True
`;

// The second guest invocation checks again immediately before any change.
// Only the verified dead owner's lock is removed. Chromium owns its remaining
// profile files, and a live display and the programs on it stay untouched.
const browserStart = String.raw`
def launch(name):
    subprocess.run(sv + ['start', name], check=True, timeout=10, capture_output=True)
def start():
    if not idle() or snapshot() != expected:
        return
    original = identity(lock)
    display = status('tigervnc')
    if display in ('STOPPED', 'EXITED', 'FATAL'):
        for entry in proc.iterdir():
            if entry.name.isdecimal() and (entry / 'comm').read_text().strip().lower().startswith(('xvnc', 'xtigervnc', 'xvfb', 'xorg', 'xwayland')):
                return
        if any('/tmp/.X11-unix/' in line for line in rows('unix')):
            return
        if present(xlock):
            if not stat.S_ISREG(xlock.lstat().st_mode) or not gone(xlock.read_text().strip()):
                return
            if snapshot() != expected or not stopped('tigervnc'):
                return
            if present(xsock):
                if not stat.S_ISSOCK(xsock.lstat().st_mode):
                    return
                xsock.unlink()
            xlock.unlink()
        elif present(xsock):
            return
        if not stopped('tigervnc'):
            return
        launch('tigervnc')
        for _ in range(20):
            if status('tigervnc') == 'RUNNING' and any(str(xsock) in line for line in rows('unix')):
                break
            time.sleep(0.2)
        else:
            return
        for name in ('openbox', 'autocutsel-clipboard', 'autocutsel-primary'):
            if stopped(name):
                launch(name)
    elif display != 'RUNNING':
        return
    if not idle() or identity(lock) != original:
        return
    if original is not None:
        if not idle_lock() or identity(lock) != original:
            return
        lock.unlink()
    if stopped('agent-browser'):
        launch('agent-browser')
        print('started')
start()
`;

export async function recoverBrowser(backend, current = () => true) {
  const run = body => backend.rootShell(`python3 -I -B - <<'DOT_BROWSER'\n${browserCheck}${body}\nDOT_BROWSER`, { timeout: 45_000 });
  try {
    if (!current()) return false;
    const result = await run("print('stopped:' + snapshot() if idle() else 'occupied')");
    const ticket = /^stopped:([a-f0-9]{64})$/.exec(result);
    if (!ticket || !current()) return false;
    return await run(`expected='${ticket[1]}'\n${browserStart}`) === 'started';
  } catch { return false; }
}

/** Phase 2 (browser / live view): the image's web services answer; repairs common failures. */
export async function ensureServices(config, computer, logger, current = () => true) {
  const base = computer.baseUrl;
  const auth = computer.authHeaders();
  const waitHealthy = (ms) => waitFor(`${base}/v1/sandbox`, ms, auth, current);
  if (!(await waitHealthy(config.readyTimeoutMs))) {
    if (!current()) return false;
    // Hosts without IPv6 make AIO's nginx fail on "listen [::]"; drop those lines and retry once.
    logger.warn('VM services not healthy yet; retrying nginx without IPv6 listeners');
    await computer.backend.rootShell('for f in $(grep -rln "listen \\[::\\]" /opt/gem /etc/nginx 2>/dev/null); do sed -i "/listen \\[::\\]/d" $f; done; supervisorctl -c /opt/gem/supervisord.conf restart nginx').catch(() => {});
    if (!(await waitHealthy(60_000))) throw new Error(`dsh-computer: VM services did not become healthy on ${base}`);
  }
  if (!current()) return false;
  // The image's nginx has a second server on the same port, `Host: <port>-anything`, that relays to
  // any loopback port in the VM (NapCat, the browser's CDP on 9222, …) and never asks for the key.
  // Nothing in dsh-dot uses it (NapCat is reached over an exec tunnel): turn it into a 404. run.sh
  // may rewrite the file from its template on every service start, so this runs after every start.
  await computer.backend.rootShell([
    'f=/opt/gem/nginx-server-port-proxy.conf',
    'if [ -f "$f" ] && ! grep -q "dsh-dot" "$f"; then',
    `  printf '%s\\n' '# dsh-dot: the per-port relay (Host: <port>-x) bypassed the gateway key; it is closed here.' 'server {' '    listen 0.0.0.0:8080;' '    server_name ~^(?<port>\\d+)-(.+)$;' '    return 404;' '}' > "$f"`,
    '  nginx -t -c /opt/gem/nginx.conf >/dev/null 2>&1 && (nginx -s reload || supervisorctl -c /opt/gem/supervisord.conf restart nginx) || echo "nginx config test failed"',
    'fi',
  ].join('\n')).then((out) => { if (String(out).includes('failed')) logger.warn('could not close the gateway port relay: nginx rejected the patched config'); }, (err) => logger.warn(`could not close the gateway port relay: ${err.message}`));
  if (!current()) return false;
  const relay = { host: '9222-x' };
  const portRelayOpen = (await probe(`${base}/v1/sandbox`, relay)) !== 404 && current()
    && (await probe(`${base}/`, relay)) !== 404;
  if (!current()) return false;
  if (portRelayOpen) logger.error('the gateway still relays Host: <port>-x to VM ports without the key');

  // The gateway must refuse callers without the key; an open gateway means the VM's services were
  // started without it (an older dsh-dot) — restart them with the key before anything else uses them.
  let gatewayOpen = (await probe(`${base}/v1/sandbox`)) === 200;
  if (!current()) return false;
  if (gatewayOpen) {
    logger.warn('VM gateway answers without the key; restarting its services with SANDBOX_API_KEY');
    await computer.backend.restartServices?.(waitHealthy).catch((err) => logger.warn(`restarting VM services failed: ${err.message}`));
    if (!current()) return false;
    gatewayOpen = (await probe(`${base}/v1/sandbox`)) === 200;
    if (!current()) return false;
    if (gatewayOpen) logger.error('VM gateway still open without the key — this image ignores SANDBOX_API_KEY; the port is reachable by every local process');
  }
  Object.assign(computer, { gatewayOpen, portRelayOpen });
  // No web service is declared ready while the gateway is unprotected: the browser tools, the live
  // view and her QQ all stand behind it, and "ready" would mean exposing them to every local process.
  if (computer.gatewayOpen || computer.portRelayOpen) {
    computer.unsafe = computer.gatewayOpen ? 'the VM gateway accepts requests without the key' : 'the VM gateway still relays Host: <port>-x to VM ports without the key';
    throw new Error(`dsh-computer: ${computer.unsafe} — web services stay off (shell only) until the image honours SANDBOX_API_KEY / the relay is closed; see docs/computer.md 网关密钥`);
  }
  computer.unsafe = undefined;
  // A busy browser or a broken proxy may still offer the image's second
  // discovery route. Keep the safe gateway up even if neither route answers.
  const available = async ms => {
    if (await waitFor(`${base}/cdp/json/version`, ms, auth, current)) return true;
    return current() && cdpEndpoint({ base, headers: auth }).then(() => true, () => false);
  };
  if (await available(20_000)) return true;
  if (!current()) return false;
  if (await recoverBrowser(computer.backend, current) && current() && await available(30_000)) return true;
  logger.warn('browser still not reachable; shell tools work, browser tools may fail');
  return false;
}

export function apply(ctx, config = {}, deps = {}) {
  const logger = withFileLog(ctx.logger('dsh-computer'), logFile());
  // The gateway port is fixed by the patch (DSH_COMPUTER_PORT): the UI relay and the gate read the same value.
  const { port: _port, ...user } = sectionOf('computer', (m) => logger.warn(m));
  const cfg = { ...defaults, ...readSettingsFile(), ...setValues(config, { dropEmptyArrays: true }), ...user };
  const apiKey = computerApiKey(cfg.apiKey);
  const backend = deps.backend ?? pickBackend({ ...cfg, apiKey }, logger);
  const base = `http://127.0.0.1:${cfg.port}`;
  // Folders actually bound into the VM: what earlier runs recorded, plus the configured defaults.
  const state = readState();
  const recorded = state.mounts || [];
  // Explicitly configured folders are honored as given. Without autoShare nothing else is shared: a recorded folder
  // that is not configured must be unbound before the computer is usable.
  const configured = new Set(resolveMounts(cfg));
  const allowed = m => !cfg.autoShare ? configured.has(m) : (cfg.mounts?.length && configured.has(m)) || shareable(m);
  const desired = (bound) => [...new Set([...bound, ...configured])].filter(allowed);
  const computer = {
    backend,
    container: cfg.name,
    user: cfg.user,
    mounts: desired(recorded),
    lockFile: lockFile(),
    port: cfg.port,
    baseUrl: base,
    // The desktop is watched through dsh's web server (behind dsh's login), never through the port.
    liveViewUrl: undefined, // filled when the relay mounts: <dsh origin>/dsh-dot/computer/…
    publicLiveViewUrl: publicUrlOf(cfg.publicUrl, LIVE_VIEW_PAGE),
    cdpUrl: `${base}/cdp`,
    /** Headers that authenticate against the gateway (for in-process callers only). */
    authHeaders: () => keyHeaders(apiKey),
    keyHeader: KEY_HEADER,
    isReady: false,
    browserReady: false,
  };
  let off = cfg.power === false;
  computer.audit = createAudit(auditFile());

  // Status for other plugins (dot, IM bridges): one snapshot shape plus change notifications.
  const listeners = new Set();
  computer.status = () => ({
    stage: !off && !computer.isReady && !computer.error ? computer.stage || 'starting' : undefined, // downloading | installing | starting, while not up
    state: off ? 'off' : computer.error ? 'error' : computer.remounting ? 'remounting' : !computer.isReady ? 'starting' : computer.servicesReady ? 'ready' : computer.unsafe ? 'unsafe' : 'shell-only',
    browserReady: !!(computer.servicesReady && computer.browserReady && !off && !computer.remounting),
    backend: backend.kind,
    liveViewUrl: computer.liveViewUrl,
    publicLiveViewUrl: computer.publicLiveViewUrl,
    gatewayOpen: computer.gatewayOpen,
    portRelayOpen: computer.portRelayOpen,
    unsafe: computer.unsafe,
    mounts: [...computer.mounts],
    error: (computer.error || computer.servicesError)?.message,
  });
  /** For the check (doctor.js): what is configured, and whether a computer was ever created on this host. */
  computer.doctorInfo = () => ({ installed: computer.isReady || 'mounts' in state, running: Boolean(computer.isReady), memory: cfg.memory, rootDisk: cfg.rootDisk, image: cfg.image, backend: backend.kind, ...(backend.kind === 'microsandbox' && settingPath(cfg.home) ? { home: backend.home } : {}) });
  computer.setStage = (stage) => { computer.stage = stage; changed(); };
  computer.onStatus = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
  let lastState;
  const changed = () => {
    const snap = computer.status();
    const key = `${snap.state}:${snap.stage ?? ''}:${snap.browserReady}`;
    if (key === lastState) return;
    lastState = key;
    computer.audit({ kind: 'status', state: snap.state, browserReady: snap.browserReady, error: snap.error });
    for (const fn of listeners) { try { fn(snap); } catch {} }
  };
  computer.notifyStatus = changed;

  let serviceGeneration = 0;
  function invalidateServices() {
    serviceGeneration++;
    computer.servicesReady = computer.browserReady = false;
    computer.servicesError = undefined;
  }
  async function refreshServices() {
    const generation = ++serviceGeneration;
    const current = () => generation === serviceGeneration && !off && !computer.remounting;
    try {
      const reachable = await ensureServices(cfg, computer, logger, current);
      if (!current()) return;
      computer.servicesReady = true;
      computer.browserReady = reachable;
      computer.servicesError = undefined;
      logger.info(`computer ready — live view: ${computer.liveViewUrl}`);
    } catch (err) {
      if (!current()) return;
      computer.servicesReady = computer.browserReady = false;
      computer.servicesError = err;
      logger.warn(err.message);
    }
    changed();
  }

  // `ready` settles once per boot: switching the computer on again makes a new one.
  let markReady;
  const newReady = () => { computer.ready = new Promise((r) => (markReady = r)); };
  newReady();
  try { rmSync(computer.lockFile, { force: true }); } catch {}

  /** Covered by an existing shared folder? */
  computer.isShared = (dir) => computer.mounts.some((m) => inside(m, dir));

  function remount(mounts, previous) {
    if (!backend.remount) throw new Error(`${backend.kind} 不支持修改已有虚拟机的共享目录`);
    return backend.remount({ mounts, previous, port: cfg.port, waitHealthy: waitForGateway(computer) });
  }

  let pending = null, inFlight = 0;
  /**
   * Share `dir` with the VM (backend permitting). Creates the remount lock synchronously, so any
   * command spawned right after waits for the swap; resolves when the VM is back.
   */
  computer.ensureShared = (dir) => {
    if (off || !computer.isReady || !cfg.autoShare || computer.isShared(dir) || !shareable(dir) || !backend.remount || computer.error) return null;
    const previous = [...computer.mounts];
    const next = [...previous.filter((m) => !inside(dir, m)), dir]; // a parent replaces its children
    computer.mounts = next; // later spawns map paths as shared; they wait on the lock meanwhile
    // One lock for however many shares are in line: it goes, and the computer counts as up, only when the last is done
    // (each one used to clear it on its own, while the next still needed it).
    inFlight++;
    invalidateServices();
    try { writeFileSync(computer.lockFile, String(process.pid)); } catch {}
    computer.remounting = true; changed();
    const run = (pending || computer.ready).then(() => remount(next, previous));
    pending = run.then(
      () => { writeState({ mounts: computer.mounts }); logger.info(`shared with the computer: ${dir}`); computer.audit({ kind: 'mount', action: 'share', dir, mounts: computer.mounts }); },
      // Only this folder is taken back: one shared after it, in line behind, stays.
      (err) => { computer.mounts = computer.mounts.filter((m) => m !== dir); writeState({ mounts: computer.mounts }); logger.error(`could not share ${dir}: ${err.message}`); computer.audit({ kind: 'mount', action: 'share-failed', dir, error: err.message }); },
    ).finally(() => {
      if (--inFlight > 0) return;
      try { rmSync(computer.lockFile, { force: true }); } catch {}
      computer.remounting = false; changed();
      if (!off && computer.isReady) void refreshServices();
    });
    return pending;
  };

  ctx.provide('dshComputer', computer);
  logger.info(`backend: ${backend.kind} (${backend.bin})${backend.home ? `; data in ${backend.home}` : ''}; shared folders: ${computer.mounts.join(', ')}`);

  // The live view: dsh's web server + dsh's login in front, the gateway key behind.
  ctx.inject?.(['webServer', 'connection'], (c) => c.effect(() => {
    const view = mountComputerView({ webServer: c.webServer, connection: c.connection, gateway: { host: '127.0.0.1', port: cfg.port }, key: () => apiKey, status: () => computer.status(), origin: () => c.webServer.getOrigin(), logger });
    computer.liveViewUrl = localUrl(c.webServer, LIVE_VIEW_PAGE) || LIVE_VIEW_PAGE;
    changed();
    return () => { view.close(); computer.liveViewUrl = undefined; };
  }));

  // Her browser: the Chromium in the VM, driven over its DevTools endpoint behind the gateway key (browser-cdp.js), as
  // three tools (browser.js). Connected on first use, and again after the computer comes back.
  const browserReady = () => (off ? '电脑关着（他关的）。不用等，也别自己去开；要用就请他在左侧栏 dot 页面打开，或发 /computer on'
    : computer.servicesReady ? '' : `电脑的浏览器还没好（${computer.stage ?? (computer.error || computer.servicesError ? 'error' : 'starting')}），不用等它，先直接回话`);
  // Explicit reads/opens still probe the browser. Only this generation's
  // connection may update its availability, including a later disconnect.
  const onConnection = () => {
    const generation = serviceGeneration;
    return reachable => {
      if (generation !== serviceGeneration || !computer.servicesReady || off || computer.remounting) return;
      computer.browserReady = reachable;
      changed();
    };
  };
  const browser = deps.browser ?? createCdpBrowser({
    endpoint: () => cdpEndpoint({ base, headers: computer.authHeaders() }), ready: browserReady, onConnection, logger,
  });
  const tools = createBrowserTools({ backend: browser, audit: (e) => computer.audit(e), secret: (app) => { const a = ctx.get('dshPhone')?.accounts; if (!a) throw new Error('her accounts are with her phone, which is not loaded'); return a.secret(app); } });
  computer.browser = tools;
  ctx.effect?.(() => () => { void browser.disconnect?.(); }, 'dsh-dot/computer: browser connection');
  // What each call lands on, for whoever holds calls back before they run (src/lands.js): the browser's from the page,
  // the shell's its command and the folder it runs in.
  ctx.effect?.(() => {
    const offs = COMPUTER_TOOLS.map((n) => registerLands(n, (input, session) => tools.lands(n, input, session)));
    offs.push(registerLands('bash', async (a) => bashLands(a)));
    // What comes with the shell in the hands' preset and only reads or waits or stops: its jobs. They land nowhere.
    for (const n of ['job_output', 'job_list', 'job_kill']) offs.push(registerLands(n, async () => null));
    return () => { for (const f of offs) f(); };
  }, 'dsh-dot/computer: what its calls land on');
  // Where the pictures her look tools make are kept (src/pictures.js): in her computer, the newest PICTURES_KEPT.
  ctx.effect?.(() => registerKeeper((pic) => {
    if (off) throw new Error('电脑关着');
    if (!computer.isReady) throw new Error(`电脑还没好（${computer.stage ?? (computer.error ? 'error' : 'starting')}）`);
    return keepPictureIn(computer, pic, { warn: (m) => logger.warn(`picture cleanup: ${m}`) });
  }), 'dsh-dot/computer: where pictures are kept');
  registerVisualTools(ctx, {
    toolDefs, tools, said, logger, audit: entry => computer.audit(entry), device: 'browser', plugin: 'computer',
  });
  // One boot at a time, numbered: a boot that is overtaken by the power switch must not mark the
  // computer ready (or leave it running) after it was switched off.
  let bootNo = 0;
  const boot = async () => {
    const mine = ++bootNo;
    const stale = () => off || mine !== bootNo;
    try {
      const result = await ensureShell(cfg, computer, logger);
      if (stale()) { if (off) await backend.stop?.().catch(() => {}); return; }
      // An existing VM is bound to what it was bound to before, not to this run's defaults:
      // backends that know the real bindings report them; otherwise trust the recorded state.
      const bound = result?.mounts ?? readState().mounts ?? recorded;
      if (!result?.fresh) computer.mounts = backend.remount ? desired(bound) : bound.filter(allowed);
      const disallowedBound = result?.fresh ? [] : bound.filter((m) => !allowed(m));
      const missing = result?.fresh ? [] : computer.mounts.filter((m) => !bound.includes(m));
      if (disallowedBound.length || missing.length) {
        if (disallowedBound.length) logger.warn(`unsharing folder(s) that may not be shared: ${disallowedBound.join(', ')}`);
        if (missing.length) logger.info(`sharing folder(s) not yet bound to the existing computer: ${missing.join(', ')}`);
        // Hold every command (incl. the host-side readiness probe) until the VM is back.
        try { writeFileSync(computer.lockFile, String(process.pid)); } catch {}
        try {
          await remount(computer.mounts, bound);
          logger.info(`now shared: ${computer.mounts.join(', ')}`);
          computer.audit({ kind: 'mount', action: 'rebind', unshared: disallowedBound, shared: missing, mounts: computer.mounts });
        } catch (err) {
          // Keep the real bindings for the next boot, never as permission to use them.
          computer.mounts = bound.filter(allowed);
          if (disallowedBound.length) {
            writeState({ mounts: bound });
            throw new Error(`撤销目录共享失败（${err.message}）。虚拟机可能仍能访问旧目录，已禁用电脑工具。请先用 /computer off 关机，检查共享挂载后用 /computer on 重试。`);
          }
          logger.error(`could not rebind folders: ${err.message}`);
        } finally { try { rmSync(computer.lockFile, { force: true }); } catch {} }
        if (stale()) return;
      }
      writeState({ mounts: computer.mounts });
      computer.isReady = true; markReady(true); changed();
      logger.info('computer shell ready');
      if (!stale() && !computer.remounting) await refreshServices();
    } catch (err) {
      if (stale()) return;
      computer.error = err; markReady(false); logger.error(err.message); changed();
    }
  };

  /**
   * The power switch. Off: her computer is shut down (its disk, logins and installed software stay)
   * and commands are refused with that reason; on: it boots like at startup. The choice is written
   * to dsh-dot.json, so it holds across dsh restarts.
   */
  computer.power = async (on) => {
    on = Boolean(on);
    writeSections({ computer: { power: on ? null : false } });
    if (on === !off) return computer.status();
    off = !on;
    computer.audit({ kind: 'power', on });
    if (on) {
      computer.error = undefined; computer.servicesError = undefined; computer.stage = undefined;
      newReady(); changed(); logger.info('computer switched on');
      void boot();
      return computer.status();
    }
    invalidateServices();
    computer.isReady = false; computer.error = undefined;
    markReady(false);
    await browser.disconnect?.();
    changed(); logger.info('computer switched off');
    await (pending ?? Promise.resolve()).catch(() => {}); // a remount in flight finishes first: stopping mid-swap could lose the disk
    await backend.stop?.().catch((err) => logger.warn(`stopping the computer failed: ${err.message}`));
    return computer.status();
  };

  ctx.inject?.(['commands'], (scope) => {
    scope.effect(() => scope.commands.register({
      name: 'computer',
      description: 'her computer: status; "on" / "off" is the power switch (off shuts it down and keeps it down across dsh restarts; nothing on its disk is lost)',
      input: { hint: '[on | off]' },
      handler: async ({ rawInput }) => {
        const arg = String(rawInput ?? '').trim();
        try { if (arg === 'on' || arg === 'off') await computer.power(arg === 'on'); } catch (err) { return { kind: 'success', text: `computer: ${err.message}` }; }
        const s = computer.status();
        return { kind: 'success', text: `computer: ${s.state}${s.stage ? ` (${s.stage})` : ''}${s.error ? ` — ${s.error}` : ''}${s.state === 'off' ? ' — /computer on to switch it on' : ''}` };
      },
    }), 'dsh-dot/computer: /computer command');
  });

  if (off) { logger.info('computer is switched off (/computer on, or the dot page, to switch it on)'); changed(); } else void boot();
}
