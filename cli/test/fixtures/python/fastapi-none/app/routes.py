"""Routes, registered by a server this folder doesn't have."""

from fastapi import APIRouter

router = APIRouter()


@router.get("/ping")
def ping() -> str:
    return "pong"
