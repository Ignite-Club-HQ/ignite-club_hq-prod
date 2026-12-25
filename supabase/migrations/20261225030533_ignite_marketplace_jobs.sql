create schema ignite_marketplace;
revoke all on schema ignite_marketplace from public, anon, authenticated, service_role;
create table ignite_marketplace.tickets (
  digest bytea primary key, job text not null, expires timestamptz not null
);
alter table ignite_marketplace.tickets enable row level security;
revoke all on all tables in schema ignite_marketplace from public, anon, authenticated, service_role;

create function ignite_marketplace.dispatch(job_name text, project_ref text) returns bigint
language plpgsql security invoker set search_path='' as $$
declare ticket text:=encode(extensions.gen_random_bytes(32),'hex');
begin
 if project_ref is null or project_ref not in ('ecsdwrarzfexssxtrymj','yabcfiuntwqjwvschnji') then raise exception 'Unknown environment'; end if;
 if job_name is null or job_name not in ('check','sweep','mail') then raise exception 'Unknown job'; end if;
 delete from ignite_marketplace.tickets where expires<=now();
 insert into ignite_marketplace.tickets values(extensions.digest(ticket,'sha256'),job_name,now()+interval '45 seconds');
 return net.http_post(
   url:='https://'||project_ref||'.supabase.co/functions/v1/ignite-marketplace/'||job_name,
   headers:=jsonb_build_object('Content-Type','application/json','x-ignite-ticket',ticket),
   body:='{}'::jsonb, timeout_milliseconds:=50000);
end $$;
revoke all on function ignite_marketplace.dispatch(text,text) from public, anon, authenticated, service_role;
