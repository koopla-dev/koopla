"""Jobs: runs work later."""

from collections.abc import Callable

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="jobs")


class Job(BaseModel):
    id: str
    run: Callable[[], None]


@app.get("/jobs/{job_id}")
def get_job(job_id: str) -> Job:
    return Job(id=job_id, run=lambda: None)
