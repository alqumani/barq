-- s9-maintenance-rollback.sql
select cron.unschedule('barq-maintenance-5min');
