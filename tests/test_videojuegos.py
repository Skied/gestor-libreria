"""Pruebas de videogames.py (IGDB) sin conexión: un IGDB falso responde a las consultas.

    python3 -m unittest discover -s tests -v
"""
import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import videogames as vg  # noqa: E402
from metadata import SourceError  # noqa: E402

HADES = {"id": 113112, "name": "Hades", "first_release_date": 1600387200, "url": "https://www.igdb.com/games/hades--1",
         "cover": {"image_id": "co39vc"}, "platforms": [{"name": "PC"}, {"name": "Nintendo Switch"}]}
HADES_II = {"id": 251018, "name": "Hades II", "first_release_date": 1715212800, "platforms": [{"name": "PC"}]}
HADES_FULL = {**HADES, "summary": "<p>Desafía al dios de los muertos.</p>",
              "genres": [{"name": "Role-playing (RPG)"}, {"name": "Hack and slash/Beat 'em up"}],
              "themes": [{"name": "Action"}, {"name": "Fantasy"}],
              "involved_companies": [{"company": {"name": "Supergiant Games"}, "developer": True, "publisher": True},
                                     {"company": {"name": "Private Division"}, "developer": False, "publisher": False}]}


class Falso:
    """Imita Twitch (token) e IGDB (games, game_time_to_beats)."""

    def __init__(self, tiempo=True, token_status=200, caducar_una_vez=False):
        self.tiempo, self.token_status, self.caducar = tiempo, token_status, caducar_una_vez
        self.tokens, self.consultas = 0, []

    def __call__(self, url, data=None, headers=None, **kw):
        if url.startswith(vg.IGDB.TOKEN_URL):
            self.tokens += 1
            if self.token_status != 200:
                return self.token_status, {}, url, b'{"message":"invalid client"}'
            return 200, {}, url, json.dumps({"access_token": f"tok{self.tokens}", "expires_in": 5000000}).encode()
        body = data.decode()
        self.consultas.append((url.rsplit("/", 1)[1], body, headers["Authorization"]))
        if self.caducar:
            self.caducar = False
            return 401, {}, url, b""
        if url.endswith("/game_time_to_beats"):
            rows = [{"normally": 75600, "hastily": 50000}] if self.tiempo else []
        elif body.startswith("search"):
            rows = [HADES_II, HADES] if '"hades"' in body.lower() else []
        else:
            rows = [HADES_FULL] if "where id = 113112" in body else []
        return 200, {}, url, json.dumps(rows).encode()


def igdb(**kw):
    i = vg.IGDB("cliente", "secreto", request=Falso(**kw))
    i.GAP = 0
    return i


class TestIGDB(unittest.TestCase):
    def test_sin_configurar(self):
        r = vg.lookup(vg.IGDB("", ""), search="Hades")
        self.assertEqual(r["sources"][0]["status"], "not_configured")
        self.assertEqual((r["data"], r["candidates"]), ({}, []))

    def test_buscar_da_candidatos_con_caratula_y_plataformas(self):
        r = vg.lookup(igdb(), search="Hades")
        self.assertIsNone(r["igdbId"])               # buscando a mano, siempre se elige
        primero = r["candidates"][0]
        self.assertEqual(primero["name"], "Hades")   # la coincidencia exacta va delante
        self.assertEqual((primero["year"], primero["platforms"]), ("2020", "PC, Nintendo Switch"))
        self.assertIn("t_cover_small/co39vc.jpg", primero["thumb"])
        self.assertIn("t_cover_big_2x/co39vc.jpg", primero["image"])

    def test_elegido_da_la_ficha_completa(self):
        r = vg.lookup(igdb(), igdb_id=113112)
        d = r["data"]
        self.assertEqual(d["title"], "Hades")
        self.assertEqual(d["creators"], "PC, Nintendo Switch")        # el campo «Plataforma»
        self.assertEqual(d["publisher"], "Supergiant Games")
        self.assertEqual(d["publishDate"], "2020-09-18")
        self.assertEqual(d["length"], "14")                            # la rápida: 50 000 s → 14 h
        self.assertEqual(d["description"], "Desafía al dios de los muertos.")
        self.assertEqual(d["genres"], ["Role-playing (RPG)", "Hack and slash/Beat 'em up", "Action", "Fantasy"])
        self.assertEqual(r["from"]["title"], "IGDB")
        self.assertEqual(r["candidates"], [])

    def test_sin_duracion_sigue_valiendo(self):
        d = vg.lookup(igdb(tiempo=False), igdb_id=113112)["data"]
        self.assertNotIn("length", d)
        self.assertEqual(d["title"], "Hades")

    def test_completar_ficha_con_una_sola_coincidencia(self):
        r = vg.lookup(igdb(), title="Hades")      # «Hades II» no coincide con «Hades»
        self.assertEqual(r["igdbId"], 113112)
        self.assertEqual(r["data"]["publisher"], "Supergiant Games")

    def test_nada_encontrado(self):
        r = vg.lookup(igdb(), search="zzz")
        self.assertEqual((r["sources"][0]["status"], r["candidates"]), ("not_found", []))

    def test_credenciales_malas(self):
        r = vg.lookup(igdb(token_status=400), search="Hades")
        self.assertEqual(r["sources"][0]["status"], "error")
        self.assertIn("no válidos", r["sources"][0]["error"])

    def test_token_se_reutiliza_y_se_renueva_si_caduca(self):
        i = igdb()
        i.search("Hades")
        i.search("Hades")
        self.assertEqual(i.request.tokens, 1)
        i.expires = 0                              # ha caducado
        i.search("Hades")
        self.assertEqual(i.request.tokens, 2)
        self.assertEqual(i.request.consultas[-1][2], "Bearer tok2")

    def test_token_revocado_se_pide_otro(self):
        i = igdb(caducar_una_vez=True)
        self.assertEqual(i.search("Hades")[0]["name"], "Hades")
        self.assertEqual(i.request.tokens, 2)

    def test_comillas_en_la_busqueda(self):
        i = igdb()
        i.search('Assassin"s Creed; fields *')
        consulta = i.request.consultas[-1][1]
        self.assertTrue(consulta.startswith('search "Assassin s Creed; fields *";'))

    def test_error_429(self):
        def limitado(url, data=None, headers=None, **kw):
            if url.startswith(vg.IGDB.TOKEN_URL):
                return 200, {}, url, b'{"access_token":"t","expires_in":9999}'
            return 429, {}, url, b""
        i = vg.IGDB("c", "s", request=limitado)
        with self.assertRaises(SourceError):
            i.search("Hades")


if __name__ == "__main__":
    unittest.main()
