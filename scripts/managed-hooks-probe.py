#!/usr/bin/env python3
"""Run real Linux Codex, Claude and Pi Hooks from an isolated ACM configuration."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
from pathlib import Path
import runpy
import select
import shutil
import subprocess
import tempfile
from threading import Barrier
import time


HERE = Path(__file__).resolve().parent
codex_fixture = runpy.run_path(str(HERE / 'codex-hook-migration-probe.py'))
fence, rpc = codex_fixture['FENCE'], codex_fixture['Rpc']
original = codex_fixture['probe']


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


class Fixture:
    def __init__(self, root, pi):
        self.root = root
        self.home, self.work, self.library, self.config = (root / name for name in ('home', 'work', 'library', 'config'))
        self.codex_home, self.notebook, self.claude_home, self.pi_home = (
            self.home / name for name in ('.codex', '.codex-profiles/notebook', '.claude', '.pi/agent'))
        self.trace = self.work / 'trace'
        for dir in (self.codex_home, self.notebook, self.claude_home, self.pi_home, self.work,
                    self.library / 'managed', self.config / 'profiles', self.home / 'bin'):
            dir.mkdir(parents=True)
        self.codex, self.claude, self.node = (str(Path(shutil.which(name)).resolve(strict=True)) for name in ('codex', 'claude', 'node'))
        self.pi = str(Path(pi).resolve(strict=True))
        wrapper = self.home / 'bin/codex-notebook'
        wrapper.write_text('#!/bin/sh\nexport CODEX_HOME="$HOME/.codex-profiles/notebook"\nexec codex "$@"\n')
        wrapper.chmod(0o700)
        for name, command in (('codex', self.codex), ('pi', self.pi), ('claude', self.claude)):
            (self.home / 'bin' / name).symlink_to(command)
        self.env = {'HOME': str(self.home), 'PATH': f'{self.home}/bin:{Path(self.node).parent}:/usr/bin:/bin',
                    'TERM': 'xterm-256color', 'TMPDIR': str(root), 'DISABLE_TELEMETRY': '1',
                    'DISABLE_AUTOUPDATER': '1', 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC': '1',
                    'GIT_CONFIG_GLOBAL': '/dev/null', 'GIT_CONFIG_NOSYSTEM': '1'}
        self.policy, self.device = self.config / 'config.toml', self.config / 'device.toml'
        self.policy.write_text('version=2\n[hooks.managed]\ncodex=["session-policy"]\nclaude=["session-policy"]\npi=["session-policy"]\n')
        (self.config / 'profiles/without.toml').write_text('[hooks.managed]\ncodex=[]\nclaude=[]\npi=[]\n')
        (self.config / 'profiles/notebook.toml').write_text('# A named environment, independent of the account.\n')
        self.device_source = (f'version=1\nplatform="linux"\n[roots]\nmanaged-hooks={json.dumps(str(self.library))}\n'
                              f'[engines.codex]\nexecutable={json.dumps(self.node)}\nnodeEntry={json.dumps(self.codex)}\n'
                              f'[engines.claude]\nexecutable={json.dumps(self.claude)}\n'
                              f'[engines.pi]\nexecutable={json.dumps(self.pi)}\n')
        self.device.write_text(self.device_source)
        self.acm = [*fence, self.node, str(HERE.parent / 'bin/acm.mjs')]
        self.flags = ['--policy', str(self.policy), '--device', str(self.device)]

    def run(self, args, *, env=None, expected=0, stdin=None):
        result = subprocess.run(list(map(str, args)), cwd=self.work, env=env or self.env, encoding='utf8',
                                input=stdin, capture_output=True, timeout=35)
        if expected is not None:
            assert result.returncode == expected, (result.returncode, result.stdout, result.stderr)
        return result

    def manifest(self, engine, payload):
        file = self.library / f'managed/{engine}.json'
        file.write_text(json.dumps({'version': 1, **payload}) + '\n')
        return file

    def approve(self, engine, manifest):
        approvals = self.config / 'approvals.toml'
        with approvals.open('a') as file:
            file.write(f'{engine} = "{digest(manifest)}"\n')
        self.device.write_text(self.device_source + '[hookApprovals]\n' + approvals.read_text())

    def preview(self, entry, *flags, expected=0):
        option = '--entry' if entry == 'codex-notebook' else '--engine'
        result = self.run([*self.acm, 'preview', '--json', *self.flags, option, entry, *flags], expected=expected)
        return json.loads(result.stdout)

    def managed(self, entry, *env):
        return [*self.acm, *self.flags, *env, '--', entry]

    def read_trace(self):
        return self.trace.read_text().splitlines() if self.trace.exists() else []

    def clear_trace(self):
        self.trace.write_text('')


def group(label, handler, matcher=None):
    return {'id': label, 'hooks': [handler], **({'matcher': matcher} if matcher is not None else {})}


def command(shell, **settings):
    return {'type': 'command', 'command': shell, **settings}


def test_codex(f):
    script = f.library / 'audit.py'
    script.write_text('from pathlib import Path\nimport json,sys\n'
                      'event=json.load(sys.stdin)\nassert Path.cwd() == Path(event["cwd"])\n'
                      'with Path("trace").open("a") as out: out.write(sys.argv[1]+"\\n")\n'
                      'if sys.argv[1]=="barrier" or sys.argv[1]=="policy" and event["prompt"]=="DENY":\n'
                      '    print(json.dumps({"decision":"block","reason":sys.argv[1]}))\n')
    config = ('model_provider="fixture"\n[model_providers.fixture]\nname="Offline fixture"\n'
              'wire_api="responses"\nenv_key="ACM_FIXTURE_KEY_NOT_SET"\n')
    command_prefix = '/usr/bin/python3 -I "${CODEX_HOME:-$HOME/.codex}/hooks/audit.py" '
    baseline = {'hooks': {'UserPromptSubmit': [{'hooks': [command(command_prefix + 'barrier')]}]}}
    manage = {'SessionStart': [group('not-selected', command(command_prefix + 'ignored'), 'startup'),
                               group('session-policy', command(command_prefix + 'startup'), 'startup'),
                               group('session-policy', command(command_prefix + 'resume'), 'resume')],
              'UserPromptSubmit': [group('session-policy', command(command_prefix + 'policy'))]}
    f.manifest('codex', {'files': {'audit.py': digest(script)}, 'nativeFiles': {'hooks/audit.py': 'audit.py'}, 'groups': manage})

    def turn(argv, prompt):
        f.clear_trace()
        with rpc([*argv, 'app-server'], f.work, f.env) as client:
            return client_turn(client, prompt)

    def client_turn(client, prompt):
        thread = client.call('thread/start', {'cwd': str(f.work), 'sandbox': 'read-only', 'approvalPolicy': 'never'})['thread']['id']
        _, runs = original['hook_evidence'](client, thread, original['send_turn'](client, thread, prompt))
        return [entry['text'] for run in runs for entry in run['entries'] if entry['kind'] == 'feedback']

    for root, name in ((f.codex_home, 'codex'), (f.notebook, 'codex-notebook')):
        (root / 'hooks').mkdir()
        (root / 'hooks/audit.py').symlink_to(script)
        (root / 'config.toml').write_text(config)
        registration = root / 'hooks.json'
        registration.write_text(json.dumps(baseline))
        native = [*fence, str(f.home / 'bin' / name)]
        codex_fixture['approve_fixture'](native, f.work, f.env)
        pending = f.preview(name, expected=2)['managedHooks']
        assert pending['status'] == 'native-review-required' and len(pending['nativeReview']) == 3, pending
        failed = f.run([*f.managed(name), 'app-server'], expected=2)
        assert 'MANAGED_HOOKS' in failed.stderr
        review = f.preview(name, '--hook-review-args')['nativeReviewArgv']
        codex_fixture['approve_fixture'](native, f.work, f.env, review)
        ready = f.preview(name)['managedHooks']
        assert ready['status'] == 'ready' and len(ready['rows'][0]['slots']) == 3
        assert turn(f.managed(name), 'ALLOW') == ['barrier']
        assert Counter(f.read_trace()) == Counter(['startup', 'policy', 'barrier'])
        assert set(turn(f.managed(name), 'DENY')) == {'barrier', 'policy'}
        assert Counter(f.read_trace()) == Counter(['startup', 'policy', 'barrier'])
        assert turn(native, 'DENY') == ['barrier'] and f.read_trace() == ['barrier']
        assert turn(f.managed(name, '--env', 'without'), 'DENY') == ['barrier'] and f.read_trace() == ['barrier']
        registration.write_text(json.dumps({'hooks': {'UserPromptSubmit': [{'hooks': [command(command_prefix + 'policy')]}]}}))
        assert 'native registration' in ' '.join(f.preview(name, expected=2)['issues'])
        registration.write_text(json.dumps(baseline))
    print('Codex default and Notebook: independent approval, matchers, positive/negative events, one execution, and rollback')

    with rpc([*f.managed('codex-notebook'), 'app-server'], f.work, f.env) as selected:
        with rpc([*f.managed('codex-notebook', '--env', 'without'), 'app-server'], f.work, f.env) as empty:
            for client, feedback, trace in ((selected, {'barrier', 'policy'}, ['startup', 'policy', 'barrier']),
                                            (empty, {'barrier'}, ['barrier']),
                                            (selected, {'barrier', 'policy'}, ['startup', 'policy', 'barrier'])):
                f.clear_trace()
                assert set(client_turn(client, 'DENY')) == feedback
                assert Counter(f.read_trace()) == Counter(trace)
    assert set(turn(f.managed('codex-notebook'), 'DENY')) == {'barrier', 'policy'}
    assert Counter(f.read_trace()) == Counter(['startup', 'policy', 'barrier'])
    print('Parallel Notebook App-servers retained their independent Hook selections through A → B → A.')

    f.policy.write_text('version=2\n[hooks.codex_accounts]\ndefault=[]\nnotebook=["session-policy"]\n')
    f.device.write_text(f.device_source + '[hookCodexHomes]\n'
                        f'default={json.dumps(str(f.codex_home))}\nnotebook={json.dumps(str(f.notebook))}\n')
    default = f.preview('codex', '--env', 'notebook')
    assert default['codexHookAccount'] == 'default' and 'managedHooks' not in default
    assert turn(f.managed('codex', '--env', 'notebook'), 'DENY') == ['barrier'] and f.read_trace() == ['barrier']
    notebook = f.preview('codex-notebook', '--env', 'without')
    assert notebook['codexHookAccount'] == 'notebook' and notebook['managedHooks']['status'] == 'ready'
    assert set(turn(f.managed('codex-notebook', '--env', 'without'), 'DENY')) == {'barrier', 'policy'}
    assert Counter(f.read_trace()) == Counter(['startup', 'policy', 'barrier'])
    f.policy.write_text('version=2\n')
    f.device.write_text(f.device_source + '[managedHookAccounts.codex.notebook]\n'
                        f'home={json.dumps(str(f.notebook))}\nids=["session-policy"]\n')
    assert 'managedHooks' not in f.preview('codex', '--env', 'notebook')
    assert f.preview('codex-notebook', '--env', 'notebook')['managedHooks']['status'] == 'ready'
    assert set(turn(f.managed('codex-notebook', '--env', 'notebook'), 'DENY')) == {'barrier', 'policy'}
    f.policy.write_text('version=2\n[hooks.managed]\nclaude=["session-policy"]\npi=["session-policy"]\n')
    f.device.write_text(f.device_source)
    print('Codex HOME scope: the Notebook env did not select Hooks for the default HOME, and the Notebook wrapper selected independently')


def test_claude(f):
    script = f.library / 'claude.py'
    script.write_text('from pathlib import Path\nimport json,sys\n'
                      'event=json.load(sys.stdin)\nassert Path.cwd() == Path(event["cwd"])\n'
                      'with Path("trace").open("a") as out: out.write(sys.argv[1]+"\\n")\n'
                      'if sys.argv[1]=="policy" and event["prompt"]=="FAIL":\n    sys.exit(7)\n'
                      'if sys.argv[1]==("policy" if event["prompt"]=="DENY" else "barrier") and event["prompt"]!="FAIL":\n'
                      '    print(json.dumps({"decision":"block","reason":sys.argv[1]}))\n')
    (f.claude_home / 'claude.py').symlink_to(script)
    baseline = f.claude_home / 'settings.json'
    prefix = '/usr/bin/python3 -I "$HOME/.claude/claude.py" '
    original_settings = json.dumps({'hooks': {'UserPromptSubmit': [{'hooks': [command(prefix + 'barrier')]}]}})
    baseline.write_text(original_settings)
    manifest = f.manifest('claude', {'files': {'claude.py': digest(script)}, 'nativeFiles': {'claude.py': 'claude.py'},
                                     'groups': {'SessionStart': [group('session-policy', command('/usr/bin/python3',
                                                                                               args=['-I', str(f.claude_home / 'claude.py'), 'startup']), 'startup'),
                                                                 group('session-policy', command(prefix + 'resume'), 'resume')],
                                                'UserPromptSubmit': [group('session-policy', command(prefix + 'policy', onFailure='block'))]}})
    assert f.preview('claude', expected=2)['managedHooks']['status'] == 'device-review-required'
    f.approve('claude', manifest)
    assert f.preview('claude')['managedHooks']['status'] == 'ready'
    f.env['ANTHROPIC_API_KEY'] = 'fixture-no-network'
    cli = ['--print', '--no-session-persistence', '--tools', '']
    for prompt in ('ALLOW', 'DENY'):
        f.clear_trace()
        result = f.run([*f.managed('claude'), *cli, '--', prompt], expected=None)
        assert Counter(f.read_trace()) == Counter(['startup', 'barrier', 'policy']), (result.stderr, f.read_trace())
        assert ('policy' if prompt == 'DENY' else 'barrier') in result.stdout, result.stdout
    f.clear_trace()
    f.run([*fence, f.claude, *cli, '--', 'BARE'], expected=None)
    assert f.read_trace() == ['barrier'] and baseline.read_text() == original_settings
    f.clear_trace()
    result = f.run([*f.managed('claude'), *cli, '--', 'FAIL'], expected=None)
    assert 'blocked by hook' in (result.stdout + result.stderr).lower() and Counter(f.read_trace()) == Counter(['startup', 'barrier', 'policy']), (
        result.returncode, result.stdout, result.stderr, f.read_trace())
    conflict = f.preview('claude', '--', '--settings', '{}', expected=2)
    assert conflict['managedHooks']['status'] == 'blocked'
    f.policy.write_text('version=2\n')
    f.device.write_text(f.device_source + '[managedHookAccounts.claude.local]\n'
                        f'home={json.dumps(str(f.claude_home))}\nids=["session-policy"]\n'
                        f'[hookApprovals]\nclaude="{digest(manifest)}"\n')
    assert f.preview('claude')['claudeHookAccount'] == 'local'
    assert f.preview('claude', '--env', 'notebook')['managedHooks']['status'] == 'ready'
    f.clear_trace()
    f.run([*f.managed('claude', '--env', 'notebook'), *cli, '--', 'DENY'], expected=None)
    assert Counter(f.read_trace()) == Counter(['startup', 'barrier', 'policy'])
    other = {**f.env, 'CLAUDE_CONFIG_DIR': str(f.home / 'different-claude-account')}
    raw = f.run([*f.acm, 'preview', '--engine', 'claude', '--json', *f.flags], env=other).stdout
    assert 'managedHooks' not in json.loads(raw)
    f.policy.write_text('version=2\n[hooks.managed]\npi=["session-policy"]\n')
    print('Claude: device approval, additive native settings, positive/negative events, one execution, and baseline preservation')


def test_pi(f):
    (f.library / 'pi').mkdir()
    helper, extension = f.library / 'pi/helper.ts', f.library / 'pi/index.ts'
    helper.write_text('import {appendFileSync} from "node:fs";\nexport const trace = (s) => appendFileSync("trace", s+"\\n");\n')
    extension.write_text('import {trace} from "./helper.ts";\nexport default function(pi) {\n'
                         'pi.on("session_start", () => trace("startup"));\n'
                         'pi.on("user_bash", event => { trace(event.command); if(event.command.endsWith("DENY"))\n'
                         'return {result:{output:"ACM_PI_DENIED",exitCode:2,cancelled:false,truncated:false}}; });\n}\n')
    manifest = f.manifest('pi', {'files': {str(file.relative_to(f.library)): digest(file) for file in (extension, helper)},
                                 'extensions': {'session-policy': {'entry': 'pi/index.ts', 'events': ['session_start', 'user_bash']}}})
    assert f.preview('pi', expected=2)['managedHooks']['status'] == 'device-review-required'
    f.approve('pi', manifest)
    assert f.preview('pi')['managedHooks']['status'] == 'ready'
    discovered = f.pi_home / 'extensions/existing'
    discovered.mkdir(parents=True)
    shutil.copyfile(extension, discovered / 'index.ts')
    conflict = f.preview('pi', expected=2)
    assert 'already reachable' in ' '.join(conflict['issues'])
    (discovered / 'index.ts').unlink()
    cli = ['--offline', '--no-session', '--mode', 'rpc']
    def request(launch, body):
        with subprocess.Popen(list(map(str, launch)), cwd=f.work, env=f.env, stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.PIPE) as process:
            try:
                process.stdin.write((json.dumps(body) + '\n').encode())
                process.stdin.flush()
                captured = b''
                deadline = time.monotonic() + 15
                while time.monotonic() < deadline:
                    readable, _, _ = select.select([process.stdout], [], [], max(0, deadline-time.monotonic()))
                    if not readable:
                        break
                    chunk = os.read(process.stdout.fileno(), 8192)
                    if not chunk:
                        break
                    captured += chunk
                    while b'\n' in captured:
                        line, captured = captured.split(b'\n', 1)
                        row = json.loads(line)
                        if row.get('id') == body['id'] and row.get('type') == 'response':
                            return row
                raise AssertionError(('No Pi RPC response', captured.decode(), f.read_trace()))
            finally:
                process.stdin.close()
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait(timeout=3)

    for text, expected in [('ALLOW', 'ALLOW'), ('DENY', 'ACM_PI_DENIED')]:
        f.clear_trace()
        command_text = f'printf {text}'
        opts = {'id': 'fixture', 'type': 'bash', 'command': command_text}
        result = request([*f.managed('pi'), *cli], opts)
        assert expected in json.dumps(result) and f.read_trace() == ['startup', command_text], (result, f.read_trace())
    f.clear_trace()
    f.run([*fence, f.pi, *cli], stdin='{"type":"get_state"}\n')
    assert f.read_trace() == []
    with helper.open('a') as file:
        file.write('// Local change\n')
    assert 'asset changed' in ' '.join(f.preview('pi', expected=2)['issues'])
    broken = f.library / 'pi/broken.ts'
    broken.write_text('export default function () { throw new Error("Synthetic registration failure"); }\n')
    old_approval = f.config / 'approvals.toml'
    old_approval.write_text('\n'.join(line for line in old_approval.read_text().splitlines() if not line.startswith('pi')) + '\n')
    manifest = f.manifest('pi', {'files': {'pi/broken.ts': digest(broken)},
                                 'extensions': {'session-policy': {'entry': 'pi/broken.ts', 'events': ['session_start']}}})
    f.approve('pi', manifest)
    result = f.run([*f.managed('pi'), *cli], expected=2, stdin='{"type":"get_state"}\n')
    assert 'Required Pi Hook extension failed to load' in result.stderr and not result.stdout
    print('Pi: pinned multi-file extension, native positive/negative RPC events, one execution, bare-path separation, and registration failure')


def test_pi_tool_events(f):
    """Drive native tool events with synthetic model output and no network."""
    hooks = f.library / 'tool-events.mjs'
    hooks.write_text('''import { appendFileSync } from 'node:fs';
import { basename } from 'node:path';
const trace = (event, ...fields) => appendFileSync(process.env.ACM_FIXTURE_TRACE,
  JSON.stringify([event, ...fields]) + '\\n');
const matches = event => event.toolName === 'read' && /^fixture-(allow|deny)\\.txt$/.test(basename(event.input.path));
export default function (pi) {
  pi.on('session_start', event => trace(event.type, event.reason));
  pi.on('tool_call', event => {
    if (!matches(event)) return;
    trace(event.type, event.toolName, event.toolCallId);
    if (basename(event.input.path) === 'fixture-deny.txt') return { block: true, reason: 'ACM_FIXTURE_BLOCKED' };
  });
  pi.on('tool_result', event => {
    if (!matches(event)) return;
    trace(event.type, event.toolName, event.toolCallId, event.isError,
      event.content.some(item => item.text?.includes('FIXTURE_READ_ALLOW')));
    return { content: [{ type: 'text', text: 'ACM_FIXTURE_RESULT_REPLACED' }] };
  });
}
''')
    provider = f.root / 'fixture-provider.mjs'
    # Both vetted Pi distributions make the native stream implementation available here.
    modules = Path(f.pi).parents[3]
    stream_module = modules / 'pi-ai/dist/utils/event-stream.js'
    assert stream_module.is_file()
    provider.write_text(f'import {{createAssistantMessageEventStream}} from {json.dumps(stream_module.as_uri())};\n' + '''
export default function (pi) {
  pi.registerProvider('fixture', {
    baseUrl: 'http://127.0.0.1:1', apiKey: 'offline-fixture', api: 'openai-completions',
    models: [{ id: 'local', name: 'Synthetic', reasoning: false, input: ['text'],
      contextWindow: 4096, maxTokens: 128, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    streamSimple(model, context) {
      const result = context.messages.find(message => message.role === 'toolResult');
      const input = context.messages.find(message => message.role === 'user').content;
      const target = (typeof input === 'string' ? input : input[0].text).trim();
      if (!['allow', 'deny', 'other'].includes(target)) throw new Error('Unexpected fixture prompt');
      const message = {
        role: 'assistant', api: model.api, model: model.id, provider: model.provider, timestamp: Date.now(),
        usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: result ? 'stop' : 'toolUse',
        content: result ? [{ type: 'text', text: result.content.map(item => item.text).join(' ') }]
          : [{ type: 'toolCall', id: 'fixture-read', name: 'read', arguments: { path: `fixture-${target}.txt` } }],
      };
      const stream = createAssistantMessageEventStream();
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'done', reason: message.stopReason, message });
      return stream;
    },
  });
}
''')
    for name in ('allow', 'deny', 'other'):
        (f.work / f'fixture-{name}.txt').write_text(f'FIXTURE_READ_{name.upper()}\n')
    f.policy.write_text('version=2\n')
    (f.config / 'profiles/on.toml').write_text('[hooks.managed]\npi=["tool-events"]\n')
    manifest = f.manifest('pi', {'files': {hooks.name: digest(hooks)}, 'extensions': {
        'tool-events': {'entry': hooks.name, 'events': ['session_start', 'tool_call', 'tool_result']}}})
    records = {}

    def preview(action, scope, label, code, status, message=None):
        result = f.run([*f.acm, action, '--json', *f.flags, '--engine', 'pi', *scope], expected=code)
        report = json.loads(result.stdout)
        actual = report.get('managedHooks', {}).get('status')
        assert actual == status, report
        if message:
            assert message in ' '.join(report['issues']), report
        records[label] = {'exit': result.returncode, 'stdout': report, 'stderr': result.stderr}

    def invoke(label, scope, case, expected_trace, expected_output, *, bare=False, code=0, barrier=None):
        trace = f.root / f'{label}.jsonl'
        command = [*fence, f.pi] if bare else f.managed('pi', *scope)
        args = ['--offline', '--no-session', '--no-mcp', '--extension', provider,
                '--tools', 'read', '--model', 'fixture/local', '--print', '--', case]
        if barrier:
            barrier.wait(timeout=10)
        started = time.monotonic()
        result = f.run([*command, *args], expected=code, env={**f.env, 'ACM_FIXTURE_TRACE': str(trace)})
        ended = time.monotonic()
        observed = [json.loads(line) for line in trace.read_text().splitlines()] if trace.exists() else []
        assert observed == expected_trace, (label, observed, result.stdout, result.stderr)
        assert expected_output in (result.stdout if code == 0 else result.stderr), (label, result.stdout, result.stderr)
        if code == 0 and case == 'deny' and expected_trace:
            assert 'FIXTURE_READ_DENY' not in result.stdout
        return {'exit': result.returncode, 'stdout': result.stdout, 'stderr': result.stderr, 'trace': observed,
                'started': started, 'ended': ended}

    on = ['--env', 'on']
    startup = [['session_start', 'startup']]
    call = ['tool_call', 'read', 'fixture-read']
    allowed = [*startup, call, ['tool_result', 'read', 'fixture-read', False, True]]
    rejected = [*startup, call]
    for action in ('preview', 'doctor'):
        preview(action, on, f'{action}-unapproved', 2, 'device-review-required', 'requires device approval')
    records['start-unapproved'] = invoke('unapproved', on, 'allow', [], 'requires device approval', code=2)
    f.approve('pi', manifest)
    for action in ('preview', 'doctor'):
        preview(action, on, f'{action}-on', 0, 'ready')
        preview(action, [], f'{action}-common', 0, None)
        preview(action, ['--env', 'on,without'], f'{action}-empty', 0, None)
    records['bare'] = invoke('bare', [], 'deny', [], 'FIXTURE_READ_DENY', bare=True)
    records['allow'] = invoke('allow', on, 'allow', allowed, 'ACM_FIXTURE_RESULT_REPLACED')
    records['deny'] = invoke('deny', on, 'deny', rejected, 'ACM_FIXTURE_BLOCKED')
    records['other'] = invoke('other', on, 'other', startup, 'FIXTURE_READ_OTHER')
    records['empty'] = invoke('empty', ['--env', 'on,without'], 'deny', [], 'FIXTURE_READ_DENY')
    with ThreadPoolExecutor(max_workers=2) as pool:
        barrier = Barrier(2)
        selected = pool.submit(invoke, 'parallel-on', on, 'deny', rejected, 'ACM_FIXTURE_BLOCKED', barrier=barrier)
        unselected = pool.submit(invoke, 'parallel-common', [], 'deny', [], 'FIXTURE_READ_DENY', barrier=barrier)
        records['parallel-on'], records['parallel-common'] = selected.result(), unselected.result()
        pair = [records['parallel-on'], records['parallel-common']]
        assert max(row['started'] for row in pair) < min(row['ended'] for row in pair)
    records['back-common'] = invoke('back-common', [], 'deny', [], 'FIXTURE_READ_DENY')
    assert not list(f.root.glob('acm-native-*')), 'A disposable session directory leaked'

    snapshot = hooks.read_bytes()
    hooks.write_bytes(snapshot + b'\n// fixture changed\n')
    for action in ('preview', 'doctor'):
        preview(action, on, f'{action}-asset-changed', 2, 'blocked', 'asset changed')
    records['start-asset-changed'] = invoke('asset-changed', on, 'allow', [], 'asset changed', code=2)
    hooks.write_bytes(snapshot)
    snapshot = manifest.read_bytes()
    manifest.write_bytes(snapshot + b'\n')
    for action in ('preview', 'doctor'):
        preview(action, on, f'{action}-manifest-changed', 2, 'device-review-required', 'requires device approval')
    records['start-manifest-changed'] = invoke('manifest-changed', on, 'allow', [], 'requires device approval', code=2)
    manifest.write_bytes(snapshot)
    native = f.work / '.pi/extensions/duplicate.js'
    native.parent.mkdir(parents=True)
    shutil.copyfile(hooks, native)
    for action in ('preview', 'doctor'):
        preview(action, on, f'{action}-native-conflict', 2, 'blocked', 'already reachable')
    records['start-native-conflict'] = invoke('native-conflict', on, 'allow', [], 'already reachable', code=2)
    native.unlink()
    version = f.run([*fence, f.pi, '--version']).stdout.strip()
    print(json.dumps({'pi': f.pi, 'version': version, 'toolEventCases': records}, ensure_ascii=False))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--pi', required=True, help='Path to a verified Pi release executable, without a repair wrapper.')
    source = parser.add_mutually_exclusive_group()
    source.add_argument('--acm-program', type=Path, help='Path to an installed release directory to test instead of the checkout.')
    source.add_argument('--acm-entry', type=Path, help='Path to the actual installed ACM launcher.')
    parser.add_argument('--engine', choices=('codex', 'claude', 'pi'), help='Test only the selected engine.')
    args = parser.parse_args()
    os.umask(0o077)
    original['checklist']()
    with tempfile.TemporaryDirectory(prefix='acm-managed-hook-probe-') as root:
        fixture = Fixture(Path(root), args.pi)
        if args.acm_program:
            fixture.acm = [*fence, fixture.node, str(args.acm_program.resolve(strict=True) / 'bin/acm.mjs')]
        elif args.acm_entry:
            fixture.acm = [*fence, str(args.acm_entry.resolve(strict=True))]
        if args.engine in (None, 'codex'):
            test_codex(fixture)
        if args.engine in (None, 'claude'):
            test_claude(fixture)
        if args.engine in (None, 'pi'):
            test_pi(fixture)
            with tempfile.TemporaryDirectory(prefix='acm-pi-tool-event-probe-') as pi_root:
                tools = Fixture(Path(pi_root), args.pi)
                tools.acm = fixture.acm
                test_pi_tool_events(tools)
