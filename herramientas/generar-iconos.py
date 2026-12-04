"""Genera los iconos de la Biblioteca: en una balda, un libro de pie con una «B» (libros), la caja
tumbada de un juego de mesa con un meeple (juegos de mesa) y, encima, un mando blanco (videojuegos).
Uso: python3 herramientas/generar-iconos.py [--svg RUTA]   (requiere Pillow; escribe en la raíz del repo)
Figuras geométricas en una rejilla de 64x64, sin depender de ninguna fuente. La versión de 16 px
está dibujada a mano píxel a píxel porque a ese tamaño la vectorial se emborrona. Azules, blanco y marino
de la paleta de la app (styles.css)."""
import sys
from pathlib import Path
from PIL import Image, ImageColor, ImageDraw

NAVY, CREAM, WHITE = "#1f2a37", "#f3ead8", "#ffffff"
BLUE, BLUE_DARK = "#2f8fd8", "#1f72b3"   # libro y caja: dos tonos del azul de la app
out = Path(__file__).resolve().parent.parent
SHELF = 50   # todo apoya en la balda


def letter_b(x, y, w, h, st, ink, hole):
    mid = y + h * 0.47                       # la panza de abajo, algo mayor
    return [("rrect", ink, (x, y, x + w - 1, mid + st / 2, (mid + st / 2 - y) / 2)),
            ("rrect", ink, (x, mid - st / 2, x + w, y + h, (y + h - mid + st / 2) / 2)),
            ("rrect", hole, (x + st, y + st, x + w - 1 - st, mid - st / 2, 1.2)),
            ("rrect", hole, (x + st, mid + st / 2, x + w - st, y + h - st, 1.2)),
            ("rect", ink, (x, y, x + st + .5, y + h))]


def book(x, top, w=14):
    """Libro (de pie): lomo con dos franjas oscuras y la «B»."""
    lw, lh = w * .62, 13
    lx, ly = x + (w - lw) / 2, (top + SHELF) / 2 - lh / 2
    return [("rrect", BLUE, (x, top, x + w, SHELF, 1.5)),
            ("rect", NAVY, (x, top + 4, x + w, top + 5.6)),
            ("rect", NAVY, (x, SHELF - 5.6, x + w, SHELF - 4)),
            *letter_b(lx, ly, lw, lh, 2.4, WHITE, BLUE)]


def meeple(cx, y, s=1.0):
    """La ficha típica de los juegos de mesa: cabeza redonda, brazos abiertos y dos piernas."""
    pts = [(-1.9, 4.4), (-6.3, 5.4), (-6.6, 7.9), (-3.1, 8.7), (-5.3, 13), (-1.5, 13), (0, 10.4),
           (1.5, 13), (5.3, 13), (3.1, 8.7), (6.6, 7.9), (6.3, 5.4), (1.9, 4.4)]
    r = 2.7 * s
    return [("ellipse", WHITE, (cx - r, y, cx + r, y + 2 * r)),
            ("poly", WHITE, [(cx + px * s, y + py * s) for px, py in pts])]


def board_game(x, top, w=32):
    """Juego de mesa: una caja lisa tumbada, de esquinas casi rectas, con un meeple delante."""
    return [("rrect", BLUE_DARK, (x, top, x + w, SHELF, .8)),
            *meeple(x + w / 2, top + (SHELF - top - 13) / 2)]


def controller(x, bottom, w=26):
    """Mando (videojuegos): cuerpo ancho con dos mangos, cruceta a la izquierda y dos botones."""
    c = WHITE
    return [("rrect", c, (x, bottom - 13.5, x + w, bottom - 3.5, 5)),
            ("ellipse", c, (x, bottom - 10.5, x + 8.5, bottom)),               # mangos
            ("ellipse", c, (x + w - 8.5, bottom - 10.5, x + w, bottom)),
            ("rect", NAVY, (x + 3.3, bottom - 9.4, x + 9.7, bottom - 7.6)),    # cruceta
            ("rect", NAVY, (x + 5.6, bottom - 11.7, x + 7.4, bottom - 5.3)),
            ("ellipse", NAVY, (x + w - 8.6, bottom - 12, x + w - 6, bottom - 9.4)),   # botones
            ("ellipse", NAVY, (x + w - 6, bottom - 9.4, x + w - 3.4, bottom - 6.8))]


# (tipo, color, datos)
shapes = [
    ("rrect", NAVY, (2, 2, 62, 62, 12)),
    *book(8, 12),
    *board_game(24.5, 32),
    *controller(27.5, 32.5),                  # tumbado encima de la caja
    ("rrect", CREAM, (5, 50.5, 59, 54.5, 2)),   # la balda
]


def svg():
    parts = []
    for kind, c, d in shapes:
        if kind == "rect":
            x0, y0, x1, y1 = d
            parts.append(f'<rect x="{x0:g}" y="{y0:g}" width="{x1-x0:g}" height="{y1-y0:g}" fill="{c}"/>')
        elif kind == "rrect":
            x0, y0, x1, y1, r = d
            parts.append(f'<rect x="{x0:g}" y="{y0:g}" width="{x1-x0:g}" height="{y1-y0:g}" rx="{r:g}" fill="{c}"/>')
        elif kind == "ellipse":
            x0, y0, x1, y1 = d
            parts.append(f'<ellipse cx="{(x0+x1)/2:g}" cy="{(y0+y1)/2:g}" rx="{(x1-x0)/2:g}" ry="{(y1-y0)/2:g}" fill="{c}"/>')
        else:
            pts = " ".join(f"{x:g},{y:g}" for x, y in d)
            parts.append(f'<polygon points="{pts}" fill="{c}"/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n  '
            + "\n  ".join(parts) + "\n</svg>\n")


def raster(size, items=None, ss=16):
    k = size * ss / 64
    im = Image.new("RGBA", (size * ss,) * 2, (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    for kind, c, d in items or shapes:
        if kind == "rect":
            dr.rectangle([v * k for v in d], fill=c)
        elif kind == "rrect":
            *b, r = d
            dr.rounded_rectangle([v * k for v in b], radius=r * k, fill=c)
        elif kind == "ellipse":
            dr.ellipse([v * k for v in d], fill=c)
        else:
            dr.polygon([(x * k, y * k) for x, y in d], fill=c)
    return im.resize((size, size), Image.LANCZOS)


def touch_icon(size=180):
    """iOS recorta las esquinas por su cuenta: fondo a sangre, sin esquinas redondeadas."""
    return raster(size, [("rect", NAVY, (0, 0, 64, 64))] + shapes[1:]).convert("RGB")


# 16x16 a mano: '.' transparente (esquinas), '#' fondo, b libro, k caja, v mando,
# w letra y meeple, c balda
G = """\
.##############.
################
################
################
#bbbb##vvvvvvv##
#######v#vvv#v##
#bwwb##vv###vv##
#bwbw#kkkkkkkkk#
#bwwb#kkkkwkkkk#
#bwbw#kkwwwwwkk#
#bwwb#kkkwwwkkk#
######kkkwkwkkk#
#bbbb#kkkkkkkkk#
#cccccccccccccc#
################
.##############.""".splitlines()
assert len(G) == 16 and all(len(r) == 16 for r in G)

PALETTE = {"#": NAVY, "b": BLUE, "k": BLUE_DARK, "v": WHITE, "w": WHITE, "c": CREAM}


def icon16():
    im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for y, row in enumerate(G):
        for x, ch in enumerate(row):
            if ch != ".":
                im.putpixel((x, y), ImageColor.getrgb(PALETTE[ch]))
    return im


if __name__ == "__main__":
    if "--svg" in sys.argv:
        Path(sys.argv[sys.argv.index("--svg") + 1]).write_text(svg(), encoding="utf-8")
    touch_icon().save(out / "apple-touch-icon.png", optimize=True)
    sizes = (16, 32, 48, 64)
    imgs = [icon16()] + [raster(s) for s in sizes[1:]]
    imgs[-1].save(out / "favicon.ico", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
