# syntax=docker/dockerfile:1

# ---------- 1. Build the React app ----------
FROM node:26-slim AS frontend
WORKDIR /app/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

# ---------- 2. Python runtime (no build tools, non-root) ----------
FROM python:3.12-slim AS runtime
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never \
    DJANGO_SETTINGS_MODULE=config.settings.prod \
    PATH="/app/backend/.venv/bin:$PATH"
COPY --from=ghcr.io/astral-sh/uv:0.13 /uv /usr/local/bin/uv

WORKDIR /app/backend
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY backend/ ./
COPY --from=frontend /app/frontend/dist /app/frontend/dist

# Pre-compress the SPA so WhiteNoise serves .gz files without per-request work.
# Placeholder env vars only satisfy settings validation during the build; none are baked into
# the image's runtime environment.
RUN DJANGO_SECRET_KEY=build-time-placeholder-0000000000000000000000 \
    ORS_API_KEY=build-time-placeholder REDIS_URL=redis://placeholder:6379/0 \
    DJANGO_ALLOWED_HOSTS=localhost \
    python manage.py collectstatic --noinput \
 && python -m whitenoise.compress /app/frontend/dist \
 && useradd --create-home --uid 10001 app

USER app
EXPOSE 8000
# gthread workers: outbound I/O (routing/weather) runs in threads. Worst case (slow providers
# + retries) stays under ~70 s by design; the 90 s timeout is the backstop.
# The access log leaves out query strings and referrers, which carry the addresses people search.
CMD ["sh", "-c", "exec gunicorn config.wsgi:application --bind 0.0.0.0:${PORT:-8000} --worker-class gthread --workers ${WEB_CONCURRENCY:-2} --threads 4 --timeout 90 --graceful-timeout 20 --access-logfile - --access-logformat '%(m)s %(U)s %(s)s %(M)sms' --forwarded-allow-ips='*'"]
