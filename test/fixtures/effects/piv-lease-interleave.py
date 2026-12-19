# Deterministic pathname takeover around real helper boundaries, with real ctypes and lease guards.
import base64
import json
import os
import tempfile
import time
import types
from contextlib import contextmanager


def exercise(helper_path, pkcs11, terminal, mode, trace, state):
    import importlib.util
    spec = importlib.util.spec_from_file_location('lease_helper', helper_path)
    helper = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(helper)
    with tempfile.TemporaryDirectory(prefix='piv-lease-') as directory:
        path = os.path.join(directory, 'lease')
        with open('/proc/self/stat') as stream:
            stat = stream.read()
        with open('/proc/sys/kernel/random/boot_id') as stream:
            boot = stream.read().strip()
        record = {'pid': os.getpid(), 'startTime': stat[stat.rfind(') ') + 2:].split()[19], 'bootId': boot}
        fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL, 0o600)
        if fd != 4:
            os.dup2(fd, 4)
            os.close(fd)
        os.write(4, json.dumps(record).encode())
        outputs, prompts = [], []
        secret = bytearray(b'fixture')

        def replace():
            os.rename(path, path + '.retired')
            replacement = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            os.write(replacement, json.dumps(record).encode())
            os.close(replacement)

        @contextmanager
        def pin(*_):
            prompts.append(True)
            if mode == 'lease-before-login':
                replace()
            try:
                yield secret
            finally:
                secret[:] = bytes(len(secret))

        invoke = state.invoke
        def invoke_and_replace(name, args, fault=0):
            result = invoke(name, args, fault)
            if mode == 'lease-before-sign' and name == 'C_Login' and args[1].value == 2 and not result:
                replace()
            return result
        state.invoke = invoke_and_replace
        config = {'serial': '12345678', 'slot': '9c', 'protocol': 'aiwg-signer.v1', 'maxMessageBytes': 1024,
                  'pinPolicy': 'always', 'touchPolicy': 'always', 'terminalFd': 3, 'terminalPgid': 1,
                  'lockPath': path, 'deadlineMs': int(time.time() * 1000) + 60000,
                  'publicSpkiDer': base64.b64encode(bytes.fromhex('302a300506032b6570032100') + bytes([1])*32).decode()}
        describe = {'v': 1, 'id': '00000000-0000-4000-8000-000000000000', 'op': 'describe', 'config': config}
        sign = {'v': 1, 'id': describe['id'], 'op': 'sign', 'keyid': 'unused', 'bytes': base64.b64encode(b'raw exact PAE').decode(), 'interactionAllowed': True}
        requests = iter([describe, sign])
        def read():
            request = next(requests)
            if request is sign:
                sign['keyid'] = outputs[0]['result']['keyid']
                if mode == 'lease-before-pin':
                    replace()
                elif mode == 'lease-incarnation':
                    record['startTime'] = str(int(record['startTime']) + 1)
                    os.pwrite(4, json.dumps(record).encode(), 0)
            return request
        helper.read = read
        helper.emit = lambda identifier, result=None, error=None: outputs.append({'result': result, 'error': error})
        helper.os.setpgid = lambda *_: None
        helper.sibling = lambda _: pkcs11
        helper.terminal = types.SimpleNamespace(signals=lambda: None, terminal_identity=lambda: None,
                                               guard=lambda *_: None, pin=pin, require_lock=terminal.require_lock,
                                               release_lock=terminal.release_lock)
        import sys
        sys.argv = [helper_path, '/fake/libykcs11.so', '/fake/ykman']
        try:
            helper.main()
        except (SystemExit, ValueError):
            pass
        finally:
            os.close(4)
        return {'trace': trace, 'logins': state.logins, 'verifies': state.verifies,
                'error': outputs[-1]['error'], 'prompts': len(prompts), 'zeroed': not any(secret),
                'replacementPreserved': os.path.exists(path)}
