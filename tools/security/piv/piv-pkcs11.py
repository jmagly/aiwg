# One read-only libykcs11 session; pure EdDSA, USER then context login, no retry or reconnect.
import base64
import ctypes as c
import os
import re
import subprocess

U = c.c_ulong
B = c.c_ubyte
P = c.c_void_p


class Version(c.Structure):
    _fields_ = [('major', B), ('minor', B)]


class Token(c.Structure):
    _fields_ = [('label', c.c_char * 32), ('manufacturer', c.c_char * 32),
                ('model', c.c_char * 16), ('serial', c.c_char * 16),
                ('flags', U)] + [(x, U) for x in ['maxSessions', 'sessions', 'maxRw', 'rw',
                'maxPin', 'minPin', 'totalPublic', 'freePublic', 'totalPrivate', 'freePrivate']] + [
                ('hardware', Version), ('firmware', Version), ('utc', c.c_char * 16)]


class Attribute(c.Structure):
    _fields_ = [('type', U), ('value', P), ('length', U)]


class Mechanism(c.Structure):
    _fields_ = [('type', U), ('parameter', P), ('length', U)]


class MechanismInfo(c.Structure):
    _fields_ = [('minimum', U), ('maximum', U), ('flags', U)]


ERRORS = {0xA0: 'PIN_INVALID', 0xA1: 'PIN_INVALID', 0xA2: 'PIN_INVALID', 0xA4: 'PIN_LOCKED', 0x32: 'DEVICE_MISSING',
          0xE0: 'DEVICE_MISSING', 0xE1: 'DEVICE_MISSING', 0x50: 'CANCELLED',
          0x54: 'UNSUPPORTED_ALGORITHM', 0x70: 'UNSUPPORTED_ALGORITHM'}


class Piv:
    def call(self, name, *args, allowed=(), errors=None):
        fn = getattr(self.module, name)
        fn.restype = U
        result = fn(*args)
        if result and result not in allowed:
            raise ValueError({**ERRORS, **(errors or {})}.get(result, 'UNAVAILABLE'))

    def __init__(self, module, ykman, config):
        self.session = None
        self.prepared = False
        self.closed = False
        self.registered_spki = config.get('publicSpkiDer')
        self.initialized = False
        self.module = None
        if not re.fullmatch(r'libykcs11\.so(?:\.[0-9]+)*', os.path.basename(module)):
            raise ValueError('UNAVAILABLE')
        # Metadata is public. Invoke the pinned vendor CLI through the same pinned Python.
        # No retry, no output forwarding, no inherited loader/agent/credential environment.
        import sys
        try:
            info = subprocess.run([sys.executable, '-I', '-B', ykman, '--device', config['serial'], 'piv', 'keys', 'info', config['slot']],
                                  cwd='/', env={'LC_ALL': 'C'}, stdin=subprocess.DEVNULL,
                                  stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=4, check=True)
            text = info.stdout.decode('utf-8', errors='strict')
            if len(info.stdout) > 8192:
                raise ValueError()
        except Exception:
            raise ValueError('DEVICE_MISSING') from None
        # ykman 5.x prints 'PIN required for use' / 'Touch required for use'; older releases said 'policy'.
        if (not re.search(r'^PIN (?:policy|required for use):\s+ALWAYS\s*$', text, re.M | re.I)
                or not re.search(r'^Touch (?:policy|required for use):\s+ALWAYS\s*$', text, re.M | re.I)):
            raise ValueError('DENIED')
        if not re.search(r'^(?:Algorithm|Key type):\s+ED25519\s*$', text, re.M | re.I):
            raise ValueError('UNSUPPORTED_ALGORITHM')
        self.module = c.CDLL(module, mode=os.RTLD_LOCAL | os.RTLD_NOW)
        try:
            self.call('C_Initialize', None)
            self.initialized = True
            count = U()
            self.call('C_GetSlotList', B(1), None, c.byref(count))
            if not 0 < count.value <= 64:
                raise ValueError('DEVICE_MISSING')
            slots = (U * count.value)()
            self.call('C_GetSlotList', B(1), slots, c.byref(count))
            matches = []
            for slot in slots[:count.value]:
                token = Token()
                self.call('C_GetTokenInfo', U(slot), c.byref(token))
                if token.serial.decode('ascii').strip().lstrip('0') == config['serial'].lstrip('0'):
                    matches.append(slot)
            if len(matches) != 1:
                raise ValueError('DEVICE_MISSING')
            mechanism = MechanismInfo()
            self.call('C_GetMechanismInfo', U(matches[0]), U(0x1057), c.byref(mechanism))
            if not mechanism.flags & 0x800:  # CKF_SIGN, CKM_EDDSA; NULL parameters mean pure Ed25519.
                raise ValueError('UNSUPPORTED_ALGORITHM')
            session = U()
            self.call('C_OpenSession', U(matches[0]), U(4), None, None, c.byref(session))
            self.session = session
            slots_by_id = {'9a': 1, '9c': 2, '9d': 3, '9e': 4}
            slot_id = slots_by_id.get(config['slot'], int(config['slot'], 16) - 0x82 + 5)
            # ykcs11 exposes private key objects only after CKU_USER login (measured on
            # ykcs11 2.7.2, YubiKey 5 NFC 5.7.1). Capability discovery reads the public
            # object; the private object and CKA_ALWAYS_AUTHENTICATE are checked after login.
            self.slot_id = slot_id
            self.public = self.find(2, slot_id)
            point = self.attribute(self.public, 0x181)
            if len(point) == 34 and point[:2] == b'\x04\x20':
                point = point[2:]
            if len(point) != 32:
                raise ValueError('KEY_MISMATCH')
            key_type = self.attribute(self.public, 0x100)  # CKA_KEY_TYPE
            if int.from_bytes(key_type, byteorder=__import__('sys').byteorder) != 0x40:  # CKK_EC_EDWARDS
                raise ValueError('UNSUPPORTED_ALGORITHM')
            self.spki = bytes.fromhex('302a300506032b6570032100') + point
            if 'publicSpkiDer' in config and base64.b64encode(self.spki).decode() != config['publicSpkiDer']:
                raise ValueError('KEY_MISMATCH')
            self.prepared = True  # Public capability discovery never starts a private operation.
        except BaseException:
            self.close()
            raise

    def find(self, kind, slot_id):
        klass, identifier = U(kind), B(slot_id)
        attributes = (Attribute * 2)(Attribute(0, c.cast(c.pointer(klass), P), c.sizeof(klass)),
                                     Attribute(0x102, c.cast(c.pointer(identifier), P), 1))
        self.call('C_FindObjectsInit', self.session, attributes, U(2))
        try:
            objects, count = (U * 2)(), U()
            self.call('C_FindObjects', self.session, objects, U(2), c.byref(count))
            if count.value != 1:
                raise ValueError('KEY_MISMATCH')
            return U(objects[0])
        finally:
            self.call('C_FindObjectsFinal', self.session)

    def attribute(self, obj, attribute):
        value = Attribute(attribute, None, 0)
        self.call('C_GetAttributeValue', self.session, obj, c.byref(value), U(1))
        if not 0 < value.length <= 1024:
            raise ValueError('KEY_MISMATCH')
        buffer = c.create_string_buffer(value.length)
        value.value = c.cast(buffer, P)
        self.call('C_GetAttributeValue', self.session, obj, c.byref(value), U(1))
        return buffer.raw[:value.length]

    def prepare(self):
        # Runs after CKU_USER login: the private object is not visible while PUBLIC.
        self.private = self.find(3, self.slot_id)
        if self.attribute(self.private, 0x202) != b'\x01':  # CKA_ALWAYS_AUTHENTICATE
            raise ValueError('DENIED')
        mechanism = Mechanism(0x1057, None, 0)
        self.call('C_SignInit', self.session, c.byref(mechanism), self.private)
        self.prepared = True

    def sign(self, data, secret, before_login=lambda: None):
        failed = False
        try:
            if not self.prepared or self.closed:
                raise ValueError('INVALID_REQUEST')
            self.prepared = False
            if not self.registered_spki or base64.b64encode(self.spki).decode() != self.registered_spki:
                raise ValueError('KEY_MISMATCH')
            pin = (B * len(secret)).from_buffer(secret)
            # ykcs11 requires USER before SignInit, then context authentication for PIN ALWAYS.
            before_login()
            self.call('C_Login', self.session, U(1), pin, U(len(secret)))
            self.prepare()
            self.call('C_Login', self.session, U(2), pin, U(len(secret)))
            signature, length = (B * 64)(), U(64)
            before_login()  # Recheck terminal, deadline and lease immediately before the touch/sign.
            # The context login has just succeeded, so CKR_USER_NOT_LOGGED_IN from C_Sign means the token's own
            # touch wait expired (measured: ykcs11 2.7.2, YubiKey 5 NFC 5.7.1, about 14 s without a touch).
            self.call('C_Sign', self.session, c.c_char_p(data), U(len(data)), signature, c.byref(length),
                      errors={0x101: 'TIMEOUT'})
            if length.value != 64:
                raise ValueError('KEY_MISMATCH')
            return bytes(signature)
        except BaseException:
            failed = True
            raise
        finally:
            try:
                self.close()
            except BaseException:
                if not failed:
                    raise
            finally:
                for i in range(len(secret)):
                    secret[i] = 0

    def close(self):
        self.closed = True
        self.prepared = False
        try:
            if self.session is not None:
                session, self.session = self.session, None
                try:
                    self.call('C_Logout', session, allowed=(0x101,))  # PUBLIC sessions are already logged out.
                finally:
                    self.call('C_CloseSession', session)
        finally:
            # Finalize even when the vendor refuses CloseSession. No application session cache.
            if self.initialized:
                self.initialized = False
                self.call('C_Finalize', None)
