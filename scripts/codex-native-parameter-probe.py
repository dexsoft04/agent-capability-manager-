#!/usr/bin/env python3
"""Pinned Codex CLI renderer probe using only synthesized files and no network."""
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
fixture = runpy.run_path(str(HERE / 'codex-hook-workflow-probe.py'))
fixture['checklist']()
codex = shutil.which('codex')
assert codex and Path(codex).is_absolute()

with tempfile.TemporaryDirectory(prefix='acm-codex-parameters-', dir='/tmp') as directory:
    root = Path(directory)
    home, cwd, library = root / 'home', root / 'workspace', root / 'library'
    state = home / '.codex'
    (cwd / '.git').mkdir(parents=True)
    state.mkdir(parents=True)
    folder = library / 'unseen'
    folder.mkdir(parents=True)
    skill = folder / 'SKILL.md'
    skill.write_text('---\nname: unseen\ndescription: SYNTHETIC_UNDISCOVERED_SKILL\n---\nFixture.\n')
    workflow = library / 'workflow.md'
    workflow.write_text('SYNTHETIC_STANDALONE_WORKFLOW\n')
    alternative = library / 'AGENTS.md'
    alternative.write_text('SYNTHETIC_RULE_OUTSIDE_NATIVE_CHAIN\n')
    (state / 'config.toml').write_text(
        'sandbox_mode="read-only"\napproval_policy="on-request"\nmodel_provider="acm_fixture"\n'
        f'[projects.{json.dumps(str(cwd))}]\ntrust_level="trusted"\n'
        '[model_providers.acm_fixture]\nname="Offline fixture"\nwire_api="responses"\nenv_key="ACM_FIXTURE_KEY_NOT_SET"\n')
    (state / 'ordinary.config.toml').write_text('developer_instructions="SYNTHETIC_NATIVE_PROFILE"\n')
    (state / 'AGENTS.md').write_text('SYNTHETIC_USER_BASE\n')
    (cwd / 'AGENTS.md').write_text('SYNTHETIC_PROJECT_BASE\n')
    project = cwd / 'nested'
    project.mkdir()
    (project / 'AGENTS.md').write_text('SYNTHETIC_NESTED_BASE\n')
    (project / 'AGENTS.override.md').write_text('SYNTHETIC_NESTED_OVERRIDE\n')
    env = {'HOME': str(home), 'CODEX_HOME': str(state), 'PATH': '/usr/bin:/bin', 'TERM': 'xterm',
           'TMPDIR': str(root), 'DISABLE_TELEMETRY': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1'}
    launch = [*fixture['FENCE'], str(Path(codex).resolve())]

    def invoke(args):
        return subprocess.run([*launch, *args], cwd=project, env=env, capture_output=True, text=True, timeout=8)

    version = invoke(['--version'])
    assert version.returncode == 0 and version.stdout.strip() == 'codex-cli 0.178.0'
    tail = ['debug', 'prompt-input', 'SYNTHETIC_NO_TURN']

    def render(*args):
        result = invoke([*args, *tail])
        assert result.returncode == 0, result.stderr
        return result.stdout

    baseline = render()
    assert baseline.count('SYNTHETIC_USER_BASE') == 1
    assert baseline.index('SYNTHETIC_USER_BASE') < baseline.index('SYNTHETIC_PROJECT_BASE') < baseline.index('SYNTHETIC_NESTED_OVERRIDE')
    assert 'SYNTHETIC_NESTED_BASE' not in baseline and 'SYNTHETIC_UNDISCOVERED_SKILL' not in baseline
    assert 'SYNTHETIC_NATIVE_PROFILE' in render('-p', 'ordinary')
    user_override = state / 'AGENTS.override.md'
    user_override.write_text('SYNTHETIC_USER_OVERRIDE\n')
    override = render('-p', 'ordinary')
    assert 'SYNTHETIC_USER_BASE' not in override and override.count('SYNTHETIC_USER_OVERRIDE') == 1
    assert override.index('SYNTHETIC_USER_OVERRIDE') < override.index('SYNTHETIC_PROJECT_BASE') < override.index('SYNTHETIC_NESTED_OVERRIDE')
    projected_skill = render('-c', f'skills.config=[{{path={json.dumps(str(skill))},enabled=true}}]')
    assert 'SYNTHETIC_UNDISCOVERED_SKILL' not in projected_skill
    direct_workflow = invoke(['--workflow', str(workflow), *tail])
    assert direct_workflow.returncode != 0 and 'unexpected argument' in direct_workflow.stderr
    replaced = render('-c', f'model_instructions_file={json.dumps(str(alternative))}')
    assert 'SYNTHETIC_RULE_OUTSIDE_NATIVE_CHAIN' in replaced
    assert 'SYNTHETIC_USER_OVERRIDE' in replaced and 'SYNTHETIC_NESTED_OVERRIDE' in replaced
    script = library / 'review_probe.py'
    trace = library / 'trace'
    script.write_text(f'from pathlib import Path\nPath({str(trace)!r}).touch()\n')
    command = json.dumps(f'/usr/bin/python3 -I {script}')
    projected = f'hooks.SessionStart=[{{hooks=[{{type="command",command={command}}}]}}]'
    tui = fixture['pexpect'].spawn(launch[0], [*launch[1:], '--no-daemon', '--no-alt-screen', '-c', projected],
                                  cwd=str(cwd), env=env, encoding='utf-8', timeout=12, dimensions=(32, 115))
    try:
        tui.expect_exact('Trust all and continue')
        assert not trace.exists()
        tui.send('\x1b[B')
        tui.send('\r')
        tui.expect_exact('Trusting hooks')
        tui.expect(r'Ask Codex to do anything')
    finally:
        tui.close(force=True)
    states = tomllib.loads((state / 'config.toml').read_text())['hooks']['state']
    assert list(states) == ['/<session-flags>/config.toml:session_start:0:0']
    assert not trace.exists() and not (state / 'hooks.json').exists()
    print(json.dumps({'engine': version.stdout.strip(), 'nativeProfile': 'observed',
                      'userAndProjectOverrides': 'observed-separate-in-order',
                      'skillEnablePath': 'not-discovered', 'workflowFlag': 'rejected',
                      'modelInstructionsFile': 'does-not-select-user-AGENTS',
                      'sessionHookReview': 'native-approval-only-no-turn', 'modelCalls': 0}))
