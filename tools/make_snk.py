#!/usr/bin/env python3
"""
Creates a strong-name key file (.snk) without the Windows SDK `sn.exe` tool.

Dataverse only accepts signed plug-in assemblies. Signing proves nothing about trust here; it gives
the assembly a stable identity (public key token). Keep one key for the life of the solution: store
it base64-encoded in the GitHub secret PLUGIN_SNK_BASE64. CI uses this script only when that secret
is missing (e.g. pull requests from forks), producing a throwaway key that is never deployed.

Usage: python3 tools/make_snk.py <output.snk> [--bits 1024]
Format: CryptoAPI PRIVATEKEYBLOB (BLOBHEADER + RSAPUBKEY + key material, little-endian).
"""
import struct
import sys

from cryptography.hazmat.primitives.asymmetric import rsa


def _le(value: int, length: int) -> bytes:
    return value.to_bytes(length, "little")


def make_snk(bits: int = 1024) -> bytes:
    key = rsa.generate_private_key(public_exponent=65537, key_size=bits)
    n = key.private_numbers()
    pub = n.public_numbers
    byte_len = bits // 8
    half = bits // 16

    header = struct.pack("<BBHI", 0x07, 0x02, 0, 0x00002400)          # PRIVATEKEYBLOB, v2, CALG_RSA_SIGN
    rsapubkey = struct.pack("<4sII", b"RSA2", bits, pub.e)
    body = (
        _le(pub.n, byte_len)
        + _le(n.p, half)
        + _le(n.q, half)
        + _le(n.dmp1, half)
        + _le(n.dmq1, half)
        + _le(n.iqmp, half)
        + _le(n.d, byte_len)
    )
    return header + rsapubkey + body


def main(argv):
    if len(argv) < 2:
        print(__doc__)
        return 2
    bits = int(argv[argv.index("--bits") + 1]) if "--bits" in argv else 1024
    blob = make_snk(bits)
    with open(argv[1], "wb") as f:
        f.write(blob)
    print(f"Wrote {argv[1]} ({len(blob)} bytes, RSA-{bits})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
