"""The refunds app's server, which loads both."""

from fastapi import FastAPI

from app.admin import admin
from app.koopla import app
from koopla.fastapi import router

api = FastAPI(title="refunds")
api.include_router(router(app))
api.include_router(router(admin), prefix="/admin")
