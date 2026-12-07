"""Persistent native session bridge. Stdout contains protocol packets only."""
import json
import os
import sys
import threading
import time
from uuid import uuid4
from importlib.metadata import version

from deepseek_harness import DeepSeekHarness, ApprovalRequestParams, ApprovalRequestResult, UserQuestionAnswer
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
        self.profile = 'sdk-minimal'
        self.approval_thread = None
        self.approval_lock = threading.Lock()
        self.call_ready = threading.Condition(self.approval_lock)
        self.approvals = {}
        self.tool_calls = {}
        self.questions = {}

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
        self.withdraw_approvals()
        self.withdraw_questions()
        sdk_closed = False
        if self.harness:
            self.native_proc = self.native_proc or getattr(self.harness.client, '_proc', None)
            self.harness.close()
            sdk_closed = True
        if self.worker:
            self.worker.join(timeout=2)
        if self.approval_thread:
            self.approval_thread.join(timeout=2)
        native = self.native_proc
        # Official close waits for its owned process, then clears client._proc.
        closed_without_handle = sdk_closed and native is None and getattr(self.harness.client, '_proc', None) is None
        stopped = bool((closed_without_handle or (native is not None and native.poll() is not None)) and (not self.worker or not self.worker.is_alive()))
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
                options = dict(p.get('options', {}))
                if options.get('approval_requests'):
                    options['on_user_question'] = self.ask_user_question
                self.harness = self.factory(**options)
                self.profile = p.get('options', {}).get('profile', 'sdk-minimal')
                self.native_proc = getattr(self.harness.client, '_proc', None)
                self.native_id = p['nativeSessionId']
                self.session = (self.harness.resume_session if op == 'resume' else self.harness.start_session)(p['nativeSessionId'])
                native_proc = getattr(self.harness.client, '_proc', None)
                self.native_proc = native_proc
                self.record_recovery('running')
                if p.get('options', {}).get('approval_requests'):
                    self.approval_thread = threading.Thread(target=self.read_approvals, daemon=True)
                    self.approval_thread.start()
                self.send(request_id, 'response', {'nativeSessionId': self.session.id if hasattr(self.session, 'id') else p['nativeSessionId'], 'sdkVersion': version('deepseek-harness-sdk'), 'runtimeVersion': version('deepseek-harness-runtime-bin'), 'profile': self.profile, 'nativePid': getattr(native_proc, 'pid', None)})
            elif op == 'permissions':
                if self.session is None or (self.worker and self.worker.is_alive()):
                    raise ValueError('Cannot change permissions while an input is running')
                preset = p.get('preset')
                if not isinstance(preset, str) or not preset or len(preset) > 80 or any(not (c.isalnum() or c in '-_') for c in preset) or preset == 'custom' or self.profile != 'sdk':
                    raise ValueError('Unsupported official permission preset')
                if p.get('workingDirectory') is not None:
                    self.session.set_working_directory(p['workingDirectory'])
                result = self.session.run('/permission ' + preset)
                if result.finish_reason not in (None, 'completed') or result.final_response != 'preset ' + preset:
                    raise ValueError('Official permission command did not confirm the requested preset')
                events = [{'kind': e['type'], 'seq': e.get('seq'), 'data': e.get('data', {})} for e in result.events if e.get('type') in ('permission/preset', 'sandbox/mode', 'approval/policy')]
                self.send(request_id, 'response', {'preset': preset, 'verified': True, 'events': events, 'workingDirectory': self.session.get_working_directory()})
            elif op == 'approval':
                outcome = ApprovalRequestResult.model_validate({'outcome': p.get('outcome')}).outcome
                with self.approval_lock:
                    pending = self.approvals.get(p.get('approvalId'))
                    if not pending or pending['requestId'] != p.get('requestId') or self.cancelled:
                        raise ValueError('Approval is no longer pending for this input')
                    del self.approvals[p['approvalId']]
                    self.harness.client.respond(pending['wireId'], {'outcome': outcome})
                self.send(request_id, 'response', {'approvalId': p['approvalId'], 'outcome': outcome, 'delivered': True})
            elif op == 'question':
                answer = {'cancelled': True} if p.get('cancelled') is True else UserQuestionAnswer.model_validate({'answers': p.get('answers')}).model_dump(exclude_none=True)
                with self.approval_lock:
                    pending = self.questions.get(p.get('questionId'))
                    if not pending or pending['requestId'] != p.get('requestId') or self.cancelled or pending['answer'] is not None:
                        raise ValueError('Question is no longer pending')
                    if 'answers' in answer and (len(answer['answers']) != len(pending['ids']) or {a['id'] for a in answer['answers']} != set(pending['ids'])):
                        raise ValueError('Every original question must be answered exactly once')
                    pending['answer'] = answer
                    pending['ready'].set()
                self.send(request_id, 'response', {'questionId': p['questionId'], 'outcome': 'cancelled' if answer.get('cancelled') else 'answered', 'delivered': True})
            elif op == 'input':
                if self.session is None or (self.worker and self.worker.is_alive()):
                    raise ValueError('Session missing or busy')
                self.cancelled = False
                self.input_state = 'issued'
                self.logical_input_id = p.get('requestId', request_id)
                self.tool_calls = {}
                self.record_recovery('running')
                self.worker = threading.Thread(target=self.run, args=(request_id, p['input'], p.get('requestId', request_id)), daemon=True)
                self.worker.start()
            elif op == 'cancel':
                running = bool(self.worker and self.worker.is_alive())
                self.cancelled = True
                self.withdraw_approvals()
                self.withdraw_questions()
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
            self.send(request_id, 'error', {'code': code, 'nativePid': getattr(self.native_proc, 'pid', None), 'errorType': type(error).__name__, 'nativeKind': kind, 'message': 'Native session operation failed; no replacement session was created'})

    def withdraw_approvals(self):
        with self.approval_lock:
            pending = list(self.approvals.items())
            self.approvals.clear()
        for approval_id, item in pending:
            try:
                self.harness.client.respond(item['wireId'], {'outcome': 'cancelled'})
            except Exception:
                pass
            self.send(approval_id, 'approval_closed', {'approvalId': approval_id, 'requestId': item['requestId'], 'outcome': 'cancelled'})

    def withdraw_questions(self):
        with self.approval_lock:
            questions = list(self.questions.items())
            self.questions.clear()
        for question_id, item in questions:
            item['answer'] = {'cancelled': True}
            item['ready'].set()
            self.send(question_id, 'question_closed', {'questionId': question_id, 'outcome': 'cancelled'})

    def ask_user_question(self, request, cancelled):
        question_id = 'question-' + uuid4().hex
        with self.approval_lock:
            if self.cancelled or not self.logical_input_id:
                return {'cancelled': True}
            item = {'ready': threading.Event(), 'answer': None, 'requestId': self.logical_input_id, 'ids': [q['id'] for q in request.questions]}
            self.questions[question_id] = item
        self.send(question_id, 'question_request', {'questionId': question_id, 'requestId': item['requestId'], 'rootSessionId': self.native_id, 'sessionId': request.session_id, 'questions': request.questions})
        try:
            while not item['ready'].wait(0.1):
                if cancelled.is_set() or self.cancelled:
                    self.send(question_id, 'question_closed', {'questionId': question_id, 'outcome': 'cancelled'})
                    return {'cancelled': True}
            return item['answer'] or {'cancelled': True}
        finally:
            with self.approval_lock:
                self.questions.pop(question_id, None)

    def read_approvals(self):
        try:
            while True:
                incoming = self.harness.client.next_request()
                if incoming.method != 'approval/request':
                    self.harness.client.respond_error(incoming.id, code=-32601, message='SDK client request is not connected to this bridge')
                    continue
                params = ApprovalRequestParams.model_validate(incoming.payload)
                with self.approval_lock:
                    if self.cancelled or not self.logical_input_id or not self.worker or not self.worker.is_alive():
                        self.harness.client.respond(incoming.id, {'outcome': 'cancelled'})
                        continue
                    approval_id = 'approval-' + uuid4().hex
                    self.approvals[approval_id] = {'wireId': incoming.id, 'requestId': self.logical_input_id}
                    # Wire requests and notification callbacks use different SDK
                    # reader threads. Join by callId before presenting arguments.
                    if params.callId:
                        self.call_ready.wait_for(lambda: (params.sessionId, params.callId) in self.tool_calls or self.cancelled, timeout=2)
                    call = self.tool_calls.get((params.sessionId, params.callId), {})
                    payload = {**params.model_dump(exclude_none=True), 'approvalId': approval_id, 'requestId': self.logical_input_id, 'rootSessionId': self.native_id, **({'arguments': call['arguments']} if 'arguments' in call else {})}
                self.send(approval_id, 'approval_request', payload)
        except Exception:
            self.withdraw_approvals()

    def notification(self, wire_id, logical_id, item):
        payload = item.payload
        event = payload.get('event', {})
        native_type = event.get('type') if item.method == 'session.event' else item.method
        if not isinstance(native_type, str):
            return
        if native_type == 'tool/call':
            details = event.get('data', {})
            call = details.get('call', details.get('toolCall', details))
            if isinstance(call, dict):
                call_id = call.get('callId', call.get('id'))
                arguments = call.get('arguments', call.get('input'))
                if isinstance(arguments, str):
                    try:
                        arguments = json.loads(arguments)
                    except ValueError:
                        arguments = None
                if isinstance(call_id, str) and arguments is not None:
                    with self.approval_lock:
                        self.tool_calls[(payload.get('sessionId'), call_id)] = {'arguments': arguments}
                        self.call_ready.notify_all()
        kind = 'native.event'
        data = {'nativeType': native_type}
        origin = payload.get('sessionId')
        if isinstance(origin, str) and origin != self.native_id:
            data['originSessionId'] = origin
        if item.method in ('subagent.started', 'subagent.finished'):
            kind = 'native.child.started' if item.method == 'subagent.started' else 'native.child.finished'
            for key in ('parentSessionId', 'childSessionId', 'name'):
                value = payload.get(key)
                if isinstance(value, str) and 0 < len(value) <= 128:
                    data[key] = value
            state = payload.get('status', payload.get('state'))
            if isinstance(state, str) and len(state) <= 128:
                data['state'] = state
        if isinstance(event.get('seq'), int):
            data['nativeSeq'] = event['seq']
        with self.sequence_lock:
            self.sequence += 1
            seq = self.sequence
        self.send(wire_id, 'activity', {'requestId': logical_id, 'sessionId': self.native_id, 'localSeq': seq, 'kind': kind, 'at': int(time.time() * 1000), 'data': data})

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
        finally:
            self.withdraw_approvals()
            self.withdraw_questions()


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
