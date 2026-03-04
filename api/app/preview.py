from __future__ import annotations

import base64
from io import BytesIO

import fitz
from PIL import Image

from .schemas import PreviewInfo, PreviewResponse, PreviewThumb


def build_preview(
    file_bytes: bytes, filename: str, mime_type: str | None, max_width: int = 180, jpg_quality: int = 70
) -> PreviewResponse:
    lower = filename.lower()
    is_pdf = (mime_type == "application/pdf") or lower.endswith(".pdf")

    if is_pdf:
        return _build_pdf_preview(file_bytes, max_width=max_width, jpg_quality=jpg_quality)

    return _build_image_preview(file_bytes)


def build_pdf_preview_from_path(path: str, max_width: int = 640, jpg_quality: int = 78) -> PreviewResponse:
    with open(path, "rb") as f:
        data = f.read()
    return _build_pdf_preview(data, max_width=max_width, jpg_quality=jpg_quality)


def _build_pdf_preview(file_bytes: bytes, max_width: int, jpg_quality: int) -> PreviewResponse:
    doc = fitz.open(stream=file_bytes, filetype="pdf")
    thumbs: list[PreviewThumb] = []

    for page_num in range(doc.page_count):
        page = doc.load_page(page_num)
        scale = max_width / max(page.rect.width, 1)
        matrix = fitz.Matrix(scale, scale)
        pix = page.get_pixmap(matrix=matrix, alpha=False)
        jpg = pix.tobytes("jpeg", jpg_quality=jpg_quality)
        b64 = base64.b64encode(jpg).decode("ascii")
        thumbs.append(PreviewThumb(page=page_num + 1, src=f"data:image/jpeg;base64,{b64}"))

    first = doc.load_page(0)
    width_in = first.rect.width / 72
    height_in = first.rect.height / 72
    page_size_label = f"{width_in:.2f} x {height_in:.2f} in"

    dpi_values = _estimate_pdf_dpi(doc)
    if dpi_values:
        dpi_min = min(dpi_values)
        dpi_max = max(dpi_values)
        resolution_label = f"~{dpi_min:.0f}-{dpi_max:.0f} DPI (image content)"
    else:
        resolution_label = "Vector/unknown DPI"

    color_space_label = _detect_pdf_color_space(doc)

    info = PreviewInfo(
        page_count=doc.page_count,
        page_size_label=page_size_label,
        resolution_label=resolution_label,
        color_space_label=color_space_label,
        source_width_in=width_in,
        source_height_in=height_in,
    )
    doc.close()
    return PreviewResponse(thumbnails=thumbs, info=info)


def _build_image_preview(file_bytes: bytes) -> PreviewResponse:
    image = Image.open(BytesIO(file_bytes))
    dpi = image.info.get("dpi")
    dpi_x = float(dpi[0]) if isinstance(dpi, tuple) and len(dpi) == 2 and dpi[0] else 72.0
    dpi_y = float(dpi[1]) if isinstance(dpi, tuple) and len(dpi) == 2 and dpi[1] else dpi_x
    if isinstance(dpi, tuple) and len(dpi) == 2:
        resolution_label = f"{dpi[0]:.0f} x {dpi[1]:.0f} DPI"
    else:
        resolution_label = "Unknown DPI"

    mode = image.mode
    if mode in {"CMYK"}:
        color_space_label = "CMYK"
    elif mode in {"RGB", "RGBA"}:
        color_space_label = "RGB"
    else:
        color_space_label = mode

    thumb = image.copy()
    thumb.thumbnail((300, 300))
    buffer = BytesIO()
    thumb.convert("RGB").save(buffer, format="JPEG", quality=80)
    src = "data:image/jpeg;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")

    info = PreviewInfo(
        page_count=1,
        page_size_label=f"{image.width} x {image.height} px",
        resolution_label=resolution_label,
        color_space_label=color_space_label,
        width_px=image.width,
        height_px=image.height,
        source_dpi=(dpi_x + dpi_y) / 2.0,
        source_width_in=image.width / max(dpi_x, 1.0),
        source_height_in=image.height / max(dpi_y, 1.0),
    )
    return PreviewResponse(thumbnails=[PreviewThumb(page=1, src=src)], info=info)


def _estimate_pdf_dpi(doc: fitz.Document) -> list[float]:
    dpi_values: list[float] = []
    for page_index in range(doc.page_count):
        page = doc.load_page(page_index)
        images = page.get_images(full=True)
        for img in images:
            xref = img[0]
            pix = fitz.Pixmap(doc, xref)
            rects = page.get_image_rects(xref)
            if rects:
                rect = rects[0]
                width_in = rect.width / 72
                height_in = rect.height / 72
                if width_in > 0:
                    dpi_values.append(pix.width / width_in)
                if height_in > 0:
                    dpi_values.append(pix.height / height_in)
            pix = None
    return dpi_values


def _detect_pdf_color_space(doc: fitz.Document) -> str:
    has_cmyk = False
    has_rgb = False
    for page_index in range(doc.page_count):
        page = doc.load_page(page_index)
        images = page.get_images(full=True)
        for img in images:
            xref = img[0]
            pix = fitz.Pixmap(doc, xref)
            n = pix.n
            if n >= 4:
                has_cmyk = True
            elif n >= 3:
                has_rgb = True
            pix = None

    if has_cmyk and has_rgb:
        return "Mixed RGB/CMYK"
    if has_cmyk:
        return "CMYK"
    if has_rgb:
        return "RGB"
    return "Unknown/Vector"
