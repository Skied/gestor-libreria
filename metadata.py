"""Búsqueda de metadatos de libros en cascada y almacenamiento de portadas.

Orden: Open Library (siempre) → Google Books → Hardcover → Calibre-Web.
Solo se consultan los servicios configurados (variables de entorno) y solo
mientras falte algún dato importante (portada, géneros, descripción…).

Solo usa la biblioteca estándar de Python.
"""
import difflib
import hashlib
import html
import http.cookiejar
import json
import os
import re
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

UA = "Biblioteca/1.0 (catalogo personal; +https://github.com/Skied/gestor-libreria)"
TIMEOUT = 15
MAX_COVER_BYTES = 8 * 1024 * 1024

# Campos que puede aportar una fuente (mismos nombres que la API de ítems)
FIELDS = ("title", "creators", "isbn", "publisher", "publishDate", "length", "description",
          "cover", "genres", "group", "seriesOrder", "hcSeriesId", "seriesDone")
# hcSeriesId: id de la serie en Hardcover · seriesDone: Hardcover la da por completada

# Tipo de libro deducido de los géneros encontrados («Light Novel» → novela ligera…)
KIND_HINTS = (("light_novel", ("light novel", "novela ligera", "light novels", "ranobe")),
              ("manga", ("manga", "manhwa", "manhua")),
              ("comic", ("comic", "comics", "cómic", "cómics", "graphic novel", "graphic novels", "novela gráfica")))


def guess_kind(genres):
    text = " | ".join(str(g).lower() for g in genres or [])
    for kind, words in KIND_HINTS:
        if any(re.search(r"\b" + re.escape(w) + r"\b", text) for w in words):
            return kind
    return ""
# La cascada sigue mientras falte alguno de estos
WANTED = ("cover", "genres", "description", "length", "publisher", "publishDate")
WEAK_GENRES = {"google"}  # fuentes cuyos géneros solo valen si no hay otros


class SourceError(Exception):
    pass


# ------------------------------------------------------------------ HTTP
def _request(url, *, data=None, headers=None, opener=None, timeout=TIMEOUT, limit=2 * 1024 * 1024):
    h = {"User-Agent": UA, "Accept": "application/json, text/html;q=0.9, */*;q=0.5"}
    h.update(headers or {})
    req = urllib.request.Request(url, data=data, headers=h)
    try:
        with (opener or urllib.request.build_opener()).open(req, timeout=timeout) as r:
            return r.status, r.headers, r.geturl(), r.read(limit + 1)[:limit + 1]
    except urllib.error.HTTPError as e:
        return e.code, e.headers, url, e.read(4096) if e.fp else b""
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        raise SourceError(f"sin conexión ({getattr(e, 'reason', e)})")


def _json(url, **kw):
    status, _, _, body = _request(url, **kw)
    if status == 429:
        raise SourceError("límite de consultas alcanzado (429)")
    if status in (401, 403):
        raise SourceError(f"acceso denegado ({status}): revisa la clave o el token")
    if status == 404:
        return None
    if status >= 400:
        raise SourceError(f"error HTTP {status}")
    try:
        return json.loads(body)
    except ValueError:
        raise SourceError("respuesta no válida")


def _clean_text(s):
    s = html.unescape(re.sub(r"<[^>]+>", " ", str(s or "")))
    return re.sub(r"\s+", " ", s).strip()[:5000]


def _year(s):
    m = re.search(r"\d{4}(-\d{2}(-\d{2})?)?", str(s or ""))
    return m.group(0) if m else ""


def _pages(n):
    try:
        n = int(n)
        return str(n) if n > 0 else ""
    except (TypeError, ValueError):
        return ""


GENRE_FIX = {"litrpg": "LitRPG", "gamelit": "GameLit", "ya": "YA", "lgbtq": "LGBTQ", "lgbtq+": "LGBTQ+", "sci-fi": "Sci-Fi"}


def _genre(g):
    g = str(g or "")
    g = re.sub(r"\s*\([^)]*\)", "", g)            # «LitRPG (Literary Role-Playing Game)» → «LitRPG»
    g = re.sub(r"[\[\]\"']", "", g)              # restos como «["Adventure"]»
    g = re.sub(r"\s+", " ", g).strip()
    if g.lower() in GENRE_FIX:
        return GENRE_FIX[g.lower()]
    return g[:1].upper() + g[1:] if g == g.lower() else g


def _uniq(items, limit=8):
    out, seen = [], set()
    for x in items:
        x = re.sub(r"\s+", " ", str(x or "")).strip()
        if x and x.lower() not in seen:
            seen.add(x.lower())
            out.append(x)
    return out[:limit]


# ------------------------------------------------------------------ ISBN
def valid_isbn(s):
    """ISBN-10/13 limpio y con dígito de control correcto, o ""."""
    s = re.sub(r"[^0-9Xx]", "", str(s or "")).upper()
    if len(s) == 13 and s.isdigit():
        return s if sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(s)) % 10 == 0 else ""
    if len(s) == 10 and s[:9].isdigit() and (s[9].isdigit() or s[9] == "X"):
        total = sum((10 - i) * (10 if c == "X" else int(c)) for i, c in enumerate(s))
        return s if total % 11 == 0 else ""
    return ""


def best_isbn(values):
    """De una lista de ISBN (10 y 13 de la misma edición), el ISBN-13 válido o, si no, el 10."""
    ok = [v for v in (valid_isbn(x) for x in values or []) if v]
    return next((v for v in ok if len(v) == 13), ok[0] if ok else "")


_ES = {"el", "la", "los", "las", "del", "y", "un", "una", "que", "en", "con", "por", "para", "su", "sus", "mi", "al"}
_EN = {"the", "of", "and", "an", "her", "his", "my", "in", "on", "to", "with", "for", "their", "is"}


def guess_lang(title):
    """Idioma probable de un título («es», «en» o «» si no se sabe): sirve para
    preferir la edición en ese idioma cuando hay varias con el mismo libro."""
    t = str(title or "").lower()
    if re.search(r"[ñáéíóú¿¡]", t):
        return "es"
    w = re.findall(r"[a-z]+", t)
    es, en = sum(x in _ES for x in w), sum(x in _EN for x in w)
    return "es" if es > en else "en" if en > es else ""


LANG_CODES = {"es": ("es", "spa", "spanish", "español"), "en": ("en", "eng", "english", "inglés")}


def same_lang(lang, value):
    return bool(lang) and str(value or "").lower() in LANG_CODES.get(lang, ())


_VOL_RE = re.compile(r"\b(book|libro|vol|volume|volumen|tomo|part|parte|n[º°o]?)\.?\s*"
                     r"(\d+|one|two|three|four|five|six|seven|eight|nine|ten|i{1,3}|iv|v|"
                     r"uno|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\b.*$", re.I)


def _main_title(t):
    t = re.split(r"[:(\[]|\s[-–—]\s", str(t or ""))[0]
    return _words(_VOL_RE.sub("", t))


def _name_words(s):
    """Palabras de un nombre, en orden y sin iniciales sueltas («J. R. R. Tolkien» → tolkien)."""
    s = "".join(c for c in unicodedata.normalize("NFD", str(s or "").lower()) if not unicodedata.combining(c))
    return [w for w in re.findall(r"[a-z0-9]+", s) if len(w) > 1]


def same_author(wanted, found):
    """¿Puede ser el mismo autor? Debe coincidir el apellido (la última palabra) o dos
    palabras del nombre: «Paul Auster» ≠ «Paul Kropp». Se admiten grafías parecidas
    («Homero» = «Homer», «Tolstói» = «Tolstoy»). `found` es un texto o una lista de autores.
    Si falta uno de los dos (o no está en alfabeto latino) no se puede comparar: vale."""
    a = _name_words(wanted)
    b = _name_words(found if isinstance(found, str) else " ".join(found or []))
    if not a or not b:
        return True
    hits = [any(w == x or difflib.SequenceMatcher(None, w, x).ratio() >= 0.8 for x in b) for w in a]
    return hits[-1] or sum(hits) >= 2


def _pick(results, title, author, title_of, authors_of):
    """El primer resultado con ese título y ese autor; si no hay ninguno, el primero
    (lookup() lo descartará)."""
    return next((x for x in results if title_matches(title, title_of(x)) and same_author(author, authors_of(x))), results[0])


def same_book(title, author, found_title, found_authors):
    """Para dar por bueno un ISBN encontrado por título hay que estar seguros de que
    es este libro: título principal casi idéntico («Her Beasts» ≠ «Beauty and Her
    Beasts») y el mismo autor (sin autor no se arriesga)."""
    if not _words(author) or not _words(found_authors) or not same_author(author, found_authors):
        return False
    wanted_parts = [title] + (str(title).split(" / ") if " / " in str(title or "") else [])
    found_parts = [found_title] + (str(found_title).split(" / ") if " / " in str(found_title or "") else [])
    for w in wanted_parts:
        a = _main_title(w)
        for f in found_parts:
            b = _main_title(f)
            if a and b and len(a & b) / len(a | b) >= 0.8:
                return True
    return False


# ------------------------------------------------------------------ fuentes
class OpenLibrary:
    id, name = "openlibrary", "Open Library"

    def configured(self):
        return True

    def lookup(self, isbn, title, author):
        if isbn:
            j = _json("https://openlibrary.org/api/books?" + urllib.parse.urlencode(
                {"bibkeys": f"ISBN:{isbn}", "format": "json", "jscmd": "data"})) or {}
            b = j.get(f"ISBN:{isbn}")
            if b:
                out = {
                    "title": b.get("title", "") + (": " + b["subtitle"] if b.get("subtitle") else ""),
                    "creators": ", ".join(a.get("name", "") for a in b.get("authors", [])),
                    "publisher": ", ".join(p.get("name", "") for p in b.get("publishers", [])),
                    "publishDate": _year(b.get("publish_date")),
                    "length": _pages(b.get("number_of_pages")),
                    # a veces da «/b/id/-1-L.jpg» (sin portada): se descarta
                    "cover": re.sub(r"^.*/b/id/-\d+-[SML]\.jpg$", "", (b.get("cover") or {}).get("large") or (b.get("cover") or {}).get("medium", "")),
                    # Los «subjects» de Open Library no son géneros fiables («orphans», «nyt:…»): no se usan.
                }
                work = (b.get("works") or [{}])[0].get("key") if b.get("works") else None
                if work:
                    try:
                        w = _json(f"https://openlibrary.org{work}.json") or {}
                        d = w.get("description")
                        out["description"] = _clean_text(d.get("value") if isinstance(d, dict) else d)
                    except SourceError:
                        pass
                return out
        if not title:
            return None
        # «key» y «editions.key» hacen falta: sin ellos Open Library devuelve «editions» vacío
        q = {"title": title, "limit": 10, "fields": "key,title,author_name,first_publish_year,cover_i,publisher,number_of_pages_median,"
             "editions,editions.key,editions.title,editions.isbn,editions.language,editions.cover_i,editions.publisher"}
        if author:
            q["author"] = author
        lang = {"es": "spa", "en": "eng"}.get(guess_lang(title))
        if lang:
            q["lang"] = lang  # la edición destacada será la de ese idioma, si la hay
        j = _json("https://openlibrary.org/search.json?" + urllib.parse.urlencode(q)) or {}
        docs = j.get("docs") or []
        if not docs:
            return None
        d = _pick(docs, title, author, lambda x: x.get("title"), lambda x: x.get("author_name"))
        # «editions» trae la edición que mejor encaja con la búsqueda (título y, con «lang», idioma)
        edition = lambda x: ((x.get("editions") or {}).get("docs") or [{}])[0]
        mine = lambda x: same_book(title, author, edition(x).get("title"), x.get("author_name"))
        ed = edition(d) if mine(d) else {}
        isbn_found = best_isbn(ed.get("isbn"))
        # La portada de la obra puede ser de otra edición o incluso de otro libro (la de «Ciudad de
        # cristal» de Cassandra Clare es la de Paul Auster): antes, la de una edición que sea este libro.
        cover_id = next((c for c in (edition(x).get("cover_i") or 0 for x in [d] + docs if mine(x)) if c > 0), 0) \
            or max(d.get("cover_i") or 0, 0)
        return {
            "isbn": isbn_found,
            "title": d.get("title", ""),
            "creators": ", ".join(d.get("author_name", [])),
            "publisher": (ed.get("publisher") or d.get("publisher") or [""])[0],
            "publishDate": str(d.get("first_publish_year") or ""),
            "length": _pages(d.get("number_of_pages_median")),
            "cover": f"https://covers.openlibrary.org/b/id/{cover_id}-L.jpg" if cover_id else "",
        }


class GoogleBooks:
    id, name = "google", "Google Books"

    def __init__(self, key):
        self.key = key

    def configured(self):
        return bool(self.key)

    def lookup(self, isbn, title, author):
        if isbn:
            q = f"isbn:{isbn}"
        elif title:
            q = f'intitle:"{title}"' + (f' inauthor:"{author}"' if author else "")
        else:
            return None
        j = _json("https://www.googleapis.com/books/v1/volumes?" + urllib.parse.urlencode(
            {"q": q, "maxResults": 1 if isbn else 10, "key": self.key})) or {}
        vols = [it.get("volumeInfo") for it in j.get("items") or [] if it.get("volumeInfo")]
        if not vols:
            return None
        v, isbn_found = vols[0], ""
        if not isbn:
            # entre los resultados, el que es este libro (título y autor), mejor en el idioma del título
            full = lambda x: x.get("title", "") + (": " + x["subtitle"] if x.get("subtitle") else "")
            mine = [x for x in vols if same_book(title, author, full(x), ", ".join(x.get("authors", [])))]
            lang = guess_lang(title)
            mine.sort(key=lambda x: not same_lang(lang, x.get("language")))
            if not mine:
                v = _pick(vols, title, author, full, lambda x: x.get("authors"))
            else:
                v = mine[0]
                # el ISBN, de esa edición o de otra del mismo libro en el mismo idioma (el ebook suele no tenerlo)
                for x in mine:
                    if x is v or x.get("language") == v.get("language"):
                        isbn_found = best_isbn(i.get("identifier") for i in x.get("industryIdentifiers") or []
                                               if i.get("type") in ("ISBN_13", "ISBN_10"))
                        if isbn_found:
                            break
        links = v.get("imageLinks") or {}
        cover = next((links[k] for k in ("extraLarge", "large", "medium", "small", "thumbnail", "smallThumbnail") if links.get(k)), "")
        if cover:
            cover = cover.replace("http://", "https://").replace("&edge=curl", "")
        # «Fiction / Fantasy / Epic» → Fantasy, Epic
        genres = []
        for c in v.get("categories", []):
            genres += [_genre(p) for p in (x.strip() for x in c.split("/")) if p and p.lower() not in ("fiction", "general", "ficción")]
        return {
            "title": v.get("title", "") + (": " + v["subtitle"] if v.get("subtitle") else ""),
            "creators": ", ".join(v.get("authors", [])),
            "isbn": isbn_found,
            "publisher": v.get("publisher", ""),
            "publishDate": _year(v.get("publishedDate")),
            "length": _pages(v.get("pageCount")),
            "description": _clean_text(v.get("description")),
            "cover": cover,
            "genres": _uniq(genres),
        }


class Hardcover:
    """API GraphQL de hardcover.app (token personal)."""
    id, name = "hardcover", "Hardcover"
    URL = "https://api.hardcover.app/v1/graphql"
    BOOK_FIELDS = """
        id title description pages release_date canonical_id
        image { url }
        cached_tags
        contributions { author { name } }
        featured_book_series { position series { id name is_completed } }
        book_series { position series { id name is_completed } }
    """

    def __init__(self, token):
        token = (token or "").strip()
        self.token = token if not token or token.lower().startswith("bearer ") else f"Bearer {token}"

    def configured(self):
        return bool(self.token)

    def _gql(self, query, variables):
        status, _, _, body = _request(self.URL, data=json.dumps({"query": query, "variables": variables}).encode(),
                                      headers={"Content-Type": "application/json", "authorization": self.token})
        if status in (401, 403):
            raise SourceError(f"token no válido o caducado ({status})")
        if status == 429:
            raise SourceError("límite de consultas alcanzado (429)")
        if status >= 400:
            raise SourceError(f"error HTTP {status}")
        try:
            j = json.loads(body)
        except ValueError:
            raise SourceError("respuesta no válida")
        if j.get("errors"):
            raise SourceError("consulta rechazada: " + "; ".join(str(e.get("message", e)) for e in j["errors"])[:200])
        return j.get("data") or {}

    def _book(self, b, edition=None):
        edition = edition or {}
        tags = b.get("cached_tags") or {}
        if isinstance(tags, str):
            try:
                tags = json.loads(tags)
            except ValueError:
                tags = {}
        genres = [_genre(t.get("tag") if isinstance(t, dict) else t) for t in (tags.get("Genre") or [])]
        series = b.get("featured_book_series") or ((b.get("book_series") or [{}])[0] if b.get("book_series") else {})
        pos = series.get("position")
        img = (edition.get("image") or {}).get("url") or (b.get("image") or {}).get("url") or ""
        return {
            "title": edition.get("title") or b.get("title", ""),
            "creators": ", ".join(c["author"]["name"] for c in b.get("contributions") or [] if (c.get("author") or {}).get("name")),
            "publisher": (edition.get("publisher") or {}).get("name", ""),
            "publishDate": _year(b.get("release_date")),
            "length": _pages(edition.get("pages") or b.get("pages")),
            "description": _clean_text(b.get("description")),
            "cover": img,
            "genres": _uniq(genres, limit=6),
            "group": ((series.get("series") or {}).get("name") or "") if series else "",
            "seriesOrder": (str(int(pos)) if float(pos) == int(pos) else str(pos)) if isinstance(pos, (int, float)) else "",
            "hcSeriesId": int((series.get("series") or {}).get("id") or 0) if series else 0,
            "seriesDone": (series.get("series") or {}).get("is_completed") if series else None,   # None: sin datos
        }

    def _with_canonical(self, out, b):
        """Las traducciones suelen no tener géneros: se usan los de la obra original."""
        if out and not out.get("genres") and b.get("canonical_id"):
            try:
                d = self._gql(f"""query($id: Int!) {{ books(where: {{id: {{_eq: $id}}}}, limit: 1) {{ {self.BOOK_FIELDS} }} }}""",
                              {"id": int(b["canonical_id"])})
                orig = (d.get("books") or [None])[0]
                if orig:
                    o = self._book(orig)
                    out["genres"] = o["genres"]
                    if not out.get("group"):
                        for k in ("group", "seriesOrder", "hcSeriesId", "seriesDone"):
                            out[k] = o[k]
            except SourceError:
                pass
        return out

    def lookup(self, isbn, title, author):
        if isbn:
            field = "isbn_13" if len(isbn) == 13 else "isbn_10"
            d = self._gql(f"""query($isbn: String!) {{
                editions(where: {{{field}: {{_eq: $isbn}}}}, limit: 1) {{
                    title pages image {{ url }} publisher {{ name }}
                    book {{ {self.BOOK_FIELDS} }}
                }} }}""", {"isbn": isbn})
            ed = (d.get("editions") or [None])[0]
            if ed and ed.get("book"):
                return self._with_canonical(self._book(ed["book"], ed), ed["book"])
        if not title:
            return None
        d = self._gql("""query($q: String!) { search(query: $q, query_type: "Book", per_page: 10) { results } }""",
                      {"q": f"{title} {author}".strip()})
        results = (d.get("search") or {}).get("results") or {}
        if isinstance(results, str):
            results = json.loads(results)
        # entre los resultados (resúmenes, packs, traducciones…) se elige el que coincide
        # en título (y autor, si se sabe) y tiene más lectores
        cands = []
        for h in results.get("hits") or []:
            doc = h.get("document") or {}
            if not doc.get("id") or not title_matches(title, doc.get("title")):
                continue
            if _words(author) and (not doc.get("author_names") or not same_author(author, doc["author_names"])):
                continue
            cands.append(doc)
        hit = max(cands, key=lambda doc: doc.get("users_count") or 0) if cands else None
        if not hit:
            return None
        d = self._gql(f"""query($id: Int!) {{ books(where: {{id: {{_eq: $id}}}}, limit: 1) {{ {self.BOOK_FIELDS} }} }}""",
                      {"id": int(hit["id"])})
        b = (d.get("books") or [None])[0]
        if not b:
            return None
        out = self._with_canonical(self._book(b), b)
        out["isbn"] = self._isbn_for(b, title, author)
        return out

    def _isbn_for(self, b, title, author):
        """ISBN de la edición de ese libro con el mismo título (así un título en castellano
        da la edición española), mejor en el idioma del título y con más lectores."""
        try:
            d = self._gql("""query($id: Int!) { editions(where: {book_id: {_eq: $id}, _or: [{isbn_13: {_is_null: false}},
                {isbn_10: {_is_null: false}}]}, order_by: {users_count: desc_nulls_last}, limit: 50) {
                title isbn_13 isbn_10 language { code2 } } }""", {"id": int(b["id"])})
        except SourceError:
            return ""
        authors = ", ".join(c["author"]["name"] for c in b.get("contributions") or [] if (c.get("author") or {}).get("name"))
        lang = guess_lang(title)
        eds = [e for e in d.get("editions") or [] if same_book(title, author, e.get("title") or b.get("title"), authors)]
        eds.sort(key=lambda e: not same_lang(lang, (e.get("language") or {}).get("code2")))  # estable: conserva lectores
        for e in eds:
            found = best_isbn([e.get("isbn_13"), e.get("isbn_10")])
            if found:
                return found
        return ""


def isbn10_of(isbn):
    """ISBN-10 equivalente (solo existe para los ISBN-13 que empiezan por 978)."""
    isbn = re.sub(r"[^0-9Xx]", "", str(isbn or "")).upper()
    if len(isbn) == 10:
        return isbn
    if len(isbn) != 13 or not isbn.startswith("978"):
        return ""
    body = isbn[3:12]
    c = (11 - sum((10 - k) * int(d) for k, d in enumerate(body)) % 11) % 11
    return body + ("X" if c == 10 else str(c))


AMAZON_IMG = "https://m.media-amazon.com/images/P/{}.01.LZZZZZZZ.jpg"
_ASIN_RE = re.compile(r"/(?:dp|gp/product|gp/aw/d|d|o/ASIN|exec/obidos/asin|product)/([A-Z0-9]{10})(?=[/?#&]|$)", re.I)


def amazon_cover(code):
    """Portada de Amazon por ASIN o ISBN-10 (dirección no oficial). Si no la tiene, Amazon
    devuelve una imagen de un píxel: entonces no hay portada."""
    status, headers, _, body = _request(AMAZON_IMG.format(code), headers={"Accept": "image/*"}, timeout=15)
    ok = status == 200 and (headers.get("Content-Type") or "").startswith("image/") and len(body) >= 1000
    return AMAZON_IMG.format(code) if ok else ""


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **kw):
        return None


def amazon_code(link):
    """ASIN de un enlace de Amazon (también los cortos de la app, amzn.eu/d/…, que
    redirigen a la ficha) o el propio código si se pega tal cual."""
    return amazon_resolve(link)[0]


def amazon_resolve(link):
    """(ASIN, enlace completo) de un enlace de Amazon. Los enlaces cortos se siguen sin
    abrir la ficha (Amazon la bloquea): basta con leer adónde redirigen."""
    link = str(link or "").strip()
    if re.fullmatch(r"[A-Za-z0-9]{10}", link):
        return link.upper(), ""
    opener = urllib.request.build_opener(_NoRedirect)
    for _ in range(4):
        if not re.match(r"^https?://([a-z0-9-]+\.)*(amazon\.[a-z.]+|amzn\.[a-z]+|a\.co)(/|$)", link, re.I):
            raise SourceError("no es un enlace de Amazon")
        m = _ASIN_RE.search(urllib.parse.urlsplit(link).path)
        if m:
            return m.group(1).upper(), link
        status, headers, _, _ = _request(link, opener=opener, timeout=15)
        loc = headers.get("Location") if 300 <= status < 400 and headers else None
        if not loc:
            break
        link = urllib.parse.urljoin(link, loc)
    raise SourceError("no se encontró el código del producto en el enlace")


# Amazon bloquea con captcha a los navegadores automatizados, pero da la ficha a los
# generadores de vistas previas de enlaces (WhatsApp, Facebook…): con su User-Agent se leen
# el título, la portada y el autor. Es lo mismo que pide el móvil al compartir un enlace.
PREVIEW_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"


def _meta(page, prop):
    m = (re.search(r'<meta[^>]+(?:property|name)="%s"[^>]+content="([^"]*)"' % re.escape(prop), page)
         or re.search(r'<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="%s"' % re.escape(prop), page))
    return html.unescape(m.group(1)).strip() if m else ""


def amazon_page(code, link=""):
    """Título, autor y portada de la ficha de Amazon (vista previa del enlace). {} si no se puede."""
    host = urllib.parse.urlsplit(link).hostname or ""
    host = host if re.fullmatch(r"(?:www\.)?amazon\.[a-z.]+", host) else "www.amazon.es"
    status, _, _, body = _request(f"https://{host}/dp/{code}", timeout=15,
                                  headers={"User-Agent": PREVIEW_UA, "Accept": "text/html", "Accept-Language": "es-ES,es;q=0.9"})
    page = body.decode("utf-8", "replace") if status == 200 else ""
    if not page or "captcha" in page[:20000].lower():
        return {}
    title = _meta(page, "og:title")
    m = re.search(r'id="productTitle"[^>]*>([^<]+)<', page)
    if m:
        title = html.unescape(m.group(1)).strip() or title
    title = re.split(r"\s*:\s*amazon\.[a-z.]+\b", title, maxsplit=1, flags=re.I)[0].strip()
    authors = []
    # «Rebecca Yarros (Autor), Graciela Romero Saldaña (Traductor)»: solo autores (o sin rol)
    for a in re.finditer(r'<span class="author[^"]*"[^>]*>.{0,600}?<a[^>]*>([^<]+)</a>(.{0,300}?)</span>\s*</span>', page, re.S):
        name = " ".join(html.unescape(a.group(1)).split())
        role = re.search(r"\(([^)]+)\)", a.group(2))
        if role and not re.match(r"(autor|autora|author|guion|guión|writer|creador)", role.group(1).strip(), re.I):
            continue
        if name and name not in authors and "visita" not in name.lower():
            authors.append(name)
    for name in authors:                  # «Dune: Frank Herbert: 1» → «Dune»
        title = re.split(r"\s*:\s*" + re.escape(name) + r"\b", title, maxsplit=1)[0].strip()
    # portada en tamaño completo: se quitan los modificadores de tamaño del nombre de la imagen
    img = re.search(r'id="landingImage"[^>]*data-old-hires="([^"]+)"', page)
    img = img.group(1) if img else _meta(page, "og:image")
    m = re.match(r"(https://m\.media-amazon\.com/images/I/[A-Za-z0-9+%-]+)\.", img or "")
    return {"title": title[:300], "author": ", ".join(authors[:4]), "image": f"{m.group(1)}.jpg" if m else ""}


_AMAZON_URL_RE = re.compile(r"https?://(?:[a-z0-9-]+\.)*(?:amazon\.[a-z.]+|amzn\.[a-z]+|a\.co)/\S*", re.I)
# lo que añade la app de Amazon al compartir («Echa un vistazo a este producto: …»)
_SHARE_PREFIX_RE = re.compile(r"^\s*(?:(?:echa(?:le)? un vistazo|[ée]chale un vistazo|mira (?:esto|este producto)|he encontrado esto|"
                              r"check (?:this|it) out|look what i found|take a look)[^:]*:\s*"
                              r"|(?:echa(?:le)? un vistazo|[ée]chale un vistazo|mira|check out|take a look at)\s+(?:a\s+)?)", re.I)
# plataformas y ediciones que Amazon añade al nombre de los juegos («… - Nintendo Switch», «(Edición Estándar)»)
_PLATFORM_RE = re.compile(r"\b(?:nintendo switch(?: 2)?|switch 2|ps[45]|playstation ?[45]|xbox(?: series [xs](?:\s*\|\s*[xs])?| one)?|"
                          r"pc|edici[oó]n|edition|standard|est[aá]ndar|exclusiva|deluxe|limited|limitada|pegi|"
                          r"juego de mesa|board ?game|videojuego|video ?game)\b", re.I)


def parse_amazon_share(text):
    """Lo que comparte Amazon (app o navegador): enlace, título y, si viene, autor.
    Formatos: «Echa un vistazo a este producto: Título https://amzn.eu/d/…» o el título de
    la página, «Título : Apellido, Nombre: Amazon.es: Libros https://www.amazon.es/…/dp/…»."""
    text = str(text or "")
    m = _AMAZON_URL_RE.search(text)
    link = m.group(0).rstrip(").,;»\"'") if m else ""
    rest = _AMAZON_URL_RE.sub(" ", text)
    rest = " ".join(rest.split())
    rest = _SHARE_PREFIX_RE.sub("", rest)
    rest = re.sub(r"^\s*amazon\.[a-z.]+\s*:\s*", "", rest, flags=re.I)              # «Amazon.es: Título…»
    rest = re.split(r"\s*[:|]\s*amazon\.[a-z.]+\b", rest, maxsplit=1, flags=re.I)[0]   # «…: Amazon.es: Libros»
    rest = re.sub(r"\s+(?:en|on|at) amazon(?:\.[a-z.]+)?\s*$", "", rest, flags=re.I)
    title, author = rest, ""
    if " : " in rest:                     # «Título : Apellido, Nombre»
        title, author = [x.strip() for x in rest.split(" : ", 1)]
        if re.fullmatch(r"[^,]+,\s*[^,]+", author):
            last, first = [x.strip() for x in author.split(",", 1)]
            author = f"{first} {last}"
    title = title.strip(" \t«»\"'“”-–—:")
    if not title and link:                # sin texto: el nombre que va en el propio enlace
        path = urllib.parse.urlsplit(urllib.parse.unquote(link)).path
        slug = re.search(r"^/([^/]+)/(?:dp|gp/product)/", path)
        if slug and not slug.group(1).lower().startswith(("dp", "gp")):
            title = slug.group(1).replace("-", " ")
    return {"link": link, "title": title[:300], "author": author[:200], "search": search_title(title)}


def search_title(title):
    """Título para buscar en otras fuentes: sin plataforma, edición ni lo que va entre
    paréntesis («Hades - Nintendo Switch», «Dune (Edición limitada)» → «Hades», «Dune»)."""
    t = str(title or "")
    t = re.split(r"\s+[(\[]", t, maxsplit=1)[0] if re.search(r"\S\s+[(\[]", t) else t   # «(Empíreo 1) Edición…»
    t = re.sub(r"\s*[(\[][^)\]]*[)\]]", " ", t)
    t = re.sub(r"\s+(?:edici[oó]n|edition)\b.*$", "", t, flags=re.I)
    parts = re.split(r"\s+[-–—|]\s+|,\s+", t)
    keep = [parts[0]] + [p for p in parts[1:] if not _PLATFORM_RE.search(p)]
    return " ".join(" ".join(keep).split()).strip(" -–—:")


def isbn13_of(code):
    """ISBN-13 de un ISBN-10 (los ASIN de los libros en papel lo son); "" si no lo es."""
    code = valid_isbn(code)
    if len(code) != 10:
        return ""
    body = "978" + code[:9]
    check = (10 - sum(int(c) * (1 if i % 2 == 0 else 3) for i, c in enumerate(body)) % 10) % 10
    return body + str(check)


class AmazonCovers:
    """Solo portadas: Amazon por el ISBN-10 (libros con ISBN 978…). Es la última fuente."""
    id, name = "amazon", "Amazon (portadas)"
    provides = ("cover",)

    def configured(self):
        return True

    def lookup(self, isbn, title, author):
        code = isbn10_of(isbn)
        cover = amazon_cover(code) if code else ""
        return {"cover": cover} if cover else None


class CalibreWeb:
    """«Obtener metadatos» de Calibre-Web (función interna: requiere iniciar sesión)."""
    id, name = "calibreweb", "Calibre-Web"

    def __init__(self, url, user, password):
        self.url = (url or "").rstrip("/")
        self.user, self.password = user or "", password or ""
        self._opener = None
        self._csrf = ""

    def configured(self):
        return bool(self.url and self.user and self.password)

    @staticmethod
    def _csrf_from(body):
        m = re.search(rb'name="csrf_token"[^>]*value="([^"]+)"', body) or re.search(rb'value="([^"]+)"[^>]*name="csrf_token"', body)
        return m.group(1).decode() if m else ""

    def _login(self):
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))
        status, _, _, body = _request(self.url + "/login", opener=opener)
        if status >= 400:
            raise SourceError(f"no se pudo abrir {self.url}/login (HTTP {status})")
        csrf = self._csrf_from(body)
        form = urllib.parse.urlencode({"username": self.user, "password": self.password, "csrf_token": csrf,
                                       "remember_me": "on", "next": "/"}).encode()
        status, _, final, body = _request(self.url + "/login", data=form, opener=opener,
                                          headers={"Content-Type": "application/x-www-form-urlencoded"})
        if status >= 400 or "/login" in urllib.parse.urlparse(final).path:
            raise SourceError("usuario o contraseña de Calibre-Web incorrectos")
        self._opener, self._csrf = opener, self._csrf_from(body) or csrf

    def _search(self, query):
        form = urllib.parse.urlencode({"query": query, "csrf_token": self._csrf}).encode()
        return _request(self.url + "/metadata/search", data=form, opener=self._opener,
                        headers={"Content-Type": "application/x-www-form-urlencoded", "X-CSRFToken": self._csrf,
                                 "X-Requested-With": "XMLHttpRequest"}, timeout=40)

    def lookup(self, isbn, title, author):
        query = isbn or f"{title} {author}".strip()
        if not query:
            return None
        if not self._opener:
            self._login()
        status, headers, final, body = self._search(query)
        if status in (401, 403) or "/login" in urllib.parse.urlparse(final).path:
            self._login()  # la sesión caducó
            status, headers, final, body = self._search(query)
        if status == 404:
            raise SourceError("esta versión de Calibre-Web no tiene «Obtener metadatos»")
        if status >= 400:
            raise SourceError(f"error HTTP {status}")
        try:
            results = json.loads(body)
        except ValueError:
            raise SourceError("respuesta no válida (¿falta permiso de edición?)")
        if not isinstance(results, list) or not results:
            return None
        best = next((r for r in results if isbn and isbn in json.dumps(r.get("identifiers", {}))), None) \
            or _pick(results, title, author, lambda r: r.get("title"), lambda r: r.get("authors"))
        idx = best.get("series_index")
        try:
            idx = float(idx)
            order = str(int(idx)) if idx == int(idx) else str(idx)
        except (TypeError, ValueError):
            order = ""
        ids = best.get("identifiers") or {}
        found = ""
        if not isbn and same_book(title, author, best.get("title"), ", ".join(best.get("authors") or [])):
            found = best_isbn([ids.get("isbn")] if isinstance(ids, dict) else [])
        return {
            "title": best.get("title", ""),
            "creators": ", ".join(best.get("authors") or []),
            "isbn": found,
            "publisher": best.get("publisher", ""),
            "publishDate": _year(best.get("publishedDate")),
            "description": _clean_text(best.get("description")),
            "cover": best.get("cover", "") if str(best.get("cover", "")).startswith("http") else "",
            "genres": _uniq([_genre(t) for t in best.get("tags") or []]),
            "group": best.get("series") or "",
            "seriesOrder": order if best.get("series") else "",
        }


def sources_from_env(env=os.environ.get):
    return [
        OpenLibrary(),
        GoogleBooks(env("BIBLIOTECA_GOOGLE_BOOKS_KEY", "")),
        Hardcover(env("BIBLIOTECA_HARDCOVER_TOKEN", "")),
        CalibreWeb(env("BIBLIOTECA_CALIBRE_WEB_URL", ""), env("BIBLIOTECA_CALIBRE_WEB_USER", ""),
                   env("BIBLIOTECA_CALIBRE_WEB_PASSWORD", "")),
        AmazonCovers(),
    ]


def _words(s):
    s = "".join(c for c in unicodedata.normalize("NFD", str(s or "").lower()) if not unicodedata.combining(c))
    stop = {"el", "la", "los", "las", "de", "del", "y", "a", "un", "una", "the", "of", "and", "an"}
    return {w for w in re.findall(r"[a-z0-9]+", s) if w not in stop}


def title_matches(wanted, found, loose=False):
    """Búsquedas sin ISBN: el título encontrado debe contener casi todas las
    palabras del buscado («El hobbit» ≠ «Hobbit. La desolación de Smaug»)."""
    wanted = str(wanted or "")
    if " / " in wanted:  # «La Mascarada del Carnicero / The Butcher's Masquerade»
        return any(title_matches(w, found, loose) for w in [wanted.replace(" / ", " ")] + wanted.split(" / "))
    a = _words(wanted)
    if not a:
        return False
    found = str(found or "")
    # con y sin subtítulo, y cada parte de «Título / Title» (ediciones bilingües)
    cands = [found, re.split(r"[:(]", found)[0]] + [re.split(r"[:(]", x)[0] for x in found.split(" / ")]
    for cand in cands:
        b = _words(cand)
        if not b:
            continue
        if len(a & b) / len(a | b) >= 0.6:
            return True
        if loose and len(a & b) / len(a) >= 0.5:  # con ISBN: basta con la mitad de las palabras
            return True
    return False


def lookup(sources, isbn="", title="", author="", have=None):
    """Cascada: cada fuente rellena lo que falta. `have` son los campos que el
    libro ya tiene (no hace falta buscarlos). Devuelve los datos y el detalle por fuente."""
    isbn = re.sub(r"[^0-9Xx]", "", str(isbn or "")).upper()
    have = set(have or ())
    data, origin, report = {}, {}, []
    weak_genres = None
    wanted = WANTED + (() if isbn else ("isbn",))  # sin ISBN, también se busca
    for src in sources:
        entry = {"id": src.id, "name": src.name}
        report.append(entry)
        if not src.configured():
            entry["status"] = "not_configured"
            continue
        missing = [f for f in wanted if f not in have and not data.get(f)]
        if missing == ["genres"] and weak_genres and src.id in WEAK_GENRES:
            missing = []
        provides = getattr(src, "provides", None)   # fuentes que solo dan algunos campos (Amazon: portada)
        if not missing or (provides and not set(missing) & set(provides)):
            entry["status"] = "skipped"
            continue
        try:
            res = src.lookup(isbn, title, author)
        except SourceError as e:
            entry.update(status="error", error=str(e))
            continue
        except Exception as e:  # noqa: BLE001 — una fuente rota no debe parar la cascada
            entry.update(status="error", error=f"fallo inesperado: {e!r}"[:200])
            continue
        bad_title = bool(res and title and res.get("title") and not title_matches(title, res.get("title"), loose=bool(isbn)))
        if bad_title or (res and not same_author(author, res.get("creators"))):
            # sin ISBN el título debe coincidir; con ISBN también (hay ISBN mal registrados
            # que en cada base de datos apuntan a un libro distinto), aunque con más margen.
            # Si el ISBN lleva a otro libro (o a una ficha provisional, «Autor Bk 6 PB»),
            # se prueba en esa misma fuente por título y autor. Lo mismo si el título coincide
            # pero es de otro autor («Ciudad de cristal»: Paul Auster y Cassandra Clare).
            wrong = f"«{str(res.get('title') or title)[:60]}»" + ("" if bad_title else f" de {str(res.get('creators'))[:60]}")
            res = None
            if isbn and title:
                try:
                    res = src.lookup("", title, author)
                except SourceError:
                    res = None
                if res and not (title_matches(title, res.get("title")) and same_author(author, res.get("creators"))):
                    res = None
            if not res:
                entry.update(status="not_found", note=f"descartado: {wrong} no es este libro")
                continue
            entry["note"] = f"el ISBN lleva a {wrong}: buscado por título"
        if not res:
            entry["status"] = "not_found"
            continue
        if isbn or not valid_isbn(res.get("isbn")):
            res.pop("isbn", None)  # el que ya tiene el libro no se toca; los inválidos no valen
        if src.id in WEAK_GENRES and res.get("genres"):
            # las categorías de Google son poco fiables («Psychology» para una novela):
            # solo se usan si ninguna otra fuente da géneros
            weak_genres = weak_genres or (res["genres"], src.name)
            res = {k: v for k, v in res.items() if k != "genres"}
        added = []
        for f in FIELDS:
            v = res.get(f)
            if v and not data.get(f):
                data[f] = v
                origin[f] = src.name
                added.append(f)
        entry.update(status="found", fields=added)
    if not data.get("genres") and weak_genres:
        data["genres"], origin["genres"] = weak_genres
    kind = guess_kind(data.get("genres"))
    if kind:
        data["bookKind"] = kind
        origin["bookKind"] = origin.get("genres", "")
    return {"data": data, "from": origin, "sources": report}


# ------------------------------------------------------------------ portadas
COVER_RE = re.compile(r"^[0-9a-f]{24}\.(jpg|png|webp|gif)$")
_EXT = {"image/jpeg": "jpg", "image/jpg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif"}


def store_cover(url, covers_dir, headers=None):
    """Descarga la imagen y la guarda en el servidor. Devuelve '/covers/<archivo>'."""
    if not re.match(r"^https?://", str(url or ""), re.I):
        raise SourceError("la portada debe ser una dirección http(s)")
    status, headers, _, body = _request(url, headers={"Accept": "image/*", **(headers or {})}, timeout=25, limit=MAX_COVER_BYTES)
    if status >= 400:
        raise SourceError(f"no se pudo descargar la portada (HTTP {status})")
    ctype = (headers.get("Content-Type") or "").split(";")[0].strip().lower()
    ext = _EXT.get(ctype)
    if not ext:
        raise SourceError(f"no es una imagen ({ctype or 'tipo desconocido'})")
    if len(body) > MAX_COVER_BYTES:
        raise SourceError("la imagen es demasiado grande (máx. 8 MB)")
    if len(body) < 1000:  # Open Library devuelve un píxel cuando no hay portada
        raise SourceError("la imagen está vacía")
    return _save_cover(body, ext, covers_dir)


def image_ext(body):
    """Tipo de imagen por su contenido (no por lo que diga el nombre o el navegador)."""
    if body[:3] == b"\xff\xd8\xff":
        return "jpg"
    if body[:8] == b"\x89PNG\r\n\x1a\n":
        return "png"
    if body[:4] == b"RIFF" and body[8:12] == b"WEBP":
        return "webp"
    if body[:4] in (b"GIF8",):
        return "gif"
    return None


def store_cover_bytes(body, covers_dir):
    """Imagen subida desde el ordenador o hecha con la cámara del móvil."""
    ext = image_ext(body)
    if not ext:
        raise SourceError("formato de imagen no compatible: usa JPG, PNG, WEBP o GIF")
    if len(body) > MAX_COVER_BYTES:
        raise SourceError("la imagen es demasiado grande (máx. 8 MB)")
    return _save_cover(body, ext, covers_dir)


def _save_cover(body, ext, covers_dir):
    name = hashlib.sha1(body).hexdigest()[:24] + "." + ext
    Path(covers_dir).mkdir(parents=True, exist_ok=True)
    path = Path(covers_dir) / name
    if not path.exists():
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(body)
        tmp.replace(path)
    return "/covers/" + name
