# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS viewer
WORKDIR /source
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/package.json
COPY packages/pdf/package.json packages/pdf/package.json
COPY packages/ui/package.json packages/ui/package.json
COPY frontend/package.json frontend/package.json
COPY apps/desktop/package.json apps/desktop/package.json
RUN npm ci --ignore-scripts
COPY packages packages
COPY frontend frontend
COPY scripts/copy_pdf_assets.mjs scripts/copy_pdf_assets.mjs
RUN npm run build --workspace livemitschrift-frontend

FROM python:3.14-slim-bookworm AS runtime
# Debian security fixes often land before the official image is rebuilt.
RUN apt-get update \
    && apt-get upgrade --yes --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*
# Tag or commit the image is built from; the viewer links to that source (AGPL-3.0 section 13).
ARG LIVEMITSCHRIFT_SOURCE_REVISION=
ENV LIVEMITSCHRIFT_SOURCE_REVISION=${LIVEMITSCHRIFT_SOURCE_REVISION}
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 LIVEMITSCHRIFT_BIND=0.0.0.0 LIVEMITSCHRIFT_SERVER_DIR=/data PYTHONPATH=/app/backend
WORKDIR /app
COPY LICENSE LICENSE
RUN groupadd --gid 10001 livemitschrift && useradd --uid 10001 --gid 10001 --no-create-home livemitschrift && mkdir /data && chown 10001:10001 /data
COPY backend/requirements.lock backend/requirements.lock
# The official image has no compiled standard library, but every PDF extraction starts
# a new interpreter: compiling once makes that about three times faster.
RUN pip install --no-cache-dir --require-hashes -r backend/requirements.lock \
    && python -m pip uninstall --yes pip \
    && rm -rf /usr/local/lib/python3.14/ensurepip \
    && python -m compileall -q /usr/local/lib/python3.14
COPY backend/app backend/app
COPY --from=viewer /source/frontend/dist frontend/dist
COPY --from=viewer /source/frontend/index.html /source/frontend/notebook.html frontend/
COPY frontend/icons frontend/icons
COPY --from=viewer /source/packages/core/dist packages/core/dist
COPY --from=viewer /source/packages/pdf/dist packages/pdf/dist
COPY --from=viewer /source/packages/ui/dist packages/ui/dist
USER 10001:10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3).close()"]
CMD ["python", "-m", "app.server"]
