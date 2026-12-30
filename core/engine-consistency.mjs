const kinds = ['rules', 'instructions', 'skills', 'mcp', 'subagents', 'workflows', 'hooks'];
const omitted = new Set(['native-disabled', 'session-disabled', 'session-omitted', 'excluded', 'prompt-filtered']);
const deferred = new Set(['native-candidate', 'native-project-role-preserved', 'native-role-preserved',
  'native-conflict-kept', 'native-option-preserved']);
const planned = new Set([...omitted, 'native-file-matched', 'native-instructions-matched', 'native-skill-matched',
  'native-configured', 'native-definition-matched', 'native-hook-matched', 'native-trust-matched',
  'session-instructions', 'session-append', 'session-addition', 'session-mcp-configured',
  'session-agent-configured', 'session-role-read-only', 'session-hook-selected']);

function rows(section) {
  return Array.isArray(section) ? section : section?.selection ?? (section ? [section] : []);
}

function label(row) {
  return row.id ?? row.file;
}

function outcome(expected, actual) {
  const status = actual?.status ?? 'missing';
  if (actual?.mode && actual.mode !== expected.mode) return { status, result: 'different-mode' };
  if (actual?.nativeTrust === 'locally-untrusted') return { status, result: 'gap', reason: 'The native project is locally untrusted.' };
  if (deferred.has(status)) return { status, result: 'native-evidence-needed' };
  if (!planned.has(status)) return { status, result: 'gap', ...(actual?.reason && { reason: actual.reason }) };
  if (omitted.has(status) && expected.mode !== 'disabled' && status !== 'prompt-filtered') {
    return { status, result: 'gap' };
  }
  if (expected.mode === 'disabled' && !omitted.has(status)) return { status, result: 'gap' };
  return { status, result: 'planned' };
}

export function compareEnginePlans(assembly, reports) {
  const expected = kinds.flatMap(kind => rows(assembly[kind]).filter(label).map(row => ({ kind, row })));
  const engines = Object.keys(reports);
  const capabilities = expected.map(({ kind, row }) => ({ kind, id: label(row), ...(row.mode && { mode: row.mode }),
    engines: Object.fromEntries(engines.map(engine => {
      const report = reports[engine];
      const selection = report.native?.selection ?? report;
      const actual = rows(selection[kind]).find(candidate => label(candidate) === label(row));
      const unsupported = rows(report.unsupported?.[kind]).some(candidate => label(candidate) === label(row));
      return [engine, outcome(row, actual ?? (unsupported ? { status: 'unsupported' } : undefined))];
    })) }));
  // Native account, project, plug-in and connector discovery stays outside the shared declaration.
  const variableSets = Object.fromEntries(engines.map(engine => [engine, reports[engine].launchVariables ?? []]));
  const names = new Set(Object.values(variableSets).flat().map(row => row.name));
  for (const id of names) {
    capabilities.push({ kind: 'launchVariables', id, engines: Object.fromEntries(engines.map(engine => {
      const row = variableSets[engine].findLast(candidate => candidate.name === id);
      return [engine, row ? { status: row.source, result: 'planned' } : { status: 'missing', result: 'gap' }];
    })) });
  }
  const gaps = capabilities.flatMap(row => Object.entries(row.engines).flatMap(([engine, info]) =>
    ['planned', 'native-evidence-needed'].includes(info.result) ? [] : [{ engine, kind: row.kind, id: row.id, ...info }]));
  return { evidence: 'planned-only', engines, capabilities, gaps, issues: Object.fromEntries(engines.map(engine =>
    [engine, reports[engine].issues ?? []])) };
}
