import os
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "./data"))
STATIC_DIR = Path(os.environ.get("STATIC_DIR", Path(__file__).resolve().parent.parent / "static"))
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
# Also ask for ADMIN_PASSWORD before showing anything
PRIVATE = os.environ.get("PRIVATE", "false").strip().lower() in ("1", "true", "yes", "on")
if PRIVATE and not ADMIN_PASSWORD:
    raise SystemExit("PRIVATE is on but ADMIN_PASSWORD is empty. Set a password, or turn PRIVATE off.")
# Lets dash-manager read /api/summary when PRIVATE is on. It sets this itself.
SUMMARY_TOKEN = os.environ.get("SUMMARY_TOKEN", "")
LOG_LEVEL = os.environ.get("LOG_LEVEL", "INFO").upper()
