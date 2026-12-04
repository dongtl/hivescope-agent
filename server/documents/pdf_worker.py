"""One bounded PDF request. No model credentials or arbitrary commands."""
import json
import os
import sys


def memory_guard():
    maximum = 512 * 1024 * 1024
    if os.name != 'nt':
        import resource
        resource.setrlimit(resource.RLIMIT_AS, (maximum, maximum))
        return None
    import ctypes as c
    from ctypes import wintypes as w
    class Basic(c.Structure):
        _fields_ = [('process_time', c.c_longlong), ('job_time', c.c_longlong), ('flags', w.DWORD), ('min_working', c.c_size_t), ('max_working', c.c_size_t), ('active', w.DWORD), ('affinity', c.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]
    class Io(c.Structure):
        _fields_ = [(name, c.c_ulonglong) for name in ['read_ops', 'write_ops', 'other_ops', 'read_bytes', 'write_bytes', 'other_bytes']]
    class Limits(c.Structure):
        _fields_ = [('basic', Basic), ('io', Io), ('process_memory', c.c_size_t), ('job_memory', c.c_size_t), ('peak_process', c.c_size_t), ('peak_job', c.c_size_t)]
    kernel = c.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.SetInformationJobObject.argtypes = [w.HANDLE, c.c_int, c.c_void_p, w.DWORD]
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    job = kernel.CreateJobObjectW(None, None)
    limits = Limits()
    limits.basic.flags = 0x100
    limits.process_memory = maximum
    if not job or not kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)) or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise RuntimeError('PDF_RESOURCE_GUARD_UNAVAILABLE')
    return job


def request(value):
    guard = memory_guard()
    from pypdf import PdfReader
    reader = PdfReader(value['path'], strict=False)
    if reader.is_encrypted and not reader.decrypt(''):
        raise RuntimeError('PDF_PASSWORD_REQUIRED')
    count = len(reader.pages)
    if not count:
        raise RuntimeError('INVALID_PDF')
    if value['op'] == 'inspect':
        tree = reader.trailer['/Root'].get('/Outlines')
        outline_count = abs(int(tree.get_object().get('/Count', 0))) if tree else 0
        return {'format': 'pdf', 'pageCount': count, 'outlineCount': min(outline_count, 2147483647), 'outlineCountExact': False, 'warnings': [], 'extractor': 'pypdf-7.2.0/v2'}
    if value['op'] == 'outline':
        outline, consumed, more = [], 0, False
        offset = value.get('offset', 0)
        warnings = []
        def visit(items, level=0):
            if level > 64:
                warnings.append('PDF_OUTLINE_DEPTH_LIMIT')
                return
            for item in items:
                if isinstance(item, list):
                    yield from visit(item, level + 1)
                else:
                    page = reader.get_destination_page_number(item)
                    if page is not None and page >= 0:
                        title = str(item.title)
                        yield {'title': title[:1000], 'page': page + 1, 'level': level, 'titleTruncated': len(title) > 1000}
        try:
            for entry in visit(reader.outline):
                if consumed < offset:
                    consumed += 1
                    continue
                if len(outline) >= 200 or len(json.dumps(outline + [entry], ensure_ascii=False).encode('utf-8')) > 60000:
                    more = True
                    break
                outline.append(entry)
                consumed += 1
        except Exception:
            warnings.append('PDF_OUTLINE_UNAVAILABLE')
        return {'format': 'pdf', 'pageCount': count, 'outline': outline, 'nextOffset': consumed if more else None, 'outlineCountExact': not more and not warnings, 'outlineCount': consumed if not more else None, 'warnings': warnings}
    first = value.get('page', 1)
    if first < 1 or first > count:
        raise RuntimeError('INVALID_DOCUMENT_RANGE')
    labels = reader.page_labels if reader.trailer['/Root'].get('/PageLabels') is not None else None
    pages, remaining = [], 65536
    for number in range(first, min(count + 1, first + value.get('limit', 1))):
        text = reader.pages[number - 1].extract_text() or ''
        offset = value.get('offset', 0) if number == first else 0
        if offset > len(text):
            raise RuntimeError('INVALID_DOCUMENT_RANGE')
        part = text[offset:offset + value.get('length', 32768)].encode('utf-8')[:remaining].decode('utf-8', errors='ignore')
        remaining -= len(part.encode('utf-8'))
        entry = {'page': number, 'label': str(labels[number - 1])[:100] if labels else None, 'text': part, 'status': 'text' if text.strip() else 'needs_ocr', 'offset': offset, 'nextOffset': offset + len(part), 'hasMore': offset + len(part) < len(text)}
        while part and len(json.dumps(pages + [entry], ensure_ascii=False).encode('utf-8')) > 60000:
            part = part[:max(0, len(part) * 3 // 4)]
            entry.update(text=part, nextOffset=offset + len(part), hasMore=offset + len(part) < len(text))
        if pages and len(json.dumps(pages + [entry], ensure_ascii=False).encode('utf-8')) > 60000:
            break
        end = offset + len(part)
        pages.append(entry)
        if end < len(text) or remaining < 4:
            break
    next_page = pages[-1]['page'] if pages[-1]['hasMore'] else pages[-1]['page'] + 1
    return {'format': 'pdf', 'pageCount': count, 'pages': pages, 'nextPage': next_page if next_page <= count else None, 'pageNumbering': 'physical, one-based; printed label is separate'}


try:
    result = request(json.load(sys.stdin))
    print(json.dumps({'result': result}, ensure_ascii=False))
except MemoryError:
    print(json.dumps({'error': 'PDF_RESOURCE_LIMIT'}))
except ModuleNotFoundError:
    print(json.dumps({'error': 'PDF_DEPENDENCY_MISSING'}))
except Exception as error:
    code = str(error)
    if code not in ['PDF_PASSWORD_REQUIRED', 'PDF_RESOURCE_GUARD_UNAVAILABLE', 'INVALID_DOCUMENT_RANGE']:
        code = 'INVALID_PDF'
    print(json.dumps({'error': code}))
