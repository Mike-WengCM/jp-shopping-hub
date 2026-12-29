-- ============================================================================
-- 日本購物清單 × Outlet 價格追蹤 - Supabase 初始化腳本 (可重複執行)
-- 使用方式：複製全檔內容，貼入 Supabase Dashboard -> SQL Editor 並點 Run
-- ============================================================================

create extension if not exists pgcrypto;

-- 1. 購物清單資料表
create table if not exists public.jp_shopping_items (
    id uuid primary key default gen_random_uuid(),
    trip_name text not null default '2026 日本行',
    title text not null default '未命名商品',
    image_path text not null default '',
    image_url text not null default '',
    product_url text not null default '',
    category text not null default '其他',
    price_jpy integer,
    quantity integer not null default 1 check (quantity >= 1),
    owner_name text not null default '',
    note text not null default '',
    is_bought boolean not null default false,
    bought_at timestamptz,
    is_private boolean not null default false,
    created_by uuid references auth.users(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

alter table public.jp_shopping_items
    add column if not exists is_private boolean not null default false;

create index if not exists idx_jp_shopping_items_trip_bought
    on public.jp_shopping_items (trip_name, is_bought, created_at desc);

create index if not exists idx_jp_shopping_items_visibility
    on public.jp_shopping_items (is_private, created_by, is_bought, created_at desc);

-- 2. Outlet 最新商品資料表
create table if not exists public.jp_outlet_products (
    url_key text primary key,
    brand text not null,
    category text not null default '',
    name text not null,
    image_url text not null default '',
    stock_status text not null default '有庫存',
    sale_price integer,
    sale_price_str text not null default '',
    original_price_str text not null default '',
    price_change text not null default '',
    available_colors integer,
    total_colors integer,
    promo_note text not null default '',
    url text not null,
    is_active boolean not null default true,
    updated_at text not null default '',
    synced_at timestamptz not null default now()
);

alter table public.jp_outlet_products
    add column if not exists available_colors integer,
    add column if not exists total_colors integer,
    add column if not exists promo_note text not null default '';

create index if not exists idx_jp_outlet_products_brand_active
    on public.jp_outlet_products (brand, is_active);

-- 3. Outlet 價格異動歷史表
create table if not exists public.jp_outlet_price_changes (
    id bigserial primary key,
    brand text not null,
    category text not null default '',
    change_type text not null, -- drop | increase | new | restock
    name text not null,
    image_url text not null default '',
    old_price integer,
    new_price integer,
    new_price_str text not null default '',
    diff_amount integer not null default 0,
    diff_percent numeric(6, 2) not null default 0,
    stock_status text not null default '',
    url text not null,
    recorded_at timestamptz not null default now()
);

create index if not exists idx_jp_outlet_price_changes_recorded
    on public.jp_outlet_price_changes (recorded_at desc);

-- 4. 全站共用設定表
create table if not exists public.jp_app_settings (
    key text primary key,
    value jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now()
);

insert into public.jp_app_settings (key, value)
values (
    'app_config',
    '{"jpy_rate": 0.215, "active_trip": "2026 日本行", "owners": ["我", "旅伴"], "categories": ["藥妝", "唐吉訶德", "零食超商", "電器", "伴手禮", "Outlet/服飾", "其他"]}'::jsonb
)
on conflict (key) do nothing;
-- 爬蟲亦會使用 service_role 寫入 key = 'outlet_promos_mk' 與 'outlet_promos_coach' 儲存各品牌額外折扣公告，無須額外建表。

-- 自動更新 updated_at 觸發函式
create or replace function public.jp_set_updated_at()
returns trigger
language plpgsql
as $$
begin
    new.updated_at = now();
    return new;
end;
$$;

drop trigger if exists trg_jp_shopping_items_updated_at on public.jp_shopping_items;
create trigger trg_jp_shopping_items_updated_at
before update on public.jp_shopping_items
for each row execute function public.jp_set_updated_at();

drop trigger if exists trg_jp_app_settings_updated_at on public.jp_app_settings;
create trigger trg_jp_app_settings_updated_at
before update on public.jp_app_settings
for each row execute function public.jp_set_updated_at();

-- ============================================================================
-- 角色資料表權限（新版本 Supabase 需明確 GRANT 給 authenticated / service_role）
-- ============================================================================

grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on public.jp_shopping_items to authenticated, service_role;
grant select, insert, update, delete on public.jp_app_settings to authenticated, service_role;

grant select on public.jp_outlet_products to authenticated;
grant all privileges on public.jp_outlet_products to service_role;

grant select on public.jp_outlet_price_changes to authenticated;
grant all privileges on public.jp_outlet_price_changes to service_role;
grant usage, select on sequence public.jp_outlet_price_changes_id_seq to authenticated, service_role;

-- ============================================================================
-- RLS 權限控管（全站鎖定：只有已登入使用者可存取）
-- ============================================================================

alter table public.jp_shopping_items enable row level security;
alter table public.jp_outlet_products enable row level security;
alter table public.jp_outlet_price_changes enable row level security;
alter table public.jp_app_settings enable row level security;

-- jp_shopping_items：共用項目（is_private = false）全旅伴可讀寫刪；私密項目僅建立者本人可存取
drop policy if exists "auth_all_shopping_items" on public.jp_shopping_items;
drop policy if exists "auth_select_shopping_items" on public.jp_shopping_items;
drop policy if exists "auth_insert_shopping_items" on public.jp_shopping_items;
drop policy if exists "auth_update_shopping_items" on public.jp_shopping_items;
drop policy if exists "auth_delete_shopping_items" on public.jp_shopping_items;

create policy "auth_select_shopping_items"
    on public.jp_shopping_items
    for select
    to authenticated
    using (not is_private or created_by = auth.uid());

create policy "auth_insert_shopping_items"
    on public.jp_shopping_items
    for insert
    to authenticated
    with check (created_by = auth.uid());

create policy "auth_update_shopping_items"
    on public.jp_shopping_items
    for update
    to authenticated
    using (not is_private or created_by = auth.uid())
    with check (not is_private or created_by = auth.uid());

create policy "auth_delete_shopping_items"
    on public.jp_shopping_items
    for delete
    to authenticated
    using (not is_private or created_by = auth.uid());

-- jp_app_settings：已登入旅伴可讀取與更新匯率/旅程名稱
drop policy if exists "auth_all_app_settings" on public.jp_app_settings;
create policy "auth_all_app_settings"
    on public.jp_app_settings
    for all
    to authenticated
    using (true)
    with check (true);

-- jp_outlet_products：僅限已登入者讀取（寫入由爬蟲使用 service_role key 執行）
drop policy if exists "auth_select_outlet_products" on public.jp_outlet_products;
create policy "auth_select_outlet_products"
    on public.jp_outlet_products
    for select
    to authenticated
    using (true);

-- jp_outlet_price_changes：僅限已登入者讀取
drop policy if exists "auth_select_outlet_price_changes" on public.jp_outlet_price_changes;
create policy "auth_select_outlet_price_changes"
    on public.jp_outlet_price_changes
    for select
    to authenticated
    using (true);

-- ============================================================================
-- Storage 圖床（私有 Bucket，只有已登入使用者可讀寫刪）
-- ============================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
    'jp-shopping-images',
    'jp-shopping-images',
    false,
    5242880,
    array['image/webp', 'image/jpeg', 'image/png', 'image/gif']
)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "auth_select_jp_images" on storage.objects;
create policy "auth_select_jp_images"
    on storage.objects
    for select
    to authenticated
    using (
        bucket_id = 'jp-shopping-images'
        and (name not like 'private/%' or name like ('private/' || auth.uid()::text || '/%'))
    );

drop policy if exists "auth_insert_jp_images" on storage.objects;
create policy "auth_insert_jp_images"
    on storage.objects
    for insert
    to authenticated
    with check (
        bucket_id = 'jp-shopping-images'
        and (name not like 'private/%' or name like ('private/' || auth.uid()::text || '/%'))
    );

drop policy if exists "auth_update_jp_images" on storage.objects;
create policy "auth_update_jp_images"
    on storage.objects
    for update
    to authenticated
    using (
        bucket_id = 'jp-shopping-images'
        and (name not like 'private/%' or name like ('private/' || auth.uid()::text || '/%'))
    )
    with check (
        bucket_id = 'jp-shopping-images'
        and (name not like 'private/%' or name like ('private/' || auth.uid()::text || '/%'))
    );

drop policy if exists "auth_delete_jp_images" on storage.objects;
create policy "auth_delete_jp_images"
    on storage.objects
    for delete
    to authenticated
    using (
        bucket_id = 'jp-shopping-images'
        and (name not like 'private/%' or name like ('private/' || auth.uid()::text || '/%'))
    );

-- ============================================================================
-- Realtime 即時同步（選用：讓旅伴新增/打勾時畫面自動更新）
-- ============================================================================

do $$
begin
    if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
        begin
            alter publication supabase_realtime add table public.jp_shopping_items;
        exception when duplicate_object then null;
        end;
        begin
            alter publication supabase_realtime add table public.jp_app_settings;
        exception when duplicate_object then null;
        end;
    end if;
end
$$;
