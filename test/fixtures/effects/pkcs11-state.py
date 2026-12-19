# Vendor login/operation state for both fake ykcs11 ABIs; PIN VERIFY is counted explicitly.
class VendorState:
    def __init__(self):
        self.user = False
        self.signing = False
        self.authenticated = False
        self.logins = []
        self.verifies = 0
        self.pin_address = None

    def invoke(self, name, args, fault=0):
        if name == 'C_Login':
            kind = args[1].value
            self.logins.append(kind)
            if kind == 1 and self.user:
                return 0x100  # CKR_USER_ALREADY_LOGGED_IN; no PIN VERIFY.
            if kind == 2 and not self.signing:
                return 0x103  # CKR_USER_TYPE_INVALID; no PIN VERIFY.
            if kind not in (1, 2):
                return 0x103
            self.verifies += 1
            import ctypes as c
            address = c.addressof(args[2])
            if self.pin_address is not None:
                assert address == self.pin_address  # Both logins reuse one operator buffer.
            self.pin_address = address
            assert c.string_at(args[2], args[3].value) == b'fixture'
            if fault:
                return fault
            if kind == 1:
                self.user = True
            else:
                self.authenticated = True
        elif name == 'C_SignInit':
            if not self.user:
                return 0x101  # CKR_USER_NOT_LOGGED_IN while PUBLIC.
            if fault:
                return fault
            self.signing = True
            self.authenticated = False
        elif name == 'C_Sign':
            if not self.user or not self.signing or not self.authenticated:
                return 0x101
            self.signing = False
        elif name == 'C_Logout':
            was_user = self.user
            self.user = self.signing = self.authenticated = False
            if not was_user:
                return fault or 0x101
        return fault
