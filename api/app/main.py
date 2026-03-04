from __future__ import annotations

import asyncio
import os
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from .db import JobStore
from .preview import build_pdf_preview_from_path, build_preview
from .processor import ProcessingError, process_job
from .schemas import BleedMode, JobListResponse, JobStatus, OutputMode, PreviewResponse, ScaleMode
from .storage import FileStore

BASE_DIR = Path(__file__).resolve().parents[1]
STORAGE_ROOT = Path(os.getenv("APP_STORAGE_DIR", str(BASE_DIR)))
DATA_DIR = STORAGE_ROOT / "data"
STORE = FileStore(STORAGE_ROOT)
DB = JobStore(DATA_DIR / "jobs.db")

app = FastAPI(title="Print Rescue MVP", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/jobs", response_model=JobListResponse)
def list_jobs() -> JobListResponse:
    return JobListResponse(jobs=DB.list_jobs())


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    try:
        return DB.get_job(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@app.get("/api/jobs/{job_id}/download")
def download_job(job_id: str):
    try:
        job = DB.get_job(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if job.status != JobStatus.done or not job.output_file:
        raise HTTPException(status_code=400, detail="Output file not ready")

    output_path = Path(job.output_file)
    if not output_path.exists():
        raise HTTPException(status_code=404, detail="Output file missing")

    return FileResponse(output_path, media_type="application/pdf", filename=f"print-rescue-{job.id}.pdf")


@app.get("/api/jobs/{job_id}/flipbook", response_model=PreviewResponse)
def flipbook_preview(job_id: str) -> PreviewResponse:
    try:
        job = DB.get_job(job_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    if job.status != JobStatus.done or not job.output_file:
        raise HTTPException(status_code=400, detail="Output file not ready")

    output_path = Path(job.output_file)
    if not output_path.exists():
        raise HTTPException(status_code=404, detail="Output file missing")

    try:
        return build_pdf_preview_from_path(str(output_path), max_width=760, jpg_quality=78)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Flipbook preview failed: {exc}") from exc


@app.post("/api/preview", response_model=PreviewResponse)
async def preview_file(file: UploadFile = File(...)) -> PreviewResponse:
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing filename")
    try:
        file_bytes = await file.read()
        return build_preview(file_bytes=file_bytes, filename=file.filename, mime_type=file.content_type)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Preview generation failed: {exc}") from exc


@app.post("/api/jobs")
async def create_job(
    file: UploadFile = File(...),
    output_mode: OutputMode = Form(OutputMode.rgb),
    bleed_mode: BleedMode = Form(BleedMode.standard),
    target_dpi: int = Form(300),
    output_width_in: float | None = Form(None),
    output_height_in: float | None = Form(None),
    scale_mode: ScaleMode = Form(ScaleMode.fit),
    add_bleed: bool = Form(True),
    add_crop_marks: bool = Form(True),
    upscale_images: bool = Form(False),
):
    if not file.filename:
        raise HTTPException(status_code=400, detail="Missing filename")
    if target_dpi < 72 or target_dpi > 1200:
        raise HTTPException(status_code=400, detail="target_dpi must be between 72 and 1200")
    if output_width_in is not None and (output_width_in <= 0 or output_width_in > 200):
        raise HTTPException(status_code=400, detail="output_width_in must be between 0 and 200")
    if output_height_in is not None and (output_height_in <= 0 or output_height_in > 200):
        raise HTTPException(status_code=400, detail="output_height_in must be between 0 and 200")
    if (output_width_in is None) != (output_height_in is None):
        raise HTTPException(status_code=400, detail="output_width_in and output_height_in must both be provided")

    job_id = STORE.new_job_id()
    input_path = STORE.job_input_path(job_id, file.filename)
    output_path = STORE.job_output_path(job_id)

    with input_path.open("wb") as f:
        while True:
            chunk = await file.read(1024 * 1024)
            if not chunk:
                break
            f.write(chunk)

    job = DB.create_job(
        job_id=job_id,
        filename=file.filename,
        output_mode=output_mode,
        bleed_mode=bleed_mode,
        target_dpi=target_dpi,
        output_width_in=output_width_in,
        output_height_in=output_height_in,
        scale_mode=scale_mode,
        add_bleed=add_bleed,
        add_crop_marks=add_crop_marks,
        upscale_images=upscale_images,
    )

    asyncio.create_task(
        run_processing_job(
            job_id=job_id,
            input_path=input_path,
            output_path=output_path,
        )
    )

    return job


async def run_processing_job(job_id: str, input_path: Path, output_path: Path) -> None:
    DB.update_job(job_id, status=JobStatus.processing.value, message="Processing file")
    try:
        job = DB.get_job(job_id)
        message = process_job(
            input_path=input_path,
            output_path=output_path,
            output_mode=job.output_mode,
            bleed_mode=job.bleed_mode,
            target_dpi=job.target_dpi,
            output_width_in=job.output_width_in,
            output_height_in=job.output_height_in,
            scale_mode=job.scale_mode,
            add_bleed=job.add_bleed,
            add_crop_marks=job.add_crop_marks,
            upscale_images=job.upscale_images,
        )
        DB.update_job(
            job_id,
            status=JobStatus.done.value,
            message=message,
            output_file=str(output_path),
        )
    except (ProcessingError, Exception) as exc:
        DB.update_job(job_id, status=JobStatus.failed.value, message=str(exc))


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=8000)
