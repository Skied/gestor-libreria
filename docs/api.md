# API

[← Volver al README](../README.md)

La web usa una API JSON bajo `/api`. Si hay usuario y contraseña configurados, todas las
rutas (salvo `/api/health`) piden autenticación HTTP Basic.

```bash
curl -u usuario:contraseña http://servidor:8000/api/state
```

## Datos

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/health` | Estado (sin autenticación; lo usa el healthcheck de Docker) |
| GET | `/api/state` | Colecciones, ítems, usuarios, préstamos y próximos lanzamientos |
| POST / PUT / DELETE | `/api/collections[/:id]` | Colecciones; al crear, `type` = `book`, `boardgame` o `videogame` (borrar elimina sus ítems) |
| POST / PUT / DELETE | `/api/items[/:id]` | Ítems |
| POST | `/api/items/bulk` | Alta masiva (`{items: [...]}`), usada por la importación CSV |
| POST / DELETE | `/api/patrons[/:id]` | Usuarios de préstamo (opcionales: solo se sugieren al escribir el nombre) |
| POST / PUT | `/api/loans[/:id]` | Préstamos: al crear, `{itemId, borrower, out, due}` (`borrower` = nombre en texto libre); `{returned}` o `{due}` para devolver o renovar |
| POST | `/api/series/complete` | Marca series como completas o no: `{keys: [...], complete}` |

## Copias

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/backup.zip` | Copia completa: base de datos y portadas en un ZIP |
| GET | `/api/export` | Exportación completa en JSON (sin las imágenes de las portadas) |
| POST | `/api/import` | **Sustituye todo** con un JSON exportado |
| POST | `/api/reset` | Sustituye todo por los datos de ejemplo |
| POST | `/api/wipe` | Borra todo |

## Portadas y metadatos

| Método | Ruta | Descripción |
|---|---|---|
| POST | `/api/covers` | Sube una portada: `{data: "<imagen en base64>"}`; devuelve `{cover: "/covers/…"}` |
| POST | `/api/covers/amazon` | Descarga la portada de un enlace de Amazon: `{link}` |
| POST | `/api/amazon/share` | Lee lo compartido desde Amazon: `{text}` → `{title, author, search, link, code, isbn, cover}` (`isbn` solo si el código es un ISBN; título, autor y portada de la ficha de Amazon si se puede leer) |
| GET | `/api/metadata/sources` | Fuentes de metadatos de libros y si están configuradas |
| POST | `/api/metadata/lookup` | Busca un libro: `{isbn, title, author}` |
| GET | `/api/boardgames/sources` | GameUPC y BoardGameGeek, y si están configurados |
| POST | `/api/boardgames/lookup` | Busca un juego de mesa: `{upc}`, `{search}` o `{bggId}` |
| GET | `/api/videogames/sources` | IGDB y si está configurado |
| POST | `/api/videogames/lookup` | Busca un videojuego: `{search}` (candidatos), `{igdbId}` (ficha) o `{title}` (completar) |

## Tareas en segundo plano

Cada una tiene `GET` (estado y progreso), `POST` (empezar) y `POST …/cancel` (detener).

| Ruta | Tarea |
|---|---|
| `/api/metadata/bulk` | Completar toda la librería |
| `/api/upcoming/scan` | Buscar próximos lanzamientos en Hardcover |
| `/api/series/check` | Comprobar series completas en Hardcover (sin `cancel`) |
| `/api/calibre/sync` | Revisar Calibre-Web (catálogo OPDS) |

La **tarea semanal** se configura con `GET` / `PUT /api/weekly`
(`{enabled, day, time, metadata, upcoming}`, con `day` de 0 = lunes a 6 = domingo y
`time` en `HH:MM`) y se lanza a mano con `POST /api/weekly/run`.

Para Calibre-Web, además: `POST /api/calibre/import` añade los libros elegidos,
`POST /api/calibre/ignore` los descarta y `POST /api/calibre/unignore` vuelve a proponer
los descartados.
