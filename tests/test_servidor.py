"""Pruebas del servidor: reglas de los datos, migraciones, importación y API.

    python3 -m unittest discover -s tests -v
"""
import base64
import json
import sqlite3
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from contextlib import redirect_stdout
from io import StringIO
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402
from server import ApiError, Database  # noqa: E402


def silencio(fn, *a, **kw):
    """Las migraciones avisan por pantalla: en las pruebas no hace falta verlo."""
    with redirect_stdout(StringIO()):
        return fn(*a, **kw)


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.tmp.name) / "biblioteca.db")
        self.db = silencio(Database, self.path)
        self.db.wipe()      # sin los datos de ejemplo; quedan las colecciones por defecto
        cols = {c["type"]: c["id"] for c in self.db.state()["collections"]}
        self.libros, self.juegos = cols["book"], cols["boardgame"]

    def tearDown(self):
        self.db.conn.close()
        self.tmp.cleanup()

    def libro(self, **kw):
        return self.db.create_item({"collectionId": self.libros, "title": "Libro", **kw})


class TestEstadoDeLectura(Base):
    def test_sale_de_las_fechas(self):
        self.assertEqual(self.libro()["status"], "notbegun")
        self.assertEqual(self.libro(readStart="2026-01-02")["status"], "inprogress")
        self.assertEqual(self.libro(readStart="2026-01-02", readEnd="2026-02-01")["status"], "completed")
        self.assertEqual(self.libro(readEnd="2026-02-01")["status"], "completed")

    def test_el_estado_enviado_no_cuenta(self):
        self.assertEqual(self.libro(status="completed")["status"], "notbegun")

    def test_abandonado_tiene_prioridad(self):
        it = self.libro(status="abandoned", readStart="2026-01-02", readEnd="2026-02-01")
        self.assertEqual(it["status"], "abandoned")

    def test_fin_antes_que_inicio(self):
        with self.assertRaises(ApiError):
            self.libro(readStart="2026-03-01", readEnd="2026-02-01")

    def test_fecha_no_valida(self):
        with self.assertRaises(ApiError):
            self.libro(readStart="2026-13-01")

    def test_al_editar_se_recalcula(self):
        it = self.libro()
        it = self.db.update_item(it["id"], {"readStart": "2026-01-02"})
        self.assertEqual(it["status"], "inprogress")
        it = self.db.update_item(it["id"], {"readEnd": "2026-01-20"})
        self.assertEqual(it["status"], "completed")
        it = self.db.update_item(it["id"], {"readStart": "", "readEnd": ""})
        self.assertEqual(it["status"], "notbegun")

    def test_los_juegos_guardan_su_estado(self):
        it = self.db.create_item({"collectionId": self.juegos, "title": "Catan", "status": "completed"})
        self.assertEqual((it["type"], it["status"]), ("boardgame", "completed"))


class TestSeries(Base):
    def test_completa_vale_para_toda_la_serie(self):
        a = self.libro(title="Uno", group="Crónica del asesino de reyes")
        b = self.libro(title="Dos", group="cronica  del Asesino de reyes")   # misma serie
        self.assertEqual(a["seriesKey"], b["seriesKey"])
        self.db.update_item(a["id"], {"seriesComplete": True})
        self.assertIs(self.db.get_item(b["id"])["seriesComplete"], True)

    def test_un_libro_nuevo_hereda_el_estado_de_la_serie(self):
        self.libro(title="Uno", group="Dune", seriesComplete=True)
        self.assertIs(self.libro(title="Dos", group="Dune")["seriesComplete"], True)

    def test_serie_nueva_es_desconocida(self):
        self.assertIsNone(self.libro(group="Nueva")["seriesComplete"])   # la API la da como None

    def test_numero_en_la_serie(self):
        self.assertEqual(self.libro(group="S", seriesOrder="08,5")["seriesOrder"], "8.5")
        self.assertEqual(self.libro(group="S", seriesOrder="100.100")["seriesOrder"], "100.100")
        self.assertEqual(self.libro(seriesOrder="3")["seriesOrder"], "")   # sin serie no hay número
        for malo in ("1000", "1.2345", "uno", "-1"):
            with self.assertRaises(ApiError, msg=malo):
                self.libro(group="S", seriesOrder=malo)

    def test_posicion_por_campo_o_por_titulo(self):
        pos = server.series_position
        self.assertEqual(pos({"seriesOrder": "2.5", "title": "7- Otro"}), 2.5)
        self.assertEqual(pos({"seriesOrder": "", "title": "3- El temor de un hombre sabio"}), 3)
        self.assertEqual(pos({"seriesOrder": "", "title": "1.5 Relato"}), 1.5)
        self.assertIsNone(pos({"seriesOrder": "", "title": "1984"}))
        self.assertIsNone(pos({"seriesOrder": "", "title": "El hobbit"}))


class TestPrestamos(Base):
    def prestar(self, item_id, **kw):
        return self.db.create_loan({"itemId": item_id, "borrower": "Ana", "out": "2026-12-01",
                                    "due": "2026-12-20", **kw})

    def test_solo_libros_fisicos(self):
        with self.assertRaises(ApiError):
            self.prestar(self.libro()["id"])
        self.assertEqual(self.prestar(self.libro(physical=True)["id"])["borrower"], "Ana")

    def test_no_se_prestan_los_deseados(self):
        with self.assertRaises(ApiError):
            self.prestar(self.libro(physical=True, owned=False)["id"])

    def test_no_se_presta_dos_veces(self):
        it = self.libro(physical=True)
        loan = self.prestar(it["id"])
        with self.assertRaises(ApiError):
            self.prestar(it["id"])
        self.db.update_loan(loan["id"], {"returned": "2026-12-10"})
        self.prestar(it["id"])

    def test_prestado_no_pasa_a_digital(self):
        it = self.libro(physical=True)
        self.prestar(it["id"])
        with self.assertRaises(ApiError):
            self.db.update_item(it["id"], {"physical": False})

    def test_devolucion_antes_del_prestamo(self):
        with self.assertRaises(ApiError):
            self.prestar(self.libro(physical=True)["id"], due="2026-11-01")


class TestGrupos(Base):
    def test_el_tipo_lo_marca_la_coleccion(self):
        it = self.db.create_item({"collectionId": self.juegos, "title": "Catan", "type": "book"})
        self.assertEqual(it["type"], "boardgame")

    def test_no_se_mueve_a_otro_grupo(self):
        it = self.libro()
        with self.assertRaises(ApiError):
            self.db.update_item(it["id"], {"collectionId": self.juegos})

    def test_titulo_obligatorio(self):
        with self.assertRaises(ApiError):
            self.libro(title="  ")


class TestValores(unittest.TestCase):
    def test_series_key(self):
        self.assertEqual(server.series_key("  Crónica  del ASESINO "), "cronica del asesino")

    def test_series_state(self):
        st = server.series_state
        self.assertEqual([st(None), st(""), st(-1), st("desconocido")], [-1, -1, -1, -1])
        self.assertEqual([st(True), st(1), st("sí"), st(False), st(0), st("no")], [1, 1, 1, 0, 0, 0])

    def test_precio(self):
        self.assertEqual(server.clean_price("12,5 €"), "12.50")
        self.assertEqual(server.clean_price(""), "")
        for malo in ("doce", "-3", "100000"):
            with self.assertRaises(ApiError, msg=malo):
                server.clean_price(malo)

    def test_fechas(self):
        self.assertEqual(server.opt_date("2026-12-13T10:00"), "2026-12-13")
        self.assertEqual(server.opt_date(""), "")
        self.assertEqual(server.opt_date("13/12/2026", strict=False), "")
        with self.assertRaises(ApiError):
            server.opt_date("13/12/2026")


class TestExportarImportar(Base):
    def test_ida_y_vuelta(self):
        a = self.libro(title="Dune", group="Dune", seriesOrder="1", seriesComplete=True, physical=True,
                       readStart="2026-01-01", readEnd="2026-01-20", tags=["sf"], genres=["Ciencia ficción"])
        self.db.create_loan({"itemId": a["id"], "borrower": "Ana", "out": "2026-12-01", "due": "2026-12-20"})
        self.libro(title="Deseado", owned=False, price="9,95", wishPriority="high")
        antes = self.db.state()
        self.db.import_all(json.loads(json.dumps(antes)))
        despues = self.db.state()
        quita = lambda s: sorted((dict(i) for i in s["items"]), key=lambda i: i["id"])
        self.assertEqual(quita(antes), quita(despues))
        self.assertEqual(antes["loans"], despues["loans"])

    def test_importar_sustituye_todo(self):
        self.libro(title="Se va")
        self.db.import_all({"collections": [{"id": "c1", "name": "Mis libros", "type": "book"}],
                            "items": [{"collectionId": "c1", "title": "Se queda"}]})
        titulos = [i["title"] for i in self.db.state()["items"]]
        self.assertEqual(titulos, ["Se queda"])
        tipos = {c["type"] for c in self.db.state()["collections"]}
        self.assertEqual(tipos, {"book", "boardgame", "videogame"})   # se recrean las que faltan

    def test_copia_antigua_sin_fechas_de_lectura(self):
        self.db.import_all({"collections": [{"id": "c1", "name": "Libros", "type": "book"}], "items": [
            {"collectionId": "c1", "type": "book", "title": "Leído", "status": "completed", "added": "2024-05-01"},
            {"collectionId": "c1", "type": "book", "title": "Leyendo", "status": "inprogress", "added": "2024-06-01"},
            {"collectionId": "c1", "type": "movie", "title": "Película"},
        ]})
        items = {i["title"]: i for i in self.db.state()["items"]}
        self.assertNotIn("Película", items)
        self.assertEqual((items["Leído"]["status"], items["Leído"]["readEnd"]), ("completed", "2024-05-01"))
        self.assertEqual((items["Leyendo"]["status"], items["Leyendo"]["readStart"]), ("inprogress", "2024-06-01"))

    def test_archivo_no_valido(self):
        with self.assertRaises(ApiError):
            self.db.import_all({"items": []})


class TestMigraciones(unittest.TestCase):
    """Bases de datos de versiones anteriores: al abrirlas se ponen al día sin perder datos."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = str(Path(self.tmp.name) / "biblioteca.db")

    def tearDown(self):
        self.tmp.cleanup()

    def antigua(self, sql):
        c = sqlite3.connect(self.path)
        c.executescript(sql)
        c.commit()
        c.close()

    ITEMS_V1 = """
        CREATE TABLE items (id TEXT PRIMARY KEY, collection_id TEXT NOT NULL, type TEXT NOT NULL DEFAULT 'book',
          title TEXT NOT NULL, creators TEXT NOT NULL DEFAULT '', isbn TEXT NOT NULL DEFAULT '',
          publisher TEXT NOT NULL DEFAULT '', publish_date TEXT NOT NULL DEFAULT '', length TEXT NOT NULL DEFAULT '',
          description TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '', tags TEXT NOT NULL DEFAULT '[]',
          status TEXT NOT NULL DEFAULT 'notbegun', rating REAL NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
          copies INTEGER NOT NULL DEFAULT 1, grp TEXT NOT NULL DEFAULT '', added TEXT NOT NULL);
        CREATE TABLE patrons (id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT '',
          phone TEXT NOT NULL DEFAULT '');
        CREATE TABLE loans (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, patron_id TEXT, out TEXT NOT NULL,
          due TEXT NOT NULL, returned TEXT NOT NULL DEFAULT '');
    """

    def test_version_con_grupos_sin_fechas(self):
        self.antigua("CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL "
                     "DEFAULT 'book', created TEXT NOT NULL);" + self.ITEMS_V1 + """
            INSERT INTO collections VALUES ('c1', 'Libros', 'book', '2024-01-01');
            INSERT INTO items (id, collection_id, title, status, grp, added) VALUES
              ('a', 'c1', 'Leído', 'completed', 'Dune', '2024-05-01'),
              ('b', 'c1', 'Prestado', 'notbegun', '', '2024-05-02'),
              ('c', 'c1', 'Pendiente', 'notbegun', 'DUNE', '2024-05-03');
            INSERT INTO patrons VALUES ('p1', 'Ana', '', '');
            INSERT INTO loans VALUES ('l1', 'b', 'p1', '2024-06-01', '2024-06-30', '');
        """)
        db = silencio(Database, self.path)
        try:
            items = {i["id"]: i for i in db.state()["items"]}
            self.assertEqual((items["a"]["status"], items["a"]["readEnd"]), ("completed", "2024-05-01"))
            self.assertIs(items["b"]["physical"], True)          # prestado → físico
            self.assertIs(items["c"]["physical"], False)
            self.assertEqual(items["a"]["bookKind"], "novel")
            self.assertEqual(items["a"]["seriesKey"], items["c"]["seriesKey"])
            self.assertIsNone(items["a"]["seriesComplete"])   # sin marcar → desconocida
            self.assertIs(items["a"]["owned"], True)
            self.assertEqual(db.state()["loans"][0]["borrower"], "")
            self.assertEqual(db.conn.execute("PRAGMA user_version").fetchone()[0], 1)
        finally:
            db.conn.close()
        # abrirla otra vez no cambia nada
        db = silencio(Database, self.path)
        try:
            self.assertEqual({i["id"]: i for i in db.state()["items"]}, items)
        finally:
            db.conn.close()

    def test_version_sin_grupos_con_peliculas(self):
        self.antigua("CREATE TABLE collections (id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL);"
                     + self.ITEMS_V1 + """
            INSERT INTO collections VALUES ('c1', 'Todo', '2024-01-01');
            INSERT INTO items (id, collection_id, type, title, added) VALUES
              ('a', 'c1', 'book', 'Libro', '2024-01-01'),
              ('b', 'c1', 'boardgame', 'Juego', '2024-01-01'),
              ('m', 'c1', 'movie', 'Película', '2024-01-01');
        """)
        db = silencio(Database, self.path)
        try:
            st = db.state()
            self.assertEqual(sorted(i["title"] for i in st["items"]), ["Juego", "Libro"])
            tipo_col = {c["id"]: c["type"] for c in st["collections"]}
            for it in st["items"]:
                self.assertEqual(tipo_col[it["collectionId"]], it["type"])   # colecciones separadas
            copias = list(Path(self.tmp.name).glob("biblioteca-antes-de-grupos-*.json"))
            self.assertEqual(len(copias), 1)
            self.assertIn("Película", copias[0].read_text(encoding="utf-8"))
        finally:
            db.conn.close()

    def test_base_nueva_con_datos_de_ejemplo(self):
        db = silencio(Database, self.path)
        try:
            st = db.state()
            self.assertEqual({c["type"] for c in st["collections"]}, {"book", "boardgame", "videogame"})
            self.assertTrue(st["items"])
        finally:
            db.conn.close()


class TestApi(Base):
    """Servidor HTTP real en un puerto libre."""

    def arrancar(self, credenciales=None):
        handler = type("H", (server.Handler,), {"routes": server.build_routes(self.db),
                                               "covers_dir": self.db.covers_dir,
                                               "credentials": credenciales,
                                               "log_message": lambda *a: None})
        self.srv = server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.addCleanup(self.srv.server_close)
        self.addCleanup(self.srv.shutdown)
        self.url = "http://127.0.0.1:%d" % self.srv.server_address[1]

    def pedir(self, metodo, ruta, cuerpo=None, auth=None):
        req = urllib.request.Request(self.url + ruta, method=metodo,
                                     data=json.dumps(cuerpo).encode() if cuerpo is not None else None,
                                     headers={"Content-Type": "application/json"})
        if auth:
            req.add_header("Authorization", "Basic " + base64.b64encode(auth.encode()).decode())
        try:
            with urllib.request.urlopen(req, timeout=5) as r:
                return r.status, json.loads(r.read() or b"null")
        except urllib.error.HTTPError as e:
            cuerpo = e.read()
            try:
                return e.code, json.loads(cuerpo or b"null")
            except ValueError:      # p. ej. la página 401 de la autenticación
                return e.code, cuerpo.decode(errors="replace")

    def test_sin_contrasena(self):
        self.arrancar()
        st, it = self.pedir("POST", "/api/items", {"collectionId": self.libros, "title": "Dune"})
        self.assertEqual((st, it["title"]), (200, "Dune"))
        st, _ = self.pedir("PUT", "/api/items/" + it["id"], {"readStart": "2026-01-01"})
        self.assertEqual(st, 200)
        st, estado = self.pedir("GET", "/api/state")
        self.assertEqual(estado["items"][0]["status"], "inprogress")

    def test_errores_en_json(self):
        self.arrancar()
        st, err = self.pedir("POST", "/api/items", {"collectionId": self.libros, "title": ""})
        self.assertEqual(st, 400)
        self.assertIn("título", json.dumps(err, ensure_ascii=False))
        st, _ = self.pedir("GET", "/api/items/no-existe")
        self.assertIn(st, (404, 405))

    def test_ficheros_de_la_web(self):
        self.arrancar()
        for ruta, tipo in (("/", "text/html"), ("/sw.js", "javascript"),
                           ("/manifest.webmanifest", "application/manifest+json"), ("/icon-512.png", "image/png")):
            with urllib.request.urlopen(self.url + ruta, timeout=5) as r:
                self.assertIn(tipo, r.headers["Content-Type"], ruta)
                self.assertEqual(r.headers["Cache-Control"], "no-cache", ruta)   # siempre la última versión
        for ruta in ("/server.py", "/data/biblioteca.db", "/../server.py", "/.env"):
            with self.assertRaises(urllib.error.HTTPError, msg=ruta) as e:
                urllib.request.urlopen(self.url + ruta, timeout=5)
            self.assertEqual(e.exception.code, 404, ruta)

    def test_el_manifiesto_apunta_a_iconos_que_existen(self):
        raiz = Path(server.__file__).resolve().parent
        man = json.loads((raiz / "manifest.webmanifest").read_text(encoding="utf-8"))
        for icono in man["icons"]:
            self.assertIn("/" + icono["src"], server.STATIC_FILES)
            self.assertTrue((raiz / icono["src"]).is_file(), icono["src"])

    def test_con_contrasena(self):
        self.arrancar(("ana", "secreta"))
        self.assertEqual(self.pedir("GET", "/api/health")[0], 200)     # el healthcheck no la pide
        self.assertEqual(self.pedir("GET", "/api/state")[0], 401)
        self.assertEqual(self.pedir("GET", "/api/state", auth="ana:mala")[0], 401)
        self.assertEqual(self.pedir("GET", "/api/state", auth="ana:secreta")[0], 200)


if __name__ == "__main__":
    unittest.main()
