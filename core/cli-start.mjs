import fs from 'node:fs';
import path from 'node:path';
import { defaultPolicyPath, isId, requireThat } from './config.mjs';
import { projectLaunchSelection } from './project-env.mjs';

const example = (description, ...lines) => [`## ${description} Remove the # from the example lines below to enable this section.`,
  ...lines.map(line => `# ${line}`)].join('\n');

function template(name) {
  const rule = name ? `AGENTS.${name}.md` : 'AGENTS.md';
  return [
    name ? '## Write only differences from the common config.toml; omitted settings are inherited.' :
      '## Common settings for all ACM envs.\nversion = 2',
    example('Describe where to use this configuration.', `description = "${name ? 'Tools for a focused work session' : 'Shared settings for daily sessions'}"`),
    example('Choose a rule file relative to the device rules root.', '[rules]', `file = "${rule}"`),
    example('Choose an instruction file relative to the device instructions root.', '[instructions]', 'file = "review-guidance.md"'),
    example('Choose Skill IDs for automatic discovery, explicit invocation, or disabling.', '[skills]',
      'visible = ["repo-review"]', 'explicit = ["release-check"]', 'disabled = ["media-index"]',
      '[skills.descriptions]', 'repo-review = "Review repository changes for correctness and missing checks."'),
    example('Require trusted native Hooks and choose optional Hook IDs.', '[hooks]', 'require_native = true',
      'enabled = ["launch_review"]', 'required = ["commit_guard"]', 'disabled = ["legacy_reminder"]'),
    example('Enable, require, or disable MCP servers by their configured IDs.', '[mcp]',
      'enabled = ["docs_search"]', 'required = ["issue_tracker"]', 'disabled = ["legacy_search"]',
      '[mcp.descriptions]', 'docs_search = "Search the project documentation."'),
    example('Enable or disable native subagents by ID.', '[subagents]', 'enabled = ["reviewer"]', 'disabled = ["legacy_reviewer"]'),
    example('Select explicitly invoked workflows or disable them by ID.', '[workflows]',
      'explicit = ["task-execution"]', 'disabled = ["legacy-review"]'),
    example('Set launch variables as literal strings or approved password-book references.', '[launch.env]',
      'ACM_LOG_LEVEL = "info"', 'ACM_DEMO_TOKEN = { agent_key = "env/acm-example" }'),
    '',
  ].join('\n\n');
}

function createTemplate(file, name) {
  try {
    fs.writeFileSync(file, template(name), { flag: 'wx', mode: 0o600 });
    return { path: file, status: 'created' };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { path: file, status: 'exists' };
  }
}

export function initConfiguration(name) {
  requireThat(name === undefined || isId(name), 'Use acm init --env NAME with a single valid env name.', 'USAGE');
  const commonFile = defaultPolicyPath();
  const profiles = path.join(path.dirname(commonFile), 'profiles');
  fs.mkdirSync(profiles, { recursive: true, mode: 0o700 });
  const common = createTemplate(commonFile);
  const env = name ? createTemplate(path.join(profiles, `${name}.toml`), name) : common;
  return { ...env, profiles, ...(name && { env: name, common }),
    next: 'acm -- codex' };
}

export function printCurrentSelection() {
  const { names, dotenvPath, source } = projectLaunchSelection();
  const profiles = path.join(path.dirname(defaultPolicyPath()), 'profiles');
  let entries = [];
  try { entries = fs.readdirSync(profiles, { withFileTypes: true }); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const available = entries.filter(entry => entry.isFile() && entry.name.endsWith('.toml') && isId(entry.name.slice(0, -5)))
    .map(entry => entry.name.slice(0, -5)).sort();
  console.log([
    `.env ${dotenvPath ?? 'none'} · env ${source === 'dotenv' ? names.join(', ') || 'none' : 'none'}`,
    ...(source === 'process' ? [`ACM_ENVS ${names.join(', ') || 'none'}`] : []),
    `Local envs ${available.join(', ') || 'none'}`,
    'In the project directory, set ACM_ENVS=NAME in .env to select an env.',
    'Next',
    '  acm init',
    '  acm list',
    '  acm -- codex',
  ].join('\n'));
}
