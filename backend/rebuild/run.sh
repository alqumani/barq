#!/usr/bin/env bash
# Rebuild BARQ schema into a FRESH local database (default barq_rebuild).
# Local cluster only. Never point this at production.
set -euo pipefail
cd "$(dirname "$0")"
export PGHOST="${PGHOST:-$HOME/workspace/barq/local-pg/run}"
export PGPORT="${PGPORT:-5433}"
PSQL="${PSQL:-/usr/lib/postgresql/17/bin/psql}"
DB="${1:-barq_rebuild}"
if [ "$DB" = "barq_restore_4a" ]; then echo "refusing: barq_restore_4a is the kept restore DB" >&2; exit 1; fi
$PSQL -U postgres -d postgres -qc "drop database if exists $DB;" -qc "create database $DB;"
for f in 00-prereqs.sql 01-schema-2026-12-08.sql 02-item2-delta.sql 03-item3-delta.sql 04-seed-reference.sql; do
  echo "== $f"
  $PSQL -U postgres -d "$DB" -v ON_ERROR_STOP=1 -q -f "$f"
done
$PSQL -U postgres -d "$DB" -Atc "
select 'tables',count(*) from pg_tables where schemaname='public'
union all select 'own_functions',count(*) from pg_proc p where pronamespace='public'::regnamespace and not exists(select 1 from pg_depend d where d.objid=p.oid and d.deptype='e')
union all select 'policies',count(*) from pg_policies where schemaname='public'
union all select 'triggers',count(*) from pg_trigger where not tgisinternal
union all select 'views',count(*) from pg_views where schemaname='public'
union all select 'centers',count(*) from centers
union all select 'settings',count(*) from settings;"
echo "rebuild OK: $DB"
