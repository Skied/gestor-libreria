# BBV Collection · Biblioteca

Gestor de catálogo personal para **libros**, **juegos de mesa** y **videojuegos**. Es una web con API en Python (solo biblioteca estándar) y guarda los datos en SQLite.

📖 **Documentación completa en [`docs/`](docs/):** instalación, configuración, copias, guía de uso y API.

<p>
  <img src="docs/capturas/catalogo.png" alt="Catálogo de libros en vista de portadas" width="68%">
  <img src="docs/capturas/movil-catalogo.png" alt="Catálogo en el móvil" width="28%">
</p>

## Qué hace

- **Libros por estado de lectura** (Pendiente, Leyendo, Leído, Abandonado), que sale de las fechas de inicio y fin.
- **Series**: orden, huecos, series completas y próximos lanzamientos (vía Hardcover).
- **Deseados**: lista de compra con prioridad, precio y fecha de salida.
- **Metadatos y portadas automáticos**: Open Library, Google Books, Hardcover, Calibre-Web y Amazon.
- **Juegos de mesa por código de barras** (GameUPC + BoardGameGeek) y **videojuegos por nombre** (IGDB).
- **Préstamos** de libros físicos.
- **Importación** desde Libib (CSV) y Calibre-Web (OPDS).
- **Panel** con libros leídos por mes y crecimiento de la biblioteca.
- **Resumen del año**: «Tu 2026 en libros», que aparece solo al empezar el año siguiente.
- **App instalable** en el móvil (con HTTPS), que se puede consultar sin conexión.

<p>
  <img src="docs/capturas/ficha.png" alt="Ficha de un libro" width="49%">
  <img src="docs/capturas/panel.png" alt="Panel de lectura" width="49%">
</p>

## Empezar

Con Docker:

```bash
git clone https://github.com/Skied/gestor-libreria.git biblioteca
cd biblioteca
cp .env.example .env      # usuario, contraseña, puerto y claves opcionales
docker compose up -d --build
```

Abre `http://IP-DEL-SERVIDOR:8000`.

Sin Docker, como servicio de systemd (p. ej. en un LXC de Proxmox): ver [Instalación sin Docker](docs/instalacion-sin-docker.md). Para desarrollo:

```bash
python3 server.py         # http://localhost:8000, datos en data/biblioteca.db
```

> Sin `BIBLIOTECA_USER` y `BIBLIOTECA_PASSWORD`, cualquiera que llegue al puerto puede modificar la biblioteca.

## Más información

- [Instalación con Docker](docs/instalacion-docker.md) · [sin Docker / LXC de Proxmox](docs/instalacion-sin-docker.md)
- [Configuración (`.env`)](docs/configuracion.md)
- [Datos y copias de seguridad](docs/datos-y-copias.md)
- [Guía de uso](docs/uso.md)
- [API](docs/api.md)
