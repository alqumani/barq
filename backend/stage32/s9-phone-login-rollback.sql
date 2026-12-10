-- s9-phone-login-rollback.sql (DRAFT — تراجع البند 2)
-- إعادة منح email_for_phone كما كانت قبل التفعيل (stage1-auth-rls.sql:303-304).
grant execute on function public.email_for_phone(text) to anon, authenticated;
