import importlib.util
from pathlib import Path
import threading
import time
from types import SimpleNamespace
import unittest
import json
import tempfile
import queue
from unittest.mock import patch
from io import BytesIO


class FakeHarness:
    def __init__(self, **kwargs):
        self.stop = threading.Event()
        self.started = threading.Event()
        self.sessions = []
        self.client = SimpleNamespace(request=self.request, _proc=SimpleNamespace(pid=None, poll=lambda: 0))

    def start_session(self, native_id):
        self.sessions.append(native_id)
        return SimpleNamespace(run=lambda text, **kwargs: self.run(native_id, text, **kwargs))

    def resume_session(self, native_id):
        if native_id == 'missing':
            raise ValueError('Missing session')
        return self.start_session(native_id)

    def run(self, native_id, text, on_notification=None):
        if on_notification:
            on_notification(SimpleNamespace(method='session.event', payload={'sessionId': native_id, 'event': {'type': 'tool/call', 'seq': 4, 'data': {'reasoning': 'private-thinking', 'apiKey': 'private-key'}}}))
        self.started.set()
        if text == 'block':
            self.stop.wait(2)
        return SimpleNamespace(final_response=native_id + ':' + text, finish_reason='completed')

    def request(self, method, params, *, response_model, timeout_seconds=None):
        if method != 'shutdown':
            raise ValueError('Only real native shutdown mapping is supported here')
        self.stop.set()
        return response_model.model_validate({})

    def close(self):
        self.stop.set()
        self.client._proc = None


class BridgeTests(unittest.TestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[2] / 'server' / 'harness' / 'session_bridge.py'
        self.assertTrue(path.exists(), 'persistent Python bridge must exist')
        spec = importlib.util.spec_from_file_location('session_bridge', path)
        self.module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.module)
        self.events = []
        self.bridge = self.module.SessionBridge(emit=self.events.append, harness_factory=FakeHarness)

    def test_successful_owned_sdk_close_confirms_teardown_when_sdk_already_cleared_its_process_handle(self):
        closed = []
        self.bridge.harness = SimpleNamespace(client=SimpleNamespace(_proc=None), close=lambda: closed.append(True))
        self.assertTrue(self.bridge.close_owned())
        self.assertEqual(closed, [True])

    def call(self, call_id, op, **payload):
        self.bridge.handle({'v': 1, 'id': call_id, 'type': 'request', 'payload': {'op': op, **payload}})

    def wait_response(self, call_id):
        until = time.monotonic() + 2
        while time.monotonic() < until:
            values = [e for e in self.events if e['id'] == call_id and e['type'] in ('response', 'error')]
            if values:
                return values[-1]
            time.sleep(0.005)
        self.fail('No response to ' + call_id)

    def test_two_turns_use_same_native_identity(self):
        self.call('open', 'open', nativeSessionId='native-1', options={})
        self.call('a', 'input', input='first')
        self.assertEqual(self.wait_response('a')['payload']['text'], 'native-1:first')
        self.call('b', 'input', input='second')
        self.assertEqual(self.wait_response('b')['payload']['text'], 'native-1:second')
        self.assertEqual(self.bridge.harness.sessions, ['native-1'])
        self.call('close', 'close')

    def test_cancel_is_processed_during_blocked_run(self):
        self.call('open', 'open', nativeSessionId='native-1', options={})
        self.call('work', 'input', input='block')
        self.assertTrue(self.bridge.harness.started.wait(1))
        self.call('cancel', 'cancel')
        self.assertEqual(self.wait_response('cancel')['payload']['state'], 'interrupted')
        self.assertEqual(self.wait_response('work')['payload']['code'], 'INTERRUPTED')

    def test_missing_resume_does_not_create_new_session(self):
        self.call('resume', 'resume', nativeSessionId='missing', options={})
        self.assertEqual(self.wait_response('resume')['type'], 'error')
        self.assertEqual(self.bridge.harness.sessions, [])

    def test_transient_resume_failure_is_not_reported_as_missing_session(self):
        class UnavailableHarness(FakeHarness):
            def resume_session(self, native_id):
                raise TimeoutError('temporarily unavailable')
        self.bridge.factory = UnavailableHarness
        self.call('resume', 'resume', nativeSessionId='existing', options={})
        self.assertEqual(self.wait_response('resume')['payload']['code'], 'NATIVE_ERROR')

    def test_emits_native_notification_metadata_without_private_payload(self):
        self.call('open', 'open', nativeSessionId='native-1', options={})
        self.call('input', 'input', input='first', requestId='logical-1')
        self.wait_response('input')
        activity = [item['payload'] for item in self.events if item['type'] == 'activity']
        self.assertEqual(len(activity), 1)
        self.assertEqual(activity[0]['requestId'], 'logical-1')
        self.assertEqual(activity[0]['data'], {'nativeType': 'tool/call', 'nativeSeq': 4})
        self.assertNotIn('private-', str(activity))
        self.call('close', 'close')

    def test_preserves_official_child_lifecycle_and_child_session_origin(self):
        self.bridge.native_id = 'native-root'
        self.bridge.notification('wire', 'logical', SimpleNamespace(method='subagent.started', payload={'parentSessionId': 'native-root', 'childSessionId': 'native-child', 'name': 'reader', 'prompt': 'private-body'}))
        self.bridge.notification('wire', 'logical', SimpleNamespace(method='subagent.finished', payload={'parentSessionId': 'native-root', 'childSessionId': 'native-child', 'status': 'completed'}))
        activity = [e['payload'] for e in self.events if e['type'] == 'activity']
        self.assertEqual(activity[0]['kind'], 'native.child.started')
        self.assertEqual(activity[0]['data']['childSessionId'], 'native-child')
        self.assertEqual(activity[0]['data']['parentSessionId'], 'native-root')
        self.assertEqual(activity[1]['kind'], 'native.child.finished')
        self.assertEqual(activity[1]['data']['state'], 'completed')
        self.assertNotIn('private-body', str(activity))

    def test_stdin_eof_closes_owned_sdk_and_records_positive_stop_evidence(self):
        root = Path(__file__).resolve().parents[2] / 'data'
        root.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='test-bridge-recovery-', dir=root) as folder:
            recovery = Path(folder) / 'bridge-recovery.json'
            self.call('open', 'open', nativeSessionId='native-1', options={}, recoveryFile=str(recovery))
            self.call('work', 'input', input='block', requestId='logical-work')
            self.assertTrue(self.bridge.harness.started.wait(1))
            with patch.object(self.module, 'SessionBridge', return_value=self.bridge), patch.object(self.module.sys, 'stdin', SimpleNamespace(buffer=BytesIO(b''))):
                self.module.main()
            evidence = json.loads(recovery.read_text(encoding='utf-8'))
            self.assertEqual(evidence['state'], 'stopped')
            self.assertEqual(evidence['nativeSessionId'], 'native-1')
            self.assertTrue(self.bridge.harness.stop.is_set())
            self.assertFalse(self.bridge.worker.is_alive())
            self.assertNotIn('options', evidence)

    def prepare_approval(self):
        class ApprovalHarness(FakeHarness):
            def __init__(self, **kwargs):
                super().__init__(**kwargs)
                self.incoming = queue.Queue()
                self.answers = []
                self.client.next_request = self.next_request
                self.client.respond = lambda wire_id, result: self.answers.append((wire_id, result))
            def next_request(self):
                value = self.incoming.get()
                if isinstance(value, Exception):
                    raise value
                return value
            def close(self):
                self.incoming.put(RuntimeError('closed'))
                super().close()
        self.bridge.factory = ApprovalHarness
        self.call('open', 'open', nativeSessionId='native-1', options={'profile': 'sdk', 'approval_requests': True})
        self.call('work', 'input', input='block', requestId='logical-work')
        self.assertTrue(self.bridge.harness.started.wait(1))
        self.bridge.notification('work', 'logical-work', SimpleNamespace(method='session.event', payload={'sessionId': 'native-1', 'event': {'type': 'tool/call', 'data': {'callId': 'call-one', 'arguments': '{"path":"candidate/one.txt"}'}}}))
        self.bridge.harness.incoming.put(SimpleNamespace(id='wire-one', method='approval/request', payload={'sessionId': 'native-1', 'toolName': 'mcp__hive__file_write', 'callId': 'call-one'}))
        until = time.monotonic() + 1
        while time.monotonic() < until:
            values = [e['payload'] for e in self.events if e['type'] == 'approval_request']
            if values:
                return values[-1]
            time.sleep(0.005)
        self.fail('No native approval was forwarded')

    def test_approval_uses_sdk_response_once_with_exact_original_arguments(self):
        approval = self.prepare_approval()
        try:
            self.assertEqual(approval['arguments'], {'path': 'candidate/one.txt'})
            self.call('answer', 'approval', approvalId=approval['approvalId'], requestId='logical-work', outcome='allowed-once')
            self.assertTrue(self.wait_response('answer')['payload']['delivered'])
            self.call('duplicate', 'approval', approvalId=approval['approvalId'], requestId='logical-work', outcome='allowed-once')
            self.assertEqual(self.wait_response('duplicate')['type'], 'error')
            self.assertEqual(self.bridge.harness.answers, [('wire-one', {'outcome': 'allowed-once'})])
        finally:
            self.call('cancel', 'cancel')

    def test_cancel_withdraws_pending_approval_and_late_response_cannot_grant(self):
        approval = self.prepare_approval()
        harness = self.bridge.harness
        self.call('cancel', 'cancel')
        self.call('late', 'approval', approvalId=approval['approvalId'], requestId='logical-work', outcome='allowed-once')
        self.assertEqual(self.wait_response('late')['type'], 'error')
        self.assertEqual(harness.answers, [('wire-one', {'outcome': 'cancelled'})])
        self.assertFalse(self.bridge.approval_thread.is_alive())

    def test_wrong_input_and_invalid_outcome_do_not_consume_native_approval(self):
        approval = self.prepare_approval()
        try:
            self.call('wrong', 'approval', approvalId=approval['approvalId'], requestId='different-input', outcome='allowed-once')
            self.assertEqual(self.wait_response('wrong')['type'], 'error')
            self.call('invalid', 'approval', approvalId=approval['approvalId'], requestId='logical-work', outcome='always-allow')
            self.assertEqual(self.wait_response('invalid')['type'], 'error')
            self.assertEqual(self.bridge.harness.answers, [])
            self.call('reject', 'approval', approvalId=approval['approvalId'], requestId='logical-work', outcome='rejected')
            self.assertEqual(self.bridge.harness.answers, [('wire-one', {'outcome': 'rejected'})])
        finally:
            self.call('cancel', 'cancel')


if __name__ == '__main__':
    unittest.main()
