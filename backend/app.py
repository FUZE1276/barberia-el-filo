"""API de El Filo Barbería · contenedor flask-chat (Flask + gunicorn, puerto 5001)."""
import os
import re
from datetime import date, datetime, timedelta

from dotenv import load_dotenv
from flask import Flask, jsonify, request
from flask_cors import CORS

import ai
from config import (BARBERS, BARBERS_BY_ID, BOOKING_DAYS_AHEAD, CLOSE_HOUR, CLOSED_WEEKDAYS,
                    OPEN_HOUR, SERVICES, SERVICES_BY_ID, SLOT_MINUTES, TZ)
from repository import MemoryRepository, SlotTakenError, SupabaseRepository

load_dotenv()

app = Flask(__name__)
# El navegador llama al backend directamente en el puerto 5001 (flecha 2 del diagrama):
# CORS permite esas llamadas. Se puede restringir con CORS_ORIGINS en el .env.
CORS(app, resources={r"/api/*": {"origins": os.getenv("CORS_ORIGINS", "*")}})

if os.getenv("SUPABASE_URL") and os.getenv("SUPABASE_SECRET_KEY"):
    repo = SupabaseRepository(os.environ["SUPABASE_URL"], os.environ["SUPABASE_SECRET_KEY"])
    STORAGE = "supabase"
else:
    repo = MemoryRepository()
    STORAGE = "memory"
    app.logger.warning("SUPABASE_URL/SUPABASE_SECRET_KEY no definidos: usando memoria (solo desarrollo).")

NAME_RE = re.compile(r"^[A-Za-zÁÉÍÓÚÜÑáéíóúüñ' .-]{2,80}$")
DAYS_ES = ["lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo"]
MONTHS_ES = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto",
             "septiembre", "octubre", "noviembre", "diciembre"]


# ---------- utilidades ----------

def now() -> datetime:
    return datetime.now(TZ)


def error(msg: str, code: int = 400):
    return jsonify({"error": msg}), code


def validate_name(name: str) -> str | None:
    """RF-02: solo letras (sin números), mínimo 2 letras."""
    name = " ".join((name or "").split())
    letters = re.sub(r"[^A-Za-zÁÉÍÓÚÜÑáéíóúüñ]", "", name)
    return name if NAME_RE.match(name) and len(letters) >= 2 else None


def validate_phone(phone: str) -> str | None:
    """RF-02: celular colombiano de 10 dígitos que empieza por 3 (acepta +57 delante)."""
    digits = re.sub(r"\D", "", phone or "")
    if len(digits) == 12 and digits.startswith("57"):
        digits = digits[2:]
    return digits if re.fullmatch(r"3\d{9}", digits) else None


def parse_date(value: str) -> date | None:
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError):
        return None


def to_min(t: str) -> int:
    h, m = map(int, t.split(":"))
    return h * 60 + m


def to_hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def label_date(d: date) -> str:
    return f"{DAYS_ES[d.weekday()]} {d.day} de {MONTHS_ES[d.month - 1]}"


def label_time(t: str) -> str:
    h, m = map(int, t.split(":"))
    return f"{(h - 1) % 12 + 1}:{m:02d} {'a. m.' if h < 12 else 'p. m.'}"


def available_slots(barber_id: str, d: date, duration: int) -> list[str]:
    """RF-05: excluye lunes, horas pasadas y franjas que se crucen con citas del barbero."""
    current = now()
    if d.weekday() in CLOSED_WEEKDAYS or d < current.date():
        return []
    booked = [(to_min(s), to_min(e)) for s, e in repo.booked_intervals(barber_id, d.isoformat())]
    now_min = current.hour * 60 + current.minute
    slots = []
    start = OPEN_HOUR * 60
    while start + duration <= CLOSE_HOUR * 60:
        end = start + duration
        past = d == current.date() and start <= now_min
        busy = any(start < b_end and b_start < end for b_start, b_end in booked)
        if not past and not busy:
            slots.append(to_hhmm(start))
        start += SLOT_MINUTES
    return slots


def serialize(appt: dict) -> dict:
    d = date.fromisoformat(appt["appointment_date"])
    service = SERVICES_BY_ID.get(appt["service_id"], {})
    return {
        "id": appt["id"],
        "customer_name": appt["customer_name"],
        "customer_phone": appt["customer_phone"],
        "service": service.get("name", appt["service_id"]),
        "price": service.get("price"),
        "barber": BARBERS_BY_ID.get(appt["barber_id"], {}).get("name", appt["barber_id"]),
        "date": appt["appointment_date"],
        "time": appt["start_time"],
        "end_time": appt["end_time"],
        "date_label": label_date(d),
        "time_label": label_time(appt["start_time"]),
    }


def future_active(phone: str) -> list[dict]:
    current = now()
    rows = repo.active_by_phone(phone, current.date().isoformat())
    cutoff = (current.date().isoformat(), current.strftime("%H:%M"))
    return [r for r in rows if (r["appointment_date"], r["start_time"]) > cutoff]


# ---------- endpoints ----------

@app.get("/health")
@app.get("/api/health")
def health():
    return jsonify({"status": "ok", "storage": STORAGE,
                    "ai": bool(os.getenv("OPENROUTER_API_KEY")), "time": now().isoformat()})


@app.get("/api/catalog")
def catalog():
    return jsonify({"services": SERVICES, "barbers": BARBERS})


@app.get("/api/dates")
def dates():
    """Próximos días en los que se puede reservar (sin lunes)."""
    today = now().date()
    out = []
    for i in range(BOOKING_DAYS_AHEAD):
        d = today + timedelta(days=i)
        if d.weekday() not in CLOSED_WEEKDAYS:
            out.append({"date": d.isoformat(), "label": label_date(d)})
    return jsonify({"dates": out})


@app.post("/api/validate")
def validate():
    """RF-02: el chat valida aquí nombre y celular antes de avanzar."""
    data = request.get_json(silent=True) or {}
    field, value = data.get("field"), data.get("value", "")
    if field == "name":
        ok = validate_name(value)
        return jsonify({"valid": bool(ok), "value": ok, "message": None if ok else
                        "El nombre solo puede tener letras (sin números). Escríbelo de nuevo, por favor."})
    if field == "phone":
        ok = validate_phone(value)
        return jsonify({"valid": bool(ok), "value": ok, "message": None if ok else
                        "El celular debe tener 10 dígitos y empezar por 3 (ej.: 3001234567). Escríbelo de nuevo, por favor."})
    return error("Campo no válido")


@app.get("/api/availability")
def availability():
    barber_id = request.args.get("barber_id", "")
    service_id = request.args.get("service_id", "")
    d = parse_date(request.args.get("date", ""))
    if barber_id not in BARBERS_BY_ID:
        return error("Barbero no válido")
    if service_id not in SERVICES_BY_ID:
        return error("Servicio no válido")
    if not d:
        return error("Fecha no válida (use AAAA-MM-DD)")
    slots = available_slots(barber_id, d, SERVICES_BY_ID[service_id]["duration"])
    return jsonify({"barber_id": barber_id, "service_id": service_id, "date": d.isoformat(),
                    "slots": [{"time": s, "label": label_time(s)} for s in slots]})


@app.post("/api/appointments")
def create_appointment():
    data = request.get_json(silent=True) or {}
    name = validate_name(data.get("customer_name", ""))
    phone = validate_phone(data.get("customer_phone", ""))
    service = SERVICES_BY_ID.get(data.get("service_id"))
    barber_id = data.get("barber_id")
    d, t = parse_date(data.get("date", "")), (data.get("time") or "")[:5]

    if not name:
        return error("El nombre solo puede tener letras (sin números).")
    if not phone:
        return error("El celular debe tener 10 dígitos y empezar por 3.")
    if not service:
        return error("Servicio no válido")
    if barber_id not in BARBERS_BY_ID:
        return error("Barbero no válido")
    if not d:
        return error("Fecha no válida")
    if d > now().date() + timedelta(days=BOOKING_DAYS_AHEAD):
        return error(f"Solo se puede reservar con hasta {BOOKING_DAYS_AHEAD} días de anticipación.")
    if t not in available_slots(barber_id, d, service["duration"]):
        return error("Ese horario ya no está disponible. Elige otro, por favor.", 409)

    try:
        appt = repo.create({
            "customer_name": name, "customer_phone": phone, "service_id": service["id"],
            "barber_id": barber_id, "appointment_date": d.isoformat(),
            "start_time": t, "end_time": to_hhmm(to_min(t) + service["duration"]),
        })
    except SlotTakenError:
        return error("Ese horario se acaba de ocupar. Elige otro, por favor.", 409)
    return jsonify({"message": "Cita confirmada", "appointment": serialize(appt)}), 201


@app.get("/api/appointments")
def list_appointments():
    """RF-03: citas activas de un cliente según su celular."""
    phone = validate_phone(request.args.get("phone", ""))
    if not phone:
        return error("El celular debe tener 10 dígitos y empezar por 3.")
    return jsonify({"appointments": [serialize(a) for a in future_active(phone)]})


@app.post("/api/appointments/cancel")
def cancel_appointment():
    """RF-06: cancela la cita más próxima del cliente y libera el horario."""
    phone = validate_phone((request.get_json(silent=True) or {}).get("phone", ""))
    if not phone:
        return error("El celular debe tener 10 dígitos y empezar por 3.")
    upcoming = future_active(phone)
    if not upcoming:
        return error("No encontré citas activas con ese celular.", 404)
    nxt = upcoming[0]
    repo.cancel(nxt["id"])
    return jsonify({"message": "Cita cancelada", "appointment": serialize(nxt)})


@app.post("/api/chat")
def chat():
    """RF-07: preguntas libres respondidas por Gemini (vía OpenRouter)."""
    data = request.get_json(silent=True) or {}
    message = (data.get("message") or "").strip()
    if not message:
        return error("Mensaje vacío")
    history = data.get("history") if isinstance(data.get("history"), list) else []
    reply, source = ai.answer(message, history)
    return jsonify({"reply": reply, "source": source})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", 5001)), debug=True)
