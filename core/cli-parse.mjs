import { engines, isId, requireThat } from './config.mjs';
import { codexProfileOption, isCodexProfile } from './adapters.mjs';
import { skillOrigins } from './assembly-size.mjs';
import { commands, root } from './cli-commands.mjs';
import { findCommand } from './cli-help.mjs';
import { engineEntry } from './engine-entry.mjs';

const isOption = item => item.name.startsWith('--') && item.name !== '--help';
const optionsOf = parameters => new Map(parameters.filter(isOption).map(item => [item.name, item]));
const optionFor = (options, token) => options.get(token) ??
  [...options.values()].find(item => item.aliases.some(alias => alias.name === token));

function parse(command, args, launch = false) {
  const { name: action, parameters, syntax } = command;
  const options = optionsOf([...parameters, ...(syntax?.hidden ?? [])]);
  const opts = {};
  let prompt, previewArgv;
  while (args.length) {
    const token = args.shift();
    if (action === 'init') {
      requireThat(['--env', '--json'].includes(token), 'Use acm init or acm init --env NAME.', 'USAGE');
    }
    if (token === '--') {
      if (action === 'preview' && (opts.engine || opts.entry)) previewArgv = nativeArgv(args);
      else {
        requireThat(action === 'run' && args.length === 1, '-- 后只接受一个 prompt，或用 preview --engine 标注原生参数', 'USAGE');
        [prompt] = args;
      }
      break;
    }
    const profile = codexProfileOption(token);
    if (profile) {
      requireThat(options.has('--profile') && !Object.hasOwn(opts, 'codexProfile'), '仅 Codex 选择命令接受一次引擎 profile 选项', 'USAGE');
      opts.codexProfile = profile[1] ?? profile[2] ?? args.shift();
      requireThat(isCodexProfile(opts.codexProfile), '引擎 profile 名须为安全的单段文件名，不能传路径', 'USAGE');
      continue;
    }
    const option = optionFor(options, token);
    const key = option?.name.slice(2);
    const multiple = key === 'env' && (launch || option.repeatable);
    requireThat(!/^--bot(?:=|$)/.test(token), '不再接受 --bot；请审阅旧 Bot 覆盖/限制后改选 --env 或 --project。见 docs/configuration.md', 'BOT_MIGRATION');
    requireThat(token.startsWith('--') && option && (multiple || !Object.hasOwn(opts, key)), '不支持或重复的命令参数', 'USAGE');
    if (option.type === 'boolean') opts[key] = true;
    else {
      requireThat(args.length && !args[0].startsWith('--') && args[0].length > 0, `--${key} 缺少参数`, 'USAGE');
      if (multiple) (opts.env ??= []).push(args.shift());
      else opts[key] = args.shift();
    }
  }
  const required = [...options.values()].filter(item => item.required).map(item => item.name.slice(2));
  for (const key of [...required, ...(syntax?.required ?? [])]) requireThat(opts[key], `${action} requires --${key}`, 'USAGE');
  return { run: command.run, opts, prompt, previewArgv };
}

function parsePortable({ name, parameters, run }, args) {
  const action = name === 'desc' ? 'describe' : name;
  const options = optionsOf(parameters);
  const opts = {};
  const positional = parameters.find(item => item.type === 'positional');
  if (positional) {
    const value = args.shift();
    requireThat(positional.name === 'IMPORT_ID' ? Boolean(value) : isId(value), `${action} requires a valid name`, 'USAGE');
    opts.name = value;
  }
  while (args.length) {
    const token = args.shift();
    const option = optionFor(options, token);
    const key = option?.name.slice(2);
    requireThat(option && !Object.hasOwn(opts, key), 'Unsupported or repeated option', 'USAGE');
    if (option.type === 'boolean') opts[key] = true;
    else {
      requireThat(args.length && args[0] && !args[0].startsWith('-'), `--${key} requires an argument`, 'USAGE');
      opts[key] = args.shift();
    }
  }
  requireThat(['json', 'names', 'long'].filter(key => opts[key]).length <= 1, '--names, --long and --json cannot be used together', 'USAGE');
  requireThat(opts.origin === undefined || [...skillOrigins, 'self-developed'].includes(opts.origin),
    '--origin must be self, third-party, plugin, or official', 'USAGE');
  requireThat(opts.engine === undefined || ['codex', 'pi', 'claude'].includes(opts.engine),
    'Check accepts codex, pi, or claude.', 'USAGE');
  requireThat(!opts.yes || !opts['dry-run'], '--yes and --dry-run cannot be used together', 'USAGE');
  for (const option of options.values()) {
    if (option.required) requireThat(opts[option.name.slice(2)], `${action} requires ${option.name}`, 'USAGE');
  }
  return { run, opts: { ...opts, dryRun: opts['dry-run'] } };
}

function nativeArgv(args) {
  requireThat(args.every(arg => typeof arg === 'string' && !arg.includes('\0')),
    'Native arguments must be strings without NUL characters.', 'LAUNCH_SYNTAX');
  return args;
}

export function parseEntry(args) {
  const [action, ...rest] = args;
  const command = findCommand(commands, action);
  if (command) {
    const alternate = command.syntax?.alternate;
    if (alternate && (!rest.length || alternate.parameters.some(item => item.name !== '--json' && rest.includes(item.name)))) {
      return parsePortable({ name: command.name, ...alternate }, rest);
    }
    return command.syntax?.portable ? parsePortable(command, rest) : parse(command, rest);
  }
  const boundary = args.indexOf('--');
  const program = args[boundary + 1];
  requireThat(boundary >= 0 && program && !program.startsWith('-'),
    'Expected acm [--quiet] [--env NAME] -- PROGRAM [native arguments...].', 'LAUNCH_SYNTAX');
  const entry = engineEntry(program);
  const prefix = args.slice(0, boundary);
  const agentArgv = nativeArgv(args.slice(boundary + 2));
  if ((!engines.includes(program) || program === 'dsh') && !entry) {
    const env = [];
    let quiet = false;
    while (prefix.length) {
      const flag = prefix.shift();
      if (flag === '--quiet' && !quiet) {
        quiet = true;
        continue;
      }
      const names = prefix.shift();
      requireThat(flag === '--env' && names && !names.startsWith('-'),
        'Ordinary programs accept --env NAME and --quiet before --.', 'LAUNCH_SYNTAX');
      env.push(names);
    }
    return { run: commands.run.run, opts: { env: env.length ? env : undefined, quiet }, program, agentArgv };
  }
  const options = optionsOf(root.parameters.filter(item => !['--advanced', '--version', '--json'].includes(item.name)));
  const normalized = [];
  while (prefix.length) {
    const flag = prefix.shift();
    const option = optionFor(options, flag);
    requireThat(option, '首个 -- 之前只能使用 ACM 启动选项；原生参数请放在 AGENT 之后', 'LAUNCH_SYNTAX');
    normalized.push(option.name);
    if (option.type !== 'boolean') {
      requireThat(prefix.length && !prefix[0].startsWith('-'), `${flag} 缺少 ACM 参数`, 'LAUNCH_SYNTAX');
      normalized.push(prefix.shift());
    }
  }
  return { ...parse(commands.run, [...normalized, '--engine', entry?.engine ?? program], true), entry, program, agentArgv };
}
