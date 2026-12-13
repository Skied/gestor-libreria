"""Lanza las pruebas de logica.js (tests/*.test.js) con Node, si está instalado,
para que `python3 -m unittest discover -s tests` lo pruebe todo de una vez."""
import shutil
import subprocess
import unittest
from pathlib import Path

TESTS = Path(__file__).resolve().parent


@unittest.skipUnless(shutil.which("node"), "Node.js no está instalado")
class TestLogicaJs(unittest.TestCase):
    def test_node(self):
        r = subprocess.run(["node", "--test", *map(str, sorted(TESTS.glob("*.test.js")))],
                           capture_output=True, text=True, timeout=120)
        self.assertEqual(r.returncode, 0, r.stdout[-4000:] + r.stderr[-2000:])


if __name__ == "__main__":
    unittest.main()
