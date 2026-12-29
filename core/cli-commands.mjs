import { alias, helpOption, jsonOption, parameter, printHelp } from './cli-help.mjs';
import { printCurrentSelection } from './cli-start.mjs';
import { acmVersionLabel, readAcmVersion } from './launch-output.mjs';
import { assetPath, init, linkAsset, rollback, runDistribution, runPortable } from './cli-operations.mjs';
import { runEngineDoctor, runPlan } from './cli-plan.mjs';

const option = (name, description, settings) => parameter('--' + name, 'string', description, settings);
const toggle = (name, description, aliases = []) =>
  parameter('--' + name, 'boolean', description, { defaultValue: false, aliases });
const positional = (name, description, required = true) => parameter(name, 'positional', description, { required });

const env = option('env', 'Select a named ACM env. Omit it to use only the common layer.');
const projectEnv = { ...env, repeatable: true,
  description: 'Select ordered ACM envs, comma-separated or repeated. Overrides ACM_ENVS from the nearest .env or caller environment.' };
const launchQuiet = toggle('quiet', 'Suppress the ACM launch banner. ACM_QUIET=1 also suppresses it. ACM_BANNER=1 opts into it without a TTY.');
const policy = option('policy', 'Select a local common TOML file.', { defaultValue: 'ACM_CONFIG_DIR/config.toml or ~/.agents/acm/config.toml' });
const device = option('device', 'Select a local device TOML file.', { defaultValue: 'ACM_DEVICE_FILE or the resolved local device.toml' });
const engine = option('engine', 'Select codex, pi, or claude.');
const workspace = option('workspace', 'Select a workspace.', { defaultValue: 'current working directory' });
const expect = option('expect', 'Require the previously reported 64-character SHA-256 digest.');
const auth = toggle('auth', 'Opt into native authentication for a supported isolated engine mode.');
const native = toggle('native', 'Opt into the bound native mode where supported.');
const dryRun = toggle('dry-run', 'Report the proposed change without writing it.');
const source = option('source', 'Browse a local asset directory.', { defaultValue: 'the installed ACM config root' });
const requiredSource = description => option('source', description, { required: true });
const locations = option('locations', 'Read explicit local asset locations from this TOML file.');
const name = positional('NAME', 'Name of the ACM env.');
const context = [policy, device, env, engine, workspace];
const withEngine = context.map(item => item === engine ? { ...item, required: true } : item);
const skill = [option('kind', 'Skill library kind (personal or third-party).', { required: true }),
  option('id', 'Skill ID to look up.', { required: true }), device];
const distribution = [option('source', 'Local asset directory. Required for initial install or when updating from a new source.'),
  expect, option('npx', 'Absolute path to the approved local npx launcher.'), dryRun,
  option('verify-source', 'Fetch and verify one declared Skill, including an already installed copy.'),
  toggle('third-party-only', 'Install declared third-party Skills without updating other assets. --expect pins the source manifest.')];
const applyFile = positional('ENV.toml', 'Read this standalone env TOML file.', false);
const portableApply = [applyFile, option('source', 'Alternative spelling for the env TOML path.'),
  option('common', 'Override the adjacent config.toml.'), option('assets', 'Override the adjacent skills/ directory.'), locations];
const legacyField = (name, previous) => [{ name, aliases: [alias(previous, true)] }];
const envField = legacyField('context.env', 'context.acmProfile');
const envListField = legacyField('envs', 'profiles');
const envCountField = legacyField('envCount', 'profiles');
const dotenvSelection = {
  name: 'dotenv-env-selection',
  status: 'supported',
  task: '251',
  summary: 'Select and merge multiple envs for launch and preview using CLI flags and ACM_ENVS.',
  commands: ['acm', 'preview'],
  parameters: [{ name: '--env', repeatable: true, syntax: ['--env NAME[,NAME...]', '--env NAME --env NAME'] }],
  selectionPrecedence: ['cli', 'dotenv', 'process'],
  details: [
    'Use the nearest .env from the launch directory through the Git worktree root, or through the filesystem root outside Git.',
    'Select names from --env, then ACM_ENVS in .env, then inherited ACM_ENVS, using the first defined source.',
    'Fall back to the common layer when no names are selected. Later envs override earlier ones, and preview reports conflicts.',
    'Other .env variables override inherited and same-named agent-key values in this launch. Values stay out of reports and logs.',
  ],
  outputFields: [
    { name: 'selection.envs', type: 'array', description: 'Ordered env names with cli, dotenv, or process sources.', aliases: [] },
    { name: 'selection.dotenvPath', type: 'string|null', description: 'Absolute path to the selected .env file, if any.', aliases: [] },
    { name: 'selection.conflicts', type: 'array', description: 'Overridden names and their earlier and later sources without embedded values.', aliases: [] },
    { name: 'launchVariables', type: 'array', description: 'Effective launch variable names and source types.', aliases: [] },
  ],
  exitCodes: [{ code: 2, kind: 'configuration', description: 'At least one explicitly selected ACM env is missing.' }],
};

function command(name, summary, usage, parameters, examples, {
  readOnly = true, requiresConfig = 'never', requiresKeyAuthorization = 'never', aliases = [], outputFields = [], planned, features,
  json = true, run, syntax,
} = {}) {
  return {
    name, summary, usage: usage.map(line => `acm ${name}${line ? ' ' + line : ''}`),
    parameters: [...parameters, helpOption, ...(json ? [jsonOption] : [])], readOnly,
    requiresConfig, requiresKeyAuthorization, aliases, outputFields, examples, ...(planned && { planned }), ...(features && { features }),
    run, syntax,
  };
}

export const commands = Object.freeze({
  init: command('init', 'Create the common configuration and optionally a named env.', ['[--env NAME] [--json]'],
    [option('env', 'Create a named env template in profiles/NAME.toml.')], ['acm init', 'acm init --env demo'],
    { readOnly: false, run: init }),
  help: command('help', 'Show general or command help.', ['[COMMAND] [--json]'],
    [positional('COMMAND', 'The command whose help should be displayed.', false)], ['acm help preview --json'], { run: showHelp }),
  list: command('list', 'List env names and descriptions.', ['[--source LOCAL_DIR] [--origin ORIGIN] [--names | --json]'], [source,
    option('origin', 'Select envs with Skill origin self, third-party, plugin or official.'),
    toggle('names', 'Write one bare name per line.'), toggle('long', 'Select the default table format.')],
  ['acm list', 'acm list --names', 'acm list --json'], { outputFields: envListField, run: runPortable('list'), syntax: { portable: true } }),
  desc: command('desc', 'Summarize an env and its configured capabilities.', ['NAME [--skills] [--mcp] [--hooks] [--source LOCAL_DIR] [--origin ORIGIN] [--json]'],
    [name, source, option('origin', 'Filter Skills by self, third-party, plugin or official. self-developed is an alias for self.'),
      toggle('skills', 'Expand Skills with invocation modes and descriptions.'), toggle('mcp', 'Expand MCP services with descriptions.'), toggle('hooks', 'Expand the Hook list.')],
    ['acm desc demodev --json', 'acm desc demodev --origin third-party'],
    { requiresConfig: 'required', aliases: [alias('describe')], run: runPortable('describe'), syntax: { portable: true } }),
  check: command('check', 'Check whether an env is ready to launch on this device.', ['NAME [--engine ENGINE] [--locations FILE.toml] [--json]'],
    [name, option('engine', 'Check a specific engine: codex, pi, or claude.'), locations], ['acm check demodev'],
    { requiresConfig: 'required', requiresKeyAuthorization: 'conditional', run: runPortable('check'), syntax: { portable: true } }),
  preview: command('preview', 'Show resolved envs, capability tables, and assembly issues.', ['[--env NAME[,NAME...]]... [ENGINE | --engine ENGINE | --entry PROGRAM] [--verbose] [--json] [-- NATIVE_ARGS...]'],
    [positional('ENGINE', 'Select codex, pi, or claude for the preview.', false),
      ...context.map(item => item === env ? projectEnv : item === engine
        ? { ...engine, description: 'Compatibility option for the positional ENGINE.' } : item),
      option('entry', 'Preview a verified native engine wrapper from PATH.'),
      toggle('verbose', 'Show absolute guidance paths, native entries and match details in the text preview.'),
      toggle('skills', 'Compatibility option. Text preview already lists all selected Skills.'),
      toggle('mcp', 'Compatibility option. Text preview already lists selected MCP services.'),
      toggle('hooks', 'Compatibility option. Text preview already lists selected Hooks and verified native registrations.'),
      toggle('hook-review-args', 'With --json, print the exact pending native Codex Hook arguments for local review.'),
      parameter('NATIVE_ARGS', 'variadic', 'Annotate native modes and loading sources from arguments passed directly to the selected engine.')],
    ['acm preview --env demo codex', 'acm preview --env demo codex --verbose', 'acm preview codex', 'acm preview --env demo', 'acm preview --json',
      'acm preview --env example-dev,example-game pi --json', 'acm preview claude --json',
      'acm preview codex -- -p dev --add-dir /path/to/workspace'],
    { requiresConfig: 'conditional', requiresKeyAuthorization: 'conditional',
      outputFields: [...envField, ...dotenvSelection.outputFields], planned: [], features: [dotenvSelection], run: runPlan('preview') }),
  registry: command('registry', 'List configured capability registries and env names.', ['[--policy FILE.toml] [--json]'],
    [policy], ['acm registry --json'], { requiresConfig: 'conditional', outputFields: legacyField('envs', 'acmProfiles'), run: runPlan('registry') }),
  resolve: command('resolve', 'Resolve selected capabilities, optionally as a static simulation.', ['[--env NAME] [--engine ENGINE] [--simulate] [--json]'],
    [...context, toggle('simulate', 'Resolve statically without checking local execution authorization.'),
      option('alias', 'Use this legacy workspace alias for a static simulation.')],
    ['acm resolve --simulate --json'], { requiresConfig: 'conditional', requiresKeyAuthorization: 'conditional', outputFields: envField, run: runPlan('resolve') }),
  doctor: command('doctor', 'Diagnose native sources and compare the plan across registered adapters.',
    ['(--engine ENGINE | --all-engines) [--env NAME] [--json]'],
    [...context, toggle('all-engines', 'Compare the same env declaration against every registered adapter.')],
    ['acm doctor --engine codex --json', 'acm doctor --all-engines --env demo --json'],
    { requiresConfig: 'conditional', requiresKeyAuthorization: 'conditional', outputFields: envField, run: runEngineDoctor }),
  diff: command('diff', 'Compare a candidate plan with an existing session or an empty plan.',
    ['--engine ENGINE [--against SESSION_ID] [--json]'],
    [...withEngine, option('against', 'Compare with this session ID.', { defaultValue: 'empty plan' })],
    ['acm diff --engine codex --json'], { requiresConfig: 'conditional', requiresKeyAuthorization: 'conditional', run: runPlan('diff') }),
  'asset-path': command('asset-path', 'Look up the discovery location for a trusted Skill.',
    ['--kind KIND --id ID [--device FILE.toml] [--json]'],
    skill, ['acm asset-path --kind personal --id example-skill --json'], { requiresConfig: 'required', run: assetPath }),
  apply: command('apply', 'Install an env definition or write a verified engine session.',
    ['ENV.toml [--locations FILE.toml] [--json]',
      '--engine ENGINE [--env NAME] [--expect DIGEST]'],
    [...portableApply,
      ...context.map(item => item === engine ? { ...item, description: 'Required for engine session mode. ' + item.description } : item), expect],
    ['acm apply ./demodev.toml', 'acm apply --engine codex --env demodev'],
    { readOnly: false, requiresConfig: 'required', requiresKeyAuthorization: 'conditional', run: runPlan('apply'),
      syntax: { alternate: { parameters: [...portableApply, jsonOption],
        run: runPortable('apply') }, required: ['engine'] } }),
  remove: command('remove', 'Plan the removal of a local env definition.',
    ['NAME [--yes | --dry-run] [--json]'], [name, toggle('yes', 'Delete the env definition.'), dryRun],
    ['acm remove demodev', 'acm remove demodev --yes'], { readOnly: false, run: runPortable('remove'), syntax: { portable: true } }),
  export: command('export', 'Export portable configuration and referenced assets to ZIP.', ['--output ARCHIVE.zip [--locations FILE.toml]'],
    [option('output', 'Write the archive to this path.', { required: true }), locations],
    ['acm export --output ./envs.zip'], { readOnly: false, requiresConfig: 'required', outputFields: envListField,
      run: runPortable('export'), syntax: { portable: true } }),
  import: command('import', 'Validate and install a portable configuration ZIP.',
    ['--source ARCHIVE.zip [--force] [--locations FILE.toml]'],
    [requiredSource('Read the archive at this path.'), toggle('force', 'Replace eligible conflicts after saving originals.', [alias('-f')]), locations],
    ['acm import --source ./envs.zip'], { readOnly: false, run: runPortable('import'), syntax: { portable: true } }),
  'undo-import': command('undo-import', 'Undo an import batch where later changes and shared references allow it.',
    ['IMPORT_ID [--locations FILE.toml]'], [positional('IMPORT_ID', 'ID returned by import.'), locations],
    ['acm undo-import 8bf70f02-63ff-4c52-809a-a39d8a260c26'], { readOnly: false, run: runPortable('undo-import'), syntax: { portable: true } }),
  install: command('install', 'Install a local ACM asset tree. Use the prebuilt installer to install the ACM program.',
    ['--source LOCAL_DIR [--expect DIGEST] [--npx FILE] [--dry-run] [--verify-source ID] [--third-party-only] [--json]'],
    [requiredSource('Read the local asset source directory.'), ...distribution.slice(1)],
    ['acm install --source ./07_AI-Assets --dry-run --json'], { readOnly: false, requiresConfig: 'required', outputFields: envCountField,
      run: runDistribution('install') }),
  update: command('update', 'Update the local ACM asset tree from a reviewed source.',
    ['[--source LOCAL_DIR] [--expect DIGEST] [--npx FILE] [--dry-run] [--verify-source ID] [--third-party-only] [--json]',
      '--reconcile PLAN --source LOCAL_DIR --expect PLAN_DIGEST [--dry-run] [--json]',
      '--rollback-reconciliation --expect PLAN_DIGEST [--dry-run] [--json]'],
    [...distribution, option('reconcile', 'Apply only the personal Skill files in a reviewed reconciliation plan.'),
      toggle('rollback-reconciliation', 'Restore the exact backup associated with the installed reconciliation.')],
    ['acm update --dry-run --json'], { readOnly: false, requiresConfig: 'required', outputFields: envCountField,
      run: runDistribution('update') }),
  'link-skill': command('link-skill', 'Link an approved Skill into the local discovery directory.',
    ['--kind KIND --id ID [--device FILE.toml]'], skill,
    ['acm link-skill --kind personal --id example-skill'], { readOnly: false, requiresConfig: 'required', run: linkAsset }),
  rollback: command('rollback', 'Remove an ACM-generated session by ID.', ['--session SESSION_ID'],
    [option('session', 'Select the ACM session ID.', { required: true })],
    ['acm rollback --session 8bf70f02-63ff-4c52-809a-a39d8a260c26'], { readOnly: false, run: rollback }),
  run: command('run', 'Run an engine through the legacy managed command.',
    ['--engine ENGINE [--env NAME] [--expect DIGEST] [--auth] [--native] [-- PROMPT]'],
    [...withEngine, expect, auth, native, positional('PROMPT', 'A single prompt after --.', false)],
    ['acm run --engine codex --env demodev'], { readOnly: false, requiresConfig: 'conditional', requiresKeyAuthorization: 'conditional',
      json: false, run: runPlan('run'), syntax: { hidden: [launchQuiet] } }),
});

export const advancedGroups = {
  Daily: ['init', 'list', 'help'],
  Configuration: ['registry', 'apply', 'remove', 'link-skill', 'asset-path'],
  Transfer: ['export', 'import', 'undo-import', 'install', 'update'],
  Diagnostics: ['desc', 'preview', 'check', 'doctor', 'resolve', 'diff', 'run', 'rollback'],
};

export const root = {
  name: 'acm',
  summary: 'Agent Capability Manager. Browse envs, check launch plans, or start a native program.',
  usage: ['acm', 'acm --help [--advanced | --all] [--json]', 'acm --version', 'acm COMMAND [OPTIONS]', 'acm [--quiet] [--env NAME[,NAME...]]... -- PROGRAM [ARGUMENTS...]'],
  parameters: [helpOption, toggle('advanced', 'Show every command in the top-level text help.', [alias('--all')]),
    toggle('version', 'Show the ACM version.'), jsonOption, projectEnv, launchQuiet, positional('PROGRAM', 'Executable or shell after --.'),
    parameter('ARGUMENTS', 'variadic', 'Original program arguments, including the program’s own --help and --json.'),
    ...[policy, device, workspace, expect, auth, native].map(item => ({
      ...item, description: 'For a named agent only. ' + item.description,
    }))],
  readOnly: false,
  requiresConfig: 'conditional',
  requiresKeyAuthorization: 'conditional',
  planned: [],
  features: [dotenvSelection],
  examples: ['acm --help --porcelain=v1', 'acm preview --help', 'acm -- sh', 'acm -- codex', 'acm -- pi', 'acm -- claude',
    'acm --env demodev -- git status --short', 'acm --env demodev -- codex -p native-dev'],
  run: printCurrentSelection,
};

function showHelp(help) {
  if (help.command === root && !help.json && !help.advanced) return console.log(quickStart);
  return printHelp(help, { root, commands, exitCodes, advancedGroups });
}

export function showVersion() {
  const version = readAcmVersion();
  console.log(version.buildDate ? acmVersionLabel(version) : version.version);
}

export const quickStart = [
  'Agent Capability Manager',
  '',
  '  acm init [--env NAME]    Create the configuration and optionally an env.',
  '  acm                      See the current project selection and local envs.',
  '  acm -- codex             Start Codex, Pi, or Claude, or pass any other program after --.',
  '',
  'In the project directory, set ACM_ENVS=NAME in .env to select an env.',
  'See acm --help --advanced for more commands.',
].join('\n');

export const exitCodes = [
  { code: 0, kind: 'success', description: 'Help, the command, or an unblocked check completed.' },
  { code: 2, kind: 'usage', description: 'Invalid command syntax or arguments (for example USAGE or LAUNCH_SYNTAX).' },
  { code: 2, kind: 'configuration', description: 'Missing, unreadable or invalid ACM configuration, env or device input.' },
  { code: 2, kind: 'blocked', description: 'An operation failed or diagnostics found issues. Inspect the report or stderr error code.' },
  { code: 126, kind: 'program-not-executable', description: 'The program was found but could not be executed (PROGRAM_EXEC).' },
  { code: 127, kind: 'program-not-found', description: 'The program could not be found (PROGRAM_NOT_FOUND).' },
  { code: null, kind: 'native', description: 'After launch, the native program controls the streams and exit status.' },
];
