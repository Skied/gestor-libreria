# Biblioteca

Gestor de catálogo (libros, juegos de mesa, películas, música y videojuegos) inspirado en Libib.
Web + API en Python (solo biblioteca estándar) con los datos en **SQLite**.

## Desplegar con Docker en otro PC

### Opción A: copiar la carpeta y construir allí (recomendada)

1. Copia la carpeta del proyecto al servidor (sin `data/`):
   ```bash
   scp -r Dockerfile docker-compose.yml .dockerignore .env.example server.py index.html app.js styles.css usuario@servidor:~/biblioteca/
   ```
2. En el servidor:
   ```bash
   cd ~/biblioteca
   cp .env.example .env      # y edita usuario, contraseña y puerto
   docker compose up -d --build
   ```
3. Abre `http://IP-DEL-SERVIDOR:8000`.

### Opción B: llevar la imagen ya construida

```bash
# en este PC
docker build -t biblioteca:latest .
docker save biblioteca:latest | gzip > biblioteca.tar.gz
scp biblioteca.tar.gz docker-compose.yml .env.example usuario@servidor:~/biblioteca/

# en el servidor
cd ~/biblioteca
gunzip -c biblioteca.tar.gz | docker load
cp .env.example .env      # edita los valores
docker compose up -d      # usa la imagen cargada, no construye
```

> Si el servidor tiene otra arquitectura (p. ej. Raspberry Pi / ARM), usa la opción A
> o construye con `docker buildx build --platform linux/arm64 -t biblioteca:latest --load .`

## Configuración (`.env`)

| Variable | Descripción |
|---|---|
| `BIBLIOTECA_USER` / `BIBLIOTECA_PASSWORD` | Si se definen las dos, la web pide usuario y contraseña. Sin ellas, **cualquiera que llegue al puerto puede modificar o borrar la biblioteca**. |
| `BIBLIOTECA_PUERTO` | Puerto del servidor donde se publica la web (por defecto 8000). |

La contraseña viaja sin cifrar por HTTP. Si la web va a estar accesible desde Internet,
ponla detrás de un proxy con HTTPS (Caddy, Nginx, Traefik…).

## Datos y copias de seguridad

La base de datos vive en el volumen Docker `biblioteca-datos` (`/data/biblioteca.db` dentro del contenedor).
Sobrevive a reinicios, a `docker compose down` y a actualizaciones de la imagen
(solo se borra con `docker compose down -v`).

```bash
# copia de seguridad consistente (con el contenedor en marcha)
docker compose exec biblioteca python -c "import sqlite3; s=sqlite3.connect('/data/biblioteca.db'); d=sqlite3.connect('/data/copia.db'); s.backup(d); d.close()"
docker compose cp biblioteca:/data/copia.db ./biblioteca-$(date +%F).db
```

También puedes usar **Ajustes → Exportar JSON** en la web e importarlo en otra instalación.

### Actualizar a una versión nueva

```bash
docker compose up -d --build   # opción A
# o docker load + docker compose up -d   (opción B)
```

## Ejecutar sin Docker (desarrollo)

```bash
python3 server.py            # http://localhost:8000, datos en data/biblioteca.db
```

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/health` | Estado (sin autenticación; lo usa el healthcheck de Docker) |
| GET | `/api/state` | Colecciones, ítems, usuarios y préstamos |
| POST / PUT / DELETE | `/api/collections[/:id]` | Colecciones (borrar elimina sus ítems) |
| POST / PUT / DELETE | `/api/items[/:id]` | Ítems |
| POST | `/api/items/bulk` | Alta masiva (`{items: [...]}`), usada por la importación CSV |
| POST / DELETE | `/api/patrons[/:id]` | Usuarios |
| POST / PUT | `/api/loans[/:id]` | Préstamos (`{returned}` o `{due}` para devolver o renovar) |
| GET | `/api/export` | Exportación completa en JSON |
| POST | `/api/import` | Reemplaza todo con un JSON exportado |
| POST | `/api/reset` · `/api/wipe` | Datos de ejemplo · borrar todo |
