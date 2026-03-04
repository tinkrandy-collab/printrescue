from __future__ import annotations

import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .schemas import BleedMode, JobRecord, JobStatus, OutputMode, ScaleMode


class JobStore:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS jobs (
                    id TEXT PRIMARY KEY,
                    filename TEXT NOT NULL,
                    status TEXT NOT NULL,
                    output_mode TEXT NOT NULL,
                    bleed_mode TEXT NOT NULL DEFAULT 'standard',
                    target_dpi INTEGER NOT NULL DEFAULT 300,
                    output_width_in REAL,
                    output_height_in REAL,
                    scale_mode TEXT NOT NULL DEFAULT 'fit',
                    add_bleed INTEGER NOT NULL,
                    add_crop_marks INTEGER NOT NULL,
                    upscale_images INTEGER NOT NULL,
                    message TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    output_file TEXT
                )
                """
            )
            columns = conn.execute("PRAGMA table_info(jobs)").fetchall()
            col_names = {row["name"] for row in columns}
            if "bleed_mode" not in col_names:
                conn.execute("ALTER TABLE jobs ADD COLUMN bleed_mode TEXT NOT NULL DEFAULT 'standard'")
            if "target_dpi" not in col_names:
                conn.execute("ALTER TABLE jobs ADD COLUMN target_dpi INTEGER NOT NULL DEFAULT 300")
            if "output_width_in" not in col_names:
                conn.execute("ALTER TABLE jobs ADD COLUMN output_width_in REAL")
            if "output_height_in" not in col_names:
                conn.execute("ALTER TABLE jobs ADD COLUMN output_height_in REAL")
            if "scale_mode" not in col_names:
                conn.execute("ALTER TABLE jobs ADD COLUMN scale_mode TEXT NOT NULL DEFAULT 'fit'")

    def create_job(
        self,
        *,
        job_id: str,
        filename: str,
        output_mode: OutputMode,
        bleed_mode: BleedMode,
        target_dpi: int,
        output_width_in: float | None,
        output_height_in: float | None,
        scale_mode: ScaleMode,
        add_bleed: bool,
        add_crop_marks: bool,
        upscale_images: bool,
    ) -> JobRecord:
        now = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO jobs (
                    id, filename, status, output_mode, add_bleed, add_crop_marks,
                    bleed_mode, target_dpi, output_width_in, output_height_in, scale_mode, upscale_images, message, created_at, updated_at, output_file
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    job_id,
                    filename,
                    JobStatus.queued.value,
                    output_mode.value,
                    int(add_bleed),
                    int(add_crop_marks),
                    bleed_mode.value,
                    int(target_dpi),
                    float(output_width_in) if output_width_in else None,
                    float(output_height_in) if output_height_in else None,
                    scale_mode.value,
                    int(upscale_images),
                    "Queued",
                    now,
                    now,
                    None,
                ),
            )
        return self.get_job(job_id)

    def update_job(self, job_id: str, **updates: Any) -> JobRecord:
        if not updates:
            return self.get_job(job_id)

        updates["updated_at"] = datetime.now(timezone.utc).isoformat()
        fields = ", ".join(f"{k} = ?" for k in updates.keys())
        values = list(updates.values()) + [job_id]

        with self._connect() as conn:
            conn.execute(f"UPDATE jobs SET {fields} WHERE id = ?", values)

        return self.get_job(job_id)

    def get_job(self, job_id: str) -> JobRecord:
        with self._connect() as conn:
            row = conn.execute("SELECT * FROM jobs WHERE id = ?", (job_id,)).fetchone()
        if not row:
            raise KeyError(f"Job {job_id} not found")
        return self._to_model(row)

    def list_jobs(self, limit: int = 50) -> list[JobRecord]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?", (limit,)
            ).fetchall()
        return [self._to_model(row) for row in rows]

    def _to_model(self, row: sqlite3.Row) -> JobRecord:
        return JobRecord(
            id=row["id"],
            filename=row["filename"],
            status=JobStatus(row["status"]),
            output_mode=OutputMode(row["output_mode"]),
            bleed_mode=BleedMode(row["bleed_mode"]),
            target_dpi=int(row["target_dpi"]),
            output_width_in=float(row["output_width_in"]) if row["output_width_in"] is not None else None,
            output_height_in=float(row["output_height_in"]) if row["output_height_in"] is not None else None,
            scale_mode=ScaleMode(row["scale_mode"] or "fit"),
            add_bleed=bool(row["add_bleed"]),
            add_crop_marks=bool(row["add_crop_marks"]),
            upscale_images=bool(row["upscale_images"]),
            message=row["message"],
            created_at=datetime.fromisoformat(row["created_at"]),
            updated_at=datetime.fromisoformat(row["updated_at"]),
            output_file=row["output_file"],
        )
