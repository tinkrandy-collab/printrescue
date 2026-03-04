# Print Rescue MVP Beta

A lightweight MVP for converting uploaded design files into print-ready PDFs with:
- 3mm bleed frame
- crop marks
- optional upscaling
- RGB/CMYK output intent selection

## Stack
- Backend: FastAPI + PyMuPDF + Pillow
- Frontend: React (Vite)
- Local/deploy: Docker

## Local run (Docker)

```bash
docker compose up --build
```

Then open:
- Web: http://localhost:5173
- API docs: http://localhost:8000/docs

## Local run (without Docker)

Backend:
```bash
cd /Users/upw_aszejko/Documents/Data Design/api
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

Frontend:
```bash
cd /Users/upw_aszejko/Documents/Data Design/web
npm install
npm run dev
```

Set API base if needed:
```bash
export VITE_API_BASE=http://localhost:8000
```

## API endpoints
- `GET /api/health`
- `GET /api/jobs`
- `POST /api/jobs`
- `GET /api/jobs/{job_id}`
- `GET /api/jobs/{job_id}/download`

## Beta notes
- Current bleed implementation expands page size and positions content inside trim area.
- AI-based generative bleed is not enabled yet.
- CMYK conversion is basic and intended for MVP testing only.
