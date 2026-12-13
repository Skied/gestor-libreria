"""Pruebas de metadata.py sin conexión: qué libro, ISBN y edición se dan por buenos.

    python3 -m unittest discover -s tests -v
"""
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import metadata as md  # noqa: E402


class Fuente:
    """Fuente de metadatos falsa: devuelve lo que se le diga según haya ISBN o no."""

    def __init__(self, id_, por_isbn=None, por_titulo=None, configured=True, provides=None):
        self.id, self.name = id_, id_.capitalize()
        self.por_isbn, self.por_titulo, self._conf = por_isbn, por_titulo, configured
        self.llamadas = []
        if provides:
            self.provides = provides

    def configured(self):
        return self._conf

    def lookup(self, isbn, title, author):
        self.llamadas.append(isbn)
        return dict(self.por_isbn if isbn else self.por_titulo or {}) or None


class TestIsbn(unittest.TestCase):
    def test_valid_isbn(self):
        self.assertEqual(md.valid_isbn("978-84-204-1214-6"), "9788420412146")
        self.assertEqual(md.valid_isbn("0-306-40615-2"), "0306406152")
        self.assertEqual(md.valid_isbn("080442957x"), "080442957X")
        self.assertEqual(md.valid_isbn("9788420412147"), "")    # dígito de control mal
        self.assertEqual(md.valid_isbn("123"), "")

    def test_best_isbn_prefiere_el_13(self):
        self.assertEqual(md.best_isbn(["0306406152", "9780306406157"]), "9780306406157")
        self.assertEqual(md.best_isbn(["0306406152", "malo"]), "0306406152")
        self.assertEqual(md.best_isbn([]), "")

    def test_isbn10_para_amazon(self):
        self.assertEqual(md.isbn10_of("9780306406157"), "0306406152")
        self.assertEqual(md.isbn10_of("9791234567896"), "")     # los 979 no tienen ISBN-10


class TestMismoLibro(unittest.TestCase):
    def test_titulo_principal_y_autor(self):
        self.assertTrue(md.same_book("Fourth Wing", "Rebecca Yarros", "Fourth Wing (The Empyrean, #1)", "Rebecca Yarros"))
        self.assertTrue(md.same_book("Alas de sangre", "Rebecca Yarros", "Alas de sangre: Empíreo 1", "Yarros, Rebecca"))

    def test_otro_libro_con_palabras_comunes(self):
        self.assertFalse(md.same_book("Her Beasts", "Autora", "Beauty and Her Beasts", "Autora"))

    def test_sin_autor_no_se_arriesga(self):
        self.assertFalse(md.same_book("Dune", "", "Dune", "Frank Herbert"))
        self.assertFalse(md.same_book("Dune", "Otro", "Dune", "Frank Herbert"))

    def test_title_matches(self):
        self.assertTrue(md.title_matches("El hobbit", "El Hobbit"))
        self.assertFalse(md.title_matches("El hobbit", "Hobbit. La desolación de Smaug"))
        self.assertTrue(md.title_matches("La Mascarada del Carnicero / The Butcher's Masquerade",
                                         "The Butcher's Masquerade"))
        # con ISBN basta con la mitad de las palabras
        self.assertTrue(md.title_matches("Dune Messiah special edition", "Dune Messiah", loose=True))

    def test_idioma_del_titulo(self):
        self.assertEqual(md.guess_lang("Alas de sangre"), "")
        self.assertEqual(md.guess_lang("El temor de un hombre sabio"), "es")
        self.assertEqual(md.guess_lang("Canción de hielo"), "es")
        self.assertEqual(md.guess_lang("The Name of the Wind"), "en")

    def test_tipo_por_generos(self):
        self.assertEqual(md.guess_kind(["Fantasy", "Light Novel"]), "light_novel")
        self.assertEqual(md.guess_kind(["Manga", "Comics"]), "manga")
        self.assertEqual(md.guess_kind(["Graphic Novels"]), "comic")
        self.assertEqual(md.guess_kind(["Romance"]), "")


class TestCascada(unittest.TestCase):
    def test_cada_fuente_rellena_lo_que_falta(self):
        a = Fuente("a", por_isbn={"title": "Dune", "publisher": "Ace", "length": "896"})
        b = Fuente("b", por_isbn={"title": "Dune", "publisher": "Otra", "description": "Arena",
                                  "cover": "http://x/c.jpg", "genres": ["SF"], "publishDate": "1965"})
        r = md.lookup([a, b], isbn="9780441172719", title="Dune", author="Frank Herbert")
        self.assertEqual(r["data"]["publisher"], "Ace")          # gana la primera
        self.assertEqual(r["data"]["description"], "Arena")
        self.assertEqual(r["from"]["publisher"], "A")

    def test_se_para_cuando_no_falta_nada(self):
        a = Fuente("a", por_isbn={"title": "Dune", "cover": "c", "genres": ["SF"], "description": "d",
                                  "length": "1", "publisher": "p", "publishDate": "1965"})
        b = Fuente("b", por_isbn={"title": "Dune"})
        r = md.lookup([a, b], isbn="9780441172719", title="Dune")
        self.assertEqual(b.llamadas, [])
        self.assertEqual(r["sources"][1]["status"], "skipped")

    def test_isbn_que_lleva_a_otro_libro(self):
        a = Fuente("a", por_isbn={"title": "Libro equivocado", "publisher": "X"},
                   por_titulo={"title": "Dune", "publisher": "Ace"})
        r = md.lookup([a], isbn="9780441172719", title="Dune", author="Frank Herbert")
        self.assertEqual(r["data"]["publisher"], "Ace")         # se busca por título en la misma fuente
        self.assertIn("buscado por título", r["sources"][0]["note"])

    def test_sin_isbn_el_titulo_debe_coincidir(self):
        a = Fuente("a", por_titulo={"title": "Otro libro", "publisher": "X"})
        r = md.lookup([a], title="Dune", author="Frank Herbert")
        self.assertEqual(r["data"], {})

    def test_no_se_cambia_el_isbn_que_ya_tiene(self):
        a = Fuente("a", por_isbn={"title": "Dune", "isbn": "9780306406157"})
        r = md.lookup([a], isbn="9780441172719", title="Dune")
        self.assertNotIn("isbn", r["data"])

    def test_generos_de_google_solo_si_no_hay_otros(self):
        g = Fuente("google", por_isbn={"title": "Dune", "genres": ["Psychology"]})
        h = Fuente("h", por_isbn={"title": "Dune", "genres": ["Science Fiction"]})
        r = md.lookup([g, h], isbn="9780441172719", title="Dune")
        self.assertEqual(r["data"]["genres"], ["Science Fiction"])
        r = md.lookup([Fuente("google", por_isbn={"title": "Dune", "genres": ["Psychology"]})],
                      isbn="9780441172719", title="Dune")
        self.assertEqual(r["data"]["genres"], ["Psychology"])

    def test_fuente_rota_no_para_la_cascada(self):
        class Rota(Fuente):
            def lookup(self, *a):
                raise RuntimeError("se cayó")
        b = Fuente("b", por_isbn={"title": "Dune", "publisher": "Ace"})
        r = md.lookup([Rota("rota"), b], isbn="9780441172719", title="Dune")
        self.assertEqual(r["sources"][0]["status"], "error")
        self.assertEqual(r["data"]["publisher"], "Ace")

    def test_sin_configurar_no_se_consulta(self):
        a = Fuente("a", configured=False, por_isbn={"title": "Dune", "publisher": "Ace"})
        r = md.lookup([a], isbn="9780441172719", title="Dune")
        self.assertEqual((a.llamadas, r["sources"][0]["status"]), ([], "not_configured"))

    def test_fuente_que_solo_da_portada(self):
        a = Fuente("a", por_isbn={"title": "Dune", "cover": "c"})
        amazon = Fuente("amazon", provides=("cover",), por_isbn={"cover": "otra"})
        md.lookup([a, amazon], isbn="9780441172719", title="Dune")
        self.assertEqual(amazon.llamadas, [])                   # la portada ya está


class TestPortadas(unittest.TestCase):
    def test_tipo_por_contenido(self):
        self.assertEqual(md.image_ext(b"\xff\xd8\xff\xe0resto"), "jpg")
        self.assertEqual(md.image_ext(b"\x89PNG\r\n\x1a\nresto"), "png")
        self.assertIsNone(md.image_ext(b"<html>no soy una imagen"))

    def test_guardar_y_no_duplicar(self):
        with tempfile.TemporaryDirectory() as d:
            img = b"\x89PNG\r\n\x1a\n" + b"0" * 100
            a = md.store_cover_bytes(img, d)
            self.assertEqual(a, md.store_cover_bytes(img, d))
            self.assertRegex(a, r"^/covers/[0-9a-f]{24}\.png$")
            self.assertEqual(len(list(Path(d).iterdir())), 1)
            with self.assertRaises(md.SourceError):
                md.store_cover_bytes(b"texto", d)

    def test_codigo_de_amazon_sin_conexion(self):
        self.assertEqual(md.amazon_code("b0abcdefgh"), "B0ABCDEFGH")
        self.assertEqual(md.amazon_code("https://www.amazon.es/Alas-sangre/dp/8408279645/ref=sr_1_1"), "8408279645")
        with self.assertRaises(md.SourceError):
            md.amazon_code("https://example.com/dp/8408279645")


if __name__ == "__main__":
    unittest.main()
