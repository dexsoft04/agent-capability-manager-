import { readFileSync } from 'node:fs';

export function readAcmVersion() {
  const readVersion = file => JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8')).version;
  try {
    return readVersion('../release.json');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return readVersion('../package.json');
  }
}

function isStructured(program, argv) {
  const separator = argv.indexOf('--');
  const options = separator < 0 ? argv : argv.slice(0, separator);
  const name = program.split(/[\\/]/).at(-1).replace(/\.exe$/i, '');
  return options.some((arg, index) =>
    (name !== 'codex' && arg === '-p') ||
    /^(?:--print|--json|--jsonl|--headless|--acp|--rpc|--stdio|--version|--help|-h|-v|-V)(?:=|$)/.test(arg) ||
    /^(?:--mode|--output-format|--input-format)=(?:json|rpc|stream-json)$/.test(arg) ||
    /^(?:--mode|--output-format|--input-format)$/.test(arg) &&
      /^(?:json|rpc|stream-json)$/.test(options[index + 1]) ||
    (name === 'codex' && /^(?:app-server|exec|e)$/.test(arg)) ||
    (name === 'pi' && arg === 'rpc') ||
    (name === 'dsh' && /^(?:acp|headless|--profile=(?:acp|headless))$/.test(arg)));
}

export function launchBanner(program, argv, selection, quiet, ambient = process.env, streams = process) {
  if (!selection || quiet || ambient.ACM_QUIET === '1') return;
  if (ambient.ACM_BANNER !== '1' && !(streams.stdin.isTTY && streams.stdout.isTTY && streams.stderr.isTTY &&
      !isStructured(program, argv))) return;
  const { names, dotenvPath, source } = selection;
  if (!dotenvPath && !names.length) return;
  const prefix = `▶ acm(${readAcmVersion()})`;
  if (!names.length) return () => streams.stderr.write(`${prefix} env=none\n`);
  const shownPath = dotenvPath?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
    `\\u{${char.codePointAt(0).toString(16)}}`);
  const origin = source === 'cli' ? (shownPath ? `--env, .env ${shownPath}` : '--env') :
    source === 'dotenv' ? shownPath : 'ACM_ENVS';
  return () => streams.stderr.write(`${prefix} env=${names.join(',')} (${origin})\n`);
}
