# GLAMLI FastAPI image (also used for the model-run worker via command override).
#
# IMPORTANT: build context is the REPO ROOT (see compose.yaml) so the local
# shared packages under packages/* are reachable. Build manually with:
#   docker build -f apps/api/Dockerfile -t glamli/api:dev .
FROM python:3.12-slim

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1

RUN pip install --upgrade pip

# Install the shared local packages first (they have no path deps of their own),
# then the API. Installing packages before app code keeps layers cacheable.
COPY packages/study-events ./packages/study-events
COPY packages/contracts ./packages/contracts
RUN pip install ./packages/study-events/python ./packages/contracts/python

COPY apps/api/pyproject.toml ./apps/api/pyproject.toml
# The two glamli-* deps are already satisfied above; install the rest of the API.
RUN pip install ./apps/api

COPY apps/api/app ./apps/api/app
COPY apps/api/alembic.ini ./apps/api/alembic.ini

WORKDIR /app/apps/api

EXPOSE 8000

# Run migrations explicitly before serving (reproducibility — never auto-migrate
# inside app startup). The worker overrides this CMD with `python -m app.worker`.
CMD ["sh", "-c", "alembic upgrade head && uvicorn app.main:app --host 0.0.0.0 --port 8000"]
