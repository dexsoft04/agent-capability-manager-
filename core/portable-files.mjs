import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { AcmError, isId, isLocalPath, isRelative, requireThat } from './config.mjs';
import { skillSummary } from './skill-summary.mjs';
import { hookDefinition, hookFileLimit, hookMembers, isHookId } from './portable-hook.mjs';

export const maxFiles = 4096;
export const maxFile = 8 * 1024 * 1024;
export const maxBytes = 64 * 1024 * 1024;
export const fail = (ok, message, code = 'PORTABLE_PATH') => requireThat(ok, message, code);
export const stat = file => {
  try { return fs.lstatSync(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
};
const secure = info => process.platform === 'win32' ||
  (info.uid === process.getuid() || info.uid === 0) && (!(info.mode & 0o022) || info.uid === 0 && info.isDirectory() && info.mode & 0o1000);
const local = file => isLocalPath(file, process.platform);
const privateName = /^\.|^(?:auth(?:entication)?|credentials?|secrets?|tokens?|cookies?|memories|memory|sessions?|trust|device|id_(?:rsa|ed25519))(?:\.|$)|\.(?:key|pem|pfx|p12|kdbx|db|sqlite|log|pyc)$/i;
const privateText = /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:sk-(?:ant-|proj-)?[a-zA-Z0-9_-]{24,}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,}|AKIA[A-Z0-9]{16})\b|\b(?:api[-_]?key|access[-_]?token|password|client[-_]?secret)\s*[:=]\s*['"][A-Za-z0-9_./+-]{16,}/i;
export const safeMember = name => isRelative(name) && name.split('/').every(part => !privateName.test(part) &&
  !['node_modules', '__pycache__'].includes(part.toLowerCase()));
export const documentKinds = ['rules', 'instructions', 'workflows'];
export const definitionKinds = ['mcp', 'subagents'];
export const boundKinds = [...documentKinds, ...definitionKinds, 'hooks'];
export const isBoundAsset = (kind, name) => safeMember(name) && (documentKinds.includes(kind) ? name.endsWith('.md') :
  kind === 'mcp' ? /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.mcp\.toml$/.test(name) :
    kind === 'hooks' ? isHookId(name) :
    kind === 'subagents' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}\.toml$/.test(name));
export const validResource = (kind, name) => kind === 'common' ? name === 'common' :
  ['profile', 'skill'].includes(kind) ? isId(name) : isBoundAsset(kind, name);
export const digest = value => createHash('sha256').update(value).digest('hex');

export function physicalDirectory(dir, { windThroughRootLink = false } = {}) {
  fail(local(dir), 'Expected a local absolute directory.');
  const info = stat(dir);
  if (!info) {
    if (dir !== path.dirname(dir)) physicalDirectory(path.dirname(dir));
    return dir;
  }
  if (windThroughRootLink && info.isSymbolicLink()) {
    const resolved = fs.realpathSync(dir);
    fail(secure(info) || process.platform !== 'win32' && info.uid === process.getuid(), 'Untrusted directory link.');
    fail(stat(resolved)?.isDirectory(), 'Expected an existing directory target.');
    return physicalDirectory(resolved);
  }
  fail(info.isDirectory() && secure(info) && fs.realpathSync(dir) === dir, 'Untrusted or redirected directory.');
  if (dir !== path.dirname(dir)) physicalDirectory(path.dirname(dir));
  return dir;
}

export function ensureDirectory(dir) {
  physicalDirectory(dir);
  if (!stat(dir)) {
    ensureDirectory(path.dirname(dir));
    try { fs.mkdirSync(dir, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    physicalDirectory(dir);
  }
}

function readFile(file, limit) {
  physicalDirectory(path.dirname(file));
  const info = stat(file);
  if (!info) return null;
  fail(info.isFile() && info.nlink === 1 && secure(info) && info.size <= limit, 'Untrusted, linked or oversized file.');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0));
  try {
    const opened = fs.fstatSync(fd);
    fail(opened.dev === info.dev && opened.ino === info.ino && opened.size === info.size && opened.nlink === 1,
      'File changed while being opened.');
    const bytes = fs.readFileSync(fd);
    const end = fs.fstatSync(fd);
    fail(bytes.length === info.size && info.mtimeMs === end.mtimeMs && info.ctimeMs === end.ctimeMs, 'File changed during read.');
    return { data: bytes.toString('base64'), executable: Boolean(info.mode & 0o111), mode: info.mode & 0o777,
      stamp: [info.dev, info.ino, info.mtimeMs, info.ctimeMs, info.mode] };
  } finally { fs.closeSync(fd); }
}

export const bytesOf = row => Buffer.from(row.data, 'base64');
export function readTomlFile(file) {
  const row = readFile(file, 512 * 1024);
  if (row) validatePayload(row);
  return row;
}
export const readLocalFile = readFile;

export function validatePayload(row) {
  fail(row && typeof row.data === 'string' && typeof row.executable === 'boolean', 'Malformed archive file.');
  const bytes = bytesOf(row);
  fail(bytes.length <= maxFile && bytes.toString('base64') === row.data && !privateText.test(bytes.toString('utf8')),
    'File is invalid, oversized or contains a recognizable credential.', 'PORTABLE_CONTENT');
  return bytes.length;
}

export function validateSkill(id, files) {
  const definition = files['SKILL.md'];
  fail(definition && skillSummary(bytesOf(definition).subarray(0, 8192).toString('utf8'), id),
    `Skill ${id} needs a matching SKILL.md definition.`, 'SKILL_DEFINITION');
  const folded = new Set();
  const localPaths = new Set(Object.keys(files));
  let bytes = 0;
  for (const [file, row] of Object.entries(files)) {
    const name = file.toLowerCase();
    fail(safeMember(file) && !folded.has(name), 'Private, invalid or duplicate skill paths.');
    folded.add(name);
    const parts = file.split('/');
    for (let depth = 1; depth < parts.length; depth++) localPaths.add(parts.slice(0, depth).join('/'));
    bytes += validatePayload(row);
    fail(folded.size <= maxFiles && bytes <= maxBytes, 'Skill exceeds archive limits.');
  }
  for (const name of folded) {
    const parts = name.split('/');
    fail(!parts.slice(0, -1).some((_, i) => folded.has(parts.slice(0, i + 1).join('/'))), 'Conflicting skill paths.');
  }
  for (const [file, row] of Object.entries(files)) {
    if (!file.endsWith('.md')) continue;
    const body = bytesOf(row).toString('utf8');
    // Standard inline Markdown links to package files. Remote links and
    // fragment-only anchors do not contribute files to the portable closure.
    for (const [, target] of body.matchAll(/\]\(\s*<?([^\s<>()]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      if (target.startsWith('#') || /^(?:https?:\/\/|mailto:)/i.test(target)) continue;
      const raw = target.split(/[?#]/, 1)[0];
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), raw)).replace(/\/$/, '');
      fail(!raw.startsWith('/') && safeMember(resolved), `Skill ${id} has a nonportable Markdown dependency.`, 'SKILL_DEPENDENCY');
      fail(localPaths.has(resolved),
        `Skill ${id} requires ${resolved}.`, 'SKILL_DEPENDENCY');
    }
  }
}

export function readSkill(dir, id) {
  physicalDirectory(path.dirname(dir));
  if (!stat(dir)) return null;
  physicalDirectory(dir);
  const files = Object.create(null);
  const directories = Object.create(null);
  let bytes = 0, entries = 0;
  function scan(relative) {
    const folder = path.join(dir, relative);
    directories[relative] = stat(folder).mode & 0o777;
    const names = fs.readdirSync(folder).sort();
    fail(!relative || names.length, 'Empty Skill directories cannot be transported.');
    for (const leaf of names) {
      const name = relative ? relative + '/' + leaf : leaf;
      fail(++entries <= maxFiles && safeMember(name), 'Skill contains an unsupported or private path.');
      const target = path.join(dir, name);
      if (stat(target)?.isDirectory()) {
        physicalDirectory(target);
        scan(name);
      } else {
        const row = readFile(target, Math.min(maxFile, maxBytes - bytes));
        fail(row, 'Skill changed while being read.');
        bytes += bytesOf(row).length;
        files[name] = row;
      }
    }
  }
  scan('');
  validateSkill(id, files);
  files['SKILL.md'].directories = directories;
  return files;
}

export const packageDefinition = kind => kind === 'skill' ? 'SKILL.md' : kind === 'hooks' ? hookDefinition : undefined;

export function validatePackage(kind, id, files) {
  if (kind === 'skill') return validateSkill(id, files);
  const names = hookMembers(id, name => {
    const row = files[name];
    if (row) {
      fail(safeMember(name), 'Invalid Hook member path.');
      validatePayload(row);
    }
    return row;
  });
  fail(Object.keys(files).length === names.length, 'Hook bundle contains undeclared material.', 'HOOK_DEFINITION');
}

function readHook(dir, id) {
  physicalDirectory(path.dirname(dir));
  if (!stat(dir)) return null;
  physicalDirectory(dir);
  const files = Object.create(null);
  const names = hookMembers(id, name => {
    fail(safeMember(name), 'Invalid Hook member path.');
    const row = readFile(path.join(dir, name), hookFileLimit);
    if (row) {
      fail(!(row.stamp[4] & 0o7000), 'Hook material cannot use special permission bits.');
      validatePayload(row);
      files[name] = row;
    }
    return row;
  });
  const directories = { '': stat(dir).mode & 0o777 };
  const folders = names.map(name => path.posix.dirname(name)).sort();
  fail(JSON.stringify(fs.readdirSync(dir).sort()) === JSON.stringify(folders),
    'Hook bundle contains undeclared files or directories.', 'HOOK_DEFINITION');
  for (const name of names) {
    const folder = path.posix.dirname(name);
    const localFolder = path.join(dir, folder);
    physicalDirectory(localFolder);
    const children = fs.readdirSync(localFolder);
    fail(children.length === 1 && children[0] === path.posix.basename(name),
      'Hook bundle contains undeclared files or directories.', 'HOOK_DEFINITION');
    directories[folder] = stat(localFolder).mode & 0o777;
  }
  files[hookDefinition].directories = directories;
  return files;
}

export function capture(dir, kind, name) {
  const target = resourcePath(dir, kind, name);
  if (kind === 'skill') return readSkill(target, name);
  if (kind === 'hooks') return readHook(target, name);
  const entry = documentKinds.includes(kind) ? readLocalFile(target, 512 * 1024) : readTomlFile(target);
  if (entry && isBoundAsset(kind, name)) {
    validatePayload(entry);
    fail(!entry.executable, 'Portable documents and definitions must be non-executable.');
  }
  return entry && { '': entry };
}

export function resourcePath(dir, kind, name) {
  fail(validResource(kind, name), 'Invalid ACM resource.');
  if (isBoundAsset(kind, name)) {
    const root = dir.roots?.[kind];
    fail(root, 'No local location bound for this asset type.', 'PORTABLE_LOCATION');
    physicalDirectory(root);
    const file = path.join(root, name);
    if (dir.writeLocations) {
      const cwdFromRoot = path.relative(root, process.cwd());
      fail(cwdFromRoot === '..' || cwdFromRoot.startsWith('..' + path.sep) || path.isAbsolute(cwdFromRoot),
        'Use a document or definition destination outside the current workspace.', 'PORTABLE_LOCATION_UNSAFE');
      for (let folder = kind === 'hooks' ? file : path.dirname(file); folder !== path.dirname(folder); folder = path.dirname(folder)) {
        fail(!stat(path.join(folder, '.git')), 'Asset placement inside a Git worktree is blocked.', 'PORTABLE_LOCATION_UNSAFE');
        if (kind === 'hooks') {
          fail(!['.codex-plugin', '.claude-plugin', 'plugin.json'].some(marker => stat(path.join(folder, marker))),
            'Hook placement inside a plugin tree is blocked.', 'PORTABLE_LOCATION_UNSAFE');
        }
      }
    }
    return file;
  }
  if (kind === 'skill') return path.join(dir.skills, name);
  if (kind === 'profile') return path.join(dir.profiles, name + '.toml');
  fail(kind === 'common' && name === 'common', 'Invalid ACM resource.');
  return path.join(dir.control, 'config.toml');
}

export function fingerprint(files, includeStamp = false) {
  if (!files) return null;
  return digest(JSON.stringify(Object.keys(files).sort().map(name => {
    const row = files[name];
    return [name, row.data, row.executable, ...(includeStamp ? [row.stamp, row.directories] : [])];
  })));
}

export function resourceSnapshot(dir, kind, name) {
  try { return { files: capture(dir, kind, name) }; }
  catch (error) {
    if (error instanceof AcmError || ['EACCES', 'EPERM', 'ENOTDIR', 'ELOOP'].includes(error.code)) {
      if (error.code === 'SKILL_DEPENDENCY') return { unsafe: 'skill-dependency', detail: error.message };
      if (error.code === 'HOOK_DEPENDENCY') return { unsafe: 'hook-dependency', detail: error.message };
      if (error.code === 'PORTABLE_LOCATION') return { unsafe: 'no-verified-portable-location' };
      return { unsafe: ['SKILL_DEFINITION', 'HOOK_DEFINITION'].includes(error.code) ? 'invalid-definition' : 'unsafe-local-resource' };
    }
    throw error;
  }
}
