import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { isId, isRelative, readConfig, requireThat } from './config.mjs';
import { findSkills } from './native-discovery.mjs';

export const skillSourcesFile = 'skills/third-party-sources.json';
const maxPackageBytes = 16 * 1024 * 1024;
const check = (condition, message) => requireThat(condition, message, 'THIRD_PARTY_SKILL');
const status = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

export function readThirdPartySources(root) {
  const file = path.join(root, skillSourcesFile);
  if (!status(file)) return [];
  check(status(file).isFile() && status(file).size <= 256 * 1024, 'Invalid third-party source manifest.');
  const manifest = readConfig(file, 'third-party skill sources');
  check(manifest?.version === 1 && Array.isArray(manifest.skills) && manifest.skills.length <= 256 &&
    Object.keys(manifest).every((key) => ['version', 'skills'].includes(key)), 'Invalid third-party source manifest.');
  const seen = new Set();
  for (const row of manifest.skills) {
    check(row && Object.keys(row).every(key =>
      ['id', 'repository', 'revision', 'directory', 'repositoryFiles', 'sha256'].includes(key)) &&
      isId(row.id) && !seen.has(row.id) &&
      typeof row.repository === 'string' && /^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9_.\/-]+$/i.test(row.repository) &&
      (row.revision === undefined || /^[0-9a-f]{40}$/.test(row.revision)) &&
      (row.directory === '.' || isRelative(row.directory)) &&
      (row.repositoryFiles === undefined || Array.isArray(row.repositoryFiles) && row.repositoryFiles.length <= 8 &&
        new Set(row.repositoryFiles).size === row.repositoryFiles.length &&
        row.repositoryFiles.every(name => typeof name === 'string' && /^[A-Z][A-Z0-9._-]{0,63}$/.test(name))) &&
      (row.sha256 === undefined || /^[0-9a-f]{64}$/.test(row.sha256)), 'Invalid third-party skill source.');
    seen.add(row.id);
  }
  return manifest.skills;
}

function packageDigest(root) {
  const rows = [];
  let total = 0;
  function visit(relative) {
    const current = path.join(root, relative);
    const info = status(current);
    check(info && rows.length < 1000, 'Skill package is incomplete or exceeds its file limit.');
    if (info.isDirectory()) {
      for (const name of fs.readdirSync(current)) {
        check(name !== '.git' && !/[\x00-\x1f\x7f]/.test(name), 'Invalid skill package entry.');
        visit(relative ? relative + '/' + name : name);
      }
      return;
    }
    check(info.isFile() && info.nlink === 1 && (total += info.size) <= maxPackageBytes, 'Unsupported skill package entry.');
    rows.push([relative, Boolean(info.mode & 0o111),
      createHash('sha256').update(fs.readFileSync(current)).digest('hex')]);
  }
  visit('');
  rows.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  return createHash('sha256').update(rows.map((row) => JSON.stringify(row) + '\n').join('')).digest('hex');
}

function git(directory, args) {
  const result = spawnSync('/usr/bin/git', ['-c', 'credential.helper=', '-c', 'core.hooksPath=/dev/null',
    '-c', 'protocol.file.allow=never', '-C', directory, ...args], {
    env: { HOME: directory, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' },
    maxBuffer: maxPackageBytes, timeout: 30000,
  });
  check(result.status === 0, 'Could not read the recorded skill revision.');
  return result.stdout;
}

function fetchPackage(row, target, publish = true) {
  const temp = fs.mkdtempSync(path.join(path.dirname(target), '.acm-source-'));
  try {
    git(temp, ['init', '--bare', '--template=']);
    git(temp, ['fetch', '--depth=1', '--no-tags', '--', row.repository, row.revision ?? 'HEAD']);
    const revision = git(temp, ['rev-parse', 'FETCH_HEAD^{commit}']).toString().trim();
    check(/^[0-9a-f]{40}$/.test(revision) && (!row.revision || revision === row.revision), 'Fetched skill revision did not match.');
    const source = row.directory === '.' ? revision + '^{tree}' : revision + ':' + row.directory;
    const listTree = (...args) => git(temp, ['ls-tree', '-r', '-z', ...args]).toString().split('\0').filter(Boolean);
    const members = listTree(source);
    check(members.length > 0 && members.length < 1000, 'Invalid recorded skill subtree.');
    if (row.repositoryFiles?.length) {
      const shared = listTree(revision, '--', ...row.repositoryFiles);
      check(shared.length === row.repositoryFiles.length, 'A recorded repository file is missing.');
      members.push(...shared);
    }
    const staged = path.join(temp, 'package');
    fs.mkdirSync(staged, { mode: 0o700 });
    let total = 0;
    for (const member of members) {
      const found = /^(100644|100755) blob ([0-9a-f]{40})\t([^\x00-\x1f\x7f]+)$/.exec(member);
      check(found && isRelative(found[3]) && !found[3].split('/').includes('.git'), 'Unsupported skill subtree entry.');
      const [, mode, blob, relative] = found;
      const data = git(temp, ['cat-file', 'blob', blob]);
      check((total += data.length) <= maxPackageBytes, 'Skill package exceeds its size limit.');
      const file = path.join(staged, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, data, { flag: 'wx', mode: mode === '100755' ? 0o700 : 0o600 });
    }
    const sha256 = packageDigest(staged);
    check(findSkills().nameOf(path.join(staged, 'SKILL.md')) === row.id && (!row.sha256 || sha256 === row.sha256),
      'Skill package name or checksum did not match.');
    if (publish) {
      check(!status(target), 'A local skill appeared during installation.');
      fs.renameSync(staged, target);
    }
    return { revision, sha256 };
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

export function installThirdPartySources(home, records, dryRun, verifySource) {
  const results = [];
  if (!records.length) return results;
  if (process.platform !== 'linux') return records.map(({ id }) => ({ id, status: 'unsupported-platform' }));
  const library = path.join(home, '.agents', 'skill-library', 'third-party');
  if (!dryRun) {
    for (let dir = path.join(home, '.agents'); ; dir = dir === path.join(home, '.agents') ?
      path.join(home, '.agents', 'skill-library') : library) {
      if (!status(dir)) fs.mkdirSync(dir, { mode: 0o700 });
      const info = status(dir);
      check(info.isDirectory() && fs.realpathSync(dir) === dir && info.uid === process.getuid() && !(info.mode & 0o022),
        'Third-party library must be owned by the current user and resolved without links.');
      if (dir === library) break;
    }
  }
  for (const row of records) {
    try {
      const target = path.join(library, row.id);
      if (status(target)) {
        const same = row.sha256 && status(target).isDirectory() && packageDigest(target) === row.sha256;
        const verified = !dryRun && verifySource === row.id ? fetchPackage(row, target, false) : undefined;
        results.push({ id: row.id, status: same ? 'reused' : 'local-content-preserved',
          ...(verified && { verified }) });
      } else if (dryRun) results.push({ id: row.id, status: 'pending-fetch' });
      else {
        const resolved = fetchPackage(row, target);
        results.push({ id: row.id, status: 'installed', ...resolved });
      }
    } catch (error) {
      const local = Boolean(status(path.join(library, row.id)));
      results.push({ id: row.id, status: local && verifySource !== row.id ? 'local-content-preserved' : 'failed',
        ...(local && { localContentPreserved: true }),
        reason: error.code === 'THIRD_PARTY_SKILL' ? error.message : 'Could not read or publish this skill package.' });
    }
  }
  return results;
}
