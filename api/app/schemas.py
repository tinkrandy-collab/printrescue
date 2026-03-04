from datetime import datetime
from enum import Enum

from pydantic import BaseModel


class OutputMode(str, Enum):
    rgb = "RGB"
    cmyk = "CMYK"


class BleedMode(str, Enum):
    standard = "standard"
    ai = "ai"


class ScaleMode(str, Enum):
    fit = "fit"
    fill = "fill"


class JobStatus(str, Enum):
    queued = "queued"
    processing = "processing"
    done = "done"
    failed = "failed"


class JobRecord(BaseModel):
    id: str
    filename: str
    status: JobStatus
    output_mode: OutputMode
    bleed_mode: BleedMode
    target_dpi: int = 300
    output_width_in: float | None = None
    output_height_in: float | None = None
    scale_mode: ScaleMode = ScaleMode.fit
    add_bleed: bool
    add_crop_marks: bool
    upscale_images: bool
    message: str = ""
    created_at: datetime
    updated_at: datetime
    output_file: str | None = None


class JobListResponse(BaseModel):
    jobs: list[JobRecord]


class PreviewThumb(BaseModel):
    page: int
    src: str


class PreviewInfo(BaseModel):
    page_count: int
    page_size_label: str
    resolution_label: str
    color_space_label: str
    width_px: int | None = None
    height_px: int | None = None
    source_dpi: float | None = None
    source_width_in: float | None = None
    source_height_in: float | None = None


class PreviewResponse(BaseModel):
    thumbnails: list[PreviewThumb]
    info: PreviewInfo
