begin;

create table public.tasks_state (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  google_task_id text,
  lista text,
  asignatura text,
  titulo text not null,
  estado text not null default 'pending' check (estado in ('pending', 'completed', 'deleted')),
  fecha_planificada date,
  inicio_planificado timestamptz,
  fecha_limite date,
  minutos_estimados integer check (minutos_estimados > 0),
  estimated boolean not null default true,
  dependencias jsonb not null default '[]'::jsonb check (jsonb_typeof(dependencias) = 'array'),
  prioridad text,
  plan_id text,
  -- Prevent a second POST while the first creation has an unknown outcome.
  creacion_pendiente boolean not null default false,
  updated_at timestamptz not null default now(),
  unique (user_id, google_task_id)
);

-- The composite unique index above also supports lookups by user_id.
create index tasks_state_google_task_id_idx on public.tasks_state (google_task_id);

create function public.tasks_state_touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;
create trigger tasks_state_updated_at before update on public.tasks_state
for each row execute function public.tasks_state_touch_updated_at();

alter table public.tasks_state enable row level security;
create policy "Users own tasks_state" on public.tasks_state for all
using (auth.uid() = user_id);

commit;
