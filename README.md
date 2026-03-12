# StockMaster Shared

Sistema de stock compartido por URL para varios dispositivos, con:

- login por usuario y contrasena
- stock sincronizado en tiempo real
- historial de movimientos
- auditoria por usuario, sesion y dispositivo
- panel de sesiones activas y recientes para gerente

## Requisitos

- Node.js 18 o superior

## Puesta en marcha

1. Copiar `.env.example` a `.env`
2. Cambiar `JWT_SECRET` y las credenciales iniciales
3. Instalar dependencias:

```bash
npm install
```

4. Ejecutar en desarrollo:

```bash
npm run dev
```

Tambien puedes correrlo normal con:

```bash
npm start
```

5. Abrir la URL local que muestre Node, por ejemplo `http://localhost:3000`

## Credenciales iniciales

Si no creas `.env`, el sistema genera dos usuarios iniciales:

- gerente / admin1234
- local2 / local21234

Cambialos apenas entres.

## Como compartirlo entre dos computadoras

Para que ambas computadoras vean exactamente el mismo stock, las dos tienen que entrar al mismo servidor y a la misma base de datos. Tenes tres caminos practicos:

1. Deploy en Render, Railway o Fly.io y usar una URL publica unica.
2. Montarlo en una PC o mini servidor del negocio y exponerlo dentro de la red local.
3. Usar una VPN tipo Tailscale si queres acceder desde fuera sin publicar todo a internet.

Si queres una URL publica estable, el camino mas simple suele ser Render o Railway.

### Opcion local en la misma red WiFi o cableada

Si una computadora va a hacer de servidor dentro del negocio:

1. Deja corriendo `npm start` en esa PC.
2. El servidor ahora escucha en toda la red local con `HOST=0.0.0.0`.
3. Cuando arranca, Node imprime una o mas URLs tipo `http://192.168.1.25:3000`.
4. La computadora del Local 1 y la del Local 2 tienen que abrir exactamente esa misma URL.

Si ambas usan esa URL, comparten el mismo stock y los cambios se reflejan en tiempo real.

Si Windows bloquea el acceso desde la otra PC, hay que permitir el puerto `3000` en el firewall.

### Opcion URL publica unica

Si queres entrar desde cualquier lugar, no solo desde la red del negocio:

1. Sube este proyecto a Render o Railway.
2. Usa una URL publica unica, por ejemplo `https://tu-stock.onrender.com`.
3. Ambas computadoras entran a esa URL y trabajan sobre la misma base.

## Flujo del sistema

- cada login crea una sesion unica
- cada accion guarda usuario, sesion, dispositivo, IP y fecha
- cuando alguien cambia stock, el resto de dispositivos se actualiza automaticamente
- el gerente puede ver quien hizo cada movimiento

## Datos persistentes

El sistema guarda informacion en `data/store.json`.

## Backup de productos

En la pantalla de productos hay un boton `Backup` que descarga todos los productos cargados con fecha y hora en el nombre del archivo.

Formatos disponibles:

- PDF
- Excel (`.xlsx`)
- TXT

Cada archivo incluye nombre, SKU, categoria, stock, minimo, precio, estado, descripcion y ultima actualizacion.

Si desplegas en Render, no conviene depender del filesystem temporal del contenedor. Para eso deje preparado `DATA_DIR` y un disco persistente en [render.yaml](render.yaml).

## Deploy en Render

El proyecto ya quedo preparado para Render con [render.yaml](render.yaml).

### Lo que necesitas en Render

1. Un servicio web Node.
2. Un disco persistente montado en `/var/data/stockmaster`.
3. Variables de entorno seguras para credenciales y `JWT_SECRET`.

### Pasos recomendados

1. Sube este proyecto a GitHub.
2. Entra a Render y crea un servicio nuevo desde ese repo.
3. Render puede leer automaticamente [render.yaml](render.yaml).
4. Antes del primer deploy, define estas variables:

- `PUBLIC_BASE_URL`: la URL publica final de Render, por ejemplo `https://stockmaster-shared.onrender.com`
- `SEED_MANAGER_PASSWORD`: una clave real para gerente
- `SEED_OPERATOR_PASSWORD`: una clave real para operador

5. Despliega el servicio.
6. Entra a la URL publica que te de Render.

### Importante sobre los usuarios iniciales

Las credenciales seed solo se crean la primera vez, cuando no existe ningun dato en `store.json`.

Eso significa:

- si despliegas por primera vez, se crean con las claves del entorno
- si ya existe el archivo de datos, cambiar las variables seed no cambia automaticamente los usuarios existentes

### Importante sobre costos

Para este proyecto, Render necesita al menos un plan que soporte disco persistente para que no se pierda `store.json` entre reinicios.

### QA antes de subir

Puedes correr esto localmente antes de deployar:

```bash
npm run qa
npm run qa:regression
```

## Produccion

Para produccion:

- usa un `JWT_SECRET` fuerte
- cambia las credenciales iniciales
- correlo detras de HTTPS
- usa un hosting con disco persistente si queres conservar `data/store.json`

## QA rapido

Deje una prueba automatica de humo para validar login, permisos, categorias, movimientos y consistencia entre dos sesiones:

```bash
npm run qa
```

La prueba verifica que dos usuarios distintos vean el mismo stock despues de un cambio.