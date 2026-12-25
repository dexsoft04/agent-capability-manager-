#!/usr/bin/env python3
"""Opt-in offline Codex Hook and workflow discovery probe. Fresh HOME, fixed fixture commands, no model.

Uses the native TUI trust flow only for generated fixture hooks. No bypass flag,
forged hash, business script, external server, or production approval state.
"""
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import queue
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import tomllib

import pexpect

FENCE = ['/usr/bin/python3', '-I', str(Path(__file__).resolve()), '--fenced']


def fenced_exec(cmd):
    # Hooks need native local IPC. Deny every socket family except Unix and
    # alternate kernel async I/O; the child inherits only disposable stdio.
    class ArgCmp(ctypes.Structure):
        _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_int), ('a', ctypes.c_uint64), ('b', ctypes.c_uint64)]

    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(ArgCmp)]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    filter_ctx = lib.seccomp_init(0x7fff0000)  # SCMP_ACT_ALLOW
    assert filter_ctx
    deny = 0x00050000 | errno.EPERM  # SCMP_ACT_ERRNO
    domain = ArgCmp(0, 1, socket.AF_UNIX, 0)  # SCMP_CMP_NE
    for syscall, predicate in [(b'socket', domain), (b'socketpair', domain), (b'io_uring_setup', None)]:
        number = lib.seccomp_syscall_resolve_name(syscall)
        assert number >= 0 and lib.seccomp_rule_add_array(filter_ctx, deny, number, int(predicate is not None), predicate) == 0
    assert lib.seccomp_load(filter_ctx) == 0
    try:
        socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    except PermissionError:
        pass
    else:
        raise RuntimeError('Offline fence not active')
    os.execv(cmd[0], cmd)


class Rpc:
    def __init__(self, command, cwd, env):
        self.proc = subprocess.Popen(command, cwd=cwd, env=env, text=True, start_new_session=True,
                                     stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.inbox = queue.Queue()
        self.seen = []
        self.id = 0
        self.reader = threading.Thread(target=self.receive, daemon=True)
        self.reader.start()
        self.call('initialize', {'clientInfo': {'name': 'acm-isolated', 'version': '1'},
                                 'capabilities': {'experimentalApi': True}})
        self.send({'method': 'initialized'})

    def receive(self):
        for line in self.proc.stdout:
            self.inbox.put(json.loads(line))
        self.inbox.put(None)

    def send(self, msg):
        self.proc.stdin.write(json.dumps(msg) + '\n')
        self.proc.stdin.flush()

    def until(self, predicate):
        while True:
            try:
                row = self.inbox.get(timeout=8)
            except queue.Empty as exc:
                raise AssertionError([event.get('method') for event in self.seen[-8:]]) from exc
            assert row is not None, 'App-server closed before returning evidence'
            self.seen.append(row)
            if predicate(row):
                return row

    def call(self, method, params):
        self.id += 1
        self.send({'id': self.id, 'method': method, 'params': params})
        result = self.until(lambda row: row.get('id') == self.id and 'method' not in row)
        assert 'error' not in result, (method, result.get('error', {}).get('code'))
        return result['result']

    def __enter__(self):
        return self

    def __exit__(self, *_):
        if self.proc.poll() is None:
            self.proc.stdin.close()
            try:
                self.proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(self.proc.pid, signal.SIGKILL)
                self.proc.wait(timeout=3)
        self.reader.join(timeout=3)
        self.proc.stdout.close()


def send_turn(rpc, thread, text):
    return rpc.call('turn/start', {'threadId': thread, 'input': [{'type': 'text', 'text': text, 'text_elements': []}]})['turn']['id']


def hook_evidence(rpc, thread, turn):
    end = rpc.until(lambda row: row.get('method') == 'turn/completed' and row['params']['turn']['id'] == turn)
    runs = [row['params']['run'] for row in rpc.seen if row.get('method') == 'hook/completed' and row['params']['turnId'] == turn]
    assert end['params']['threadId'] == thread
    return end['params']['turn']['status'], runs


def checklist():
    assert sys.flags.optimize == 0, 'Assertions are required for isolation and verification'
    assert not Path('/etc/codex').exists(), 'Machine config would escape fixture control'


def verify_acm(root, state, cwd, cmd, env, trace):
    node = shutil.which('node')
    assert node and Path(node).is_absolute()
    repo = Path(__file__).resolve().parents[1]
    cli = str(repo / 'bin/acm.mjs')
    config = root / 'acm'
    (config / 'profiles').mkdir(parents=True)
    rule = root / 'assets/AGENTS.md'
    instruction = root / 'assets/developer.md'
    rule.parent.mkdir()
    rule.write_text('ACM_SYNTHETIC_USER_GUIDE\n')
    instruction.write_text('ACM_SYNTHETIC_DEVELOPER_GUIDE\n')
    (state / 'AGENTS.md').symlink_to(rule)
    (cwd / 'AGENTS.md').write_text('ACM_SYNTHETIC_PROJECT_GUIDE\n')
    (state / 'fixture-native.config.toml').write_text('model_reasoning_effort="medium"\n')
    third_party = root / 'third-party'
    third_party.mkdir()
    hooks_source, agents_source = root / 'native-hook-source', root / 'native-agent-source'
    hooks_source.mkdir()
    agents_source.mkdir()
    (config / 'config.toml').write_text('version=2\n[hooks]\nrequire_native=true\n')
    (config / 'profiles/fixture.toml').write_text('[rules]\nfile="AGENTS.md"\n[instructions]\nfile="developer.md"\n'
                                                 '[subagents]\nenabled=["acm_participant"]\n')
    device = config / 'device.toml'
    grants = ''.join(f'{profile}=[{json.dumps(str(cwd))}]\n' for profile in ('fixture', 'foo', 'bar', 'selected', 'excluded'))
    device.write_text(f'version=1\nplatform="linux"\nallowedWorkspaces=[{json.dumps(str(cwd))}]\n'
                      f'[acmProfiles]\n{grants}'
                      f'[roots]\nrules={json.dumps(str(rule.parent))}\ninstructions={json.dumps(str(instruction.parent))}\n'
                      f'skills-third-party={json.dumps(str(third_party))}\n'
                      f'hooks={json.dumps(str(hooks_source))}\nsubagents={json.dumps(str(agents_source))}\n'
                      f'[instructionApprovals]\n"developer.md"="{hashlib.sha256(instruction.read_bytes()).hexdigest()}"\n'
                      f'[engines.codex]\nexecutable={json.dumps(node)}\nnodeEntry={json.dumps(cmd[-1])}\n')
    prefix = [*FENCE, node, cli]
    local = ['--policy', str(config / 'config.toml'), '--device', str(device)]
    view = json.loads(subprocess.check_output([*prefix, 'preview', '--json', *local, '--acm-profile', 'fixture', '--engine',
                                              'codex', '-p', 'fixture-native'], cwd=cwd, env=env, text=True, timeout=8))
    assert view['native']['selection']['hooks']['status'] == 'native-trust-matched', view['issues']
    assert view['native']['selection']['rules']['status'] == 'native-file-matched'
    assert view['native']['selection']['instructions']['status'] == 'session-instructions'
    assert view['native']['selection']['subagents'][0]['status'] == 'native-definition-matched'
    plan_js = """
      const [policyFile, deviceFile, workspace, profile] = process.argv.slice(1);
      const { loadPolicy, readUserConfig } = await import('./core/config.mjs');
      const { prepare } = await import('./core/plan.mjs');
      const { nativeLaunchArgs } = await import('./core/native.mjs');
      const { policy } = loadPolicy(policyFile, { profile });
      const plan = prepare(policy, readUserConfig(deviceFile, 'device'),
        { engine: 'codex', acmProfile: profile, codexProfile: 'fixture-native', workspace });
      if (plan.view.issues.length) process.exit(2);
      console.log(JSON.stringify(nativeLaunchArgs('', plan)));
    """
    def args_for(profile):
        return json.loads(subprocess.check_output(
            [*FENCE, node, '--input-type=module', '-e', plan_js, str(config / 'config.toml'), str(device), str(cwd), profile],
            cwd=repo, env=env, text=True, timeout=8))

    native_args = args_for('fixture')
    rendered = subprocess.check_output([*cmd, *native_args, 'debug', 'prompt-input', 'ACM_NO_MODEL'],
                                       cwd=cwd, env=env, text=True, timeout=8)
    for marker in ('ACM_SYNTHETIC_USER_GUIDE', 'ACM_SYNTHETIC_PROJECT_GUIDE', 'ACM_SYNTHETIC_DEVELOPER_GUIDE'):
        assert rendered.count(marker) == 1, marker
    assert rendered.index('ACM_SYNTHETIC_USER_GUIDE') < rendered.index('ACM_SYNTHETIC_PROJECT_GUIDE')
    before = trace.read_text()
    tui = pexpect.spawn(prefix[0], [*prefix[1:], *local, '--profile', 'fixture', '--expect', view['digest'], '--',
                                    'codex', '-p', 'fixture-native', '--no-alt-screen'],
                        cwd=str(cwd), env=env, encoding='utf-8', timeout=12, dimensions=(32, 115))
    try:
        tui.expect(r'Ask Codex to do anything')
        tui.send('ACM_DENIED_VIA_ASSEMBLY')
        tui.send('\r')
        tui.expect_exact('ACM_FIXTURE_DENIAL')
    finally:
        tui.close(force=True)
    assert [json.loads(row)[0] for row in trace.read_text().removeprefix(before).splitlines()] == ['SessionStart', 'UserPromptSubmit']
    target = json.loads(subprocess.check_output([*prefix, 'asset-path', '--device', str(device), '--kind', 'third-party',
                                                '--id', 'acm-unseen-skill'], cwd=cwd, env=env, text=True, timeout=8))
    install = Path(target['destination'])
    assert not target['exists'] and install.parent == third_party
    install.mkdir()
    source = install / 'SKILL.md'
    source.write_text('---\nname: acm-unseen-skill\ndescription: ACM_THIRD_PARTY_MARKER\n---\nFixture.\n')
    (config / 'profiles/foo.toml').write_text('[skills]\nvisible=["acm-unseen-skill"]\n')
    (config / 'profiles/bar.toml').write_text('')
    foo = subprocess.run([*prefix, 'preview', '--json', *local, '--acm-profile', 'foo', '--engine', 'codex'],
                         cwd=cwd, env=env, capture_output=True, text=True, timeout=8)
    assert foo.returncode == 2 and json.loads(foo.stdout)['native']['selection']['skills'][0]['nativeDiscovery'] == 'missing'
    for selection in ([], ['--acm-profile', 'bar']):
        result = json.loads(subprocess.check_output([*prefix, 'preview', '--json', *local, *selection, '--engine', 'codex'],
                                                    cwd=cwd, env=env, text=True, timeout=8))
        assert not result['assembly']['skills']
    for args in ([], ['-c', f'skills.config=[{{path={json.dumps(str(source))},enabled=true}}]']):
        native_index = subprocess.check_output([*cmd, *args, 'debug', 'prompt-input', 'ACM_NO_MODEL'],
                                               cwd=cwd, env=env, text=True, timeout=8)
        assert 'acm-unseen-skill/SKILL.md' not in native_index

    linked = json.loads(subprocess.check_output([*prefix, 'link-skill', '--device', str(device), '--kind', 'third-party',
                                               '--id', 'acm-unseen-skill'], cwd=cwd, env=env, text=True, timeout=8))
    assert linked['created'] and Path(linked['entry']).resolve() == install
    selected = json.loads(subprocess.check_output([*prefix, 'preview', '--json', *local, '--acm-profile', 'foo', '--engine', 'codex'],
                                                  cwd=cwd, env=env, text=True, timeout=8))
    assert selected['native']['selection']['skills'][0]['status'] == 'native-skill-matched'
    entry = Path(linked['entry']) / 'SKILL.md'
    for args, visible in (([], True), (['-c', f'skills.config=[{{path={json.dumps(str(entry))},enabled=false}}]'], False)):
        rendered = subprocess.check_output([*cmd, *args, 'debug', 'prompt-input', 'ACM_NO_MODEL'],
                                           cwd=cwd, env=env, text=True, timeout=8)
        assert ('acm-unseen-skill/SKILL.md' in rendered) == visible, (entry, visible)

    optional = hooks_source / 'optional_gate.py'
    optional_trace = root / 'optional-events.log'
    optional.write_text(f'from pathlib import Path\nwith Path({str(optional_trace)!r}).open("a") as f:\n    f.write("ran\\n")\n')
    command = f'/usr/bin/python3 -I {optional}'
    (hooks_source / 'hooks.json').write_text(json.dumps({'hooks': {'SessionStart': [
        {'matcher': 'startup', 'hooks': [{'type': 'command', 'command': command}]}]}}))
    (agents_source / 'fixture.toml').write_text('name="acm_new_agent"\ndescription="ACM_AGENT_FIRST_USE"\n'
                                               'developer_instructions="Synthetic agent only."\n')
    (config / 'profiles/selected.toml').write_text('[hooks]\nenabled=["optional_gate"]\n[subagents]\nenabled=["acm_new_agent"]\n')
    (config / 'profiles/excluded.toml').write_text('[hooks]\ndisabled=["optional_gate"]\n')
    untrusted = subprocess.run([*prefix, *local, '--profile', 'selected', '--', 'codex'],
                               cwd=cwd, env=env, capture_output=True, text=True, timeout=8)
    assert '当前定义的信任' in untrusted.stderr and not optional_trace.exists()
    flags = f'hooks.SessionStart=[{{matcher="startup",hooks=[{{type="command",command={json.dumps(command)}}}]}}]'
    # Use Codex's real approval UI for the synthetic session declaration. No
    # generated trust entry and no persistent Hook registration are installed.
    with Rpc([*cmd, '-c', flags, 'app-server'], cwd, env) as rpc:
        listing = rpc.call('hooks/list', {'cwds': [str(cwd)]})['data'][0]['hooks']
        assert sum(row['trustStatus'] == 'untrusted' for row in listing) == 1
    trust_ui = pexpect.spawn(cmd[0], [*cmd[1:], '--no-daemon', '--no-alt-screen', '-c', flags],
                             cwd=str(cwd), env=env, encoding='utf-8', timeout=12, dimensions=(32, 115))
    try:
        trust_ui.expect_exact('Trust all and continue')
        trust_ui.send('\x1b[B')
        trust_ui.send('\r')
        trust_ui.expect_exact('Trusting hooks')
        trust_ui.expect(r'Ask Codex to do anything')
    finally:
        trust_ui.close(force=True)
    assert not optional_trace.exists()
    selected_args = args_for('selected')
    projected = subprocess.check_output([*cmd, *selected_args, 'debug', 'prompt-input', 'ACM_NO_MODEL'],
                                        cwd=cwd, env=env, text=True, timeout=8)
    assert 'ACM_AGENT_FIRST_USE' in projected
    for args in ([], args_for('excluded')):
        absent = subprocess.check_output([*cmd, *args, 'debug', 'prompt-input', 'ACM_NO_MODEL'],
                                         cwd=cwd, env=env, text=True, timeout=8)
        assert 'ACM_AGENT_FIRST_USE' not in absent
    for name in ('selected', 'excluded'):
        lane = pexpect.spawn(prefix[0], [*prefix[1:], *local, '--profile', name, '--', 'codex', '--no-alt-screen'],
                             cwd=str(cwd), env=env, encoding='utf-8', timeout=12, dimensions=(32, 115))
        try:
            lane.expect(r'Ask Codex to do anything')
            lane.send('ACM_NO_MODEL_OPTIONAL_HOOK')
            lane.send('\r')
            lane.expect_exact('ACM_FIXTURE_DENIAL')
        finally:
            lane.close(force=True)
        assert optional_trace.read_text().splitlines() == ['ran']
    return prefix, local


def main():
    os.umask(0o077)
    checklist()
    version = os.environ.get('ACM_PROBE_CODEX_VERSION', '0.178.0')
    assert version in ('0.178.0', '0.179.0'), 'Choose a pinned Codex version for the isolated probe'
    codex = shutil.which('codex')
    assert codex and Path(codex).is_absolute() and not Path('/etc/codex').exists(), 'Needs local Codex and no machine config overlay'
    for lane in ('json', 'inline'):
        with tempfile.TemporaryDirectory(prefix='acm-codex-hooks-') as tmp:
            root = Path(tmp)
            state, cwd = root / 'home/.codex', root / 'work'
            cwd.mkdir()
            (state / 'agents').mkdir(parents=True)
            (root / 'tmp').mkdir()
            env = {'HOME': str(state.parent), 'CODEX_HOME': str(state), 'TMPDIR': str(root / 'tmp'), 'PATH': '/usr/bin:/bin',
                   'TERM': 'xterm-256color', 'DISABLE_TELEMETRY': '1', 'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1'}
            cmd = [*FENCE, str(Path(codex).resolve())]
            assert subprocess.check_output([*cmd, '--version'], cwd=cwd, env=env, stderr=subprocess.DEVNULL, text=True).strip() == f'codex-cli {version}'
            config = state / 'config.toml'
            hook = root / 'synthetic_hook.py'
            trace = root / 'fixture-events.jsonl'
            hook.write_text('import json, sys, time\nfrom pathlib import Path\n'
                            'event = json.load(sys.stdin)\n'
                            'with Path(sys.argv[1]).open("a") as f:\n'
                            '    print(json.dumps([event.get("hook_event_name"), event.get("source")]), file=f)\n'
                            'if event.get("hook_event_name") == "UserPromptSubmit":\n'
                            '    if event.get("prompt") == "ACM_HOLD_FIXTURE":\n'
                            '        time.sleep(30)  # cancelled by turn/interrupt; fallback is still denial\n'
                            '    if event.get("prompt") == "ACM_EXIT2_FIXTURE":\n'
                            '        print("ACM_FIXTURE_EXIT2", file=sys.stderr)\n'
                            '        sys.exit(2)\n'
                            '    print(json.dumps({"decision":"block", "reason":"ACM_FIXTURE_DENIAL"}))\n')
            command = f'/usr/bin/python3 -I {hook} {trace}'
            base = ('model_provider="acmfixture"\nmodel="gpt-6-sol"\n'
                    '[model_providers.acmfixture]\nname="Offline fixture"\nwire_api="responses"\nenv_key="ACM_FIXTURE_KEY_NOT_SET"\n'
                    '[features]\nhooks=true\nmulti_agent=true\n[memories]\ngenerate_memories=false\nuse_memories=false\n'
                    f'[projects.{json.dumps(str(cwd))}]\ntrust_level="trusted"\n')
            if lane == 'inline':
                base += ''.join(f'\n[[hooks.{name}]]\n[[hooks.{name}.hooks]]\ntype="command"\ncommand={json.dumps(command)}\n'
                                for name in ('SessionStart', 'UserPromptSubmit'))
            else:
                (state / 'hooks.json').write_text(json.dumps({'hooks': {
                    event: [{'hooks': [{'type': 'command', 'command': command}]}] for event in ('SessionStart', 'UserPromptSubmit')}}))
            config.write_text(base)
            (state / 'agents/fixture.toml').write_text('name="acm_participant"\ndescription="ACM_PARTICIPANT_MARKER"\n'
                                                     'developer_instructions="Synthetic participant only."\n')
            rendered = subprocess.check_output([*cmd, 'debug', 'prompt-input', 'ACM_WORKFLOW_DISCOVERY'], cwd=cwd, env=env,
                                               stderr=subprocess.DEVNULL, text=True, timeout=8)
            assert 'ACM_PARTICIPANT_MARKER' in rendered and 'spawn_agent' in rendered
            with Rpc([*cmd, 'app-server'], cwd, env) as rpc:
                registered = rpc.call('hooks/list', {'cwds': [str(cwd)]})['data'][0]['hooks']
                assert len(registered) == 2 and {row['trustStatus'] for row in registered} == {'untrusted'}, registered
            assert not trace.exists()
            if lane == 'json':
                # A named TOML layer does not replace root hooks.json. No trust
                # is granted in this observation-only TUI invocation.
                (state / 'demonotes-fixture.config.toml').write_text(
                    f'[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype="command"\ncommand={json.dumps(command + " extra")}\n')
                layered = pexpect.spawn(cmd[0], [*cmd[1:], '--profile', 'demonotes-fixture', '--no-daemon', '--no-alt-screen'],
                                        cwd=str(cwd), env=env, encoding='utf-8', timeout=8, dimensions=(32, 115))
                try:
                    layered.expect_exact('3 hooks are new or changed')
                finally:
                    layered.close(force=True)
                assert not trace.exists()
            # Answer startup trust UI for our two generated commands only, with no prompt.
            tui = pexpect.spawn(cmd[0], [*cmd[1:], '--no-daemon', '--no-alt-screen'], cwd=str(cwd), env=env,
                                encoding='utf-8', timeout=8, dimensions=(32, 115))
            try:
                tui.expect_exact('Trust all and continue')
                tui.send('\x1b[B')
                tui.send('\r')
                tui.expect_exact('Trusting hooks')
                tui.expect(r'Ask Codex to do anything')
            finally:
                tui.close(force=True)
            assert len(tomllib.loads(config.read_text())['hooks']['state']) == 2
            with Rpc([*cmd, 'app-server'], cwd, env) as rpc:
                registered = rpc.call('hooks/list', {'cwds': [str(cwd)]})['data'][0]['hooks']
                assert {row['trustStatus'] for row in registered} == {'trusted'}, registered
                thread = rpc.call('thread/start', {'cwd': str(cwd), 'approvalPolicy': 'never', 'sandbox': 'read-only'})['thread']['id']
                _, runs = hook_evidence(rpc, thread, send_turn(rpc, thread, 'ACM_DENIED_FIXTURE'))
                assert [(row['eventName'], row['status']) for row in runs] == [('sessionStart', 'completed'), ('userPromptSubmit', 'blocked')]
                assert runs[-1]['entries'] == [{'kind': 'feedback', 'text': 'ACM_FIXTURE_DENIAL'}]
                _, runs = hook_evidence(rpc, thread, send_turn(rpc, thread, 'ACM_EXIT2_FIXTURE'))
                assert len(runs) == 1 and runs[0]['status'] == 'blocked' and 'ACM_FIXTURE_EXIT2' in str(runs[0]['entries']), runs
                held = send_turn(rpc, thread, 'ACM_HOLD_FIXTURE')
                if not any(row.get('method') == 'hook/started' and row['params']['turnId'] == held for row in rpc.seen):
                    rpc.until(lambda row: row.get('method') == 'hook/started' and row['params']['turnId'] == held)
                rpc.call('turn/interrupt', {'threadId': thread, 'turnId': held})
                prior = [row for row in rpc.seen if row.get('method') == 'turn/completed' and row['params']['turn']['id'] == held]
                status = prior[0]['params']['turn']['status'] if prior else hook_evidence(rpc, thread, held)[0]
                assert status == 'interrupted', status
            with Rpc([*cmd, 'app-server'], cwd, env) as rpc:
                resumed = rpc.call('thread/resume', {'threadId': thread, 'cwd': str(cwd), 'approvalPolicy': 'never', 'sandbox': 'read-only'})
                assert resumed['thread']['id'] == thread and resumed['sandbox']['type'] == 'readOnly'
                _, runs = hook_evidence(rpc, thread, send_turn(rpc, thread, 'ACM_DENIED_AFTER_RESUME'))
                assert [(row['eventName'], row['status']) for row in runs] == [('sessionStart', 'completed'), ('userPromptSubmit', 'blocked')]
                events = [json.loads(line) for line in trace.read_text().splitlines()]
                assert events[0] == ['SessionStart', 'startup'] and events[-2:] == [['SessionStart', 'resume'], ['UserPromptSubmit', None]]
            acm, local = verify_acm(root, state, cwd, cmd, env, trace)
            # Change the declaration, not the script; native hash binds hook registration.
            edit = config if lane == 'inline' else state / 'hooks.json'
            edit.write_text(edit.read_text().replace(command, command + ' changed', 1))
            refused = subprocess.run([*acm, *local, '--profile', 'fixture', '--', 'codex'], cwd=cwd, env=env,
                                     capture_output=True, text=True, timeout=8)
            assert refused.returncode == 2 and json.loads(refused.stderr)['error']['code'] == 'PLAN_BLOCKED'
            with Rpc([*cmd, 'app-server'], cwd, env) as rpc:
                rows = rpc.call('hooks/list', {'cwds': [str(cwd)]})['data'][0]['hooks']
                assert {row['eventName']: row['trustStatus'] for row in rows} == {'sessionStart': 'modified', 'userPromptSubmit': 'trusted'}
                sentinel = trace.read_text()
                blocked_thread = rpc.call('thread/start', {'cwd': str(cwd), 'approvalPolicy': 'never', 'sandbox': 'read-only'})['thread']['id']
                _, runs = hook_evidence(rpc, blocked_thread, send_turn(rpc, blocked_thread, 'ACM_GUARD_AFTER_MODIFICATION'))
                assert not any(row['eventName'] == 'sessionStart' and row['status'] == 'completed' for row in runs)
                assert trace.read_text().removeprefix(sentinel).splitlines() == ['["UserPromptSubmit", null]']
            print(json.dumps({'lane': lane, 'nativeFixtureTrustOnly': True, 'startupAndPromptHookExecuted': True,
                              'nativeBlockAndExitTwo': True, 'modifiedHookNotExecuted': True, 'participantRendered': True,
                              **({'namedLayerRetainsJsonHooks': True} if lane == 'json' else {}),
                              'acmLaunchRetainedNativeBlocking': True, 'acmRefusedChangedTrust': True,
                              'acmRenderedUserProjectAndDeveloperOnce': True, 'thirdPartyPathRuleDoesNotRegister': True,
                              'fixedSkillLinkDiscoveredAndDisabled': True,
                              'selectedHookFirstUseAndExclusion': True, 'externalAgentRenderedOnlyWhenSelected': True,
                              'turnInterruptedAndThreadResumed': True, 'subagentInvocations': 0, 'modelCalls': 0}))


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == '--fenced':
        checklist()
        fenced_exec(sys.argv[2:])
    else:
        main()
