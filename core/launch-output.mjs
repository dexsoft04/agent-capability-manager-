const sourceLabels = { cli: '命令行', dotenv: '.env', process: '进程环境' };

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
  const shownPath = dotenvPath?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char =>
    `\\u{${char.codePointAt(0).toString(16)}}`);
  const file = shownPath ? `.env ${shownPath}` : '无 .env';
  const env = names.length ? `env ${names.join(',')} (来自 ${sourceLabels[source]})` :
    `env ${source ? `未选择 (来自 ${sourceLabels[source]})` : '未配置'}`;
  return () => streams.stderr.write(`ACM · ${file} · ${env}\n`);
}
