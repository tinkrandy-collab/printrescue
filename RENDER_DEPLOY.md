# Deploy To Render (API + Web)

## 1. Push this project to GitHub
Render deploys from a Git repo.

```bash
cd "/Users/upw_aszejko/Documents/Data Design"
git init
git add .
git commit -m "Initial deploy setup for Render"
git branch -M main
git remote add origin <YOUR_GITHUB_REPO_URL>
git push -u origin main
```

## 2. Create Blueprint on Render
1. Go to Render dashboard.
2. Click **New +** -> **Blueprint**.
3. Connect your GitHub repo.
4. Render will detect `render.yaml` and propose:
   - `print-rescue-api` (Docker web service)
   - `print-rescue-web` (Static site)

## 3. Update API URL in Web Service
In the `print-rescue-web` static site settings:
- Env var `VITE_API_BASE` must point to the actual API URL.

Example:
- `https://print-rescue-api.onrender.com`

If your API service name/domain is different, update this value and redeploy the static site.

## 4. Verify after deploy
- API health: `https://<your-api-domain>/api/health`
- App: `https://<your-web-domain>`

## Notes
- API storage is configured to `/var/data` using a Render disk (see `render.yaml`).
- This keeps jobs database and generated files persistent across restarts.
- First deployment may take longer due to Docker image build.
