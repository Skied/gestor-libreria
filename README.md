# Biblioteca

Gestor de catálogo inspirado en Libib, organizado en tres grupos: **Libros**, **Juegos de mesa** y **Videojuegos**.

- **Menú superior:** los tres grupos. A la derecha, la rueda ⚙ abre los ajustes (copias de seguridad y usuarios de préstamo, comunes a todos los grupos).
- **Menú lateral de cada grupo:** Catálogo, Añadir ítems, Colecciones, Préstamos y Panel. Todo lo que se añade en un grupo es de su tipo. En el móvil se abre con el botón **☰** a la izquierda de los grupos.
- **Colecciones:** cada una pertenece a un grupo y solo contiene ítems de ese tipo. Cada grupo conserva al menos una.
- **Libros:** en lugar de colecciones tiene cuatro colecciones predefinidas según el estado de lectura: **Pendiente**, **Leyendo**, **Leído** y **Abandonado**. Cada una se puede filtrar por etiquetas y ordenar por título, autor, publicación original, nº de páginas, fecha añadido, inicio o fin de lectura.
  - **Estado de lectura:** no se elige, sale de las fechas. Sin fechas es *Pendiente* (el estado por defecto); con fecha de inicio, *Leyendo*; con fecha de fin, *Leído*. El interruptor *Abandonado* tiene prioridad.
  - **Serie completa:** interruptor (por defecto *No*) que vale para toda la serie: al cambiarlo en un libro cambia en todos los de su serie.
  - **Préstamos:** el botón **+** junto al título abre un buscador con todos los libros (por título, autor, ISBN o serie) y un campo de texto libre para el nombre de la persona. También se puede prestar desde la ficha de cada libro.
  - **Importar desde Libib:** *Añadir ítems → Importar CSV* acepta la exportación de Libib tal cual: lee páginas, fecha de alta, fechas de lectura y estado (un «completado» sin fecha toma la fecha de alta), reparte cada fila a su grupo por `item_type` y omite lo que ya existe (mismo ISBN, o mismo título y autor si no hay ISBN).
  - **Físico o digital:** cada libro es *digital* por defecto. Se marca como físico con el interruptor «Libro físico» de su ficha, o al añadirlo con el interruptor de *Añadir ítems*. **Solo se prestan los libros físicos.**
  - **Vistas del catálogo:** Portadas, Lista, Series y **Mi librería** (solo los libros físicos).
  - **Nº en la serie:** campo opcional junto a la serie, para el orden dentro de ella. Admite decimales con hasta 3 cifras enteras y 3 decimales (`0`, `0.5`, `8.5`, `100.100`, máximo `999.999`) y se guarda tal como se escribe. En CSV, columna `series_order`.
  - **Autores:** al pulsar el nombre de un autor (en la ficha, bajo la portada, en Lista o en Mi librería) se ven todos sus libros en el catálogo, con el filtro «Autor: … ×» para quitarlo. Si hay varios autores separados por comas, cada uno es un enlace. En juegos de mesa y videojuegos funciona igual con el diseñador o la plataforma.
  - **Metadatos y portadas:** búsqueda en cascada en el servidor: **Open Library → Google Books → Hardcover → Calibre-Web → Amazon** (esta última solo para la portada, por el ISBN-10 de los libros con ISBN 978…), solo las configuradas en `.env` y solo mientras falte algo (portada, géneros, descripción, páginas, editorial, fecha y, si el libro no lo tiene, ISBN). El **ISBN** se busca por título y autor y solo se acepta si el título principal coincide casi exacto y el autor también (sin autor no se propone); si hay varias ediciones se prefiere la del idioma del título, así «Alas de sangre» da la edición española y «Fourth Wing» la inglesa. Los libros que solo existen en Kindle no tienen ISBN y se quedan sin él. Se usa al añadir libros, con el botón **Completar metadatos** de la ficha (enseña lo encontrado y aplicas lo que elijas) y con **⚙ → Completar toda la librería** (en segundo plano, solo rellena huecos). Si ninguna tiene la portada (p. ej. autopublicados con ISBN 979…), pega en el campo de portada del editor el enlace del libro en Amazon (también el corto que comparte su app) y se descarga su portada. Las portadas se descargan y se guardan en el servidor (`/data/covers`, dentro del volumen de Docker).
  - **Tipo de libro:** *Novela* (por defecto), *Novela ligera*, *Manga* o *Cómic*. Se elige en la ficha o, para lo que se añade, en *Añadir ítems*; tiene filtro en el catálogo, distintivo en la portada (salvo las novelas) y recuento en el Panel. «Completar metadatos» lo propone si los géneros encontrados lo indican («Light Novel», «Manga», «Comics»…). En CSV, columna `book_kind`.
  - **Vista Lista:** columnas fijas *Título, Autor/es, Fecha añadido, Estado y Géneros*; con **☷ Columnas** se añaden Tipo, Formato, Inicio y Fin de lectura, Páginas, Publicación, Editorial (y Portada o Valoración). La elección se recuerda en el navegador para cada grupo. Las fechas se muestran como dd/mm/aaaa.
  - **🪄 Deseados:** libros que quieres comprar. No cuentan en la biblioteca (catálogo, estados, series, préstamos, panel). Tienen prioridad, precio y fecha de salida; la pantalla separa *Disponibles* de *Próximos lanzamientos* y suma el precio total. **Ya lo tengo** pregunta si es físico o digital y lo pasa a *Pendiente*. Se añaden con el **+** de Deseados o con el interruptor «Añadir a Deseados» de *Añadir ítems*.
  - **📅 Próximos lanzamientos:** con el botón **Buscar próximos lanzamientos** se consultan en **Hardcover** (necesita `BIBLIOTECA_HARDCOVER_TOKEN`) tus series no marcadas como completas y se listan los libros que van después de tu último número y no tienes ni deseas: *Próximamente* (fecha futura o anunciados sin fecha) y *Ya publicados que te faltan*. Cada uno se añade con **➕ Pendiente** (pregunta físico o digital) o **🪄 Deseados** (con su fecha de salida). Se omiten los números con decimales (relatos y extras). Las fechas son las de la edición original, normalmente en inglés. Tarda alrededor de un minuto; el resultado se guarda hasta la siguiente búsqueda.
  - **Huecos en tus series:** en Deseados se listan los números que faltan entre el primero y el último que tienes de cada serie (según el *Nº en la serie* o el número del título), y en «Posible siguiente libro» el siguiente número de las series no marcadas como completas. Un clic lo añade a Deseados.
  - **Juegos de mesa por código de barras:** al escanear o escribir el EAN/UPC se consulta **GameUPC**, que lo traduce a un juego de BoardGameGeek. Si el código está verificado se abre la ficha ya rellena; si no, eliges entre los candidatos (con portada y % de confianza) o buscas por nombre. Con `BIBLIOTECA_BGG_TOKEN`, **BoardGameGeek** añade diseñadores, editorial, duración, descripción y categorías, permite buscar por nombre y activa **Completar metadatos** con datos completos en la ficha del juego.
  - **Series desde Hardcover:** al añadir un libro (por ISBN o búsqueda) o con «Completar metadatos» se rellenan la serie y el nº en la serie. Si la serie de Hardcover es una de las tuyas se usa **tu nombre** (se relacionan por su id en Hardcover, aunque allí se llame distinto, p. ej. «Flesh and Fire» → *De carne y fuego*) y el libro hereda su «completa»; una serie nueva solo se marca completa si Hardcover lo indica. En la vista **Series**, **✔ Comprobar series completas** lista las series cuyo estado no coincide con Hardcover para que marques las que quieras.
  - **Panel de la librería:** gráfica **Leídos por mes** (por la fecha de fin de lectura) con el total del año, las páginas y la comparación con el año anterior, y un selector de año; y gráfica de **Crecimiento** con las líneas de *Leído* (acumulado) y *Pendiente* al final de cada mes y sus cantidades. Al pasar el ratón se ven los libros de cada mes y los valores; los datos también están en una tabla. Al pulsar una barra se abre la lista de libros leídos ese mes; el total del año, los leídos de ese año; y las líneas, las listas de *Leído* o *Pendiente*.
  - **Portada propia:** en la ficha (al añadir a mano o al editar) se puede **subir una imagen** o, desde el móvil, **hacer una foto** con la cámara. La imagen se reduce en el navegador (máx. 1200 px, JPEG) y se guarda en el servidor con el resto de portadas. Funciona también sin HTTPS.
  - **Importar desde Calibre-Web:** en **⚙ → Datos y copias → Calibre-Web**, *Revisar Calibre-Web* lee su catálogo **OPDS** (`<url>/opds`, con tu usuario y contraseña), lo compara con la biblioteca (por id de Calibre, ISBN, o título y autor) y lista los libros que faltan y los que tienes en Deseados. Los que marques se añaden como **digitales** en *Pendiente* con su serie y nº, géneros (las etiquetas de Calibre) y portada; opcionalmente, los marcados como leídos en Calibre-Web pasan a *Leído* con fecha de hoy. Los que no quieras se pueden descartar para que no se vuelvan a proponer.
  - **Ficha de edición:** la portada va arriba del todo; la valoración (con medias estrellas) y las notas se editan en una ventana aparte con el botón **⭐ Añadir/Editar valoración y notas** del final, y se guardan con el resto al pulsar *Guardar*.
  - **Géneros:** campo propio (separado de las etiquetas), con filtro en el catálogo y búsqueda `genre:`. Al escribirlos en la ficha se autocompletan con los géneros que ya existen (sin importar tildes ni mayúsculas, los más usados primero).
  - **Vista «Series»:** agrupa los libros de cada serie con la etiqueta *Completa* (verde) o *Incompleta* (rojo); al pulsarla se cambia. «Completa» se guarda en la serie (tabla `series`), no en cada libro: al cambiarlo en un libro cambia en todos los de la serie, y el nombre se compara sin distinguir mayúsculas, tildes ni espacios repetidos. Los libros sin serie salen solos con la etiqueta *Standalone* (azul). Dentro de una serie se ordenan por su *Nº en la serie*; si no lo tienen, por el número al principio del título («1-…», «2-…»), y si tampoco, por fecha de publicación.
- **Búsqueda automática:** solo para libros (Open Library). En juegos de mesa y videojuegos se escanea el código de barras y se completa la ficha a mano.

Al actualizar desde una versión anterior (con películas y música), el servidor guarda primero una copia `biblioteca-antes-de-grupos-AAAA-MM-DD.json` junto a la base de datos, separa las colecciones que mezclaban tipos y elimina las películas y la música. A los libros que ya estaban leídos o en curso se les pone la fecha de alta como fecha de lectura, para que conserven su estado. Esa copia se puede importar en **⚙ → Datos y copias → Importar JSON**.
Web + API en Python (solo biblioteca estándar) con los datos en **SQLite**.

## Desplegar con Docker en otro PC

### Opción A: copiar la carpeta y construir allí (recomendada)

1. Copia la carpeta del proyecto al servidor (sin `data/`):
   ```bash
   scp -r Dockerfile docker-compose.yml .dockerignore .env.example server.py index.html app.js styles.css usuario@servidor:~/biblioteca/
   ```
2. En el servidor:
   ```bash
   cd ~/biblioteca
   cp .env.example .env      # y edita usuario, contraseña y puerto
   docker compose up -d --build
   ```
3. Abre `http://IP-DEL-SERVIDOR:8000`.

### Opción B: llevar la imagen ya construida

```bash
# en este PC
docker build -t biblioteca:latest .
docker save biblioteca:latest | gzip > biblioteca.tar.gz
scp biblioteca.tar.gz docker-compose.yml .env.example usuario@servidor:~/biblioteca/

# en el servidor
cd ~/biblioteca
gunzip -c biblioteca.tar.gz | docker load
cp .env.example .env      # edita los valores
docker compose up -d      # usa la imagen cargada, no construye
```

> Si el servidor tiene otra arquitectura (p. ej. Raspberry Pi / ARM), usa la opción A
> o construye con `docker buildx build --platform linux/arm64 -t biblioteca:latest --load .`

## Configuración (`.env`)

| Variable | Descripción |
|---|---|
| `BIBLIOTECA_USER` / `BIBLIOTECA_PASSWORD` | Si se definen las dos, la web pide usuario y contraseña. Sin ellas, **cualquiera que llegue al puerto puede modificar o borrar la biblioteca**. |
| `BIBLIOTECA_GOOGLE_BOOKS_KEY` | Clave de Google Books (Google Cloud → Books API). Opcional. |
| `BIBLIOTECA_HARDCOVER_TOKEN` | Token personal de [Hardcover](https://hardcover.app/account/api). Opcional. |
| `BIBLIOTECA_CALIBRE_WEB_URL` / `_USER` / `_PASSWORD` | Tu Calibre-Web: para importar sus libros (catálogo OPDS) y como fuente de metadatos. La URL debe ser accesible **desde el contenedor**: si Calibre-Web corre en el mismo servidor, usa la IP del servidor (p. ej. `http://192.168.1.50:8083`) o el nombre del contenedor en una red Docker común, no `localhost`. Opcional. |
| `BIBLIOTECA_GAMEUPC_URL` / `_KEY` | [GameUPC](https://gameupc.com) (código de barras → juego de BoardGameGeek). Sin definir usa su entorno de pruebas con la clave pública; para producción, su URL y tu clave. Opcional. |
| `BIBLIOTECA_BGG_TOKEN` | Token de una aplicación registrada en BoardGameGeek: datos completos de los juegos de mesa y búsqueda por nombre. Opcional. |
| `BIBLIOTECA_PUERTO` | Puerto del servidor donde se publica la web (por defecto 8000). |

La contraseña viaja sin cifrar por HTTP. Si la web va a estar accesible desde Internet,
ponla detrás de un proxy con HTTPS (Caddy, Nginx, Traefik…).

## Datos y copias de seguridad

Todo vive en el volumen Docker `biblioteca-datos` (`/data` dentro del contenedor):

- `/data/biblioteca.db`: la base de datos (libros, series, préstamos…).
- `/data/covers/`: las portadas guardadas en el servidor.

Sobrevive a reinicios, a `docker compose down` y a actualizaciones de la imagen
(solo se borra con `docker compose down -v`).

### Copiar los datos a otro servidor (con portadas)

**Exportar JSON / CSV no incluye las imágenes de las portadas**, solo su ruta (`/covers/…`):
en otra instalación esos libros se verían sin portada. Para llevarte la biblioteca completa,
copia el volumen entero.

El nombre real del volumen lleva delante el nombre de la carpeta del proyecto
(p. ej. `libib_biblioteca-datos` o `gestor-libreria_biblioteca-datos`). Compruébalo con `docker volume ls`.

```bash
# 1) en el equipo de origen, dentro de la carpeta del proyecto
docker compose stop
docker run --rm -v libib_biblioteca-datos:/data -v "$PWD":/copia alpine \
  tar czf /copia/biblioteca-datos.tgz -C /data .
docker compose start

# 2) lleva biblioteca-datos.tgz al otro servidor (scp, USB…) y, ANTES del primer «docker compose up»:
docker volume create gestor-libreria_biblioteca-datos
docker run --rm -v gestor-libreria_biblioteca-datos:/data -v "$PWD":/copia alpine \
  sh -c 'tar xzf /copia/biblioteca-datos.tgz -C /data && chown -R 1000:1000 /data'
docker compose up -d --build
```

Si el servidor de destino ya tenía datos, se mezclarían con los copiados: para sustituirlos,
para el contenedor y vacía el volumen antes (`docker compose down -v` lo borra entero).

### Copia de seguridad rápida (solo la base de datos)

```bash
# copia consistente con el contenedor en marcha (no incluye las portadas)
docker compose exec biblioteca python -c "import sqlite3; s=sqlite3.connect('/data/biblioteca.db'); d=sqlite3.connect('/data/copia.db'); s.backup(d); d.close()"
docker compose cp biblioteca:/data/copia.db ./biblioteca-$(date +%F).db
```

También puedes usar **⚙ → Datos y copias → Exportar JSON** en la web e importarlo en otra instalación
(sin las imágenes de las portadas, ver arriba).

### Actualizar a una versión nueva

```bash
docker compose up -d --build   # opción A
# o docker load + docker compose up -d   (opción B)
```

## Instalación sin Docker (LXC de Proxmox o cualquier Debian)

La app solo usa Python 3 estándar, así que puede correr como servicio del sistema:

```bash
apt install python3
useradd --system --home-dir /var/lib/biblioteca --shell /usr/sbin/nologin biblioteca
mkdir -p /opt/biblioteca /var/lib/biblioteca && chown biblioteca: /var/lib/biblioteca
cp server.py metadata.py calibre_opds.py index.html app.js styles.css /opt/biblioteca/
cp despliegue/biblioteca.service /etc/systemd/system/
# opcional: claves de metadatos y Calibre-Web (formato de .env.example), solo legible por root
install -m 600 .env /etc/biblioteca.env
systemctl daemon-reload && systemctl enable --now biblioteca
```

Para llevar los datos de una instalación Docker, extrae el volumen (`biblioteca.db` y `covers/`)
en `/var/lib/biblioteca` y haz `chown -R biblioteca: /var/lib/biblioteca`.

**Actualizar** una instalación en un LXC de Proxmox desde tu ordenador (con acceso SSH a Proxmox):

```bash
despliegue/actualizar-lxc.sh root@IP-DE-PROXMOX ID-DEL-LXC
```

## Ejecutar sin Docker (desarrollo)

```bash
python3 server.py            # http://localhost:8000, datos en data/biblioteca.db
```

## API

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/health` | Estado (sin autenticación; lo usa el healthcheck de Docker) |
| GET | `/api/state` | Colecciones, ítems, usuarios y préstamos |
| POST / PUT / DELETE | `/api/collections[/:id]` | Colecciones; al crear, `type` = `book`, `boardgame` o `videogame` (borrar elimina sus ítems) |
| POST / PUT / DELETE | `/api/items[/:id]` | Ítems |
| POST | `/api/items/bulk` | Alta masiva (`{items: [...]}`), usada por la importación CSV |
| POST / DELETE | `/api/patrons[/:id]` | Usuarios de préstamo (opcionales: solo se sugieren al escribir el nombre) |
| POST / PUT | `/api/loans[/:id]` | Préstamos: al crear, `{itemId, borrower, out, due}` (`borrower` = nombre en texto libre); `{returned}` o `{due}` para devolver o renovar |
| GET | `/api/export` | Exportación completa en JSON |
| POST | `/api/import` | Reemplaza todo con un JSON exportado |
| POST | `/api/reset` · `/api/wipe` | Datos de ejemplo · borrar todo |
