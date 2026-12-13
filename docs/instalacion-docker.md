# Instalación con Docker

[← Volver al README](../README.md)

## Opción A: clonar y construir en el servidor (recomendada)

```bash
git clone https://github.com/Skied/gestor-libreria.git biblioteca
cd biblioteca
cp .env.example .env      # usuario, contraseña, puerto y claves opcionales (ver Configuración)
docker compose up -d --build
```

Abre `http://IP-DEL-SERVIDOR:8000` (o el puerto que pongas en `BIBLIOTECA_PUERTO`).

Los datos se guardan en el volumen `biblioteca-datos`. Ver [Datos y copias de seguridad](datos-y-copias.md).

## Opción B: llevar la imagen ya construida

Útil si el servidor no tiene acceso a GitHub:

```bash
# en tu ordenador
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

## Actualizar a una versión nueva

```bash
git pull && docker compose up -d --build      # opción A
# opción B: docker load con la imagen nueva y docker compose up -d
```

Los datos del volumen se conservan. Al arrancar, el servidor actualiza la base de datos si
hace falta.

## Comprobar que funciona

El contenedor tiene un *healthcheck* sobre `/api/health`:

```bash
docker compose ps          # debe salir «healthy»
docker compose logs -f     # fuentes de metadatos configuradas y si hay contraseña
```
