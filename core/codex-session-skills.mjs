import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { AcmError, requireThat } from './config.mjs';

function stageSkill(root, { id, file, mode, explicit }) {
  const source = path.dirname(file);
  const target = path.join(root, id);
  fs.mkdirSync(target, { mode: 0o700 });
  fs.copyFileSync(file, path.join(target, 'SKILL.md'), fs.constants.COPYFILE_EXCL);
  for (const entry of fs.readdirSync(source)) {
    if (entry === 'SKILL.md' || entry === 'agents') continue;
    fs.symlinkSync(path.join(source, entry), path.join(target, entry));
  }
  const sourceAgents = path.join(source, 'agents');
  const targetAgents = path.join(target, 'agents');
  if (mode !== 'explicit' || explicit) {
    if (fs.existsSync(sourceAgents)) fs.symlinkSync(sourceAgents, targetAgents);
    return;
  }
  fs.mkdirSync(targetAgents, { mode: 0o700 });
  let content = '';
  if (fs.existsSync(sourceAgents)) {
    for (const name of fs.readdirSync(sourceAgents)) {
      const original = path.join(sourceAgents, name);
      if (name === 'openai.yaml') content = fs.readFileSync(original, 'utf8');
      else fs.symlinkSync(original, path.join(targetAgents, name));
    }
  }
  const field = /^  allow_implicit_invocation: (?:true|false)[ \t]*$/m;
  if (field.test(content)) content = content.replace(field, '  allow_implicit_invocation: false');
  else if (/^policy: *$/m.test(content)) content = content.replace(/^policy: *$/m, 'policy:\n  allow_implicit_invocation: false');
  else content = `${content.trimEnd()}\npolicy:\n  allow_implicit_invocation: false\n`;
  fs.writeFileSync(path.join(targetAgents, 'openai.yaml'), content, { mode: 0o600 });
}

function nativeChild(spec, args, options, stdio) {
  return spawn(spec.file, [...spec.prefix, ...args], { ...options, stdio, shell: false });
}

function completed(child) {
  return new Promise((resolve, reject) => {
    child.once('error', () => reject(new AcmError('ENGINE_EXEC', 'Could not start the native Codex process.')));
    child.once('close', (code, signal) => resolve(code ?? (signal === 'SIGINT' ? 130 : 143)));
  });
}

const instructions = 'Codex could not register the selected ACM Skill directory.';
const rootMethod = 'skills/extraRoots/set';
const rpcLine = (row) => JSON.stringify(row) + '\n';

async function proxyStdio(spec, args, options, root) {
  const child = nativeChild(spec, args, options, ['pipe', 'pipe', 'inherit']);
  const done = completed(child);
  child.stdin.on('error', () => {});
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const registerId = 'acm-skills-' + randomUUID();
  let phase = 'initializing';
  let timer;
  let ended = false;
  const queued = [];
  const fail = () => { phase = 'failed'; child.kill(); };
  const forward = (message, original) => {
    if (message?.method !== rootMethod) child.stdin.write(original + '\n');
    else child.stdin.write(rpcLine({ ...message, params: { ...message.params,
      extraRoots: [...new Set([...(message.params?.extraRoots ?? []), root])] } }));
  };
  input.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { message = null; }
    if (phase === 'registering') {
      queued.push([message, line]);
      if (queued.length > 256) fail();
      return;
    }
    if (phase === 'failed') return;
    if (phase === 'initializing' && message?.method === 'initialize') {
      const params = message.params ?? {};
      child.stdin.write(rpcLine({ ...message, params: { ...params,
        capabilities: { ...params.capabilities, experimentalApi: true } } }));
    } else if (phase === 'initializing' && message?.method === 'initialized') {
      child.stdin.write(line + '\n');
      phase = 'registering';
      child.stdin.write(rpcLine({ id: registerId, method: rootMethod, params: { extraRoots: [root] } }));
      timer = setTimeout(fail, 5000);
    } else if (phase === 'initializing' && typeof message?.method === 'string') {
      fail();
    } else forward(message, line);
  });
  input.on('close', () => {
    ended = true;
    if (phase !== 'registering') child.stdin.end();
  });
  output.on('line', (line) => {
    let message;
    try { message = JSON.parse(line); } catch { message = null; }
    if (message?.id !== registerId || message.method) {
      process.stdout.write(line + '\n');
      return;
    }
    clearTimeout(timer);
    if (!Object.hasOwn(message, 'result')) { fail(); return; }
    phase = 'ready';
    for (const [request, original] of queued) forward(request, original);
    queued.length = 0;
    if (ended) child.stdin.end();
  });
  const interrupt = (signal) => child.kill(signal);
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    const code = await done;
    if (phase === 'failed') throw new AcmError('CODEX_SKILL_ROOT', instructions);
    return code;
  } finally {
    clearTimeout(timer);
    input.close();
    process.stdin.pause();
    output.close();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

async function registerSocket(spec, options, socket, root) {
  const proxy = nativeChild(spec, ['app-server', 'proxy', '--sock', socket], options, ['pipe', 'pipe', 'inherit']);
  const done = completed(proxy);
  const read = createInterface({ input: proxy.stdout, crlfDelay: Infinity });
  const output = read[Symbol.asyncIterator]();
  proxy.stdin.on('error', () => {});
  async function request(id, method, params) {
    proxy.stdin.write(rpcLine({ id, method, params }));
    const reply = await Promise.race([
      (async () => {
        for (;;) {
          const next = await output.next();
          if (next.done) return null;
          const row = JSON.parse(next.value);
          if (row.id === id) return row;
        }
      })(),
      delay(5000, null, { ref: false }),
    ]);
    requireThat(reply && Object.hasOwn(reply, 'result'), instructions, 'CODEX_SKILL_ROOT');
  }
  try {
    await request(1, 'initialize', { clientInfo: { name: 'acm', version: '1' }, capabilities: { experimentalApi: true } });
    proxy.stdin.write(rpcLine({ method: 'initialized' }));
    await request(2, rootMethod, { extraRoots: [root] });
  } finally {
    proxy.stdin.end();
    read.close();
    proxy.kill();
    await done;
  }
}

export async function launchCodexSessionSkills(spec, native, args, command, options, processExit, banner) {
  const recognized = ['exec', 'e', 'review', 'app-server', 'login', 'logout', 'mcp', 'plugin', 'doctor',
    'sandbox', 'debug', 'completion', 'features', 'update', 'agents', 'remote-control'];
  const words = command.slice(0, command.includes('--') ? command.indexOf('--') : command.length);
  const subcommand = words.find((arg) => recognized.includes(arg));
  const appUtility = subcommand === 'app-server' &&
    ['daemon', 'proxy', 'generate-ts', 'generate-json-schema', 'help'].includes(words[words.indexOf('app-server') + 1]);
  const exec = subcommand === 'exec' || subcommand === 'e';
  const remote = words.some((arg) => arg === '--remote' || arg.startsWith('--remote='));
  // A standalone native app-server cannot load a named Codex profile.
  const profiled = native.args.includes('--profile') || words.some(arg =>
    arg === '-p' || arg === '--profile' || arg.startsWith('--profile='));
  if (subcommand && subcommand !== 'app-server' && (!exec || profiled || remote) || appUtility || words.includes('--help') ||
      words.includes('--version') || words.includes('-h') || words.includes('-V')) {
    return processExit(spec, args, options, banner);
  }
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cdx-'));
  let server;
  let serverDone;
  try {
    const root = path.join(stage, 'skills');
    fs.mkdirSync(root, { mode: 0o700 });
    for (const row of native.skillAdditions) stageSkill(root, row);
    if (subcommand === 'app-server') {
      const listen = words.findIndex((arg) => arg === '--listen' || arg.startsWith('--listen='));
      requireThat(listen < 0 || words[listen] === '--listen=stdio://' ||
        words[listen + 1] === 'stdio://' && words[listen] === '--listen',
      'ACM Skill delivery requires a stdio Codex app-server.', 'CODEX_SKILL_ROOT');
      return await proxyStdio(spec, args, options, root);
    }
    requireThat(!remote,
      'ACM Skill delivery requires a new local Codex server.', 'CODEX_SKILL_ROOT');
    const socket = path.join(stage, 'control.sock');
    server = nativeChild(spec, [...native.args, 'app-server', '--listen', 'unix://' + socket],
      options, ['ignore', 'ignore', 'inherit']);
    serverDone = completed(server);
    for (let attempt = 0; attempt < 50 && !fs.existsSync(socket); attempt++) {
      const result = await Promise.race([serverDone, delay(100)]);
      if (result !== undefined) break;
    }
    requireThat(fs.lstatSync(socket, { throwIfNoEntry: false })?.isSocket(), instructions, 'CODEX_SKILL_ROOT');
    await registerSocket(spec, options, socket, root);
    return await processExit(spec, ['--remote', 'unix://' + socket, ...command], options, banner);
  } finally {
    if (server) {
      server.kill();
      await serverDone.catch(() => {});
    }
    fs.rmSync(stage, { recursive: true, force: true });
  }
}
