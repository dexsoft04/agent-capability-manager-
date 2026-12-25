import { readFileSync } from 'node:fs';
import { skillOrigins } from './assembly-size.mjs';

export function readAcmVersion() {
  const readVersion = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  try {
    const { version, buildDate } = readVersion('../release.json');
    return { version: version ?? readVersion('../package.json').version, buildDate };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return readVersion('../package.json');
  }
}

export function acmVersionLabel({ version, buildDate }) {
  return `acm(${buildDate ? `${version} ${buildDate}` : version})`;
}

const sourceOptions = {
  codex: {
    '--profile': 'profile', '-p': 'profile', '--cd': 'workspace', '-C': 'workspace',
    '--add-dir': 'additional-directory', '--config': 'config-override', '-c': 'config-override',
    '--ignore-user-config': 'default-config', '--remote': 'remote',
  },
  pi: {
    '--agent-dir': 'agent-directory', '--extension': 'extension', '-e': 'extension', '--no-extensions': 'no-extensions',
    '-ne': 'no-extensions', '--skill': 'skill', '--no-skills': 'no-skills', '-ns': 'no-skills',
    '--mcp-config': 'mcp-config', '--no-mcp': 'no-mcp', '--session': 'session',
    '--session-dir': 'session-directory', '--continue': 'resume', '-c': 'resume', '--resume': 'resume', '-r': 'resume',
  },
  claude: {
    '--add-dir': 'additional-directory', '--settings': 'settings', '--setting-sources': 'setting-sources',
    '--mcp-config': 'mcp-config', '--strict-mcp-config': 'strict-mcp-config', '--plugin-dir': 'plugin-directory',
    '--plugin-url': 'plugin-url', '--worktree': 'worktree', '-w': 'worktree', '--bare': 'bare',
    '--resume': 'resume', '-r': 'resume', '--continue': 'resume', '-c': 'resume',
  },
  dsh: { '--profile': 'profile', '--patch': 'config-override' },
};
const shownValues = new Set(['profile', 'workspace', 'additional-directory', 'agent-directory', 'extension',
  'skill', 'session-directory', 'plugin-directory', 'setting-sources']);
const inlineOrPath = new Set(['config-override', 'mcp-config', 'settings', 'remote', 'plugin-url', 'session']);
const formatOptions = new Set(['--mode', '--output-format', '--input-format']);
const protocolFormats = new Set(['json', 'rpc', 'stream-json', 'acp']);
const silentOptions = new Map([
  ['-p', 'print'], ['--print', 'print'], ['--json', 'json'], ['--jsonl', 'jsonl'], ['--headless', 'headless'],
  ['--acp', 'acp'], ['--rpc', 'rpc'], ['--stdio', 'stdio'], ['--version', 'version'], ['-v', 'version'],
  ['-V', 'version'], ['--help', 'help'], ['-h', 'help'],
]);

// Describe known sources and protocol modes without interpreting the native command line as a whole.
export function describeNativeArgs(program, argv) {
  const name = program.split(/[\\/]/).at(-1).toLowerCase().replace(/\.exe$/, '');
  const sources = [];
  let mode, foundPositional = false;
  for (let i = 0; i < argv.length && argv[i] !== '--'; i++) {
    const arg = argv[i];
    const equals = arg.indexOf('=');
    let option = equals < 0 ? arg : arg.slice(0, equals);
    let value = equals < 0 ? undefined : arg.slice(equals + 1);
    const short = name === 'codex' && /^(-[pCcmi])(.+)$/.exec(arg);
    if (short) {
      option = short[1];
      value = short[2].replace(/^=/, '');
    }
    const options = Object.hasOwn(sourceOptions, name) ? sourceOptions[name] : {};
    const kind = Object.hasOwn(options, option) ? options[option] : undefined;
    if (kind || formatOptions.has(option) || /^(?:--model|-m|--image|-i|--listen)$/.test(option)) {
      const takesValue = shownValues.has(kind) || inlineOrPath.has(kind) || !kind;
      if (takesValue && value === undefined && argv[i + 1] && !argv[i + 1].startsWith('-')) value = argv[++i];
      if (kind) sources.push({ option, kind, ...(shownValues.has(kind) && value && { value }) });
      if (formatOptions.has(option) && protocolFormats.has(value)) mode ??= value;
      if (name === 'dsh' && kind === 'profile' && ['acp', 'headless'].includes(value)) mode ??= value;
    } else if (silentOptions.has(option)) {
      mode ??= silentOptions.get(option);
    } else if (!foundPositional && !arg.startsWith('-')) {
      foundPositional = true;
      if (name === 'codex' && ['app-server', 'exec', 'e'].includes(arg)) mode ??= arg === 'e' ? 'exec' : arg;
      if ((name === 'pi' && arg === 'rpc') || (name === 'dsh' && ['acp', 'headless'].includes(arg))) mode ??= arg;
    }
  }
  return { ...(mode && { mode }), sources };
}

const escapeControls = value => value.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
  `\\u{${char.codePointAt(0).toString(16)}}`);

export function launchBanner(program, argv, selection, quiet, ambient = process.env, streams = process) {
  if (!selection || quiet || ambient.ACM_QUIET === '1') return;
  const { mode, sources } = describeNativeArgs(program, argv);
  if (ambient.ACM_BANNER !== '1' && !(streams.stdin.isTTY && streams.stdout.isTTY && streams.stderr.isTTY &&
      !mode)) return;
  const { names, dotenvPath, source } = selection;
  const prefix = `▶ ${acmVersionLabel(readAcmVersion())}`;
  const shownPath = dotenvPath && escapeControls(dotenvPath);
  const origin = source === 'cli' ? (shownPath ? `--env, .env ${shownPath}` : '--env') :
    source === 'dotenv' ? shownPath : 'ACM_ENVS';
  const label = names.length ? `env=${names.join(',')} (${origin})` : 'env=none';
  const annotations = [mode && `mode=${mode}`, ...sources.map(({ option, value }) =>
    value === undefined ? option : `${option}=${escapeControls(value)}`)].filter(Boolean);
  const native = annotations.length ? ` native=[${annotations.join(', ')}]` : '';
  return size => {
    if (!dotenvPath && !names.length && !mode && !sources.length && !size) return;
    const fields = [];
    if (size?.skills?.visible !== undefined) {
      const parts = skillOrigins.flatMap(origin => {
        const count = size.skills.byOrigin[origin]?.visible;
        return count ? [`${origin} ${count}`] : [];
      });
      fields.push(`skills ${size.skills.visible}${parts.length ? ` (${parts.join(' · ')})` : ''}`);
    }
    if (size?.mcp) fields.push(`mcp ${size.mcp.servers}${size.mcp.tools === undefined ? '' : `/${size.mcp.tools}`}`);
    if (size?.contextBytes !== undefined) {
      const bytes = size.contextBytes;
      fields.push(`ctx ~${bytes < 1000 ? `${bytes} B` : `${(bytes / 1000).toFixed(1)} KB`}`);
    }
    streams.stderr.write(`${prefix} ${label}${native}\n${fields.length ? `▶ ${fields.join(' · ')}\n` : ''}`);
  };
}
