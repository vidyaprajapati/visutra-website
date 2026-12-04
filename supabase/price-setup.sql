-- =====================================================================
-- VISUTRA — Marketplace Price Setup (billing/price-setup.html)
-- Tables, Row Level Security and ALL seed rate data.
--
-- Run once in Supabase → SQL Editor (safe to run again: tables use
-- "if not exists", policies are dropped/re-created, and seed rows are only
-- inserted when that table has no global rows yet — so admin edits are
-- never overwritten).
--
-- Needs the main schema first (supabase/schema.sql): it uses
--   public.vt_account_ok()      → pending / rejected accounts see nothing
--   public.vt_is_store_admin()  → admins (store_admins) edit global defaults
--
-- Rows with user_id = NULL are GLOBAL DEFAULTS (everyone reads, only admins
-- write). Rows with user_id = <you> are YOUR overrides; the page merges them
-- over the defaults (same platform + type + category + channel + tier +
-- mode/zone + band ⇒ yours wins).
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------

-- Delivered-order platform fees
create table if not exists public.fee_rules (
  id             bigint generated always as identity primary key,
  user_id        uuid references auth.users(id) on delete cascade,      -- null = global default
  platform       text not null check (platform in ('amazon','flipkart','meesho')),
  fee_type       text not null check (fee_type in ('referral','closing','commission','fixed','collection','pick_pack')),
  category       text,            -- null = all categories
  channel        text,            -- amazon: easy_ship|fba|seller_flex|self_ship · flipkart: standard|fbf · null = all
  tier           text,            -- flipkart seller tier: bronze|silver|gold|platinum · null = all
  payment_mode   text,            -- collection fee: prepaid|cod|emi · null = all
  price_from     numeric(12,2),
  price_to       numeric(12,2),   -- null = no upper limit (∞)
  pct            numeric(8,3),    -- % of selling price (incl. GST)
  fixed_amt      numeric(12,2),   -- ₹ per order, excl. GST
  effective_from date,
  source         text,
  verified       boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Forward & reverse shipping rates
create table if not exists public.ship_rates (
  id             bigint generated always as identity primary key,
  user_id        uuid references auth.users(id) on delete cascade,
  platform       text not null check (platform in ('amazon','flipkart','meesho')),
  direction      text not null check (direction in ('forward','reverse')),
  channel        text,
  tier           text,
  zone           text not null default 'all' check (zone in ('local','regional','national','all')),
  wt_from_g      integer,
  wt_to_g        integer,         -- null = no upper limit
  price_from     numeric(12,2),
  price_to       numeric(12,2),
  rate           numeric(12,2),   -- ₹ per order (null = "enter from rate card")
  gst_included   boolean not null default false,
  effective_from date,
  source         text,
  verified       boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- What happens on a customer RETURN or an RTO
--   refund_fee   : flat fee charged (Amazon) — category = refund group, tier = STEP level, price band
--   fee_lost     : category = fee component (referral|closing|commission|fixed|collection|pick_pack),
--                  pct = % of that fee you LOSE (100 = retained by platform, 0 = reimbursed/reversed)
--   forward_lost : pct of forward shipping lost (100 = lost, 0 = reimbursed)
--   reverse_ship : pct > 0 ⇒ reverse shipping is charged (rate from ship_rates direction = reverse)
--   rto_ship     : fixed extra ₹ charged per RTO
create table if not exists public.return_rules (
  id             bigint generated always as identity primary key,
  user_id        uuid references auth.users(id) on delete cascade,
  platform       text not null check (platform in ('amazon','flipkart','meesho')),
  rule_type      text not null check (rule_type in ('refund_fee','fee_lost','forward_lost','reverse_ship','rto_ship')),
  category       text,
  tier           text,
  price_from     numeric(12,2),
  price_to       numeric(12,2),
  pct            numeric(8,3),
  fixed_amt      numeric(12,2),
  applies_to     text not null check (applies_to in ('return','rto')),
  gst_included   boolean not null default false,
  effective_from date,
  source         text,
  verified       boolean not null default false,
  note           text,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

-- Your SKUs (side = which section saved it: seller | buyer)
create table if not exists public.sku_master (
  id            bigint generated always as identity primary key,
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  side          text not null default 'seller' check (side in ('seller','buyer')),
  sku           text not null,
  name          text,
  category      text,
  cat_map       jsonb not null default '{}'::jsonb,   -- {"amazon":..,"amazon_refund":..,"flipkart":..,"meesho":..}
  l_cm          numeric(8,2),
  b_cm          numeric(8,2),
  h_cm          numeric(8,2),
  dead_wt_g     numeric(10,1),
  pack_type     text default 'flyer' check (pack_type in ('flyer','box')),
  product_cost  numeric(12,2) not null default 0,
  packing_cost  numeric(12,2) not null default 0,
  label_cost    numeric(12,2) not null default 0,
  ads_cost      numeric(12,2) not null default 0,
  other_cost    numeric(12,2) not null default 0,
  gst_rate      numeric(5,2) not null default 5,
  inputs        jsonb not null default '{}'::jsonb,   -- returns %, targets, per-platform overrides
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (user_id, side, sku)
);

create table if not exists public.sku_platform (
  id                bigint generated always as identity primary key,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sku_id            bigint not null references public.sku_master(id) on delete cascade,
  platform          text not null check (platform in ('amazon','flipkart','meesho')),
  return_pct        numeric(6,2),
  rto_pct           numeric(6,2),
  damage_pct        numeric(6,2),
  unsellable_pct    numeric(6,2),
  repack_cost       numeric(12,2),
  target_profit     numeric(12,2),
  target_type       text check (target_type in ('amt','pct')),
  recommended_price numeric(12,2),
  final_price       numeric(12,2),
  last_profit       numeric(12,2),
  overrides         jsonb not null default '{}'::jsonb,
  updated_at        timestamptz not null default now(),
  unique (user_id, sku_id, platform)
);

create table if not exists public.sku_cost_history (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  sku_id      bigint not null references public.sku_master(id) on delete cascade,
  old_cost    numeric(12,2),
  new_cost    numeric(12,2),
  changed_at  timestamptz not null default now()
);

-- platform = 'common' holds settings shared by all three platforms
create table if not exists public.platform_settings (
  id                bigint generated always as identity primary key,
  user_id           uuid references auth.users(id) on delete cascade,   -- null = global default
  platform          text not null check (platform in ('common','amazon','flipkart','meesho')),
  channel           text,
  tier              text,
  step_level        text,
  zone_mode         text default 'national' check (zone_mode in ('national','mix')),
  zone_mix          jsonb,          -- {"local":10,"regional":30,"national":60}
  divisor           numeric(8,1),
  weight_cap        boolean,        -- cap billable ≤ 1.5 × dead weight
  itc_on_fees       boolean,
  min_margin        numeric(6,2),
  cod_share         numeric(6,2),
  rounding          text check (rounding in ('x9','x99','none')),
  safety_buffer_pct numeric(6,2),
  self_ship_cost    numeric(12,2),
  updated_at        timestamptz not null default now(),
  constraint platform_settings_user_platform unique nulls not distinct (user_id, platform)
);

create index if not exists fee_rules_user_idx    on public.fee_rules(user_id, platform);
create index if not exists ship_rates_user_idx   on public.ship_rates(user_id, platform);
create index if not exists return_rules_user_idx on public.return_rules(user_id, platform);
create index if not exists sku_platform_sku_idx  on public.sku_platform(sku_id);
create index if not exists sku_cost_hist_idx     on public.sku_cost_history(sku_id, changed_at desc);

-- ---------------------------------------------------------------------
-- 2. ROW LEVEL SECURITY
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  -- rate tables + settings: read global + own; write own; admins write global
  foreach t in array array['fee_rules','ship_rates','return_rules','platform_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format($p$create policy %I on public.%I for select to authenticated
      using ((select public.vt_account_ok()) and (user_id is null or user_id = auth.uid()))$p$, t || '_read', t);
    execute format($p$create policy %I on public.%I for insert to authenticated
      with check ((select public.vt_account_ok()) and (user_id = auth.uid() or (user_id is null and (select public.vt_is_store_admin()))))$p$, t || '_insert', t);
    execute format($p$create policy %I on public.%I for update to authenticated
      using ((select public.vt_account_ok()) and (user_id = auth.uid() or (user_id is null and (select public.vt_is_store_admin()))))
      with check (user_id = auth.uid() or (user_id is null and (select public.vt_is_store_admin())))$p$, t || '_update', t);
    execute format($p$create policy %I on public.%I for delete to authenticated
      using ((select public.vt_account_ok()) and (user_id = auth.uid() or (user_id is null and (select public.vt_is_store_admin()))))$p$, t || '_delete', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;

  -- your own SKU data: only you
  foreach t in array array['sku_master','sku_platform','sku_cost_history'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_own', t);
    execute format($p$create policy %I on public.%I for all to authenticated
      using ((select public.vt_account_ok()) and user_id = auth.uid())
      with check ((select public.vt_account_ok()) and user_id = auth.uid())$p$, t || '_own', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;

-- a SKU row's platform prices must point at your own SKU
create or replace function public.ps_check_sku_owner() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.sku_master where id = new.sku_id and user_id = new.user_id) then
    raise exception 'SKU % does not belong to this account', new.sku_id;
  end if;
  return new;
end $$;
drop trigger if exists ps_sku_platform_owner on public.sku_platform;
create trigger ps_sku_platform_owner before insert or update on public.sku_platform
  for each row execute function public.ps_check_sku_owner();
drop trigger if exists ps_sku_cost_owner on public.sku_cost_history;
create trigger ps_sku_cost_owner before insert or update on public.sku_cost_history
  for each row execute function public.ps_check_sku_owner();

-- keep updated_at fresh
create or replace function public.ps_touch() returns trigger language plpgsql as $$
begin new.updated_at := now(); return new; end $$;
do $$
declare t text;
begin
  foreach t in array array['fee_rules','ship_rates','return_rules','sku_master','sku_platform','platform_settings'] loop
    execute format('drop trigger if exists ps_touch on public.%I', t);
    execute format('create trigger ps_touch before update on public.%I for each row execute function public.ps_touch()', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- 3. SEED DATA (global defaults, user_id = null) — only if empty
--    Every row carries a source + verified flag. verified = false rows show
--    a "verify" badge in the app until you confirm them in Seller Central /
--    Seller Hub / Supplier Panel.
-- ---------------------------------------------------------------------
do $$
declare
  amz_pdf  text := 'Amazon return charges & fee PDF, 2026';
  fk_pdf   text := 'Flipkart seller fee PDF, 2026';
  ms_card  text := 'Meesho rate card (returns picked from 24 Jun 2026)';
begin
  -- ===== fee_rules =====
  if not exists (select 1 from public.fee_rules where user_id is null) then
    insert into public.fee_rules (platform, fee_type, category, channel, tier, payment_mode, price_from, price_to, pct, fixed_amt, effective_from, source, verified, note) values
    -- Amazon referral: 0% up to ₹1,000 (most categories); % above must be entered per category
    ('amazon','referral',null,null,null,null,    0, 1000,   0, null, null, amz_pdf, true,  '0% up to ₹1,000 for most categories'),
    ('amazon','referral',null,null,null,null, 1000, null, null, null, null, amz_pdf, false, 'ENTER your category referral % above ₹1,000 (add a row per category if needed)'),
    -- Amazon closing fee by price slab & channel (effective 7 Sep 2026)
    ('amazon','closing',null,'easy_ship',  null,null,   0, 300,   null,  2, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'easy_ship',  null,null, 300, 500,   null, 23, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'easy_ship',  null,null, 500, 1000,  null, 48, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'easy_ship',  null,null,1000, null,  null, 79, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'fba',        null,null,   0, 300,   null, 27, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'fba',        null,null, 300, 500,   null, null,'2026-09-07', amz_pdf, false, 'ENTER FBA closing fee'),
    ('amazon','closing',null,'fba',        null,null, 500, 1000,  null, null,'2026-09-07', amz_pdf, false, 'ENTER FBA closing fee'),
    ('amazon','closing',null,'fba',        null,null,1000, null,  null, null,'2026-09-07', amz_pdf, false, 'ENTER FBA closing fee'),
    ('amazon','closing',null,'seller_flex',null,null,   0, 300,   null,  7, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'seller_flex',null,null, 300, 500,   null, 13, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'seller_flex',null,null, 500, 1000,  null, 38, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'seller_flex',null,null,1000, null,  null, 69, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'self_ship',  null,null,   0, 300,   null, 20, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'self_ship',  null,null, 300, 500,   null, 26, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'self_ship',  null,null, 500, 1000,  null, 51, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','closing',null,'self_ship',  null,null,1000, null,  null,101, '2026-09-07', amz_pdf, false, 'confirm in Seller Central'),
    ('amazon','pick_pack',null,'fba',      null,null, null, null, null, 17, null, amz_pdf, false, 'FBA pick & pack per unit'),
    -- Flipkart commission: 0% under ₹1,000 and for all Fashion; category % at ₹1,000+
    -- (ranges seeded at the UPPER end = safer price; enter your exact %)
    ('flipkart','commission','fashion',               null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  null),
    ('flipkart','commission','fashion',               null,null,null, 1000, null,   0, null, null, fk_pdf, true,  'Fashion 0% at all prices'),
    ('flipkart','commission','mobiles',               null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  null),
    ('flipkart','commission','mobiles',               null,null,null, 1000, null,   5, null, null, fk_pdf, false, 'range 2–5% — enter exact'),
    ('flipkart','commission','electronics_appliances',null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  null),
    ('flipkart','commission','electronics_appliances',null,null,null, 1000, null,  12, null, null, fk_pdf, false, 'range 3–12% — enter exact'),
    ('flipkart','commission','home_kitchen_furniture',null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  'appliance covers default category'),
    ('flipkart','commission','home_kitchen_furniture',null,null,null, 1000, null,  15, null, null, fk_pdf, false, 'range 8–15% — enter exact'),
    ('flipkart','commission','beauty_fmcg',           null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  null),
    ('flipkart','commission','beauty_fmcg',           null,null,null, 1000, null,  15, null, null, fk_pdf, false, 'range 5–15% — enter exact'),
    ('flipkart','commission','jewellery_watches',     null,null,null,    0, 999.99, 0, null, null, fk_pdf, true,  null),
    ('flipkart','commission','jewellery_watches',     null,null,null, 1000, null,  25, null, null, fk_pdf, false, 'up to 25% — enter exact'),
    -- Flipkart fixed fee by price band & tier (Silver; Platinum −₹15; Bronze +₹10; Gold assumed = Silver)
    ('flipkart','fixed',null,null,'silver',  null,   0, 300,  null,  5, null, fk_pdf, false, null),
    ('flipkart','fixed',null,null,'silver',  null, 300, 500,  null, 10, null, fk_pdf, false, null),
    ('flipkart','fixed',null,null,'silver',  null, 500, 1000, null, 20, null, fk_pdf, false, null),
    ('flipkart','fixed',null,null,'silver',  null,1000, null, null, 30, null, fk_pdf, false, null),
    ('flipkart','fixed',null,null,'gold',    null,   0, 300,  null,  5, null, fk_pdf, false, 'assumed same as Silver'),
    ('flipkart','fixed',null,null,'gold',    null, 300, 500,  null, 10, null, fk_pdf, false, 'assumed same as Silver'),
    ('flipkart','fixed',null,null,'gold',    null, 500, 1000, null, 20, null, fk_pdf, false, 'assumed same as Silver'),
    ('flipkart','fixed',null,null,'gold',    null,1000, null, null, 30, null, fk_pdf, false, 'assumed same as Silver'),
    ('flipkart','fixed',null,null,'platinum',null,   0, 300,  null,  0, null, fk_pdf, false, 'Silver −₹15, not below ₹0'),
    ('flipkart','fixed',null,null,'platinum',null, 300, 500,  null,  0, null, fk_pdf, false, 'Silver −₹15, not below ₹0'),
    ('flipkart','fixed',null,null,'platinum',null, 500, 1000, null,  5, null, fk_pdf, false, 'Silver −₹15'),
    ('flipkart','fixed',null,null,'platinum',null,1000, null, null, 15, null, fk_pdf, false, 'Silver −₹15'),
    ('flipkart','fixed',null,null,'bronze',  null,   0, 300,  null, 15, null, fk_pdf, false, 'Silver +₹10'),
    ('flipkart','fixed',null,null,'bronze',  null, 300, 500,  null, 20, null, fk_pdf, false, 'Silver +₹10'),
    ('flipkart','fixed',null,null,'bronze',  null, 500, 1000, null, 30, null, fk_pdf, false, 'Silver +₹10'),
    ('flipkart','fixed',null,null,'bronze',  null,1000, null, null, 40, null, fk_pdf, false, 'Silver +₹10'),
    -- Flipkart collection fee by payment mode (% of order value)
    ('flipkart','collection',null,null,null,'prepaid', null, null, 2,   null, null, fk_pdf, true, null),
    ('flipkart','collection',null,null,null,'cod',     null, null, 2.5, null, null, fk_pdf, true, null),
    ('flipkart','collection',null,null,null,'emi',     null, null, 3,   null, null, fk_pdf, true, 'not used in the COD/prepaid mix'),
    -- Flipkart FBF pick & pack (FBF mode only)
    ('flipkart','pick_pack',null,'fbf',null,null, null, null, null, 12, null, fk_pdf, false, '₹12–50 per unit by size — enter yours'),
    -- Meesho: 0% commission, 0 collection fee (kept editable)
    ('meesho','commission',null,null,null,null, null, null, 0, null, null, 'Meesho supplier policy', true, '0% commission'),
    ('meesho','collection',null,null,null,null, null, null, 0, null, null, 'Meesho supplier policy', true, '0 collection fee');
  end if;

  -- ===== ship_rates =====
  if not exists (select 1 from public.ship_rates where user_id is null) then
    insert into public.ship_rates (platform, direction, channel, tier, zone, wt_from_g, wt_to_g, price_from, price_to, rate, gst_included, source, verified, note) values
    -- Amazon Easy Ship weight handling (estimate; zone-wise & higher slabs: enter from rate card)
    ('amazon','forward','easy_ship',null,'all', 0, 500,   0, 300, 67, false, amz_pdf || ' (estimate)', false, 'enter zone-wise rates & higher slabs from your rate card'),
    ('amazon','forward','easy_ship',null,'all', 0, 500, 300, null,77, false, amz_pdf || ' (estimate)', false, 'enter zone-wise rates & higher slabs from your rate card'),
    -- Flipkart forward (indicative)
    ('flipkart','forward',null,null,'local',      0,   500, null,null,  29, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'regional',   0,   500, null,null,  44, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'national',   0,   500, null,null,  65, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'local',    501,  1000, null,null,  40, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'regional', 501,  1000, null,null,  60, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'national', 501,  1000, null,null,  85, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'local',   1001,  2000, null,null,  55, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'regional',1001,  2000, null,null,  80, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'national',1001,  2000, null,null, 110, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'local',   2001,  5000, null,null,  65, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'regional',2001,  5000, null,null, 100, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'national',2001,  5000, null,null, 140, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'local',   5001, 12000, null,null,  80, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'regional',5001, 12000, null,null, 130, false, fk_pdf || ' (indicative)', false, null),
    ('flipkart','forward',null,null,'national',5001, 12000, null,null, 180, false, fk_pdf || ' (indicative)', false, null),
    -- Flipkart reverse (same table until the real reverse rate card is entered)
    ('flipkart','reverse',null,null,'local',      0,   500, null,null,  29, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'regional',   0,   500, null,null,  44, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'national',   0,   500, null,null,  65, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'local',    501,  1000, null,null,  40, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'regional', 501,  1000, null,null,  60, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'national', 501,  1000, null,null,  85, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'local',   1001,  2000, null,null,  55, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'regional',1001,  2000, null,null,  80, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'national',1001,  2000, null,null, 110, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'local',   2001,  5000, null,null,  65, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'regional',2001,  5000, null,null, 100, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'national',2001,  5000, null,null, 140, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'local',   5001, 12000, null,null,  80, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'regional',5001, 12000, null,null, 130, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates'),
    ('flipkart','reverse',null,null,'national',5001, 12000, null,null, 180, false, fk_pdf || ' (indicative, = forward)', false, 'enter real reverse rates');
    -- (Meesho shipping rows are loaded by section 4 below — Meesho 2026 rate card)
  end if;

  -- ===== return_rules =====
  if not exists (select 1 from public.return_rules where user_id is null) then
    insert into public.return_rules (platform, rule_type, category, tier, price_from, price_to, pct, fixed_amt, applies_to, gst_included, source, verified, note) values
    -- Amazon flat refund fee (customer returns only, ₹ excl. GST) — category group × STEP tier × price slab
    ('amazon','refund_fee','general','basic',      0, 300,  null,  50,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','basic',    300, 500,  null,  75,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','basic',    500, 1000, null, 100,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','basic',   1000, null, null, 140,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','standard',   0, 300,  null,  45,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','standard', 300, 500,  null,  70,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','standard', 500, 1000, null,  95,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','standard',1000, null, null, 130,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','general','advanced',   0, 300,  null,  40,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','general','advanced', 300, 500,  null,  65,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','general','advanced', 500, 1000, null,  85,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','general','advanced',1000, null, null, 110,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','apparel_shoes','basic',      0, 300,  null, 30,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','basic',    300, 500,  null, 45,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','basic',    500, 1000, null, 60,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','basic',   1000, null, null, 84,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','standard',   0, 300,  null, 27,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','standard', 300, 500,  null, 42,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','standard', 500, 1000, null, 57,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','standard',1000, null, null, 78,'return',false,amz_pdf,true,null),
    ('amazon','refund_fee','apparel_shoes','advanced',   0, 300,  null, 24,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','apparel_shoes','advanced', 300, 500,  null, 39,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','apparel_shoes','advanced', 500, 1000, null, 51,'return',false,amz_pdf,true,'Advanced / Premium'),
    ('amazon','refund_fee','apparel_shoes','advanced',1000, null, null, 66,'return',false,amz_pdf,true,'Advanced / Premium'),
    -- Amazon customer return: referral reimbursed, closing retained, pick & pack lost, forward lost
    ('amazon','fee_lost','referral', null,null,null,   0,null,'return',false,amz_pdf,true,'referral 100% reimbursed'),
    ('amazon','fee_lost','closing',  null,null,null, 100,null,'return',false,amz_pdf,true,'closing fee retained'),
    ('amazon','fee_lost','pick_pack',null,null,null, 100,null,'return',false,amz_pdf,true,'FBA pick & pack lost'),
    ('amazon','forward_lost',null,   null,null,null, 100,null,'return',false,amz_pdf,true,'forward weight handling lost'),
    -- Amazon RTO / customer rejected: referral + closing reimbursed, no refund fee,
    -- forward shipping reimbursement OFF by default (= lost) to stay safe
    ('amazon','fee_lost','referral', null,null,null,   0,null,'rto',false,amz_pdf,true,'referral 100% reimbursed'),
    ('amazon','fee_lost','closing',  null,null,null,   0,null,'rto',false,amz_pdf,true,'closing fee 100% reimbursed'),
    ('amazon','fee_lost','pick_pack',null,null,null, 100,null,'rto',false,amz_pdf,false,'assumed lost'),
    ('amazon','forward_lost',null,   null,null,null, 100,null,'rto',false,amz_pdf,false,'reimbursement toggle OFF (safe)'),
    -- Flipkart customer return (RVP): commission, fixed & collection reversed; forward lost; reverse charged
    ('flipkart','fee_lost','commission',null,null,null,   0,null,'return',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','fixed',     null,null,null,   0,null,'return',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','collection',null,null,null,   0,null,'return',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','pick_pack', null,null,null, 100,null,'return',false,fk_pdf,false,'FBF pick & pack assumed lost'),
    ('flipkart','forward_lost',null,    null,null,null, 100,null,'return',false,fk_pdf,true,'forward shipping lost'),
    ('flipkart','reverse_ship',null,    null,null,null, 100,null,'return',false,fk_pdf,true,'reverse shipping charged by weight & zone'),
    -- Flipkart RTO: fees reversed, forward shipping lost (toggle)
    ('flipkart','fee_lost','commission',null,null,null,   0,null,'rto',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','fixed',     null,null,null,   0,null,'rto',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','collection',null,null,null,   0,null,'rto',false,fk_pdf,true,'reversed'),
    ('flipkart','fee_lost','pick_pack', null,null,null, 100,null,'rto',false,fk_pdf,false,'FBF pick & pack assumed lost'),
    ('flipkart','forward_lost',null,    null,null,null, 100,null,'rto',false,fk_pdf,false,'toggle — default lost'),
    -- Meesho customer return: flat reverse shipping, forward lost (toggle, default ON)
    ('meesho','fee_lost','commission',null,null,null, 0,null,'return',false,ms_card,true,null),
    ('meesho','fee_lost','collection',null,null,null, 0,null,'return',false,ms_card,true,null),
    ('meesho','forward_lost',null,    null,null,null, 100,null,'return',false,ms_card,false,'toggle — default ON'),
    ('meesho','reverse_ship',null,    null,null,null, 100,null,'return',true, ms_card,true,'flat reverse shipping, all couriers & zones'),
    -- Meesho RTO: ₹0 extra shipping (toggle)
    ('meesho','fee_lost','commission',null,null,null, 0,null,'rto',false,ms_card,true,null),
    ('meesho','fee_lost','collection',null,null,null, 0,null,'rto',false,ms_card,true,null),
    ('meesho','forward_lost',null,    null,null,null, 0,null,'rto',false,ms_card,false,'toggle — default ₹0'),
    ('meesho','rto_ship',null,        null,null,null, null,0,'rto',true, ms_card,false,'₹0 extra shipping on RTO');
  end if;

  -- ===== platform_settings (global defaults) =====
  insert into public.platform_settings (user_id, platform, channel, tier, step_level, zone_mode, zone_mix, divisor, weight_cap, itc_on_fees, min_margin, cod_share, rounding, safety_buffer_pct, self_ship_cost) values
    (null,'common',   null,       null,     null,      'national','{"local":10,"regional":30,"national":60}',5000,false,false,15,50,'x9',0,null),
    (null,'amazon',   'easy_ship',null,     'standard',null,null,null,false,null,null,null,null,null,0),
    (null,'flipkart', 'standard', 'silver', null,      null,null,null,false,null,null,50,  null,null,null),
    (null,'meesho',   'standard', null,     null,      null,null,null,false,null,null,null,null,null,null)
  on conflict on constraint platform_settings_user_platform do nothing;
end $$;

-- ---------------------------------------------------------------------
-- 4. MEESHO 2026 RATE CARD  (source: "Meesho Seller Shipping Policy & Rate
--    Cards (2026)" PDF). Runs once — on a new install AND on a database where
--    an older version of this file was already run. It replaces only the
--    GLOBAL Meesho shipping rows (your own overrides are kept).
--    • Forward: chargeable weight (dead vs L×B×H÷5000), 3 zones, + 18% GST
--    • Reverse (customer return): ₹157 for 0–500 g, EXCLUDING 18% GST (≈ ₹185.26)
--    • RTO: ₹0 reverse fee — you lose only packing
--    • 0% commission, 0 collection fee (prepaid & COD)
-- ---------------------------------------------------------------------
do $$
declare
  src  text := 'Meesho Seller Shipping Policy & Rate Cards (2026)';
  note text := 'Supplier Panel rates can vary slightly by pickup warehouse tier & category';
  k    int;
begin
  if exists (select 1 from public.ship_rates where user_id is null and platform = 'meesho' and source = src) then
    return;   -- already on the 2026 rate card
  end if;

  delete from public.ship_rates where user_id is null and platform = 'meesho';

  -- Forward: listed slabs up to 2 kg
  insert into public.ship_rates (platform, direction, zone, wt_from_g, wt_to_g, rate, gst_included, effective_from, source, verified, note) values
    ('meesho','forward','local',      0,  500,  50, false, '2026-01-01', src, true, note),
    ('meesho','forward','regional',   0,  500,  60, false, '2026-01-01', src, true, note),
    ('meesho','forward','national',   0,  500,  75, false, '2026-01-01', src, true, note),
    ('meesho','forward','local',    501, 1000,  68, false, '2026-01-01', src, true, note),
    ('meesho','forward','regional', 501, 1000,  80, false, '2026-01-01', src, true, note),
    ('meesho','forward','national', 501, 1000, 100, false, '2026-01-01', src, true, note),
    ('meesho','forward','local',   1001, 1500,  86, false, '2026-01-01', src, true, note),
    ('meesho','forward','regional',1001, 1500, 100, false, '2026-01-01', src, true, note),
    ('meesho','forward','national',1001, 1500, 125, false, '2026-01-01', src, true, note),
    ('meesho','forward','local',   1501, 2000, 104, false, '2026-01-01', src, true, note),
    ('meesho','forward','regional',1501, 2000, 120, false, '2026-01-01', src, true, note),
    ('meesho','forward','national',1501, 2000, 150, false, '2026-01-01', src, true, note);
  -- Forward: each additional 500 g = +₹18 local / +₹20 zonal / +₹25 national (2.5 kg … 10 kg)
  for k in 1..16 loop
    insert into public.ship_rates (platform, direction, zone, wt_from_g, wt_to_g, rate, gst_included, effective_from, source, verified, note) values
      ('meesho','forward','local',    2000 + (k-1)*500 + 1, 2000 + k*500, 104 + 18*k, false, '2026-01-01', src, true, 'each extra 500 g +₹18'),
      ('meesho','forward','regional', 2000 + (k-1)*500 + 1, 2000 + k*500, 120 + 20*k, false, '2026-01-01', src, true, 'each extra 500 g +₹20'),
      ('meesho','forward','national', 2000 + (k-1)*500 + 1, 2000 + k*500, 150 + 25*k, false, '2026-01-01', src, true, 'each extra 500 g +₹25');
  end loop;

  -- Reverse (customer return), unified for all couriers & zones — EXCLUDING GST
  insert into public.ship_rates (platform, direction, zone, wt_from_g, wt_to_g, rate, gst_included, effective_from, source, verified, note) values
    ('meesho','reverse','all',    0,  500, 157, false, '2026-06-24', src, true,  'unified reverse rate (was ₹153) + 18% GST'),
    ('meesho','reverse','all',  501, 1000, 202, false, '2026-06-24', src, false, 'PDF: higher slabs start at ₹202 (earlier card said ₹175) — check your Supplier Panel'),
    ('meesho','reverse','all', 1001, 1500, 218, false, '2026-06-24', src, false, 'PDF: higher slabs ₹202–₹269+ — check the exact bracket in your Supplier Panel'),
    ('meesho','reverse','all', 1501, 2000, 258, false, '2026-06-24', src, false, 'PDF: higher slabs ₹202–₹269+ — check the exact bracket in your Supplier Panel'),
    ('meesho','reverse','all', 2001, 2500, 269, false, '2026-06-24', src, false, 'PDF: higher slabs ₹202–₹269+ — check the exact bracket in your Supplier Panel'),
    ('meesho','reverse','all', 2501, null, null, false, '2026-06-24', src, false, 'above 2,500 g — enter from your Supplier Panel');

  -- Return / RTO rules: reverse fee is + GST; RTO costs ₹0 courier fee (only packing lost)
  update public.return_rules set gst_included = false, source = src, verified = true, note = 'reverse fee + 18% GST, all couriers & zones'
   where user_id is null and platform = 'meesho' and rule_type = 'reverse_ship';
  update public.return_rules set source = src, verified = true, note = 'RTO: ₹0 reverse fee'
   where user_id is null and platform = 'meesho' and rule_type in ('rto_ship', 'forward_lost') and applies_to = 'rto';
  update public.return_rules set source = src, verified = true
   where user_id is null and platform = 'meesho' and rule_type = 'fee_lost';
  update public.fee_rules set source = src, verified = true
   where user_id is null and platform = 'meesho' and fee_type in ('commission', 'collection');
end $$;

-- ---------------------------------------------------------------------
-- 5. AMAZON EASY SHIP 2026 — weight handling by STEP level × zone, and the
--    refund-fee table with Premium (source: Amazon "Easy Ship weight handling
--    fee calculator" + refund fee tables). Runs once, also on databases that
--    ran an older copy. Replaces only GLOBAL Amazon Easy Ship rows.
--    Standard size band (longest side ≤ 183 cm, ≤ 22.5 kg, L+2(B+H) ≤ 300 cm):
--      first 500 g          : by STEP level (Premium/Advanced, Standard, Basic)
--      500 g – 1 kg         : + ₹13 local / ₹17 regional / ₹25 national
--      each kg after 1 kg   : + ₹15 / ₹21 / ₹27   (up to 5 kg)
--      each kg after 5 kg   : + ₹8  / ₹9  / ₹12
--    All ₹ excl. 18% GST. Billing weight = max(scale weight, L×B×H ÷ 5000).
-- ---------------------------------------------------------------------
do $$
declare
  src   text := 'Amazon Easy Ship weight handling fee calculator (2026)';
  rsrc  text := 'Amazon refund fee by STEP level (2026)';
  t     record;
  z     record;
  kg    int;
  extra numeric;
begin
  if exists (select 1 from public.ship_rates where user_id is null and platform = 'amazon' and source = src) then
    return;
  end if;
  delete from public.ship_rates where user_id is null and platform = 'amazon' and direction = 'forward'
    and (channel = 'easy_ship' or channel is null);

  for t in select * from (values ('premium',34,49.5,71), ('advanced',34,49.5,71), ('standard',40,51,72), ('basic',46,55.5,76))
           as v(tier, l, r, n) loop
    for z in select * from (values ('local',1,13,15,8), ('regional',2,17,21,9), ('national',3,25,27,12))
             as v(zone, i, a500, k1, k5) loop
      -- first 500 g, then 501 g – 1 kg
      insert into public.ship_rates (platform, direction, channel, tier, zone, wt_from_g, wt_to_g, rate, gst_included, effective_from, source, verified, note) values
        ('amazon','forward','easy_ship', t.tier, z.zone,   0,  500, (array[t.l,t.r,t.n])[z.i],          false, '2026-01-01', src, true, 'first 500 g'),
        ('amazon','forward','easy_ship', t.tier, z.zone, 501, 1000, (array[t.l,t.r,t.n])[z.i] + z.a500, false, '2026-01-01', src, true, '+ 500 g – 1 kg');
      -- every further kg up to 12 kg (rounded UP to the next kg)
      for kg in 1..11 loop
        extra := least(kg, 4) * z.k1 + greatest(kg - 4, 0) * z.k5;
        insert into public.ship_rates (platform, direction, channel, tier, zone, wt_from_g, wt_to_g, rate, gst_included, effective_from, source, verified, note) values
          ('amazon','forward','easy_ship', t.tier, z.zone, 1000 + (kg-1)*1000 + 1, 1000 + kg*1000,
           (array[t.l,t.r,t.n])[z.i] + z.a500 + extra, false, '2026-01-01', src, true,
           case when kg <= 4 then '+ ₹' || z.k1 || ' per kg after 1 kg' else '+ ₹' || z.k5 || ' per kg after 5 kg' end);
      end loop;
    end loop;
  end loop;

  -- refund fee: Premium = Advanced (add Premium rows), and mark the table verified
  insert into public.return_rules (platform, rule_type, category, tier, price_from, price_to, pct, fixed_amt, applies_to, gst_included, source, verified, note)
    select platform, rule_type, category, 'premium', price_from, price_to, pct, fixed_amt, applies_to, gst_included, rsrc, true, 'Premium'
      from public.return_rules
     where user_id is null and platform = 'amazon' and rule_type = 'refund_fee' and tier = 'advanced'
       and not exists (select 1 from public.return_rules x where x.user_id is null and x.platform = 'amazon' and x.rule_type = 'refund_fee' and x.tier = 'premium');
  update public.return_rules set source = rsrc, verified = true, note = coalesce(nullif(note, 'Advanced / Premium'), tier)
   where user_id is null and platform = 'amazon' and rule_type = 'refund_fee';
end $$;
