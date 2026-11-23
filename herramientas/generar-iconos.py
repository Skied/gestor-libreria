"""Genera los iconos de la Biblioteca: estantería de 3 baldas (libros, videojuegos, juegos de mesa).
Uso: python3 herramientas/generar-iconos.py   (requiere Pillow; escribe en la raíz del repo)
Geometría vectorial en una rejilla de 64x64; la versión de 16 px está dibujada a mano píxel a píxel
porque a ese tamaño la vectorial se emborrona."""
from pathlib import Path
from PIL import Image, ImageColor, ImageDraw

BG, INK = "#EFEBCB", "#B1533A"
out = Path(__file__).resolve().parent.parent

# (tipo, color, datos)
shapes = [
    # marco
    ("rrect", INK, (2, 2, 62, 62, 10)),
    ("rrect", BG, (6, 6, 58, 58, 6)),
    # baldas
    ("rect", INK, (6, 21, 58, 24)),
    ("rect", INK, (6, 39, 58, 42)),
    # balda 1: libros
    ("rect", INK, (10, 9, 15, 21)),
    ("rect", INK, (17, 11.5, 22, 21)),
    ("rect", INK, (24, 8, 29, 21)),
    ("rect", INK, (31, 10, 36, 21)),
    ("poly", INK, [(38, 21), (43, 21), (52, 11.5), (47.5, 9)]),
    # balda 2: mando de videojuegos
    ("rrect", INK, (15, 26, 49, 35.5, 5)),
    ("circle", INK, (20.5, 34, 5)),
    ("circle", INK, (43.5, 34, 5)),
    ("rect", BG, (20.8, 27.5, 23.6, 34.5)),   # cruceta
    ("rect", BG, (18.7, 29.6, 25.7, 32.4)),
    ("circle", BG, (40.5, 29.5, 1.9)),         # botones
    ("circle", BG, (45, 32, 1.9)),
    # balda 3: juegos de mesa (cajas apiladas, meeple y dado)
    ("rect", INK, (9, 51, 29, 58)),
    ("rect", INK, (11, 45, 27, 50)),
    ("circle", INK, (38, 46.3, 2.8)),
    ("poly", INK, [(35.5, 49), (40.5, 49), (44, 51.3), (44, 53.2), (41, 53.2), (42.6, 58),
                   (39.4, 58), (38, 55.3), (36.6, 58), (33.4, 58), (35, 53.2), (32, 53.2), (32, 51.3)]),
    ("rrect", INK, (46, 49, 55, 58, 1.8)),
    ("circle", BG, (48.6, 51.6, 1.1)),
    ("circle", BG, (50.5, 53.5, 1.1)),
    ("circle", BG, (52.4, 55.4, 1.1)),
]


def svg():
    parts = []
    for kind, c, d in shapes:
        if kind == "rect":
            x0, y0, x1, y1 = d
            parts.append(f'<rect x="{x0}" y="{y0}" width="{x1-x0:g}" height="{y1-y0:g}" fill="{c}"/>')
        elif kind == "rrect":
            x0, y0, x1, y1, r = d
            parts.append(f'<rect x="{x0}" y="{y0}" width="{x1-x0:g}" height="{y1-y0:g}" rx="{r}" fill="{c}"/>')
        elif kind == "circle":
            x, y, r = d
            parts.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{c}"/>')
        else:
            pts = " ".join(f"{x:g},{y:g}" for x, y in d)
            parts.append(f'<polygon points="{pts}" fill="{c}"/>')
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">\n  '
            + "\n  ".join(parts) + "\n</svg>\n")


def raster(size, opaque=False, ss=16):
    k = size * ss / 64
    im = Image.new("RGBA", (size * ss,) * 2, BG if opaque else (0, 0, 0, 0))
    dr = ImageDraw.Draw(im)
    for kind, c, d in shapes:
        if kind == "rect":
            dr.rectangle([v * k for v in d], fill=c)
        elif kind == "rrect":
            *b, r = d
            dr.rounded_rectangle([v * k for v in b], radius=r * k, fill=c)
        elif kind == "circle":
            x, y, r = d
            dr.ellipse([(x - r) * k, (y - r) * k, (x + r) * k, (y + r) * k], fill=c)
        else:
            dr.polygon([(x * k, y * k) for x, y in d], fill=c)
    return im.resize((size, size), Image.LANCZOS)



# 16x16 a mano: '#' tinta, '.' fondo (esquinas transparentes)
G = """\
.##############.
#..............#
#...#...#....#.#
#.#.#.#.#...#..#
#.#.#.#.#..#...#
################
#..............#
#..##.####.##..#
#.##...##.#.##.#
#.###.#....###.#
################
#..............#
#..##...#..###.#
#.####.###.#.#.#
#.####.#.#.###.#
.##############.""".splitlines()


def icon16():
    im = Image.new("RGBA", (16, 16), (0, 0, 0, 0))
    for y, row in enumerate(G):
        for x, ch in enumerate(row):
            if ch == "#": im.putpixel((x, y), ImageColor.getrgb(INK))
            elif not ((x in (0, 15)) and (y in (0, 15))): im.putpixel((x, y), ImageColor.getrgb(BG))
    return im

raster(180, opaque=True).save(out / "apple-touch-icon.png", optimize=True)
sizes = (16, 32, 48, 64)
imgs = [icon16()] + [raster(s) for s in sizes[1:]]
imgs[-1].save(out / "favicon.ico", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
