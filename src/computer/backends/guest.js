// Both backends run the same guest image, including its gateway and workspace.
export function envFlags(env) {
  const flags = [];
  for (const [k, v] of Object.entries(env || {})) if (typeof v === 'string') flags.push('-e', `${k}=${v}`);
  return flags;
}

export function serviceFlags({ apiKey, slim }) {
  const flags = apiKey ? ['-e', `SANDBOX_API_KEY=${apiKey}`] : [];
  if (slim) {
    for (const service of ['JUPYTER', 'CODE_SERVER', 'NODEJS_REPL']) flags.push('-e', `DISABLE_${service}=true`);
  }
  return flags;
}

// The host must block synchronously while a remount is in progress. Only the
// backend's fixed CLI syntax is interpolated. Executable, user, VM and lock path
// stay positional arguments, as does the command that follows the probe.
export function waitPrefix(bin, user, name, lockFile, microsandbox = false) {
  const probe = microsandbox ? '--no-tty --no-stdin "$3" -- true' : '"$3" true';
  const script = `i=0; until [ ! -e "$4" ] && "$1" exec -u "$2" ${probe} </dev/null >/dev/null 2>&1; do i=$((i+1)); [ $i -gt 900 ] && { echo "dsh-computer: VM not ready" >&2; exit 125; }; sleep 1; done; shift 4; exec "$@"`;
  return ['/bin/sh', '-c', script, 'dsh-computer-wait', bin, user, name, lockFile];
}
