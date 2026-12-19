#!/usr/bin/python3
# Strict process protocol v1 for a one-shot, terminal-only vendor PIV signer.
import base64
import hashlib
import importlib.util
import json
import os
import re
import sys
import signal
import time

sys.dont_write_bytecode = True


def sibling(name):
    spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(__file__), name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


terminal = sibling('piv-terminal')


def pairs(items):
    result = {}
    for key, value in items:
        if key in result or key in ('__proto__', 'constructor', 'prototype'):
            raise ValueError('INVALID_REQUEST')
        result[key] = value
    return result


def read():
    data = sys.stdin.buffer.readline(16385)
    if not data or len(data) > 16384 or not data.endswith(b'\n') or data.startswith(b'\xef\xbb\xbf'):
        raise ValueError('INVALID_REQUEST')
    result = json.loads(data.decode('utf-8', errors='strict'), object_pairs_hook=pairs,
                        parse_constant=lambda _: (_ for _ in ()).throw(ValueError('INVALID_REQUEST')))
    def depth(value, level=0):
        if level > 8:
            raise ValueError('INVALID_REQUEST')
        if isinstance(value, dict):
            for item in value.values():
                depth(item, level + 1)
        elif isinstance(value, list):
            for item in value:
                depth(item, level + 1)
    depth(result)
    if not isinstance(result, dict) or type(result.get('v')) is not int or result.get('v') != 1 or not re.fullmatch(r'[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}', result.get('id', '')):
        raise ValueError('INVALID_REQUEST')
    return result


def closed(value, keys):
    if not isinstance(value, dict) or set(value) != set(keys):
        raise ValueError('INVALID_REQUEST')


def emit(identifier, result=None, error=None):
    value = {'v': 1, 'id': identifier, 'ok': error is None}
    value['error' if error else 'result'] = {'code': error} if error else result
    sys.stdout.write(json.dumps(value, separators=(',', ':')) + '\n')
    sys.stdout.flush()


def decode(value):
    if not isinstance(value, str):
        raise ValueError('INVALID_REQUEST')
    data = base64.b64decode(value, validate=True)
    if base64.b64encode(data).decode() != value:
        raise ValueError('INVALID_REQUEST')
    return data


def main():
    if sys.argv[1:] == ['--check-terminal']:
        sys.stdout.write(json.dumps(terminal.state()))
        return
    if sys.argv[1:] == ['--restore-terminal']:
        terminal.signals()
        terminal.restore(json.loads(sys.stdin.buffer.read(1024)))
        return
    if len(sys.argv) == 6 and sys.argv[1] == '--probe':
        config = {'serial': sys.argv[4], 'slot': sys.argv[5]}
        device = sibling('piv-pkcs11').Piv(sys.argv[2], sys.argv[3], config)
        try:
            sys.stdout.write(json.dumps({'algorithm': 'ed25519', 'pinPolicy': 'always', 'touchPolicy': 'always',
                                         'publicKey': base64.b64encode(device.spki).decode()}))
        finally:
            device.close()
        return
    if len(sys.argv) != 3:
        raise ValueError('INVALID_REQUEST')
    terminal.signals()
    os.setpgid(0, 0)
    terminal.terminal_identity()
    request, device, config = None, None, None
    try:
        request = read()
        closed(request, ['v', 'id', 'op', 'config'])
        if request['op'] != 'describe':
            raise ValueError('INVALID_REQUEST')
        config = request['config']
        closed(config, ['serial', 'slot', 'protocol', 'maxMessageBytes', 'pinPolicy', 'touchPolicy', 'publicSpkiDer', 'terminalFd', 'terminalPgid', 'lockPath', 'deadlineMs'])
        if (not re.fullmatch(r'[0-9]{1,16}', config['serial']) or not re.fullmatch(r'(9[acde]|8[2-9a-f]|9[0-5])', config['slot'])
            or config['pinPolicy'] != 'always' or config['touchPolicy'] != 'always' or config['terminalFd'] != 3
            or type(config['terminalPgid']) is not int or config['terminalPgid'] <= 0
            or not isinstance(config['lockPath'], str) or not os.path.isabs(config['lockPath'])
            or type(config['deadlineMs']) is not int or config['deadlineMs'] <= 0
            or config['protocol'] != 'aiwg-signer.v1' or type(config['maxMessageBytes']) is not int
            or not 1 <= config['maxMessageBytes'] <= 1024):
            raise ValueError('DENIED')
        operation_deadline = time.monotonic() + max(0, config['deadlineMs'] / 1000 - time.time())
        expected_spki = decode(config['publicSpkiDer'])
        if len(expected_spki) != 44 or expected_spki[:12] != bytes.fromhex('302a300506032b6570032100'):
            raise ValueError('KEY_MISMATCH')
        device = sibling('piv-pkcs11').Piv(sys.argv[1], sys.argv[2], config)
        if device.spki != expected_spki:
            raise ValueError('KEY_MISMATCH')
        keyid = 'sha256:' + hashlib.sha256(device.spki).hexdigest()
        emit(request['id'], {'algorithm': 'ed25519', 'keyid': keyid, 'publicKey': config['publicSpkiDer'],
                             'interaction': 'required', 'maxMessageBytes': config['maxMessageBytes']})
        request = read()
        if request.get('op') == 'cancel':
            closed(request, ['v', 'id', 'op', 'requestId'])
            emit(request['id'], {'cancelled': True})
            return
        closed(request, ['v', 'id', 'op', 'keyid', 'bytes', 'interactionAllowed'])
        if request['op'] != 'sign' or request['interactionAllowed'] is not True:
            raise ValueError('INTERACTION_REQUIRED')
        if request['keyid'] != keyid:
            raise ValueError('KEY_MISMATCH')
        data = decode(request['bytes'])
        if len(data) > config['maxMessageBytes']:
            raise ValueError('MESSAGE_TOO_LARGE')
        deadline = min(time.monotonic() + 60, operation_deadline)
        def guard_sign():
            terminal.guard(config['terminalPgid'], deadline)
            terminal.require_lock(config['lockPath'])
        terminal.require_lock(config['lockPath'])  # Recheck immediately before entering the PIN context.
        with terminal.pin(config['terminalPgid'], deadline) as secret:
            signature = device.sign(data, secret, guard_sign)
        device.close()
        device = None
        emit(request['id'], {'keyid': keyid, 'signature': base64.b64encode(signature).decode()})
        if sys.stdin.buffer.read(1):
            raise ValueError('INVALID_REQUEST')
    except BaseException as error:
        codes = {'CANCELLED', 'INTERACTION_REQUIRED', 'PIN_INVALID', 'PIN_LOCKED', 'DEVICE_MISSING', 'DENIED',
                 'TIMEOUT', 'UNAVAILABLE', 'KEY_MISMATCH', 'MESSAGE_TOO_LARGE', 'UNSUPPORTED_ALGORITHM', 'INVALID_REQUEST'}
        code = str(error) if isinstance(error, ValueError) and str(error) in codes else 'INTERNAL'
        if request and isinstance(request.get('id'), str):
            emit(request['id'], error=code)
        sys.exit(1)
    finally:
        try:
            if device:
                device.close()
        finally:
            if config and isinstance(config.get('lockPath'), str):
                terminal.release_lock(config['lockPath'])


if __name__ == '__main__':
    try:
        main()
    except BaseException:
        # Never forward backend errors, tracebacks or terminal input.
        sys.exit(1)
