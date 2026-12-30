#!/usr/bin/env python3
"""Rehearse Hook registration, review, and rollback on isolated Codex 0.180.0."""

import argparse
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import tempfile
import tomllib


HERE = Path(__file__).resolve().parent
probe = runpy.run_path(str(HERE / 'codex-hook-workflow-probe.py'))
FENCE, Rpc, pexpect = (probe[name] for name in ('FENCE', 'Rpc', 'pexpect'))
json_text = json.dumps


def approve_fixture(cmd, cwd, env, flags=()):
    tui = pexpect.spawn(cmd[0], [*cmd[1:], '--no-daemon', '--no-alt-screen', *flags], cwd=str(cwd), env=env,
                        encoding='utf-8', timeout=12, dimensions=(32, 115))
    try:
        tui.expect_exact('Trust all and continue')
        tui.send('\x1b[B')
        tui.send('\r')
        tui.expect_exact('Trusting hooks')
        tui.expect(r'Ask Codex to do anything')
    finally:
        tui.close(force=True)


def main(installed):
    probe['checklist']()
    os.umask(0o077)
    codex, node = (str(Path(shutil.which(name)).resolve(strict=True)) for name in ('codex', 'node'))
    native = [*FENCE, codex]
    launcher = [shutil.which('acm')] if installed else [node, str(HERE.parent / 'bin/acm.mjs')]
    with tempfile.TemporaryDirectory(prefix='acm-codex-hook-migration-') as directory:
        root = Path(directory)
        home, workspace, hooks, policy = (root / name for name in ('home', 'work', 'library', 'acm'))
        state = home / '.codex'
        for folder in (state, workspace, hooks, policy / 'profiles'):
            folder.mkdir(parents=True)
        env = {'HOME': str(home), 'CODEX_HOME': str(state), 'PATH': '/usr/bin:/bin', 'TERM': 'xterm-256color',
               'TMPDIR': str(root), 'DISABLE_TELEMETRY': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1'}
        assert subprocess.check_output([*native, '--version'], cwd=workspace, env=env, text=True).strip() == 'codex-cli 0.180.0'
        native_config, native_hook_file = state / 'config.toml', state / 'hooks.json'
        native_config.write_text('model_provider="fixture"\n[model_providers.fixture]\nname="Offline fixture"\n'
                                 'wire_api="responses"\nenv_key="ACM_FIXTURE_KEY_NOT_SET"\n')
        trace = root / 'trace'
        barrier, guard = hooks / 'barrier.py', hooks / 'migration_probe.py'
        for name, file in (('barrier', barrier), ('guard', guard)):
            file.write_text('import json,sys\nfrom pathlib import Path\n'
                            'prompt = json.load(sys.stdin)["prompt"]\n'
                            f'with Path({str(trace)!r}).open("a") as log: log.write({name!r} + "\\n")\n'
                            f'if {name!r} == "barrier" or prompt == "DENY":\n'
                            f'    print(json.dumps({{"decision":"block", "reason":{name!r}}}))\n')

        def group(file):
            return {'hooks': [{'type': 'command', 'command': f'/usr/bin/python3 -I {file}'}]}

        def hook_json(groups):
            return json_text({'hooks': {'UserPromptSubmit': groups}}) + '\n'

        def turn(command, prompt, expected, override=None):
            previous = trace.read_text().splitlines() if trace.exists() else []
            with Rpc([*command, 'app-server'], workspace, {**env, **(override or {})}) as rpc:
                thread = rpc.call('thread/start', {'cwd': str(workspace), 'sandbox': 'read-only', 'approvalPolicy': 'never'})['thread']['id']
                _, runs = probe['hook_evidence'](rpc, thread, probe['send_turn'](rpc, thread, prompt))
                assert len(runs) == len(expected) and any(row['status'] == 'blocked' for row in runs), runs
                feedback = [entry['text'] for row in runs for entry in row['entries'] if entry['kind'] == 'feedback']
                assert ('guard' in feedback) == ('guard' in expected and prompt == 'DENY'), feedback
            assert sorted(trace.read_text().splitlines()[len(previous):]) == sorted(expected)

        native_hook_file.write_text(hook_json([group(barrier)]))
        approve_fixture(native, workspace, env)
        barrier_config, barrier_hooks = native_config.read_bytes(), native_hook_file.read_bytes()
        native_hook_file.write_text(hook_json([group(barrier), group(guard)]))
        approve_fixture(native, workspace, env)
        before_config, before_hooks = native_config.read_bytes(), native_hook_file.read_bytes()
        turn(native, 'ALLOW', ['barrier', 'guard'])
        turn(native, 'DENY', ['barrier', 'guard'])

        policy_file, device_file = policy / 'config.toml', policy / 'device.toml'
        policy_file.write_text('version=2\n[hooks]\nrequire_native=true\n')
        before_policy = policy_file.read_bytes()
        (hooks / 'hooks.json').write_text(hook_json([group(guard)]))
        policy_file.write_bytes(before_policy + b'required=["migration_probe"]\n')
        (policy / 'profiles/without.toml').write_text('[hooks]\ndisabled=["migration_probe"]\n')
        (policy / 'profiles/with.toml').write_text('# Inherit the common Hook requirement.\n')
        device_file.write_text(f'version=1\nplatform="linux"\nallowedWorkspaces=[{json_text(str(workspace))}]\n'
                               f'[acmProfiles]\nwith=[{json_text(str(workspace))}]\nwithout=[{json_text(str(workspace))}]\n'
                               f'[roots]\nhooks={json_text(str(hooks))}\n[engines.codex]\nexecutable={json_text(node)}\n'
                               f'nodeEntry={json_text(codex)}\n')
        acm = [*FENCE, *launcher]
        target = ['--policy', str(policy_file), '--device', str(device_file)]

        def preview():
            raw = subprocess.check_output([*acm, 'preview', '--engine', 'codex', '--hooks', '--json', *target],
                                          cwd=workspace, env=env, text=True, timeout=8)
            return json.loads(raw)

        def managed(*options):
            return [*acm, *target, *options, '--', 'codex']

        assert any('migration_probe' in issue for issue in preview()['issues']), 'Duplicate source was not reported'
        native_config.write_bytes(barrier_config)
        native_hook_file.write_bytes(barrier_hooks)
        pending = preview()['native']['selection']['hooks']['nativeReview']
        assert [(row['event'], row['group'], row['index']) for row in pending] == [('UserPromptSubmit', 0, 0)], pending
        turn(managed(), 'DENY', ['barrier'])
        command = json_text(group(guard)['hooks'][0]['command'])
        approve_fixture(native, workspace, env, [
            '-c', f'hooks.UserPromptSubmit=[{{hooks=[{{type="command",command={command}}}]}}]',
        ])
        trusted = tomllib.loads(native_config.read_text())['hooks']['state']
        assert '/<session-flags>/config.toml:user_prompt_submit:0:0' in trusted
        view = preview()
        assert not view['issues'] and view['native']['selection']['hooks']['status'] == 'session-hook-trust-matched', view['issues']
        assert native_hook_file.read_bytes() == barrier_hooks
        turn(managed(), 'ALLOW', ['barrier', 'guard'])
        turn(managed(), 'DENY', ['barrier', 'guard'])
        # Simulate a host adding its own Hook approval through a native argument.
        [(key, approved)] = tomllib.loads(barrier_config.decode())['hooks']['state'].items()
        state_flag = f'hooks.state={{{json_text(key)}={{trusted_hash={json_text(approved["trusted_hash"])}}}}}'
        turn([*managed(), '-c', state_flag], 'DENY', ['barrier', 'guard'])
        turn(managed(), 'DENY', ['barrier'], {'ACM_ENVS': 'without'})
        turn(managed('--env', 'with'), 'DENY', ['barrier', 'guard'], {'ACM_ENVS': 'without'})
        turn(native, 'DENY', ['barrier'])

        native_hook_file.write_bytes(before_hooks)
        native_config.write_bytes(before_config)
        policy_file.write_bytes(before_policy)
        assert (native_hook_file.read_bytes(), native_config.read_bytes(), policy_file.read_bytes()) == (
            before_hooks, before_config, before_policy)
        assert preview()['native']['selection']['hooks']['status'] == 'native-trust-matched'
        turn(native, 'DENY', ['barrier', 'guard'])
        turn(managed(), 'DENY', ['barrier', 'guard'])
        print(json_text({'codex': '0.180.0', 'installedAcm': installed, 'beforeAndAfterExactlyOnce': True,
                         'nativeReviewRequired': True, 'unapprovedRequiredHookWasOmittedAtLaunch': True,
                         'envOverrideAndExplicitSelection': True, 'bareLaunchLostMigratedGuard': True,
                         'nativeStateArgumentPreservedSessionApproval': True,
                         'byteExactRollbackRestoredNativeGuard': True, 'externalModelCalls': 0}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--installed', action='store_true', help='Use acm on PATH instead of the repository CLI.')
    main(parser.parse_args().installed)
