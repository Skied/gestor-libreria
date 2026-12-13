# Configuración (`.env`)

[← Volver al README](../README.md)

Con Docker, las variables van en `.env` (copia `.env.example`). Sin Docker, en
`/etc/biblioteca.env`, con el mismo formato. Todas son opcionales.

| Variable | Descripción |
|---|---|
| `BIBLIOTECA_USER` / `BIBLIOTECA_PASSWORD` | Si se definen las dos, la web pide usuario y contraseña. Sin ellas, **cualquiera que llegue al puerto puede modificar o borrar la biblioteca**. |
| `BIBLIOTECA_PUERTO` | Puerto donde Docker publica la web (por defecto 8000). |
| `BIBLIOTECA_GOOGLE_BOOKS_KEY` | Clave de Google Books (Google Cloud → Books API). |
| `BIBLIOTECA_HARDCOVER_TOKEN` | Token personal de [Hardcover](https://hardcover.app/account/api): series, nº en la serie, próximos lanzamientos y comprobación de series completas. |
| `BIBLIOTECA_CALIBRE_WEB_URL` / `_USER` / `_PASSWORD` | Tu Calibre-Web: para importar sus libros (catálogo OPDS) y como fuente de metadatos. |
| `BIBLIOTECA_GAMEUPC_URL` / `_KEY` | [GameUPC](https://gameupc.com) (código de barras → juego de BoardGameGeek). Sin definir usa su entorno de pruebas con la clave pública; para producción, su URL y tu clave. |
| `BIBLIOTECA_IGDB_CLIENT_ID` / `_SECRET` | Aplicación registrada en [Twitch](https://dev.twitch.tv/console) para usar [IGDB](https://api-docs.igdb.com/): búsqueda de videojuegos por nombre (carátula, plataformas, fecha, géneros, descripción y duración). Gratis para uso no comercial; el token se renueva solo. |
| `BIBLIOTECA_BGG_TOKEN` | Token de una aplicación registrada en [BoardGameGeek](https://boardgamegeek.com/applications): datos completos de los juegos de mesa y búsqueda por nombre. |

Solo para la instalación sin Docker o para desarrollo:

| Variable | Por defecto | Descripción |
|---|---|---|
| `BIBLIOTECA_HOST` | `127.0.0.1` | Dirección en la que escucha (`0.0.0.0` para toda la red) |
| `BIBLIOTECA_PORT` | `8000` | Puerto del servidor |
| `BIBLIOTECA_DB` | `data/biblioteca.db` | Base de datos; las portadas van en `covers/` a su lado |

## Notas

- **Calibre-Web:** la URL tiene que ser accesible **desde donde corre la biblioteca**. Si
  Calibre-Web está en el mismo servidor que el contenedor, usa la IP del servidor
  (p. ej. `http://192.168.1.50:8083`) o el nombre del contenedor en una red Docker común,
  no `localhost`.
- **Contraseña:** viaja sin cifrar por HTTP. Si la web va a estar accesible desde Internet,
  ponla detrás de un proxy con HTTPS (Caddy, Nginx, Traefik…).
- Al arrancar, el registro muestra qué fuentes de metadatos están configuradas y si la web
  tiene contraseña.
