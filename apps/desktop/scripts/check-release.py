"""Reject private files and local development metadata before notarization."""
from pathlib import Path
import re
import sys

app = Path(sys.argv[1])
binary = app / "Contents/MacOS/whisper-meeting-assistant"
if not binary.is_file():
    sys.exit("Missing app executable")
private = re.compile(
    r"(?:^\.env(?:\.|$)|\.(?:p8|p12|pem|key|csr|certSigningRequest|pfx|cer|"
    r"keychain(?:-db)?|mobileprovision|wav|m4a|sqlite3?|log)(?:$|[.-]))", re.I
)
for path in app.rglob("*"):
    if path.is_symlink() or private.search(path.name):
        sys.exit("Unexpected private file or symlink in app bundle")

data = binary.read_bytes()
checks = {
    "personal build path": rb"/Users/(?!runner/|Shared/)[^/\x00\s]{1,64}/",
    "personal email": rb"(?i)@gmail\.com",
    "private key": rb"-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----|LS0tLS1CRUdJTiBQUklWQVRF",
}
for label, pattern in checks.items():
    if re.search(pattern, data):
        sys.exit("Release blocked due to " + label)
print("Release privacy checks passed")
