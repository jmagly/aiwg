# Real systemd credential fixture

`systemd259-broker.cred` was generated on noodle with systemd 259.9-0ubuntu0.1.
Plaintext is the public test literal `synthetic-fixture-only`. It contains no key
or account credential. Encryption and matching-name decrypt succeeded; wrong-name
and wrong-UID (65534) decrypt refused. No TPM-only qualification was performed.

The encryption request was `systemd-creds --user --with-key=host --name=fixture
--no-ask-password encrypt - -`, using a temporary HOME and
SYSTEMD_CREDENTIAL_SECRET path. The unprivileged broker selects the actual seal;
the request does not establish its policy. The resulting seal ID is
`ef4ac136-79a9-480e-a7db-68897f9f165d`, flags 7, SHA-256 bank (11), **PCR mask 0**.
Registry §7.4 requires **PCR mask 128**. This fixture must refuse before unseal.

The framing is a 32-byte common header, 12-byte IV padded to 8-byte alignment,
then TPM header at offset 48 (64-bit little-endian mask, 16-bit bank, 16-bit
primary algorithm, 32-bit sealed-blob length and 32-bit policy length). The
scoped flags follow the sealed blob and policy with 8-byte alignment. Numeric
UID is not a parsed header field. Tests that alter headers are explicitly
synthetic, unauthenticated framing vectors and use a fake decrypt only.

Reproduction must use a disposable account, stdin plaintext, bounded output and
a temp directory. Never replace this negative fixture with a null-key blob or
treat successful decrypt under PCR mask 0 as the required TPM profile.
