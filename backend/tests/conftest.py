import os
import tempfile

# before anything imports app.config
os.environ["DATA_DIR"] = tempfile.mkdtemp(prefix="jarvis-tests-")
os.environ["STATIC_DIR"] = os.path.join(os.environ["DATA_DIR"], "no-build")
os.environ.pop("ADMIN_PASSWORD", None)
os.environ.pop("PRIVATE", None)
