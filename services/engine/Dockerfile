FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt requirements-server.txt ./
RUN pip install --no-cache-dir -r requirements-server.txt
COPY engine ./engine
RUN useradd -r -u 10001 app && mkdir -p /data/lake && chown app /data/lake
USER app
EXPOSE 8000
CMD ["uvicorn", "engine.api:app", "--host", "0.0.0.0", "--port", "8000"]
