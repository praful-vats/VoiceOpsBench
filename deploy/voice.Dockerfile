FROM python:3.12-slim-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng libgomp1 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY live/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY live ./live
USER 10001:10001
CMD ["python", "-m", "uvicorn", "live.app:app", "--host", "0.0.0.0", "--port", "8765", "--ws", "websockets", "--ws-max-size", "1024", "--ws-max-queue", "24", "--workers", "1", "--no-access-log"]
