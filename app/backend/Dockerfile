FROM python:3.12-slim

WORKDIR /srv/app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Install Python dependencies before copying application code to preserve build cache.
COPY app/backend/pyproject.toml ./
RUN pip install --no-cache-dir .

COPY app/backend/app ./app
COPY script/*.sql ./script/

RUN useradd --create-home --uid 1000 appuser && \
    chown -R appuser:appuser /srv/app

USER appuser

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
