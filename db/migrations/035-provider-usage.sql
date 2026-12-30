-- Every account's limits by machine, each changed figure of them, and what they burn (provider-usage, RISA-6060):
-- written only by loops/usage/hub-provider-usage.ts. Add-only.

-- One row for each limit an account is expected to have, read or not. NAME: five_hour, weekly, weekly:fable. LOGIN: the
-- login's fingerprint, null when unknown; LOGIN_SINCE: when it took another's place here, null for the first one
-- known. PROBLEM: why there is no current reading, null with none. SEEN_AT: when its machine last named it.
create table if not exists provider_limits (
  machine text not null,
  provider text not null,
  account text not null,
  name text not null,
  window_minutes int not null,
  login text,
  login_since timestamptz,
  problem text,
  seen_at timestamptz not null,
  primary key (machine, provider, account, name)
);

-- One row a changed figure, in the order of SEQ: the newest under a limit's login is its current one. READ_AT moves
-- while the figure is read again unchanged.
create table if not exists provider_usage (
  seq bigserial primary key,
  machine text not null,
  provider text not null,
  account text not null,
  name text not null,
  login text,
  percent numeric not null,
  resets_at timestamptz,
  changed_at timestamptz not null,
  read_at timestamptz not null,
  foreign key (machine, provider, account, name)
    references provider_limits (machine, provider, account, name) on delete cascade
);

create index if not exists provider_usage_limit on provider_usage (machine, provider, account, name, seq);
create index if not exists provider_usage_age on provider_usage (read_at);

create schema if not exists fleet_read;

-- The one place the burn rate is worked out. The window began at its reset less its length, or at an early reset: a
-- fall of 5 points or more under one reset (within a minute), counted from the reading before it. The rate is as of
-- READ_AT, so it doesn't drift while nothing is read, and there is none before 2% of the window has passed.
create or replace view fleet_read.provider_usage as
select l.machine, l.provider, l.account, l.login, l.name, l.window_minutes,
  u.percent, u.resets_at, u.changed_at, u.read_at, l.problem, l.seen_at,
  w.started_at as window_started_at,
  case when r.told then u.percent / (extract(epoch from u.read_at - w.started_at)::numeric / 3600) end
    as burn_per_hour,
  case when r.told then o.runs_out_at end as runs_out_at,
  case
    when u.resets_at > now() and u.percent >= 100 then false
    when r.told then o.runs_out_at is null or o.runs_out_at >= u.resets_at
  end as lasts
from public.provider_limits l
left join lateral (
  select p.percent, p.resets_at, p.changed_at, p.read_at from public.provider_usage p
  where p.machine = l.machine and p.provider = l.provider and p.account = l.account and p.name = l.name
    and p.login is not distinct from l.login
  order by p.seq desc limit 1
) u on true
left join lateral (
  select u.resets_at - make_interval(mins => l.window_minutes) as started_at
) b on true
left join lateral (
  select h.before_read_at from (
    select p.seq, p.percent, p.resets_at,
      lag(p.percent) over s as before_percent, lag(p.resets_at) over s as before_resets_at,
      lag(p.read_at) over s as before_read_at
    from public.provider_usage p
    where p.machine = l.machine and p.provider = l.provider and p.account = l.account and p.name = l.name
      and p.login is not distinct from l.login and p.read_at > b.started_at
    window s as (order by p.seq)
  ) h
  where h.before_percent - h.percent >= 5
    and h.resets_at between h.before_resets_at - interval '1 minute' and h.before_resets_at + interval '1 minute'
  order by h.seq desc limit 1
) f on true
left join lateral (
  select case when b.started_at is not null then greatest(b.started_at, f.before_read_at) end as started_at
) w on true
left join lateral (
  select coalesce(
    u.resets_at > now() and u.read_at - w.started_at >= make_interval(mins => l.window_minutes) * 0.02, false
  ) as told
) r on true
-- What is left at that rate; null for one past the year 9999, which no reader's dates hold.
left join lateral (
  select extract(epoch from u.read_at - w.started_at)::numeric * (100 - u.percent) / nullif(u.percent, 0) as secs
) s on true
left join lateral (
  select case
    when u.percent >= 100 then u.read_at
    when extract(epoch from u.read_at) + s.secs < extract(epoch from timestamptz '10000-01-01 00:00:00+00')
      then u.read_at + make_interval(secs => s.secs::double precision)
  end as runs_out_at
) o on true;

create or replace view fleet_read.provider_usage_history as
select seq, machine, provider, account, login, name, percent, resets_at, changed_at, read_at
from public.provider_usage;
