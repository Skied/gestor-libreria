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
import signal
import sqlite3
import threading
import uuid
from datetime import date
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
STATIC_FILES = {"/": "index.html", "/index.html": "index.html", "/app.js": "app.js", "/styles.css": "styles.css"}
MAX_BODY = 20 * 1024 * 1024
MAX_COLLECTIONS = 100

TYPES = {"book", "boardgame", "movie", "music", "videogame"}
STATUSES = {"notbegun", "inprogress", "completed", "abandoned"}

SCHEMA = """
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS collections (
  id      TEXT PRIMARY KEY,
  name    TEXT NOT NULL,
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
  added         TEXT NOT NULL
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
  out       TEXT NOT NULL,
  due       TEXT NOT NULL,
  returned  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_loans_item ON loans(item_id);
CREATE INDEX IF NOT EXISTS idx_loans_patron ON loans(patron_id);
"""

# JSON (camelCase) <-> columna SQL
ITEM_COLS = {
    "id": "id", "collectionId": "collection_id", "type": "type", "title": "title", "creators": "creators",
    "isbn": "isbn", "publisher": "publisher", "publishDate": "publish_date", "length": "length",
    "description": "description", "cover": "cover", "tags": "tags", "status": "status", "rating": "rating",
    "notes": "notes", "copies": "copies", "group": "grp", "added": "added",
}
LOAN_COLS = {"id": "id", "itemId": "item_id", "patronId": "patron_id", "out": "out", "due": "due", "returned": "returned"}
PATRON_COLS = {"id": "id", "name": "name", "email": "email", "phone": "phone"}
COLLECTION_COLS = {"id": "id", "name": "name", "created": "created"}


class ApiError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status = status
        self.message = message


# ------------------------------------------------------------------ base de datos
class Database:
    def __init__(self, path):
        self.path = path
        self.lock = threading.Lock()
        self.conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self.conn.row_factory = sqlite3.Row
        self.conn.execute("PRAGMA foreign_keys = ON")
        self.conn.executescript(SCHEMA)
        if not self.conn.execute("SELECT 1 FROM collections LIMIT 1").fetchone():
            with self.tx():
                self._seed()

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
        if "tags" in out:
            out["tags"] = json.loads(out["tags"] or "[]")
        if out.get("patronId") is None and "patronId" in out:
            out["patronId"] = ""
        return out

    def state(self):
        return {
            "collections": [self.row_to(r, COLLECTION_COLS) for r in self.read("SELECT * FROM collections ORDER BY created, rowid")],
            "items": [self.row_to(r, ITEM_COLS) for r in self.read("SELECT * FROM items ORDER BY added DESC, rowid DESC")],
            "patrons": [self.row_to(r, PATRON_COLS) for r in self.read("SELECT * FROM patrons ORDER BY name COLLATE NOCASE")],
            "loans": [self.row_to(r, LOAN_COLS) for r in self.read("SELECT * FROM loans ORDER BY rowid")],
        }

    def health(self):
        self.read("SELECT 1")
        return {"status": "ok"}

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
        try:
            rating = round(min(5.0, max(0.0, float(it.get("rating") or 0))) * 2) / 2
            copies = max(1, int(it.get("copies") or 1))
        except (TypeError, ValueError):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Valoración o copias no válidas")
        text = lambda k, n=500: str(it.get(k) or "").strip()[:n]
        return {
            "collectionId": str(it.get("collectionId") or ""),
            "type": it["type"], "title": title[:500], "creators": text("creators"), "isbn": text("isbn", 40),
            "publisher": text("publisher"), "publishDate": text("publishDate", 40), "length": text("length", 40),
            "description": text("description", 5000), "cover": text("cover", 2000),
            "tags": json.dumps([str(t).strip()[:80] for t in tags if str(t).strip()], ensure_ascii=False),
            "status": it["status"], "rating": rating, "notes": text("notes", 5000), "copies": copies,
            "group": text("group"), "added": text("added", 40) or date.today().isoformat(),
        }

    def _insert_item(self, conn, data, id_=None):
        it = self.clean_item(data)
        if not conn.execute("SELECT 1 FROM collections WHERE id = ?", (it["collectionId"],)).fetchone():
            raise ApiError(HTTPStatus.BAD_REQUEST, "La colección no existe")
        it["id"] = id_ or new_id()
        cols = list(ITEM_COLS)
        conn.execute(
            f"INSERT INTO items ({', '.join(ITEM_COLS[c] for c in cols)}) VALUES ({', '.join('?' * len(cols))})",
            [it[c] for c in cols],
        )
        return it["id"]

    # -------------------------------------------------------------- colecciones
    def create_collection(self, data):
        name = str(data.get("name") or "").strip()[:80]
        if not name:
            raise ApiError(HTTPStatus.BAD_REQUEST, "El nombre es obligatorio")
        with self.tx() as c:
            if c.execute("SELECT COUNT(*) FROM collections").fetchone()[0] >= MAX_COLLECTIONS:
                raise ApiError(HTTPStatus.CONFLICT, f"Límite de {MAX_COLLECTIONS} colecciones")
            id_ = new_id()
            c.execute("INSERT INTO collections (id, name, created) VALUES (?, ?, datetime('now'))", (id_, name))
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
            if not c.execute("DELETE FROM collections WHERE id = ?", (id_,)).rowcount:
                raise ApiError(HTTPStatus.NOT_FOUND, "No encontrado")

    # -------------------------------------------------------------- ítems
    def create_item(self, data):
        with self.tx() as c:
            id_ = self._insert_item(c, data)
        return self.get("items", ITEM_COLS, id_)

    def create_items_bulk(self, data):
        items = data.get("items")
        if not isinstance(items, list) or not items:
            raise ApiError(HTTPStatus.BAD_REQUEST, "Se esperaba una lista de ítems")
        with self.tx() as c:
            ids = [self._insert_item(c, it) for it in items]
        marks = ",".join("?" * len(ids))
        rows = self.read(f"SELECT * FROM items WHERE id IN ({marks})", ids)
        by_id = {r["id"]: self.row_to(r, ITEM_COLS) for r in rows}
        return {"items": [by_id[i] for i in ids]}

    def update_item(self, id_, data):
        existing = self.get("items", ITEM_COLS, id_)
        it = self.clean_item(data, existing)
        with self.tx() as c:
            if not c.execute("SELECT 1 FROM collections WHERE id = ?", (it["collectionId"],)).fetchone():
                raise ApiError(HTTPStatus.BAD_REQUEST, "La colección no existe")
            cols = [k for k in ITEM_COLS if k != "id"]
            c.execute(
                f"UPDATE items SET {', '.join(ITEM_COLS[k] + ' = ?' for k in cols)} WHERE id = ?",
                [it[k] for k in cols] + [id_],
            )
        return self.get("items", ITEM_COLS, id_)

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
        item_id, patron_id = str(data.get("itemId") or ""), str(data.get("patronId") or "")
        out, due = valid_date(data.get("out")), valid_date(data.get("due"))
        if due < out:
            raise ApiError(HTTPStatus.BAD_REQUEST, "La devolución no puede ser anterior al préstamo")
        id_ = new_id()
        with self.tx() as c:
            if not c.execute("SELECT 1 FROM items WHERE id = ?", (item_id,)).fetchone():
                raise ApiError(HTTPStatus.BAD_REQUEST, "El ítem no existe")
            if not c.execute("SELECT 1 FROM patrons WHERE id = ?", (patron_id,)).fetchone():
                raise ApiError(HTTPStatus.BAD_REQUEST, "El usuario no existe")
            if c.execute("SELECT 1 FROM loans WHERE item_id = ? AND returned = ''", (item_id,)).fetchone():
                raise ApiError(HTTPStatus.CONFLICT, "El ítem ya está prestado")
            c.execute("INSERT INTO loans (id, item_id, patron_id, out, due) VALUES (?, ?, ?, ?, ?)",
                      (id_, item_id, patron_id, out, due))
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

    # -------------------------------------------------------------- import / reset
    def _wipe(self, c):
        for t in ("loans", "items", "patrons", "collections"):
            c.execute(f"DELETE FROM {t}")

    def import_all(self, data):
        if not isinstance(data.get("collections"), list) or not isinstance(data.get("items"), list):
            raise ApiError(HTTPStatus.BAD_REQUEST, "Archivo no válido: faltan colecciones o ítems")
        with self.tx() as c:
            self._wipe(c)
            for col in data["collections"][:MAX_COLLECTIONS]:
                name = str(col.get("name") or "").strip()[:80] or "Sin nombre"
                c.execute("INSERT INTO collections (id, name, created) VALUES (?, ?, datetime('now'))",
                          (str(col.get("id") or new_id()), name))
            for it in data["items"]:
                self._insert_item(c, it, str(it.get("id") or "") or None)
            for p in data.get("patrons") or []:
                c.execute("INSERT INTO patrons (id, name, email, phone) VALUES (?, ?, ?, ?)",
                          (str(p.get("id") or new_id()), str(p.get("name") or "Sin nombre"), str(p.get("email") or ""), str(p.get("phone") or "")))
            for l in data.get("loans") or []:
                if c.execute("SELECT 1 FROM items WHERE id = ?", (l.get("itemId"),)).fetchone():
                    patron = l.get("patronId") if c.execute("SELECT 1 FROM patrons WHERE id = ?", (l.get("patronId"),)).fetchone() else None
                    c.execute("INSERT INTO loans (id, item_id, patron_id, out, due, returned) VALUES (?, ?, ?, ?, ?, ?)",
                              (str(l.get("id") or new_id()), l["itemId"], patron, str(l.get("out") or ""), str(l.get("due") or ""), str(l.get("returned") or "")))
            if not c.execute("SELECT 1 FROM collections").fetchone():
                c.execute("INSERT INTO collections (id, name, created) VALUES (?, 'Mi colección', datetime('now'))", (new_id(),))

    def reset(self):
        with self.tx() as c:
            self._wipe(c)
            self._seed()

    def wipe(self):
        with self.tx() as c:
            self._wipe(c)
            c.execute("INSERT INTO collections (id, name, created) VALUES (?, 'Mi colección', datetime('now'))", (new_id(),))

    def _seed(self):
        c = self.conn
        c1, c2 = new_id(), new_id()
        c.execute("INSERT INTO collections (id, name, created) VALUES (?, 'Mis libros', datetime('now'))", (c1,))
        c.execute("INSERT INTO collections (id, name, created) VALUES (?, 'Juegos y películas', datetime('now', '+1 second'))", (c2,))
        books = [
            dict(title="Cien años de soledad", creators="Gabriel García Márquez", isbn="9780307474728", publisher="Vintage Español", publishDate="1967", length="432", tags=["novela", "realismo mágico"], status="completed", rating=5, description="La historia de la familia Buendía a lo largo de siete generaciones en el pueblo ficticio de Macondo."),
            dict(title="Don Quijote de la Mancha", creators="Miguel de Cervantes", isbn="9788420412146", publisher="Alfaguara", publishDate="1605", length="1376", tags=["clásico", "novela"], status="inprogress", rating=4.5),
            dict(title="Dune", creators="Frank Herbert", isbn="9780441172719", publisher="Ace", publishDate="1965", length="896", tags=["ciencia ficción"], status="completed", rating=4.5, group="Dune"),
            dict(title="Sapiens", creators="Yuval Noah Harari", isbn="9780062316097", publisher="Harper", publishDate="2015", length="464", tags=["ensayo", "historia"]),
            dict(title="El nombre del viento", creators="Patrick Rothfuss", isbn="9788401352836", publisher="Plaza & Janés", publishDate="2007", length="880", tags=["fantasía"], status="abandoned", rating=3),
            dict(title="1984", creators="George Orwell", isbn="9780451524935", publisher="Signet Classics", publishDate="1949", length="328", tags=["distopía", "clásico"], status="completed", rating=5),
        ]
        others = [
            dict(type="boardgame", title="Catan", creators="Klaus Teuber", publishDate="1995", length="90", tags=["estrategia"], status="completed", rating=4),
            dict(type="movie", title="El laberinto del fauno", creators="Guillermo del Toro", publishDate="2006", length="118", tags=["fantasía"], status="completed", rating=5),
            dict(type="videogame", title="The Legend of Zelda: Breath of the Wild", creators="Nintendo Switch", publishDate="2017", tags=["aventura"], status="inprogress", rating=5),
        ]
        for b in books:
            self._insert_item(c, {**b, "collectionId": c1})
        for o in others:
            self._insert_item(c, {**o, "collectionId": c2})
        for name, email in (("Ana López", "ana@example.com"), ("Carlos Ruiz", "carlos@example.com")):
            c.execute("INSERT INTO patrons (id, name, email) VALUES (?, ?, ?)", (new_id(), name, email))


def new_id():
    return uuid.uuid4().hex[:16]


def valid_date(v):
    s = str(v or "")
    try:
        return date.fromisoformat(s).isoformat()
    except ValueError:
        raise ApiError(HTTPStatus.BAD_REQUEST, f"Fecha no válida: {s!r}")


# ------------------------------------------------------------------ HTTP
def build_routes(db):
    R = []

    def route(method, pattern):
        def deco(fn):
            R.append((method, re.compile(f"^/api{pattern}$"), fn))
            return fn
        return deco

    route("GET", "/health")(lambda body: db.health())
    route("GET", "/state")(lambda body: db.state())
    route("GET", "/export")(lambda body: db.state())
    route("POST", "/collections")(lambda body: db.create_collection(body))
    route("PUT", "/collections/(?P<id>[\\w-]+)")(lambda body, id: db.update_collection(id, body))
    route("DELETE", "/collections/(?P<id>[\\w-]+)")(lambda body, id: db.delete_collection(id))
    route("POST", "/items")(lambda body: db.create_item(body))
    route("POST", "/items/bulk")(lambda body: db.create_items_bulk(body))
    route("PUT", "/items/(?P<id>[\\w-]+)")(lambda body, id: db.update_item(id, body))
    route("DELETE", "/items/(?P<id>[\\w-]+)")(lambda body, id: db.delete_item(id))
    route("POST", "/patrons")(lambda body: db.create_patron(body))
    route("DELETE", "/patrons/(?P<id>[\\w-]+)")(lambda body, id: db.delete_patron(id))
    route("POST", "/loans")(lambda body: db.create_loan(body))
    route("PUT", "/loans/(?P<id>[\\w-]+)")(lambda body, id: db.update_loan(id, body))
    route("POST", "/import")(lambda body: db.import_all(body))
    route("POST", "/reset")(lambda body: db.reset())
    route("POST", "/wipe")(lambda body: db.wipe())
    return R


class Handler(SimpleHTTPRequestHandler):
    routes = []
    credentials = None  # (usuario, contraseña) o None si no hay autenticación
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

    def do_GET(self):
        if not self.authorized():
            return
        if self.path.startswith("/api/"):
            return self.handle_api("GET")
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
        if not self.path.startswith("/api/"):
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
    Handler.routes = build_routes(db)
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
