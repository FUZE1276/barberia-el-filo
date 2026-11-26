-- El Filo Barbería · Esquema para Supabase (PostgreSQL)
-- Ejecutar en Supabase > SQL Editor > New query > Run.

create extension if not exists btree_gist;

create table if not exists public.appointments (
    id               uuid primary key default gen_random_uuid(),
    customer_name    text        not null check (char_length(customer_name) between 2 and 80),
    customer_phone   text        not null check (customer_phone ~ '^3[0-9]{9}$'),
    service_id       text        not null,
    barber_id        text        not null,
    appointment_date date        not null,
    start_time       time        not null,
    end_time         time        not null,
    status           text        not null default 'confirmed'
                                 check (status in ('confirmed', 'cancelled')),
    created_at       timestamptz not null default now(),
    cancelled_at     timestamptz,
    constraint appointments_valid_range check (end_time > start_time),

    -- RF-05: un barbero no puede tener dos citas confirmadas que se crucen en el tiempo.
    -- Las citas canceladas no cuentan, así que al cancelar el horario queda libre (RF-06).
    constraint appointments_no_overlap exclude using gist (
        barber_id with =,
        tsrange(appointment_date + start_time, appointment_date + end_time) with &&
    ) where (status = 'confirmed')
);

create index if not exists appointments_phone_idx
    on public.appointments (customer_phone, status, appointment_date);

-- RNF-02: RLS activado y SIN políticas públicas.
-- Las claves públicas (anon/authenticated) no pueden leer ni escribir nada.
-- Solo el backend, con la clave secreta (sb_secret_...), accede a la tabla.
alter table public.appointments enable row level security;

revoke all on public.appointments from anon, authenticated;
grant select, insert, update on public.appointments to service_role;
