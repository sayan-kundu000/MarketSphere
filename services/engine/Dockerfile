FROM python:3.12-slim
WORKDIR /app
COPY services/engine/pyproject.toml ./
COPY services/engine/src ./src
RUN pip install --no-cache-dir .
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --retries=3 CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health')" || exit 1
CMD ["uvicorn", "marketsphere_engine.main:app", "--host", "0.0.0.0", "--port", "8000"]
