"""The database, from the environment."""

import os

# Read when the module loads, as many apps do. koopla init loads no .env
# file, so this fails unless the shell sets it.

DATABASE_URL = os.environ["DATABASE_URL"]
