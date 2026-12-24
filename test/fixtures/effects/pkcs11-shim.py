# Fake PKCS#11 ABI exercises the actual ctypes wrapper; no vendor module or PCSC is loaded.
import ctypes as c
import importlib.util
import json
import os
import sys
import types

spec = importlib.util.spec_from_file_location('piv', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
mode = sys.argv[2]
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
        fault = {'incorrect': ('C_Login', 0xa0), 'invalid': ('C_Login', 0xa1),
                 'locked': ('C_Login', 0xa4), 'removed': ('C_Sign', 0x32), 'touch-timeout': ('C_Sign', 0x101),
                 'logout-error': ('C_Logout', 5), 'finalize-error': ('C_Finalize', 5),
                 'incorrect-logout-error': ('C_Logout', 5), 'incorrect-close-error': ('C_CloseSession', 5),
                 'incorrect-finalize-error': ('C_Finalize', 5),
                 'context-incorrect': ('C_Login', 0xa0) if len(state.logins) else ('never', 0),
                 'close-error': ('C_CloseSession', 5), 'sign-init-error': ('C_SignInit', 5),
                 'open-error': ('C_OpenSession', 5)}.get(mode)
        if mode.startswith('incorrect-') and name == 'C_Login':
            fault = ('C_Login', 0xa0)
        result = state.invoke(name, args, fault[1] if fault and name == fault[0] else 0)
        if result:
            return result
        if name == 'C_GetSlotList':
            c.cast(args[-1], c.POINTER(m.U)).contents.value = 1
            if args[1] is not None:
                args[1][0] = 7
        if name == 'C_GetTokenInfo':
            c.cast(args[1], c.POINTER(m.Token)).contents.serial = b'12345678'
        if name == 'C_GetMechanismInfo':
            c.cast(args[2], c.POINTER(m.MechanismInfo)).contents.flags = 0x800
        if name == 'C_OpenSession':
            assert args[1].value == 4
            c.cast(args[-1], c.POINTER(m.U)).contents.value = 10
        if name == 'C_FindObjectsInit':
            assert c.cast(args[1][1].value, c.POINTER(m.B)).contents.value == 2
            shim.kind = c.cast(args[1][0].value, c.POINTER(m.U)).contents.value
        if name == 'C_FindObjects':
            args[1][0] = shim.kind
            # Like ykcs11 2.7.2: private key objects are hidden until CKU_USER login.
            c.cast(args[-1], c.POINTER(m.U)).contents.value = 0 if shim.kind == 3 and not state.user else 1
        if name == 'C_GetAttributeValue':
            attr = c.cast(args[2], c.POINTER(m.Attribute)).contents
            value = {0x202: b'\x00' if mode == 'not-always-auth' else b'\x01', 0x181: b'\x04\x20' + bytes([1])*32,
                     0x100: (0x40).to_bytes(c.sizeof(m.U), sys.byteorder)}[attr.type]
            if attr.value:
                c.memmove(attr.value, value, len(value))
            attr.length = len(value)
        if name == 'C_SignInit':
            mechanism = c.cast(args[1], c.POINTER(m.Mechanism)).contents
            assert mechanism.type == 0x1057 and not mechanism.parameter and mechanism.length == 0
        if name == 'C_Sign':
            assert c.string_at(args[1], args[2].value) == b'raw exact PAE'
            c.memmove(args[3], bytes([2])*64, 64)
            c.cast(args[-1], c.POINTER(m.U)).contents.value = 64
        return 0


shim = types.SimpleNamespace()
for name in ['Initialize', 'GetSlotList', 'GetTokenInfo', 'GetMechanismInfo', 'OpenSession',
             'FindObjectsInit', 'FindObjects', 'FindObjectsFinal', 'GetAttributeValue',
             'SignInit', 'Login', 'Sign', 'Logout', 'CloseSession', 'Finalize']:
    setattr(shim, 'C_' + name, Function('C_' + name))
m.c.CDLL = lambda *args, **kwargs: shim
m.subprocess.run = lambda *args, **kwargs: types.SimpleNamespace(stdout=('Algorithm: ED25519\nPIN required for use:   '+('ONCE' if mode == 'pin-once' else 'ALWAYS')+'\nTouch required for use: '+('CACHED' if mode == 'touch-cached' else 'ALWAYS')+'\n').encode())
config = {'serial': '12345678', 'slot': '9c',
          'publicSpkiDer': __import__('base64').b64encode(bytes.fromhex('302a300506032b6570032100') + bytes([1])*32).decode()}
if mode == 'unbound':
    del config['publicSpkiDer']
if mode in ('mismatch', 'mismatch-describe'):
    config['publicSpkiDer'] = 'different-public-key'
if mode.startswith('lease-'):
    def sibling(name):
        spec = importlib.util.spec_from_file_location(name, os.path.join(os.path.dirname(__file__), name + '.py'))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module
    terminal_spec = importlib.util.spec_from_file_location('terminal', os.path.join(os.path.dirname(sys.argv[1]), 'piv-terminal.py'))
    terminal = importlib.util.module_from_spec(terminal_spec)
    terminal_spec.loader.exec_module(terminal)
    result = sibling('piv-lease-interleave').exercise(os.path.join(os.path.dirname(sys.argv[1]), 'piv-signer.py'), m, terminal, mode, trace, state)
    print(json.dumps(result))
    sys.exit(0)
error = None
p = None
secret = bytearray(b'fixture')
try:
    p = m.Piv('/fake/libykcs11.so', '/fake/ykman', config)
    if mode in ('context-only', 'public-sign-init', 'user-twice', 'repeated-context'):
        pin = (m.B * len(secret)).from_buffer(secret)
        if mode == 'public-sign-init':
            p.prepare()
        else:
            if mode != 'context-only':
                p.call('C_Login', p.session, m.U(1), pin, m.U(len(secret)))
                if mode == 'user-twice':
                    p.call('C_Login', p.session, m.U(1), pin, m.U(len(secret)))
                p.prepare()
            p.call('C_Login', p.session, m.U(2), pin, m.U(len(secret)))
            if mode == 'repeated-context':
                p.call('C_Login', p.session, m.U(2), pin, m.U(len(secret)))
    elif mode not in ('describe', 'mismatch-describe'):
        p.sign(b'raw exact PAE', secret, lambda: (_ for _ in ()).throw(ValueError('CANCELLED')) if mode == 'before-login-cancel' else None)
        assert p.closed and p.session is None and not p.initialized
        try:
            p.sign(b'raw exact PAE', bytearray(b'fixture'))
        except ValueError as e:
            assert str(e) == 'INVALID_REQUEST'
        else:
            raise AssertionError('second sign accepted')
except ValueError as e:
    error = str(e)
finally:
    if p:
        p.close()
print(json.dumps({'trace': trace, 'error': error, 'logins': state.logins,
                  'verifies': state.verifies, 'zeroed': not any(secret)}))
