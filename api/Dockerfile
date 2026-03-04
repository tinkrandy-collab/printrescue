FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y \
    ghostscript \
    qpdf \
    curl \
    unzip \
    libvulkan1 \
    mesa-vulkan-drivers \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

ARG ESRGAN_VERSION=0.3.0
RUN set -eux; \
    ARCH="$(dpkg --print-architecture)"; \
    if [ "$ARCH" = "amd64" ]; then \
      mkdir -p /opt/realesrgan; \
      if curl -fL -o /tmp/realesrgan.zip "https://github.com/xinntao/Real-ESRGAN-ncnn-vulkan/releases/download/v${ESRGAN_VERSION}/realesrgan-ncnn-vulkan-${ESRGAN_VERSION}-ubuntu.zip"; then \
        unzip /tmp/realesrgan.zip -d /opt/realesrgan; \
        if [ -f /opt/realesrgan/realesrgan-ncnn-vulkan ]; then \
          install -m 0755 /opt/realesrgan/realesrgan-ncnn-vulkan /usr/local/bin/realesrgan-ncnn-vulkan; \
        fi; \
      else \
        echo "ESRGAN download skipped; add binary/models manually under /opt/realesrgan"; \
      fi; \
      rm -f /tmp/realesrgan.zip; \
    else \
      echo "Skipping ESRGAN binary install for architecture: $ARCH"; \
    fi

ENV REALESRGAN_MODEL_DIR=/opt/realesrgan/models

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app

EXPOSE 8000

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
