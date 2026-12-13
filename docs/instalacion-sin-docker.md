# Instalación sin Docker (LXC de Proxmox o cualquier Debian)

[← Volver al README](../README.md)

La app solo usa la biblioteca estándar de Python 3, así que puede correr como servicio de
systemd, sin Docker. Así está pensada para un LXC Debian de Proxmox.

## Instalar

En el LXC (como root), con una copia del repositorio:

```bash
apt install python3
useradd --system --home-dir /var/lib/biblioteca --shell /usr/sbin/nologin biblioteca
mkdir -p /opt/biblioteca /var/lib/biblioteca && chown biblioteca: /var/lib/biblioteca
cp server.py metadata.py boardgames.py videogames.py calibre_opds.py index.html app.js logica.js styles.css \
   favicon.ico apple-touch-icon.png logo.png manifest.webmanifest sw.js icon-*.png \
   despliegue/copia-biblioteca.py /opt/biblioteca/
cp despliegue/biblioteca.service despliegue/biblioteca-copia.service \
   despliegue/biblioteca-copia.timer /etc/systemd/system/
# opcional: claves de metadatos y Calibre-Web (formato de .env.example), solo legible por root
install -m 600 .env /etc/biblioteca.env
systemctl daemon-reload
systemctl enable --now biblioteca biblioteca-copia.timer
```

- La web queda en el puerto 8000; los datos, en `/var/lib/biblioteca`.
- `biblioteca-copia.timer` hace cada noche una copia de la base de datos (ver
  [Datos y copias de seguridad](datos-y-copias.md#copia-diaria-automática-instalación-sin-docker)).
- Sin `BIBLIOTECA_USER` y `BIBLIOTECA_PASSWORD` en `/etc/biblioteca.env` no se pide
  contraseña: déjalo así solo si el puerto no es accesible desde fuera de tu red.

## Actualizar desde tu ordenador

`despliegue/actualizar-lxc.sh` copia la versión actual de la app al LXC a través de
Proxmox (`pct push`) y reinicia el servicio. Necesita acceso SSH como root a Proxmox. Los
datos no se tocan.

```bash
despliegue/actualizar-lxc.sh root@IP-DE-PROXMOX ID-DEL-LXC
```

Antes de copiar nada guarda la versión instalada en `/opt/biblioteca-anterior`. Si la
nueva da problemas, vuelve a la anterior con:

```bash
despliegue/actualizar-lxc.sh --volver root@IP-DE-PROXMOX ID-DEL-LXC
```

`--volver` intercambia las dos versiones: ejecutarlo otra vez deshace la vuelta atrás.
Los datos no se tocan, pero si la versión nueva ya actualizó la base de datos, la anterior
podría no entenderla: en ese caso restaura también una
[copia de la base de datos](datos-y-copias.md#restaurar-una-copia).

Si añades un fichero nuevo a la app, añádelo también a la lista `FILES` del script.

## Pasar los datos desde una instalación Docker

Extrae el volumen (`biblioteca.db` y `covers/`, ver
[Datos y copias de seguridad](datos-y-copias.md#llevar-la-biblioteca-a-otro-servidor-con-portadas))
en `/var/lib/biblioteca` con el servicio parado y haz `chown -R biblioteca: /var/lib/biblioteca`.

## Desarrollo

```bash
python3 server.py         # http://localhost:8000, datos en data/biblioteca.db
```

Opciones: `--host`, `--port` y `--db` (o `BIBLIOTECA_HOST`, `BIBLIOTECA_PORT` y `BIBLIOTECA_DB`).
Por defecto escucha solo en `127.0.0.1`.

### Pruebas

```bash
python3 -m unittest discover -s tests -v
```

Si está instalado Node.js, también lanzan las de `logica.js` (importación CSV y orden de
las series), que se pueden pasar por separado con `node --test tests/*.test.js`.

No necesitan conexión ni dependencias: usan bases de datos temporales y fuentes de
metadatos falsas. Cubren el estado de lectura, las series, los préstamos, la exportación
e importación, las migraciones de bases de datos antiguas, la API (con y sin contraseña)
y la cascada de metadatos (qué ISBN y qué edición se aceptan).
