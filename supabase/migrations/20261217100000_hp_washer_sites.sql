-- High-pressure washer bays: same sites / washes / codes, with their own type and switch settings
alter table public.sites
  add column if not exists site_type text not null default 'carwash',
  add column if not exists hp_config jsonb not null default '{}'::jsonb;

do $$ begin
  alter table public.sites add constraint sites_site_type_check check (site_type in ('carwash', 'hp_washer'));
exception when duplicate_object then null; end $$;

comment on column public.sites.site_type is 'carwash = tunnel/rollover machine, hp_washer = coin-op style high-pressure washer bay';
comment on column public.sites.hp_config is 'HP washer switch settings: gun_closed_on_press, float_closed_when_ok, safety_enabled, min_off_s';
