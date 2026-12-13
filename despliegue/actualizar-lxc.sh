#!/usr/bin/env bash
# Copia la versión actual de la app al LXC de Proxmox y reinicia el servicio.
# Uso: despliegue/actualizar-lxc.sh [root@IP-de-Proxmox] [id-del-LXC]
# Requiere acceso SSH como root a Proxmox. Los datos (/var/lib/biblioteca) no se tocan.
set -euo pipefail
PVE=${1:-root@192.168.1.60}
CT=${2:-101}
DIR="$(cd "$(dirname "$0")/.." && pwd)"
FILES=(server.py metadata.py boardgames.py calibre_opds.py index.html app.js styles.css favicon.ico apple-touch-icon.png logo.png)
TMP=/root/biblioteca-actualizacion
ssh "$PVE" "mkdir -p $TMP"
scp -q "${FILES[@]/#/$DIR/}" "$PVE:$TMP/"
scp -q "$DIR/despliegue/copia-biblioteca.py" "$PVE:$TMP/"
ssh "$PVE" "set -e; for f in ${FILES[*]}; do pct push $CT $TMP/\$f /opt/biblioteca/\$f; done
  pct push $CT $TMP/copia-biblioteca.py /opt/biblioteca/copia-biblioteca.py --perms 755
  pct exec $CT -- systemctl restart biblioteca; sleep 2
  pct exec $CT -- systemctl is-active biblioteca; rm -r $TMP"
echo "Biblioteca actualizada en el LXC $CT."
