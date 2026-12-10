-- s9-phone-login-activate.sql (DRAFT — البند 2، خطوة §2.5.5 فقط)
-- يحتوي فقط سحب منح email_for_phone. لا يُشغَّل قبل اكتمال مراقبة 48 ساعة
-- بمعايير الملحق الكمية وتحقق القبول قبلها.
revoke execute on function public.email_for_phone(text) from public, anon, authenticated;
