import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import { AcmError, isId, requireThat } from './config.mjs';

const selector = 'ACM_ENVS';
export const envKey = name => process.platform === 'win32' ? name.toUpperCase() : name;

function dotenvLocation(cwd) {
  let withinWorktree = true;
  let target = path.join(cwd, '.env');
  for (let directory = cwd;; directory = path.dirname(directory)) {
    const file = path.join(directory, '.env');
    if (fs.lstatSync(file, { throwIfNoEntry: false })) {
      return { file, selectorOnly: !withinWorktree, target: withinWorktree ? file : target };
    }
    if (withinWorktree && fs.lstatSync(path.join(directory, '.git'), { throwIfNoEntry: false })) {
      withinWorktree = false;
      target = file;
    }
    if (directory === path.dirname(directory)) return { target };
  }
}

function readDotenvText(file) {
  try {
    // Open nonblocking so an unexpected pipe or special file cannot hang startup.
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
    try {
      if (!fs.fstatSync(fd).isFile()) throw new Error();
      const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(fs.readFileSync(fd));
      if (content.includes('\0')) throw new Error();
      return content;
    } finally { fs.closeSync(fd); }
  } catch {
    throw new AcmError('DOTENV', 'Could not read the selected .env as a UTF-8 dotenv file.');
  }
}

const readDotenv = file => Object.entries(parseEnv(readDotenvText(file).replace(/^\uFEFF/, '')));
const dotenvSelector = entries => entries.findLast(([key]) => envKey(key) === selector);

export function writeProjectSelection(name, cwd = process.cwd()) {
  const { file, target } = dotenvLocation(cwd);
  const existing = file === target;
  const destination = existing ? fs.realpathSync(target) : target;
  const original = existing ? readDotenvText(destination) : '';
  const entries = text => Object.entries(parseEnv(text.replace(/^\uFEFF/, '')));
  const before = entries(original);
  const [key = selector, value] = dotenvSelector(before) ?? [];
  if (value === name) return { path: target, env: name, status: 'unchanged' };

  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  const assignment = `${key}=${name}`;
  // Replace a plain final selector when possible. For other formats, append
  // a selector so comments and unrelated assignments retain their bytes.
  const finalLine = new RegExp(`(^|\\n)${key}=[a-z0-9,-]*(?:\\r?\\n)?$`);
  const updated = original.replace(finalLine, (_, start) => start + assignment + newline);
  const next = dotenvSelector(entries(updated))?.[1] === name ? updated :
    original + (original && !original.endsWith('\n') ? newline : '') + assignment + newline;
  const after = entries(next);
  const variables = rows => rows.filter(([entry]) => envKey(entry) !== selector);
  requireThat(dotenvSelector(after)?.[1] === name && JSON.stringify(variables(before)) === JSON.stringify(variables(after)),
    'Could not update ACM_ENVS in the selected .env.', 'DOTENV');

  const scratch = fs.mkdtempSync(path.join(path.dirname(destination), '.acm-use-'));
  try {
    const staged = path.join(scratch, '.env');
    fs.writeFileSync(staged, next, { mode: 0o600 });
    if (existing) {
      fs.chmodSync(staged, fs.statSync(destination).mode & 0o777);
      fs.renameSync(staged, destination);
    } else fs.linkSync(staged, destination);
  } finally { fs.rmSync(scratch, { recursive: true, force: true }); }
  return { path: target, env: name, status: existing ? 'updated' : 'created' };
}

export function dotenvReferences(name, cwd, home) {
  const candidates = new Set();
  let project;
  for (let directory = cwd;; directory = path.dirname(directory)) {
    candidates.add(path.join(directory, '.env'));
    if (!project && fs.existsSync(path.join(directory, '.git'))) project = directory;
    if (directory === path.dirname(directory)) break;
  }
  project ??= cwd;
  const homeFromProject = path.relative(project, home);
  if (project !== path.parse(project).root && (path.isAbsolute(homeFromProject) || homeFromProject.split(path.sep)[0] === '..')) {
    const pending = [project];
    while (pending.length) {
      const directory = pending.pop();
      candidates.add(path.join(directory, '.env'));
      try {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
          pending.push(path.join(directory, entry.name));
        }
      } catch { /* Unreadable directories cannot provide a verified reference. */ }
    }
  }
  return [...candidates].sort().filter(file => {
    try {
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
      const selection = readDotenv(file).findLast(([key]) => envKey(key) === selector)?.[1];
      return selection?.split(',').some(item => item.trim() === name);
    } catch { return false; }
  });
}

export function projectLaunchSelection(cli, cwd = process.cwd(), ambient = process.env) {
  const match = dotenvLocation(cwd);
  const dotenvPath = match.file ?? null;
  const entries = dotenvPath ? readDotenv(dotenvPath) : [];
  const local = dotenvSelector(entries)?.[1];
  const inherited = Object.entries(ambient).find(([name]) => envKey(name) === selector)?.[1];
  const source = cli ? 'cli' : local !== undefined ? 'dotenv' : inherited !== undefined ? 'process' : null;
  const raw = cli ?? [(local ?? inherited ?? '').trim()].filter(Boolean);
  const names = raw.flatMap(value => value.split(',').map(name => name.trim()));
  requireThat(names.every(isId), 'Invalid ACM env name in the launch selection.', 'ACM_PROFILE_SOURCE');
  const variables = match.selectorOnly ? [] : entries.filter(([name]) => envKey(name) !== selector);
  return { names, dotenvPath, source, variables, launchVariables: source ? [...variables, [selector, names.join(',')]] : variables };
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
