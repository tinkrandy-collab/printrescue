from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path

from PIL import Image


def upscale_with_esrgan_or_fallback(image: Image.Image, scale: int) -> tuple[Image.Image, str]:
    if scale <= 1:
        return image, "none"

    executable = shutil.which("realesrgan-ncnn-vulkan")
    if not executable:
        direct_path = Path("/opt/realesrgan/realesrgan-ncnn-vulkan")
        if direct_path.exists():
            executable = str(direct_path)

    if executable:
        upscaled = _run_realesrgan_ncnn(image=image, scale=scale, executable=executable)
        if upscaled is not None:
            return upscaled, "esrgan-ncnn"

    width, height = image.size
    return image.resize((width * scale, height * scale), Image.Resampling.LANCZOS), "lanczos"


def _run_realesrgan_ncnn(image: Image.Image, scale: int, executable: str) -> Image.Image | None:
    input_path = Path("/tmp") / f"pr_in_{os.getpid()}_{id(image)}.png"
    output_path = Path("/tmp") / f"pr_out_{os.getpid()}_{id(image)}.png"

    model_name = "realesrgan-x4plus"
    scale_arg = "4"
    model_dir = os.getenv("REALESRGAN_MODEL_DIR", "/opt/realesrgan/models")

    try:
        image.convert("RGB").save(input_path)
        cmd = [
            executable,
            "-i",
            str(input_path),
            "-o",
            str(output_path),
            "-n",
            model_name,
            "-m",
            model_dir,
            "-s",
            scale_arg,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True, timeout=120)
        if result.returncode != 0 or not output_path.exists():
            return None

        out = Image.open(output_path)
        if scale == 2:
            return out.resize((image.width * 2, image.height * 2), Image.Resampling.LANCZOS)
        if scale == 3:
            return out.resize((image.width * 3, image.height * 3), Image.Resampling.LANCZOS)
        return out.resize((image.width * 4, image.height * 4), Image.Resampling.LANCZOS)
    except Exception:
        return None
    finally:
        input_path.unlink(missing_ok=True)
        output_path.unlink(missing_ok=True)
