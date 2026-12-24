import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { AcmError, isId, requireThat } from './config.mjs';

const selector = 'ACM_ENVS';
export const envKey = name => process.platform === 'win32' ? name.toUpperCase() : name;

function findDotenv(cwd) {
  for (let directory = cwd;; directory = path.dirname(directory)) {
    const file = path.join(directory, '.env');
    if (fs.lstatSync(file, { throwIfNoEntry: false })) return file;
    if (directory === path.dirname(directory) || fs.lstatSync(path.join(directory, '.git'), { throwIfNoEntry: false })) return null;
  }
}

function readDotenv(file) {
  try {
    // Open nonblocking so an unexpected pipe or special file cannot hang startup.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error();
      const content = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fd));
      if (content.includes('\0')) throw new Error();
      return Object.entries(parseEnv(content));
    } finally { fs.closeSync(fd); }
  } catch {
    throw new AcmError('DOTENV', 'Could not read the selected .env as a UTF-8 dotenv file.');
  }
}

export function projectLaunchSelection(cli, cwd = process.cwd(), ambient = process.env) {
  const dotenvPath = findDotenv(cwd);
  const entries = dotenvPath ? readDotenv(dotenvPath) : [];
  const local = entries.findLast(([name]) => envKey(name) === selector)?.[1];
  const inherited = Object.entries(ambient).find(([name]) => envKey(name) === selector)?.[1];
  const source = cli ? 'cli' : local !== undefined ? 'dotenv' : 'process';
  const raw = cli ?? [(local ?? inherited ?? '').trim()].filter(Boolean);
  const names = raw.flatMap(value => value.split(',').map(name => name.trim()));
  requireThat(names.every(isId), 'Invalid ACM env name in the launch selection.', 'ACM_PROFILE_SOURCE');
  return { names, dotenvPath, source, variables: entries.filter(([name]) => envKey(name) !== selector) };
}

// Native plans also expose discovery paths. Scrub configured roots from those
// paths and diagnostics without removing the variable names or unrelated findings.
export function launchPathRedactor(variables) {
  const roots = /^(?:HOME|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ProgramFiles|CODEX_HOME|PI_CODING_AGENT_DIR|PI_MANAGED_INSTALL_ROOT|CLAUDE_CONFIG_DIR|DSH_HOME)$/i;
  const paths = new Map();
  for (const [name, value] of variables) {
    if (!roots.test(name) || typeof value !== 'string' || !value) continue;
    const resolved = path.resolve(value);
    for (const directory of [value, resolved]) {
      if (path.isAbsolute(directory) && directory !== path.parse(directory).root) paths.set(directory, name);
    }
  }
  const replacements = [...paths].sort(([left], [right]) => right.length - left.length);
  return value => typeof value === 'string' ? replacements.reduce((text, [directory, name]) =>
    text.replaceAll(directory, () => `\${${name}}`), value) : value;
}
