"""Acceso a datos de las citas.

- SupabaseRepository: usa la API REST (PostgREST) de Supabase con la clave secreta,
  que solo vive en el .env del servidor. Se usa en producción (EC2).
- MemoryRepository: guarda en memoria; solo para desarrollo local sin Supabase.

Las horas se manejan como texto "HH:MM".
"""
import threading
import uuid
from datetime import datetime, timezone

import requests


class SlotTakenError(Exception):
    """La franja se cruza con otra cita confirmada del mismo barbero."""


def _overlaps(a_start: str, a_end: str, b_start: str, b_end: str) -> bool:
    return a_start < b_end and b_start < a_end


class MemoryRepository:
    def __init__(self):
        self._rows = []
        self._lock = threading.Lock()

    def booked_intervals(self, barber_id: str, date: str) -> list[tuple[str, str]]:
        return [(r["start_time"], r["end_time"]) for r in self._rows
                if r["barber_id"] == barber_id and r["appointment_date"] == date and r["status"] == "confirmed"]

    def create(self, row: dict) -> dict:
        with self._lock:
            for s, e in self.booked_intervals(row["barber_id"], row["appointment_date"]):
                if _overlaps(s, e, row["start_time"], row["end_time"]):
                    raise SlotTakenError()
            new = {**row, "id": str(uuid.uuid4()), "status": "confirmed",
                   "created_at": datetime.now(timezone.utc).isoformat()}
            self._rows.append(new)
            return new

    def active_by_phone(self, phone: str, today: str) -> list[dict]:
        rows = [r for r in self._rows
                if r["customer_phone"] == phone and r["status"] == "confirmed" and r["appointment_date"] >= today]
        return sorted(rows, key=lambda r: (r["appointment_date"], r["start_time"]))

    def cancel(self, appointment_id: str) -> None:
        for r in self._rows:
            if r["id"] == appointment_id:
                r["status"] = "cancelled"


class SupabaseRepository:
    def __init__(self, url: str, key: str):
        self.base = url.rstrip("/") + "/rest/v1/appointments"
        self.session = requests.Session()
        self.session.headers.update({"apikey": key, "Content-Type": "application/json"})
        # Las claves nuevas (sb_secret_...) van solo en el header apikey.
        # Las claves antiguas (JWT service_role) también requieren Authorization.
        if not key.startswith("sb_"):
            self.session.headers["Authorization"] = f"Bearer {key}"

    @staticmethod
    def _fix(row: dict) -> dict:
        row["start_time"] = row["start_time"][:5]
        row["end_time"] = row["end_time"][:5]
        return row

    def _check(self, resp: requests.Response) -> requests.Response:
        if resp.status_code == 409:  # choque con la restricción de exclusión -> franja ocupada
            raise SlotTakenError()
        resp.raise_for_status()
        return resp

    def booked_intervals(self, barber_id: str, date: str) -> list[tuple[str, str]]:
        resp = self._check(self.session.get(self.base, params={
            "select": "start_time,end_time",
            "barber_id": f"eq.{barber_id}",
            "appointment_date": f"eq.{date}",
            "status": "eq.confirmed",
        }, timeout=5))
        return [(r["start_time"][:5], r["end_time"][:5]) for r in resp.json()]

    def create(self, row: dict) -> dict:
        resp = self._check(self.session.post(
            self.base, json={**row, "status": "confirmed"},
            headers={"Prefer": "return=representation"}, timeout=5))
        return self._fix(resp.json()[0])

    def active_by_phone(self, phone: str, today: str) -> list[dict]:
        resp = self._check(self.session.get(self.base, params={
            "select": "*",
            "customer_phone": f"eq.{phone}",
            "status": "eq.confirmed",
            "appointment_date": f"gte.{today}",
            "order": "appointment_date.asc,start_time.asc",
        }, timeout=5))
        return [self._fix(r) for r in resp.json()]

    def cancel(self, appointment_id: str) -> None:
        self._check(self.session.patch(
            self.base, params={"id": f"eq.{appointment_id}"},
            json={"status": "cancelled", "cancelled_at": datetime.now(timezone.utc).isoformat()},
            timeout=5))
