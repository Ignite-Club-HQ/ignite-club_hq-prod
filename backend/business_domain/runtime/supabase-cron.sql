-- Run through psql only after checking the specific target and its release flags.
-- Pass -v project_ref=... for the current app database. Never copy secrets.
select cron.schedule('ignite-marketplace-minute', '* * * * *',
 format('select ignite_marketplace.dispatch(route, %L) from (values (''mail''),(''sweep'')) as routes(route)', :'project_ref'));
-- Pause with select cron.unschedule('ignite-marketplace-minute');
