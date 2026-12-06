-- s4 — Stage 9 (PRD Phase 1, items 1.4 + 1.5): proactive, stored,
-- non-repeating expiry alerts.
--
--   1.4 (§10.3): a driver whose subscription enters its last 3 days
--       gets ONE in-app notification per subscription period,
--       pointing at the CliQ renewal flow. (The driver home already
--       shows an inline ≤5-day banner; this adds the stored inbox
--       record the PRD asks for.)
--   1.5 (§18): a driver whose APPROVED-profile document (licence /
--       vehicle licence) expires within 30 days gets ONE alert per
--       document expiry date — and so does every admin.
--
-- Dedupe is by VALUE, not by a boolean: each row remembers the exact
-- end/expiry date it was last alerted for (last_alerted_end_date /
-- last_alerted_expiry_date). An extension moves the date, so the new
-- period can alert again; re-running the RPC inside the same window
-- inserts nothing twice. The RPC is idempotent, cheap, and safe to
-- call on every app load: run_phase1_maintenance() does both items
-- in one round trip and returns the counts it created.
alter table public.subscriptions add column if not exists last_alerted_end_date date;
alter table public.documents add column if not exists last_alerted_expiry_date date;

create or replace function public.run_phase1_maintenance()
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_app text := public.caller_app_id();
  v_sub_alerts int := 0;
  v_doc_alerts int := 0;
  v_price numeric;
  r record;
  a record;
begin
  if v_app is null then raise exception 'no profile'; end if;
  select subscription_price into v_price from public.settings where id = 1;

  -- 1.4 — subscription expiry window: (today, today + 3 days].
  for r in
    select s.id, s.driver_id, s.end_date from public.subscriptions s
    where s.status in ('active', 'trial')
      and s.end_date >= current_date and s.end_date <= current_date + 3
      and (s.last_alerted_end_date is null or s.last_alerted_end_date <> s.end_date)
    for update of s
  loop
    insert into public.notifications (user_id, text)
    values (r.driver_id, '⏰ اشتراكك في برق ينتهي بتاريخ ' || r.end_date::text ||
      ' — جدّده قبل الانتهاء حتى لا تتوقف عن استقبال الحجوزات ونشر الرحلات: حوّل ' ||
      coalesce(v_price, 10)::text || ' د.أ عبر CliQ إلى إدارة برق ثم أعلن التحويل من شاشة «مستحقاتي».');
    update public.subscriptions set last_alerted_end_date = r.end_date where id = r.id;
    v_sub_alerts := v_sub_alerts + 1;
  end loop;

  -- 1.5 — document expiry window: (today, today + 30 days], only for
  -- drivers whose profile is approved (an applicant's documents are
  -- under review anyway; alerting him adds noise, not safety).
  for r in
    select d.id, d.driver_id, d.kind, d.expiry_date from public.documents d
    join public.driver_profiles dp on dp.user_id = d.driver_id
    where dp.verification = 'approved'
      and d.expiry_date is not null
      and d.expiry_date >= current_date and d.expiry_date <= current_date + 30
      and (d.last_alerted_expiry_date is null or d.last_alerted_expiry_date <> d.expiry_date)
    for update of d
  loop
    insert into public.notifications (user_id, text)
    values (r.driver_id, '📄 تنبيه وثائق: وثيقتك (' ||
      case r.kind when 'driver_license' then 'رخصة القيادة'
                  when 'vehicle_license' then 'ترخيص المركبة'
                  when 'national_id' then 'الهوية الوطنية'
                  else 'وثيقة' end ||
      ') تنتهي بتاريخ ' || r.expiry_date::text || ' — جدّدها وحدّث بياناتها قبل الانتهاء حتى لا يتوقف عملك.');
    for a in select id from public.users where role = 'admin' loop
      insert into public.notifications (user_id, text)
      values (a.id, '📄 تنبيه وثائق سائق: وثيقة (' ||
        case r.kind when 'driver_license' then 'رخصة القيادة'
                    when 'vehicle_license' then 'ترخيص المركبة'
                    when 'national_id' then 'الهوية الوطنية'
                    else 'وثيقة' end ||
        ') لأحد السائقين المعتمدين تنتهي بتاريخ ' || r.expiry_date::text || '.');
    end loop;
    update public.documents set last_alerted_expiry_date = r.expiry_date where id = r.id;
    v_doc_alerts := v_doc_alerts + 1;
  end loop;

  return jsonb_build_object('subscription_alerts', v_sub_alerts, 'document_alerts', v_doc_alerts);
end;
$$;
revoke all on function public.run_phase1_maintenance() from public, anon;
grant execute on function public.run_phase1_maintenance() to authenticated;
