# python -m koopla_scan: koopla init runs this in the app's own Python
# (ADR-0033 §12). This file must parse on any Python 3, so that an old one
# reports its version instead of a SyntaxError: it checks the version first,
# with plain syntax, and only then imports the rest.
import json
import sys

MINIMUM = (3, 11)

if sys.version_info[:2] < MINIMUM:
    version = "%d.%d.%d" % sys.version_info[:3]  # noqa: UP031 - this line parses on Python 3.5
    error = {"reason": "old_python", "python": version}
    document = {"koopla_scan": 1, "python": version, "result": "error", "error": error}
    sys.stdout.write("\x1ekoopla-scan " + json.dumps(document) + "\n")
    sys.exit(0)

from koopla_scan._main import main  # noqa: E402 - after the version check, on purpose

sys.exit(main(sys.argv[1:]))
