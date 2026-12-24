FROM node:22-alpine AS ui
WORKDIR /build
COPY app/ui/package.json app/ui/package-lock.json ./
RUN npm ci
COPY app/ui/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app/*.py ./
COPY --from=ui /build/dist ./ui/dist
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN useradd --system --uid 10001 --no-create-home travel \
    && mkdir -p /data && chown travel:travel /data \
    && chmod +x /usr/local/bin/docker-entrypoint.sh
ENV DB_PATH=/data/travel.db \
    STATIC_DIR=/app/ui/dist \
    PYTHONDONTWRITEBYTECODE=1 \
    GOOGLE_PLACES_API_KEY=""
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=4).status == 200 else 1)"
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000", "--loop", "asyncio", "--no-server-header"]
