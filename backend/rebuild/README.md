# backend/rebuild — إعادة بناء قاعدة BARQ محلياً (البند 5 / 4ب)

حزمة إعادة بناء المخطط من الصفر في قاعدة محلية فارغة، حسب خطة Phase 1A.2 §4.4–4.5
مع تكييف موثق: الجداول والدوال بصيغتها النهائية مأخوذة من لقطة الإنتاج المستعادة
(`barq_restore_4a`، تفريغ 2026-12-08) لا من ملفات المراحل، لأن تعريفات إنشاء
15 جدولاً أساسياً غير موجودة في المستودع أصلاً (§4.1) ولأن أجساد دوال حية انحرفت
عن ملفات مراحلها (انظر GAPS.md). ملفات المراحل تبقى مرجع المقارنة التاريخي
(انظر STAGE-FILES.md).

## التشغيل

```bash
bash backend/rebuild/run.sh            # يبني barq_rebuild من الصفر
bash backend/rebuild/run.sh my_db      # اسم بديل
```

الافتراضي: العنقود المحلي `~/workspace/barq/local-pg` (منفذ 5433).
السكربت يرفض استهداف `barq_restore_4a` (قاعدة الاستعادة المحفوظة) ويفشل عند أول خطأ.

## الترتيب

| الملف | المحتوى |
|---|---|
| `00-prereqs.sql` | أدوار Supabase (anon/authenticated/service_role/authenticator)، إضافات (pgcrypto/uuid-ossp في extensions، postgis في public)، بديل شكلي لمخطط auth (`auth.users` مبسطة + `auth.uid()` من `request.jwt.claims`) |
| `01-schema-2026-12-08.sql` | `pg_dump --schema-only -n public` من `barq_restore_4a` (إنتاج 2026-12-08) شاملاً المنح وسياسات RLS والـtriggers والـviews |
| `02-item2-delta.sql` | دلتا ما بعد اللقطة: تحضير البند 2 + سحب منح `email_for_phone` (حرفياً من stage32) |
| `03-item3-delta.sql` | دلتا البند 3: الداخليات `*_impl` والعدّاء والأغلفة (حرفياً من stage32، دون سطر إنشاء pg_cron — غير متوفرة محلياً) |
| `04-seed-reference.sql` | بيانات مرجعية فقط: settings/centers/zones/geo_*/route_pricing — بلا مستخدمين |

## نتيجة التشغيل المثبتة (2026-12-10)

بناء من الصفر ناجح دون أخطاء: 35 جدولاً (33 من اللقطة + login_attempts +
maintenance_errors)، 96 دالة خاصة (88 + 2 بند2 + 6 بند3)، 72 سياسة RLS،
17 trigger على جداول public (مطابقة للقطة؛ فرق الـ11 الباقية triggers مخطط
storage غير المعاد بناؤه)، 8 views، 7 مراكز، صف settings واحد.
`run_scheduled_maintenance()` محلياً: `{"failed": []}` وmaintenance_errors فارغ.
أعمدة bookings/trips مطابقة حرفياً لجرد إنتاج 2026-12-10.
