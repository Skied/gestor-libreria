#!/usr/bin/env python3
"""Copia diaria de la base de datos de la biblioteca.

Usa la copia en caliente de SQLite (la web puede seguir en marcha), comprueba que la
copia está sana y conserva las últimas COPIAS. Las portadas no se copian: las guarda la
copia del LXC en Proxmox.

    copia-biblioteca.py [--db /var/lib/biblioteca/biblioteca.db] [--dir .../copias] [--conservar 14]

Para restaurar: parar el servicio, copiar la copia encima de biblioteca.db (borrando
biblioteca.db-wal y -shm) y volver a arrancarlo.
"""
import argparse
import os
import sqlite3
import sys
from datetime import date
from pathlib import Path


def main():
    db_def = os.environ.get('BIBLIOTECA_DB', '/var/lib/biblioteca/biblioteca.db')
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--db', default=db_def)
    ap.add_argument('--dir', help='carpeta de las copias (por defecto, copias/ junto a la base de datos)')
    ap.add_argument('--conservar', type=int, default=14, help='copias diarias que se guardan')
    a = ap.parse_args()

    db = Path(a.db)
    if not db.is_file():
        print('no existe la base de datos %s' % db, file=sys.stderr)
        return 1
    dest_dir = Path(a.dir) if a.dir else db.parent / 'copias'
    dest_dir.mkdir(mode=0o750, exist_ok=True)
    dest = dest_dir / ('biblioteca-%s.db' % date.today().isoformat())
    tmp = dest.with_suffix('.db.tmp')
    tmp.unlink(missing_ok=True)

    src = sqlite3.connect('file:%s?mode=ro' % db, uri=True, timeout=60)
    out = sqlite3.connect(tmp)
    try:
        src.backup(out)
        ok = out.execute('PRAGMA integrity_check').fetchone()[0]
        n = out.execute('SELECT COUNT(*) FROM items').fetchone()[0]
    finally:
        out.close()
        src.close()
    if ok != 'ok':
        tmp.unlink(missing_ok=True)
        print('la copia no ha pasado la comprobación: %s' % ok, file=sys.stderr)
        return 1
    tmp.replace(dest)   # de golpe: nunca queda una copia a medias con el nombre bueno
    print('copia %s (%d ítems, %.1f MB)' % (dest, n, dest.stat().st_size / 1e6))

    copias = sorted(dest_dir.glob('biblioteca-????-??-??.db'))
    for viejo in copias[:-a.conservar] if a.conservar > 0 else []:
        viejo.unlink()
        print('borrada %s' % viejo.name)
    return 0


if __name__ == '__main__':
    sys.exit(main())
