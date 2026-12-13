"""The shop's admin API, served on its own port."""

from fastapi import FastAPI

admin = FastAPI(title="admin")


@admin.post("/reindex")
def reindex() -> dict[str, bool]:
    return {"ok": True}
