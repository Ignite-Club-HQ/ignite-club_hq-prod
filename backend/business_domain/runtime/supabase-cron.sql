-- Apply only in Ignite Club HQ Website after Edge secrets and ICP commissioning.
-- The Vault entry must match the Edge secret IGNITE_CRON_TOKEN.
begin;
do $$
begin
  if not exists (select 1 from vault.decrypted_secrets where name='ignite_marketplace_cron' and length(decrypted_secret)>=32)
  then raise exception 'Missing marketplace schedule credential'; end if;
end $$;
select cron.schedule('ignite-marketplace-minute', '* * * * *', $job$
 select net.http_post(
   url := 'https://frkzyniekamxudaumeaf.supabase.co/functions/v1/ignite-marketplace/' || route,
   headers := jsonb_build_object('Content-Type','application/json','x-ignite-cron',decrypted_secret),
   body := '{}'::jsonb, timeout_milliseconds := 50000
 )
 from vault.decrypted_secrets cross join (values ('mail'),('sweep')) as routes(route)
 where name='ignite_marketplace_cron' and length(decrypted_secret)>=32;
$job$);
commit;
-- Pause scheduling with select cron.unschedule('ignite-marketplace-minute');
