import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isLocalPath } from './config.mjs';
import { envKey } from './project-env.mjs';

const windows = process.platform === 'win32';
const stateKeys = { codex: 'CODEX_HOME', pi: 'PI_CODING_AGENT_DIR', claude: 'CLAUDE_CONFIG_DIR' };
const winProfileHelpers = new Map([
  ['8fe459aff792e999dc7281bf2d0b9855ca6fcc4ffefc55c788ffc89c4d71a6ab', false],
  ['3751d787071a3d6f8a6ee5f6bb288883128379fd5dec6e12a78dc680f64b1214', true],
]);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const envValue = (env, name) => Object.entries(env).find(([key]) => envKey(key) === name)?.[1];

function readWrapper(file) {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 8192) return;
    const text = fs.readFileSync(fd, 'utf8');
    return Buffer.byteLength(text) <= 8192 && !text.includes('\0') ? text.replaceAll('\r\n', '\n') : undefined;
  } finally { fs.closeSync(fd); }
}

function posixEntry(file, engine, ambient) {
  const direct = path.join(path.dirname(file), engine);
  if (fs.existsSync(direct) && fs.realpathSync(file) === fs.realpathSync(direct)) {
    return { file, prefix: [] };
  }
  const text = readWrapper(file);
  if (!text || !/^#![ \t]*\/(?:usr\/bin\/env[ \t]+|(?:usr\/)?bin\/)(?:ba)?sh[ \t]*\n/.test(text)) return;
  const lines = text.split('\n').slice(1).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  if (lines.pop() !== `exec ${engine} "$@"`) return;
  const key = stateKeys[engine];
  const assignment = new RegExp(`^export ${key}="(?:\\$HOME|\\$\\{HOME\\})/([A-Za-z0-9._/-]+)"$`);
  let root;
  for (const line of lines) {
    if (/^set -[eu]+(?:o pipefail)?$/.test(line) || line === 'PATH="/usr/bin:/bin:$PATH"') continue;
    // Account wrappers can set a credential through the user's existing helper.
    // Check the recognizable form without invoking the helper or reading its data.
    if (engine === 'claude' && (line === 't=$("$HOME/.local/bin/agent-key" env/ANTHROPIC_AUTH_TOKEN 2>/dev/null) || t=""' ||
      line === '[ -n "$t" ] && export ANTHROPIC_AUTH_TOKEN="$t"')) continue;
    const match = assignment.exec(line);
    if (!match || !path.isAbsolute(ambient.HOME ?? '')) return;
    root = path.resolve(ambient.HOME, match[1]);
  }
  return { file, prefix: [], stamp: sha256(text), ...(root && { key, root }) };
}

function windowsEntry(file, engine, ambient) {
  if (path.extname(file).toLowerCase() === '.exe') {
    const direct = path.join(path.dirname(file), engine + '.exe');
    return fs.realpathSync(direct) === fs.realpathSync(file) ? { file, prefix: [] } : undefined;
  }
  if (engine !== 'codex') return;
  const stem = path.basename(file, '.cmd');
  const script = path.join(path.dirname(file), stem + '.ps1');
  const helper = path.join(path.dirname(file), 'invoke-codex-profile.ps1');
  const batch = readWrapper(file);
  if (batch?.trim() !== `@echo off\npowershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0${stem}.ps1" %*\nexit /b %ERRORLEVEL%`) return;
  const scriptText = readWrapper(script);
  const profile = /^& \(Join-Path \$PSScriptRoot "invoke-codex-profile\.ps1"\) -Wrapper (notebook|dev|devops) @args\nexit \$LASTEXITCODE$/.exec(scriptText?.trim())?.[1];
  const helperText = profile && readWrapper(helper);
  if (!helperText) return;
  const stamp = sha256(helperText);
  if (!winProfileHelpers.has(stamp)) return;
  const home = envValue(ambient, 'USERPROFILE');
  const system = envValue(ambient, 'SYSTEMROOT');
  if (!isLocalPath(home, 'win32') || !isLocalPath(system, 'win32')) return;
  const root = path.join(home, '.codex-profiles', profile === 'dev' ? 'devops' : profile);
  if (winProfileHelpers.get(stamp) && profile !== 'notebook') return;
  return { file: path.join(system, 'System32/WindowsPowerShell/v1.0/powershell.exe'), prefix: [],
    script, sources: [file, script, helper], stamp: sha256(batch + scriptText + helperText), key: 'CODEX_HOME', root,
    ...(winProfileHelpers.get(stamp) && { profile: 'doc' }) };
}

export function engineEntry(program, ambient = process.env) {
  const label = windows ? program.toLowerCase().replace(/\.(?:exe|cmd)$/, '') : program;
  const engine = /^(codex|pi|claude)-[A-Za-z0-9][A-Za-z0-9._-]*$/.exec(label)?.[1];
  if (!engine) return;
  for (const dir of (envValue(ambient, 'PATH') ?? '').split(path.delimiter)) {
    const folder = windows ? dir.replace(/^"(.*)"$/, '$1') : dir;
    if (!path.isAbsolute(folder)) continue;
    const files = windows ? (/\.(?:cmd|exe)$/i.test(program) ? [program] : [program + '.exe', program + '.cmd']) : [program];
    for (const name of files) {
      const file = path.join(folder, name);
      try { fs.accessSync(file, windows ? fs.constants.R_OK : fs.constants.X_OK); }
      catch { continue; }
      try {
        const resolved = windows ? windowsEntry(file, engine, ambient) : posixEntry(file, engine, ambient);
        return resolved && { ...resolved, engine, program };
      } catch { return; }
    }
  }
}

const powerShellCommand = '$payload = ConvertFrom-Json -InputObject $env:ACM_WRAPPER_ARGV\n' +
  'Remove-Item Env:ACM_WRAPPER_ARGV\n$argv = @($payload.argv | ForEach-Object { [string]$_ })\n' +
  '& $payload.script @argv\nexit $LASTEXITCODE';

export function entryInvocation(spec, argv, env) {
  if (!spec.script) return { args: [...spec.prefix, ...argv], env };
  const encoded = Buffer.from(powerShellCommand, 'utf16le').toString('base64');
  return { args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    env: { ...env, ACM_WRAPPER_ARGV: JSON.stringify({ script: spec.script, argv }) } };
}
