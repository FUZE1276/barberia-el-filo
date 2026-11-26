# El Filo Barbería · Asistente virtual de citas en AWS

Proyecto de **Cloud Computing**: un chat web para reservar, consultar y cancelar citas en
una barbería de Bucaramanga. Responde preguntas con IA (Google Gemini vía OpenRouter), guarda las
citas en **Supabase (PostgreSQL)** y se despliega en **una instancia AWS EC2** con **Docker Compose**.

Requisitos del proyecto: [`docs/Requisitos_Barberia_El_Filo.docx`](docs/Requisitos_Barberia_El_Filo.docx)

## Arquitectura

![Arquitectura](docs/arquitectura.png)

| # | Conexión | Detalle |
|---|---|---|
| 1 | Navegador → **Contenedor 1: Frontend** | nginx sirve `index.html`, `styles.css`, `app.js` en el puerto **80** |
| 2 | Navegador → **Contenedor 2: Backend** (`flask-chat`) | Flask + gunicorn (8 hilos) en el puerto **5001** |
| 3 | Backend → **Supabase** | API REST de PostgreSQL, tabla `appointments` con RLS |
| 4 | Backend → **Google Gemini Flash** | vía OpenRouter (`google/gemini-2.5-flash-lite`) |

Las claves de Supabase y OpenRouter **solo** viven en el archivo `.env` del servidor (que no se sube
a GitHub). El frontend no contiene ninguna clave.

## Estructura

```
backend/        Contenedor 2 (flask-chat)
  app.py          API: endpoints, validaciones, horarios disponibles
  config.py       servicios, precios, barberos, horario y prompt de la IA
  repository.py   acceso a Supabase (y versión en memoria para pruebas locales)
  ai.py           llamada a OpenRouter/Gemini con respuesta de respaldo
frontend/       Contenedor 1 (nginx): index.html, styles.css, app.js
database/       schema.sql: tabla, regla anti-cruce de citas, RLS y permisos
docs/           diagrama de arquitectura y documento de requisitos
docker-compose.yml   los dos contenedores con restart: always
.env.example    plantilla de variables (sin claves reales)
poner_claves.sh pide las claves sin mostrarlas, las valida y reinicia el backend
```

## Funcionalidades (requisitos)

| Requisito | Cómo se cumple |
|---|---|
| RF-01 Reservar | El chat pide servicio, barbero, fecha, hora, nombre y celular, y confirma «Cita confirmada» |
| RF-02 Validar datos | Nombre solo con letras; celular de 10 dígitos que empieza por 3 |
| RF-03 Mis citas | «mis citas» + celular → lista de citas activas |
| RF-04 Guardar | Cada cita se guarda en Supabase con estado `confirmed` |
| RF-05 Horarios | Excluye lunes, horas pasadas y franjas que se cruzan (la BD también lo impide con una restricción `EXCLUDE`) |
| RF-06 Cancelar | «cancelar» + celular → cancela la cita más próxima y libera el horario |
| RF-07 IA | Preguntas libres (horario, precios, servicios) respondidas por Gemini |
| RNF-01 | Respuestas de la API entre 0,04 y 0,4 s |
| RNF-02 | Sin claves en el frontend, RLS activo, SSH limitado (Mi IP + EC2 Instance Connect) |
| RNF-03 | `restart: always` + Docker habilitado en systemd → todo vuelve solo tras `sudo reboot` |
| RNF-04 | gunicorn con 8 hilos; 10 solicitudes simultáneas a `/health` → 10 × HTTP 200 |
| RNF-05 | Datos en Supabase, independientes de los contenedores |

## Endpoints del backend (puerto 5001)

| Método | Ruta | Uso |
|---|---|---|
| GET | `/health` | Estado: almacenamiento e IA |
| GET | `/api/catalog` | Servicios y barberos |
| GET | `/api/dates` | Próximos días hábiles (sin lunes) |
| POST | `/api/validate` | Valida nombre o celular |
| GET | `/api/availability?barber_id=&service_id=&date=` | Horarios libres |
| POST | `/api/appointments` | Crear cita |
| GET | `/api/appointments?phone=` | Citas activas del cliente |
| POST | `/api/appointments/cancel` | Cancelar la cita más próxima |
| POST | `/api/chat` | Pregunta libre a la IA |

## Despliegue en AWS EC2

1. **Supabase**: crear un proyecto, abrir *SQL Editor* y ejecutar [`database/schema.sql`](database/schema.sql).
2. **EC2**: instancia `t3.micro` con **Amazon Linux 2023** (usuario `ec2-user`).
   Grupo de seguridad (entrada):
   - HTTP 80 → 0.0.0.0/0 (frontend)
   - TCP 5001 → 0.0.0.0/0 (backend)
   - SSH 22 → solo **Mi IP** y la lista de prefijos `com.amazonaws.<región>.ec2-instance-connect`
3. Conectarse con **EC2 Instance Connect** e instalar Docker y Compose:
   ```bash
   sudo dnf install -y docker && sudo systemctl enable --now docker
   sudo mkdir -p /usr/local/lib/docker/cli-plugins
   sudo curl -fsSL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
     -o /usr/local/lib/docker/cli-plugins/docker-compose
   BX=$(curl -fsSL https://api.github.com/repos/docker/buildx/releases/latest | grep -m1 tag_name | cut -d'"' -f4)
   sudo curl -fsSL https://github.com/docker/buildx/releases/download/$BX/buildx-$BX.linux-amd64 \
     -o /usr/local/lib/docker/cli-plugins/docker-buildx
   sudo chmod +x /usr/local/lib/docker/cli-plugins/*
   ```
4. Descargar el proyecto, configurar y arrancar:
   ```bash
   sudo dnf install -y git
   git clone https://github.com/FUZE1276/barberia-el-filo.git && cd barberia-el-filo
   cp .env.example .env && nano .env        # poner SUPABASE_URL
   sudo docker compose up -d --build
   ./poner_claves.sh                         # pega las claves sin mostrarlas
   ```
5. Abrir `http://IP-PUBLICA` (chat) y `http://IP-PUBLICA:5001/health`.

> La instancia no usa IP elástica para no generar costos: al detenerla y volver a iniciarla cambia
> la IP pública, pero la app arranca sola y funciona en la IP nueva.

## Probar en local (sin Docker)

```bash
cd backend && pip install -r requirements.txt
gunicorn --bind 0.0.0.0:5001 --threads 8 app:app     # terminal 1
cd frontend && python -m http.server 8080            # terminal 2
```

Sin `.env`, el backend guarda en memoria y la IA usa respuestas fijas: sirve para probar el flujo.

## Verificación de los RNF

- **RNF-01**: F12 → Network → columna *Time* de `availability` y `appointments` (< 3 s).
- **RNF-02**: F12 → Sources → buscar `sk-` y `sb_secret`: no aparecen.
- **RNF-03**: `sudo reboot`; a los 2–3 min `sudo docker ps` muestra ambos contenedores *Up* y `/health` responde.
- **RNF-04**: `for i in $(seq 10); do curl -s -o /dev/null -w "%{http_code}\n" http://localhost:5001/health & done; wait`
- **RNF-05**: crear una cita, `sudo docker compose down && sudo docker compose up -d`, «mis citas» la sigue mostrando.
