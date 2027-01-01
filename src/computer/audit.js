// dsh-computer/audit: append-only JSONL record of what the agent did on its computer — every
// process started in the VM, every VM tool call and its result, approvals asked, folder changes.
// One file per DSH_HOME; rotated to `.1` past 10 MB. Never throws into the caller.
import { appendFileSync, rmSync, renameSync, statSync } from 'node:fs';
import { head } from '../cut.js';

const MAX_BYTES = 10 * 1024 * 1024;

/** Cut long values so one entry stays readable. */
export function clip(value, max = 500) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return text.length > max ? `${head(text, max)}…(+${text.length - max})` : text;
}

/**
 * @param {string} file - absolute path of the audit log.
 * @returns {(entry: object) => void} writer that stamps `ts` and appends one line.
 */
export function createAudit(file) {
  let checked = 0;
  return (entry) => {
    try {
      // Size checks are cheap but not free; look every 200 entries.
      if (++checked % 200 === 1) {
        try { if (statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`); } catch {}
      }
      appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
    } catch {}
  };
}

/** Mirror host output to the component log, rotating on startup. */
export function withFileLog(logger, file) {
  try { if (statSync(file).size > 1_000_000) rmSync(file, { force: true }); } catch {}
  const write = (level, args) => {
    try { appendFileSync(file, `${new Date().toISOString()} ${level} ${args.map((a) => (a instanceof Error ? a.message : String(a))).join(' ')}\n`); } catch {}
  };
  const wrapped = Object.create(logger);
  for (const level of ['debug', 'info', 'warn', 'error']) {
    wrapped[level] = (...args) => { write(level, args); return logger[level]?.(...args); };
  }
  return wrapped;
}
