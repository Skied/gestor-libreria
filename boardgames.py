"""Metadatos de juegos de mesa: GameUPC (código de barras → BoardGameGeek) y la API XML de BGG.

- GameUPC (https://gameupc.com) traduce un EAN/UPC a uno o varios juegos de BGG, con
  nombre, año, imagen y un grado de confianza. Base de datos colaborativa: no están todos.
  Sin configurar usa su entorno de pruebas («test»), que funciona con una clave pública.
- BoardGameGeek da diseñadores, editorial, duración, descripción y categorías, y permite
  buscar por nombre. Exige un token de aplicación registrada (BIBLIOTECA_BGG_TOKEN).

Solo usa la biblioteca estándar de Python.
"""
import re
import time
import urllib.parse
import xml.etree.ElementTree as ET

from metadata import SourceError, _clean_text, _json, _request, _uniq, title_matches

GAMEUPC_TEST_URL = "https://api.gameupc.com/test"
GAMEUPC_TEST_KEY = "test_test_test_test_test"


def _candidate(bgg_id, name, year="", thumb="", image="", confidence=None):
    return {"bggId": int(bgg_id), "name": name or "", "year": str(year or ""), "thumb": thumb or "",
            "image": image or "", "confidence": confidence, "url": f"https://boardgamegeek.com/boardgame/{int(bgg_id)}"}


class GameUPC:
    id, name = "gameupc", "GameUPC"

    def __init__(self, key="", url=""):
        self.url = (url or GAMEUPC_TEST_URL).rstrip("/")
        self.key = key or (GAMEUPC_TEST_KEY if self.url == GAMEUPC_TEST_URL else "")

    def configured(self):
        return bool(self.url and self.key)

    def lookup(self, upc, search=""):
        """Devuelve (verificado, candidatos)."""
        upc = re.sub(r"\D", "", str(upc or ""))
        if not upc:
            return False, []
        q = "?" + urllib.parse.urlencode({"search": search}) if search else ""
        res = _json(f"{self.url}/upc/{upc}{q}", headers={"x-api-key": self.key})
        if not res:
            return False, []
        cands = [_candidate(b["id"], b.get("name"), b.get("published"), b.get("thumbnail_url"), b.get("image_url"), b.get("confidence"))
                 for b in res.get("bgg_info") or [] if b.get("id")]
        return res.get("bgg_info_status") == "verified", cands


class BGG:
    id, name = "bgg", "BoardGameGeek"
    URL = "https://boardgamegeek.com/xmlapi2"

    def __init__(self, token=""):
        token = (token or "").strip()
        self.token = token if not token or token.lower().startswith("bearer ") else f"Bearer {token}"

    def configured(self):
        return bool(self.token)

    def _xml(self, path, params):
        url = f"{self.URL}/{path}?" + urllib.parse.urlencode(params)
        for attempt in range(3):
            status, _, _, body = _request(url, headers={"Authorization": self.token, "Accept": "application/xml, text/xml"})
            if status == 202 and attempt < 2:   # BGG encola la petición: hay que repetirla
                time.sleep(2)
                continue
            break
        if status in (401, 403):
            raise SourceError(f"token de BGG no válido ({status})")
        if status == 429:
            raise SourceError("límite de consultas de BGG alcanzado (429)")
        if status >= 400 or status == 202:
            raise SourceError(f"error HTTP {status}")
        try:
            return ET.fromstring(body)
        except ET.ParseError:
            raise SourceError("respuesta no válida")

    def search(self, query, limit=12):
        root = self._xml("search", {"query": query, "type": "boardgame"})
        out = []
        for it in root.findall("item"):
            name = it.find("name")
            year = it.find("yearpublished")
            out.append(_candidate(it.get("id"), name.get("value") if name is not None else "",
                                  year.get("value") if year is not None else ""))
        # primero las coincidencias de título, luego las más recientes
        out.sort(key=lambda c: (not title_matches(query, c["name"]), -(int(c["year"]) if c["year"].isdigit() else 0)))
        return out[:limit]

    def thing(self, bgg_id):
        root = self._xml("thing", {"id": int(bgg_id)})
        it = root.find("item")
        if it is None:
            return None
        val = lambda tag: (it.find(tag).get("value") if it.find(tag) is not None else "") or ""
        links = lambda kind: [l.get("value") for l in it.findall("link") if l.get("type") == kind]
        name = next((n.get("value") for n in it.findall("name") if n.get("type") == "primary"), "")
        length = val("playingtime") if val("playingtime") not in ("", "0") else val("maxplaytime")
        publishers = [p for p in links("boardgamepublisher") if p != "(Unknown)"]
        return {
            "title": name,
            "creators": ", ".join([d for d in links("boardgamedesigner") if d != "(Uncredited)"][:6]),
            "publisher": publishers[0] if publishers else "",
            "publishDate": val("yearpublished") if val("yearpublished") not in ("", "0") else "",
            "length": length if length not in ("", "0") else "",
            "description": _clean_text(it.findtext("description")),
            "cover": (it.findtext("image") or "").strip(),
            "genres": _uniq(links("boardgamecategory"), limit=8),
            "players": "–".join(dict.fromkeys(v for v in (val("minplayers"), val("maxplayers")) if v not in ("", "0"))),
            "bggId": int(bgg_id),
        }


def sources_from_env(env):
    return GameUPC(env("BIBLIOTECA_GAMEUPC_KEY", ""), env("BIBLIOTECA_GAMEUPC_URL", "")), BGG(env("BIBLIOTECA_BGG_TOKEN", ""))


def lookup(gameupc, bgg, upc="", title="", bgg_id=None, search=""):
    """Busca un juego de mesa. Si hay un candidato claro devuelve sus datos; si no, la lista
    de candidatos para que el usuario elija (y se vuelve a llamar con bgg_id).
    Formato compatible con metadata.lookup: data, from, sources, más candidates y bggId."""
    upc = re.sub(r"\D", "", str(upc or ""))
    report, cands, chosen = [], [], None
    gu = {"id": gameupc.id, "name": gameupc.name}
    bg = {"id": bgg.id, "name": bgg.name}
    report += [gu, bg]
    if not gameupc.configured():
        gu["status"] = "not_configured"
    elif upc:
        try:
            verified, found = gameupc.lookup(upc, search)
            cands += found
            gu["status"] = "found" if found else "not_found"
            if found and verified and not bgg_id:
                chosen = found[0]
                gu["note"] = "verificado"
        except SourceError as e:
            gu.update(status="error", error=str(e))
    else:
        gu["status"] = "skipped"
    if not bgg.configured():
        bg["status"] = "not_configured"
    if bgg_id:
        chosen = next((c for c in cands if c["bggId"] == int(bgg_id)), None) or _candidate(bgg_id, "")
    elif not chosen and bgg.configured() and (search or (title and not cands)):
        try:
            found = bgg.search(search or title)
            known = {c["bggId"] for c in cands}
            cands += [c for c in found if c["bggId"] not in known]
            if not found:
                bg["status"] = "not_found"
            elif title and not upc and title_matches(title, found[0]["name"]) and \
                    sum(title_matches(title, c["name"]) for c in found) == 1:
                chosen = found[0]     # una sola coincidencia exacta de título: se da por buena
        except SourceError as e:
            bg.update(status="error", error=str(e))
    data, origin = {}, {}
    if chosen:
        base = {"title": chosen["name"], "publishDate": chosen["year"], "cover": chosen["image"]}
        for k, v in base.items():
            if v:
                data[k], origin[k] = v, gameupc.name
        if bgg.configured():
            try:
                full = bgg.thing(chosen["bggId"])
                if full:
                    added = []
                    for k, v in full.items():
                        if v and k not in ("bggId",):
                            data[k], origin[k] = v, bgg.name
                            added.append(k)
                    bg.update(status="found", fields=added)
                else:
                    bg["status"] = "not_found"
            except SourceError as e:
                bg.update(status="error", error=str(e))
        if gu.get("status") == "found":
            gu["fields"] = [k for k, v in origin.items() if v == gameupc.name]
    bg.setdefault("status", "skipped")
    return {"data": data, "from": origin, "sources": report, "candidates": [] if chosen else cands[:6],
            "bggId": chosen["bggId"] if chosen else None, "bggUrl": chosen["url"] if chosen else ""}
