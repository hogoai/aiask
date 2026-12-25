-- Administrators, AI usage records and monthly AI points. Forward-only and
-- additive: no existing table, row, policy or stored file is changed.
-- Nothing is limited until an operator stores the hash of the server's usage key.
do $preflight$
begin
  if to_regclass('auth.users') is null or to_regclass('public.workspaces') is null then
    raise exception 'admin_and_ai_quota_schema_precondition_failed';
  end if;
end
$preflight$;

-- The first administrator is added by the project owner with SQL.
create table public.admin_users (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  admin_id uuid references auth.users(id) on delete set null,
  target_user_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('account_changed', 'plan_changed', 'settings_changed')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index admin_audit_log_created_idx on public.admin_audit_log(created_at desc);

create table public.ai_plans (
  id text primary key check (id ~ '^[a-z][a-z0-9_]{1,30}$'),
  name text not null check (char_length(name) between 1 and 60),
  monthly_points integer not null check (monthly_points between 0 and 10000000),
  requests_per_window integer not null check (requests_per_window between 1 and 1000),
  sort_order integer not null default 0
);
insert into public.ai_plans (id, name, monthly_points, requests_per_window, sort_order)
values ('free', 'Free', 300, 30, 1), ('pro', 'Pro', 3000, 60, 2);

-- Money is stored in millionths of a US dollar. Prices are per million tokens.
create table public.ai_settings (
  id boolean primary key default true check (id),
  usage_key_hash text check (usage_key_hash is null or usage_key_hash ~ '^[0-9a-f]{64}$'),
  monthly_budget_micros bigint not null default 20000000 check (monthly_budget_micros between 0 and 100000000000),
  point_micros integer not null default 1000 check (point_micros between 1 and 1000000),
  input_price_micros bigint not null default 300000 check (input_price_micros between 0 and 1000000000),
  cached_price_micros bigint not null default 6000 check (cached_price_micros between 0 and 1000000000),
  output_price_micros bigint not null default 1200000 check (output_price_micros between 0 and 1000000000)
);
insert into public.ai_settings default values;

-- An account without a row has the free plan.
create table public.ai_accounts (
  user_id uuid primary key references auth.users(id) on delete cascade,
  plan_id text not null default 'free' references public.ai_plans(id),
  extra_points integer not null default 0 check (extra_points between 0 and 10000000),
  paused boolean not null default false,
  updated_at timestamptz not null default now()
);

-- Counts only. Questions, answers and file names are never stored here.
create table public.ai_usage_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete set null,
  feature text not null check (feature ~ '^[a-z_]{1,30}$'),
  status text not null default 'started' check (status in ('started', 'completed', 'failed')),
  model text check (model is null or char_length(model) <= 80),
  calls integer not null default 0 check (calls >= 0),
  input_tokens bigint not null default 0 check (input_tokens >= 0),
  cached_tokens bigint not null default 0 check (cached_tokens >= 0),
  output_tokens bigint not null default 0 check (output_tokens >= 0),
  cost_micros bigint not null default 0 check (cost_micros >= 0),
  points integer not null default 1 check (points >= 0),
  created_at timestamptz not null default now()
);
create index ai_usage_events_user_created_idx on public.ai_usage_events(user_id, created_at desc);
create index ai_usage_events_created_idx on public.ai_usage_events(created_at desc);

-- No policies: these tables are reached only through the functions below.
alter table public.admin_users enable row level security;
alter table public.admin_audit_log enable row level security;
alter table public.ai_plans enable row level security;
alter table public.ai_settings enable row level security;
alter table public.ai_accounts enable row level security;
alter table public.ai_usage_events enable row level security;
revoke all on public.admin_users, public.admin_audit_log, public.ai_plans, public.ai_settings,
  public.ai_accounts, public.ai_usage_events from public, anon, authenticated;

create function public.ai_month_start() returns timestamptz
language sql stable set search_path='' as $$
  select pg_catalog.date_trunc('month', pg_catalog.now() at time zone 'UTC') at time zone 'UTC'
$$;

-- Only the AIASK server knows the key, so a signed-in user cannot record or reduce usage.
create function public.ai_check_usage_key(p_key text) returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null then raise exception 'sign_in_required' using errcode='42501'; end if;
  if not exists (select 1 from public.ai_settings s where s.usage_key_hash is not null
      and s.usage_key_hash = pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(coalesce(p_key, ''), 'UTF8')), 'hex')) then
    raise exception 'usage_key_rejected' using errcode='42501';
  end if;
end
$$;

create function public.ai_begin_request(p_key text, p_feature text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  v_user uuid := auth.uid();
  v_month timestamptz := public.ai_month_start();
  v_admin boolean;
  v_paused boolean;
  v_points bigint;
  v_requests integer;
  v_recent integer;
  v_oldest timestamptz;
  v_id uuid;
begin
  perform public.ai_check_usage_key(p_key);
  -- Two requests of one account cannot pass the same last point.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(v_user::text, 7301));
  v_admin := exists (select 1 from public.admin_users a where a.user_id = v_user);
  select p.monthly_points::bigint + coalesce(a.extra_points, 0), p.requests_per_window, coalesce(a.paused, false)
    into v_points, v_requests, v_paused
    from (select v_user as user_id) me
    left join public.ai_accounts a on a.user_id = me.user_id
    join public.ai_plans p on p.id = coalesce(a.plan_id, 'free');

  if v_paused then return pg_catalog.jsonb_build_object('allowed', false, 'reason', 'paused'); end if;
  if (select coalesce(sum(e.cost_micros), 0) from public.ai_usage_events e where e.created_at >= v_month)
      >= (select s.monthly_budget_micros from public.ai_settings s) then
    return pg_catalog.jsonb_build_object('allowed', false, 'reason', 'budget');
  end if;
  select count(*), min(e.created_at) into v_recent, v_oldest from public.ai_usage_events e
    where e.user_id = v_user and e.created_at > pg_catalog.now() - interval '15 minutes';
  if v_recent >= (case when v_admin then 1000 else v_requests end) then
    return pg_catalog.jsonb_build_object('allowed', false, 'reason', 'rate', 'retryAfter',
      greatest(1, pg_catalog.ceil(extract(epoch from v_oldest + interval '15 minutes' - pg_catalog.now()))::integer));
  end if;
  if not v_admin and (select coalesce(sum(e.points), 0) from public.ai_usage_events e
      where e.user_id = v_user and e.created_at >= v_month) >= v_points then
    return pg_catalog.jsonb_build_object('allowed', false, 'reason', 'points');
  end if;

  -- One point is held until the real use is known.
  insert into public.ai_usage_events (user_id, feature) values (v_user, p_feature) returning id into v_id;
  return pg_catalog.jsonb_build_object('allowed', true, 'id', v_id);
end
$$;

create function public.ai_finish_request(p_key text, p_id uuid, p_feature text, p_failed boolean, p_model text, p_calls integer,
  p_input bigint, p_cached bigint, p_output bigint) returns integer
language plpgsql security definer set search_path='' as $$
declare
  v_cost bigint;
  v_points integer;
begin
  perform public.ai_check_usage_key(p_key);
  select pg_catalog.ceil(((p_input - least(p_cached, p_input))::numeric * s.input_price_micros
      + least(p_cached, p_input)::numeric * s.cached_price_micros + p_output::numeric * s.output_price_micros) / 1000000)::bigint,
    s.point_micros
    into v_cost, v_points from public.ai_settings s;
  -- A failed request costs the operator money but the user nothing.
  v_points := case when p_failed or p_calls = 0 then 0 else greatest(1, pg_catalog.ceil(v_cost::numeric / v_points))::integer end;
  update public.ai_usage_events e set feature = p_feature, status = case when p_failed then 'failed' else 'completed' end,
    model = pg_catalog.left(p_model, 80), calls = p_calls, input_tokens = p_input, cached_tokens = least(p_cached, p_input),
    output_tokens = p_output, cost_micros = v_cost, points = v_points
    where e.id = p_id and e.user_id = auth.uid() and e.status = 'started';
  if not found then return null; end if;
  return v_points;
end
$$;

create function public.my_ai_usage() returns jsonb
language sql stable security definer set search_path='' as $$
  select pg_catalog.jsonb_build_object(
    'enabled', (select s.usage_key_hash is not null from public.ai_settings s),
    'unlimited', exists (select 1 from public.admin_users a where a.user_id = me.id),
    'plan', p.name, 'paused', coalesce(a.paused, false),
    'limit', p.monthly_points::bigint + coalesce(a.extra_points, 0),
    'used', (select coalesce(sum(e.points), 0) from public.ai_usage_events e where e.user_id = me.id and e.created_at >= public.ai_month_start()),
    'resetsAt', (public.ai_month_start() at time zone 'UTC' + interval '1 month') at time zone 'UTC')
  from (select auth.uid() as id) me
  left join public.ai_accounts a on a.user_id = me.id
  join public.ai_plans p on p.id = coalesce(a.plan_id, 'free')
  where me.id is not null
$$;

-- What the current session may do. It tells other users only that they are not an administrator.
create function public.admin_status() returns jsonb
language sql stable security definer set search_path='' as $$
  select pg_catalog.jsonb_build_object(
    'admin', exists (select 1 from public.admin_users a where a.user_id = auth.uid()),
    'verified', coalesce(auth.jwt() ->> 'aal', '') = 'aal2')
$$;

create function public.admin_require() returns void
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.admin_users a where a.user_id = auth.uid()) then
    raise exception 'admin_required' using errcode='42501';
  end if;
  if coalesce(auth.jwt() ->> 'aal', '') <> 'aal2' then
    raise exception 'admin_second_factor_required' using errcode='42501';
  end if;
end
$$;

create function public.admin_overview() returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_month timestamptz := public.ai_month_start();
  v_today timestamptz := pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'UTC') at time zone 'UTC';
begin
  perform public.admin_require();
  return pg_catalog.jsonb_build_object(
    'users', (select count(*) from auth.users),
    'newUsers', (select count(*) from auth.users u where u.created_at >= v_month),
    'activeUsers', (select count(distinct e.user_id) from public.ai_usage_events e where e.created_at >= v_month),
    'today', (select pg_catalog.jsonb_build_object('requests', count(*), 'failed', count(*) filter (where e.status = 'failed'),
      'points', coalesce(sum(e.points), 0), 'cost', coalesce(sum(e.cost_micros), 0)) from public.ai_usage_events e where e.created_at >= v_today),
    'month', (select pg_catalog.jsonb_build_object('requests', count(*), 'failed', count(*) filter (where e.status = 'failed'),
      'points', coalesce(sum(e.points), 0), 'cost', coalesce(sum(e.cost_micros), 0)) from public.ai_usage_events e where e.created_at >= v_month),
    'features', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) order by f.cost desc, f.feature), '[]'::jsonb) from (
      select e.feature, count(*) as requests, sum(e.points) as points, sum(e.cost_micros) as cost
      from public.ai_usage_events e where e.created_at >= v_month group by e.feature) f),
    'plans', (select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'name', p.name, 'points', p.monthly_points,
      'requests', p.requests_per_window) order by p.sort_order) from public.ai_plans p),
    'settings', (select pg_catalog.jsonb_build_object('enabled', s.usage_key_hash is not null, 'budget', s.monthly_budget_micros,
      'point', s.point_micros, 'input', s.input_price_micros, 'cached', s.cached_price_micros, 'output', s.output_price_micros) from public.ai_settings s),
    'admins', (select coalesce(pg_catalog.jsonb_agg(u.email order by a.created_at), '[]'::jsonb) from public.admin_users a join auth.users u on u.id = a.user_id));
end
$$;

create function public.admin_list_users(p_search text, p_offset integer) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  v_search text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_search, '')));
begin
  perform public.admin_require();
  return pg_catalog.jsonb_build_object(
    'total', (select count(*) from auth.users u where v_search = '' or pg_catalog.strpos(pg_catalog.lower(coalesce(u.email, '')), v_search) > 0),
    'users', (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) order by r."createdAt" desc, r.id), '[]'::jsonb) from (
      select u.id, u.email, u.created_at as "createdAt", u.last_sign_in_at as "lastSignInAt",
        coalesce(a.plan_id, 'free') as plan, coalesce(a.extra_points, 0) as extra, coalesce(a.paused, false) as paused,
        exists (select 1 from public.admin_users x where x.user_id = u.id) as admin,
        coalesce(m.requests, 0) as requests, coalesce(m.points, 0) as points, coalesce(m.cost, 0) as cost
      from auth.users u
      left join public.ai_accounts a on a.user_id = u.id
      left join lateral (select count(*) as requests, sum(e.points) as points, sum(e.cost_micros) as cost
        from public.ai_usage_events e where e.user_id = u.id and e.created_at >= public.ai_month_start()) m on true
      where v_search = '' or pg_catalog.strpos(pg_catalog.lower(coalesce(u.email, '')), v_search) > 0
      order by u.created_at desc, u.id limit 25 offset greatest(coalesce(p_offset, 0), 0)) r));
end
$$;

create function public.admin_update_account(p_user uuid, p_plan text, p_extra integer, p_paused boolean) returns void
language plpgsql security definer set search_path='' as $$
declare
  v_before jsonb;
begin
  perform public.admin_require();
  if p_paused and p_user = auth.uid() then raise exception 'cannot_pause_yourself' using errcode='22023'; end if;
  insert into public.ai_accounts (user_id) values (p_user) on conflict (user_id) do nothing;
  select pg_catalog.jsonb_build_object('plan', a.plan_id, 'extra', a.extra_points, 'paused', a.paused)
    into v_before from public.ai_accounts a where a.user_id = p_user for update;
  update public.ai_accounts a set plan_id = p_plan, extra_points = p_extra, paused = p_paused, updated_at = pg_catalog.now()
    where a.user_id = p_user;
  insert into public.admin_audit_log (admin_id, target_user_id, action, details) values (auth.uid(), p_user, 'account_changed',
    pg_catalog.jsonb_build_object('before', v_before, 'after', pg_catalog.jsonb_build_object('plan', p_plan, 'extra', p_extra, 'paused', p_paused)));
end
$$;

create function public.admin_update_plan(p_plan text, p_points integer, p_requests integer) returns void
language plpgsql security definer set search_path='' as $$
declare
  v_before jsonb;
begin
  perform public.admin_require();
  select pg_catalog.jsonb_build_object('plan', p.id, 'points', p.monthly_points, 'requests', p.requests_per_window)
    into v_before from public.ai_plans p where p.id = p_plan for update;
  if v_before is null then raise exception 'plan_not_found' using errcode='22023'; end if;
  update public.ai_plans p set monthly_points = p_points, requests_per_window = p_requests where p.id = p_plan;
  insert into public.admin_audit_log (admin_id, action, details) values (auth.uid(), 'plan_changed',
    pg_catalog.jsonb_build_object('before', v_before, 'after', pg_catalog.jsonb_build_object('plan', p_plan, 'points', p_points, 'requests', p_requests)));
end
$$;

create function public.admin_update_settings(p_budget bigint, p_point integer, p_input bigint, p_cached bigint, p_output bigint) returns void
language plpgsql security definer set search_path='' as $$
declare
  v_before jsonb;
begin
  perform public.admin_require();
  select pg_catalog.jsonb_build_object('budget', s.monthly_budget_micros, 'point', s.point_micros, 'input', s.input_price_micros,
    'cached', s.cached_price_micros, 'output', s.output_price_micros) into v_before from public.ai_settings s for update;
  update public.ai_settings s set monthly_budget_micros = p_budget, point_micros = p_point, input_price_micros = p_input,
    cached_price_micros = p_cached, output_price_micros = p_output where s.id;
  insert into public.admin_audit_log (admin_id, action, details) values (auth.uid(), 'settings_changed',
    pg_catalog.jsonb_build_object('before', v_before, 'after', pg_catalog.jsonb_build_object('budget', p_budget, 'point', p_point,
      'input', p_input, 'cached', p_cached, 'output', p_output)));
end
$$;

create function public.admin_list_audit() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  perform public.admin_require();
  return (select coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(r) order by r.id desc), '[]'::jsonb) from (
    select l.id, l.action, l.details, l.created_at as "createdAt", a.email as admin, t.email as target
    from public.admin_audit_log l left join auth.users a on a.id = l.admin_id left join auth.users t on t.id = l.target_user_id
    order by l.id desc limit 100) r);
end
$$;

revoke all on function public.ai_month_start(), public.ai_check_usage_key(text), public.ai_begin_request(text, text),
  public.ai_finish_request(text, uuid, text, boolean, text, integer, bigint, bigint, bigint), public.my_ai_usage(), public.admin_status(),
  public.admin_require(), public.admin_overview(), public.admin_list_users(text, integer),
  public.admin_update_account(uuid, text, integer, boolean), public.admin_update_plan(text, integer, integer),
  public.admin_update_settings(bigint, integer, bigint, bigint, bigint), public.admin_list_audit()
  from public, anon, authenticated;
grant execute on function public.ai_check_usage_key(text), public.ai_begin_request(text, text),
  public.ai_finish_request(text, uuid, text, boolean, text, integer, bigint, bigint, bigint), public.my_ai_usage(), public.admin_status(),
  public.admin_overview(), public.admin_list_users(text, integer),
  public.admin_update_account(uuid, text, integer, boolean), public.admin_update_plan(text, integer, integer),
  public.admin_update_settings(bigint, integer, bigint, bigint, bigint), public.admin_list_audit()
  to authenticated;
