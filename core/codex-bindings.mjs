import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { encodeToml, isLocalPath, isRelative, readUserConfig, requireThat } from './config.mjs';

const windows = process.platform === 'win32';
const check = (condition, reason) => requireThat(condition, reason, 'DISTRIBUTION');
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const npxMarker = '__ABSOLUTE_NPX__';
const hookMarker = '__NATIVE_HOOK_SCRIPT__';

function posixBindingPath(value) {
  check(/^\/[a-zA-Z0-9_./@+ -]+$/.test(value) && path.resolve(value) === value, 'Unsafe device binding');
}

function bindNpx(file, text, value) {
  if (!text.includes(npxMarker)) return text;
  if (!value) return null;
  if (!windows) {
    posixBindingPath(value);
    check(fs.statSync(value).isFile(), 'Missing npx executable');
    fs.accessSync(value, fs.constants.X_OK);
    return text.replaceAll(npxMarker, value);
  }
  // Resolve the local npm launcher to argv. Never execute a cmd/bat shim.
  check(isLocalPath(value, 'win32') && path.resolve(value) === value &&
    path.basename(value).toLowerCase() === 'npx.cmd' && stat(value)?.isFile(), 'Expected local npx.cmd');
  const node = path.join(path.dirname(value), 'node.exe');
  const entry = path.join(path.dirname(value), 'node_modules/npm/bin/npx-cli.js');
  check(stat(node)?.isFile() && stat(entry)?.isFile(), 'Missing local node.exe or npx-cli.js');
  const source = readUserConfig(file, 'mcp');
  for (const server of Object.values(source.mcp_servers ?? {})) {
    if (server.command !== npxMarker) continue;
    check(!server.args || Array.isArray(server.args), 'Invalid npx arguments');
    server.command = node;
    server.args = [entry, ...(server.args ?? [])];
  }
  const result = encodeToml(source);
  check(!result.includes(npxMarker), 'Unsupported Windows MCP binding template');
  return result;
}

function windowsPython(file) {
  const python = spawnSync('python.exe', ['-IBS', '-c', 'import sys; print(sys.executable)'],
    { cwd: path.parse(file).root, encoding: 'utf8', windowsHide: true, timeout: 3000 });
  const interpreter = python.stdout?.trim();
  return python.status === 0 && isLocalPath(interpreter, 'win32') && fs.statSync(interpreter).isFile() &&
    /^[a-z]:[\\A-Za-z0-9_.-]+$/i.test(interpreter) ? interpreter : null;
}

function hookScript(root, installed, relative) {
  // Preserve the old single-script marker in existing sources and backups.
  const script = relative ?? 'session_start_audit.py';
  check(isRelative(script) && script.endsWith('.py'), 'Unsafe Hook script reference');
  const asset = path.join('hooks', 'personal', script);
  check(stat(path.join(root, asset))?.isFile(), 'Missing Hook script');
  return path.join(installed, asset);
}

function bindHooks(file, text, root, installed) {
  if (!text.includes(hookMarker)) return text;
  if (!windows && !text.includes(hookMarker + '(')) {
    const target = hookScript(root, installed);
    posixBindingPath(target);
    return text.replaceAll(hookMarker, target);
  }
  const source = readUserConfig(file, 'hooks');
  const targets = new Map();
  let interpreter;
  for (const groups of Object.values(source.hooks ?? {})) for (const group of groups) {
    for (const row of group.hooks) {
      if (typeof row.command !== 'string' || !row.command.includes(hookMarker)) continue;
      const template = /^python3 "(__NATIVE_HOOK_SCRIPT__(?:\(([^"]*)\))?)"$/.exec(row.command);
      check(template && row.type === 'command', 'Unsupported Hook binding template');
      const [, token, relative] = template;
      const target = hookScript(root, installed, relative);
      if (windows) {
        if (!/^[a-z]:[\\A-Za-z0-9_. -]+$/i.test(target)) return null;
        interpreter ??= windowsPython(file);
        if (!interpreter) return null;
        row.command = (interpreter + ' "' + target + '"').replaceAll('\\', '/');
      } else {
        posixBindingPath(target);
        targets.set(token, target);
      }
    }
  }
  const result = windows ? encodeToml(source) :
    text.replace(/__NATIVE_HOOK_SCRIPT__(?:\([^"\r\n]*\))?/g, token => targets.get(token) ?? token);
  check(!result.includes(hookMarker), 'Unsupported Hook binding template');
  return result;
}

export function codexDeviceBindings(root, installed, npx) {
  const roots = {};
  if (stat(path.join(root, 'agents/codex'))?.isDirectory()) roots.subagents = path.join(installed, 'agents/codex');
  const bindings = [], pendingBindings = [];
  for (const kind of ['mcp', 'hooks']) {
    const file = path.join(root, kind, 'codex/config.toml');
    if (!stat(file)) continue;
    const template = fs.readFileSync(file, 'utf8');
    const text = kind === 'mcp' ? bindNpx(file, template, npx) : bindHooks(file, template, root, installed);
    if (text === null) pendingBindings.push(kind);
    else bindings.push({ kind, text });
  }
  return { roots, bindings, pendingBindings: pendingBindings.sort() };
}
