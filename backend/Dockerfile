# FastAPI backend. Build from the repo root:
#   docker compose build backend
# Requires backend/pyproject.toml + uv.lock (uv sync is frozen).
# google_creds/ is baked in because services/google/google_connect.py
# reads google_creds/credentials_web.json at runtime.

FROM python:3.13-slim
# Patch OS packages so Trivy doesn't flag stale debian CVEs in the
# base image digest.
RUN apt-get update && apt-get upgrade -y && rm -rf /var/lib/apt/lists/*

COPY --from=ghcr.io/astral-sh/uv:0.9 /uv /uvx /usr/local/bin/

WORKDIR /app

# Dependencies first so source changes don't bust the layer.
COPY pyproject.toml uv.lock ./
# Same layer: install, then drop the ~200 MB uv wheel cache (the venv
# already holds everything; the cache also carries dist-info dirs
# Trivy scans).
RUN uv sync --frozen --no-install-project && rm -rf /root/.cache/uv

# Remove pip: its vendored copies of msgpack/urllib3/setuptools
# (pip/_vendor, see vendor.txt) carry CVEs Trivy flags, and the image
# never runs pip — uv installs everything and CMD runs uvicorn.
RUN python -m pip uninstall pip -y || true

COPY app ./app
COPY scripts ./scripts
COPY google_creds ./google_creds

ENV PYTHONUNBUFFERED=1
# Run from the synced venv directly (no `uv run` cache dirs needed).
ENV PATH="/app/.venv/bin:$PATH"

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
