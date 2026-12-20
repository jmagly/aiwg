// Release-owned switches; module mocking is the test-only seam, with no runtime override.
export const SOURCE_PRODUCT_QUALIFIED = Object.freeze({ 'vault-kv-v2': false, 'tpm-credential': false,
  onepassword: false, bitwarden: false, keychain: false });
