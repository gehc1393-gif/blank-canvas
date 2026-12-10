-- Etapa 11.1B · Correção do caminho de receita antiga em public.change_production_order
--
-- Defeito corrigido:
--   O bloco que lê ingredientes de produto SEM ficha técnica declarou o recordset como
--     from jsonb_to_recordset(prod.recipe) as r("materialId" text, quantity numeric)
--   mas a consulta referenciava r.material_id (SELECT, JOIN, GROUP BY e ORDER BY).
--   Como jsonb_to_recordset cria a coluna com o nome declarado, toda ordem de produção de um
--   produto com receita antiga falhava com:
--     ERROR 42703: column r.material_id does not exist
--     HINT: Perhaps you meant to reference the column "r.materialId".
--   Os auditorias anteriores da Etapa 11.1 só exercitaram produtos vinculados a ficha técnica,
--   por isso o defeito não apareceu.
--
-- Correção: a leitura passa a usar r."materialId" em JOIN, GROUP BY e ORDER BY e publica o
-- valor com o alias material_id, mantendo o corpo do loop e todas as regras de cálculo,
-- autenticação, isolamento por user_id, locks, revisão otimista e idempotência.
--
-- Esta é a única versão da função sob versionamento (a variante aplicada durante a Etapa 11.1
-- ficou apenas no banco vivo e é substituída por esta definição). Regressão correspondente:
-- src/test/production-legacy-recipe.test.sql.

create or replace function public.change_production_order(p jsonb)
 returns void
 language plpgsql
 security definer
 set search_path to ''
as $$
declare
  owner_id uuid := auth.uid();
  order_id uuid := nullif(p->>'id','')::uuid;
  operation uuid := nullif(p->>'operation','')::uuid;
  action text := p->>'action';
  previous jsonb;
  old public.production_orders%rowtype;
  prod record;
  sheet_id uuid;
  sheet_name text;
  sheet_yield integer;
  sheet_ingredients jsonb;
  sheet_active boolean;
  mat record;
  pkg record;
  lines jsonb := '[]'::jsonb;
  pkg_lines jsonb := '[]'::jsonb;
  factor numeric;
  recipe_batches integer;
  planned_date date;
  order_owner text;
  order_notes text;
  recipe_yield integer;
  presentation integer;
  units numeric;
  packs numeric;
  leftover numeric;
  need numeric;
  unit_cost numeric;
  ingredient_total numeric := 0;
  packaging_total numeric := 0;
  pending boolean := false;
  defined boolean := false;
  today date := (now() at time zone 'America/Sao_Paulo')::date;
begin
  if owner_id is null then raise exception 'Sessão necessária.'; end if;
  if order_id is null or operation is null then raise exception 'Identificadores da ordem inválidos.'; end if;
  if jsonb_typeof(p->'revision') is distinct from 'number' then
    raise exception 'Confira a revisão da ordem.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('production:'||owner_id::text,0));
  select request into previous from public.production_operations where user_id=owner_id and operation_id=operation;
  if found then
    if previous is distinct from p then raise exception 'Identificador já utilizado em outra operação.'; end if;
    return;
  end if;
  select * into old from public.production_orders where user_id=owner_id and id=order_id for update;
  if coalesce(old.revision,0) is distinct from coalesce((p->>'revision')::integer,0) then
    raise exception 'Ordem alterada em outra sessão. Reabra a ordem.';
  end if;
  if action = 'cancelar' then
    if old.id is null or old.status <> 'planejada' or coalesce(length(btrim(p->>'reason')),0) not between 1 and 500 then
      raise exception 'Somente ordens planejadas podem ser canceladas. Informe o motivo.';
    end if;
    update public.production_orders
       set status='cancelada', cancelled_by=owner_id, cancelled_at=now(), cancellation_reason=btrim(p->>'reason'),
           revision=production_orders.revision+1, updated_at=now()
     where user_id=owner_id and id=order_id;
    insert into public.production_operations(user_id,operation_id,request) values(owner_id,operation,p);
    return;
  end if;
  if action is null or action <> 'salvar' then raise exception 'Operação inválida.'; end if;
  if old.id is not null and old.status <> 'planejada' then raise exception 'Somente ordens planejadas podem ser editadas.'; end if;
  if jsonb_typeof(p->'batches') is distinct from 'number' then
    raise exception 'Confira a quantidade de receitas da ordem.';
  end if;
  recipe_batches := (p->>'batches')::integer;
  if recipe_batches is null or recipe_batches not between 1 and 9999 then raise exception 'Informe a quantidade de receitas ou fornadas (entre 1 e 9999).'; end if;
  planned_date := nullif(p->>'planned_on','')::date;
  if planned_date is null or planned_date < today - 90 or planned_date > today + 3650 then raise exception 'Confira a data prevista de produção.'; end if;
  order_owner := nullif(btrim(coalesce(p->>'responsible','')),'');
  if order_owner is null then raise exception 'Informe o responsável pela ordem.'; end if;
  order_notes := coalesce(p->>'notes','');
  if length(order_notes) > 4000 then raise exception 'As observações ultrapassam o limite permitido.'; end if;

  select id, name, "batchYield", recipe, recipe_sheet_id, units_per_presentation
    into prod
  from public.products where user_id=owner_id and id = nullif(p->>'product','')
  for share;
  if not found then raise exception 'Produto indisponível.'; end if;

  if prod.recipe_sheet_id is not null then
    select id, name, yield_units, active, ingredients
      into sheet_id, sheet_name, sheet_yield, sheet_active, sheet_ingredients
    from public.recipe_sheets where user_id=owner_id and id=prod.recipe_sheet_id for share;
    if sheet_id is null then raise exception 'A ficha técnica vinculada não está disponível.'; end if;
    if not sheet_active and (old.id is null or old.recipe_sheet_id is distinct from prod.recipe_sheet_id) then
      raise exception 'A ficha técnica vinculada está inativa.';
    end if;
    recipe_yield := sheet_yield;
  else
    if prod."batchYield" is null or prod."batchYield" <= 0 or prod."batchYield" <> trunc(prod."batchYield") or prod."batchYield" > 100000 then
      raise exception 'O rendimento do produto precisa ser um número inteiro entre 1 e 100000. Vincule uma ficha técnica.';
    end if;
    recipe_yield := prod."batchYield"::integer;
  end if;

  presentation := coalesce(prod.units_per_presentation, 1);
  if presentation < 1 or presentation > 100000 then raise exception 'A apresentação comercial do produto é inválida.'; end if;
  units := recipe_batches * recipe_yield;
  if units > 1000000000 then raise exception 'A produção planejada ultrapassa o limite suportado.'; end if;
  packs := floor(units / presentation);
  leftover := units - packs * presentation;

  if sheet_id is not null then
    if jsonb_typeof(sheet_ingredients) is distinct from 'array' or jsonb_array_length(sheet_ingredients) not between 1 and 200 then
      raise exception 'A ficha técnica precisa de ingredientes cadastrados.';
    end if;
    for mat in
      select x.material_id, sum(x.quantity) as quantity, x.unit as recipe_unit,
             m.id as found_id, m.name, m.unit as stock_unit, m.quantity as stock, m."unitCost" as unit_cost
      from jsonb_to_recordset(sheet_ingredients) as x(material_id text, quantity numeric, unit text)
      left join public.materials m on m.user_id=owner_id and m.id=x.material_id
      group by x.material_id, x.unit, m.id, m.name, m.unit, m.quantity, m."unitCost"
      order by m.name nulls first, x.material_id
    loop
      if mat.found_id is null then raise exception 'Ingrediente da ficha técnica indisponível no estoque.'; end if;
      if mat.quantity is null or mat.quantity <= 0 or mat.quantity > 99999999 then
        raise exception 'Confira a quantidade de cada ingrediente da ficha técnica.';
      end if;
      factor := case when mat.recipe_unit = mat.stock_unit then 1
                     when (mat.recipe_unit, mat.stock_unit) in (('g','kg'),('ml','L')) then 0.001
                     when (mat.recipe_unit, mat.stock_unit) in (('kg','g'),('L','ml')) then 1000 end;
      if factor is null then raise exception 'Unidade da ficha técnica incompatível com o estoque.'; end if;
      need := round(mat.quantity * factor * recipe_batches, 6);
      ingredient_total := ingredient_total + round(mat.quantity * factor * coalesce(mat.unit_cost,0) * recipe_batches, 6);
      lines := lines || jsonb_build_array(jsonb_build_object(
        'material_id', mat.material_id, 'name', mat.name,
        'recipe_unit', mat.recipe_unit, 'stock_unit', mat.stock_unit,
        'per_recipe', round(mat.quantity * factor, 6), 'total', need,
        'available', mat.stock, 'shortage', round(greatest(0, need - mat.stock), 6),
        'enough', need <= mat.stock,
        'cost', round(mat.quantity * factor * coalesce(mat.unit_cost,0) * recipe_batches, 6)));
    end loop;
  else
    if jsonb_typeof(prod.recipe) is distinct from 'array' or jsonb_array_length(prod.recipe) not between 1 and 200 then
      raise exception 'O produto precisa de uma receita cadastrada.';
    end if;
    for mat in
      select r."materialId" as material_id, sum(r.quantity) as quantity, m.id as found_id, m.name,
             m.unit as stock_unit, m.quantity as stock, m."unitCost" as unit_cost
      from jsonb_to_recordset(prod.recipe) as r("materialId" text, quantity numeric)
      left join public.materials m on m.user_id=owner_id and m.id=r."materialId"
      group by r."materialId", m.id, m.name, m.unit, m.quantity, m."unitCost"
      order by m.name nulls first, r."materialId"
    loop
      if mat.found_id is null then raise exception 'Ingrediente do produto indisponível no estoque.'; end if;
      if mat.quantity is null or mat.quantity <= 0 or mat.quantity > 99999999 then
        raise exception 'Confira a quantidade de cada ingrediente do produto.';
      end if;
      need := round(mat.quantity * recipe_batches, 6);
      ingredient_total := ingredient_total + round(mat.quantity * coalesce(mat.unit_cost,0) * recipe_batches, 6);
      lines := lines || jsonb_build_array(jsonb_build_object(
        'material_id', mat.material_id, 'name', mat.name,
        'recipe_unit', mat.stock_unit, 'stock_unit', mat.stock_unit,
        'per_recipe', round(mat.quantity, 6), 'total', need,
        'available', mat.stock, 'shortage', round(greatest(0, need - mat.stock), 6),
        'enough', need <= mat.stock,
        'cost', round(mat.quantity * coalesce(mat.unit_cost,0) * recipe_batches, 6)));
    end loop;
  end if;

  select exists(select 1 from public.product_packaging where user_id=owner_id and product_id=prod.id) into defined;
  for pkg in
    select c.packaging_id, c.quantity, p2.name, p2.code, p2.use_unit, p2.active,
           p2.stock_balance, p2.purchase_price, p2.purchase_quantity
    from public.product_packaging c
    join public.packaging p2 on p2.user_id=c.user_id and p2.id=c.packaging_id
    where c.user_id=owner_id and c.product_id=prod.id
    order by p2.code, p2.name
  loop
    if pkg.packaging_id is null or pkg.quantity is null or pkg.quantity <= 0 then raise exception 'Composição de embalagens inválida.'; end if;
    need := round(pkg.quantity * packs, 6);
    unit_cost := case when pkg.purchase_price > 0 and pkg.purchase_quantity > 0
                      then pkg.purchase_price / pkg.purchase_quantity else null end;
    pkg_lines := pkg_lines || jsonb_build_array(jsonb_build_object(
      'packaging_id', pkg.packaging_id, 'code', pkg.code, 'name', pkg.name,
      'unit', pkg.use_unit, 'active', pkg.active,
      'per_presentation', round(pkg.quantity, 4), 'total', need,
      'available', pkg.stock_balance, 'shortage', round(greatest(0, need - pkg.stock_balance), 6),
      'enough', need <= pkg.stock_balance,
      'unit_cost', case when unit_cost is null then null else round(unit_cost, 6) end,
      'cost', case when unit_cost is null then null else round(unit_cost * need, 6) end));
    if unit_cost is null then
      if need > 0 then pending := true; end if;
    else
      packaging_total := packaging_total + round(unit_cost * need, 6);
    end if;
  end loop;

  if old.id is null then
    insert into public.production_orders(
      user_id,id,number,product_id,product_name,recipe_sheet_id,recipe_name,planned_on,batches,unit,
      yield_units,units_total,presentation_size,presentations,remainder,responsible,notes,
      ingredients,packaging,ingredient_cost,packaging_cost,cost_pending,packaging_defined,created_by)
    values(owner_id,order_id,(select coalesce(max(number),0)+1 from public.production_orders where user_id=owner_id),
      prod.id,prod.name,sheet_id,sheet_name,planned_date,recipe_batches,'receita',recipe_yield,units::integer,presentation,
      packs::integer,leftover::integer,order_owner,order_notes,lines,pkg_lines,ingredient_total,
      case when pending then null else packaging_total end,pending,defined,owner_id);
  else
    update public.production_orders set
      product_id=prod.id, product_name=prod.name, recipe_sheet_id=sheet_id, recipe_name=sheet_name,
      planned_on=planned_date, batches=recipe_batches, unit='receita', yield_units=recipe_yield,
      units_total=units::integer, presentation_size=presentation, presentations=packs::integer, remainder=leftover::integer,
      responsible=order_owner, notes=order_notes, ingredients=lines, packaging=pkg_lines,
      ingredient_cost=ingredient_total,
      packaging_cost=case when pending then null else packaging_total end,
      cost_pending=pending, packaging_defined=defined,
      revision=production_orders.revision+1, updated_at=now()
    where user_id=owner_id and id=order_id;
  end if;
  insert into public.production_operations(user_id,operation_id,request) values(owner_id,operation,p);
end $$;

-- Permissões mínimas da RPC.
revoke all on function public.change_production_order(jsonb) from public,anon;
grant execute on function public.change_production_order(jsonb) to authenticated;
