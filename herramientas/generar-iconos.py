"""Genera los iconos y el logo de la cabecera de BBV Collection a partir de herramientas/logo-bbv.png
(las letras «BBV» con un libro, un meeple y un mando sobre una balda; solo se usa su forma, el
canal alfa). Se pinta con la paleta de la app: letras blancas, balda en el naranja de acento y fondo
azul marino (styles.css).
Uso: python3 herramientas/generar-iconos.py   (requiere Pillow; escribe en la raíz del repo)
- logo.png: el logo de la cabecera, con fondo transparente para que quede sobre la barra.
- favicon.ico (16, 32, 48 y 64 px) y apple-touch-icon.png (180 px): el logo sobre un cuadrado
  azul marino.
- icon-192.png e icon-512.png: los de la app instalada (manifest.webmanifest).
- icon-maskable-512.png: el de Android, que lo recorta en círculo u otras formas; el logo va
  dentro de la zona segura (el 80 % central)."""
from pathlib import Path
from PIL import Image, ImageDraw

NAVY, ACCENT, WHITE = "#1f2a37", "#e98a3d", "#ffffff"   # --navy y --accent de styles.css
SHELF_ROW = 356              # en logo-bbv.png, de esta fila hacia abajo está la balda
HERE = Path(__file__).resolve().parent
out = HERE.parent


def colorize():
    alpha = Image.open(HERE / "logo-bbv.png").getchannel("A")
    im = Image.new("RGBA", alpha.size, WHITE)
    im.paste(ACCENT, (0, SHELF_ROW, alpha.width, alpha.height))
    im.putalpha(alpha)
    return im


mark = colorize()


def fit(im, w, h):
    """Escala `im` para que quepa en w×h sin deformarlo."""
    k = min(w / im.width, h / im.height)
    return im.resize((max(1, round(im.width * k)), max(1, round(im.height * k))), Image.LANCZOS)


def icon(size, rounded=True, pad=0.06):
    """El logo centrado en un cuadrado azul marino. A sangre (sin esquinas) para iOS, que las recorta."""
    ss = 4 * size if size < 128 else size          # se dibuja más grande y se reduce: bordes limpios
    im = Image.new("RGBA", (ss, ss), (0, 0, 0, 0))
    if rounded:
        ImageDraw.Draw(im).rounded_rectangle((0, 0, ss - 1, ss - 1), radius=ss * .2, fill=NAVY)
    else:
        im.paste(NAVY, (0, 0, ss, ss))
    m = fit(mark, ss * (1 - 2 * pad), ss * (1 - 2 * pad))
    im.alpha_composite(m, ((ss - m.width) // 2, (ss - m.height) // 2))
    return im.resize((size, size), Image.LANCZOS) if ss != size else im


if __name__ == "__main__":
    fit(mark, 400, 120).save(out / "logo.png", optimize=True)          # se muestra a 40 px de alto
    icon(180, rounded=False, pad=.1).convert("RGB").save(out / "apple-touch-icon.png", optimize=True)
    sizes = (16, 32, 48, 64)
    imgs = [icon(s, pad=.03 if s < 32 else .06) for s in sizes]
    imgs[-1].save(out / "favicon.ico", sizes=[(s, s) for s in sizes], append_images=imgs[:-1])
    for size in (192, 512):
        icon(size, rounded=False, pad=.1).convert("RGB").save(out / f"icon-{size}.png", optimize=True)
    icon(512, rounded=False, pad=.22).convert("RGB").save(out / "icon-maskable-512.png", optimize=True)
