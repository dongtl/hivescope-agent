"""Owned command supervisor. A Windows job closes the entire descendant tree."""
import base64
import json
import os
import shutil
import subprocess
import sys
import threading
import time


def linux_info(pid):
    try:
        with open('/proc/' + str(pid) + '/stat', encoding='utf-8') as handle:
            raw = handle.read()
        fields = raw[raw.rfind(')') + 2:].split()
        return {'pid': int(pid), 'ppid': int(fields[1]), 'group': int(fields[2]), 'start': fields[19], 'state': fields[0]}
    except (OSError, ValueError, IndexError):
        return None


def linux_tree(owner):
    rows = [linux_info(p) for p in os.listdir('/proc') if p.isdigit()]
    rows = [r for r in rows if r and r['state'] != 'Z']
    wanted = {owner}
    for _ in range(len(rows) + 1):
        new = {r['pid'] for r in rows if r['ppid'] in wanted}
        if new <= wanted:
            break
        wanted.update(new)
    return [r for r in rows if r['pid'] in wanted and r['pid'] != owner]


def stop_linux_descendants(owner):
    import signal
    for _ in range(200):
        rows = linux_tree(owner)
        if not rows:
            return True
        for row in reversed(rows):
            current = linux_info(row['pid'])
            if current and current['start'] == row['start']:
                try:
                    os.kill(row['pid'], signal.SIGKILL)
                except ProcessLookupError:
                    pass
        time.sleep(.025)
    return False


def stop_linux(value):
    import signal
    pid = value.get('pid')
    if not pid:
        return {'stopConfirmed': True}
    current = linux_info(pid)
    if not current:
        active = [linux_info(p) for p in os.listdir('/proc') if p.isdigit()]
        return {'stopConfirmed': not any(r and r['state'] != 'Z' and r['group'] == pid for r in active)}
    if current['start'] != value.get('processStart'):
        return {'stopConfirmed': False}
    if not stop_linux_descendants(pid):
        return {'stopConfirmed': False}
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    return {'stopConfirmed': True}


def kernel_api():
    import ctypes as c
    from ctypes import wintypes as w
    k = c.WinDLL('kernel32', use_last_error=True)
    k.CreateJobObjectW.restype = w.HANDLE
    k.CreateJobObjectW.argtypes = [c.c_void_p, w.LPCWSTR]
    k.OpenJobObjectW.restype = w.HANDLE
    k.OpenJobObjectW.argtypes = [w.DWORD, w.BOOL, w.LPCWSTR]
    k.GetCurrentProcess.restype = w.HANDLE
    k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    k.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    k.QueryInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD, c.c_void_p]
    k.TerminateJobObject.argtypes = [w.HANDLE, w.UINT]
    k.OpenProcess.restype = w.HANDLE
    k.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    k.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
    k.CloseHandle.argtypes = [w.HANDLE]
    return c, w, k


def contain(name):
    c, w, k = kernel_api()
    class Basic(c.Structure):
        _fields_ = [('pt', c.c_longlong), ('jt', c.c_longlong), ('flags', w.DWORD), ('min', c.c_size_t), ('max', c.c_size_t), ('count', w.DWORD), ('affinity', c.c_size_t), ('priority', w.DWORD), ('schedule', w.DWORD)]
    class Io(c.Structure):
        _fields_ = [(str(n), c.c_ulonglong) for n in range(6)]
    class Limits(c.Structure):
        _fields_ = [('basic', Basic), ('io', Io), ('pm', c.c_size_t), ('jm', c.c_size_t), ('pp', c.c_size_t), ('pj', c.c_size_t)]
    job = k.CreateJobObjectW(None, name)
    limits = Limits()
    limits.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE; no breakaway.
    if not job or not k.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)) or not k.AssignProcessToJobObject(job, k.GetCurrentProcess()):
        raise RuntimeError('TERMINAL_JOB_UNAVAILABLE')
    return job


def inspect_owned(value):
    """Read-only ownership check; never terminate or attach to a command job."""
    pid = value.get('pid')
    if not isinstance(pid, int) or pid <= 0:
        return {'stopConfirmed': False}
    if os.name != 'nt':
        if not sys.platform.startswith('linux'):
            return {'stopConfirmed': False}
        current = linux_info(pid)
        if current is not None:
            return {'stopConfirmed': False}
        rows = [linux_info(p) for p in os.listdir('/proc') if p.isdigit()]
        return {'stopConfirmed': not any(r and r['state'] != 'Z' and r['group'] == pid for r in rows)}
    c, w, k = kernel_api()
    # QUERY only: no TERMINATE, SET_ATTRIBUTES, assignment or creation.
    job = k.OpenJobObjectW(0x0004, False, value['jobName'])
    if not job:
        return {'stopConfirmed': c.get_last_error() == 2}
    class Accounting(c.Structure):
        _fields_ = [('a', c.c_longlong), ('b', c.c_longlong), ('c', c.c_longlong), ('d', c.c_longlong), ('faults', w.DWORD), ('total', w.DWORD), ('active', w.DWORD), ('terminated', w.DWORD)]
    try:
        info = Accounting()
        return {'stopConfirmed': bool(k.QueryInformationJobObject(job, 1, c.byref(info), c.sizeof(info), None) and info.active == 0)}
    finally:
        k.CloseHandle(job)


def stop_job(name):
    c, w, k = kernel_api()
    job = k.OpenJobObjectW(0x0004 | 0x0008, False, name)
    if not job:
        return {'stopConfirmed': c.get_last_error() == 2}
    class Accounting(c.Structure):
        _fields_ = [('a', c.c_longlong), ('b', c.c_longlong), ('c', c.c_longlong), ('d', c.c_longlong), ('faults', w.DWORD), ('total', w.DWORD), ('active', w.DWORD), ('terminated', w.DWORD)]
    try:
        k.TerminateJobObject(job, 1)
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline:
            info = Accounting()
            if k.QueryInformationJobObject(job, 1, c.byref(info), c.sizeof(info), None) and info.active == 0:
                return {'stopConfirmed': True}
            time.sleep(.025)
        return {'stopConfirmed': False}
    finally:
        k.CloseHandle(job)


def stop_descendants(job):
    c, w, k = kernel_api()
    for _ in range(200):
        count = 128
        while count <= 65536:
            class Members(c.Structure):
                _fields_ = [('assigned', w.DWORD), ('listed', w.DWORD), ('pids', c.c_size_t * count)]
            members = Members()
            if k.QueryInformationJobObject(job, 3, c.byref(members), c.sizeof(members), None):
                break
            if c.get_last_error() != 234:
                raise RuntimeError('TERMINAL_JOB_QUERY_FAILED')
            count *= 2
        else:
            raise RuntimeError('TERMINAL_JOB_QUERY_FAILED')
        pids = [p for p in members.pids[:members.listed] if p != os.getpid()]
        if not pids:
            return
        for pid in pids:
            handle = k.OpenProcess(0x0001, False, pid)
            if handle:
                k.TerminateProcess(handle, 1)
                k.CloseHandle(handle)
        time.sleep(.025)
    raise RuntimeError('TERMINAL_CHILDREN_STILL_RUNNING')


lock = threading.Lock()
def emit(value):
    with lock:
        sys.stdout.write(json.dumps(value, ensure_ascii=False) + '\n')
        sys.stdout.flush()


try:
    value = json.loads(sys.stdin.readline())
    if value.get('inspect'):
        emit(inspect_owned(value))
    elif value.get('stop'):
        emit(stop_job(value['jobName']) if os.name == 'nt' else stop_linux(value))
    else:
        job = contain(value['jobName']) if os.name == 'nt' else None
        if os.name != 'nt':
            import ctypes
            if not sys.platform.startswith('linux') or ctypes.CDLL(None).prctl(36, 1, 0, 0, 0) != 0:
                raise RuntimeError('TERMINAL_JOB_UNAVAILABLE')
        if os.name == 'nt':
            shell = shutil.which('pwsh') or shutil.which('powershell')
            if not shell:
                raise RuntimeError('TERMINAL_SHELL_MISSING')
            script = "$ErrorActionPreference='Stop';$OutputEncoding=[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);" + value['command'] + ';if($null -ne $LASTEXITCODE){exit $LASTEXITCODE}'
            args = [shell, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
        else:
            args = ['/bin/sh', '-c', value['command']]
        emit({'kind': 'contained', 'workerPid': os.getpid(), 'processStart': linux_info(os.getpid())['start'] if os.name != 'nt' else None})
        # No command can start before the owner has observed containment.
        if not json.loads(sys.stdin.readline()).get('start'):
            raise RuntimeError('TERMINAL_CANCELLED_BEFORE_START')
        finished = threading.Event()
        def watch_owner():
            while os.read(sys.stdin.fileno(), 256):
                pass
            if not finished.is_set():
                if os.name != 'nt':
                    stop_linux_descendants(os.getpid())
                os._exit(125)
        threading.Thread(target=watch_owner, daemon=True).start()
        child = subprocess.Popen(args, cwd=value['cwd'], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=subprocess.CREATE_NO_WINDOW if os.name == 'nt' else 0)
        emit({'kind': 'started', 'pid': child.pid})
        def pump(stream, channel):
            while True:
                block = stream.read1(8192)
                if not block:
                    break
                emit({'kind': 'output', 'channel': channel, 'bytes': base64.b64encode(block).decode('ascii')})
        threads = [threading.Thread(target=pump, args=(child.stdout, 'stdout'), daemon=True), threading.Thread(target=pump, args=(child.stderr, 'stderr'), daemon=True)]
        for thread in threads:
            thread.start()
        code = child.wait()
        if job:
            stop_descendants(job)
        elif not stop_linux_descendants(os.getpid()):
            raise RuntimeError('TERMINAL_CHILDREN_STILL_RUNNING')
        for thread in threads:
            thread.join()
        finished.set()
        emit({'kind': 'completed', 'exitCode': code})
except Exception as error:
    emit({'kind': 'error', 'code': str(error) if str(error).startswith('TERMINAL_') else 'TERMINAL_PROCESS_FAILED'})
