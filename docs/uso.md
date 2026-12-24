# Guía de uso

[← Volver al README](../README.md)

La biblioteca se organiza en tres grupos: **Libros**, **Juegos de mesa** y **Videojuegos**.

## Instalar en el móvil

Si la abres con **HTTPS** (p. ej. detrás de Caddy), se instala como una app más, con su
icono y a pantalla completa:

- **Android (Chrome):** menú ⋮ → *Instalar aplicación* (o *Añadir a pantalla de inicio*).
- **iPhone (Safari):** botón Compartir → *Añadir a pantalla de inicio*.

Sin conexión se abre igualmente y muestra la última copia de la biblioteca, **solo para
consultar**: los cambios necesitan conexión con el servidor. Las portadas que ya has visto
también se guardan en el móvil. Por HTTP (con la IP y el puerto) funciona como una web
normal, sin instalarse.

## Navegación

- **Menú superior:** los tres grupos. A la derecha, la rueda ⚙ abre los ajustes (copias de seguridad y usuarios de préstamo, comunes a todos los grupos).
- **Menú lateral de cada grupo:** Catálogo, Añadir ítems, Colecciones, Préstamos y Panel. Todo lo que se añade en un grupo es de su tipo. En el móvil se abre con el botón **☰** a la izquierda de los grupos.
- **Colecciones:** cada una pertenece a un grupo y solo contiene ítems de ese tipo. Cada grupo conserva al menos una.
- **¿Qué leo ahora? / ¿A qué juego ahora?:** en los tres grupos, el menú lateral propone tres pendientes, cada uno por un motivo: *Sigue la serie* (el siguiente de una que ya has empezado), *A tu gusto* (géneros y autores de lo que has terminado, contando más lo reciente y lo bien valorado) y *Lleva esperando* (lo más antiguo de la biblioteca). Dice por qué lo propone. **Empezar** lo pone en marcha (en los libros, con la fecha de hoy) y **Otro** lo cambia. No propone lo prestado, ni series de las que ya estás con un libro o te falta el anterior.
- **Autores:** al pulsar el nombre de un autor (en la ficha, bajo la portada, en Lista o en Mi librería) se ven todos sus libros en el catálogo, con el filtro «Autor: … ×» para quitarlo. Si hay varios autores separados por comas, cada uno es un enlace. En juegos de mesa y videojuegos funciona igual con el diseñador o la plataforma. Al añadir o importar un libro y al buscar metadatos, el autor se escribe como ya lo tienes si solo cambian mayúsculas, tildes, puntos o espacios («Jennifer L Armentrout» → «Jennifer L. Armentrout»); al editar la ficha a mano se respeta lo que escribas.

## Libros

En lugar de colecciones, los libros tienen cuatro colecciones predefinidas según el estado de lectura: **Pendiente**, **Leyendo**, **Leído** y **Abandonado**. Cada una se puede filtrar por etiquetas y ordenar por título, autor, publicación original, nº de páginas, fecha añadido, inicio o fin de lectura.

- **Estado de lectura:** no se elige, sale de las fechas. Sin fechas es *Pendiente* (el estado por defecto); con fecha de inicio, *Leyendo*; con fecha de fin, *Leído*. El interruptor *Abandonado* tiene prioridad.
- **Leído, sin fecha:** para los que leíste hace años. En la ficha de un pendiente, *Ya lo leí, no recuerdo cuándo*; para marcar muchos de golpe, *Pendiente → Marcar los que ya leí* (por autor o por serie, con buscador, filtro de género y *Deshacer*). Cuentan como leídos, también en *¿Qué leo ahora?*, pero no en las gráficas por mes ni en el resumen del año; en la de crecimiento cuentan desde que se añadieron.
- **Relecturas:** *Releer*, en la ficha de un libro leído, empieza otra lectura hoy y conserva las anteriores: pasa a *Releyendo* y, al terminar, a *Leído ×2*. Cada lectura cuenta en el mes y el año en que se terminó. *Cancelar la relectura* lo devuelve a *Leído*. En *Editar → Lecturas* se corrigen, quitan o añaden lecturas anteriores.
- **Empezar y terminar en un toque:** en las portadas de los libros propios hay un botón para poner hoy como fecha de inicio (📖) o, si ya lo estás leyendo, como fecha de fin (✔), sin abrir el editor. En la ficha están las acciones **Empezar** y **Terminado**.
- **Serie completa:** interruptor (por defecto *No*) que vale para toda la serie: al cambiarlo en un libro cambia en todos los de su serie.
- **Préstamos:** el botón **+** junto al título abre un buscador con todos los libros (por título, autor, ISBN o serie) y un campo de texto libre para el nombre de la persona. También se puede prestar desde la ficha de cada libro.
- **Importar desde Libib:** *Añadir ítems → Importar CSV* acepta la exportación de Libib tal cual: lee páginas, fecha de alta, fechas de lectura y estado (un «completado» sin fecha queda como *Leído, sin fecha*), reparte cada fila a su grupo por `item_type` y omite lo que ya existe (mismo ISBN, o mismo título y autor si no hay ISBN).
- **Físico o digital:** cada libro es *digital* por defecto. Se marca como físico con el interruptor «Libro físico» de su ficha, o al añadirlo con el interruptor de *Añadir ítems*. **Solo se prestan los libros físicos.**
- **Vistas del catálogo:** Portadas, Lista, Series y **Mi librería** (solo los libros físicos).
- **Nº en la serie:** campo opcional junto a la serie, para el orden dentro de ella. Admite decimales con hasta 3 cifras enteras y 3 decimales (`0`, `0.5`, `8.5`, `100.100`, máximo `999.999`) y se guarda tal como se escribe. En CSV, columna `series_order`.
- **Metadatos y portadas:** búsqueda en cascada en el servidor: **Open Library → Google Books → Hardcover → Calibre-Web → Amazon** (esta última solo para la portada, por el ISBN-10 de los libros con ISBN 978…), solo las configuradas en `.env` y solo mientras falte algo (portada, géneros, descripción, páginas, editorial, fecha y, si el libro no lo tiene, ISBN). El **ISBN** se busca por título y autor y solo se acepta si el título principal coincide casi exacto y el autor también (sin autor no se propone); si hay varias ediciones se prefiere la del idioma del título, así «Alas de sangre» da la edición española y «Fourth Wing» la inglesa. Los libros que solo existen en Kindle no tienen ISBN y se quedan sin él. Se usa al añadir libros, con el botón **Completar metadatos** de la ficha (enseña lo encontrado y aplicas lo que elijas) y con **⚙ → Completar toda la librería** (en segundo plano, solo rellena huecos). Si ninguna tiene la portada (p. ej. autopublicados con ISBN 979…), pega en el campo de portada del editor el enlace del libro en Amazon (también el corto que comparte su app) y se descarga su portada. Las portadas se descargan y se guardan en el servidor, en `covers/` junto a la base de datos (ver [Datos y copias](datos-y-copias.md)).
- **Tipo de libro:** *Novela* (por defecto), *Novela ligera*, *Manga* o *Cómic*. Se elige en la ficha o, para lo que se añade, en *Añadir ítems*; tiene filtro en el catálogo, distintivo en la portada (salvo las novelas) y recuento en el Panel. «Completar metadatos» lo propone si los géneros encontrados lo indican («Light Novel», «Manga», «Comics»…). En CSV, columna `book_kind`.
- **Vista Lista:** columnas fijas *Título, Autor/es, Fecha añadido, Estado y Géneros*; con **☷ Columnas** se añaden Tipo, Formato, Inicio y Fin de lectura, Páginas, Publicación, Editorial (y Portada o Valoración). La elección se recuerda en el navegador para cada grupo. Las fechas se muestran como dd/mm/aaaa.
- **🪄 Deseados:** libros que quieres comprar. No cuentan en la biblioteca (catálogo, estados, series, préstamos, panel). Tienen prioridad, precio y fecha de salida; la pantalla separa *Disponibles* de *Próximos lanzamientos* y suma el precio total. **Ya lo tengo** pregunta si es físico o digital y lo pasa a *Pendiente*. Se añaden con el **+** de Deseados o con el interruptor «Añadir a Deseados» de *Añadir ítems*.
- **📅 Próximos lanzamientos:** con el botón **Buscar próximos lanzamientos** se consultan en **Hardcover** (necesita `BIBLIOTECA_HARDCOVER_TOKEN`) tus series no marcadas como completas y se listan los libros que van después de tu último número y no tienes ni deseas: *Próximamente* (fecha futura o anunciados sin fecha) y *Ya publicados que te faltan*. Cada uno se añade con **➕ Pendiente** (pregunta físico o digital) o **🪄 Deseados** (con su fecha de salida). Se omiten los números con decimales (relatos y extras). Las fechas son las de la edición original, normalmente en inglés. Tarda alrededor de un minuto; el resultado se guarda hasta la siguiente búsqueda.
- **Huecos en tus series:** en Deseados se listan los números que faltan entre el primero y el último que tienes de cada serie (según el *Nº en la serie* o el número del título), y en «Posible siguiente libro» el siguiente número de las series no marcadas como completas. Un clic lo añade a Deseados.
- **Series desde Hardcover:** al añadir un libro (por ISBN o búsqueda) o con «Completar metadatos» se rellenan la serie y el nº en la serie. Si la serie de Hardcover es una de las tuyas se usa **tu nombre** (se relacionan por su id en Hardcover, aunque allí se llame distinto, p. ej. «Flesh and Fire» → *De carne y fuego*) y el libro hereda su «completa»; una serie nueva solo se marca completa si Hardcover lo indica. En la vista **Series**, **✔ Comprobar series completas** lista las series cuyo estado no coincide con Hardcover para que marques las que quieras.
- **Panel de la librería:** gráfica **Leídos por mes** (por la fecha de fin de lectura) con el total del año, las páginas y la comparación con el año anterior, y un selector de año; y gráfica de **Crecimiento** con las líneas de *Leído* (acumulado) y *Pendiente* al final de cada mes y sus cantidades. Al pasar el ratón se ven los libros de cada mes y los valores; los datos también están en una tabla. Al pulsar una barra se abre la lista de libros leídos ese mes; el total del año, los leídos de ese año; y las líneas, las listas de *Leído* o *Pendiente*.
- **✨ Resumen del año:** «Tu 2026 en libros», con leídos, páginas, mejor mes, el más largo y el que antes devoraste, autores, géneros y series más leídos, los mejor valorados (4★ o más) y las portadas mes a mes. No hay que crearlo: sale de las fechas de fin de lectura, así que se corrige solo si apuntas algo más tarde. En **enero o febrero**, la primera vez que abres la app en cada dispositivo se abre por el resumen del año que acaba de terminar. Los demás años, y lo que llevas del actual, están siempre en el menú.
- **Portada propia:** en la ficha (al añadir a mano o al editar) se puede **subir una imagen** o, desde el móvil, **hacer una foto** con la cámara. La imagen se reduce en el navegador (máx. 1200 px, JPEG) y se guarda en el servidor con el resto de portadas. Funciona también sin HTTPS.
- **Importar desde Calibre-Web:** en **⚙ → Datos y copias → Calibre-Web**, *Revisar Calibre-Web* lee su catálogo **OPDS** (`<url>/opds`, con tu usuario y contraseña), lo compara con la biblioteca (por id de Calibre, ISBN, o título y autor) y lista los libros que faltan y los que tienes en Deseados. Los que marques se añaden como **digitales** en *Pendiente* con su serie y nº, géneros (las etiquetas de Calibre) y portada; opcionalmente, los marcados como leídos en Calibre-Web pasan a *Leído* con fecha de hoy. Los que no quieras se pueden descartar para que no se vuelvan a proponer.
- **Ficha de edición:** la portada va arriba del todo; la valoración (con medias estrellas) y las notas se editan en una ventana aparte con el botón **⭐ Añadir/Editar valoración y notas** del final, y se guardan con el resto al pulsar *Guardar*.
- **Géneros:** campo propio (separado de las etiquetas), con filtro en el catálogo y búsqueda `genre:`. Al escribirlos en la ficha se autocompletan con los géneros que ya existen (sin importar tildes ni mayúsculas, los más usados primero).
- **Vista «Series»:** agrupa los libros de cada serie con la etiqueta *Completa* (verde) o *Incompleta* (rojo); al pulsarla se cambia. «Completa» se guarda en la serie (tabla `series`), no en cada libro: al cambiarlo en un libro cambia en todos los de la serie, y el nombre se compara sin distinguir mayúsculas, tildes ni espacios repetidos. Los libros sin serie salen solos con la etiqueta *Standalone* (azul). Dentro de una serie se ordenan por su *Nº en la serie*; si no lo tienen, por el número al principio del título («1-…», «2-…»), y si tampoco, por fecha de publicación.

## Juegos de mesa y videojuegos

- **Juegos de mesa por código de barras:** al escanear (con la cámara) o escribir el EAN/UPC se consulta **GameUPC**, que lo traduce a un juego de BoardGameGeek. Si el código está verificado se abre la ficha ya rellena; si no, eliges entre los candidatos (con portada y % de confianza) o buscas por nombre. Con `BIBLIOTECA_BGG_TOKEN`, **BoardGameGeek** añade diseñadores, editorial, duración, descripción y categorías, permite buscar por nombre y activa **Completar metadatos** en la ficha del juego.
- **Estados:** en los dos grupos, el menú lateral tiene una vista por estado (**Pendiente**, **En curso**, **Completado** y **Abandonado**) con su número de juegos. Cada una reúne los juegos de todas las colecciones; el estado se elige al editar la ficha.
- **Videojuegos por nombre:** en *Añadir ítems → Buscar* se escribe el nombre y se busca en **IGDB**; al elegir uno se abre la ficha con carátula, plataformas (en *Plataforma*: deja solo la tuya), editora, fecha, géneros, descripción (en inglés) y duración en horas (la media de partida rápida de IGDB, la más cercana a la historia principal). En la ficha, **Completar metadatos** hace lo mismo con un juego ya añadido. Necesita `BIBLIOTECA_IGDB_CLIENT_ID` y `BIBLIOTECA_IGDB_CLIENT_SECRET`; sin ellos se añaden a mano. No se busca por código de barras.

## Añadir desde Amazon

En *Añadir ítems → Buscar* de los tres grupos hay un campo **Desde Amazon**. En la app de Amazon, en la ficha del producto, pulsa *Compartir → Copiar* y pégalo ahí (vale también el enlace de la web, largo o corto). Se procesa al pegar:

- Del enlace se saca el código del producto, y de su ficha en Amazon el título, el autor (sin traductores) y la portada. Para buscar en las otras fuentes el título se recorta: sin serie entre paréntesis, plataforma, edición ni «juego de mesa».
- **Libros:** si el código es un ISBN (libros en papel) se buscan los metadatos por él en las fuentes habituales; si no (Kindle, autopublicados), por título y autor. Se abre la ficha para revisarla antes de guardar.
- **Videojuegos y juegos de mesa:** se busca el título en IGDB o en BoardGameGeek y eliges el juego; sin esas fuentes configuradas (o con *No es ninguno*) se abre la ficha con el título de Amazon.
- **Portada:** la de la ficha de Amazon (la de tu edición, en tamaño completo); si no se consigue, la de la otra fuente.

Amazon bloquea con un captcha a los programas que leen sus fichas, pero no a los que generan la vista previa de un enlace (WhatsApp, Facebook…), así que el servidor se presenta como uno de ellos. Si Amazon lo cambia, se usa lo que traiga el texto compartido y, si solo hay enlace, la app pide escribir el nombre.

## Tarea semanal

En **⚙ → Datos y copias → Tarea semanal** se elige un día y una hora (por defecto, el
lunes a las 06:00) para que el servidor haga solo, una vez a la semana:

- **Completar toda la librería:** lo mismo que el botón de *Metadatos y portadas*.
- **Buscar próximos lanzamientos:** lo mismo que el botón de *Próximos lanzamientos*
  (necesita `BIBLIOTECA_HARDCOVER_TOKEN`).

Se ve cuándo será la próxima y el resultado de la última. *Ejecutar ahora* la lanza en el
momento. Si el servidor está apagado a la hora elegida, esa semana se salta.
