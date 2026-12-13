FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    BIBLIOTECA_HOST=0.0.0.0 \
    BIBLIOTECA_PORT=8000 \
    BIBLIOTECA_DB=/data/biblioteca.db

# Usuario sin privilegios; /data guarda la base de datos SQLite.
RUN useradd --system --uid 1000 --home-dir /app biblioteca \
    && mkdir -p /app /data \
    && chown biblioteca:biblioteca /data

WORKDIR /app
COPY --chown=biblioteca:biblioteca server.py metadata.py boardgames.py videogames.py calibre_opds.py index.html app.js logica.js styles.css favicon.ico apple-touch-icon.png logo.png \
     manifest.webmanifest sw.js icon-192.png icon-512.png icon-maskable-512.png ./

USER biblioteca
VOLUME ["/data"]
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
    CMD python -c "import os,urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ['BIBLIOTECA_PORT'] + '/api/health', timeout=4)" || exit 1

CMD ["python", "server.py"]
