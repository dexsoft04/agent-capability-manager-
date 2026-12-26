export const alias = (name, deprecated = false) => ({ name, deprecated });
export const parameter = (name, type, description, {
  required = false, defaultValue = null, aliases = [],
} = {}) => ({ name, type, description, required, default: defaultValue, aliases });
export const helpOption = parameter('--help', 'boolean', 'Show help without running the command.',
  { defaultValue: false, aliases: [alias('-h')] });
const porcelainFlags = ['--porcelain', '--porcelain=v1', '--porcelain=1'];
export const jsonOption = parameter('--json', 'boolean', 'Write machine-readable v1 JSON to stdout.',
  { defaultValue: false, aliases: porcelainFlags.map(name => alias(name)) });

export function normalizeOutputArgs(argv, fail, output = jsonOption) {
  const boundary = argv.indexOf('--');
  return argv.map((arg, index) => {
    if ((boundary >= 0 && index >= boundary) || !/^--porcelain(?:=|$)/.test(arg)) return arg;
    fail(output.aliases.some(({ name }) => name === arg), 'Unsupported porcelain format. Use --porcelain=v1.', 'USAGE');
    return output.name;
  });
}

export function findCommand(commands, name) {
  return Object.hasOwn(commands, name) ? commands[name] :
    Object.values(commands).find(entry => entry.aliases?.some(item => item.name === name));
}

export function helpRequest(argv, root, commands, fail, { helpCommand = false, advancedHelp = false } = {}) {
  const firstBoundary = argv.indexOf('--');
  const prefix = firstBoundary < 0 ? argv : argv.slice(0, firstBoundary);
  const [first, ...tail] = prefix;
  const named = helpCommand && first === 'help';
  const flags = new Set(['--help', '-h', '--json']);
  if (advancedHelp) {
    flags.add('--advanced');
    flags.add('--all');
  }
  const wantsHelp = prefix.some(value => value === '--help' || value === '-h');
  if (!named && !wantsHelp) return;
  const names = (named ? tail : prefix).filter(value => !flags.has(value));
  const optionTokens = (named ? tail : prefix).filter(value => flags.has(value));
  const target = names[0] ?? (named && wantsHelp ? 'help' : undefined);
  const command = target === undefined ? root : findCommand(commands, target);
  const count = flag => optionTokens.filter(value => value === flag).length;
  const advanced = count('--advanced') + count('--all');
  fail(command && firstBoundary < 0 && names.length <= 1 && count('--json') <= 1 && count('--help') + count('-h') <= 1 &&
    (!advanced || advanced === 1 && command === root),
    'Use --help [--json] for general help or COMMAND --help [--json] for command help.', 'USAGE');
  return { command, json: optionTokens.includes('--json'), advanced: Boolean(advanced) };
}

export function printHelp({ command, json, advanced }, { root, commands, exitCodes, advancedGroups }) {
  const { run, syntax, ...description } = command;
  const page = {
    schemaVersion: 1,
    ...description,
    aliases: command.aliases ?? [],
    outputFields: command.outputFields ?? [],
    exitCodes,
    commands: command === root ? Object.values(commands).map(({ name, summary, aliases = [] }) => ({ name, summary, aliases })) : [],
  };
  if (json) return console.log(JSON.stringify(page, null, 2));
  if (advanced && advancedGroups) {
    return console.log([...Object.entries(advancedGroups).flatMap(([group, names]) => [group,
      ...names.map(name => `  ${name.padEnd(13)} ${commands[name].summary}`)]),
    'Run acm COMMAND --help for usage and examples.'].join('\n'));
  }
  const lines = [page.summary, '', 'Usage', ...page.usage.map(line => '  ' + line)];
  if (page.aliases.length) lines.push('', 'Aliases', ...page.aliases.map(item =>
    '  ' + item.name + (item.deprecated ? ' (deprecated)' : '')));
  if (page.commands.length) lines.push('', advanced ? 'Advanced commands' : 'Commands',
    ...page.commands.map(({ name, summary }) => `  ${name.padEnd(13)} ${summary}`));
  if (page.parameters.length) lines.push('', 'Parameters', ...page.parameters.map(item => {
    const aliases = item.aliases.map(({ name, deprecated }) => ', ' + name + (deprecated ? ' (deprecated)' : '')).join('');
    const annotation = item.required ? ' (required)' : item.default === null || item.default === false ? '' :
      ` (default: ${item.default})`;
    return `  ${item.name}${aliases}  ${item.description}${annotation}`;
  }));
  if (page.outputFields.length) lines.push('', 'Output fields', ...page.outputFields.map(({ name, aliases }) =>
    '  ' + name + aliases.map(item => ', ' + item.name + (item.deprecated ? ' (deprecated)' : '')).join('')));
  lines.push('', `Read-only: ${page.readOnly ? 'yes' : 'no'}`,
    `ACM configuration: ${page.requiresConfig}`, `Key retrieval authorization: ${page.requiresKeyAuthorization}`,
    '', 'Exit codes', ...page.exitCodes.map(({ code, description }) => `  ${code ?? 'native'}  ${description}`),
    '', 'Examples', ...page.examples.map(line => '  ' + line));
  for (const [label, features] of [['Features', page.features], ['Planned features', page.planned]]) {
    if (!features?.length) continue;
    lines.push('', label, ...features.flatMap(feature => [
      `  ${feature.summary}${feature.status === 'planned' ? ` (task ${feature.task})` : ''}`,
      ...feature.parameters.flatMap(item => item.syntax.map(syntax => '    ' + syntax)),
      ...feature.details.map(detail => '    ' + detail),
    ]));
  }
  console.log(lines.join('\n'));
}
