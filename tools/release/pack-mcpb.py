"""Deterministic, closed-inventory MCPB ZIP. Uses only Python's standard library."""
import pathlib
import sys
import zipfile

source, output = map(pathlib.Path, sys.argv[1:])
with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_DEFLATED) as archive:
    for name in ['LICENSE', 'README.md', 'manifest.json', 'server/index.mjs']:
        info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o100644 << 16
        archive.writestr(info, (source / name).read_bytes())
