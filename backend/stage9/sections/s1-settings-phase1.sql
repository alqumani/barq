-- s1 — Stage 9 (PRD Phase 1): the settings leftovers of PRD §22/§28,
-- the onboarding flag, and the public_config re-issue that carries
-- the new keys to every signed-in client.
--
-- New settings keys (all on the single settings row, id = 1):
--   booking_mode                  'instant' (today's behaviour) or
--                                 'driver_approval' — PRD §6.6/§28.2,
--                                 consumed by book_trip_seats (s3).
--   booking_expiry_grace_minutes  grace after trip time before the
--                                 sweep (s5) expires a pool booking /
--                                 marks an accepted one no_show.
--   acceptance_timeout_minutes    PRD §28.8 hook: 0 = DISABLED (the
--                                 owner's value is still open — the
--                                 mechanism ships, no behaviour is
--                                 enabled by this stage).
--   max_passenger_seats           owner rule 2026-12-06 10:47: a BARQ
--                                 vehicle carries at most 4 PASSENGER
--                                 seats; the cap is an admin-editable
--                                 setting, never a hard-coded constant
--                                 (enforced server-side in s3/s8).
--   faq_items                     PRD §11.8: the help FAQ content,
--                                 edited from the admin settings form.
--   onboarding_slides             PRD §11.1 items 1–2: the 3 intro
--                                 slides for a brand-new user.
-- public_config is re-issued with the new keys added to its select
-- list (the view remains the ONLY public channel; CliQ columns stay
-- out, exactly as Stage 2 designed).
--
-- users.onboarded_at: the "intro seen" flag lives on the user's own
-- row (PRD §11.1). Existing users are backfilled at cutover so ONLY
-- accounts registered after this stage ever see the intro; the flag
-- is set through mark_onboarded() (s6), never by direct client write.
alter table public.settings add column if not exists booking_mode text not null default 'instant'
  check (booking_mode in ('instant', 'driver_approval'));
alter table public.settings add column if not exists booking_expiry_grace_minutes int not null default 60
  check (booking_expiry_grace_minutes >= 0);
alter table public.settings add column if not exists acceptance_timeout_minutes int not null default 0
  check (acceptance_timeout_minutes >= 0);
alter table public.settings add column if not exists max_passenger_seats int not null default 4
  check (max_passenger_seats >= 1);
alter table public.settings add column if not exists faq_items jsonb not null default '[]'::jsonb;
alter table public.settings add column if not exists onboarding_slides jsonb not null default '[]'::jsonb;

-- Seed the FAQ + intro content ONLY where the admin has not already
-- written his own (an empty array is the "not yet edited" state).
update public.settings set faq_items = '[
  {"q":"كيف أحجز مقعداً في رحلة؟","a":"من «الرحلات المتاحة» اختر الرحلة المناسبة وعدد المقاعد ثم أكّد الحجز — يظهر لك السعر كاملاً قبل التأكيد، ولا يتغير بعد الحجز."},
  {"q":"كيف أدفع أجرة رحلتي؟","a":"تدفع للسائق مباشرة: نقداً، أو عبر CliQ إلى اسم CliQ الخاص بالسائق نفسه (يظهر لك بعد قبول الطلب)، ويؤكد السائق الاستلام من شاشته. المنصة لا تستلم أجور الرحلات."},
  {"q":"ما خدمة الأمانات؟","a":"إرسال طرد مع سائق معتمد بين المراكز. يصلك رمزان: رمز استلام ورمز تسليم — ولا تُسلَّم أمانتك للمستلم إلا برمز التسليم الذي تعطيه له."},
  {"q":"كيف أصبح سائقاً في برق؟","a":"من «القائمة» اختر «التقديم كسائق» وارفع وثائقك وبيانات مركبتك. بعد اعتماد الإدارة وتفعيل الاشتراك الشهري (10 د.أ) تبدأ باستقبال الحجوزات ونشر الرحلات."},
  {"q":"كيف ألغي حجزي؟","a":"من «حجوزاتي» يمكنك إلغاء أي حجز لم يكتمل بعد، ويعود المقعد متاحاً فوراً إن كان حجزاً على رحلة منشورة."}
]'::jsonb where id = 1 and faq_items = '[]'::jsonb;

update public.settings set onboarding_slides = '[
  {"title":"مرحباً بك في برق","text":"رحلات مجدولة بين محافظات الأردن بأسعار ثابتة تعرفها كاملة قبل أن تحجز."},
  {"title":"احجز مقعدك بثوانٍ","text":"تصفح الرحلات المتاحة، اختر الموعد وعدد المقاعد، وادفع لسائقك مباشرة — نقداً أو عبر CliQ."},
  {"title":"أماناتك تصل بأمان","text":"أرسل أمانة مع سائق معتمد وتابعها خطوة بخطوة حتى التسليم برمز تحقق خاص بك."}
]'::jsonb where id = 1 and onboarding_slides = '[]'::jsonb;

drop view if exists public.public_config;
create view public.public_config
  with (security_invoker = false) as
select id, base_fare, subzone_surcharge, outside_surcharge, geo_mode,
       commission_per_passenger, commission_per_parcel, commission_collection,
       subscription_price, welcome_points, points_per_trip, viability_min_seats,
       parcel_size_factors, distance_tiers,
       booking_mode, booking_expiry_grace_minutes, acceptance_timeout_minutes,
       max_passenger_seats, faq_items, onboarding_slides,
       updated_at
  from public.settings;

alter table public.users add column if not exists onboarded_at timestamptz;
-- Cutover backfill: everyone who already has an account has "seen"
-- the product; the intro is for accounts created after this stage.
update public.users set onboarded_at = now() where onboarded_at is null;

notify pgrst, 'reload schema';
