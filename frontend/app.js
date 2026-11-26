// El Filo Barbería · chat del frontend (Contenedor 1).
// Este archivo NO contiene claves: las citas se guardan en Supabase y la IA (Gemini vía
// OpenRouter) responde a través del backend (contenedor 2), que escucha en el puerto 5001 (RNF-02).
const API_BASE = `${location.protocol}//${location.hostname}:5001/api`;

let SERVICES = [
  { id: "corte", name: "Corte Clásico", price: 35000, duration: 45 },
  { id: "corte-barba", name: "Corte + Barba", price: 55000, duration: 75 },
  { id: "afeitado", name: "Afeitado Premium", price: 45000, duration: 45 },
  { id: "diseno-barba", name: "Diseño de Barba", price: 25000, duration: 30 },
];
let BARBERS = [{ id: "mateo", name: "Mateo" }, { id: "santi", name: "Santi" }, { id: "nico", name: "Nico" }];
const MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const numberFormat = new Intl.NumberFormat("es-CO");
const BARBERSHOP_LOCATION = "Bucaramanga, Santander, Colombia";
const BARBERSHOP_PHONE = "+57 604 322 5510";

const chatMessages = document.querySelector("#chat-messages");
const chatForm = document.querySelector("#chat-form");
const chatInput = document.querySelector("#chat-input");
const quickPrompts = document.querySelector("#quick-prompts");
const toast = document.querySelector("#toast");
const themeToggle = document.querySelector("#theme-toggle");
const aiStatus = document.querySelector("#ai-status");
let toastTimer;
let bookingDraft = null;   // reserva en curso
let pending = null;        // { action: "list" | "cancel" | "cancel-confirm", phone?, appointment? }
let assistantHistory = [];
let busy = false;

// ---------- tema claro / oscuro ----------

function setTheme(theme) {
  const isDark = theme === "dark";
  document.body.dataset.theme = isDark ? "dark" : "light";
  themeToggle.setAttribute("aria-pressed", String(isDark));
  themeToggle.setAttribute("aria-label", isDark ? "Activar modo claro" : "Activar modo oscuro");
  themeToggle.title = isDark ? "Activar modo claro" : "Activar modo oscuro";
  themeToggle.querySelector(".theme-icon").textContent = isDark ? "☀" : "☾";
  themeToggle.querySelector(".theme-label").textContent = isDark ? "Modo claro" : "Modo oscuro";
}

function storedTheme() {
  try { return localStorage.getItem("el-filo-theme"); } catch { return null; }
}

setTheme(storedTheme() || "dark");
themeToggle.addEventListener("click", () => {
  const nextTheme = document.body.dataset.theme === "dark" ? "light" : "dark";
  try { localStorage.setItem("el-filo-theme", nextTheme); } catch { /* sin almacenamiento */ }
  setTheme(nextTheme);
});

// ---------- utilidades ----------

async function api(path, options = {}) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 45000);
  try {
    const response = await fetch(API_BASE + path, {
      method: options.method || "GET",
      headers: { "Content-Type": "application/json" },
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const err = new Error(data.error || `El servidor respondió con el código ${response.status}.`);
      err.status = response.status;
      throw err;
    }
    return data;
  } catch (error) {
    if (error.name === "AbortError") throw new Error("La solicitud tardó demasiado. Inténtalo de nuevo.");
    if (error instanceof TypeError) throw new Error("No pude conectar con el servidor de El Filo. Inténtalo de nuevo en un momento.");
    throw error;
  } finally {
    clearTimeout(timeoutId);
  }
}

function normalize(text) {
  return text.toLocaleLowerCase("es-CO").normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
}

function isBookingRequest(text) {
  return /\b(reserv\w*|agend\w*|programar|turno)\b/.test(text)
    || /\b(quiero|quisiera|deseo|necesito)\b.{0,30}\b(cita|reserv\w*|turno)\b/.test(text)
    || /\b(sacar|pedir|coordinar)\b.{0,25}\b(cita|turno)\b/.test(text);
}

const isListRequest = (text) => /mis citas|mis reservas|ver citas|consultar cita/.test(text);
const isCancelRequest = (text) => /\b(cancel\w*|anular)\b/.test(text);

function formatPrice(price) {
  return `$${numberFormat.format(price)} COP`;
}

function phoneIn(message) {
  const digits = message.replace(/\D/g, "");
  return digits.length >= 10 ? digits : null;
}

function addMessage(text, sender = "assistant") {
  const message = document.createElement("div");
  message.className = sender === "user" ? "message user-message" : `message assistant-message${sender === "error" ? " message-error" : ""}`;
  const content = document.createElement("div");
  content.className = "message-content";
  const paragraph = document.createElement("p");
  paragraph.textContent = text;
  const time = document.createElement("time");
  time.dateTime = new Date().toISOString();
  time.textContent = new Intl.DateTimeFormat("es-CO", { hour: "2-digit", minute: "2-digit" }).format(new Date());
  content.append(paragraph, time);
  if (sender !== "user") {
    const avatar = document.createElement("span");
    avatar.className = "message-avatar";
    avatar.setAttribute("aria-hidden", "true");
    avatar.textContent = "EF";
    message.append(avatar);
  }
  message.append(content);
  chatMessages.append(message);
  chatMessages.scrollTop = chatMessages.scrollHeight;
  return message;
}

function showTyping(text = "Un momento…") {
  const typing = addMessage(text);
  typing.classList.add("is-typing");
  return typing;
}

function showToast(message) {
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 3500);
}

function setBusy(value) {
  busy = value;
  chatInput.disabled = value;
  chatForm.querySelector('button[type="submit"]').disabled = value;
  if (!value) chatInput.focus();
}

function serviceList() {
  return SERVICES.map((service, index) => `${index + 1}. ${service.name}: ${formatPrice(service.price)} (${service.duration} min)`).join("\n");
}

function chooseService(message) {
  const text = normalize(message);
  if (/corte\s*\+\s*barba|corte y barba|combo|ambos/.test(text)) return SERVICES.find((item) => item.id === "corte-barba");
  if (/afeitado|navaja|premium/.test(text)) return SERVICES.find((item) => item.id === "afeitado");
  if (/diseno|perfilado|arreglo de barba|solo barba|barba/.test(text)) return SERVICES.find((item) => item.id === "diseno-barba");
  if (/corte|clasico|pelo|cabello/.test(text)) return SERVICES.find((item) => item.id === "corte");
  const number = Number(text.match(/\d+/)?.[0]);
  return Number.isInteger(number) ? SERVICES[number - 1] : undefined;
}

function chooseBarber(message) {
  const text = normalize(message);
  const number = Number(text.match(/^\d+$/)?.[0]);
  if (number && BARBERS[number - 1]) return BARBERS[number - 1];
  return BARBERS.find((barber) => text.includes(normalize(barber.name)));
}

// ---------- IA (RF-07) ----------

async function requestAssistantAnswer(question) {
  const typing = showTyping("Estoy preparando una respuesta…");
  try {
    const { reply } = await api("/chat", { method: "POST", body: { message: question, history: assistantHistory } });
    typing.remove();
    addMessage(reply);
    assistantHistory.push({ role: "user", content: question }, { role: "assistant", content: reply });
    if (assistantHistory.length > 20) assistantHistory = assistantHistory.slice(-20);
  } catch (error) {
    typing.remove();
    addMessage(`No pude obtener la respuesta: ${error.message}`, "error");
  }
}

// ---------- mis citas (RF-03) y cancelar (RF-06) ----------

async function listMyAppointments(phone) {
  const { appointments } = await api(`/appointments?phone=${encodeURIComponent(phone)}`);
  if (!appointments.length) {
    addMessage("No encontré citas activas con ese número. Escribe *reservar* para agendar una.");
    return;
  }
  addMessage(`Tus citas activas:\n${appointments.map((a, i) => `${i + 1}. ${a.service} con ${a.barber}, ${a.date_label} a las ${a.time_label}`).join("\n")}`);
}

async function prepareCancel(phone) {
  const { appointments } = await api(`/appointments?phone=${encodeURIComponent(phone)}`);
  if (!appointments.length) {
    pending = null;
    addMessage("No encuentro una cita activa con ese número para cancelar.");
    return;
  }
  const next = appointments[0];
  pending = { action: "cancel-confirm", phone };
  addMessage(`Tu cita más próxima es ${next.service} con ${next.barber}, el ${next.date_label} a las ${next.time_label}\n\n¿La cancelo? Responde *sí* o *no*.`);
}

async function confirmCancel(message) {
  const text = normalize(message);
  const { phone } = pending;
  pending = null;
  if (!/^(si|confirmar|dale|ok|listo|correcto)$/.test(text)) {
    addMessage("Perfecto, tu cita sigue en pie. ¿Te ayudo con algo más?");
    return;
  }
  const { appointment: a } = await api("/appointments/cancel", { method: "POST", body: { phone } });
  addMessage(`Listo, cancelé tu cita de ${a.service} del ${a.date_label} a las ${a.time_label} con ${a.barber}. El horario quedó libre.`);
  showToast("Cita cancelada");
}

async function handlePhoneStep(message) {
  const result = await api("/validate", { method: "POST", body: { field: "phone", value: message } });
  if (!result.valid) {
    addMessage(result.message, "error");
    return;
  }
  const action = pending.action;
  pending = null;
  if (action === "list") await listMyAppointments(result.value);
  else await prepareCancel(result.value);
}

// ---------- reservar (RF-01, RF-02, RF-05) ----------

function beginBooking() {
  bookingDraft = { step: "service" };
  addMessage(`¡Claro! ¿Qué servicio te gustaría?\n${serviceList()}\n\nEscribe el nombre del servicio o su número.`);
}

async function showDates() {
  const { dates } = await api("/dates");
  bookingDraft.dates = dates.slice(0, 7);
  bookingDraft.step = "date";
  const who = bookingDraft.barber ? `con ${bookingDraft.barber.name}` : "con el barbero que tenga espacio";
  addMessage(`¿Qué día te queda bien ${who}? Tengo estas fechas:\n${bookingDraft.dates.map((d, i) => `${i + 1}. ${d.label}`).join("\n")}\n\nEscribe el número de la lista o la fecha (por ejemplo, 24 de noviembre). Los lunes estamos cerrados.`);
}

async function slotsFor(barber, date) {
  const { slots } = await api(`/availability?barber_id=${barber.id}&service_id=${bookingDraft.service.id}&date=${date}`);
  return slots;
}

async function showTimes() {
  const draft = bookingDraft;
  let slots;
  if (draft.anyBarber) {
    // "cualquiera": se asigna el barbero con más espacio ese día
    let best = null;
    for (const barber of BARBERS) {
      const barberSlots = await slotsFor(barber, draft.date.date);
      if (!best || barberSlots.length > best.slots.length) best = { barber, slots: barberSlots };
    }
    draft.barber = best.barber;
    slots = best.slots;
  } else {
    slots = await slotsFor(draft.barber, draft.date.date);
  }
  if (!slots.length) {
    addMessage(`El ${draft.date.label} no tengo horarios libres ${draft.anyBarber ? "" : `con ${draft.barber.name} `}para ${draft.service.name}. Elige otra fecha de la lista.`);
    draft.step = "date";
    return;
  }
  draft.slots = slots;
  draft.step = "time";
  addMessage(`El ${draft.date.label} ${draft.anyBarber ? `te atiende ${draft.barber.name} y ` : ""}tengo estos horarios:\n${slots.slice(0, 12).map((s, i) => `${i + 1}. ${s.label}`).join("\n")}${slots.length > 12 ? `\n(y ${slots.length - 12} más; escribe la hora que prefieras, por ejemplo 4:30 pm)` : ""}\n\n¿Cuál prefieres?`);
}

function pickDate(text) {
  const dates = bookingDraft.dates;
  const selection = Number(text.match(/^\d+$/)?.[0]);
  if (selection && selection <= dates.length) return dates[selection - 1];
  const explicit = text.match(/(\d{1,2})\s*(?:de\s*)?(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)?/);
  if (!explicit) return null;
  const day = Number(explicit[1]);
  const month = explicit[2] === "setiembre" ? "septiembre" : explicit[2];
  return dates.find((d) => {
    const [, m, dd] = d.date.split("-").map(Number);
    return dd === day && (!month || MONTHS[m - 1] === month);
  }) || null;
}

function pickTime(text) {
  const slots = bookingDraft.slots;
  const selection = Number(text.match(/^\d+$/)?.[0]);
  if (selection && selection <= Math.min(12, slots.length)) return slots[selection - 1];
  const requested = text.match(/\b([01]?\d|2[0-3])(?::([0-5]\d))?\s*(am|pm|a\.?\s?m\.?|p\.?\s?m\.?)?/);
  if (!requested) return null;
  let hour = Number(requested[1]);
  const suffix = requested[3]?.replace(/[.\s]/g, "");
  if (suffix?.startsWith("p") && hour < 12) hour += 12;
  if (suffix?.startsWith("a") && hour === 12) hour = 0;
  if (!suffix && hour >= 1 && hour <= 7) hour += 12; // "a las 4" = 4:00 p. m. (abrimos a las 9)
  const time = `${String(hour).padStart(2, "0")}:${requested[2] || "00"}`;
  return slots.find((s) => s.time === time) || null;
}

async function advanceBooking(message) {
  const text = normalize(message);
  if (/cancelar proceso|olvida|mejor no|detener reserva|^salir$/.test(text)) {
    bookingDraft = null;
    addMessage("Listo, dejamos la reserva para otro momento. ¿Te ayudo con algo más?");
    return;
  }
  const draft = bookingDraft;

  if (draft.step === "service") {
    const service = chooseService(message);
    if (!service) {
      addMessage("No alcancé a identificar el servicio. Escribe *corte*, *corte + barba*, *afeitado premium* o *diseño de barba*, o el número de la lista.");
      return;
    }
    draft.service = service;
    draft.step = "barber";
    addMessage(`Perfecto: ${service.name}, ${formatPrice(service.price)}. ¿Tienes un barbero preferido? Puedes elegir ${BARBERS.map((b) => b.name).join(", ")} o responder *cualquiera*.`);
    return;
  }

  if (draft.step === "barber") {
    const barber = chooseBarber(message);
    if (barber) {
      draft.barber = barber;
      draft.anyBarber = false;
    } else if (/cualquiera|quien sea|sin preferencia|el que sea|me da igual/.test(text)) {
      draft.barber = null;
      draft.anyBarber = true;
    } else {
      addMessage(`No reconocí a ese barbero. Puedes elegir ${BARBERS.map((b) => b.name).join(", ")} o escribir *cualquiera*.`);
      return;
    }
    await showDates();
    return;
  }

  if (draft.step === "date") {
    const chosen = pickDate(text);
    if (!chosen) {
      addMessage("No pude reconocer esa fecha. Elige un número de la lista o escribe, por ejemplo, *24 de noviembre*.");
      return;
    }
    draft.date = chosen;
    await showTimes();
    return;
  }

  if (draft.step === "time") {
    const slot = pickTime(text);
    if (!slot) {
      addMessage("Ese horario no está disponible. Elige uno de los números de la lista o escribe una hora como *10:30 am*.");
      return;
    }
    draft.time = slot;
    draft.step = "name";
    addMessage(`Anotado: ${slot.label}, ¿a nombre de quién reservo?`);
    return;
  }

  if (draft.step === "name") {
    const result = await api("/validate", { method: "POST", body: { field: "name", value: message } });
    if (!result.valid) {
      addMessage(result.message, "error");
      return;
    }
    draft.customerName = result.value;
    draft.step = "phone";
    addMessage(`Gracias, ${draft.customerName}. ¿Cuál es tu número de celular? (10 dígitos)`);
    return;
  }

  if (draft.step === "phone") {
    const result = await api("/validate", { method: "POST", body: { field: "phone", value: message } });
    if (!result.valid) {
      addMessage(result.message, "error");
      return;
    }
    draft.customerPhone = result.value;
    draft.step = "confirm";
    addMessage(`Revisa tu reserva:\n• ${draft.service.name} · ${formatPrice(draft.service.price)}\n• ${draft.date.label} a las ${draft.time.label}\n• Barbero: ${draft.barber.name}\n• A nombre de: ${draft.customerName} (${draft.customerPhone})\n\nEscribe *confirmar* para agendar o *cancelar proceso* para salir.`);
    return;
  }

  if (draft.step === "confirm") {
    if (!/^(confirmar|si|listo|dale|correcto|ok|acepto)$/.test(text)) {
      addMessage("¿Confirmas esta reserva? Escribe *confirmar* para agendar o *cancelar proceso* para salir.");
      return;
    }
    try {
      const { appointment: a } = await api("/appointments", {
        method: "POST",
        body: {
          customer_name: draft.customerName,
          customer_phone: draft.customerPhone,
          service_id: draft.service.id,
          barber_id: draft.barber.id,
          date: draft.date.date,
          time: draft.time.time,
        },
      });
      bookingDraft = null;
      addMessage(`¡Cita confirmada, ${a.customer_name}!\n• Servicio: ${a.service}\n• Barbero: ${a.barber}\n• Fecha: ${a.date_label}\n• Hora: ${a.time_label}\n\nEstamos en ${BARBERSHOP_LOCATION}. ¡Nos vemos pronto!`);
      showToast("Cita confirmada en El Filo");
    } catch (error) {
      if (error.status !== 409) throw error;
      addMessage(error.message, "error");
      draft.anyBarber = false;
      await showTimes();
    }
  }
}

// ---------- enrutador ----------

async function routeMessage(message) {
  const text = normalize(message);

  if (pending?.action === "cancel-confirm") return confirmCancel(message);
  if (bookingDraft) return advanceBooking(message);
  if (pending && !isBookingRequest(text) && !isListRequest(text) && !isCancelRequest(text)) return handlePhoneStep(message);
  pending = null;

  if (isListRequest(text)) {
    const phone = phoneIn(message);
    if (phone) return handlePhone("list", phone);
    pending = { action: "list" };
    addMessage("Escríbeme el número de celular con el que reservaste y te muestro tus citas.");
    return;
  }
  if (isCancelRequest(text)) {
    const phone = phoneIn(message);
    if (phone) return handlePhone("cancel", phone);
    pending = { action: "cancel" };
    addMessage("Para cancelar tu cita más próxima, escríbeme el celular con el que reservaste.");
    return;
  }
  if (isBookingRequest(text)) return beginBooking();
  if (text === "servicios") {
    addMessage(`Estos son nuestros servicios:\n${serviceList()}\n\n¿Quieres que te reserve alguno? Escribe *reservar*.`);
    return;
  }
  return requestAssistantAnswer(message);
}

async function handlePhone(action, phone) {
  pending = { action };
  return handlePhoneStep(phone);
}

async function handleUserMessage(message) {
  addMessage(message, "user");
  setBusy(true);
  try {
    await routeMessage(message);
  } catch (error) {
    addMessage(error.message || "Ocurrió un error. Inténtalo de nuevo.", "error");
  } finally {
    setBusy(false);
  }
}

chatForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (busy) return;
  const message = chatInput.value.trim();
  if (!message) return;
  chatInput.value = "";
  handleUserMessage(message);
});

quickPrompts.addEventListener("click", (event) => {
  const button = event.target.closest("[data-prompt]");
  if (button && !busy) handleUserMessage(button.dataset.prompt);
});

// ---------- inicio ----------

(async function init() {
  try {
    const catalog = await api("/catalog");
    SERVICES = catalog.services;
    BARBERS = catalog.barbers;
  } catch {
    /* si el backend no responde, se usan los datos por defecto y el error aparecerá al usarlo */
  }
  try {
    const health = await api("/health");
    if (aiStatus) aiStatus.textContent = health.ai ? "IA · GEMINI" : "IA · BÁSICA";
  } catch {
    if (aiStatus) aiStatus.textContent = "SIN CONEXIÓN";
  }
})();
