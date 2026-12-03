# AIWG Desktop extension

Install AIWG and its runtime dependencies locally first (Node >=24). Open the
`.mcpb` file in Claude Desktop, select the absolute AIWG package directory as
`AIWG_ROOT`, enable the extension and restart Desktop. This extension starts
the existing `src/mcp/server.mjs`; it does not install AIWG, download code, or
bundle a second server implementation. An offline npm installation is supported.

The only user configuration is a directory locator. Do not enter credentials
in extension settings. Credential-dependent integrations must use an
operator-controlled resolver and locators with bounded lifetime authorization.

Local build: `node tools/release/build-mcpb.mjs --out <directory>` from the
AIWG source checkout. Python 3's standard-library ZIP support is required,
as in the existing release archive tooling. No dependency installation or
publication is performed. See `$AIWG_ROOT/docs/mcp/README.md` for precedence,
enterprise deployment and verification limits.
