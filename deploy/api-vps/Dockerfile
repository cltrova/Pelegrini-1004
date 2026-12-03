FROM python:3.13-slim-bookworm@sha256:f0fa218d5b06f9b9235024fa061cde2cb141f726de52134471053d2d9b5324a3
RUN apt-get update \
    && apt-get install -y --no-install-recommends libodbc2 tdsodbc tzdata \
    && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir \
    fastapi==0.141.1 starlette==1.6.0 pyodbc==5.3.0 PyYAML==6.0.2 python-dotenv==1.2.3 uvicorn==0.41.0
ENV TZ=America/Sao_Paulo PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
RUN touch /app/.env
COPY iniciar.py /app/
COPY pacote/core /app/core
COPY pacote/views.yaml /app/views.yaml
ENTRYPOINT ["python", "/app/iniciar.py"]
