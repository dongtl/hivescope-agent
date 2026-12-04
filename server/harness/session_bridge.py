"""Persistent native session bridge. Stdout contains protocol packets only."""
import json
import os
import sys
import threading
import time
from importlib.metadata import version

from deepseek_harness import DeepSeekHarness
from pydantic import BaseModel, ConfigDict


class ShutdownReceipt(BaseModel):
    model_config = ConfigDict(extra='forbid')


class SessionBridge:
    def __init__(self, emit, harness_factory=DeepSeekHarness):
        self.emit = emit
        self.factory = harness_factory
        self.harness = None
        self.session = None
        self.worker = None
        self.cancelled = False
        self.write_lock = threading.Lock()
        self.sequence_lock = threading.Lock()
        self.sequence = 0
        self.native_id = None
        self.recovery_file = None
        self.input_state = None
        self.logical_input_id = None
        self.recovery_lock = threading.Lock()
        self.native_proc = None

    def record_recovery(self, state, confirmed=False):
        if not self.recovery_file:
            return
        with self.recovery_lock:
            native = self.native_proc
            record = {'nativeSessionId': self.native_id, 'bridgePid': os.getpid(), 'nativePid': getattr(native, 'pid', None), 'state': state, 'confirmedNativeStop': confirmed, 'inputState': self.input_state, 'requestId': self.logical_input_id, 'updatedAt': int(time.time() * 1000)}
            temporary = self.recovery_file + '.' + str(os.getpid()) + '.tmp'
            with open(temporary, 'w', encoding='utf-8') as output:
                json.dump(record, output)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, self.recovery_file)

    def close_owned(self):
        self.cancelled = True
        if self.harness:
            self.harness.close()
        if self.worker:
            self.worker.join(timeout=2)
        native = self.native_proc
        stopped = bool(native is not None and native.poll() is not None and (not self.worker or not self.worker.is_alive()))
        if self.input_state == 'issued':
            self.input_state = 'interrupted'
        self.record_recovery('stopped' if stopped else 'unknown', stopped)
        return stopped

    def send(self, request_id, kind, payload):
        with self.write_lock:
            self.emit({'v': 1, 'id': request_id, 'type': kind, 'payload': payload})

    def handle(self, packet):
        request_id = packet.get('id', 'invalid')
        try:
            if packet.get('v') != 1 or packet.get('type') != 'request' or not isinstance(packet.get('payload'), dict):
                raise ValueError('Invalid bridge envelope')
            p = packet['payload']
            op = p.get('op')
            if op in ('open', 'resume'):
                if self.harness is not None:
                    raise ValueError('Session already open')
                self.recovery_file = p.get('recoveryFile')
                self.harness = self.factory(**p.get('options', {}))
                self.native_proc = getattr(self.harness.client, '_proc', None)
                self.native_id = p['nativeSessionId']
                self.session = (self.harness.resume_session if op == 'resume' else self.harness.start_session)(p['nativeSessionId'])
                native_proc = getattr(self.harness.client, '_proc', None)
                self.native_proc = native_proc
                self.record_recovery('running')
                self.send(request_id, 'response', {'nativeSessionId': self.session.id if hasattr(self.session, 'id') else p['nativeSessionId'], 'sdkVersion': version('deepseek-harness-sdk'), 'runtimeVersion': version('deepseek-harness-runtime-bin'), 'profile': 'sdk-minimal', 'nativePid': getattr(native_proc, 'pid', None)})
            elif op == 'input':
                if self.session is None or (self.worker and self.worker.is_alive()):
                    raise ValueError('Session missing or busy')
                self.cancelled = False
                self.input_state = 'issued'
                self.logical_input_id = p.get('requestId', request_id)
                self.record_recovery('running')
                self.worker = threading.Thread(target=self.run, args=(request_id, p['input'], p.get('requestId', request_id)), daemon=True)
                self.worker.start()
            elif op == 'cancel':
                running = bool(self.worker and self.worker.is_alive())
                self.cancelled = True
                state = 'already_idle'
                if running:
                    # This installed protocol exposes shutdown, not session/interrupt.
                    # One bridge owns exactly one activation, so native teardown is local.
                    self.harness.client.request('shutdown', None, response_model=ShutdownReceipt, timeout_seconds=15)
                    self.close_owned()
                    state = 'interrupted' if not self.worker.is_alive() else 'unknown'
                self.send(request_id, 'response', {'state': state})
            elif op == 'close':
                stopped = self.close_owned()
                self.send(request_id, 'response', {'confirmedNativeStop': stopped, 'nativePid': getattr(self.native_proc, 'pid', None)})
            else:
                raise ValueError('Unknown bridge operation')
        except Exception as error:
            data = getattr(error, 'data', None)
            kind = data.get('kind') if isinstance(data, dict) else None
            codes = {'session_not_found': 'SESSION_MISSING', 'session_corrupt': 'SESSION_CORRUPT'}
            code = codes.get(kind, 'NATIVE_ERROR') if packet.get('payload', {}).get('op') == 'resume' else 'NATIVE_ERROR'
            self.send(request_id, 'error', {'code': code, 'nativePid': getattr(self.native_proc, 'pid', None), 'message': 'Native session operation failed; no replacement session was created'})

    def notification(self, wire_id, logical_id, item):
        payload = item.payload
        if payload.get('sessionId') != self.native_id:
            return
        event = payload.get('event', {})
        native_type = event.get('type') if item.method == 'session.event' else item.method
        if not isinstance(native_type, str):
            return
        data = {'nativeType': native_type}
        if isinstance(event.get('seq'), int):
            data['nativeSeq'] = event['seq']
        with self.sequence_lock:
            self.sequence += 1
            seq = self.sequence
        self.send(wire_id, 'activity', {'requestId': logical_id, 'sessionId': self.native_id, 'localSeq': seq, 'kind': 'native.event', 'at': int(time.time() * 1000), 'data': data})

    def run(self, request_id, text, logical_id):
        try:
            result = self.session.run(text, on_notification=lambda item: self.notification(request_id, logical_id, item))
            if self.cancelled:
                self.send(request_id, 'error', {'code': 'INTERRUPTED', 'message': 'Native work interrupted'})
            elif result.finish_reason not in (None, 'completed'):
                self.send(request_id, 'error', {'code': 'NATIVE_TURN_FAILED', 'message': 'Native turn did not complete', 'finishReason': result.finish_reason})
            else:
                self.input_state = 'completed'
                self.record_recovery('running')
                self.send(request_id, 'response', {'text': result.final_response, 'finishReason': result.finish_reason})
        except Exception:
            self.input_state = 'interrupted' if self.cancelled else 'failed'
            self.record_recovery('running')
            self.send(request_id, 'error', {'code': 'INTERRUPTED' if self.cancelled else 'NATIVE_ERROR', 'message': 'Native turn interrupted' if self.cancelled else 'Native turn failed'})


def main():
    def emit(packet):
        sys.stdout.buffer.write((json.dumps(packet, ensure_ascii=False) + '\n').encode('utf-8'))
        sys.stdout.buffer.flush()
    bridge = SessionBridge(emit)
    try:
        while True:
            raw = sys.stdin.buffer.readline(1048577)
            if not raw:
                break
            if len(raw) > 1048576:
                break
            try:
                bridge.handle(json.loads(raw.decode('utf-8')))
            except (ValueError, UnicodeError, AttributeError):
                bridge.send('invalid', 'error', {'code': 'INVALID_ENVELOPE', 'message': 'Invalid protocol packet'})
    finally:
        bridge.close_owned()


if __name__ == '__main__':
    main()
