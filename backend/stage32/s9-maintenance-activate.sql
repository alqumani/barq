-- s9-maintenance-activate.sql — cron.schedule ONLY (addendum م-1). Run after gate + manual run.
select cron.schedule('barq-maintenance-5min', '*/5 * * * *', $$ select public.run_scheduled_maintenance(); $$);
