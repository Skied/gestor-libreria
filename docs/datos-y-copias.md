# Datos y copias de seguridad

[← Volver al README](../README.md)

Todo vive en una carpeta: `/data` en Docker (volumen `biblioteca-datos`) o
`/var/lib/biblioteca` sin Docker.

- `biblioteca.db`: la base de datos SQLite (libros, series, deseados, préstamos…).
- `covers/`: las portadas guardadas en el servidor.

En Docker sobrevive a reinicios, a `docker compose down` y a las actualizaciones de la
imagen; solo se borra con `docker compose down -v`.

## Qué guarda cada copia

| Copia | Base de datos | Portadas | Para qué |
|---|---|---|---|
| **⚙ → Datos y copias → Copia completa (ZIP)** | ✔ | ✔ | Guardarla fuera del servidor o llevarla a otro |
| Copia diaria automática (sin Docker) | ✔ | — | Volver a un día concreto |
| Copia del volumen o del LXC entero | ✔ | ✔ | Restaurar todo o llevarlo a otro servidor |
| **⚙ → Datos y copias → Exportar JSON** | Casi todo | — | Pasar los datos a otra instalación |
| **Exportar todo a CSV** | Los ítems | — | Abrirlos en una hoja de cálculo |

**Exportar JSON / CSV no incluye las imágenes de las portadas**, solo su ruta
(`/covers/…`): en otra instalación esos libros se verían sin portada. Tampoco guarda el id
de Hardcover de cada serie ni los libros de Calibre-Web descartados.

## Copia completa (ZIP)

**⚙ → Datos y copias → Copia completa (ZIP)** descarga `biblioteca-completa-AAAA-MM-DD.zip`
con la base de datos (copiada en caliente, coherente aunque la web esté en uso), todas las
portadas (`covers/`) y un `LEEME.txt`. También se puede descargar desde la terminal:

```bash
curl -o biblioteca-completa.zip http://servidor:8000/api/backup.zip
```

Para restaurarla, con el servidor parado, descomprime el ZIP en la carpeta de datos
sustituyendo `biblioteca.db` y `covers/`, y borra `biblioteca.db-wal` y `biblioteca.db-shm`:

```bash
systemctl stop biblioteca
cd /var/lib/biblioteca
unzip -o /ruta/biblioteca-completa-AAAA-MM-DD.zip -x LEEME.txt
rm -f biblioteca.db-wal biblioteca.db-shm
chown -R biblioteca: /var/lib/biblioteca
systemctl start biblioteca
```

## Copia diaria automática (instalación sin Docker)

`biblioteca-copia.timer` lanza cada noche a las 02:30 `copia-biblioteca.py`, que:

- copia la base de datos en caliente (la web sigue funcionando),
- comprueba que la copia está sana (`PRAGMA integrity_check`),
- la guarda como `copias/biblioteca-AAAA-MM-DD.db` y conserva las últimas 14.

Las portadas no se copian aquí: conviene que la copia del LXC entero (p. ej. la de Proxmox)
las incluya. A las 02:30 se adelanta a una copia nocturna del LXC a las 03:00, que así lleva
también una base de datos copiada en limpio.

```bash
systemctl start biblioteca-copia      # hacer una copia ahora
journalctl -u biblioteca-copia        # ver las últimas
```

### Restaurar una copia

```bash
systemctl stop biblioteca
cd /var/lib/biblioteca
cp biblioteca.db biblioteca-antes-de-restaurar.db       # por si acaso
cp copias/biblioteca-AAAA-MM-DD.db biblioteca.db
rm -f biblioteca.db-wal biblioteca.db-shm
chown biblioteca: biblioteca.db
systemctl start biblioteca
```

## Copia rápida de la base de datos con Docker

```bash
# copia consistente con el contenedor en marcha (no incluye las portadas)
docker compose exec biblioteca python -c "import sqlite3; s=sqlite3.connect('/data/biblioteca.db'); d=sqlite3.connect('/data/copia.db'); s.backup(d); d.close()"
docker compose cp biblioteca:/data/copia.db ./biblioteca-$(date +%F).db
```

## Llevar la biblioteca a otro servidor (con portadas)

Copia el volumen entero. Su nombre real lleva delante el de la carpeta del proyecto
(p. ej. `biblioteca_biblioteca-datos`); compruébalo con `docker volume ls`.

```bash
# 1) en el equipo de origen, dentro de la carpeta del proyecto
docker compose stop
docker run --rm -v biblioteca_biblioteca-datos:/data -v "$PWD":/copia alpine \
  tar czf /copia/biblioteca-datos.tgz -C /data .
docker compose start

# 2) lleva biblioteca-datos.tgz al otro servidor y, ANTES del primer «docker compose up»:
docker volume create biblioteca_biblioteca-datos
docker run --rm -v biblioteca_biblioteca-datos:/data -v "$PWD":/copia alpine \
  sh -c 'tar xzf /copia/biblioteca-datos.tgz -C /data && chown -R 1000:1000 /data'
docker compose up -d --build
```

Si el servidor de destino ya tenía datos, se mezclarían con los copiados: para
sustituirlos, para el contenedor y vacía el volumen antes (`docker compose down -v` lo
borra entero).

## Importar JSON

**⚙ → Datos y copias → Importar JSON** **sustituye toda la biblioteca** por la copia
(pide confirmación). Antes de hacerlo, asegúrate de tener una copia reciente.

Al actualizar desde una versión muy antigua (con películas y música), el servidor guardó
una copia `biblioteca-antes-de-grupos-AAAA-MM-DD.json` junto a la base de datos; se puede
importar de esta forma.
