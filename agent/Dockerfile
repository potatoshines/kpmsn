FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
# main.py, vocabulary.json and, when present, catalog_vectors.npz (see .dockerignore)
COPY . .
CMD exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-8080}
