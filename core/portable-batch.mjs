import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { bytesOf, capture, ensureDirectory, fail, fingerprint, isBoundAsset, maxBytes, maxFiles, readLocalFile,
  packageDefinition, resourcePath, safeMember, stat, validResource, validatePackage, validatePayload } from './portable-files.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function withDeviceLock(dir, use) {
  ensureDirectory(dir.state);
  const lock = path.join(dir.state, 'mutation.lock');
  let fd;
  try { fd = fs.openSync(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') fail(false, 'ACM already has a write in progress or an interrupted lock.', 'PORTABLE_BUSY');
    throw error;
  }
  try { return use(); }
  finally { fs.closeSync(fd); fs.unlinkSync(lock); }
}

function atomicJson(file, data) {
  const temp = file + '.' + randomUUID();
  fs.writeFileSync(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx', flush: true });
  fs.renameSync(temp, file);
}

function fileMode(row) {
  return row.mode === undefined ? (row.executable ? 0o700 : 0o600) : (row.mode & 0o777);
}

function stageAt(folder, kind, files) {
  if (!files) return null;
  const stage = path.join(folder, '.acm-stage-' + randomUUID());
  const definition = packageDefinition(kind);
  try {
    if (definition) {
      fs.mkdirSync(stage, { mode: 0o700 });
      for (const [name, row] of Object.entries(files)) {
        const file = path.join(stage, name);
        ensureDirectory(path.dirname(file));
        fs.writeFileSync(file, bytesOf(row), { flag: 'wx', mode: fileMode(row), flush: true });
        fs.chmodSync(file, fileMode(row));
      }
      const directories = Object.entries(files[definition].directories ?? {}).sort(([a], [b]) => b.length - a.length);
      for (const [name, mode] of directories) fs.chmodSync(path.join(stage, name), mode);
    } else {
      const row = files[''];
      fs.writeFileSync(stage, bytesOf(row), { flag: 'wx', mode: fileMode(row), flush: true });
      fs.chmodSync(stage, fileMode(row));
    }
    return stage;
  } catch (error) {
    if (stat(stage)) fs.rmSync(stage, { recursive: true });
    throw error;
  }
}

export function replace(dir, change, save = () => {}) {
  const { kind, name, before, after } = change;
  fail(validResource(kind, name), 'Invalid transaction resource.');
  const definition = packageDefinition(kind);
  const file = resourcePath(dir, kind, name);
  const folder = path.dirname(file);
  ensureDirectory(folder);
  for (const files of [before, after]) if (definition && files) {
    fail(Object.values(files[definition].directories ?? {}).every(mode => (mode & 0o700) === 0o700),
      'A package directory is not writable by its owner; leaving it unchanged.');
  }
  const stage = stageAt(folder, kind, after);
  const aside = path.join(folder, '.acm-before-' + randomUUID());
  let moved = false, installed = false, result;
  try {
    fail(fingerprint(capture(dir, kind, name), true) === fingerprint(before, true), 'Resource changed during the operation.', 'PORTABLE_DRIFT');
    save({ stage, aside });
    if (before) {
      fs.renameSync(file, aside);
      moved = true;
    }
    if (stage) {
      if (definition) fs.renameSync(stage, file);
      else fs.linkSync(stage, file);
      installed = true;
      if (!definition) fs.unlinkSync(stage);
    }
    result = capture(dir, kind, name);
    fail(fingerprint(result) === fingerprint(after), 'Published resource changed before verification.', 'PORTABLE_DRIFT');
  } catch (error) {
    if (installed && fingerprint(capture(dir, kind, name)) === fingerprint(after)) fs.rmSync(file, { recursive: true });
    if (moved && !stat(file)) fs.renameSync(aside, file);
    throw error;
  } finally {
    if (stage && stat(stage)) fs.rmSync(stage, { recursive: true });
  }
  if (moved) fs.rmSync(aside, { recursive: true });
  return result;
}

function receiptPath(dir, id) {
  fail(uuid.test(id), 'Expected a valid import number.', 'IMPORT_ID');
  return path.join(dir.state, 'imports', id + '.json');
}

export function publishImport(dir, changes, report) {
  const id = randomUUID(), file = receiptPath(dir, id);
  ensureDirectory(path.dirname(file));
  const batch = { version: 1, id, report, entries: changes.map(({ kind, name, before, after }) =>
    ({ kind, name, target: resourcePath(dir, kind, name), before, expected: fingerprint(after), state: 'planned' })) };
  const save = () => atomicJson(file, batch);
  save();
  // Install ready assets and the common TOML before publishing any profiles.
  for (const [index, change] of changes.entries()) {
    const entry = batch.entries[index];
    try {
      const next = replace(dir, change, temporary => {
        entry.state = 'writing';
        entry.temporary = temporary;
        save();
      });
      entry.after = fingerprint(next, true);
      entry.state = 'applied';
      delete entry.temporary;
      save();
    } catch {
      entry.state = 'interrupted';
      save();
      return { id, status: 'interrupted', stoppedAt: { kind: entry.kind, name: entry.name }, applied: batch.entries
        .filter(item => item.state === 'applied').map(({ kind, name, before }) => ({ kind, name, action: before ? 'overwritten' : 'added' })) };
    }
  }
  return { id, status: 'imported', ...report };
}

function loadReceipt(dir, id) {
  const row = readLocalFile(receiptPath(dir, id), 100 * 1024 * 1024);
  fail(row, 'A local receipt with this import number does not exist.', 'IMPORT_ID');
  const batch = JSON.parse(bytesOf(row).toString('utf8'));
  fail(batch.id === id && batch.version === 1 && Array.isArray(batch.entries) && batch.entries.length <= maxFiles,
    'Invalid import receipt.', 'IMPORT_RECEIPT');
  let bytes = 0;
  for (const { kind, name, before } of batch.entries) {
    fail(validResource(kind, name), 'Invalid import receipt resource.', 'IMPORT_RECEIPT');
    if (!before) continue;
    const definition = packageDefinition(kind);
    if (definition) {
      validatePackage(kind, name, before);
      for (const [relative, mode] of Object.entries(before[definition].directories ?? {})) {
        fail(Number.isInteger(mode) && mode >= 0 && mode <= 0o777 && !(mode & 0o022) &&
          (relative === '' || safeMember(relative) && Object.keys(before).some(file => file.startsWith(relative + '/'))),
        'Invalid directory mode or backup path.');
      }
    }
    else fail(Object.keys(before).length === 1 && before[''], 'Invalid TOML backup.');
    for (const [key, row] of Object.entries(before)) {
      fail((key === '' || safeMember(key)) && Number.isInteger(row.mode) && row.mode >= 0 && row.mode <= 0o777,
        'Invalid backup mode or path.');
      bytes += validatePayload(row);
      fail(bytes <= maxBytes, 'Backup exceeds size limit.');
    }
  }
  return batch;
}

export function undoImport(dir, id, inUse) {
  const batch = loadReceipt(dir, id);
  const file = receiptPath(dir, id);
  for (const entry of batch.entries) if (entry.state === 'applied' && !entry.reverted && isBoundAsset(entry.kind, entry.name)) {
    fail(entry.target === resourcePath(dir, entry.kind, entry.name),
      'Asset locations changed since import; supply the original local destinations.', 'PORTABLE_LOCATION');
  }
  const results = [];
  for (const entry of [...batch.entries].reverse()) {
    const { kind, name, before } = entry;
    const record = status => results.push({ kind, name, status });
    if (entry.reverted) { record(entry.reverted); continue; }
    if (entry.state !== 'applied') { record(entry.state === 'planned' ? 'not-applied' : 'interrupted-kept'); continue; }
    let current;
    try {
      if (entry.target && resourcePath(dir, kind, name) !== entry.target) { record('location-changed-kept'); continue; }
      current = capture(dir, kind, name);
    } catch { record('changed-kept'); continue; }
    if (entry.undoStarted && fingerprint(current) === fingerprint(before)) {
      entry.reverted = before ? 'restored' : 'removed';
      atomicJson(file, batch);
      record(entry.reverted);
      continue;
    }
    if (fingerprint(current, true) !== entry.after) { record('changed-kept'); continue; }
    if (inUse(kind, name)) { record('shared-kept'); continue; }
    entry.undoStarted = true;
    atomicJson(file, batch);
    replace(dir, { kind, name, before: current, after: before });
    entry.reverted = before ? 'restored' : 'removed';
    atomicJson(file, batch);
    record(entry.reverted);
  }
  batch.lastUndo = results;
  atomicJson(file, batch);
  return { id, status: 'undo-complete', results };
}
