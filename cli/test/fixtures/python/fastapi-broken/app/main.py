"""An app that reads its settings when it loads."""

from fastapi import FastAPI

from app.db import DATABASE_URL

app = FastAPI(title="broken", description=DATABASE_URL)
