-- 02-item2-delta.sql — post-2026-12-08 production delta, item 2 (phone-login privacy).
-- Source files: stage32/s1-phone-login-prep.sql + stage32/s9-phone-login-activate.sql (verbatim).
-- s1-phone-login-prep.sql (DRAFT — البند 2، §2.4 من خطة Phase 1A.2 المعتمدة)
-- تحضير فقط، إضافي غير كاسر. لا يُشغَّل قبل اعتماد المالك لتنفيذ البند 2.
-- الجدول والدالة في معاملة واحدة: register_login_attempt بلا منح لأي دور API
-- منذ لحظته الأولى.
begin;

create table if not exists public.login_attempts (
  id bigint generated always as identity primary key,
  phone_key text not null,
  ip text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists idx_login_attempts_phone_time on public.login_attempts (phone_key, attempted_at desc);
create index if not exists idx_login_attempts_ip_time on public.login_attempts (ip, attempted_at desc);
alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from public, anon, authenticated;

create or replace function public.register_login_attempt(p_phone text, p_ip text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  since timestamptz;
begin
  -- ترتيب القفل ثابت: الرقم ثم IP
  perform pg_advisory_xact_lock(1001, hashtext(p_phone));
  perform pg_advisory_xact_lock(1002, hashtext(p_ip));
  since := clock_timestamp() - interval '15 minutes';

  if (select count(*) from login_attempts where phone_key = p_phone and ip = p_ip and attempted_at > since) >= 5
     or (select count(*) from login_attempts where ip = p_ip and attempted_at > since) >= 20
     or (select count(*) from login_attempts where phone_key = p_phone and attempted_at > since) >= 30
  then
    return false;  -- المرفوض لا يُسجَّل حتى تنقضي النافذة
  end if;

  insert into login_attempts (phone_key, ip) values (p_phone, p_ip);
  return true;
end; $$;
revoke all on function public.register_login_attempt(text, text) from public, anon, authenticated;
grant execute on function public.register_login_attempt(text, text) to service_role;

-- بحث البريد لدالة phone-login فقط: نفس تطبيع email_for_phone حرفياً، لكن
-- بلا أي منح لأدوار API — service_role وحده. (email_for_phone العامة لا تُمسّ
-- في التحضير؛ سحب منحها خطوة تفعيل مستقلة لاحقة.)
create or replace function public.email_for_phone_service(p_phone text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  with key as (
    select case
             when d like '00%'  then substr(d, 3)
             when d like '962%' then d
             when d like '0%'   then '962' || substr(d, 2)
             when length(d) = 9 and d like '7%' then '962' || d
             else d
           end as k
      from (select regexp_replace(coalesce(p_phone, ''), '\D', '', 'g') as d) s
  )
  select p.email
    from public.profiles p, key
   where case
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '00%'
             then substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 3)
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '962%'
             then regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           when regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '0%'
             then '962' || substr(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g'), 2)
           when length(regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')) = 9
            and regexp_replace(coalesce(p.phone, ''), '\D', '', 'g') like '7%'
             then '962' || regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
           else regexp_replace(coalesce(p.phone, ''), '\D', '', 'g')
         end = key.k
     and key.k <> ''
   limit 1;
$$;
revoke all on function public.email_for_phone_service(text) from public, anon, authenticated;
grant execute on function public.email_for_phone_service(text) to service_role;

commit;

-- s9-phone-login-activate.sql (DRAFT — البند 2، خطوة §2.5.5 فقط)
-- يحتوي فقط سحب منح email_for_phone. لا يُشغَّل قبل اكتمال مراقبة 48 ساعة
-- بمعايير الملحق الكمية وتحقق القبول قبلها.
revoke execute on function public.email_for_phone(text) from public, anon, authenticated;
