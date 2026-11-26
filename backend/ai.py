"""Asistente de IA: Gemini a través de OpenRouter (RF-07).

La clave OPENROUTER_API_KEY vive solo en el .env del servidor (RNF-02).
"""
import os
import unicodedata

import requests

from config import LOCATION, PHONE, services_text, system_prompt

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"


def _norm(text: str) -> str:
    text = unicodedata.normalize("NFD", text.lower())
    return "".join(c for c in text if unicodedata.category(c) != "Mn")


def fallback_answer(message: str) -> str:
    """Respuesta sin IA: para desarrollo local o si OpenRouter falla."""
    m = _norm(message)
    if any(w in m for w in ("hora", "abren", "abierto", "cierran", "horario")):
        return f"Atendemos de martes a domingo, de 9:00 a. m. a 8:00 p. m. Los lunes descansamos. Estamos en {LOCATION}."
    if any(w in m for w in ("servicio", "precio", "cuesta", "costo", "vale", "corte", "barba", "afeitado")):
        return f"Estos son nuestros servicios:\n{services_text()}\n\n¿Quieres que te reserve alguno? Escribe «reservar»."
    if any(w in m for w in ("direccion", "ubicacion", "donde", "llegar")):
        return f"Estamos en {LOCATION}. Puedes llamarnos al {PHONE}."
    return ("Puedo ayudarte con servicios, precios, horarios y reservas de El Filo. "
            "Escribe «reservar», «mis citas» o «cancelar». ¿Qué te gustaría saber?")


def answer(message: str, history: list | None = None) -> tuple[str, str]:
    """Devuelve (respuesta, origen) donde origen es 'ia' o 'local'."""
    api_key = os.getenv("OPENROUTER_API_KEY", "")
    if not api_key:
        return fallback_answer(message), "local"

    clean_history = [
        {"role": h["role"], "content": str(h["content"])[:1000]}
        for h in (history or [])[-16:]
        if isinstance(h, dict) and h.get("role") in ("user", "assistant") and h.get("content")
    ]
    try:
        resp = requests.post(
            OPENROUTER_URL,
            headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
            json={
                "model": os.getenv("OPENROUTER_MODEL", "google/gemini-2.5-flash-lite"),
                "temperature": 0.3,
                "max_tokens": 500,
                "messages": [{"role": "system", "content": system_prompt()},
                             *clean_history,
                             {"role": "user", "content": message[:500]}],
            },
            timeout=30,
        )
        resp.raise_for_status()
        content = resp.json()["choices"][0]["message"]["content"]
        if isinstance(content, list):
            content = "\n".join(p.get("text", "") for p in content if p.get("type") == "text")
        content = (content or "").strip()
        return (content, "ia") if content else (fallback_answer(message), "local")
    except Exception:  # noqa: BLE001 - si la IA falla, el chat sigue funcionando
        return fallback_answer(message), "local"
