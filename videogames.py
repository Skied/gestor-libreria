"""Metadatos de videojuegos: búsqueda por nombre en IGDB (https://www.igdb.com, de Twitch).

IGDB es gratis para uso no comercial. Pide una aplicación registrada en Twitch
(https://dev.twitch.tv/console): con su Client ID y su secreto
(BIBLIOTECA_IGDB_CLIENT_ID y BIBLIOTECA_IGDB_CLIENT_SECRET) el servidor pide un token que
caduca cada ~2 meses y lo renueva solo. Límite: 4 consultas por segundo.

Da título, plataformas, desarrolladora y editora, fecha, descripción (en inglés), carátula,
géneros y temas, y la duración («time to beat»). No busca por código de barras.
Solo usa la biblioteca estándar de Python.
"""
import json
import threading
import time
import urllib.parse
from datetime import datetime, timezone

from metadata import SourceError, _clean_text, _request, _uniq, title_matches

COVER = "https://images.igdb.com/igdb/image/upload/{size}/{id}.jpg"


def _candidate(g):
    img = (g.get("cover") or {}).get("image_id")
    return {"igdbId": int(g["id"]), "name": g.get("name") or "", "year": _date(g.get("first_release_date"))[:4],
            "platforms": ", ".join(p.get("name", "") for p in g.get("platforms") or [] if p.get("name")),
            "thumb": COVER.format(size="t_cover_small", id=img) if img else "",
            "image": COVER.format(size="t_cover_big_2x", id=img) if img else "",
            "url": g.get("url") or f"https://www.igdb.com/search?q={urllib.parse.quote(g.get('name') or '')}"}


def _date(ts):
    try:
        return datetime.fromtimestamp(int(ts), tz=timezone.utc).date().isoformat()
    except (TypeError, ValueError, OverflowError, OSError):
        return ""


def _quote(text):
    """Texto para la consulta de IGDB (entre comillas dobles)."""
    return '"' + str(text).replace("\\", " ").replace('"', " ").strip()[:200] + '"'


class IGDB:
    id, name = "igdb", "IGDB"
    TOKEN_URL = "https://id.twitch.tv/oauth2/token"
    API = "https://api.igdb.com/v4"
    GAP = 0.26          # 4 consultas por segundo como máximo

    def __init__(self, client_id="", secret="", request=_request):
        self.client_id, self.secret = (client_id or "").strip(), (secret or "").strip()
        self.request = request
        self.lock = threading.Lock()
        self.token, self.expires, self.last = "", 0.0, 0.0

    def configured(self):
        return bool(self.client_id and self.secret)

    def _new_token(self):
        q = urllib.parse.urlencode({"client_id": self.client_id, "client_secret": self.secret,
                                    "grant_type": "client_credentials"})
        status, _, _, body = self.request(f"{self.TOKEN_URL}?{q}", data=b"")
        if status in (400, 401, 403):
            raise SourceError("Client ID o secreto de IGDB (Twitch) no válidos")
        if status >= 400:
            raise SourceError(f"no se pudo obtener el token de Twitch (HTTP {status})")
        try:
            res = json.loads(body)
            self.token = res["access_token"]
            self.expires = time.time() + int(res.get("expires_in", 3600)) - 300   # margen de 5 minutos
        except (ValueError, KeyError):
            raise SourceError("respuesta no válida de Twitch")

    def query(self, endpoint, body):
        """Consulta en el lenguaje de IGDB (apicalypse). Renueva el token si ha caducado."""
        if not self.configured():
            raise SourceError("faltan BIBLIOTECA_IGDB_CLIENT_ID y BIBLIOTECA_IGDB_CLIENT_SECRET")
        with self.lock:
            for attempt in range(2):
                if not self.token or time.time() >= self.expires:
                    self._new_token()
                wait = self.last + self.GAP - time.time()
                if wait > 0:
                    time.sleep(wait)
                self.last = time.time()
                status, _, _, raw = self.request(f"{self.API}/{endpoint}", data=body.encode(), headers={
                    "Client-ID": self.client_id, "Authorization": f"Bearer {self.token}", "Accept": "application/json"})
                if status == 401 and attempt == 0:   # token revocado o caducado antes de tiempo
                    self.token = ""
                    continue
                break
        if status == 429:
            raise SourceError("límite de consultas de IGDB alcanzado (429)")
        if status in (401, 403):
            raise SourceError(f"IGDB rechaza las credenciales ({status})")
        if status >= 400:
            raise SourceError(f"error HTTP {status} en IGDB")
        try:
            return json.loads(raw)
        except ValueError:
            raise SourceError("respuesta no válida de IGDB")

    def search(self, text, limit=10):
        games = self.query("games", f"search {_quote(text)}; fields name,first_release_date,cover.image_id,"
                                    f"platforms.name,url; limit {int(limit)};")
        out = [_candidate(g) for g in games if g.get("id")]
        # primero las coincidencias de título (la búsqueda de IGDB ya ordena por relevancia)
        out.sort(key=lambda c: not title_matches(text, c["name"]))
        return out

    def game(self, igdb_id):
        rows = self.query("games", "fields name,summary,first_release_date,cover.image_id,platforms.name,url,"
                                   "genres.name,themes.name,involved_companies.company.name,"
                                   "involved_companies.developer,involved_companies.publisher;"
                                   f" where id = {int(igdb_id)};")
        if not rows:
            return None
        g = rows[0]
        companies = g.get("involved_companies") or []
        names = lambda key: [c["company"]["name"] for c in companies if c.get(key) and (c.get("company") or {}).get("name")]
        publisher = (names("publisher") or names("developer") or [""])[0]
        img = (g.get("cover") or {}).get("image_id")
        data = {
            "title": g.get("name") or "",
            "creators": ", ".join(p["name"] for p in g.get("platforms") or [] if p.get("name")),
            "publisher": publisher,
            "publishDate": _date(g.get("first_release_date")),
            "description": _clean_text(g.get("summary")),
            "cover": COVER.format(size="t_cover_big_2x", id=img) if img else "",
            "genres": _uniq([x["name"] for x in (g.get("genres") or []) + (g.get("themes") or []) if x.get("name")], limit=8),
            "igdbId": int(g["id"]),
            "igdbUrl": g.get("url") or "",
        }
        try:
            data["length"] = self.hours(igdb_id)
        except SourceError:
            data["length"] = ""        # la duración es un extra: sin ella sigue valiendo lo demás
        return data

    def hours(self, igdb_id):
        """Horas para terminarlo. IGDB da tres medias de sus usuarios: «hastily» (rápida),
        «normally» y «completely». La rápida es la más parecida a «historia principal»
        (Hades: 39 h frente a 70 h la normal); si no hay, la normal y después la completa."""
        rows = self.query("game_time_to_beats", f"fields normally,hastily,completely; where game_id = {int(igdb_id)};")
        if not rows:
            return ""
        r = rows[0]
        secs = r.get("hastily") or r.get("normally") or r.get("completely")
        return str(max(1, round(secs / 3600))) if secs else ""


def source_from_env(env):
    return IGDB(env("BIBLIOTECA_IGDB_CLIENT_ID", ""), env("BIBLIOTECA_IGDB_CLIENT_SECRET", ""))


def lookup(igdb, title="", igdb_id=None, search=""):
    """Busca un videojuego por nombre. Con un candidato claro (o igdb_id) devuelve sus datos;
    si no, la lista de candidatos para que el usuario elija y se vuelva a llamar con igdb_id.
    Mismo formato que boardgames.lookup: data, from, sources y candidates."""
    entry = {"id": igdb.id, "name": igdb.name}
    data, cands, chosen = {}, [], None
    if not igdb.configured():
        entry["status"] = "not_configured"
    else:
        try:
            if igdb_id:
                chosen = int(igdb_id)
            else:
                text = search or title
                cands = igdb.search(text) if text else []
                exact = [c for c in cands if title_matches(text, c["name"])]
                # sin búsqueda escrita (completar metadatos de una ficha), una sola coincidencia vale
                if title and not search and len(exact) == 1:
                    chosen = exact[0]["igdbId"]
            if chosen:
                full = igdb.game(chosen)
                if full:
                    data = {k: v for k, v in full.items() if v not in ("", [], None)}
                    entry.update(status="found", fields=[k for k in data if k not in ("igdbId", "igdbUrl")])
                else:
                    chosen = None
                    entry["status"] = "not_found"
            else:
                entry["status"] = "found" if cands else "not_found"
        except SourceError as e:
            entry.update(status="error", error=str(e))
            chosen = None
    return {"data": data, "from": {k: igdb.name for k in data}, "sources": [entry],
            "candidates": [] if chosen else cands[:8], "igdbId": chosen,
            "igdbUrl": data.get("igdbUrl", "")}
