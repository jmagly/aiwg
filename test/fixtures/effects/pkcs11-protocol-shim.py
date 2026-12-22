# End-to-end synthetic PKCS#11 ABI behind the real PIV helper; only disposable fixture keys are used.
import base64
import ctypes as c
import importlib.util
import json
import os
import subprocess
import sys
import types
import tempfile
from contextlib import contextmanager

helper_path, directory, mode = sys.argv[1:]

def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module

piv = load('piv', os.path.join(os.path.dirname(helper_path), 'piv-pkcs11.py'))
run = subprocess.run
private = os.path.join(directory, 'child-private.pem')
spki = run(['/usr/bin/openssl', 'pkey', '-in', private, '-pubout', '-outform', 'DER'], check=True, capture_output=True).stdout
state_spec = importlib.util.spec_from_file_location('vendor_state', os.path.join(os.path.dirname(__file__), 'pkcs11-state.py'))
state_module = importlib.util.module_from_spec(state_spec)
state_spec.loader.exec_module(state_module)
state = state_module.VendorState()
trace = []

class Function:
    def __init__(self, name):
        self.name = name
    def __call__(self, *args):
        name = self.name
        trace.append(name)
        result = state.invoke(name, args, 0xa0 if mode == 'sign-error-PIN_INVALID' and name == 'C_Login' else 0)
        if result:
            return result
        if name == 'C_GetSlotList':
            c.cast(args[-1], c.POINTER(piv.U)).contents.value = 1
            if args[1] is not None:
                args[1][0] = 7
        if name == 'C_GetTokenInfo':
            c.cast(args[1], c.POINTER(piv.Token)).contents.serial = b'12345678'
        if name == 'C_GetMechanismInfo':
            c.cast(args[2], c.POINTER(piv.MechanismInfo)).contents.flags = 0x800
        if name == 'C_OpenSession':
            assert args[1].value == 4
            c.cast(args[-1], c.POINTER(piv.U)).contents.value = 10
        if name == 'C_FindObjectsInit':
            shim.kind = c.cast(args[1][0].value, c.POINTER(piv.U)).contents.value
        if name == 'C_FindObjects':
            args[1][0] = shim.kind
            # Like ykcs11 2.7.2: private key objects are hidden until CKU_USER login.
            c.cast(args[-1], c.POINTER(piv.U)).contents.value = 0 if shim.kind == 3 and not state.user else 1
        if name == 'C_GetAttributeValue':
            attr = c.cast(args[2], c.POINTER(piv.Attribute)).contents
            value = {0x202: b'\x01', 0x181: b'\x04\x20' + spki[-32:], 0x100: (0x40).to_bytes(c.sizeof(piv.U), sys.byteorder)}[attr.type]
            if attr.value:
                c.memmove(attr.value, value, len(value))
            attr.length = len(value)
        if name == 'C_SignInit':
            mechanism = c.cast(args[1], c.POINTER(piv.Mechanism)).contents
            assert mechanism.type == 0x1057 and not mechanism.parameter and mechanism.length == 0
        if name == 'C_Sign':
            if mode == 'sign-error-DEVICE_MISSING':
                return 0x32
            if mode == 'sign-error-TIMEOUT':
                raise ValueError('TIMEOUT')
            data = b'other bytes' if mode == 'wrong-signature' else c.string_at(args[1], args[2].value)
            with tempfile.NamedTemporaryFile(dir=directory) as public_input:
                public_input.write(data)
                public_input.flush()
                signature = run(['/usr/bin/openssl', 'pkeyutl', '-sign', '-rawin', '-inkey', private, '-in', public_input.name], capture_output=True, check=True).stdout
            assert len(signature) == 64
            c.memmove(args[3], signature, 64)
            c.cast(args[-1], c.POINTER(piv.U)).contents.value = 64
        return 0

shim = types.SimpleNamespace()
for name in ['Initialize', 'GetSlotList', 'GetTokenInfo', 'GetMechanismInfo', 'OpenSession', 'FindObjectsInit', 'FindObjects',
             'FindObjectsFinal', 'GetAttributeValue', 'SignInit', 'Login', 'Sign', 'Logout', 'CloseSession', 'Finalize']:
    setattr(shim, 'C_' + name, Function('C_' + name))
piv.c.CDLL = lambda *a, **k: shim
piv.subprocess.run = lambda *a, **k: types.SimpleNamespace(stdout=b'Algorithm: ED25519\nPIN required for use:   ALWAYS\nTouch required for use: ALWAYS\n')

@contextmanager
def pin(*_):
    if mode == 'sign-error-CANCELLED':
        raise ValueError('CANCELLED')
    secret = bytearray(b'fixture')
    try:
        yield secret
    finally:
        secret[:] = bytes(len(secret))

helper = load('helper', helper_path)
helper.terminal = types.SimpleNamespace(terminal_identity=lambda: None, signals=lambda: None, release_lock=lambda _: None, require_lock=lambda _: None, guard=lambda *_: None, pin=pin)
helper.sibling = lambda name: piv
sys.argv = [helper_path, '/fake/libykcs11.so', '/fake/ykman']
try:
    helper.main()
finally:
    with open(os.path.join(directory, 'pkcs11-trace.json'), 'w') as stream:
        json.dump(trace, stream)
