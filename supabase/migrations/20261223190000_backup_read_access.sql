-- The backup script reads tables with the server-only secret key (service_role).
-- Read access only; signed-in users and visitors are not affected.
grant usage on schema public to service_role;
grant select on all tables in schema public to service_role;
alter default privileges in schema public grant select on tables to service_role;
