// One settings file for every component: $DSH_HOME/dsh-dot.json (default ~/.dsh/dsh-dot.json).
// It lives outside the plugin package, so upgrades never touch it, and the desktop app (which has no
// shell environment) can still be configured. Each component reads its own section:
//   { "phone": { "dataGb": 32 }, "computer": { "rootDisk": "32G" }, "dot": { "herEffort": "low" } }
// Order, weakest first: component defaults → the component's older file (dsh-phone.json …) →
// the bundled cordis.patch.yml → this file. Values set by commands (/phone size, /qq owner …)
// are applied by each component on top. Read once at startup: restart dsh after editing.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { writeJson } from './fsstore.js';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const dshHome = () => process.env.DSH_HOME || join(homedir(), '.dsh');
/** A folder as typed in a setting: `~` is the home folder, the rest as the OS reads it (D:\x and D:/x alike on Windows; as `mounts` is read); '' stays ''. */
export const settingPath = (p) => { const s = String(p ?? '').trim(); return s ? resolve(s.replace(/^~(?=$|[\\/])/, homedir())) : ''; };
export const settingsPath = () => join(dshHome(), 'dsh-dot.json');

// The legacy per-component files live beside the shared settings. Resolve
// their paths on use, since a host may switch homes after importing a plugin.
export function componentFiles(name) {
  const file = suffix => () => join(dshHome(), `dsh-${name}${suffix}`);
  const settingsFile = file('.json');
  function readSettingsFile() {
    try { return JSON.parse(readFileSync(settingsFile(), 'utf8')); } catch { return {}; }
  }
  function writeSettings(patch) {
    const next = { ...readSettingsFile(), ...patch };
    const path = settingsFile();
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(next, null, 2), { mode: 0o600 });
    try { chmodSync(path, 0o600); } catch {} // Includes the OneBot token.
    return next;
  }
  return { settingsFile, readSettingsFile, writeSettings, auditFile: file('-audit.jsonl'), logFile: file('.log') };
}

/** The whole file, or {} when it is missing. A broken file is reported once per read through `warn`. */
export function readAll(warn) {
  const file = settingsPath();
  if (!existsSync(file)) return {};
  try {
    const all = JSON.parse(readFileSync(file, 'utf8'));
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch (err) {
    warn?.(`${file} ignored: ${err.message}`);
    return {};
  }
}

/** One component's section. Keys starting with '_' (comments) are dropped. */
export function sectionOf(name, warn) {
  const s = readAll(warn)[name];
  if (!s || typeof s !== 'object' || Array.isArray(s)) return {};
  return Object.fromEntries(Object.entries(s).filter(([k, v]) => !k.startsWith('_') && v !== undefined));
}

/** Patch config without the values that mean "not set" (undefined, '', and optionally []). */
export const setValues = (config = {}, { dropEmptyArrays = false, keepEmpty = [] } = {}) =>
  Object.fromEntries(Object.entries(config).filter(([k, v]) =>
    v !== undefined && (v !== '' || keepEmpty.includes(k)) && !(dropEmptyArrays && Array.isArray(v) && !v.length)));

/** The file's parse error, or '' when it is missing or valid: shown on /phone and the dot page. */
export function fileError() {
  const file = settingsPath();
  if (!existsSync(file)) return '';
  try { const all = JSON.parse(readFileSync(file, 'utf8')); return all && typeof all === 'object' && !Array.isArray(all) ? '' : 'not a JSON object'; } catch (err) { return err.message; }
}

/**
 * Merge values into sections and write the file atomically. `patch`: { section: { key: value } };
 * a value of null removes the key (back to the default). Comments ('_' keys) and unknown keys stay.
 * A broken file is not overwritten unless `overwriteBroken` (then it is kept as dsh-dot.json.broken-<time>).
 */
export function writeSections(patch, { overwriteBroken = false } = {}) {
  const file = settingsPath();
  let all = {};
  if (existsSync(file)) {
    const err = fileError();
    if (err && !overwriteBroken) throw new Error(`${file} is not valid JSON (${err}); fix it or overwrite it`);
    if (err) copyFileSync(file, `${file}.broken-${Date.now()}`);
    else all = JSON.parse(readFileSync(file, 'utf8'));
  }
  for (const [section, values] of Object.entries(patch)) {
    const cur = all[section] && typeof all[section] === 'object' && !Array.isArray(all[section]) ? { ...all[section] } : {};
    for (const [k, v] of Object.entries(values)) { if (v === null) delete cur[k]; else cur[k] = v; }
    if (Object.keys(cur).length) all[section] = cur; else delete all[section];
  }
  writeJson(file, all);
  return all;
}
