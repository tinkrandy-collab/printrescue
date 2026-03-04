from __future__ import annotations

from pathlib import Path

import cv2
import fitz
import numpy as np
from PIL import Image

from .schemas import BleedMode, OutputMode, ScaleMode
from .upscale import upscale_with_esrgan_or_fallback

BLEED_MM = 3.0
MM_TO_PT = 2.83465
CROP_MARK_LEN_PT = 18
CROP_MARK_OFFSET_PT = 6
DEFAULT_SCREEN_DPI = 72


class ProcessingError(Exception):
    pass


def process_job(
    *,
    input_path: Path,
    output_path: Path,
    output_mode: OutputMode,
    bleed_mode: BleedMode,
    target_dpi: int,
    add_bleed: bool,
    add_crop_marks: bool,
    upscale_images: bool,
    output_width_in: float | None = None,
    output_height_in: float | None = None,
    scale_mode: ScaleMode = ScaleMode.fit,
) -> str:
    suffix = input_path.suffix.lower()
    work_pdf = output_path.with_suffix(".work.pdf")
    upscale_engine_used = "off"

    if suffix in {".png", ".jpg", ".jpeg"}:
        upscale_engine_used = image_to_pdf(
            input_path=input_path,
            output_path=work_pdf,
            output_mode=output_mode,
            target_dpi=target_dpi,
            output_width_in=output_width_in,
            output_height_in=output_height_in,
            scale_mode=scale_mode,
            upscale_images=upscale_images,
        )
    elif suffix == ".pdf":
        upscale_engine_used = copy_pdf_with_optional_upscale(
            input_path=input_path,
            output_path=work_pdf,
            output_mode=output_mode,
            target_dpi=target_dpi,
            upscale_images=upscale_images,
        )
    else:
        raise ProcessingError("Unsupported file type. Use PDF, PNG, JPG, or JPEG.")

    transformed_pdf = output_path.with_suffix(".transform.pdf")
    apply_page_transformations(
        input_pdf=work_pdf,
        output_pdf=transformed_pdf,
        bleed_mode=bleed_mode,
        add_bleed=add_bleed,
        add_crop_marks=add_crop_marks,
    )

    transformed_pdf.replace(output_path)
    if work_pdf.exists():
        work_pdf.unlink(missing_ok=True)

    return (
        f"Generated {output_mode.value} output with {'AI bleed' if bleed_mode == BleedMode.ai and add_bleed else 'standard bleed' if add_bleed else 'no bleed'} "
        f"and {'crop marks' if add_crop_marks else 'no crop marks'}. "
        f"Upscale target DPI: {target_dpi}. Upscale engine: {upscale_engine_used}."
    )


def image_to_pdf(
    *,
    input_path: Path,
    output_path: Path,
    output_mode: OutputMode,
    target_dpi: int,
    upscale_images: bool,
    output_width_in: float | None = None,
    output_height_in: float | None = None,
    scale_mode: ScaleMode = ScaleMode.fit,
) -> str:
    image = Image.open(input_path)
    source_dpi = _read_image_dpi(image)
    method_used = "off"

    if upscale_images:
        scale = compute_upscale_factor(source_dpi=source_dpi, target_dpi=target_dpi)
        image, method_used = upscale_with_esrgan_or_fallback(image=image, scale=scale)

    if output_mode == OutputMode.cmyk:
        image = image.convert("CMYK")
    else:
        image = image.convert("RGB")

    temp_image = output_path.with_suffix(".tmp.tif")
    image.save(temp_image)

    if output_width_in and output_height_in:
        page_w_pt = output_width_in * 72.0
        page_h_pt = output_height_in * 72.0
    else:
        page_w_pt = image.width * 72 / 300
        page_h_pt = image.height * 72 / 300

    doc = fitz.open()
    page = doc.new_page(width=page_w_pt, height=page_h_pt)
    target_rect = _fit_image_rect(
        image_width_px=image.width,
        image_height_px=image.height,
        page_width_pt=page_w_pt,
        page_height_pt=page_h_pt,
        mode=scale_mode,
    )
    page.insert_image(target_rect, filename=str(temp_image))
    doc.save(output_path)
    doc.close()
    temp_image.unlink(missing_ok=True)
    return method_used


def copy_pdf_with_optional_upscale(
    *,
    input_path: Path,
    output_path: Path,
    output_mode: OutputMode,
    target_dpi: int,
    upscale_images: bool,
) -> str:
    src = fitz.open(input_path)

    if not upscale_images:
        src.save(output_path)
        src.close()
        return "off"

    rebuilt = fitz.open()
    render_dpi = max(300, target_dpi)
    method_used = "off"
    for page in src:
        pix = page.get_pixmap(dpi=render_dpi)
        img = Image.frombytes("RGB", [pix.width, pix.height], pix.samples)

        if upscale_images and target_dpi > render_dpi:
            scale = compute_upscale_factor(source_dpi=render_dpi, target_dpi=target_dpi)
            img, method = upscale_with_esrgan_or_fallback(image=img, scale=scale)
            if method != "off":
                method_used = method

        if output_mode == OutputMode.cmyk:
            img = img.convert("CMYK")
        temp = output_path.with_name(f"{output_path.stem}_{page.number}.tif")
        img.save(temp)

        page_width = page.rect.width
        page_height = page.rect.height
        new_page = rebuilt.new_page(width=page_width, height=page_height)
        new_page.insert_image(fitz.Rect(0, 0, page_width, page_height), filename=str(temp))
        temp.unlink(missing_ok=True)

    rebuilt.save(output_path)
    rebuilt.close()
    src.close()
    return method_used


def apply_page_transformations(
    *,
    input_pdf: Path,
    output_pdf: Path,
    bleed_mode: BleedMode,
    add_bleed: bool,
    add_crop_marks: bool,
) -> None:
    src = fitz.open(input_pdf)
    out = fitz.open()

    bleed_pt = BLEED_MM * MM_TO_PT if add_bleed else 0
    crop_margin_pt = (CROP_MARK_OFFSET_PT + CROP_MARK_LEN_PT) if add_crop_marks else 0

    for page in src:
        width = page.rect.width
        height = page.rect.height

        new_width = width + (2 * bleed_pt) + (2 * crop_margin_pt)
        new_height = height + (2 * bleed_pt) + (2 * crop_margin_pt)

        new_page = out.new_page(width=new_width, height=new_height)
        trim_x0 = crop_margin_pt + bleed_pt
        trim_y0 = crop_margin_pt + bleed_pt
        trim_x1 = trim_x0 + width
        trim_y1 = trim_y0 + height

        if add_bleed and bleed_mode == BleedMode.ai:
            try:
                apply_local_ai_bleed(
                    page=page,
                    new_page=new_page,
                    bleed_pt=bleed_pt,
                    x_offset=crop_margin_pt,
                    y_offset=crop_margin_pt,
                )
            except Exception:
                try:
                    apply_reflect_bleed(
                        page=page,
                        new_page=new_page,
                        bleed_pt=bleed_pt,
                        x_offset=crop_margin_pt,
                        y_offset=crop_margin_pt,
                    )
                except Exception:
                    target_rect = fitz.Rect(trim_x0, trim_y0, trim_x1, trim_y1)
                    new_page.show_pdf_page(target_rect, src, page.number)
        else:
            target_rect = fitz.Rect(trim_x0, trim_y0, trim_x1, trim_y1)
            new_page.show_pdf_page(target_rect, src, page.number)

        if add_crop_marks:
            draw_crop_marks(new_page, trim_x0, trim_y0, trim_x1, trim_y1)

        # Encode print intent so downstream RIP / prepress tools detect trim and bleed correctly.
        trim_box = fitz.Rect(trim_x0, trim_y0, trim_x1, trim_y1)
        new_page.set_trimbox(trim_box)
        if add_bleed:
            bleed_box = fitz.Rect(crop_margin_pt, crop_margin_pt, new_width - crop_margin_pt, new_height - crop_margin_pt)
            new_page.set_bleedbox(bleed_box)
        else:
            new_page.set_bleedbox(trim_box)

    out.save(output_pdf)
    out.close()
    src.close()


def apply_local_ai_bleed(
    *,
    page: fitz.Page,
    new_page: fitz.Page,
    bleed_pt: float,
    x_offset: float,
    y_offset: float,
) -> None:
    # Render page in RGB and synthesize bleed via reflective edge extension.
    # This keeps photographic detail and avoids soft blur halos at trim boundaries.
    dpi = 300
    scale = dpi / 72.0
    matrix = fitz.Matrix(scale, scale)
    pix = page.get_pixmap(matrix=matrix, colorspace=fitz.csRGB, alpha=False)
    raw = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n >= 3:
        rgb = raw[:, :, :3]
    elif pix.n == 1:
        rgb = np.repeat(raw, 3, axis=2)
    else:
        raise ValueError("Unsupported pixmap channels for AI bleed")

    rgb = _remove_white_frame(rgb)
    rgb = _neutralize_edge_lines(rgb)
    rgb = _sanitize_edge_halo(rgb)
    bleed_px = max(1, int(round(bleed_pt * scale)))
    extended = cv2.copyMakeBorder(
        rgb,
        bleed_px,
        bleed_px,
        bleed_px,
        bleed_px,
        borderType=cv2.BORDER_REFLECT_101,
    )
    image = Image.fromarray(extended, mode="RGB")
    temp = Path("/tmp") / f"print_rescue_ai_bleed_{id(page)}.png"
    image.save(temp, format="PNG")
    try:
        overscan = 0.0
        target = fitz.Rect(
            x_offset - overscan,
            y_offset - overscan,
            x_offset + page.rect.width + (2 * bleed_pt) + overscan,
            y_offset + page.rect.height + (2 * bleed_pt) + overscan,
        )
        new_page.insert_image(target, filename=str(temp))
    finally:
        temp.unlink(missing_ok=True)


def apply_reflect_bleed(
    *,
    page: fitz.Page,
    new_page: fitz.Page,
    bleed_pt: float,
    x_offset: float,
    y_offset: float,
) -> None:
    # Secondary fallback: deterministic edge-extension that still fills bleed areas.
    dpi = 300
    scale = dpi / 72.0
    matrix = fitz.Matrix(scale, scale)
    pix = page.get_pixmap(matrix=matrix, colorspace=fitz.csRGB, alpha=False)
    raw = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, pix.n)
    if pix.n >= 3:
        rgb = raw[:, :, :3]
    elif pix.n == 1:
        rgb = np.repeat(raw, 3, axis=2)
    else:
        raise ValueError("Unsupported pixmap channels for reflect bleed")
    rgb = _remove_white_frame(rgb)
    rgb = _neutralize_edge_lines(rgb)
    rgb = _sanitize_edge_halo(rgb)
    bleed_px = max(1, int(round(bleed_pt * scale)))
    extended = cv2.copyMakeBorder(
        rgb,
        bleed_px,
        bleed_px,
        bleed_px,
        bleed_px,
        borderType=cv2.BORDER_REFLECT_101,
    )

    image = Image.fromarray(extended, mode="RGB")
    temp = Path("/tmp") / f"print_rescue_reflect_bleed_{id(page)}.png"
    image.save(temp, format="PNG")
    try:
        overscan = 0.0
        target = fitz.Rect(
            x_offset - overscan,
            y_offset - overscan,
            x_offset + page.rect.width + (2 * bleed_pt) + overscan,
            y_offset + page.rect.height + (2 * bleed_pt) + overscan,
        )
        new_page.insert_image(target, filename=str(temp))
    finally:
        temp.unlink(missing_ok=True)


def draw_crop_marks(page: fitz.Page, x0: float, y0: float, x1: float, y1: float) -> None:
    trim_width = max(1.0, x1 - x0)
    trim_height = max(1.0, y1 - y0)
    min_side = min(trim_width, trim_height)
    # Scale down marks for smaller documents.
    mark_len = max(6.0, min(CROP_MARK_LEN_PT, min_side * 0.06))
    mark_offset = max(2.0, min(CROP_MARK_OFFSET_PT, mark_len * 0.4))

    marks = [
        ((x0 - mark_offset, y0), (x0 - mark_offset - mark_len, y0)),
        ((x0, y0 - mark_offset), (x0, y0 - mark_offset - mark_len)),
        ((x1 + mark_offset, y0), (x1 + mark_offset + mark_len, y0)),
        ((x1, y0 - mark_offset), (x1, y0 - mark_offset - mark_len)),
        ((x0 - mark_offset, y1), (x0 - mark_offset - mark_len, y1)),
        ((x0, y1 + mark_offset), (x0, y1 + mark_offset + mark_len)),
        ((x1 + mark_offset, y1), (x1 + mark_offset + mark_len, y1)),
        ((x1, y1 + mark_offset), (x1, y1 + mark_offset + mark_len)),
    ]

    for start, end in marks:
        page.draw_line(start, end, color=(0, 0, 0), width=0.75)


def _sanitize_edge_halo(rgb: np.ndarray) -> np.ndarray:
    # Some source pages include a 1-2px white anti-aliased halo at page bounds.
    # Replace edge pixels with adjacent interior pixels before bleed expansion.
    if rgb.ndim != 3 or rgb.shape[0] < 4 or rgb.shape[1] < 4:
        return rgb

    fixed = rgb.copy()
    band = 2
    fixed[:band, :, :] = fixed[band : band + 1, :, :]
    fixed[-band:, :, :] = fixed[-band - 1 : -band, :, :]
    fixed[:, :band, :] = fixed[:, band : band + 1, :]
    fixed[:, -band:, :] = fixed[:, -band - 1 : -band, :]
    return fixed


def _remove_white_frame(rgb: np.ndarray) -> np.ndarray:
    # Detect and remove a uniform bright frame (common from exports/screenshots),
    # then scale back to preserve final geometry.
    if rgb.ndim != 3 or rgb.shape[0] < 32 or rgb.shape[1] < 32:
        return rgb

    h, w = rgb.shape[:2]
    max_scan = max(2, min(36, int(min(h, w) * 0.08)))

    def row_is_white(i: int) -> bool:
        row = rgb[i, :, :]
        bright = np.mean(row, axis=1) > 244
        return float(np.mean(bright)) > 0.985 and float(np.std(row)) < 10.0

    def col_is_white(i: int) -> bool:
        col = rgb[:, i, :]
        bright = np.mean(col, axis=1) > 244
        return float(np.mean(bright)) > 0.985 and float(np.std(col)) < 10.0

    top = 0
    while top < max_scan and row_is_white(top):
        top += 1

    bottom = 0
    while bottom < max_scan and row_is_white(h - 1 - bottom):
        bottom += 1

    left = 0
    while left < max_scan and col_is_white(left):
        left += 1

    right = 0
    while right < max_scan and col_is_white(w - 1 - right):
        right += 1

    if max(top, bottom, left, right) == 0:
        return rgb

    y0 = min(top, h - 4)
    y1 = max(y0 + 4, h - bottom)
    x0 = min(left, w - 4)
    x1 = max(x0 + 4, w - right)

    if y1 - y0 < int(h * 0.85) or x1 - x0 < int(w * 0.85):
        # Guard against aggressive crops on legitimate light imagery.
        return rgb

    cropped = rgb[y0:y1, x0:x1, :]
    if cropped.shape[0] == h and cropped.shape[1] == w:
        return rgb

    return cv2.resize(cropped, (w, h), interpolation=cv2.INTER_LINEAR)


def _neutralize_edge_lines(rgb: np.ndarray) -> np.ndarray:
    # Remove subtle 1-3px bright edge lines that can become visible at trim boundaries.
    if rgb.ndim != 3 or rgb.shape[0] < 12 or rgb.shape[1] < 12:
        return rgb

    out = rgb.copy()
    h, w = out.shape[:2]

    def row_luma(idx: int) -> float:
        return float(np.mean(out[idx, :, :]))

    def col_luma(idx: int) -> float:
        return float(np.mean(out[:, idx, :]))

    # Two passes to catch adjacent edge pixels.
    for _ in range(2):
        # top edge
        for i in range(0, min(4, h - 3)):
            ref = min(i + 2, h - 1)
            if row_luma(i) > 220 and (row_luma(i) - row_luma(ref)) > 8:
                out[i, :, :] = out[ref, :, :]

        # bottom edge
        for i in range(0, min(4, h - 3)):
            idx = h - 1 - i
            ref = max(idx - 2, 0)
            if row_luma(idx) > 220 and (row_luma(idx) - row_luma(ref)) > 8:
                out[idx, :, :] = out[ref, :, :]

        # left edge
        for i in range(0, min(4, w - 3)):
            ref = min(i + 2, w - 1)
            if col_luma(i) > 220 and (col_luma(i) - col_luma(ref)) > 8:
                out[:, i, :] = out[:, ref, :]

        # right edge
        for i in range(0, min(4, w - 3)):
            idx = w - 1 - i
            ref = max(idx - 2, 0)
            if col_luma(idx) > 220 and (col_luma(idx) - col_luma(ref)) > 8:
                out[:, idx, :] = out[:, ref, :]

    return out


def _read_image_dpi(image: Image.Image) -> int:
    dpi = image.info.get("dpi")
    if isinstance(dpi, tuple) and len(dpi) >= 1 and dpi[0]:
        return int(round(float(dpi[0])))
    return DEFAULT_SCREEN_DPI


def compute_upscale_factor(*, source_dpi: int, target_dpi: int) -> int:
    if target_dpi <= source_dpi:
        return 1
    ratio = target_dpi / max(source_dpi, 1)
    if ratio <= 1.5:
        return 2
    if ratio <= 2.5:
        return 3
    return 4


def _fit_image_rect(
    *,
    image_width_px: int,
    image_height_px: int,
    page_width_pt: float,
    page_height_pt: float,
    mode: ScaleMode = ScaleMode.fit,
) -> fitz.Rect:
    if image_width_px <= 0 or image_height_px <= 0:
        return fitz.Rect(0, 0, page_width_pt, page_height_pt)
    image_ratio = image_width_px / image_height_px
    page_ratio = page_width_pt / max(page_height_pt, 1e-6)

    if mode == ScaleMode.fill:
        if image_ratio > page_ratio:
            height = page_height_pt
            width = height * image_ratio
            y0 = 0
            x0 = (page_width_pt - width) / 2
        else:
            width = page_width_pt
            height = width / image_ratio
            x0 = 0
            y0 = (page_height_pt - height) / 2
    else:
        if image_ratio > page_ratio:
            width = page_width_pt
            height = width / image_ratio
            x0 = 0
            y0 = (page_height_pt - height) / 2
        else:
            height = page_height_pt
            width = height * image_ratio
            y0 = 0
            x0 = (page_width_pt - width) / 2

    return fitz.Rect(x0, y0, x0 + width, y0 + height)
