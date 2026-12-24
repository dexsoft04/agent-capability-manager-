import { createHash } from 'node:crypto';
import path from 'node:path';
import { parseUserToml, readConfig, requireThat } from './config.mjs';
import { requireTrustedConfiguration } from './plan.mjs';

// Exact Linux Orca 1.4.321 status-hook wrapper (form 2). A substring match
// could also match an independently maintained or compound guard.
const orcaStatusCommand = '91344055db1ee3bf139c7ea0618ab3de9196dadc9593a3ac93d9f8150ec1e7c0';
const isTable = value => value && typeof value === 'object' && !Array.isArray(value);
const rejection = '无法确认 Hook 状态参数只关闭 Orca 的原生状态回调；请用 acm preview 核对';

export function verifyCodexAppServer(options, plan, version) {
  if (!options?.appServer) return;
  requireThat(version === '0.180.0', '目前只验证 Linux Codex 0.180.0 的受管 stdio App Server', 'ENGINE_VERSION');
  requireThat(plan.native?.status === 'candidate', 'App Server 需要可验证的原生 Codex 工作区与配置', 'ENGINE_ARGS');
  const { hooksState } = options;
  if (hooksState === undefined) return;
  let state, definitions;
  const source = path.join(plan.native.root, 'hooks.json');
  try {
    requireThat(hooksState.startsWith('{') && hooksState.endsWith('}') &&
      Buffer.byteLength(hooksState) <= 32 * 1024 && !/[\x00-\x1f\x7f]/.test(hooksState), rejection, 'ENGINE_ARGS');
    state = parseUserToml(Buffer.from(`state=${hooksState}`), 'Orca Hook state').state;
    requireTrustedConfiguration({}, source);
    definitions = readConfig(source, 'Codex hooks.json').hooks;
  } catch {
    requireThat(false, rejection, 'ENGINE_ARGS');
  }
  const entries = Object.entries(state ?? {});
  requireThat(isTable(state) && entries.length > 0 && isTable(definitions), rejection, 'ENGINE_ARGS');
  const statusKeys = new Set();
  for (const [event, groups] of Object.entries(definitions)) {
    if (!Array.isArray(groups)) continue;
    const eventKey = event.replace(/[A-Z]/g, (letter, index) => (index ? '_' : '') + letter.toLowerCase());
    for (const [group, row] of groups.entries()) {
      if (!Array.isArray(row?.hooks)) continue;
      for (const [index, hook] of row.hooks.entries()) {
        if (hook?.type === 'command' && typeof hook.command === 'string' && hook.args === undefined &&
            createHash('sha256').update(hook.command).digest('hex') === orcaStatusCommand) {
          statusKeys.add(`${source}:${eventKey}:${group}:${index}`);
        }
      }
    }
  }
  requireThat(entries.every(([key, value]) => statusKeys.has(key) && isTable(value) &&
    Object.keys(value).length === 1 && value.enabled === false), rejection, 'ENGINE_ARGS');
}
