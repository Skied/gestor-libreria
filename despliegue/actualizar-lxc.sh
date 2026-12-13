#!/usr/bin/env bash
# Copia la versión actual de la app al LXC de Proxmox y reinicia el servicio.
# Antes guarda la versión instalada en /opt/biblioteca-anterior, para poder volver atrás.
# Uso: despliegue/actualizar-lxc.sh [--volver] [root@IP-de-Proxmox] [id-del-LXC]
#   --volver   deja instalada la versión anterior (la guardada en la última actualización)
# Requiere acceso SSH como root a Proxmox. Los datos (/var/lib/biblioteca) no se tocan.
set -euo pipefail
VOLVER=0
if [ "${1:-}" = "--volver" ]; then VOLVER=1; shift; fi
PVE=${1:-root@192.168.1.60}
CT=${2:-101}
DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP=/opt/biblioteca
ANTERIOR=/opt/biblioteca-anterior

if [ $VOLVER = 1 ]; then
  # intercambia la instalada y la anterior: si se vuelve a ejecutar, se deshace
  ssh "$PVE" "set -e
    pct exec $CT -- sh -c 'test -d $ANTERIOR || { echo \"No hay versión anterior en $ANTERIOR\"; exit 1; }
      rm -rf $APP.tmp && mv $APP $APP.tmp && mv $ANTERIOR $APP && mv $APP.tmp $ANTERIOR'
    pct exec $CT -- systemctl restart biblioteca; sleep 2
    pct exec $CT -- systemctl is-active biblioteca"
  echo "Biblioteca devuelta a la versión anterior en el LXC $CT (la que había queda en $ANTERIOR)."
  exit 0
fi

FILES=(server.py metadata.py boardgames.py videogames.py calibre_opds.py index.html app.js logica.js styles.css favicon.ico apple-touch-icon.png logo.png
       manifest.webmanifest sw.js icon-192.png icon-512.png icon-maskable-512.png)
TMP=/root/biblioteca-actualizacion
ssh "$PVE" "mkdir -p $TMP"
scp -q "${FILES[@]/#/$DIR/}" "$PVE:$TMP/"
scp -q "$DIR/despliegue/copia-biblioteca.py" "$PVE:$TMP/"
ssh "$PVE" "set -e
  pct exec $CT -- sh -c 'rm -rf $ANTERIOR && cp -a $APP $ANTERIOR'
  for f in ${FILES[*]}; do pct push $CT $TMP/\$f $APP/\$f; done
  pct push $CT $TMP/copia-biblioteca.py $APP/copia-biblioteca.py --perms 755
  pct exec $CT -- systemctl restart biblioteca; sleep 2
  pct exec $CT -- systemctl is-active biblioteca; rm -r $TMP"
echo "Biblioteca actualizada en el LXC $CT (la versión anterior queda en $ANTERIOR;"
echo "para volver a ella: despliegue/actualizar-lxc.sh --volver)."
