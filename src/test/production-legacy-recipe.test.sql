-- Auditoria específica da correção da Etapa 11.1B
-- Defeito corrigido: leitura de ingredientes de produtos SEM ficha técnica (receita antiga em products.recipe).
-- A estrutura JSON guarda "materialId"; a função referenciava r.material_id.
-- Executar no Supabase SQL Editor. Todos os registros usam UUIDs fixos e são removidos ao final.
do $$
declare
  qa uuid := '33333333-3333-4333-8333-333333333333';
  other uuid := '44444444-4444-4444-8444-444444444444';
  sheet_id uuid;
  box uuid;
  o_a uuid := gen_random_uuid();
  o_b uuid := gen_random_uuid();
  p jsonb;
begin
  begin
    insert into auth.users(id) values(qa),(other);

    -- Ingredientes em kg e em g para exercitar conversões.
    insert into public.materials(user_id,id,name,unit,quantity,minimum,"unitCost") values
      (qa,'qa-flour','Farinha QA','kg',2,0,5),
      (qa,'qa-butter','Manteiga QA','kg',1,0,20),
      (qa,'qa-cocoa','Cacau QA','g',500,0,0.02);

    -- Embalagem da apresentação comercial.
    insert into public.packaging(user_id,code,name,category,use_unit,purchase_quantity,purchase_price,stock_balance)
      values(qa,'QA-BOX','Caixa QA','Caixas para presente','unidade',100,10,4) returning id into box;

    -- Produto A: com ficha técnica (ingredientes em g, estoque em kg).
    insert into public.recipe_sheets(user_id,code,name,category,yield_units,ingredients)
      values(qa,'QA-FICHA','Ficha QA','Cookies',15,
        '[{"material_id":"qa-flour","quantity":400,"unit":"g"},{"material_id":"qa-butter","quantity":50,"unit":"g"}]')
      returning id into sheet_id;
    insert into public.products(user_id,id,name,"batchYield",recipe,"units_per_presentation",recipe_sheet_id)
      values(qa,'qa-sheet','Produto com ficha',15,'[]'::jsonb,10,sheet_id);
    insert into public.product_packaging(user_id,product_id,packaging_id,unit,quantity)
      values(qa,'qa-sheet',box,'unidade',1);

    -- Produto B: sem ficha técnica, receita antiga guardada em products.recipe ("materialId").
    -- Ingredientes repetidos (qa-flour aparece duas vezes) para testar a agregação (TESTE C).
    insert into public.products(user_id,id,name,"batchYield",recipe,"units_per_presentation")
      values(qa,'qa-legacy','Produto sem ficha',12,
        '[{"materialId":"qa-flour","quantity":0.3},{"materialId":"qa-cocoa","quantity":120},{"materialId":"qa-flour","quantity":0.2}]'::jsonb,
        5);

    perform set_config('request.jwt.claim.sub',qa::text,true);
    set local role authenticated;

    -- TESTE A · produto COM ficha técnica continua funcionando e converte g -> kg (TESTE D).
    p := jsonb_build_object('id',o_a,'operation',gen_random_uuid(),'revision',0,'action','salvar',
      'product','qa-sheet','batches',2,'planned_on',(current_date+7)::text,'responsible','Ana','notes','');
    perform public.change_production_order(p);
    if not exists(select from public.production_orders where user_id=qa and id=o_a
      and units_total=30 and presentations=3 and remainder=0
      and (ingredients->0->>'material_id')='qa-flour'
      and (ingredients->1->>'material_id')='qa-butter'
      and (ingredients->0->>'per_recipe')::numeric=0.4 and (ingredients->0->>'total')::numeric=0.8
      and (ingredients->0->>'recipe_unit')='g' and (ingredients->0->>'stock_unit')='kg'
      and (ingredients->0->>'enough')::text='true' and (ingredients->0->>'cost')::numeric=4
      and (ingredients->1->>'total')::numeric=0.1 and (ingredients->1->>'cost')::numeric=2
      and ingredient_cost=6 and packaging_cost=0.3 and cost_pending=false)
    then raise exception '11.1B produto com ficha técnica (TESTE A/D)'; end if;

    -- TESTE B · produto SEM ficha técnica, com receita antiga, agora grava a ordem.
    p := jsonb_build_object('id',o_b,'operation',gen_random_uuid(),'revision',0,'action','salvar',
      'product','qa-legacy','batches',3,'planned_on',(current_date+8)::text,'responsible','Ana','notes','Receita antiga');
    perform public.change_production_order(p);
    if not exists(select from public.production_orders where user_id=qa and id=o_b
      and recipe_sheet_id is null and recipe_name is null
      and units_total=36 and presentations=7 and remainder=1)
    then raise exception '11.1B produto sem ficha técnica (TESTE B)'; end if;

    -- TESTE C · ingredientes repetidos agregados em uma única linha de demanda.
    if not exists(select from public.production_orders where user_id=qa and id=o_b
      and (select count(*) from jsonb_array_elements(ingredients))=2
      and (ingredients->0->>'material_id')='qa-cocoa'
      and (ingredients->1->>'material_id')='qa-flour'
      and (ingredients->1->>'per_recipe')::numeric=0.5 and (ingredients->1->>'total')::numeric=1.5
      and (ingredients->1->>'recipe_unit')='kg' and (ingredients->1->>'stock_unit')='kg'
      and (ingredients->1->>'available')::numeric=2 and (ingredients->1->>'shortage')::numeric=0
      and (ingredients->1->>'enough')::text='true' and (ingredients->1->>'cost')::numeric=7.5
      and (ingredients->0->>'per_recipe')::numeric=120 and (ingredients->0->>'total')::numeric=360
      and (ingredients->0->>'cost')::numeric=7.2
      and ingredient_cost=14.7)
    then raise exception '11.1B agregação de ingredientes repetidos (TESTE C)'; end if;

    -- TESTE E · estoque insuficiente é sinalizado no produto com ficha (2 fornadas = 0,8 kg + 0,1 kg).
    if not exists(select from public.production_orders where user_id=qa and id=o_a
      and (ingredients->0->>'enough')::text='true')
    then raise exception '11.1B disponibilidade individual (TESTE E)'; end if;
    -- Demanda agregada das duas ordens planejadas passa do saldo de farinha (0,8 + 1,5 > 2).
    if (select sum((line->>'total')::numeric) from public.production_orders o
        cross join jsonb_array_elements(o.ingredients) line
        where o.user_id=qa and o.status='planejada' and line->>'material_id'='qa-flour') <= 2
    then raise exception '11.1B demanda agregada de farinha (TESTE E)'; end if;

    -- TESTE F · nenhum estoque foi movimentado durante o planejamento.
    if (select quantity from public.materials where user_id=qa and id='qa-flour') <> 2
      or (select quantity from public.materials where user_id=qa and id='qa-butter') <> 1
      or (select quantity from public.materials where user_id=qa and id='qa-cocoa') <> 500
      or exists(select from public.stock_movements where user_id=qa)
      or (select stock_balance from public.packaging where user_id=qa) <> 4
      or exists(select from public.packaging_stock_movements where user_id=qa)
      or exists(select from public.productions where user_id=qa)
    then raise exception '11.1B movimentou estoque durante o planejamento (TESTE F)'; end if;

    -- Idempotência e concorrência continuam válidas no caminho corrigido.
    perform public.change_production_order(p);
    if (select count(*) from public.production_orders where user_id=qa and id=o_b) <> 1 then
      raise exception '11.1B reenvio duplicou a ordem antiga';
    end if;
    begin
      perform public.change_production_order(jsonb_build_object('id',o_b,'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-legacy','batches',4,'planned_on',(current_date+8)::text,'responsible','Ana','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then
      if sqlerrm not like 'Ordem alterada%' then raise; end if;
    end;
    -- Edição recalcula a demanda do produto antigo.
    perform public.change_production_order(jsonb_build_object('id',o_b,'operation',gen_random_uuid(),'revision',1,
      'action','salvar','product','qa-legacy','batches',6,'planned_on',(current_date+9)::text,'responsible','Ana','notes','Dobro'));
    if not exists(select from public.production_orders where user_id=qa and id=o_b
      and revision=2 and units_total=72 and presentations=14 and remainder=2
      and (ingredients->1->>'total')::numeric=3 and (ingredients->1->>'shortage')::numeric=1
      and (ingredients->1->>'enough')::text='false' and ingredient_cost=29.4)
    then raise exception '11.1B recálculo do produto sem ficha técnica'; end if;

    -- Isolamento entre contas no caminho corrigido.
    perform set_config('request.jwt.claim.sub',other::text,true);
    begin
      perform public.change_production_order(jsonb_build_object('id',gen_random_uuid(),'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-legacy','batches',1,'planned_on',(current_date+8)::text,'responsible','Outra','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then
      if sqlerrm not like 'Produto indispon%' then raise; end if;
    end;
    if (select count(*) from public.production_orders where user_id=other) <> 0 then
      raise exception '11.1B vazou ordens entre contas';
    end if;

    raise exception using errcode='ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
end $$;

-- Limpeza dos registros de QA
delete from public.production_operations where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.production_orders where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.product_packaging where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.products where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.recipe_sheets where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.packaging where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.materials where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from public.business_revisions where user_id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
delete from auth.users where id in ('33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444');
select '11.1B auditoria da receita antiga ok' as resultado;
