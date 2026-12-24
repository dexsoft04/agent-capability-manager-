import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { requireThat } from './config.mjs';

const check = (condition, message) => requireThat(condition, message, 'CODEX_WIN32_CATALOG');
const eventKey = event => event.replace(/[A-Z]/g, (letter, index) => (index ? '_' : '') + letter.toLowerCase());
const list = value => Array.isArray(value) ? value : [];

export function validateWin32Catalog(selection, hookCatalog, skillCatalog, realpath = fs.realpathSync) {
  const bindings = selection.hooks?.bindings ?? [];
  const hooks = hookCatalog?.hooks;
  check(Array.isArray(hookCatalog?.errors) && !hookCatalog.errors.length && Array.isArray(hooks) &&
    hooks.length === bindings.length, 'The native Hook inventory differs from the approved plan.');
  check(hooks.every(row => typeof row?.key === 'string' && row.enabled === true && row.trustStatus === 'trusted'),
    'Native Hook trust or enabled state differs. Use native review.');
  const keys = new Set(hooks.map(row => row.key.toLowerCase()));
  check(keys.size === hooks.length, 'The native Hook inventory contains duplicate registrations.');
  for (const binding of bindings) {
    const key = `${binding.source}:${eventKey(binding.event)}:${binding.group}:${binding.index}`.toLowerCase();
    check(keys.has(key), 'A native Hook registration differs from the approved plan.');
  }
  check(Array.isArray(skillCatalog?.errors) && !skillCatalog.errors.length && Array.isArray(skillCatalog.skills),
    'The native Skill inventory is unavailable or reported discovery errors.');
  const selected = new Map([...(selection.skills ?? []), ...(selection.workflows ?? [])].map(row => [row.id, row]));
  for (const row of selected.values()) {
    const matches = skillCatalog.skills.filter(skill => skill?.name === row.id && skill.scope === 'user');
    check(matches.length === 1 && matches[0].enabled === (row.mode !== 'disabled') &&
      row.nativePath && typeof matches[0].path === 'string' &&
      path.win32.relative(realpath(matches[0].path), realpath(row.nativePath)) === '',
      `Native Skill source or visibility differs: ${row.id}.`);
  }
  return { hooks: hooks.length, hookWarnings: list(hookCatalog.warnings).length, requestedSkills: selected.size };
}

export async function verifyWin32CodexCatalog(spec, plan, args, ambient) {
  check(process.platform === 'win32' && process.arch === 'x64' && spec.version === '0.180.0' &&
    !spec.prefix.length && /[\\/]codex\.exe$/i.test(spec.file) && plan.native && plan.view.native.selection,
    'This catalog check needs the direct Windows x64 Codex 0.180.0 executable and a native plan.');
  const child = spawn(spec.file, [...args.filter(arg => arg !== '--no-daemon'), 'app-server', '--listen', 'stdio://'], {
    cwd: plan.view.workspace, env: ambient, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  const reader = readline.createInterface({ input: child.stdout });
  const pending = new Map();
  let next = 0, bytes = 0;
  const fail = () => {
    for (const { reject } of pending.values()) reject(new Error('Native catalog query failed.'));
    pending.clear();
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
  };
  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on('error', fail);
  child.stdout.on('data', chunk => {
    bytes += chunk.length;
    if (bytes > 8 * 1024 * 1024) fail();
  });
  reader.on('line', line => {
    let response;
    try { response = JSON.parse(line); } catch { return; }
    const entry = pending.get(response?.id);
    if (!entry) return;
    pending.delete(response.id);
    if (response.error) entry.reject(new Error('Native catalog query was rejected.'));
    else entry.resolve(response.result);
  });
  const write = message => child.stdin.write(JSON.stringify(message) + '\n');
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++next;
    pending.set(id, { resolve, reject });
    write({ jsonrpc: '2.0', id, method, params });
  });
  const timer = setTimeout(fail, 20000);
  try {
    const init = await request('initialize', { clientInfo: { name: 'acm-win10-contract', version: '1.0.0' },
      capabilities: { experimentalApi: true } });
    check(init?.userAgent?.includes('/0.180.0 '), 'The native Codex protocol version differs.');
    write({ jsonrpc: '2.0', method: 'initialized' });
    const cwds = [plan.view.workspace];
    const hooks = await request('hooks/list', { cwds });
    const skills = await request('skills/list', { cwds, forceReload: false });
    for (const response of [hooks, skills]) {
      check(Array.isArray(response?.data) && response.data.length === 1 && typeof response.data[0]?.cwd === 'string' &&
        path.win32.relative(response.data[0].cwd, cwds[0]) === '', 'The native catalog workspace differs.');
    }
    const evidence = validateWin32Catalog(plan.view.native.selection, hooks.data[0], skills.data[0]);
    if (process.stderr.isTTY) console.error(JSON.stringify({ stage: 'codex-180-native-catalog-verified', ...evidence }));
  } catch (error) {
    check(false, error?.code === 'CODEX_WIN32_CATALOG' ? error.message : 'The native Codex catalog could not be verified.');
  } finally {
    clearTimeout(timer);
    reader.close();
    child.stdin.end();
    fail();
    let closeTimer;
    try {
      await Promise.race([closed, new Promise((_, reject) => {
        closeTimer = setTimeout(() => reject(new Error('The native catalog process did not close.')), 5000);
      })]);
    } finally { clearTimeout(closeTimer); }
  }
}
