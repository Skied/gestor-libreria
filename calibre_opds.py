"""Lectura del catálogo OPDS de Calibre-Web (formato Atom, estándar).

Calibre-Web publica su biblioteca en <url>/opds con autenticación HTTP Basic.
Aquí se recorre el listado completo (siguiendo los enlaces «next» de cada página)
y se convierte cada entrada en un libro con los campos de la app.

Solo usa la biblioteca estándar de Python.
"""
import base64
import re
import urllib.parse
import xml.etree.ElementTree as ET

import metadata

NS = {
    "a": "http://www.w3.org/2005/Atom",
    "dc": "http://purl.org/dc/terms/",
    "dc11": "http://purl.org/dc/elements/1.1/",
    "opds": "http://opds-spec.org/2010/catalog",
    "os": "http://a9.com/-/spec/opensearch/1.1/",
    "calibre": "http://calibre.kovidgoyal.net/2009/metadata",
}
# Listados que contienen todos los libros (se prueba en este orden)
ALL_FEEDS = ("/opds/new", "/opds/books/letter/00", "/opds/books")
READ_FEED = "/opds/readbooks"
MAX_PAGES = 400  # protección ante bucles de paginación


class OPDS:
    def __init__(self, url, user, password):
        self.url = (url or "").rstrip("/")
        self.auth = "Basic " + base64.b64encode(f"{user}:{password}".encode()).decode() if user else ""

    def configured(self):
        return bool(self.url)

    def headers(self):
        return {"Authorization": self.auth} if self.auth else {}

    def _get(self, url):
        status, _, final, body = metadata._request(url, headers={**self.headers(), "Accept": "application/atom+xml, application/xml, */*"},
                                                    timeout=40, limit=20 * 1024 * 1024)
        if status in (401, 403):
            raise metadata.SourceError("usuario o contraseña de Calibre-Web incorrectos (OPDS)")
        return status, final, body

    def _pages(self, path, progress=None):
        """Entradas de un listado, página a página. None si el listado no existe."""
        url, seen, n = self.url + path, set(), 0
        entries = []
        while url and url not in seen and n < MAX_PAGES:
            seen.add(url)
            status, final, body = self._get(url)
            if status == 404 and n == 0:
                return None
            if status >= 400:
                raise metadata.SourceError(f"error HTTP {status} en {url}")
            try:
                root = ET.fromstring(body)
            except ET.ParseError:
                raise metadata.SourceError(f"{url} no es un catálogo OPDS válido")
            if root.tag != f"{{{NS['a']}}}feed":
                raise metadata.SourceError(f"{url} no es un catálogo OPDS válido")
            page = [self._entry(e, final) for e in root.findall("a:entry", NS)]
            entries += [e for e in page if e]
            n += 1
            total = root.findtext("os:totalResults", default="", namespaces=NS)
            if progress:
                progress(len(entries), int(total) if total.isdigit() else 0)
            nxt = next((l.get("href") for l in root.findall("a:link", NS) if l.get("rel") == "next" and l.get("href")), None)
            url = urllib.parse.urljoin(final, nxt) if nxt else None
        return entries

    def all_books(self, progress=None):
        for path in ALL_FEEDS:
            entries = self._pages(path, progress)
            if entries is not None:
                # un mismo libro no debe aparecer dos veces
                return list({e["uid"]: e for e in entries}.values())
        raise metadata.SourceError(f"no se encontró el catálogo OPDS en {self.url}/opds (¿está activado en Calibre-Web?)")

    def read_uids(self):
        try:
            entries = self._pages(READ_FEED)
        except metadata.SourceError:
            return set()
        return {e["uid"] for e in entries or []}

    # -------------------------------------------------------------- entrada → libro
    def _entry(self, e, base):
        title = (e.findtext("a:title", default="", namespaces=NS) or "").strip()
        acquisitions = [l for l in e.findall("a:link", NS) if "acquisition" in (l.get("rel") or "")]
        if not title or not acquisitions:  # las entradas de navegación no son libros
            return None
        uid = re.sub(r"^urn:uuid:", "", (e.findtext("a:id", default="", namespaces=NS) or "").strip())
        authors = [a.findtext("a:name", default="", namespaces=NS).strip() for a in e.findall("a:author", NS)]
        cover = thumb = ""
        for l in e.findall("a:link", NS):
            rel = l.get("rel") or ""
            if rel.endswith("/image") or rel == "http://opds-spec.org/cover":
                cover = urllib.parse.urljoin(base, l.get("href") or "")
            elif rel.endswith("/thumbnail"):
                thumb = urllib.parse.urljoin(base, l.get("href") or "")
        texts = [t for t in (e.findtext("a:summary", default="", namespaces=NS),
                             "".join(e.find("a:content", NS).itertext()) if e.find("a:content", NS) is not None else "") if t]
        description = metadata._clean_text(" ".join(texts))
        # identificadores: <dc:identifier>urn:isbn:…</dc:identifier>, «isbn:…» o un ISBN en el texto
        idents = [x.text or "" for tag in ("dc:identifier", "dc11:identifier", "a:identifier") for x in e.findall(tag, NS)]
        isbn = ""
        for t in idents + texts:
            m = re.search(r"(?:isbn[:\s]*)?\b(97[89][\d-]{10,14}|\d{9}[\dXx])\b", t, re.I) if "isbn" in t.lower() or t in idents else None
            if m:
                cand = re.sub(r"[^\dXx]", "", m.group(1)).upper()
                if len(cand) in (10, 13):
                    isbn = cand
                    break
        # serie: <calibre:series>/<calibre:series_index>, o «Series: Nombre [2]» / «Serie: Nombre (2)» en el texto
        series = (e.findtext("calibre:series", default="", namespaces=NS) or "").strip()
        index = (e.findtext("calibre:series_index", default="", namespaces=NS) or "").strip()
        if not series:
            m = re.search(r"\bSeries?\s*:\s*(.+?)\s*[\[(#]\s*(\d+(?:[.,]\d+)?)\s*[\])]?", " ".join(texts), re.I)
            if m:
                series, index = m.group(1).strip(), m.group(2).replace(",", ".")
        try:
            idx = float(index) if index else None
            order = (str(int(idx)) if idx == int(idx) else f"{idx:g}") if idx is not None else ""
        except ValueError:
            order = ""
        tags = [c.get("label") or c.get("term") for c in e.findall("a:category", NS)]
        issued = e.findtext("dc:issued", default="", namespaces=NS) or e.findtext("a:published", default="", namespaces=NS) or ""
        publisher = e.findtext("a:publisher/a:name", default="", namespaces=NS) or e.findtext("dc:publisher", default="", namespaces=NS) or ""
        formats = sorted({(l.get("title") or (l.get("type") or "").split("/")[-1]).upper() for l in acquisitions})
        return {
            "uid": uid or f"{title}|{','.join(authors)}",
            "title": title, "creators": ", ".join(a for a in authors if a),
            "isbn": isbn, "publisher": publisher.strip(), "publishDate": metadata._year(issued) if not issued.startswith("0101") else "",
            "description": description, "genres": metadata._uniq([metadata._genre(t) for t in tags if t], limit=8),
            "group": series, "seriesOrder": order if series else "",
            "cover": cover or thumb, "thumb": thumb or cover, "formats": [f for f in formats if f],
            "language": (e.findtext("dc:language", default="", namespaces=NS) or "").strip(),
        }
