-- s2 — Stage 24 (v61, owner queue item 3, Part B, item 7): «سجل
-- المصروفات» — the platform's REAL expense ledger.
--
-- Owner decision 2026-12-07: «اه اعمل سجل مصروفات». Until now BARQ
-- had revenue reports but no expense record anywhere; this section
-- adds the ledger the reports (screen + PDF + Excel) now read, so
-- «الصافي» = platform revenue (commissions + collected subscriptions)
-- − recorded expenses for the same period.
--
--   (24-c) The expenses table: one row per platform expense —
--     amount (numeric, strictly positive), category (Arabic text,
--     validated against the SAME fixed list the client renders —
--     the codebase stores enum-like Arabic text directly, cf.
--     parcel categories), note, spent_on (the day the money was
--     spent — reports filter on it, not on created_at), recorded_by
--     (the caller's app id, resolved server-side, never client-sent).
--     app_id follows the entity convention of the other tables:
--     gen_random_uuid()::text, generated inside the inserting RPC.
--   (24-d) RLS: reads are admin-only (is_admin()); there are NO
--     client writes at all — the table is written ONLY through the
--     two admin RPCs below (security definer, is_admin() guard,
--     log_audit entry on every change).
--   (24-e) Deleting is a HARD delete, by the owner's standing
--     correction rule (deletion allowed, not void-only). The audit
--     row keeps the deleted expense's amount/category/date, so the
--     trail survives the row.
--   Money model untouched: expenses are the platform's OWN costs
--     (marketing, tech subscriptions, …). Passenger fares belong to
--     the drivers and are never expenses; no wallet is introduced.

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  app_id text unique not null,
  amount numeric not null check (amount > 0),
  category text not null,
  note text,
  spent_on date not null default current_date,
  recorded_by text,
  created_at timestamptz not null default now()
);

alter table public.expenses enable row level security;

-- (24-d) admin-only read; no write policies exist (RPCs only).
drop policy if exists expenses_admin_read on public.expenses;
create policy expenses_admin_read on public.expenses
  for select to authenticated using (public.is_admin());

revoke all on table public.expenses from public, anon;
grant select on table public.expenses to authenticated;

-- (24-c/d) the ONLY way an expense enters the ledger.
create or replace function public.admin_add_expense(p_amount numeric, p_category text, p_spent_on date, p_note text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_id text := gen_random_uuid()::text;
  v_spent date := coalesce(p_spent_on, current_date);
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount must be positive'; end if;
  if p_category is null or p_category not in (
    'تسويق وإعلانات','اشتراكات وخدمات تقنية','تصميم وهوية','اتصالات وانترنت',
    'مواصلات وتنقل','قرطاسية ومستلزمات','رواتب ومكافآت','أخرى'
  ) then raise exception 'unknown expense category'; end if;
  if v_note is not null and char_length(v_note) > 500 then raise exception 'note too long'; end if;
  insert into public.expenses (app_id, amount, category, note, spent_on, recorded_by)
    values (v_id, p_amount, p_category, v_note, v_spent, v_app);
  perform public.log_audit(v_app, 'إضافة مصروف', 'expense', v_id,
    jsonb_build_object('amount', p_amount, 'category', p_category, 'spent_on', v_spent, 'note', v_note));
  return jsonb_build_object('app_id', v_id, 'amount', p_amount, 'category', p_category, 'spent_on', v_spent);
end;
$$;
revoke all on function public.admin_add_expense(numeric, text, date, text) from public, anon;
grant execute on function public.admin_add_expense(numeric, text, date, text) to authenticated;

-- (24-e) hard delete — the owner's standing correction rule.
create or replace function public.admin_delete_expense(p_app_id text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_row public.expenses%rowtype;
begin
  if not public.is_admin() then raise exception 'admin only'; end if;
  select * into v_row from public.expenses where app_id = p_app_id;
  if not found then raise exception 'unknown expense'; end if;
  delete from public.expenses where app_id = p_app_id;
  perform public.log_audit(v_app, 'حذف مصروف', 'expense', p_app_id,
    jsonb_build_object('amount', v_row.amount, 'category', v_row.category, 'spent_on', v_row.spent_on, 'note', v_row.note));
  return jsonb_build_object('app_id', p_app_id, 'deleted', true);
end;
$$;
revoke all on function public.admin_delete_expense(text) from public, anon;
grant execute on function public.admin_delete_expense(text) to authenticated;
