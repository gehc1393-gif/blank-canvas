-- Etapa 11.1 · Ordens de Produção (planejamento, sem movimentação de estoque)
--
-- Reconciliação de versionamento (Etapa 11.1B):
-- a estrutura abaixo já tinha sido aplicada ao banco vivo na Etapa 11.1 sem gerar migração.
-- O conteúdo deste arquivo foi conferido contra o banco em 2026-12-10 através de
-- information_schema.columns, pg_constraint, pg_indexes, pg_class.relacl, pg_policy e pg_trigger,
-- e reproduz exatamente o estado atual, permitindo que um banco novo chegue ao mesmo estado
-- aplicando as migrações em ordem.
--
-- Este arquivo NÃO deve ser executado sobre um banco que já possui essas tabelas:
-- nenhuma tabela real é alterada, apagada ou recriada aqui. A RPC da etapa está no arquivo
-- 20261210000100_fix_production_order_legacy_recipe.sql.

create table public.production_orders (
  user_id uuid not null references auth.users(id),
  id uuid not null,
  number bigint not null,
  product_id text not null,
  product_name text not null,
  recipe_sheet_id uuid,
  recipe_name text,
  planned_on date not null,
  batches integer not null,
  unit text not null default 'receita',
  yield_units integer not null,
  units_total integer not null,
  presentation_size integer not null,
  presentations integer not null,
  remainder integer not null,
  responsible text not null,
  notes text not null default '',
  status text not null default 'planejada',
  ingredients jsonb not null default '[]'::jsonb,
  packaging jsonb not null default '[]'::jsonb,
  ingredient_cost numeric(18,6),
  packaging_cost numeric(18,6),
  cost_pending boolean not null default false,
  packaging_defined boolean not null default false,
  revision integer not null default 1,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  cancelled_by uuid,
  cancelled_at timestamptz,
  cancellation_reason text,
  primary key(user_id,id),
  constraint production_orders_number_unique unique(user_id,number),
  constraint production_orders_batches check(batches between 1 and 9999),
  constraint production_orders_yield check(yield_units between 1 and 100000),
  constraint production_orders_units check(units_total=batches*yield_units and units_total between 1 and 1000000000),
  constraint production_orders_presentation check(presentation_size between 1 and 100000),
  constraint production_orders_split check(units_total=presentations*presentation_size+remainder and remainder>=0 and remainder<presentation_size and presentations>=0),
  constraint production_orders_planned check(planned_on between date '2000-01-01' and date '2100-01-01'),
  constraint production_orders_responsible check(length(btrim(responsible)) between 1 and 120),
  constraint production_orders_notes check(length(notes)<=4000),
  constraint production_orders_status check(status in ('planejada','cancelada','liberada','em_producao','concluida')),
  constraint production_orders_cancellation check(status<>'cancelada' or (cancelled_at is not null and length(btrim(coalesce(cancellation_reason,''))) between 1 and 500))
);

-- Trilha de idempotência: registra a requisição já processada por conta e operação.
create table public.production_operations (
  user_id uuid not null,
  operation_id uuid not null,
  request jsonb not null,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(user_id,operation_id)
);

create index production_orders_planned on public.production_orders(user_id,planned_on desc,number desc);
create index production_orders_product on public.production_orders(user_id,product_id);
create index production_orders_status on public.production_orders(user_id,status);

alter table public.production_orders enable row level security;
alter table public.production_operations enable row level security;

-- Escrita exclusiva pela RPC SECURITY DEFINER (arquivo 20261210000100).
revoke all on public.production_orders,public.production_operations from public,anon,authenticated;
grant select on public.production_orders,public.production_operations to authenticated;
grant all on public.production_orders,public.production_operations to service_role;

create policy production_order_owner on public.production_orders for select to authenticated using(user_id=(select auth.uid()));
create policy production_operation_owner on public.production_operations for select to authenticated using(user_id=(select auth.uid()));

-- public.touch_business_updated_at() já existe na migração 20261115233456.
create trigger production_order_touch before update on public.production_orders
  for each row execute function public.touch_business_updated_at();
