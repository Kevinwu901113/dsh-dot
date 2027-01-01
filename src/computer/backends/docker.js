// Docker backend (fallback): the computer is a long-lived container. Used on Intel Macs or when
// DSH_COMPUTER_BACKEND=docker. Docker runs the image ENTRYPOINT itself.
import { envFlags, serviceFlags, waitPrefix } from './guest.js';
import { docker, dockerOk, resolveDockerBin } from '../docker.js';

export function createDockerBackend(config, logger) {
  const bin = resolveDockerBin();
  const name = config.name;
  const services = serviceFlags(config);
  async function create(mounts, port) {
    const args = [
      'run', '-d', '--name', name, '--hostname', name, '--restart', 'unless-stopped',
      '--shm-size', config.shmSize, '--security-opt', 'seccomp=unconfined',
      '-p', `127.0.0.1:${port}:8080`,
      '-v', `${config.homeVolume}:/home/gem`,
      '--label', 'dsh-computer=1', '--label', `dsh-computer.mounts=${JSON.stringify(mounts)}`,
      ...services,
    ];
    for (const m of mounts) args.push('-v', `${m}:${m}`);
    args.push(config.image);
    logger.info(`creating computer "${name}" (mounts: ${mounts.join(', ')})`);
    await docker(bin, args);
  }
  /** Does the running container carry the current gateway key? Env is fixed at `docker run`. */
  async function hasKey() {
    if (!config.apiKey) return true;
    const env = await docker(bin, ['inspect', '-f', '{{json .Config.Env}}', name]).catch(() => '[]');
    try { return JSON.parse(env).includes(`SANDBOX_API_KEY=${config.apiKey}`); } catch { return false; }
  }
  async function boundMounts(fallback = []) {
    const label = await docker(bin, ['inspect', '-f', '{{index .Config.Labels "dsh-computer.mounts"}}', name]).catch(() => '');
    try {
      const mounts = JSON.parse(label);
      if (Array.isArray(mounts)) return mounts;
    } catch { return []; }
    return fallback;
  }
  return {
    kind: 'docker',
    bin,
    name,
    toGuestPath: (p) => p,

    execArgv({ user, cwd, env, argv, tty }) {
      return [bin, 'exec', tty ? '-it' : '-i', '-u', user, '-w', cwd, ...envFlags(env), name, ...argv];
    },

    /** Host-shell prefix that blocks until the VM accepts commands as `user`, then execs the rest of argv. */
    waitPrefix(user, lockFile) {
      return waitPrefix(bin, user, name, lockFile);
    },

    // Docker cannot add a bind mount to an existing container without recreating it; not supported yet.
    remount: undefined,

    async rootShell(script, opts) {
      return docker(bin, ['exec', '-u', 'root', name, '/bin/bash', '-c', script], opts);
    },

    /** Shut the container down (the power switch). Its home volume stays; `ensure` starts it again. */
    async stop() {
      await docker(bin, ['stop', name], { timeout: 120_000 }).catch(() => {});
    },

    async ensure({ mounts, port }) {
      if (!(await dockerOk(bin, ['info', '--format', '{{.ServerVersion}}']))) {
        throw new Error(`dsh-computer: Docker is not running or not installed (looked for "${bin}"). Start Docker Desktop / OrbStack and restart dsh.`);
      }
      const state = await docker(bin, ['inspect', '-f', '{{.State.Status}}', name]).catch(() => 'missing');
      if (state === 'missing') {
        if (!(await dockerOk(bin, ['image', 'inspect', config.image]))) {
          logger.info(`pulling ${config.image} (first run only, a few GB)…`);
          await docker(bin, ['pull', config.image], { timeout: 60 * 60_000 });
        }
        await create(mounts, port);
        return { fresh: true };
      }
      // A container created without the key (older dsh-dot) answers to anyone: re-create it with the
      // key. Its home is a named volume and its folders are recorded in a label, so nothing is lost.
      if (!(await hasKey())) {
        const bound = await boundMounts(mounts);
        logger.warn(`computer "${name}" runs without a gateway key; re-creating it with one (home volume kept)`);
        await docker(bin, ['rm', '-f', name]);
        await create(bound, port);
        return { fresh: false, mounts: bound };
      }
      if (state !== 'running') {
        logger.info(`waking computer "${name}" (was ${state})`);
        await docker(bin, ['start', name]);
      }
      // Docker cannot add mounts later: report what this container was created with.
      return { fresh: false, mounts: await boundMounts() };
    },
  };
}
