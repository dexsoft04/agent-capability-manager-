#!/usr/bin/env node
import { AcmError, requireThat } from '../core/config.mjs';
import { commands, root, showVersion } from '../core/cli-commands.mjs';
import { helpRequest, normalizeOutputArgs } from '../core/cli-help.mjs';
import { parseEntry } from '../core/cli-parse.mjs';

const io = { redact: value => value };
let humanErrors = false;
async function main() {
  requireThat(Number(process.versions.node.split('.')[0]) >= 22, '需要 Node.js 22 或更新版本');
  const output = root.parameters.find(({ name }) => name === '--json');
  const args = normalizeOutputArgs(process.argv.slice(2), requireThat, output);
  const boundary = args.indexOf('--');
  const prefix = boundary === -1 ? args : args.slice(0, boundary);
  humanErrors = (!args.length || args[0] === 'describe' || Object.hasOwn(commands, args[0]) && !['run', 'help'].includes(args[0])) &&
    !prefix.includes('--json');
  if (!args.length) return root.run();
  if (args.length === 1 && args[0] === '--version') return showVersion();
  const help = helpRequest(args, root, commands, requireThat, { advancedHelp: true, helpCommand: true });
  if (help) return commands.help.run(help);
  const { run, ...invocation } = parseEntry(args);
  const status = await run(invocation, io);
  if (status !== undefined) process.exitCode = status;
}

try { await main(); } catch (error) {
  // Never echo engine stderr, child environment or raw exceptions containing arbitrary paths/content.
  const safe = error instanceof AcmError ? error : new AcmError('IO', '本机操作失败；检查路径、权限和文件状态');
  const message = io.redact(safe.message);
  console.error(humanErrors ? `ACM ${safe.code}: ${message}` : JSON.stringify({ error: { code: safe.code, message } }));
  process.exitCode = { PROGRAM_NOT_FOUND: 127, PROGRAM_EXEC: 126 }[safe.code] ?? 2;
}
