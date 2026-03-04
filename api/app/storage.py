from __future__ import annotations

from pathlib import Path
from uuid import uuid4


class FileStore:
    def __init__(self, base_dir: Path):
        self.base_dir = base_dir
        self.uploads = self.base_dir / "uploads"
        self.outputs = self.base_dir / "outputs"
        self.uploads.mkdir(parents=True, exist_ok=True)
        self.outputs.mkdir(parents=True, exist_ok=True)

    def job_input_path(self, job_id: str, filename: str) -> Path:
        safe = filename.replace("/", "_").replace("..", "_")
        return self.uploads / f"{job_id}_{safe}"

    def job_output_path(self, job_id: str) -> Path:
        return self.outputs / f"{job_id}.pdf"

    @staticmethod
    def new_job_id() -> str:
        return uuid4().hex[:16]
