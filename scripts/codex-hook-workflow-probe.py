#!/usr/bin/env python3
"""Opt-in offline Codex 0.178.0 probe. Fresh HOME, fixed fixture commands, no model.

Uses the native TUI trust flow only for generated fixture hooks. No bypass flag,
forged hash, business script, external server, or production approval state.
"""
import ctypes
import errno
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


def main():
    checklist()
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
            assert subprocess.check_output([*cmd, '--version'], cwd=cwd, env=env, stderr=subprocess.DEVNULL, text=True).strip() == 'codex-cli 0.178.0'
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
                (state / 'notebook-fixture.config.toml').write_text(
                    f'[[hooks.SessionStart]]\n[[hooks.SessionStart.hooks]]\ntype="command"\ncommand={json.dumps(command + " extra")}\n')
                layered = pexpect.spawn(cmd[0], [*cmd[1:], '--profile', 'notebook-fixture', '--no-daemon', '--no-alt-screen'],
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
            # Change the declaration, not the script; native hash binds hook registration.
            edit = config if lane == 'inline' else state / 'hooks.json'
            edit.write_text(edit.read_text().replace(command, command + ' changed', 1))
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
                              'turnInterruptedAndThreadResumed': True, 'subagentInvocations': 0, 'modelCalls': 0}))


if __name__ == '__main__':
    if len(sys.argv) > 2 and sys.argv[1] == '--fenced':
        checklist()
        fenced_exec(sys.argv[2:])
    else:
        main()
