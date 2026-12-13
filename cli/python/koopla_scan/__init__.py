"""koopla init's scanner for Python apps (ADR-0033 §12).

koopla init runs ``python -m koopla_scan`` in the app's own Python. It finds
the app's FastAPI or Flask object, imports it as the server would, reads its
routes and its Koopla declarations, and builds JSON Schemas from their types
with Pydantic. It prints one JSON document, which ``scan.schema.json``
describes, and the CLI does the rest.
"""
