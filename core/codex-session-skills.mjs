import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { probeExecutableVersion } from './adapters.mjs';
import { AcmError, requireThat } from './config.mjs';
import { parentDirs } from './native-discovery.mjs';
import { nativeLaunchArgs } from './native-launch.mjs';

const windows = process.platform === 'win32';

function stageSkill(root, { id, file, mode, explicit }) {
  let bytes = 24 * 1024 * 1024, entries = 1000;
  const link = (source, dest) => {
    if (!windows) return fs.symlinkSync(source, dest);
    const copy = (from, to) => {
      const st = fs.lstatSync(from);
      requireThat(--entries >= 0 && (st.isDirectory() || st.isFile()),
        'Codex Skill has an unsafe or oversized Windows support tree.', 'CODEX_SKILL_ROOT');
      if (st.isDirectory()) {
        fs.mkdirSync(to, { mode: 0o700 });
        for (const name of fs.readdirSync(from)) copy(path.join(from, name), path.join(to, name));
      } else {
        requireThat((bytes -= st.size) >= 0, 'Codex Skill exceeds the session size limit.', 'CODEX_SKILL_ROOT');
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
      }
    };
    copy(source, dest);
  };
  const source = path.dirname(file);
  const target = path.join(root, id);
  fs.mkdirSync(target, { mode: 0o700 });
  fs.copyFileSync(file, path.join(target, 'SKILL.md'), fs.constants.COPYFILE_EXCL);
  for (const entry of fs.readdirSync(source)) {
    if (entry === 'SKILL.md' || entry === 'agents') continue;
    link(path.join(source, entry), path.join(target, entry));
  }
  const sourceAgents = path.join(source, 'agents');
  const targetAgents = path.join(target, 'agents');
  if (mode !== 'explicit' || explicit) {
    if (fs.existsSync(sourceAgents)) link(sourceAgents, targetAgents);
    return;
  }
  fs.mkdirSync(targetAgents, { mode: 0o700 });
  let content = '';
  if (fs.existsSync(sourceAgents)) {
    for (const name of fs.readdirSync(sourceAgents)) {
      const original = path.join(sourceAgents, name);
      if (name === 'openai.yaml') content = fs.readFileSync(original, 'utf8');
      else link(original, path.join(targetAgents, name));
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

// Only the option arity is needed here. Codex still validates the native argv.
const nativeValues = Object.fromEntries([
  ['profile', 'p'], ['cd', 'C'], ['config', 'c'], ['model', 'm'], ['image', 'i'],
  ['output-last-message', 'o'], ['sandbox', 's'],
  ...['add-dir', 'approvals-reviewer', 'color', 'cyber-access-program', 'disable', 'effort',
    'enable', 'env', 'listen', 'local-provider', 'output-schema', 'reasoning-summary',
    'remote', 'remote-auth-token-env', 'service-tier', 'thread-source', 'verbosity', 'web-search'].map(name => [name]),
].map(([name, short]) => [name, short ? { type: 'string', short } : { type: 'string' }]));

function nativeCommandTokens(command) {
  const { tokens } = parseArgs({ args: command, allowPositionals: true, strict: false, tokens: true, options: nativeValues });
  const end = tokens.findIndex(token => token.kind === 'option-terminator');
  return end < 0 ? tokens : tokens.slice(0, end);
}

function disabledWebSearchOption(tokens, flags, execIndex) {
  const searches = flags.filter(token => token.name === 'web-search');
  const [search] = searches;
  if (searches.length !== 1 || search.index <= execIndex || search.value !== 'disabled') return;
  // The startup setting has been verified for new threads. Leave nested commands,
  // competing search options, and ambiguous option boundaries to native parsing.
  if (tokens.some(token => token.kind === 'positional' && token.index > execIndex &&
    ['resume', 'fork', 'review', 'help'].includes(token.value))) return;
  if (flags.some(token => token.name === 'image' || token.name === 'search' ||
      token.inlineValue === false && token.value?.startsWith('--') ||
      token.name === 'config' && /^\s*=?\s*web_search\s*(?:=|$)/.test(token.value))) return;
  return search;
}

function metadata(stat, file) {
  try { return stat(file, { throwIfNoEntry: false }); } catch { return undefined; }
}

function nativeGitCwd(cwd, requested) {
  try {
    const base = fs.realpathSync.native(cwd);
    if (requested === undefined) return base;
    const logical = path.resolve(base, requested);
    const physical = fs.realpathSync.native(path.isAbsolute(requested) ? requested : base + '/' + requested);
    if (!metadata(fs.statSync, physical)?.isDirectory()) return;
    // Codex keeps a logical path when it crosses a symlink below the root.
    return parentDirs(logical).some(dir => path.dirname(path.dirname(dir)) !== path.dirname(dir) &&
      metadata(fs.lstatSync, dir)?.isSymbolicLink()) ? logical : physical;
  } catch {
    // Leave invalid working-directory arguments to native Codex.
    return undefined;
  }
}

function nativeGitEntry(cwd) {
  // Codex 0.180 walks ancestors and accepts a non-directory .git or a
  // directory with HEAD. git rev-parse implements a different contract.
  return parentDirs(cwd).some(dir => {
    const entry = path.join(dir, '.git');
    const found = metadata(fs.statSync, entry);
    return found && (!found.isDirectory() || metadata(fs.statSync, path.join(entry, 'HEAD')));
  });
}

function verifyRegistered(result, root, additions) {
  const key = file => path.resolve(file).toLowerCase();
  const rows = result?.data?.flatMap(group => group.skills ?? []) ?? [];
  for (const { id } of additions) {
    const enabled = rows.filter(row => row.name === id && row.enabled);
    requireThat(enabled.length === 1 && typeof enabled[0].path === 'string' &&
      key(enabled[0].path) === key(path.join(root, id, 'SKILL.md')),
      `Codex did not select exactly one temporary source for ${id}.`, 'CODEX_SKILL_ROOT');
  }
}

async function proxyStdio(spec, args, options, root, additions) {
  const child = nativeChild(spec, args, options, ['pipe', 'pipe', 'inherit']);
  const done = completed(child);
  child.stdin.on('error', () => {});
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
  const output = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const registerId = 'acm-skills-' + randomUUID();
  const verifyId = registerId + '-verify';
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
    if (![registerId, verifyId].includes(message?.id) || message?.method) {
      process.stdout.write(line + '\n');
      return;
    }
    if (!Object.hasOwn(message, 'result')) { fail(); return; }
    if (windows && message.id === registerId) {
      child.stdin.write(rpcLine({ id: verifyId, method: 'skills/list', params: { cwds: [options.cwd], forceReload: true } }));
      return;
    }
    if (windows) {
      try { verifyRegistered(message.result, root, additions); } catch { fail(); return; }
    }
    clearTimeout(timer);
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

async function registerSocket({ socketPath, endpoint, token }, root, cwd, additions) {
  let phase = 'upgrade';
  // Codex uses a WebSocket over its Unix socket. The dispatcher routes the
  // native WebSocket's HTTP upgrade without opening a TCP listener.
  const dispatcher = {
    dispatch({ path, headers }, handler) {
      const address = endpoint && new URL(endpoint);
      const request = http.request({ ...(socketPath ? { socketPath } : { hostname: address.hostname, port: address.port }),
        path, headers, agent: false });
      if (token) request.setHeader('Authorization', `Bearer ${token}`);
      request.setHeader('Connection', 'Upgrade');
      request.setHeader('Upgrade', 'websocket');
      handler.onConnect(error => request.destroy(error));
      request.on('error', error => handler.onError(error));
      request.on('response', response => {
        response.resume();
        handler.onError(new Error('Codex refused the local WebSocket upgrade.'));
      });
      request.on('upgrade', (response, connection, head) => {
        phase = 'upgrade received';
        connection.pause();
        if (head.length) connection.unshift(head);
        handler.onUpgrade(response.statusCode, response.rawHeaders.map(value => Buffer.from(value)), connection);
        setImmediate(() => connection.resume());
      });
      request.end();
      return true;
    },
  };
  const ws = new WebSocket(endpoint ?? 'ws://localhost', { dispatcher });
  const unavailable = new AcmError('CODEX_SKILL_ROOT', instructions);
  const aborted = new AbortController();
  const rejectConnection = event => aborted.abort(event.error ?? unavailable);
  ws.addEventListener('error', rejectConnection);
  ws.addEventListener('close', rejectConnection);
  const signal = AbortSignal.any([AbortSignal.timeout(12000), aborted.signal]);
  const pending = new Map();
  ws.addEventListener('message', event => {
    let reply;
    try { reply = JSON.parse(event.data); } catch { return; }
    pending.get(reply?.id)?.(reply);
  });
  async function request(id, method, params) {
    signal.throwIfAborted();
    let rejectAborted;
    try {
      const reply = await new Promise((resolve, reject) => {
        rejectAborted = () => reject(signal.reason);
        signal.addEventListener('abort', rejectAborted, { once: true });
        pending.set(id, resolve);
        ws.send(JSON.stringify({ id, method, params }));
      });
      requireThat(Object.hasOwn(reply, 'result'), instructions, 'CODEX_SKILL_ROOT');
      return reply.result;
    } finally {
      pending.delete(id);
      signal.removeEventListener('abort', rejectAborted);
    }
  }
  try {
    await once(ws, 'open', { signal });
    phase = 'initialize';
    await request(1, 'initialize', { clientInfo: { name: 'acm', version: '1' }, capabilities: { experimentalApi: true } });
    ws.send(JSON.stringify({ method: 'initialized' }));
    phase = 'extra roots';
    await request(2, rootMethod, { extraRoots: [root] });
    if (windows) {
      phase = 'skill catalog';
      verifyRegistered(await request(3, 'skills/list', { cwds: [cwd], forceReload: true }), root, additions);
    }
  } catch (error) {
    const reason = error.cause ?? error;
    throw new AcmError('CODEX_SKILL_ROOT', `${instructions} ${phase}: ${reason.message}`);
  } finally {
    ws.close();
  }
}

async function windowsEndpoint(server, done) {
  const log = createInterface({ input: server.stderr, crlfDelay: Infinity });
  const signal = AbortSignal.timeout(12000);
  try {
    const endpoint = await Promise.race([new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      log.on('line', line => {
        const match = /^\s*listening on: ws:\/\/127\.0\.0\.1:(\d{1,5})\s*$/.exec(line);
        if (match && Number(match[1]) > 0 && Number(match[1]) <= 65535) resolve(`ws://127.0.0.1:${match[1]}`);
        else process.stderr.write(line + '\n');
      });
    }), done.then(() => { throw new Error('the app-server exited'); })]);
    return endpoint;
  } catch (error) {
    throw new AcmError('CODEX_SKILL_ROOT', `${instructions} Windows listener: ${error.message}`);
  } finally {
    log.close();
    server.stderr.pipe(process.stderr, { end: false });
  }
}

export async function launchCodexSessionSkills(spec, native, args, command, options, processExit, banner, verifyHooks) {
  const recognized = ['exec', 'e', 'review', 'app-server', 'login', 'logout', 'mcp', 'plugin', 'doctor',
    'sandbox', 'debug', 'completion', 'features', 'update', 'agents', 'remote-control'];
  const tokens = nativeCommandTokens(command);
  const first = tokens.find(token => token.kind === 'positional');
  const subcommand = recognized.includes(first?.value) ? first.value : undefined;
  const flags = tokens.filter(token => token.kind === 'option');
  const option = name => flags.find(token => token.name === name);
  const has = name => flags.some(token => token.name === name && token.value === undefined);
  const appUtility = subcommand === 'app-server' &&
    ['daemon', 'proxy', 'generate-ts', 'generate-json-schema', 'help'].includes(command[first.index + 1]);
  const exec = subcommand === 'exec' || subcommand === 'e';
  const externalSession = option('remote') || option('cloud');
  const profile = native.args.includes('--profile') || option('profile');
  const localClient = (!subcommand || exec) && !externalSession && !profile;
  if (subcommand !== 'app-server' && !localClient || appUtility ||
      flags.some(token => ['--help', '--version', '-h', '-V'].includes(token.rawName))) {
    // Keep independent filters, but not those whose replacement will not be registered.
    const passthrough = native.unstagedArgs ? nativeLaunchArgs(native.unstagedArgs, undefined, command) : args;
    return processExit(spec, passthrough, options, () => {
      verifyHooks?.();
      banner();
    });
  }
  const startup = flags.filter(token => ['config', 'enable', 'disable'].includes(token.name) && typeof token.value === 'string');
  if (windows) requireThat(!startup.some(token => token.name === 'config' && /^(?:\s|["'])*skills(?:["'\s.]|=)/.test(token.value)),
    'Cannot override Codex Skill configuration while selecting Windows session Skills.', 'CODEX_SKILL_ROOT');
  const search = exec ? disabledWebSearchOption(tokens, flags, first.index) : undefined;
  const moved = new Set();
  const moveToServer = token => {
    moved.add(token.index);
    if (!token.inlineValue) moved.add(token.index + 1);
  };
  const explainConflict = (explainSearch) => {
    const conflicts = exec ? [
      has('ephemeral') && '--ephemeral',
      explainSearch && option('web-search')?.value === 'disabled' && '--web-search disabled',
    ].filter(Boolean) : [];
    if (conflicts.length) process.stderr.write(
      `ACM: Cannot use ${conflicts.join(' and ')} with the selected session Skills in Codex exec. These options use local exec, and ACM delivers the selected Skills through a private app server.\n`);
  };
  const cwdOptions = flags.filter(token => token.name === 'cd');
  const cwdOption = cwdOptions[0];
  const requestedCwd = cwdOption?.rawName === '-C' && cwdOption.inlineValue
    ? cwdOption.value?.replace(/^=/, '') : cwdOption?.value;
  const validCwd = !cwdOptions.length || cwdOptions.length === 1 && requestedCwd &&
    (cwdOption.inlineValue || !requestedCwd.startsWith('-'));
  const checkGit = exec && validCwd && !option('skip-git-repo-check') && !has('worktree') &&
    !has('dangerously-bypass-approvals-and-sandbox') && !has('yolo');
  const failsGitCheck = () => {
    if (!checkGit) return false;
    const checkCwd = nativeGitCwd(options.cwd, requestedCwd);
    if (!checkCwd || nativeGitEntry(checkCwd)) return false;
    explainConflict(!search);
    process.stderr.write('Not inside a trusted directory and --skip-git-repo-check was not specified.\n');
    return true;
  };
  if (failsGitCheck()) return 1;
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'acm-cdx-'));
  let server;
  let serverDone;
  const consoleSignals = windows ? ['SIGINT', 'SIGBREAK'] : [];
  const interrupt = () => server?.kill();
  for (const signal of consoleSignals) process.on(signal, interrupt);
  try {
    const root = path.join(stage, 'skills');
    fs.mkdirSync(root, { mode: 0o700 });
    for (const row of native.skillAdditions) stageSkill(root, row);
    if (subcommand === 'app-server') {
      const listen = option('listen');
      requireThat(!listen || listen.value === 'stdio://',
      'ACM Skill delivery requires a stdio Codex app-server.', 'CODEX_SKILL_ROOT');
      verifyHooks?.();
      return await proxyStdio(spec, args, options, root, native.skillAdditions);
    }
    const socket = path.join(stage, 'control.sock');
    verifyHooks?.();
    const serverArgs = [...native.args];
    if (search && probeExecutableVersion(spec, 'codex', { ambient: options.env, temp: stage }) === '0.180.0') {
      serverArgs.push('-c', 'web_search="disabled"');
      moveToServer(search);
    }
    let remote, clientOptions = options;
    if (windows) {
      requireThat(!option('remote-auth-token-env'), 'The selected Skills need an ACM-owned local Codex connection.', 'CODEX_SKILL_ROOT');
      const token = randomBytes(32).toString('hex');
      const tokenName = `ACM_CODEX_WS_${randomBytes(12).toString('hex').toUpperCase()}`;
      const digest = createHash('sha256').update(token).digest('hex');
      const serverOwned = /^(?:\s|["'])*(?:model(?:_provider|_providers)?|features|mcp_servers|hooks|web_search|memories|analytics)(?:["'\s.]|=)/;
      for (const token of startup) if (token.name !== 'config' || serverOwned.test(token.value)) moveToServer(token);
      const nativeStartup = startup.flatMap(({ name, value }) => [`--${name}`, value]);
      server = nativeChild(spec, [...serverArgs, 'app-server', ...nativeStartup, '--listen', 'ws://127.0.0.1:0',
        '--ws-auth', 'capability-token', '--ws-token-sha256', digest], options, ['ignore', 'ignore', 'pipe']);
      serverDone = completed(server);
      const endpoint = await windowsEndpoint(server, serverDone);
      await registerSocket({ endpoint, token }, root, options.cwd, native.skillAdditions);
      clientOptions = { ...options, env: { ...options.env, [tokenName]: token } };
      remote = ['--remote', endpoint, '--remote-auth-token-env', tokenName];
    } else {
      server = nativeChild(spec, [...serverArgs, 'app-server', '--listen', 'unix://' + socket],
        options, ['ignore', 'ignore', 'inherit']);
      serverDone = completed(server);
      for (let attempt = 0; attempt < 50 && !fs.existsSync(socket); attempt++) {
        const result = await Promise.race([serverDone, delay(100)]);
        if (result !== undefined) break;
      }
      requireThat(fs.statSync(socket, { throwIfNoEntry: false })?.isSocket(),
        `Codex did not start its private skill socket (exit ${server.exitCode ?? 'running'}).`, 'CODEX_SKILL_ROOT');
      await registerSocket({ socketPath: socket }, root);
      remote = ['--remote', 'unix://' + socket];
    }
    if (failsGitCheck()) return 1;
    const split = exec ? first.index + 1 : 0;
    const forward = (part, start) => part.filter((_, index) => !moved.has(start + index));
    return await processExit(spec, [...forward(command.slice(0, split), 0), ...remote,
      ...forward(command.slice(split), split)], clientOptions, () => {
      explainConflict(!search || !moved.has(search.index));
      banner();
    });
  } finally {
    if (server) {
      server.kill();
      await serverDone.catch(() => {});
    }
    for (const signal of consoleSignals) process.off(signal, interrupt);
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
