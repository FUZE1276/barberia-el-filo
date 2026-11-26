#!/bin/bash
# Pide las claves sin mostrarlas en pantalla, las PRUEBA contra cada servicio
# y solo guarda en .env las que funcionan. Luego reinicia el backend.
# Uso (en el servidor, dentro de la carpeta del proyecto): ./poner_claves.sh
cd "$(dirname "$0")"
[ -f .env ] || cp .env.example .env

SUPABASE_URL=$(grep '^SUPABASE_URL=' .env | cut -d= -f2-)
SB="$SUPABASE_URL/rest/v1/appointments?select=id&limit=1"

echo; echo "=== CLAVES DE BARBERIA EL FILO ==="
while true; do
  read -rsp "1) Pega la clave SECRETA de Supabase (sb_secret_...) o escribe s para saltar: " K1; echo
  [ "$K1" = "s" ] && break
  K1=$(echo -n "$K1" | tr -d '[:space:]')
  C=$(curl -s -o /dev/null -w '%{http_code}' -H "apikey: $K1" "$SB")
  if [ "$C" = "200" ]; then
    sed -i "s|^SUPABASE_SECRET_KEY=.*|SUPABASE_SECRET_KEY=$K1|" .env
    echo "   OK: clave de Supabase correcta y guardada."; break
  else
    echo "   ERROR: Supabase rechazó esa clave (${#K1} caracteres). Cópiala completa e intenta otra vez."
  fi
done
while true; do
  read -rsp "2) Pega la clave de OpenRouter (sk-or-v1-...) o escribe s para saltar: " K2; echo
  [ "$K2" = "s" ] && break
  K2=$(echo -n "$K2" | tr -d '[:space:]'); K2="sk${K2:2}"
  C=$(curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $K2" https://openrouter.ai/api/v1/key)
  if [ "$C" = "200" ]; then
    sed -i "s|^OPENROUTER_API_KEY=.*|OPENROUTER_API_KEY=$K2|" .env
    echo "   OK: clave de OpenRouter correcta y guardada."; break
  else
    echo "   ERROR: OpenRouter rechazó esa clave (${#K2} caracteres). Debe empezar por sk-or-v1-."
  fi
done
unset K1 K2
chmod 600 .env
sudo docker compose up -d --force-recreate backend >/dev/null 2>&1; sleep 4
echo; echo "Estado:"; curl -s http://localhost:5001/health; echo
