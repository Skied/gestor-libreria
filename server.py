#!/usr/bin/env python3
"""Servidor de Biblioteca: sirve la web y una API REST sobre SQLite.

Solo usa la biblioteca estándar de Python (no hace falta instalar nada).

    python3 server.py                 # http://localhost:8000
    python3 server.py --port 9000 --db /ruta/biblioteca.db

Variables de entorno (útiles en Docker; los argumentos tienen prioridad):
    BIBLIOTECA_HOST, BIBLIOTECA_PORT, BIBLIOTECA_DB
    BIBLIOTECA_USER y BIBLIOTECA_PASSWORD  -> si se definen ambas, la web pide
                                              usuario y contraseña (HTTP Basic)
"""
import argparse
import base64
import hmac
import json
import os
import re
import shutil
import signal
import sqlite3
import tempfile
import threading
import time
import unicodedata
import uuid
import zipfile
from datetime import date, datetime, timedelta
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import boardgames
import calibre_opds
import metadata
import videogames

ROOT = Path(__file__).resolve().parent
STATIC_FILES = {"/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/logica.js": "logica.js", "/styles.css": "styles.css",
                "/favicon.ico": "favicon.ico", "/apple-touch-icon.png": "apple-touch-icon.png",
                "/logo.png": "logo.png", "/manifest.webmanifest": "manifest.webmanifest", "/sw.js": "sw.js",
                "/icon-192.png": "icon-192.png", "/icon-512.png": "icon-512.png",
                "/icon-maskable-512.png": "icon-maskable-512.png"}
MAX_BODY = 20 * 1024 * 1024
MAX_COLLECTIONS = 100

# Cada colección pertenece a un grupo (tipo) y sus ítems heredan ese tipo.
TYPES = {"book": "Libros", "boardgame": "Juegos de mesa", "videogame": "Videojuegos"}
DEFAULT_COLLECTIONS = {"book": "Mis libros", "boardgame": "Mis juegos de mesa", "videogame": "Mis videojuegos"}
STATUSES = {"notbegun", "inprogress", "completed", "abandoned"}
# Tipo de libro (solo libros): novela convencional, novela ligera, manga o cómic
BOOK_KINDS = {"novel", "light_novel", "manga", "comic"}
# Deseados (libros que aún no tienes): prioridad
WISH_PRIORITIES = {"", "high", "medium", "low"}

SCHEMA = """
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS collections (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
  type    TEXT NOT NULL DEFAULT 'book',
  created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS items (
  id            TEXT PRIMARY KEY,
  collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
  type          TEXT NOT NULL DEFAULT 'book',
  title         TEXT NOT NULL,
  creators      TEXT NOT NULL DEFAULT '',
  isbn          TEXT NOT NULL DEFAULT '',
  publisher     TEXT NOT NULL DEFAULT '',
  publish_date  TEXT NOT NULL DEFAULT '',
  length        TEXT NOT NULL DEFAULT '',
  description   TEXT NOT NULL DEFAULT '',
  cover         TEXT NOT NULL DEFAULT '',
  tags          TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'notbegun',
  rating        REAL NOT NULL DEFAULT 0,
  notes         TEXT NOT NULL DEFAULT '',
  copies        INTEGER NOT NULL DEFAULT 1,
  grp           TEXT NOT NULL DEFAULT '',
  added         TEXT NOT NULL,
  read_start    TEXT NOT NULL DEFAULT '',
  read_end      TEXT NOT NULL DEFAULT '',
  series_complete INTEGER NOT NULL DEFAULT 0,
  physical      INTEGER NOT NULL DEFAULT 0,
  series_order  TEXT NOT NULL DEFAULT '',
  series_key    TEXT NOT NULL DEFAULT '',
  genres        TEXT NOT NULL DEFAULT '[]',
  book_kind     TEXT NOT NULL DEFAULT '',
  owned         INTEGER NOT NULL DEFAULT 1,
  wish_priority TEXT NOT NULL DEFAULT '',
  price         TEXT NOT NULL DEFAULT '',
  release_date  TEXT NOT NULL DEFAULT '',
  read_undated  INTEGER NOT NULL DEFAULT 0,    -- 1 = leído, pero no se sabe cuándo se terminó
  past_reads    TEXT NOT NULL DEFAULT '[]',    -- lecturas anteriores a la actual: [{start, end}]
  calibre_id    TEXT NOT NULL DEFAULT ''   -- id del libro en Calibre-Web (si vino de allí)
);
-- libros de Calibre-Web que no quieres que se vuelvan a proponer
CREATE TABLE IF NOT EXISTS calibre_ignored (
  uid TEXT PRIMARY KEY
);
-- Series de libros: «completa» es un dato de la serie, no de cada libro.
-- key = nombre normalizado (sin mayúsculas, tildes ni espacios repetidos).
CREATE TABLE IF NOT EXISTS series (
  key      TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  complete INTEGER NOT NULL DEFAULT 0,
  hc_id    INTEGER NOT NULL DEFAULT 0   -- id de la serie en Hardcover (0 = sin buscar, -1 = no está)
);
-- Próximos lanzamientos encontrados en Hardcover (se sustituyen en cada búsqueda)
CREATE TABLE IF NOT EXISTS upcoming (
  id           TEXT PRIMARY KEY,
  series_key   TEXT NOT NULL,
  series_name  TEXT NOT NULL,
  hc_series    TEXT NOT NULL DEFAULT '',
  position     TEXT NOT NULL,
  title        TEXT NOT NULL,
  creators     TEXT NOT NULL DEFAULT '',
  release_date TEXT NOT NULL DEFAULT '',
  cover        TEXT NOT NULL DEFAULT '',
  description  TEXT NOT NULL DEFAULT '',
  pages        TEXT NOT NULL DEFAULT '',
  state        TEXT NOT NULL DEFAULT '',   -- soon: por salir · out: ya publicado
  found        TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_items_collection ON items(collection_id);
CREATE INDEX IF NOT EXISTS idx_items_isbn ON items(isbn);
CREATE TABLE IF NOT EXISTS patrons (
  id    TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS loans (
  id        TEXT PRIMARY KEY,
  item_id   TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  patron_id TEXT REFERENCES patrons(id) ON DELETE SET NULL,
  borrower  TEXT NOT NULL DEFAULT '',
  out       TEXT NOT NULL,
  due       TEXT NOT NULL,
  returned  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_loans_item ON loans(item_id);
CREATE INDEX IF NOT EXISTS idx_loans_patron ON loans(patron_id);
-- ajustes del servidor (p. ej. la tarea semanal), en JSON; no se exportan ni se borran
CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"""

# JSON (camelCase) <-> columna SQL
ITEM_COLS = {
    "id": "id", "collectionId": "collection_id", "type": "type", "title": "title", "creators": "creators",
    "isbn": "isbn", "publisher": "publisher", "publishDate": "publish_date", "length": "length",
    "description": "description", "cover": "cover", "tags": "tags", "status": "status", "rating": "rating",
    "notes": "notes", "copies": "copies", "group": "grp", "added": "added",
    # solo libros: fechas de lectura (de ellas sale el estado) y serie completa
    "readStart": "read_start", "readEnd": "read_end", "seriesComplete": "series_complete",
    # solo libros: read_start/read_end son la última lectura; aquí, si se terminó sin saber
    # cuándo, y las anteriores (relecturas), como lista de {start, end} con '' si no hay fecha
    "readUndated": "read_undated", "pastReads": "past_reads",
    # solo libros: 1 = físico (se puede prestar), 0 = digital (por defecto)
    "physical": "physical",
    # solo libros: posición dentro de la serie (0, 0.5, 8.5…; máx. 3 cifras)
    "seriesOrder": "series_order",
    "seriesKey": "series_key",  # calculado a partir de la serie (group)
    "genres": "genres",         # lista JSON, como las etiquetas
    "bookKind": "book_kind",    # libros: novel | light_novel | manga | comic
    # Deseados: owned = 0 → libro que quieres comprar (no cuenta en la biblioteca)
    "owned": "owned", "wishPriority": "wish_priority", "price": "price", "releaseDate": "release_date",
    "calibreId": "calibre_id",
}
# Lectura de ítems: «serie completa» sale de la tabla de series
ITEM_SELECT = ("SELECT i.*, COALESCE(s.complete, -1) AS series_live FROM items i "
               "LEFT JOIN series s ON s.key = i.series_key AND i.type = 'book'")
READING_COLS = ("read_start", "read_end", "series_complete")
# borrower: nombre escrito a mano de quien se lleva el ítem (patronId queda para préstamos antiguos)
LOAN_COLS = {"id": "id", "itemId": "item_id", "patronId": "patron_id", "borrower": "borrower", "out": "out", "due": "due", "returned": "returned"}
PATRON_COLS = {"id": "id", "name": "name", "email": "email", "phone": "phone"}
COLLECTION_COLS = {"id": "id", "name": "name", "type": "type", "created": "created"}
UPCOMING_COLS = {"id": "id", "seriesKey": "series_key", "seriesName": "series_name", "hcSeries": "hc_series",
                 "position": "position", "title": "title", "creators": "creators", "releaseDate": "release_date",
                 "cover": "cover", "description": "description", "pages": "pages", "state": "state", "found": "found"}


BACKUP_README = """Copia completa de BBV Collection: base de datos y portadas.

Para restaurarla, con el servidor parado, copia el contenido de este ZIP en la carpeta
de datos (la de biblioteca.db: /var/lib/biblioteca sin Docker, /data en el volumen de
Docker), sustituyendo biblioteca.db y la carpeta covers/, y borra biblioteca.db-wal y
biblioteca.db-shm si existen. Ver docs/datos-y-copias.md.
"""


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# ------------------------------------------------------------------ base de datos
class Database:
    def __init__(self, path):
        self.path = path
        self.covers_dir = Path(path).resolve().parent / "covers"  # portadas descargadas
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        legacy = self._needs_group_migration()
        item_cols = [r["name"] for r in self.conn.execute("PRAGMA table_info(items)")]
        loan_cols = [r["name"] for r in self.conn.execute("PRAGMA table_info(loans)")]
        had_series = bool(self.conn.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'series'").fetchone())
        self.conn.executescript(SCHEMA)
        if loan_cols and "borrower" not in loan_cols:
            self.conn.execute("ALTER TABLE loans ADD COLUMN borrower TEXT NOT NULL DEFAULT ''")
        if item_cols and "read_start" not in item_cols:
            self._migrate_reading_dates()
        if item_cols and "series_order" not in item_cols:
            self.conn.execute("ALTER TABLE items ADD COLUMN series_order TEXT NOT NULL DEFAULT ''")
        for col, ddl in (("calibre_id", "TEXT NOT NULL DEFAULT ''"), ("owned", "INTEGER NOT NULL DEFAULT 1"), ("wish_priority", "TEXT NOT NULL DEFAULT ''"),
                         ("price", "TEXT NOT NULL DEFAULT ''"), ("release_date", "TEXT NOT NULL DEFAULT ''"),
                         ("read_undated", "INTEGER NOT NULL DEFAULT 0"), ("past_reads", "TEXT NOT NULL DEFAULT '[]'")):
            if item_cols and col not in item_cols:
                self.conn.execute(f"ALTER TABLE items ADD COLUMN {col} {ddl}")
        if item_cols and "book_kind" not in item_cols:
            self.conn.execute("ALTER TABLE items ADD COLUMN book_kind TEXT NOT NULL DEFAULT ''")
            self.conn.execute("UPDATE items SET book_kind = 'novel' WHERE type = 'book'")
            print("Migración: añadido el tipo de libro (todos los libros pasan a «novela»)", flush=True)
        if item_cols and "genres" not in item_cols:
            self.conn.execute("ALTER TABLE items ADD COLUMN genres TEXT NOT NULL DEFAULT '[]'")
        if item_cols and "series_key" not in item_cols:
            self.conn.execute("ALTER TABLE items ADD COLUMN series_key TEXT NOT NULL DEFAULT ''")
        if had_series and "hc_id" not in [r["name"] for r in self.conn.execute("PRAGMA table_info(series)")]:
            self.conn.execute("ALTER TABLE series ADD COLUMN hc_id INTEGER NOT NULL DEFAULT 0")
        if item_cols and not had_series:
            with self.tx() as c:
                for r in c.execute("SELECT id, grp FROM items WHERE type = 'book'").fetchall():
                    c.execute("UPDATE items SET series_key = ? WHERE id = ?", (series_key(r["grp"]), r["id"]))
                self._rebuild_series(c)
            print("Migración: series guardadas aparte (una serie es completa si lo era alguno de sus libros)", flush=True)
        if item_cols and "physical" not in item_cols:
            self.conn.execute("ALTER TABLE items ADD COLUMN physical INTEGER NOT NULL DEFAULT 0")
            # los libros con préstamos activos son, por fuerza, físicos
            self.conn.execute("UPDATE items SET physical = 1 WHERE id IN (SELECT item_id FROM loans WHERE returned = '')")
            print("Migración: añadido el campo físico/digital (los libros pasan a digital salvo los prestados)", flush=True)
        if (self.conn.execute("PRAGMA user_version").fetchone()[0] or 0) < 1:
            # «Serie completa» pasa a tener tres estados: 1 completa, 0 incompleta y -1 desconocido.
            # Hasta ahora 0 era también «sin datos», así que las incompletas pasan a desconocidas.
            if had_series or item_cols:
                with self.tx() as c:
                    c.execute("UPDATE series SET complete = -1 WHERE complete = 0")
                    c.execute("UPDATE items SET series_complete = -1 WHERE series_complete = 0")
                print("Migración: las series sin marcar como completas pasan a «desconocido»", flush=True)
            self.conn.execute("PRAGMA user_version = 1")
        if legacy:
            self._migrate_to_groups()
        elif not self.conn.execute("SELECT 1 FROM collections LIMIT 1").fetchone():
            with self.tx():
                self._seed()
        with self.tx() as c:
            self._ensure_defaults(c)

    # -------------------------------------------------------------- migración
    def _needs_group_migration(self):
        cols = [r["name"] for r in self.conn.execute("PRAGMA table_info(collections)")]
        return bool(cols) and "type" not in cols

    def _migrate_to_groups(self):
        """Bases de datos anteriores: las colecciones no tenían tipo y había
        películas y música. Guarda una copia JSON y reorganiza por grupos."""
        backup = Path(self.path).with_name(f"biblioteca-antes-de-grupos-{date.today().isoformat()}.json")
        q = lambda sql, cols: [self.row_to(r, cols) for r in self.conn.execute(sql)]
        state = {  # mismo formato que «Exportar JSON»: se puede importar desde Ajustes
            "collections": q("SELECT * FROM collections", {"id": "id", "name": "name", "created": "created"}),
            "items": q("SELECT * FROM items", ITEM_COLS),
            "patrons": q("SELECT * FROM patrons", PATRON_COLS),
            "loans": q("SELECT * FROM loans", LOAN_COLS),
        }
        backup.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"Migración a grupos: copia de seguridad en {backup}", flush=True)
        self.conn.execute("ALTER TABLE collections ADD COLUMN type TEXT NOT NULL DEFAULT 'book'")
        with self.tx() as c:
            self._normalize_groups(c, keep_collection_type=False)

    def _migrate_reading_dates(self):
        """Añade las fechas de lectura. El estado de los libros pasa a salir de
        ellas: a los leídos / en curso se les pone la fecha de alta."""
        defaults = {"read_start": "TEXT NOT NULL DEFAULT ''", "read_end": "TEXT NOT NULL DEFAULT ''",
                    "series_complete": "INTEGER NOT NULL DEFAULT 0"}
        for col in READING_COLS:
            self.conn.execute(f"ALTER TABLE items ADD COLUMN {col} {defaults[col]}")
        with self.tx() as c:
            c.execute("UPDATE items SET read_start = added, read_end = added WHERE type = 'book' AND status = 'completed'")
            c.execute("UPDATE items SET read_start = added WHERE type = 'book' AND status = 'inprogress'")
        print("Migración: añadidas las fechas de lectura de los libros", flush=True)

    def _normalize_groups(self, c, keep_collection_type=True):
        """Elimina ítems de tipos que ya no existen y garantiza que cada
        colección solo contiene ítems de su tipo (separando las mezcladas)."""
        marks = ",".join("?" * len(TYPES))
        n = c.execute(f"DELETE FROM items WHERE type NOT IN ({marks})", list(TYPES)).rowcount
        if n:
            print(f"Eliminados {n} ítems de tipos que ya no se usan (películas, música…)", flush=True)
        for col in c.execute("SELECT id, name, type FROM collections").fetchall():
            counts = c.execute("SELECT type, COUNT(*) FROM items WHERE collection_id = ? GROUP BY type ORDER BY COUNT(*) DESC",
                               (col["id"],)).fetchall()
            ctype = col["type"] if keep_collection_type and col["type"] in TYPES else (counts[0][0] if counts else "book")
            c.execute("UPDATE collections SET type = ? WHERE id = ?", (ctype, col["id"]))
            for t, _ in counts:
                if t == ctype:
                    continue
                nid = new_id()
                c.execute("INSERT INTO collections (id, name, type, created) VALUES (?, ?, ?, datetime('now'))",
                          (nid, f"{col['name']} ({TYPES[t]})"[:80], t))
                c.execute("UPDATE items SET collection_id = ? WHERE collection_id = ? AND type = ?", (nid, col["id"], t))

    def _ensure_defaults(self, c):
        for t, name in DEFAULT_COLLECTIONS.items():
            if not c.execute("SELECT 1 FROM collections WHERE type = ?", (t,)).fetchone():
                c.execute("INSERT INTO collections (id, name, type, created) VALUES (?, ?, ?, datetime('now'))", (new_id(), name, t))

    def tx(self):
        db = self

        class _Tx:
            def __enter__(self):
                db.lock.acquire()
                db.conn.execute("BEGIN IMMEDIATE")
                return db.conn

            def __exit__(self, exc_type, *_):
                try:
                    db.conn.execute("ROLLBACK" if exc_type else "COMMIT")
                finally:
                    db.lock.release()

        return _Tx()

    def read(self, sql, params=()):
        with self.lock:
            return self.conn.execute(sql, params).fetchall()

    # -------------------------------------------------------------- serialización
    @staticmethod
    def row_to(row, cols):
        out = {k: row[c] for k, c in cols.items()}
        for k in ("tags", "genres", "pastReads"):
            if k in out:
                out[k] = json.loads(out[k] or "[]")
        if "series_live" in row.keys():
            out["seriesComplete"] = row["series_live"]
        if "seriesComplete" in out:   # 1 completa, 0 incompleta, -1 desconocido (None)
            v = out["seriesComplete"]
            out["seriesComplete"] = None if v is None or v < 0 else bool(v)
        for k in ("physical", "owned", "readUndated"):
            if k in out:
                out[k] = bool(out[k])
        if out.get("patronId") is None and "patronId" in out:
            out["patronId"] = ""
        return out

    def state(self):
        return {
            "collections": [self.row_to(r, COLLECTION_COLS) for r in self.read("SELECT * FROM collections ORDER BY created, rowid")],
            "items": [self.row_to(r, ITEM_COLS) for r in self.read(ITEM_SELECT + " ORDER BY i.added DESC, i.rowid DESC")],
            "patrons": [self.row_to(r, PATRON_COLS) for r in self.read("SELECT * FROM patrons ORDER BY name COLLATE NOCASE")],
            "loans": [self.row_to(r, LOAN_COLS) for r in self.read("SELECT * FROM loans ORDER BY rowid")],
            "upcoming": [self.row_to(r, UPCOMING_COLS) for r in self.read("SELECT * FROM upcoming ORDER BY release_date, series_name, CAST(position AS REAL)")],
        }

    def health(self):
        self.read("SELECT 1")
        return {"status": "ok"}

    def summary(self):
        """Libros de la biblioteca por estado, sin los deseados (para la tarjeta de Homepage)."""
        n = {r["status"]: r["n"] for r in self.read(
            "SELECT status, COUNT(*) AS n FROM items WHERE type = 'book' AND owned = 1 GROUP BY status")}
        return {s: n.get(s, 0) for s in ("notbegun", "inprogress", "completed", "abandoned")}

    def get_item(self, id_):
        rows = self.read(ITEM_SELECT + " WHERE i.id = ?", (id_,))
        if not rows:
            raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")
        return self.row_to(rows[0], ITEM_COLS)

    def get(self, table, cols, id_):
        rows = self.read(f"SELECT * FROM {table} WHERE id = ?", (id_,))
        if not rows:
            raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")
        return self.row_to(rows[0], cols)

    # -------------------------------------------------------------- validación
    @staticmethod
    def clean_item(data, existing=None):
        it = dict(existing or {})
        for k in ITEM_COLS:
            if k in data and k != "id":
                it[k] = data[k]
        it.setdefault("type", "book")
        it.setdefault("status", "notbegun")
        it.setdefault("added", date.today().isoformat())
        title = str(it.get("title") or "").strip()
        if not title:
            raise ApiError(HTTPStatus.BAD_REQUEST, "El título es obligatorio")
        if it["type"] not in TYPES:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Tipo de ítem no válido")
        if it["status"] not in STATUSES:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Estado no válido")
        tags = it.get("tags") or []
        if isinstance(tags, str):
            tags = tags.split(",")
        genres = it.get("genres") or []
        if isinstance(genres, str):
            genres = genres.split(",")
        try:
            rating = round(min(5.0, max(0.0, float(it.get("rating") or 0))) * 2) / 2
            copies = max(1, int(it.get("copies") or 1))
        except (TypeError, ValueError):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Valoración o copias no válidas")
        text = lambda k, n=500: str(it.get(k) or "").strip()[:n]
        status, read_start, read_end, series_complete, physical, series_order = it["status"], "", "", 0, 0, ""
        book_kind, read_undated, past_reads = "", 0, []
        owned, wish_priority, price, release_date = 1, "", "", ""
        if it["type"] == "book":
            # Libros: solo se guarda «abandonado»; el resto sale de las fechas de lectura.
            read_start, read_end, read_undated, past_reads = clean_readings(it, status == "abandoned")
            if status != "abandoned":
                status = "completed" if read_end or read_undated else "inprogress" if read_start else "notbegun"
            series_complete = series_state(it.get("seriesComplete"))
            physical = 1 if truthy(it.get("physical")) else 0
            book_kind = it.get("bookKind") or "novel"
            if book_kind not in BOOK_KINDS:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Tipo de libro no válido")
            owned = 0 if "owned" in it and not truthy(it.get("owned")) else 1
            wish_priority = str(it.get("wishPriority") or "")
            if wish_priority not in WISH_PRIORITIES:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Prioridad no válida")
            price = clean_price(it.get("price"))
            release_date = opt_date(it.get("releaseDate"))
            # sin serie no tiene sentido una posición en ella
            series_order = clean_series_order(it.get("seriesOrder")) if text("group") else ""
        return {
            "collectionId": str(it.get("collectionId") or ""),
            "type": it["type"], "title": title[:500], "creators": text("creators"), "isbn": text("isbn", 40),
            "publisher": text("publisher"), "publishDate": text("publishDate", 40), "length": text("length", 40),
            "description": text("description", 5000), "cover": text("cover", 2000),
            "tags": json.dumps([str(t).strip()[:80] for t in tags if str(t).strip()], ensure_ascii=False),
            "status": status, "rating": rating, "notes": text("notes", 5000), "copies": copies,
            "group": text("group"), "added": text("added", 40) or date.today().isoformat(),
            "readStart": read_start, "readEnd": read_end, "seriesComplete": series_complete,
            "readUndated": read_undated, "pastReads": json.dumps(past_reads),
            "physical": physical, "seriesOrder": series_order, "bookKind": book_kind,
            "owned": owned, "wishPriority": wish_priority, "price": price, "releaseDate": release_date,
            "calibreId": text("calibreId", 200),
            "seriesKey": series_key(text("group")) if it["type"] == "book" else "",
            "genres": json.dumps(metadata._uniq([str(g)[:60] for g in genres], limit=15), ensure_ascii=False),
        }

    @staticmethod
    def _sync_series(conn, it, explicit):
        """«Serie completa» se guarda en la tabla de series. Si el libro lo indica,
        cambia para toda la serie; si no (alta sin ese dato), el libro toma el de
        la serie, y una serie nueva empieza como «desconocido» (-1)."""
        key = it.get("seriesKey")
        if it["type"] != "book" or not key:
            return
        if explicit:
            conn.execute("INSERT INTO series (key, name, complete) VALUES (?, ?, ?) "
                         "ON CONFLICT(key) DO UPDATE SET complete = excluded.complete",
                         (key, it["group"], it["seriesComplete"]))
            # copia en cada libro (solo para exportaciones y migraciones)
            conn.execute("UPDATE items SET series_complete = ? WHERE series_key = ?", (it["seriesComplete"], key))
        else:
            conn.execute("INSERT OR IGNORE INTO series (key, name, complete) VALUES (?, ?, -1)", (key, it["group"]))
            conn.execute("UPDATE items SET series_complete = (SELECT complete FROM series WHERE key = ?) WHERE id = ?", (key, it["id"]))

    @staticmethod
    def _rebuild_series(c):
        """Reconstruye las series a partir de los libros: completa si lo es alguno."""
        c.execute("DELETE FROM series")
        c.execute("INSERT INTO series (key, name, complete) SELECT series_key, MIN(grp), MAX(series_complete) "
                  "FROM items WHERE type = 'book' AND series_key != '' GROUP BY series_key")
        c.execute("UPDATE items SET series_complete = COALESCE((SELECT complete FROM series WHERE key = items.series_key), -1) WHERE type = 'book'")

    @staticmethod
    def _collection_type(conn, collection_id):
        row = conn.execute("SELECT type FROM collections WHERE id = ?", (collection_id,)).fetchone()
        if not row:
            raise ApiError(HTTPStatus.BAD_REQUEST, "La colección no existe")
        return row[0]

    def _insert_item(self, conn, data, id_=None, inherit_type=True):
        if inherit_type:  # el tipo lo marca la colección
            data = {**data, "type": self._collection_type(conn, str(data.get("collectionId") or ""))}
            if data["type"] == "book":  # (al restaurar una copia no se toca nada)
                data["creators"] = self._own_authors(conn, data.get("creators"))
        it = self.clean_item(data)
        self._collection_type(conn, it["collectionId"])
        it["id"] = id_ or new_id()
        cols = list(ITEM_COLS)
        conn.execute(
            f"INSERT INTO items ({', '.join(ITEM_COLS[c] for c in cols)}) VALUES ({', '.join('?' * len(cols))})",
            [it[c] for c in cols],
        )
        self._sync_series(conn, it, "seriesComplete" in data)
        self._link_series(conn, it, data)
        return it["id"]

    # -------------------------------------------------------------- colecciones
    def create_collection(self, data):
        name = str(data.get("name") or "").strip()[:80]
        type_ = data.get("type")
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "El nombre es obligatorio")
        if type_ not in TYPES:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Tipo de colección no válido")
        with self.tx() as c:
            if c.execute("SELECT COUNT(*) FROM collections").fetchone()[0] >= MAX_COLLECTIONS:
                raise ApiError(HTTPStatus.CONFLICT, f"Límite de {MAX_COLLECTIONS} colecciones")
            id_ = new_id()
            c.execute("INSERT INTO collections (id, name, type, created) VALUES (?, ?, ?, datetime('now'))", (id_, name, type_))
        return self.get("collections", COLLECTION_COLS, id_)

    def update_collection(self, id_, data):
        name = str(data.get("name") or "").strip()[:80]
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "El nombre es obligatorio")
        with self.tx() as c:
            if not c.execute("UPDATE collections SET name = ? WHERE id = ?", (name, id_)).rowcount:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")
        return self.get("collections", COLLECTION_COLS, id_)

    def delete_collection(self, id_):
        with self.tx() as c:
            row = c.execute("SELECT type FROM collections WHERE id = ?", (id_,)).fetchone()
            if not row:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")
            if c.execute("SELECT COUNT(*) FROM collections WHERE type = ?", (row[0],)).fetchone()[0] <= 1:
                raise ApiError(HTTPStatus.CONFLICT, "No se puede eliminar la única colección del grupo")
            c.execute("DELETE FROM collections WHERE id = ?", (id_,))

    # -------------------------------------------------------------- ítems
    @staticmethod
    def _own_authors(conn, creators):
        """Autores de un libro que entra, escritos como ya los tienes si solo cambian mayúsculas,
        tildes, puntos o espacios. Si tienes varias formas, la más usada (y no la que va en
        mayúsculas). Los nombres nuevos se quedan como vienen."""
        names = [n.strip() for n in str(creators or "").split(",") if n.strip()]
        wanted = {author_key(n) for n in names} - {""}
        if not wanted:
            return creators
        forms = {}
        for (c,) in conn.execute("SELECT creators FROM items WHERE type = 'book'"):
            for n in filter(None, map(str.strip, c.split(","))):
                k = author_key(n)
                if k in wanted:
                    forms.setdefault(k, {}).setdefault(n, 0)
                    forms[k][n] += 1
        out = {}
        for n in names:
            k = author_key(n)
            own = {f: t for f, t in forms.get(k, {}).items() if not f.isupper() or n.isupper()}
            out.setdefault(k or n, max(own, key=lambda f: (not f.isupper(), own[f])) if own else n)
        return ", ".join(out.values())

    def localize_metadata(self, res):
        """Lo encontrado al buscar metadatos, con tus nombres de autores y de series."""
        if res["data"].get("creators"):
            with self.lock:
                res["data"]["creators"] = self._own_authors(self.conn, res["data"]["creators"])
        return self.localize_series(res)

    def localize_series(self, res):
        """Resultado de la búsqueda de metadatos: si la serie de Hardcover es una de las
        tuyas (mismo id o mismo nombre), se usa tu nombre y el libro heredará su «completa».
        Si es una serie nueva, se marca completa solo si Hardcover lo dice."""
        d, origin = res["data"], res["from"]
        hc_id, done = int(d.pop("hcSeriesId", 0) or 0), d.pop("seriesDone", None)
        origin.pop("hcSeriesId", None), origin.pop("seriesDone", None)
        if not d.get("group"):
            return res
        rows = self.read("SELECT key, name FROM series WHERE hc_id = ? LIMIT 1", (hc_id,)) if hc_id else []
        rows = rows or self.read("SELECT key, name FROM series WHERE key = ? LIMIT 1", (series_key(d["group"]),))
        if rows:
            if rows[0]["name"] != d["group"]:
                origin["group"] = f"{origin.get('group', '')} → tu serie «{rows[0]['name']}»"
            d["group"] = rows[0]["name"]
        elif done is not None:
            d["seriesComplete"] = bool(done)
            origin["seriesComplete"] = origin.get("group", "")
        if hc_id:
            d["hcSeriesId"] = hc_id  # al guardar el libro se recuerda la relación
        return res

    def _link_series(self, conn, it, data):
        """Recuerda a qué serie de Hardcover corresponde la serie del libro."""
        hc_id = int(data.get("hcSeriesId") or 0)
        if hc_id > 0 and it.get("seriesKey"):
            conn.execute("UPDATE series SET hc_id = ? WHERE key = ? AND hc_id <= 0", (hc_id, it["seriesKey"]))

    def set_series_complete(self, data):
        keys, complete = data.get("keys") or [], series_state(data.get("complete"))
        if not isinstance(keys, list) or not keys:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Se esperaba una lista de series")
        with self.tx() as c:
            for k in keys:
                c.execute("UPDATE series SET complete = ? WHERE key = ?", (complete, str(k)))
                c.execute("UPDATE items SET series_complete = ? WHERE series_key = ?", (complete, str(k)))
        return {"updated": len(keys)}

    def upload_cover(self, data):
        """Portada subida desde el navegador (data URL o base64)."""
        raw = str(data.get("data") or "")
        raw = raw.split(",", 1)[1] if raw.startswith("data:") else raw
        try:
            body = base64.b64decode(raw, validate=True)
        except (ValueError, TypeError):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Imagen no válida")
        try:
            return {"cover": metadata.store_cover_bytes(body, self.covers_dir)}
        except metadata.SourceError as e:
            raise ApiError(HTTPStatus.BAD_REQUEST, str(e)[:1].upper() + str(e)[1:])

    def amazon_cover(self, data):
        """Portada desde un enlace de Amazon (o su código ASIN / ISBN-10): se guarda en el servidor."""
        try:
            code = metadata.amazon_code(data.get("link"))
            url = metadata.amazon_cover(code)
            if not url:
                raise ApiError(HTTPStatus.NOT_FOUND, f"Amazon no tiene portada para ese producto ({code})")
            return {"cover": metadata.store_cover(url, self.covers_dir), "code": code}
        except metadata.SourceError as e:
            raise ApiError(HTTPStatus.BAD_REQUEST, str(e)[:1].upper() + str(e)[1:])

    def amazon_share(self, data):
        """Lo compartido desde Amazon: código, título, autor, ISBN (libros en papel) y la
        portada guardada en el servidor. El título, el autor y la portada salen de la vista
        previa de la ficha (metadata.amazon_page); si no se puede leer, del texto compartido."""
        print(f"Amazon compartido: {str(data.get('text'))[:300]!r}", flush=True)   # para revisar formatos nuevos
        info = metadata.parse_amazon_share(data.get("text"))
        if not info["link"]:
            raise ApiError(HTTPStatus.BAD_REQUEST, "No hay ningún enlace de Amazon en el texto")
        try:
            code, full = metadata.amazon_resolve(info["link"])
        except metadata.SourceError as e:
            raise ApiError(HTTPStatus.BAD_REQUEST, str(e)[:1].upper() + str(e)[1:])
        if not info["title"] and full:          # solo el enlace corto: el nombre puede ir en el largo
            info.update({k: v for k, v in metadata.parse_amazon_share(full).items() if k != "link" and v})
        try:
            page = metadata.amazon_page(code, full or info["link"])
        except metadata.SourceError:
            page = {}
        if page.get("title"):                   # el de la ficha es el completo y sin recortar
            info.update(title=page["title"], search=metadata.search_title(page["title"]))
        if page.get("author"):
            info["author"] = page["author"]
        cover = ""
        for url in (page.get("image"), None):
            try:
                url = url or metadata.amazon_cover(code)
                cover = metadata.store_cover(url, self.covers_dir) if url else ""
            except metadata.SourceError:
                pass                            # sin portada sigue valiendo lo demás
            if cover:
                break
        return {**info, "code": code, "isbn": metadata.isbn13_of(code), "cover": cover}

    def _localize_cover(self, data):
        """Si la portada es una URL externa, se descarga y se guarda en el servidor.
        Si no se puede, se deja la URL tal cual."""
        url = str(data.get("cover") or "")
        if re.match(r"^https?://", url, re.I):
            try:
                return {**data, "cover": metadata.store_cover(url, self.covers_dir)}
            except metadata.SourceError as e:
                print(f"Portada no guardada ({url[:80]}): {e}", flush=True)
        return data

    def create_item(self, data):
        data = self._localize_cover(data)
        with self.tx() as c:
            id_ = self._insert_item(c, data)
        return self.get_item(id_)

    def create_items_bulk(self, data):
        items = data.get("items")
        if not isinstance(items, list) or not items:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Se esperaba una lista de ítems")
        with self.tx() as c:
            ids = [self._insert_item(c, it) for it in items]
        marks = ",".join("?" * len(ids))
        rows = self.read(ITEM_SELECT + f" WHERE i.id IN ({marks})", ids)
        by_id = {r["id"]: self.row_to(r, ITEM_COLS) for r in rows}
        return {"items": [by_id[i] for i in ids]}

    def update_item(self, id_, data):
        data = self._localize_cover(data)
        existing = self.get_item(id_)
        with self.tx() as c:
            target = str(data.get("collectionId") or existing["collectionId"])
            ctype = self._collection_type(c, target)
            if ctype != existing["type"]:
                raise ApiError(HTTPStatus.BAD_REQUEST, "La colección es de otro grupo")
            it = self.clean_item({**data, "type": ctype}, existing)
            if ctype == "book" and not it["physical"] and \
                    c.execute("SELECT 1 FROM loans WHERE item_id = ? AND returned = ''", (id_,)).fetchone():
                raise ApiError(HTTPStatus.CONFLICT, "Está prestado: regístralo como devuelto antes de marcarlo como digital")
            cols = [k for k in ITEM_COLS if k != "id"]
            c.execute(
                f"UPDATE items SET {', '.join(ITEM_COLS[k] + ' = ?' for k in cols)} WHERE id = ?",
                [it[k] for k in cols] + [id_],
            )
            self._sync_series(c, {**it, "id": id_}, "seriesComplete" in data)
            self._link_series(c, it, data)
        return self.get_item(id_)

    def mark_read_undated(self, data):
        """Marca de golpe libros pendientes como «leídos, sin fecha». Con `undo`, los devuelve a
        pendientes. Los que ya no estén en el estado de partida se dejan como están."""
        ids = data.get("ids")
        if not isinstance(ids, list) or not ids:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Se esperaba una lista de libros")
        where, new = (("status = 'completed' AND read_undated = 1 AND read_start = '' AND past_reads = '[]'", ("notbegun", 0))
                      if truthy(data.get("undo")) else ("status = 'notbegun'", ("completed", 1)))
        with self.tx() as c:
            done = [i for i in map(str, ids)
                    if c.execute(f"UPDATE items SET status = ?, read_undated = ? WHERE id = ? AND type = 'book' AND owned = 1 AND {where}",
                                 (*new, i)).rowcount]
        return {"items": [self.get_item(i) for i in done]}

    def delete_item(self, id_):
        with self.tx() as c:
            if not c.execute("DELETE FROM items WHERE id = ?", (id_,)).rowcount:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")

    # -------------------------------------------------------------- usuarios
    def create_patron(self, data):
        name = str(data.get("name") or "").strip()[:120]
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "El nombre es obligatorio")
        id_ = new_id()
        with self.tx() as c:
            c.execute("INSERT INTO patrons (id, name, email, phone) VALUES (?, ?, ?, ?)",
                      (id_, name, str(data.get("email") or "").strip()[:200], str(data.get("phone") or "").strip()[:60]))
        return self.get("patrons", PATRON_COLS, id_)

    def delete_patron(self, id_):
        with self.tx() as c:
            if c.execute("SELECT 1 FROM loans WHERE patron_id = ? AND returned = ''", (id_,)).fetchone():
                raise ApiError(HTTPStatus.CONFLICT, "El usuario tiene préstamos activos")
            if not c.execute("DELETE FROM patrons WHERE id = ?", (id_,)).rowcount:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")

    # -------------------------------------------------------------- préstamos
    def create_loan(self, data):
        item_id, patron_id = str(data.get("itemId") or ""), str(data.get("patronId") or "") or None
        borrower = " ".join(str(data.get("borrower") or "").split())[:120]
        if not borrower and not patron_id:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Indica a quién se presta")
        out, due = valid_date(data.get("out")), valid_date(data.get("due"))
        if due < out:
            raise ApiError(HTTPStatus.BAD_REQUEST, "La devolución no puede ser anterior al préstamo")
        id_ = new_id()
        with self.tx() as c:
            row = c.execute("SELECT type, physical, owned FROM items WHERE id = ?", (item_id,)).fetchone()
            if not row:
                raise ApiError(HTTPStatus.BAD_REQUEST, "El ítem no existe")
            if row["type"] == "book" and not row["owned"]:
                raise ApiError(HTTPStatus.CONFLICT, "Es un libro deseado: aún no lo tienes")
            if row["type"] == "book" and not row["physical"]:
                raise ApiError(HTTPStatus.CONFLICT, "Solo se pueden prestar libros físicos")
            if patron_id and not c.execute("SELECT 1 FROM patrons WHERE id = ?", (patron_id,)).fetchone():
                raise ApiError(HTTPStatus.BAD_REQUEST, "El usuario no existe")
            if c.execute("SELECT 1 FROM loans WHERE item_id = ? AND returned = ''", (item_id,)).fetchone():
                raise ApiError(HTTPStatus.CONFLICT, "El ítem ya está prestado")
            c.execute("INSERT INTO loans (id, item_id, patron_id, borrower, out, due) VALUES (?, ?, ?, ?, ?, ?)",
                      (id_, item_id, patron_id, borrower, out, due))
        return self.get("loans", LOAN_COLS, id_)

    def update_loan(self, id_, data):
        sets, params = [], []
        if "due" in data:
            sets.append("due = ?"); params.append(valid_date(data["due"]))
        if "returned" in data:
            sets.append("returned = ?"); params.append(valid_date(data["returned"]) if data["returned"] else "")
        if not sets:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Nada que actualizar")
        with self.tx() as c:
            if not c.execute(f"UPDATE loans SET {', '.join(sets)} WHERE id = ?", params + [id_]).rowcount:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")
        return self.get("loans", LOAN_COLS, id_)

    # -------------------------------------------------------------- ajustes
    def setting(self, key, default=None):
        rows = self.read("SELECT value FROM settings WHERE key = ?", (key,))
        try:
            return json.loads(rows[0]["value"]) if rows else default
        except ValueError:
            return default

    def set_setting(self, key, value):
        with self.tx() as c:
            c.execute("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                      (key, json.dumps(value, ensure_ascii=False)))

    # -------------------------------------------------------------- copia completa
    def backup_zip(self, dest):
        """Escribe en `dest` (ruta o archivo abierto en binario) un ZIP con la base de
        datos (copia en caliente, coherente) y todas las portadas guardadas."""
        with tempfile.TemporaryDirectory() as tmp:
            copy = Path(tmp) / "biblioteca.db"
            out = sqlite3.connect(copy)
            try:
                with self.lock:
                    self.conn.backup(out)
            finally:
                out.close()
            with zipfile.ZipFile(dest, "w") as z:
                z.write(copy, "biblioteca.db", compress_type=zipfile.ZIP_DEFLATED)
                if self.covers_dir.is_dir():
                    for f in sorted(self.covers_dir.iterdir()):
                        if metadata.COVER_RE.match(f.name):   # las imágenes ya van comprimidas
                            z.write(f, "covers/" + f.name, compress_type=zipfile.ZIP_STORED)
                z.writestr("LEEME.txt", BACKUP_README, compress_type=zipfile.ZIP_DEFLATED)

    # -------------------------------------------------------------- import / reset
    def _wipe(self, c):
        for t in ("loans", "items", "patrons", "collections", "series", "upcoming", "calibre_ignored"):
            c.execute(f"DELETE FROM {t}")

    def import_all(self, data):
        if not isinstance(data.get("collections"), list) or not isinstance(data.get("items"), list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Archivo no válido: faltan colecciones o ítems")
        with self.tx() as c:
            self._wipe(c)
            for col in data["collections"][:MAX_COLLECTIONS]:
                name = str(col.get("name") or "").strip()[:80] or "Sin nombre"
                ctype = col.get("type") if col.get("type") in TYPES else "book"
                c.execute("INSERT INTO collections (id, name, type, created) VALUES (?, ?, ?, datetime('now'))",
                          (str(col.get("id") or new_id()), name, ctype))
            for it in data["items"]:
                if it.get("type", "book") not in TYPES:
                    continue  # películas, música… ya no se usan
                if it.get("type", "book") == "book" and "readStart" not in it:
                    # copia anterior a las fechas de lectura: conservar el estado
                    day = opt_date(it.get("added"), strict=False) or date.today().isoformat()
                    st = it.get("status")
                    it = {**it, "readStart": day if st in ("completed", "inprogress") else "",
                          "readEnd": day if st == "completed" else ""}
                self._insert_item(c, it, str(it.get("id") or "") or None, inherit_type=False)
            for p in data.get("patrons") or []:
                c.execute("INSERT INTO patrons (id, name, email, phone) VALUES (?, ?, ?, ?)",
                          (str(p.get("id") or new_id()), str(p.get("name") or "Sin nombre"), str(p.get("email") or ""), str(p.get("phone") or "")))
            for l in data.get("loans") or []:
                if c.execute("SELECT 1 FROM items WHERE id = ?", (l.get("itemId"),)).fetchone():
                    patron = l.get("patronId") if c.execute("SELECT 1 FROM patrons WHERE id = ?", (l.get("patronId"),)).fetchone() else None
                    c.execute("INSERT INTO loans (id, item_id, patron_id, borrower, out, due, returned) VALUES (?, ?, ?, ?, ?, ?, ?)",
                              (str(l.get("id") or new_id()), l["itemId"], patron, str(l.get("borrower") or "")[:120],
                               str(l.get("out") or ""), str(l.get("due") or ""), str(l.get("returned") or "")))
            # copias antiguas sin tipo en las colecciones: se reparte por tipo de ítem
            self._normalize_groups(c, keep_collection_type=any(col.get("type") in TYPES for col in data["collections"]))
            self._rebuild_series(c)
            self._ensure_defaults(c)

    def reset(self):
        with self.tx() as c:
            self._wipe(c)
            self._seed()

    def wipe(self):
        with self.tx() as c:
            self._wipe(c)
            self._ensure_defaults(c)

    def _seed(self):
        c = self.conn
        ids = {}
        for i, (t, name) in enumerate(DEFAULT_COLLECTIONS.items()):
            ids[t] = new_id()
            c.execute(f"INSERT INTO collections (id, name, type, created) VALUES (?, ?, ?, datetime('now', '+{i} second'))", (ids[t], name, t))
        books = [
            dict(title="Cien años de soledad", physical=True, creators="Gabriel García Márquez", isbn="9780307474728", publisher="Vintage Español", publishDate="1967", length="432", tags=["novela", "realismo mágico"], readStart="2025-01-10", readEnd="2025-02-03", rating=5, description="La historia de la familia Buendía a lo largo de siete generaciones en el pueblo ficticio de Macondo."),
            dict(title="Don Quijote de la Mancha", physical=True, creators="Miguel de Cervantes", isbn="9788420412146", publisher="Alfaguara", publishDate="1605", length="1376", tags=["clásico", "novela"], readStart="2026-10-01", rating=4.5),
            dict(title="Dune", physical=True, creators="Frank Herbert", isbn="9780441172719", publisher="Ace", publishDate="1965", length="896", tags=["ciencia ficción"], readStart="2025-06-02", readEnd="2025-07-15", rating=4.5, group="Dune"),
            dict(title="El mesías de Dune", creators="Frank Herbert", isbn="9780593098233", publisher="Ace", publishDate="1969", length="336", tags=["ciencia ficción"], group="Dune"),
            dict(title="Sapiens", creators="Yuval Noah Harari", isbn="9780062316097", publisher="Harper", publishDate="2015", length="464", tags=["ensayo", "historia"]),
            dict(title="El nombre del viento", creators="Patrick Rothfuss", isbn="9788401352836", publisher="Plaza & Janés", publishDate="2007", length="880", tags=["fantasía"], readStart="2024-08-20", status="abandoned", rating=3, group="Crónica del asesino de reyes"),
            dict(title="El temor de un hombre sabio", creators="Patrick Rothfuss", isbn="9788401339639", publisher="Plaza & Janés", publishDate="2011", length="1200", tags=["fantasía"], group="Crónica del asesino de reyes"),
            dict(title="El hobbit", physical=True, creators="J. R. R. Tolkien", isbn="9788445073728", publisher="Minotauro", publishDate="1937", length="320", tags=["fantasía"], readStart="2023-03-01", readEnd="2023-03-20", rating=4.5, group="El hobbit / El Señor de los Anillos", seriesComplete=True),
            dict(title="El Señor de los Anillos", physical=True, creators="J. R. R. Tolkien", isbn="9788445073735", publisher="Minotauro", publishDate="1954", length="1392", tags=["fantasía"], readStart="2023-04-01", readEnd="2023-07-30", rating=5, group="El hobbit / El Señor de los Anillos", seriesComplete=True),
            dict(title="1984", physical=True, creators="George Orwell", isbn="9780451524935", publisher="Signet Classics", publishDate="1949", length="328", tags=["distopía", "clásico"], readStart="2026-09-01", readEnd="2026-09-12", rating=5),
        ]
        others = [
            dict(type="boardgame", title="Catan", creators="Klaus Teuber", publishDate="1995", length="90", tags=["estrategia"], status="completed", rating=4),
            dict(type="boardgame", title="Carcassonne", creators="Klaus-Jürgen Wrede", publishDate="2000", length="45", tags=["familiar", "losetas"], status="completed", rating=4.5),
            dict(type="videogame", title="Hades", creators="PC, Nintendo Switch", publisher="Supergiant Games", publishDate="2020", tags=["roguelike"], status="completed", rating=5),
            dict(type="videogame", title="The Legend of Zelda: Breath of the Wild", creators="Nintendo Switch", publishDate="2017", tags=["aventura"], status="inprogress", rating=5),
        ]
        for b in books:
            self._insert_item(c, {**b, "collectionId": ids["book"]})
        for o in others:
            self._insert_item(c, {**o, "collectionId": ids[o["type"]]})
        for name, email in (("Ana López", "ana@example.com"), ("Carlos Ruiz", "carlos@example.com")):
            c.execute("INSERT INTO patrons (id, name, email) VALUES (?, ?, ?)", (new_id(), name, email))


def new_id():
    return uuid.uuid4().hex[:16]


SERIES_ORDER_RE = re.compile(r"^(\d{1,3})(\.\d{1,3})?$")


def clean_series_order(v):
    """Número de orden en la serie: hasta 3 cifras enteras y 3 decimales
    ('0', '0.5', '8.5', '100.100', '999.999'). Acepta coma decimal y se guarda
    tal cual (solo se quitan ceros a la izquierda). '' = sin número."""
    s = str(v if v is not None else "").strip().replace(",", ".")
    if not s:
        return ""
    m = SERIES_ORDER_RE.match(s)
    if not m:
        raise ApiError(HTTPStatus.BAD_REQUEST, f"Nº en la serie no válido: {v!r} (como 1, 0.5, 8.5 o 100.100: máx. 3 cifras enteras y 3 decimales)")
    return str(int(m.group(1))) + (m.group(2) or "")


def series_key(name):
    """Clave de una serie: «Crónica  del Asesino» y «cronica del asesino» son la misma."""
    s = unicodedata.normalize("NFD", str(name or ""))
    s = "".join(ch for ch in s if not unicodedata.combining(ch))
    return " ".join(s.lower().split())


def author_key(name):
    """Clave de un autor: sin mayúsculas, tildes, puntos ni espacios («J. K. Rowling» = «JK ROWLING»)."""
    return re.sub(r"[\W_]+", "", series_key(name))


def clean_price(v):
    """Precio en euros: '12,5' → '12.50'. Vacío = sin precio."""
    s = str(v if v is not None else "").strip().replace("€", "").replace(" ", "").replace(",", ".")
    if not s:
        return ""
    try:
        n = float(s)
    except ValueError:
        raise ApiError(HTTPStatus.BAD_REQUEST, f"Precio no válido: {v!r}")
    if not 0 <= n < 100000:
        raise ApiError(HTTPStatus.BAD_REQUEST, f"Precio no válido: {v!r}")
    return f"{n:.2f}"


def series_state(v):
    """«Serie completa»: 1 sí, 0 no, -1 desconocido (None, vacío o -1)."""
    if v is None or (isinstance(v, (int, float)) and not isinstance(v, bool) and v < 0) \
            or str(v).strip().lower() in ("", "-1", "null", "none", "unknown", "desconocido", "desconocida"):
        return -1
    return 1 if truthy(v) else 0


def truthy(v):
    return v is True or (isinstance(v, (int, float)) and v != 0) or str(v).strip().lower() in ("1", "true", "si", "sí", "yes", "y")


def opt_date(v, strict=True):
    """Fecha ISO opcional: '' si viene vacía."""
    s = str(v or "").strip()[:10]
    if not s:
        return ""
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        if strict:
            raise ApiError(HTTPStatus.BAD_REQUEST, f"Fecha no válida: {s!r}")
        return ""


def clean_readings(it, abandoned=False):
    """Lecturas de un libro → (inicio, fin, sin fecha, anteriores). Las anteriores están siempre
    terminadas y van en orden (las que no tienen fecha, primero). Si no hay lectura actual, o es más
    antigua que una anterior, pasa a serlo la última terminada: así, quitar una relectura a medias
    devuelve el libro a «leído»."""
    past = it.get("pastReads") or []
    if not isinstance(past, list) or not all(isinstance(p, dict) for p in past):
        raise ApiError(HTTPStatus.BAD_REQUEST, "Lecturas anteriores no válidas")
    past = [(opt_date(p.get("start")), opt_date(p.get("end"))) for p in past][:100]
    start, end = opt_date(it.get("readStart")), opt_date(it.get("readEnd"))
    if any(s and e and e < s for s, e in [*past, (start, end)]):
        raise ApiError(HTTPStatus.BAD_REQUEST, "La fecha de fin de lectura es anterior a la de inicio")
    undated = not end and truthy(it.get("readUndated"))
    order = lambda r: r[1] or r[0]
    past.sort(key=order)
    if past and not abandoned:
        if end or undated:
            past = sorted([*past, (start, end)], key=order)
        if end or undated or not start:
            start, end = past.pop()
            undated = not end
    return start, end, int(undated), [{"start": s, "end": e} for s, e in past]


def valid_date(v):
    s = str(v or "")
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        raise ApiError(HTTPStatus.BAD_REQUEST, f"Fecha no válida: {s!r}")


# ------------------------------------------------------------------ metadatos en bloque
class MetadataJob:
    """Completa en segundo plano los libros a los que les falta portada guardada,
    géneros, descripción, páginas, editorial, fecha o ISBN. Nunca sobrescribe datos."""
    FILL = ("isbn", "publisher", "publishDate", "length", "description", "genres")
    PAUSE = 1.2  # Hardcover permite unas 60 consultas por minuto

    def __init__(self, db, sources):
        self.db, self.sources = db, sources
        self.lock = threading.Lock()
        self.cancelled = threading.Event()
        self.st = {"running": False, "total": 0, "done": 0, "updated": 0, "covers": 0, "genres": 0,
                   "current": "", "errors": [], "disabled": [], "finished": ""}

    def status(self):
        with self.lock:
            return dict(self.st, errors=list(self.st["errors"]), disabled=list(self.st["disabled"]))

    @staticmethod
    def needs(it):
        return it["type"] == "book" and (not it["cover"].startswith("/covers/") or not it["genres"] or not it["description"]
                                         or not it["length"] or not it["publisher"] or not it["publishDate"] or not it["isbn"])

    def start(self):
        with self.lock:
            if self.st["running"]:
                raise ApiError(HTTPStatus.CONFLICT, "Ya hay una búsqueda en marcha")
            targets = [it["id"] for it in self.db.state()["items"] if self.needs(it)]
            self.st.update(running=True, total=len(targets), done=0, updated=0, covers=0, genres=0,
                           current="", errors=[], disabled=[], finished="")
        self.cancelled.clear()
        threading.Thread(target=self._run, args=(targets,), daemon=True, name="metadatos").start()
        return self.status()

    def cancel(self):
        self.cancelled.set()
        return self.status()

    def _note(self, msg):
        with self.lock:
            self.st["errors"] = (self.st["errors"] + [msg])[-30:]

    def _run(self, ids):
        failures = {}           # errores seguidos por fuente
        active = list(self.sources)
        try:
            for id_ in ids:
                if self.cancelled.is_set():
                    break
                try:
                    self._one(id_, active, failures)
                except Exception as e:  # noqa: BLE001
                    self._note(f"{id_}: {e}")
                with self.lock:
                    self.st["done"] += 1
                time.sleep(self.PAUSE)
        finally:
            with self.lock:
                self.st.update(running=False, current="", finished="cancelled" if self.cancelled.is_set() else "done")

    def _one(self, id_, active, failures):
        try:
            it = self.db.get_item(id_)
        except ApiError:
            return
        with self.lock:
            self.st["current"] = it["title"]
        patch = {}
        # 1) una portada externa que ya tenía: se guarda en el servidor
        if it["cover"].startswith("http"):
            try:
                patch["cover"] = metadata.store_cover(it["cover"], self.db.covers_dir)
            except metadata.SourceError:
                pass
        has_cover = patch.get("cover") or it["cover"].startswith("/covers/")
        have = [f for f in self.FILL if it[f]] + (["cover"] if has_cover else [])
        if len(have) < len(self.FILL) + 1:
            author = (it["creators"] or "").split(",")[0].strip()
            res = metadata.lookup(active, it["isbn"], it["title"], author, have)
            for e in res["sources"]:
                if e["status"] == "error":
                    failures[e["id"]] = failures.get(e["id"], 0) + 1
                    self._note(f"{e['name']} · {it['title']}: {e['error']}")
                    if failures[e["id"]] >= 5:  # algo va mal con esa fuente: se deja de usar
                        active[:] = [s for s in active if s.id != e["id"]]
                        with self.lock:
                            self.st["disabled"].append(e["name"])
                elif e["status"] in ("found", "not_found"):
                    failures[e["id"]] = 0
            data = res["data"]
            for f in self.FILL:
                if not it[f] and data.get(f):
                    patch[f] = data[f]
            if not has_cover and data.get("cover"):
                try:
                    patch["cover"] = metadata.store_cover(data["cover"], self.db.covers_dir)
                except metadata.SourceError as e:
                    self._note(f"Portada · {it['title']}: {e}")
        if patch:
            self.db.update_item(id_, patch)
            with self.lock:
                self.st["updated"] += 1
                self.st["covers"] += 1 if "cover" in patch else 0
                self.st["genres"] += 1 if "genres" in patch else 0


# ------------------------------------------------------------------ próximos lanzamientos
# misma regla que TITLE_NUM_RE de logica.js (la web): si se cambia una, hay que cambiar la otra
TITLE_NUM_RE = re.compile(r"^\s*(?:(\d{1,3}[.,]\d{1,3})\s+|(\d{1,3}(?:[.,]\d{1,3})?)\s*[-.:)–—]\s*)(?=\S)")


def series_position(it):
    """Número del libro en su serie: el campo «Nº en la serie» o, si no, el del título."""
    v = str(it.get("seriesOrder") or "").strip()
    if v:
        try:
            return float(v)
        except ValueError:
            pass
    m = TITLE_NUM_RE.match(it.get("title") or "")
    return float((m.group(1) or m.group(2)).replace(",", ".")) if m else None


class UpcomingJob:
    """Recorre las series no completas, las busca en Hardcover y guarda los libros
    de la serie que no tienes (ni deseas) y salen después de tu último número."""
    PAUSE = 1.1  # Hardcover admite unas 60 consultas por minuto

    def __init__(self, db, hardcover):
        self.db, self.hc = db, hardcover
        self.lock = threading.Lock()
        self.cancelled = threading.Event()
        self.st = {"running": False, "total": 0, "done": 0, "found": 0, "current": "", "errors": [],
                   "finished": "", "lastRun": ""}
        rows = db.read("SELECT MAX(found) AS f FROM upcoming")
        self.st["lastRun"] = rows[0]["f"] or "" if rows else ""

    def status(self):
        with self.lock:
            return dict(self.st, errors=list(self.st["errors"]), configured=self.hc.configured())

    def start(self):
        if not self.hc.configured():
            raise ApiError(HTTPStatus.BAD_REQUEST, "Configura BIBLIOTECA_HARDCOVER_TOKEN en el .env")
        with self.lock:
            if self.st["running"]:
                raise ApiError(HTTPStatus.CONFLICT, "Ya hay una búsqueda en marcha")
            groups = self._groups()
            self.st.update(running=True, total=len(groups), done=0, found=0, current="", errors=[], finished="")
        self.cancelled.clear()
        threading.Thread(target=self._run, args=(groups,), daemon=True, name="lanzamientos").start()
        return self.status()

    def cancel(self):
        self.cancelled.set()
        return self.status()

    def _groups(self):
        """Series (por clave) con al menos un libro tuyo o deseado y no marcadas como completas."""
        groups = {}
        for it in self.db.state()["items"]:
            if it["type"] != "book" or not it["seriesKey"]:
                continue
            g = groups.setdefault(it["seriesKey"], {"key": it["seriesKey"], "name": it["group"], "items": [], "complete": False})
            g["items"].append(it)
            g["complete"] = g["complete"] or it["seriesComplete"]
        return [g for g in groups.values() if not g["complete"]]

    def _gql(self, q, v):
        time.sleep(self.PAUSE)
        return self.hc._gql(q, v)

    def _note(self, msg):
        with self.lock:
            self.st["errors"] = (self.st["errors"] + [msg])[-30:]

    def _phase(self, text, done=None):
        with self.lock:
            self.st["current"] = text
            if done is not None:
                self.st["done"] = done

    def _resolve_all(self, groups):
        """Id de cada serie en Hardcover. Primero la caché; luego, en bloque, por los
        ISBN de tus libros; y para las que queden, por el nombre de la serie."""
        cache = {r["key"]: r["hc_id"] for r in self.db.read("SELECT key, hc_id FROM series")}
        ids = {g["key"]: cache.get(g["key"], 0) for g in groups if cache.get(g["key"], 0) > 0}
        pending = [g for g in groups if g["key"] not in ids]
        # 1) todos los ISBN de una vez (en bloques de 100)
        isbn_group = {}
        for g in pending:
            for it in g["items"]:
                if len(it["isbn"]) in (10, 13):
                    isbn_group[it["isbn"]] = g["key"]
        votes = {}
        isbns = list(isbn_group)
        for i in range(0, len(isbns), 100):
            if self.cancelled.is_set():
                return ids
            self._phase(f"Identificando series por ISBN ({min(i + 100, len(isbns))}/{len(isbns)})")
            chunk = isbns[i:i + 100]
            d = self._gql("""query($a: [String!], $b: [String!]) { editions(where: {_or: [{isbn_13: {_in: $a}}, {isbn_10: {_in: $b}}]}) {
                isbn_13 isbn_10 book { featured_book_series { series { id } } book_series { series { id } } } } }""",
                          {"a": [x for x in chunk if len(x) == 13], "b": [x for x in chunk if len(x) == 10]})
            for ed in d.get("editions") or []:
                key = isbn_group.get(ed.get("isbn_13") or "") or isbn_group.get(ed.get("isbn_10") or "")
                book = ed.get("book") or {}
                ser = (book.get("featured_book_series") or {}).get("series") or ((book.get("book_series") or [{}])[0] or {}).get("series")
                if key and ser and ser.get("id"):
                    votes.setdefault(key, {}).setdefault(int(ser["id"]), 0)
                    votes[key][int(ser["id"])] += 1
        for key, v in votes.items():
            ids[key] = max(v, key=v.get)
        # 2) por el nombre de la serie (y su autor) las que no se encontraron por ISBN
        rest = [g for g in pending if g["key"] not in ids]
        for n, g in enumerate(rest, 1):
            if self.cancelled.is_set():
                return ids
            self._phase(f"Buscando por nombre ({n}/{len(rest)}): {g['name']}")
            d = self._gql("""query($q: String!) { search(query: $q, query_type: "Series", per_page: 5) { results } }""", {"q": g["name"]})
            res = (d.get("search") or {}).get("results") or {}
            res = json.loads(res) if isinstance(res, str) else res
            authors = {w for it in g["items"] for w in metadata._words(it["creators"])}
            for h in res.get("hits") or []:
                doc = h.get("document") or {}
                if metadata.title_matches(g["name"], doc.get("name")) and (doc.get("books_count") or 0) > 0 and \
                        (not authors or authors & metadata._words(doc.get("author_name"))):
                    ids[g["key"]] = int(doc["id"])
                    break
        with self.db.tx() as c:  # caché (-1 = no está en Hardcover; se reintenta en la próxima búsqueda)
            for g in pending:
                c.execute("UPDATE series SET hc_id = ? WHERE key = ?", (ids.get(g["key"], -1), g["key"]))
        return ids

    def _fetch_series(self, hc_ids):
        """Libros de cada serie (de 10 en 10). Por número, la edición con más lectores
        (la original; las traducciones aparecen como libros aparte con pocos lectores)."""
        out = {}
        hc_ids = sorted(set(hc_ids))
        for i in range(0, len(hc_ids), 10):
            if self.cancelled.is_set():
                break
            self._phase(f"Descargando series ({min(i + 10, len(hc_ids))}/{len(hc_ids)})")
            d = self._gql("""query($ids: [Int!]) { series(where: {id: {_in: $ids}}) { id name
                book_series(where: {compilation: {_eq: false}}, order_by: {position: asc}) { position
                  book { title release_date users_count pages description image { url } contributions { author { name } } } } } }""",
                          {"ids": hc_ids[i:i + 10]})
            for ser in d.get("series") or []:
                best = {}
                for bs in ser.get("book_series") or []:
                    pos, b = bs.get("position"), bs.get("book") or {}
                    if pos is None or not b.get("title"):
                        continue
                    if pos not in best or (b.get("users_count") or 0) > (best[pos].get("users_count") or 0):
                        best[pos] = b
                out[int(ser["id"])] = (ser.get("name", ""), best)
        return out

    def _run(self, groups):
        today = date.today().isoformat()
        results = []
        try:
            ids = self._resolve_all(groups)
            series = self._fetch_series(ids.values()) if not self.cancelled.is_set() else {}
            for n, g in enumerate(groups, 1):
                with self.lock:
                    self.st["done"] = n
                hc_id = ids.get(g["key"])
                if not hc_id or hc_id not in series:
                    continue
                hc_name, best = series[hc_id]
                have = {p for p in (series_position(it) for it in g["items"]) if p is not None}
                if not have:  # sin números no se sabe por dónde vas en la serie
                    continue
                last = max(have)
                valid = release_date
                dated = [p for p, b in best.items() if valid(b)]
                last_dated = max(dated) if dated else 0
                for pos, b in sorted(best.items()):
                    if pos in have or pos <= last:  # solo lo que va después de tu último libro
                        continue
                    if pos != int(pos):  # 1.5, 4.5…: relatos, extras y antologías
                        continue
                    rd = valid(b)
                    raw = str(b.get("release_date") or "")
                    # por salir: fecha futura, o sin fecha y posterior al último número con fecha (anunciado)
                    soon = (rd and rd > today) or (not raw and pos > last_dated)
                    results.append({
                        "id": new_id(), "series_key": g["key"], "series_name": g["name"], "hc_series": hc_name,
                        "position": str(int(pos)) if float(pos) == int(pos) else str(pos), "title": b["title"][:300],
                        "creators": ", ".join(c["author"]["name"] for c in b.get("contributions") or [] if (c.get("author") or {}).get("name")),
                        "release_date": rd, "state": "soon" if soon else "out",
                        "cover": (b.get("image") or {}).get("url") or "", "description": metadata._clean_text(b.get("description")),
                        "pages": metadata._pages(b.get("pages")), "found": today,
                    })
                with self.lock:
                    self.st["found"] = len(results)
            if not self.cancelled.is_set():
                missing = [g["name"] for g in groups if g["key"] not in ids]
                if missing:
                    self._note(f"{len(missing)} series no están en Hardcover: " + ", ".join(missing[:15]) + ("…" if len(missing) > 15 else ""))
                cols = list(UPCOMING_COLS.values())
                with self.db.tx() as c:
                    c.execute("DELETE FROM upcoming")
                    for r in results:
                        c.execute(f"INSERT INTO upcoming ({', '.join(cols)}) VALUES ({', '.join('?' * len(cols))})", [r[k] for k in cols])
        except metadata.SourceError as e:
            self._note(f"Hardcover: {e}")
        finally:
            with self.lock:
                ok = not self.cancelled.is_set() and not any(x.startswith("Hardcover:") for x in self.st["errors"])
                self.st.update(running=False, current="", finished="done" if ok else "cancelled",
                               lastRun=today if ok else self.st["lastRun"])


def release_date(b):
    """Fecha de salida de un libro de Hardcover, o "" (tiene alguna fecha errónea, como «0003-06-20»)."""
    rd = metadata._year(b.get("release_date"))
    return rd if len(rd) == 10 and rd >= "1800" else ""


class SeriesCheckJob(UpcomingJob):
    """Compara tus series con Hardcover: las que allí figuran como completadas y tú no,
    y las que tú tienes como completas y allí no lo están. Para las de estado desconocido
    que Hardcover no marca, sugiere uno a partir de sus libros: si anuncia alguno, sigue
    abierta; si no sale nada desde hace QUIET_YEARS años, probablemente está terminada."""
    QUIET_YEARS = 3

    def __init__(self, db, hardcover):
        super().__init__(db, hardcover)
        self.st["results"] = []

    def status(self):
        with self.lock:
            return dict(self.st, errors=list(self.st["errors"]), results=list(self.st["results"]), configured=self.hc.configured())

    def _groups(self):
        groups = {}
        for it in self.db.state()["items"]:
            if it["type"] == "book" and it["seriesKey"]:
                g = groups.setdefault(it["seriesKey"], {"key": it["seriesKey"], "name": it["group"], "items": [], "complete": None})
                g["items"].append(it)
                if g["complete"] is not True and it["seriesComplete"] is not None:
                    g["complete"] = it["seriesComplete"]
        return list(groups.values())

    def start(self):
        with self.lock:
            self.st["results"], self.st["unresolved"] = [], 0
        return super().start()

    def _guess(self, best):
        """Estado probable de una serie según sus libros en Hardcover (sin los 1.5, 4.5…: extras)."""
        today = date.today()
        mains = {p: b for p, b in best.items() if p == int(p) and p >= 1}
        dated = {p: release_date(b) for p, b in mains.items() if release_date(b)}
        if not dated:
            return None
        last_dated = max(dated)
        num = lambda p: str(int(p))
        for p in sorted(mains):
            rd = dated.get(p, "")
            if rd > today.isoformat() or (not rd and not mains[p].get("release_date") and p > last_dated):
                when = f"para el {rd}" if rd else "sin fecha"
                return {"hcCompleted": False, "source": "announced",
                        "reason": f"Hardcover anuncia el nº {num(p)} «{mains[p]['title']}» ({when})"}
        newest = max(dated.values())
        # solo si Hardcover tiene la serie entera (nº 1, 2, 3… seguidos y al menos dos): con huecos
        # o un único libro suele ser que la serie está mal enlazada o incompleta allí
        whole = len(mains) >= 2 and sorted(mains) == list(range(1, len(mains) + 1))
        if whole and int(newest[:4]) <= today.year - self.QUIET_YEARS:
            return {"hcCompleted": True, "source": "guess",
                    "reason": f"Nada nuevo desde {newest[:4]} (el último, el nº {num(max(dated, key=dated.get))}); {len(mains)} libros en Hardcover"}
        return None

    def _run(self, groups):
        results = []
        try:
            ids = self._resolve_all(groups)
            hc_ids = sorted(set(ids.values()))
            info = {}
            for i in range(0, len(hc_ids), 50):
                if self.cancelled.is_set():
                    break
                self._phase(f"Consultando series ({min(i + 50, len(hc_ids))}/{len(hc_ids)})")
                d = self._gql("""query($ids: [Int!]) { series(where: {id: {_in: $ids}}) { id name is_completed books_count primary_books_count } }""",
                              {"ids": hc_ids[i:i + 50]})
                for ser in d.get("series") or []:
                    info[int(ser["id"])] = ser
            guess = []   # desconocidas que Hardcover no marca: se deduce de sus libros
            for g in groups:
                ser = info.get(ids.get(g["key"], 0))
                if not ser:
                    continue
                row = {"key": g["key"], "name": g["name"], "hcName": ser.get("name", ""), "books": len(g["items"]),
                       "hcBooks": ser.get("primary_books_count") or ser.get("books_count") or 0, "source": "hardcover", "reason": ""}
                if ser.get("is_completed") is None:
                    if g["complete"] is None:
                        guess.append((g, row))
                elif bool(ser["is_completed"]) is not g["complete"]:   # también las de estado desconocido
                    results.append(dict(row, hcCompleted=bool(ser["is_completed"])))
            books = self._fetch_series([ids[g["key"]] for g, _ in guess]) if guess and not self.cancelled.is_set() else {}
            for g, row in guess:
                r = self._guess(books.get(ids[g["key"]], ("", {}))[1])
                if r:
                    results.append(dict(row, **r))
            found = {r["key"] for r in results}
            unresolved = sum(1 for g in groups if g["complete"] is None and g["key"] not in found)
            with self.lock:
                self.st["results"] = sorted(results, key=lambda r: (not r["hcCompleted"], r["name"].lower()))
                self.st["found"] = len(results)
                self.st["unresolved"] = max(0, unresolved)
                self.st["done"] = len(groups)
        except metadata.SourceError as e:
            self._note(f"Hardcover: {e}")
        finally:
            with self.lock:
                ok = not self.cancelled.is_set() and not any(x.startswith("Hardcover:") for x in self.st["errors"])
                self.st.update(running=False, current="", finished="done" if ok else "cancelled")


# ------------------------------------------------------------------ Calibre-Web (OPDS)
class CalibreJob:
    """Revisa el catálogo OPDS de Calibre-Web, lo compara con la biblioteca y,
    con tu visto bueno, añade los libros que faltan (en segundo plano)."""

    def __init__(self, db, opds):
        self.db, self.opds = db, opds
        self.lock = threading.Lock()
        self.cancelled = threading.Event()
        self.results = {"new": [], "wished": [], "present": 0, "ignored": 0, "total": 0}
        self.st = {"running": False, "phase": "", "total": 0, "done": 0, "current": "", "errors": [], "finished": "", "lastRun": ""}

    def status(self):
        with self.lock:
            return dict(self.st, errors=list(self.st["errors"]), configured=self.opds.configured(), url=self.opds.url,
                        results={**self.results, "new": list(self.results["new"]), "wished": list(self.results["wished"])})

    def _begin(self, phase, target, *args):
        if not self.opds.configured():
            raise ApiError(HTTPStatus.BAD_REQUEST, "Configura BIBLIOTECA_CALIBRE_WEB_URL (y usuario y contraseña) en el .env")
        with self.lock:
            if self.st["running"]:
                raise ApiError(HTTPStatus.CONFLICT, "Ya hay una tarea de Calibre-Web en marcha")
            self.st.update(running=True, phase=phase, total=0, done=0, current="", errors=[], finished="")
        self.cancelled.clear()
        threading.Thread(target=self._wrap, args=(target, *args), daemon=True, name="calibre").start()
        return self.status()

    def _wrap(self, fn, *args):
        try:
            fn(*args)
            ok = not self.cancelled.is_set()
        except metadata.SourceError as e:
            self._note(f"Calibre-Web: {e}")
            ok = False
        except Exception as e:  # noqa: BLE001
            self._note(f"Error inesperado: {e!r}"[:200])
            ok = False
        with self.lock:
            self.st.update(running=False, current="", finished="done" if ok else "error")

    def _note(self, msg):
        with self.lock:
            self.st["errors"] = (self.st["errors"] + [msg])[-30:]

    def scan(self):
        return self._begin("scan", self._scan)

    def cancel(self):
        self.cancelled.set()
        return self.status()

    # -------------------------------------------------------------- comparar
    @staticmethod
    def _title_key(t):
        m = TITLE_NUM_RE.match(t or "")
        t = (t or "")[m.end():] if m else (t or "")
        return " ".join(sorted(metadata._words(re.split(r"[:(]", t)[0])))

    def _scan(self):
        def progress(n, total):
            with self.lock:
                self.st.update(done=n, total=total or n, current=f"Leyendo el catálogo: {n} libros")
        books = self.opds.all_books(progress)
        with self.lock:
            self.st["current"] = "Comprobando qué libros has leído en Calibre-Web…"
        read = self.opds.read_uids()
        ignored = {r["uid"] for r in self.db.read("SELECT uid FROM calibre_ignored")}
        items = [it for it in self.db.state()["items"] if it["type"] == "book"]
        by_cal = {it["calibreId"]: it for it in items if it["calibreId"]}
        by_isbn = {it["isbn"]: it for it in items if it["isbn"]}
        by_title = {}
        for it in items:
            by_title.setdefault(self._title_key(it["title"]), []).append(it)
        res = {"new": [], "wished": [], "present": 0, "ignored": 0, "total": len(books)}
        for b in books:
            b["read"] = b["uid"] in read
            match = by_cal.get(b["uid"]) or (by_isbn.get(b["isbn"]) if b["isbn"] else None)
            if not match:  # mismo título (sin números ni subtítulo) y algún apellido en común
                aw = metadata._words(b["creators"])
                for it in by_title.get(self._title_key(b["title"]), []):
                    if not aw or not metadata._words(it["creators"]) or aw & metadata._words(it["creators"]):
                        match = it
                        break
            if match and match["owned"]:
                res["present"] += 1
            elif match:
                res["wished"].append({**b, "itemId": match["id"], "itemTitle": match["title"]})
            elif b["uid"] in ignored:
                res["ignored"] += 1
            else:
                res["new"].append(b)
        res["new"].sort(key=lambda b: (b["creators"].lower(), b["group"].lower(), float(b["seriesOrder"] or 0), b["title"].lower()))
        with self.lock:
            self.results = res
            self.st.update(done=len(books), total=len(books), lastRun=date.today().isoformat())

    # -------------------------------------------------------------- añadir
    def add(self, data):
        uids = set(data.get("ids") or [])
        if not uids:
            raise ApiError(HTTPStatus.BAD_REQUEST, "No has elegido ningún libro")
        return self._begin("import", self._add, uids, truthy(data.get("markRead")))

    def _add(self, uids, mark_read):
        today = date.today().isoformat()
        with self.lock:
            new = [b for b in self.results["new"] if b["uid"] in uids]
            wished = [b for b in self.results["wished"] if b["uid"] in uids]
            self.st.update(total=len(new) + len(wished), done=0)
        cid = next((c["id"] for c in self.db.state()["collections"] if c["type"] == "book"), None)
        done_uids = set()
        for b in new + wished:
            if self.cancelled.is_set():
                break
            with self.lock:
                self.st["current"] = b["title"]
            cover = ""
            if b["cover"]:
                try:
                    cover = metadata.store_cover(b["cover"], self.db.covers_dir, headers=self.opds.headers())
                except metadata.SourceError as e:
                    self._note(f"Portada · {b['title']}: {e}")
            reading = {"readStart": today, "readEnd": today} if mark_read and b["read"] else {}
            try:
                if b.get("itemId"):  # estaba en Deseados: «ya lo tengo» (digital)
                    self.db.update_item(b["itemId"], {"owned": True, "physical": False, "added": today, "wishPriority": "",
                                                      "releaseDate": "", "calibreId": b["uid"], **({"cover": cover} if cover else {}), **reading})
                else:
                    group = b["group"]
                    if group:  # si la serie ya existe, con tu nombre
                        rows = self.db.read("SELECT name FROM series WHERE key = ?", (series_key(group),))
                        group = rows[0]["name"] if rows else group
                    self.db.create_item({
                        "collectionId": cid, "type": "book", "title": b["title"], "creators": b["creators"], "isbn": b["isbn"],
                        "publisher": b["publisher"], "publishDate": b["publishDate"], "description": b["description"],
                        "genres": b["genres"], "group": group, "seriesOrder": b["seriesOrder"], "cover": cover,
                        "owned": True, "physical": False, "bookKind": "novel", "added": today, "calibreId": b["uid"], **reading,
                    })
                done_uids.add(b["uid"])
            except ApiError as e:
                self._note(f"{b['title']}: {e.message}")
            with self.lock:
                self.st["done"] += 1
        with self.lock:
            self.results["new"] = [b for b in self.results["new"] if b["uid"] not in done_uids]
            self.results["wished"] = [b for b in self.results["wished"] if b["uid"] not in done_uids]
            self.results["present"] += len(done_uids)
            self.st["added"] = len(done_uids)

    def ignore(self, data):
        uids = [str(u) for u in data.get("ids") or []]
        with self.db.tx() as c:
            for u in uids:
                c.execute("INSERT OR IGNORE INTO calibre_ignored (uid) VALUES (?)", (u,))
        with self.lock:
            before = len(self.results["new"])
            self.results["new"] = [b for b in self.results["new"] if b["uid"] not in set(uids)]
            self.results["ignored"] += before - len(self.results["new"])
        return self.status()

    def unignore(self):
        with self.db.tx() as c:
            n = c.execute("DELETE FROM calibre_ignored").rowcount
        return {"restored": n}


# ------------------------------------------------------------------ HTTP
# ------------------------------------------------------------------ tarea semanal
DAYS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")


class WeeklyTask:
    """Una vez a la semana, en el día y la hora elegidos en Ajustes, completa los metadatos
    de la librería y busca los próximos lanzamientos (lo mismo que sus botones). Si el
    servidor está apagado a esa hora, esa semana no se recupera."""
    KEY, LAST_KEY = "weekly_task", "weekly_task_last"
    DEFAULT = {"enabled": True, "day": 0, "time": "06:00", "metadata": True, "upcoming": True}
    CHECK = 30      # segundos entre comprobaciones de la hora
    WAIT = 5        # segundos entre comprobaciones de si ha terminado cada búsqueda

    def __init__(self, db, metadata_job, upcoming_job, clock=datetime.now):
        self.db, self.meta, self.upcoming, self.clock = db, metadata_job, upcoming_job, clock
        self.running = threading.Event()

    def config(self):
        stored = self.db.setting(self.KEY) or {}
        return {k: stored.get(k, v) for k, v in self.DEFAULT.items()}

    def save(self, data):
        cfg = self.config()
        for k in ("enabled", "metadata", "upcoming"):
            if k in data:
                cfg[k] = truthy(data[k])
        if "day" in data:
            try:
                cfg["day"] = int(data["day"])
            except (TypeError, ValueError):
                cfg["day"] = -1
            if not 0 <= cfg["day"] <= 6:
                raise ApiError(HTTPStatus.BAD_REQUEST, "Día de la semana no válido")
        if "time" in data:
            if not parse_hhmm(data["time"]):
                raise ApiError(HTTPStatus.BAD_REQUEST, "Hora no válida (HH:MM)")
            cfg["time"] = parse_hhmm(data["time"]).strftime("%H:%M")
        self.db.set_setting(self.KEY, cfg)
        return self.status()

    def next_run(self, now=None):
        """Próxima ejecución después de `now` (None si está desactivada)."""
        cfg = self.config()
        if not cfg["enabled"]:
            return None
        now = now or self.clock()
        t = parse_hhmm(cfg["time"])
        day = (now + timedelta(days=(cfg["day"] - now.weekday()) % 7)).date()
        when = datetime.combine(day, t)
        return when if when > now else when + timedelta(days=7)

    def due(self, before, now):
        """True si la hora elegida cae en (before, now]: se ejecuta una vez al cruzarla."""
        nxt = self.next_run(before)
        return nxt is not None and nxt <= now

    def status(self):
        nxt = self.next_run()
        return {**self.config(), "next": nxt.isoformat(timespec="minutes") if nxt else "",
                "last": self.db.setting(self.LAST_KEY) or {}, "running": self.running.is_set(),
                "upcomingConfigured": self.upcoming.hc.configured()}

    def _wait(self, job):
        while job.status()["running"]:
            time.sleep(self.WAIT)
        return job.status()

    def run(self, reason="programada"):
        """Ejecuta las búsquedas elegidas, una detrás de otra, y guarda el resultado."""
        if self.running.is_set():
            return
        self.running.set()
        cfg, parts = self.config(), []
        started = self.clock().isoformat(timespec="minutes")
        try:
            print(f"Tarea semanal ({reason}): empieza", flush=True)
            if cfg["metadata"]:
                try:
                    self.meta.start()
                    st = self._wait(self.meta)
                    parts.append(f"Metadatos: {st['done']} libros revisados, {st['updated']} actualizados, "
                                 f"{st['covers']} portadas")
                except ApiError as e:
                    parts.append(f"Metadatos: {e.message}")
            if cfg["upcoming"]:
                try:
                    self.upcoming.start()
                    st = self._wait(self.upcoming)
                    parts.append(f"Próximos lanzamientos: {st['found']} encontrados")
                except ApiError as e:
                    parts.append(f"Próximos lanzamientos: {e.message}")
        except Exception as e:  # noqa: BLE001 — que un fallo no pare la tarea de las semanas siguientes
            parts.append(f"Error: {e}")
        finally:
            result = " · ".join(parts) or "No había nada elegido"
            self.db.set_setting(self.LAST_KEY, {"at": started, "reason": reason, "result": result})
            print(f"Tarea semanal: {result}", flush=True)
            self.running.clear()

    def run_now(self):
        if self.running.is_set():
            raise ApiError(HTTPStatus.CONFLICT, "La tarea semanal ya está en marcha")
        threading.Thread(target=self.run, args=("a mano",), daemon=True, name="semanal").start()
        return {**self.status(), "running": True}

    def loop(self):
        before = self.clock()
        while True:
            time.sleep(self.CHECK)
            now = self.clock()
            if self.due(before, now):
                self.run()
            before = max(now, self.clock())   # si la tarea tardó, no se repite al terminar

    def start(self):
        threading.Thread(target=self.loop, daemon=True, name="programador").start()


def parse_hhmm(v):
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", str(v or ""))
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        return None
    return datetime.strptime(f"{m.group(1)}:{m.group(2)}", "%H:%M").time()


def build_routes(db, start_tasks=False):
    R = []

    def route(method, pattern):
        def deco(fn):
            R.append((method, re.compile(f"^/api{pattern}$"), fn))
            return fn
        return deco

    route("GET", "/health")(lambda body: db.health())
    route("GET", "/summary")(lambda body: db.summary())
    route("GET", "/state")(lambda body: db.state())
    route("GET", "/export")(lambda body: db.state())
    route("POST", "/collections")(lambda body: db.create_collection(body))
    route("PUT", "/collections/(?P<id>[\\w-]+)")(lambda body, id: db.update_collection(id, body))
    route("DELETE", "/collections/(?P<id>[\\w-]+)")(lambda body, id: db.delete_collection(id))
    route("POST", "/items")(lambda body: db.create_item(body))
    route("POST", "/items/read-undated")(lambda body: db.mark_read_undated(body))
    route("POST", "/items/bulk")(lambda body: db.create_items_bulk(body))
    route("PUT", "/items/(?P<id>[\\w-]+)")(lambda body, id: db.update_item(id, body))
    route("DELETE", "/items/(?P<id>[\\w-]+)")(lambda body, id: db.delete_item(id))
    route("POST", "/patrons")(lambda body: db.create_patron(body))
    route("DELETE", "/patrons/(?P<id>[\\w-]+)")(lambda body, id: db.delete_patron(id))
    route("POST", "/loans")(lambda body: db.create_loan(body))
    route("PUT", "/loans/(?P<id>[\\w-]+)")(lambda body, id: db.update_loan(id, body))
    route("POST", "/import")(lambda body: db.import_all(body))
    route("POST", "/covers")(lambda body: db.upload_cover(body))
    route("POST", "/covers/amazon")(lambda body: db.amazon_cover(body))
    route("POST", "/amazon/share")(lambda body: db.amazon_share(body))
    sources = metadata.sources_from_env()
    job = MetadataJob(db, sources)
    route("GET", "/metadata/sources")(lambda body: [{"id": s.id, "name": s.name, "configured": s.configured()} for s in sources])
    route("POST", "/metadata/lookup")(lambda body: db.localize_metadata(metadata.lookup(
        sources, body.get("isbn", ""), str(body.get("title", ""))[:300], str(body.get("author", ""))[:200], body.get("have") or [])))
    gameupc, bgg = boardgames.sources_from_env(os.environ.get)
    route("GET", "/boardgames/sources")(lambda body: [{"id": s.id, "name": s.name, "configured": s.configured()} for s in (gameupc, bgg)])
    route("POST", "/boardgames/lookup")(lambda body: boardgames.lookup(
        gameupc, bgg, str(body.get("upc", ""))[:20], str(body.get("title", ""))[:300],
        body.get("bggId") if str(body.get("bggId", "")).isdigit() else None, str(body.get("search", ""))[:200]))
    igdb = videogames.source_from_env(os.environ.get)
    route("GET", "/videogames/sources")(lambda body: [{"id": igdb.id, "name": igdb.name, "configured": igdb.configured()}])
    route("POST", "/videogames/lookup")(lambda body: videogames.lookup(
        igdb, str(body.get("title", ""))[:300],
        body.get("igdbId") if str(body.get("igdbId", "")).isdigit() else None, str(body.get("search", ""))[:200]))
    route("GET", "/metadata/bulk")(lambda body: job.status())
    route("POST", "/metadata/bulk")(lambda body: job.start())
    route("POST", "/metadata/bulk/cancel")(lambda body: job.cancel())
    upcoming = UpcomingJob(db, next(s for s in sources if s.id == "hardcover"))
    route("GET", "/upcoming/scan")(lambda body: upcoming.status())
    route("POST", "/upcoming/scan")(lambda body: upcoming.start())
    route("POST", "/upcoming/scan/cancel")(lambda body: upcoming.cancel())
    check = SeriesCheckJob(db, next(s for s in sources if s.id == "hardcover"))
    route("GET", "/series/check")(lambda body: check.status())
    route("POST", "/series/check")(lambda body: check.start())
    route("POST", "/series/complete")(lambda body: db.set_series_complete(body))
    cal = CalibreJob(db, calibre_opds.OPDS(os.environ.get("BIBLIOTECA_CALIBRE_WEB_URL", ""),
                                           os.environ.get("BIBLIOTECA_CALIBRE_WEB_USER", ""),
                                           os.environ.get("BIBLIOTECA_CALIBRE_WEB_PASSWORD", "")))
    route("GET", "/calibre/sync")(lambda body: cal.status())
    route("POST", "/calibre/sync")(lambda body: cal.scan())
    route("POST", "/calibre/sync/cancel")(lambda body: cal.cancel())
    route("POST", "/calibre/import")(lambda body: cal.add(body))
    route("POST", "/calibre/ignore")(lambda body: cal.ignore(body))
    route("POST", "/calibre/unignore")(lambda body: cal.unignore())
    weekly = WeeklyTask(db, job, upcoming)
    route("GET", "/weekly")(lambda body: weekly.status())
    route("PUT", "/weekly")(lambda body: weekly.save(body))
    route("POST", "/weekly/run")(lambda body: weekly.run_now())
    if start_tasks:
        weekly.start()
    route("POST", "/reset")(lambda body: db.reset())
    route("POST", "/wipe")(lambda body: db.wipe())
    return R


class Handler(SimpleHTTPRequestHandler):
    routes = []
    db = None           # para la copia completa (/api/backup.zip)
    credentials = None  # (usuario, contraseña) o None si no hay autenticación
    covers_dir = None
    server_version = "Biblioteca"
    sys_version = ""

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def authorized(self):
        """Comprueba HTTP Basic. /api/health queda abierto para el healthcheck de Docker."""
        if not self.credentials or self.path.split("?", 1)[0] == "/api/health":
            return True
        header = self.headers.get("Authorization", "")
        if header.startswith("Basic "):
            try:
                user, _, pwd = base64.b64decode(header[6:]).decode("utf-8").partition(":")
            except (ValueError, UnicodeDecodeError):
                user, pwd = "", ""
            ok_user = hmac.compare_digest(user.encode(), self.credentials[0].encode())
            ok_pwd = hmac.compare_digest(pwd.encode(), self.credentials[1].encode())
            if ok_user and ok_pwd:
                return True
        self._status = 401
        data = "Se necesita usuario y contraseña".encode()
        self.send_response(HTTPStatus.UNAUTHORIZED)
        self.send_header("WWW-Authenticate", 'Basic realm="Biblioteca", charset="UTF-8"')
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)
        return False

    def log_message(self, fmt, *args):
        if self.path.startswith("/api") or int(getattr(self, "_status", 200)) >= 400:
            super().log_message(fmt, *args)

    def send_json(self, status, payload=None):
        self._status = status
        data = b"" if payload is None else json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def handle_api(self, method):
        path = self.path.split("?", 1)[0]
        for m, rx, fn in self.routes:
            match = rx.match(path)
            if match and m == method:
                break
        else:
            return self.send_json(HTTPStatus.NOT_FOUND, {"error": "Ruta no encontrada"})
        try:
            body = {}
            length = int(self.headers.get("Content-Length") or 0)
            if length > MAX_BODY:
                raise ApiError(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, "Petición demasiado grande")
            if length:
                body = json.loads(self.rfile.read(length) or b"{}")
                if not isinstance(body, dict):
                    raise ApiError(HTTPStatus.BAD_REQUEST, "Se esperaba un objeto JSON")
            result = fn(body, **match.groupdict())
            self.send_json(HTTPStatus.OK if result is not None else HTTPStatus.NO_CONTENT, result)
        except ApiError as e:
            self.send_json(e.status, {"error": e.message})
        except json.JSONDecodeError:
            self.send_json(HTTPStatus.BAD_REQUEST, {"error": "JSON no válido"})
        except sqlite3.IntegrityError as e:
            self.send_json(HTTPStatus.CONFLICT, {"error": f"Conflicto de datos: {e}"})
        except Exception as e:  # noqa: BLE001
            self.log_error("Error interno: %r", e)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "Error interno del servidor"})

    def _static(self):
        """Solo se sirven los archivos de la web, nunca la BD ni el código del servidor."""
        path = self.path.split("?", 1)[0]
        if path not in STATIC_FILES:
            self._status = 404
            self.send_error(HTTPStatus.NOT_FOUND)
            return False
        self.path = "/" + STATIC_FILES[path]
        return True

    def _backup(self):
        """Copia completa (base de datos y portadas) para descargar."""
        try:
            with tempfile.TemporaryFile() as f:
                self.db.backup_zip(f)
                size = f.tell()
                f.seek(0)
                self._status = 200
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", "application/zip")
                self.send_header("Content-Disposition",
                                 f'attachment; filename="biblioteca-completa-{date.today().isoformat()}.zip"')
                self.send_header("Content-Length", str(size))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                shutil.copyfileobj(f, self.wfile)
        except (BrokenPipeError, ConnectionResetError):
            pass                # se canceló la descarga
        except Exception as e:  # noqa: BLE001
            self.log_error("Error al crear la copia: %r", e)
            self.send_json(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "No se pudo crear la copia"})

    def _cover(self):
        name = self.path.split("?", 1)[0][len("/covers/"):]
        path = Path(self.covers_dir) / name if self.covers_dir and metadata.COVER_RE.match(name) else None
        if not path or not path.is_file():
            return self.send_error(HTTPStatus.NOT_FOUND)
        data = path.read_bytes()
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", {"jpg": "image/jpeg"}.get(path.suffix[1:], "image/" + path.suffix[1:]))
        self.send_header("Content-Length", str(len(data)))
        # el nombre es el hash del contenido: nunca cambia
        self.send_header("Cache-Control", "private, max-age=31536000, immutable")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if not self.authorized():
            return
        if self.path.split("?", 1)[0] == "/api/backup.zip":
            return self._backup()
        if self.path.startswith("/api/"):
            return self.handle_api("GET")
        if self.path.startswith("/covers/"):
            return self._cover()
        if self._static():
            super().do_GET()

    def do_HEAD(self):
        if not self.authorized():
            return
        if self.path.startswith("/api/"):
            return self.send_error(HTTPStatus.METHOD_NOT_ALLOWED)
        if self._static():
            super().do_HEAD()

    def do_POST(self):
        if self.authorized():
            self.handle_api("POST")

    def do_PUT(self):
        if self.authorized():
            self.handle_api("PUT")

    def do_DELETE(self):
        if self.authorized():
            self.handle_api("DELETE")

    def end_headers(self):
        if not self.path.startswith(("/api/", "/covers/")):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()


def main():
    env = os.environ.get
    ap = argparse.ArgumentParser(description="Servidor de Biblioteca (SQLite)")
    ap.add_argument("--host", default=env("BIBLIOTECA_HOST", "127.0.0.1"))
    ap.add_argument("--port", type=int, default=int(env("BIBLIOTECA_PORT", "8000")))
    ap.add_argument("--db", default=env("BIBLIOTECA_DB", str(ROOT / "data" / "biblioteca.db")))
    args = ap.parse_args()

    user, pwd = env("BIBLIOTECA_USER", ""), env("BIBLIOTECA_PASSWORD", "")
    if user and pwd:
        Handler.credentials = (user, pwd)
    elif user or pwd:
        raise SystemExit("Define BIBLIOTECA_USER y BIBLIOTECA_PASSWORD juntas, o ninguna de las dos.")

    Path(args.db).parent.mkdir(parents=True, exist_ok=True)
    db = Database(args.db)
    Handler.routes = build_routes(db, start_tasks=True)
    Handler.db = db
    Handler.covers_dir = db.covers_dir
    configured = [s.name for s in metadata.sources_from_env() if s.configured()]
    print("Metadatos: " + " → ".join(configured), flush=True)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True

    # En Docker el proceso es PID 1 y no muere con SIGTERM salvo que lo gestionemos.
    def stop(signum, _frame):
        print(f"Señal {signum} recibida, deteniendo…", flush=True)
        threading.Thread(target=srv.shutdown, daemon=True).start()
    signal.signal(signal.SIGTERM, stop)

    auth = "con contraseña" if Handler.credentials else "SIN contraseña"
    print(f"Biblioteca en http://{args.host}:{args.port}  ·  BD: {args.db}  ·  {auth}", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        srv.server_close()
        with db.lock:
            db.conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
            db.conn.close()
        print("Servidor detenido.", flush=True)


if __name__ == "__main__":
    main()
