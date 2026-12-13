.PHONY: install dev-backend dev-frontend test lint build docker

install:            ## Install backend and frontend dependencies
	cd backend && uv sync
	cd frontend && npm ci

dev-backend:        ## Django API on :8000 (reads ../.env)
	cd backend && uv run python manage.py runserver 127.0.0.1:8000

dev-frontend:       ## Vite dev server on :5173 (proxies /api to :8000)
	cd frontend && npm run dev

test:               ## All tests
	cd backend && uv run pytest
	cd frontend && npm test

lint:               ## Lint + type-check everything
	cd backend && uv run ruff check . && uv run ruff format --check . && uv run mypy domain api services integrations config
	cd frontend && npm run lint && npm run format:check && npm run typecheck

build:              ## Production frontend build
	cd frontend && npm run build

docker:             ## Build and run the production image locally (needs .env with ORS_API_KEY)
	docker compose up --build
