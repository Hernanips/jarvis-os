begin;

-- Only aggregate reservations are stored. No prompts, keys, or user identifiers.
create table public.groq_token_reservations (
  reserved_at timestamptz not null,
  tokens integer not null check (tokens between 1 and 7999)
);
alter table public.groq_token_reservations enable row level security;
revoke all on public.groq_token_reservations from public, anon, authenticated;

create function public.reserve_groq_tokens(amount integer) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  t timestamptz;
begin
  if amount is null or amount not between 1 and 7999 then return false; end if;
  perform pg_advisory_xact_lock(617318225);
  t := clock_timestamp();
  delete from public.groq_token_reservations where reserved_at <= t - interval '1 minute';
  if (select coalesce(sum(tokens),0) from public.groq_token_reservations) + amount >= 8000 then
    return false;
  end if;
  insert into public.groq_token_reservations values (t, amount);
  return true;
end;
$$;
revoke all on function public.reserve_groq_tokens(integer) from public, anon, authenticated;
grant execute on function public.reserve_groq_tokens(integer) to service_role;
commit;
