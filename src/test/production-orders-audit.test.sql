-- Auditoria da Etapa 11.1 · Ordens de Produção (planejamento, sem movimentação de estoque)
-- Executar no Supabase SQL Editor. Todos os registros de QA usam UUIDs fixos e são removidos ao final.
do $$
declare
  qa uuid := '11111111-1111-4111-8111-111111111111';
  other uuid := '22222222-2222-4222-8222-222222222222';
  cookies_sheet uuid; mini_sheet uuid; label_sheet uuid;
  sachet uuid; ribbon uuid; mystery uuid;
  o1 uuid := gen_random_uuid(); o2 uuid := gen_random_uuid(); o3 uuid := gen_random_uuid();
  p jsonb; payload jsonb; biz_revision integer;
begin
  begin
    insert into auth.users(id) values(qa),(other);
    insert into public.materials(user_id,id,name,unit,quantity,minimum,"unitCost") values
      (qa,'flour','Farinha de trigo','kg',2,0,5);
    insert into public.packaging(user_id,code,name,category,use_unit,purchase_quantity,purchase_price,stock_balance)
      values(qa,'QA-SACO','Saco kraft','Sacos kraft','unidade',50,40,5) returning id into sachet;
    insert into public.packaging(user_id,code,name,category,use_unit,purchase_quantity,purchase_price,stock_balance)
      values(qa,'QA-FITA','Fita de ráfia','Fitas e laços','m',100,15,1) returning id into ribbon;
    insert into public.packaging(user_id,code,name,category,use_unit,purchase_quantity,purchase_price,stock_balance)
      values(qa,'QA-MIST','Etiqueta sem custo','Etiquetas adesivas','unidade',100,0,50) returning id into mystery;

    insert into public.recipe_sheets(user_id,code,name,category,yield_units,ingredients)
      values(qa,'QA-RECEITA','Cookies tradicionais','Cookies',20,
        '[{"material_id":"flour","quantity":500,"unit":"g"}]') returning id into cookies_sheet;
    insert into public.recipe_sheets(user_id,code,name,category,yield_units,ingredients)
      values(qa,'QA-MINI','Mini cookies','Cookies',7,
        '[{"material_id":"flour","quantity":100,"unit":"g"}]') returning id into mini_sheet;
    insert into public.recipe_sheets(user_id,code,name,category,yield_units,ingredients)
      values(qa,'QA-LABEL','Rótulos','Acessórios',10,
        '[{"material_id":"flour","quantity":100,"unit":"g"}]') returning id into label_sheet;

    insert into public.products(user_id,id,name,"batchYield",recipe,"units_per_presentation",recipe_sheet_id) values
      (qa,'qa-cookies','Cookies',20,'[]'::jsonb,10,cookies_sheet),
      (qa,'qa-mini','Mini cookies',7,'[]'::jsonb,11,mini_sheet),
      (qa,'qa-labels','Rótulos',10,'[]'::jsonb,5,label_sheet);
    insert into public.product_packaging(user_id,product_id,packaging_id,unit,quantity) values
      (qa,'qa-cookies',sachet,'unidade',1),
      (qa,'qa-cookies',ribbon,'m',0.3),
      (qa,'qa-labels',mystery,'unidade',1);

    perform set_config('request.jwt.claim.sub',qa::text,true);
    set local role authenticated;

    -- TESTE A/B/D/E · 3 receitas de 20 = 60 cookies · 6 pacotes · 1,5 kg de farinha · 1,80 m de fita
    p := jsonb_build_object('id',o1,'operation',gen_random_uuid(),'revision',0,'action','salvar',
      'product','qa-cookies','batches',3,'planned_on',(current_date+7)::text,'responsible','Ana','notes','Fornada da semana');
    perform public.change_production_order(p);
    perform public.change_production_order(p); -- TESTE M · reenvio da mesma operação não duplica
    if (select count(*) from public.production_orders where user_id=qa and id=o1) <> 1 then raise exception '11.1 duplicou a ordem'; end if;
    if not exists(select from public.production_orders where user_id=qa and id=o1
      and number=1 and status='planejada' and batches=3 and yield_units=20
      and units_total=60 and presentation_size=10 and presentations=6 and remainder=0
      and ingredient_cost=7.5 and packaging_cost=5.07 and cost_pending=false and packaging_defined=true
      and (ingredients->0->>'total')::numeric=1.5 and (ingredients->0->>'stock_unit')='kg'
      and (ingredients->0->>'available')::numeric=2 and (ingredients->0->>'cost')::numeric=7.5
      and (select count(*) from jsonb_array_elements(packaging))=2
      and (packaging->0->>'total')::numeric=1.8 and (packaging->0->>'shortage')::numeric=0.8
      and (packaging->0->>'cost')::numeric=0.27
      and (packaging->1->>'shortage')::numeric=1 and (packaging->1->>'cost')::numeric=4.8)
    then raise exception '11.1 cálculo da ordem A/B/D/E'; end if;

    -- TESTE C · 49 unidades em apresentações de 11 = 4 completas + 5 restantes
    p := jsonb_build_object('id',o2,'operation',gen_random_uuid(),'revision',0,'action','salvar',
      'product','qa-mini','batches',7,'planned_on',(current_date+9)::text,'responsible','Ana','notes','');
    perform public.change_production_order(p);
    if not exists(select from public.production_orders where user_id=qa and id=o2
      and number=2 and units_total=49 and presentations=4 and remainder=5)
    then raise exception '11.1 sobra prevista (TESTE C)'; end if;

    -- TESTE F · saldo insuficiente é sinalizado, sem qualquer movimentação
    if not exists(select from public.production_orders where user_id=qa and id=o2
      and (ingredients->0->>'total')::numeric=0.7 and (ingredients->0->>'enough')::text='true')
    then raise exception '11.1 disponibilidade individual (TESTE F)'; end if;
    if (select quantity from public.materials where user_id=qa and id='flour') <> 2
      or exists(select from public.stock_movements where user_id=qa)
      or (select stock_balance from public.packaging where user_id=qa and id=sachet) <> 5
      or (select stock_balance from public.packaging where user_id=qa and id=ribbon) <> 1
      or exists(select from public.packaging_stock_movements where user_id=qa)
    then raise exception '11.1 movimentou estoque'; end if;
    -- Duas ordens consultadas individualmente não podem garantir estoque quando a soma passa do saldo.
    if (select sum((ingredients->0->>'total')::numeric) from public.production_orders
        where user_id=qa and status='planejada') <= 2
    then raise exception '11.1 demanda agregada'; end if;
    if exists(select from public.production_orders where user_id=qa and status in ('liberada','em_producao','concluida'))
    then raise exception '11.1 liberou execução'; end if;

    -- TESTE G · embalagem sem custo informado deixa o total pendente
    p := jsonb_build_object('id',o3,'operation',gen_random_uuid(),'revision',0,'action','salvar',
      'product','qa-labels','batches',1,'planned_on',(current_date+11)::text,'responsible','Ana','notes','');
    perform public.change_production_order(p);
    if not exists(select from public.production_orders where user_id=qa and id=o3
      and units_total=10 and presentations=2 and cost_pending=true and packaging_cost is null
      and ingredient_cost=0.5 and (packaging->0->>'cost') is null)
    then raise exception '11.1 custo pendente (TESTE G)'; end if;

    -- TESTE L · gravação concorrente não sobrescreve silenciosamente
    begin
      perform public.change_production_order(jsonb_build_object('id',o1,'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-cookies','batches',4,'planned_on',(current_date+7)::text,'responsible','Ana','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then
      if sqlerrm not like 'Ordem alterada%' then raise; end if;
    end;

    -- TESTE I · editar uma ordem planejada recalcula as necessidades
    p := jsonb_build_object('id',o1,'operation',gen_random_uuid(),'revision',1,'action','salvar',
      'product','qa-cookies','batches',5,'planned_on',(current_date+14)::text,'responsible','Ana','notes','Dobro da fornada');
    perform public.change_production_order(p);
    if not exists(select from public.production_orders where user_id=qa and id=o1
      and revision=2 and batches=5 and units_total=100 and presentations=10
      and (ingredients->0->>'total')::numeric=2.5 and (ingredients->0->>'shortage')::numeric=0.5
      and (ingredients->0->>'enough')::text='false' and (packaging->0->>'total')::numeric=3)
    then raise exception '11.1 recálculo na edição (TESTE I)'; end if;

    -- Validações do servidor
    begin
      perform public.change_production_order(jsonb_build_object('id',gen_random_uuid(),'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-inexistente','batches',1,'planned_on',(current_date+7)::text,'responsible','Ana','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then if sqlerrm not like 'Produto indisponível%' then raise; end if; end;
    begin
      perform public.change_production_order(jsonb_build_object('id',gen_random_uuid(),'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-cookies','batches',1,'planned_on',(current_date+7)::text,'responsible','','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then if sqlerrm not like '%responsável%' then raise; end if; end;

    -- TESTE J · cancelamento preserva o histórico e não movimenta estoque
    perform public.change_production_order(jsonb_build_object('id',o2,'operation',gen_random_uuid(),'revision',1,
      'action','cancelar','reason','Mudança de agenda'));
    if not exists(select from public.production_orders where user_id=qa and id=o2
      and status='cancelada' and cancellation_reason='Mudança de agenda' and cancelled_by=qa
      and revision=2 and units_total=49 and presentations=4 and remainder=5)
    then raise exception '11.1 cancelamento (TESTE J)'; end if;
    begin
      perform public.change_production_order(jsonb_build_object('id',o2,'operation',gen_random_uuid(),'revision',2,
        'action','salvar','product','qa-mini','batches',1,'planned_on',(current_date+9)::text,'responsible','Ana','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then if sqlerrm not like 'Somente ordens planejadas%' then raise; end if; end;
    if (select quantity from public.materials where user_id=qa and id='flour') <> 2
      or exists(select from public.stock_movements where user_id=qa)
    then raise exception '11.1 cancelamento movimentou estoque'; end if;

    -- TESTE K · outra conta não consulta nem altera a ordem
    perform set_config('request.jwt.claim.sub',other::text,true);
    if exists(select from public.production_orders where user_id=other and id=o1)
      or (select count(*) from public.production_orders where user_id=other) <> 0
    then raise exception '11.1 vazou ordem entre contas'; end if;
    begin
      perform public.change_production_order(jsonb_build_object('id',o1,'operation',gen_random_uuid(),'revision',2,
        'action','cancelar','reason','QA'));
      raise exception using errcode='ZX002';
    exception when raise_exception then if sqlerrm not like 'Ordem alterada%' then raise; end if; end;
    begin
      perform public.change_production_order(jsonb_build_object('id',gen_random_uuid(),'operation',gen_random_uuid(),'revision',0,
        'action','salvar','product','qa-cookies','batches',1,'planned_on',(current_date+7)::text,'responsible','Outra conta','notes',''));
      raise exception using errcode='ZX002';
    exception when raise_exception then if sqlerrm not like 'Produto indisponível%' then raise; end if; end;

    -- TESTE O · compatibilidade com o ciclo de recriação de produtos do save_business_data
    perform set_config('request.jwt.claim.sub',qa::text,true);
    payload := public.read_business_data();
    biz_revision := (payload->>'revision')::integer;
    select public.save_business_data(biz_revision, payload-'revision') into biz_revision;
    if (select count(*) from public.production_orders where user_id=qa) <> 3
      or not exists(select from public.production_orders where user_id=qa and id=o1 and product_id='qa-cookies'
        and product_name='Cookies' and status='planejada' and revision=2)
    then raise exception '11.1 ciclo de produtos afetou as ordens (TESTE O)'; end if;
    if (select quantity from public.materials where user_id=qa and id='flour') <> 2 then raise exception '11.1 ciclo alterou estoque'; end if;

    raise exception using errcode='ZX001';
  exception when sqlstate 'ZX001' then null;
  end;
end $$;

-- Limpeza dos registros de QA
delete from public.production_operations where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.production_orders where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.product_packaging where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.products where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.recipe_sheets where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.packaging where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.materials where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from public.business_revisions where user_id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
delete from auth.users where id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
select '11.1 auditoria ok' as resultado;
