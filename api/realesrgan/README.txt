Place ESRGAN NCNN files here to enable true ESRGAN upscaling.

Required:
1) Binary: /opt/realesrgan/realesrgan-ncnn-vulkan
2) Models folder containing model files (e.g. realesrgan-x4plus param/bin)

Because docker-compose mounts ./api/realesrgan -> /opt/realesrgan,
put files under:
- ./api/realesrgan/realesrgan-ncnn-vulkan
- ./api/realesrgan/models/

Then restart API:
  docker compose up -d --build api

Verify:
  docker compose exec api sh -lc 'ls -la /opt/realesrgan && which realesrgan-ncnn-vulkan || true'
