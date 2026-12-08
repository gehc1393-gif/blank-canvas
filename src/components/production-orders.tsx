import Decimal from "decimal.js";
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { ArrowLeft, Ban, CalendarDays, ClipboardList, Cookie, Factory, Package, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { readComposition } from "@/lib/product-packaging.functions";
import { formatIngredientCost } from "@/lib/recipe-cost";
import { listRecipes } from "@/lib/recipe.functions";
import {
  changeProduction,
  listPlanningMaterials,
  listPlanningPackaging,
  listPlanningProducts,
  productionList,
  type PlanningPackagingRow,
  type PlanningMaterialRow,
  type PlanningProduct,
} from "@/lib/production.functions";
import {
  planProductionOrder,
  productionToday,
  type ProductionOrder,
  type ProductionRequest,
} from "@/lib/production-schema";

const input =
  "mt-1.5 w-full rounded-md border border-[#e5dcd2] bg-white px-3 py-2.5 text-sm text-[#41352f] outline-none focus:border-[#b58b69]";
const pick =
  "mt-1.5 w-full rounded-md border border-[#e5dcd2] bg-white px-3 py-2.5 text-sm text-[#41352f] outline-none focus:border-[#b58b69]";

const quantity = (value: Decimal | number | string) => new Decimal(value).toString().replace(".", ",");
const money = (value: Decimal | number | null) => formatIngredientCost(value === null ? null : String(value));

const statusLabel: Record<string, string> = {
  planejada: "Planejada",
  cancelada: "Cancelada",
  liberada: "Liberada (Etapa 11.2)",
  em_producao: "Em produção (Etapa 11.2)",
  concluida: "Concluída (Etapa 11.2)",
};

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "planejada"
      ? "border-[#d8e5d0] bg-[#f2f8ee] text-[#4f6a44]"
      : status === "cancelada"
        ? "border-[#efd9d0] bg-[#fcf1ed] text-[#96543f]"
        : "border-[#e5dcd2] bg-[#f6f1ea] text-[#786c62]";
  return (
    <span className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${tone}`}>
      {statusLabel[status] ?? status}
    </span>
  );
}

function Availability({ ok, text }: { ok: boolean; text: string }) {
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${
        ok ? "border-[#d8e5d0] bg-[#f2f8ee] text-[#4f6a44]" : "border-[#efd9d0] bg-[#fcf1ed] text-[#96543f]"
      }`}
    >
      {text}
    </span>
  );
}

function Metric({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-[#897d72]">{label}</span>
      <strong className={strong ? "text-sm text-[#4a3c33]" : "text-[#4a3c33]"}>{value}</strong>
    </div>
  );
}

const dateTime = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(value));

const showDate = (value: string) =>
  new Intl.DateTimeFormat("pt-BR", { dateStyle: "long" }).format(new Date(`${value}T00:00:00`));

type Draft = {
  id: string;
  revision: number;
  product: string;
  batches: string;
  planned_on: string;
  responsible: string;
  notes: string;
};

export function ProductionOrders({ userId }: { userId: string }) {
  const client = useQueryClient();
  const key = ["production-orders", userId];
  const listOrders = useServerFn(productionList);
  const saveOrder = useServerFn(changeProduction);
  const loadProducts = useServerFn(listPlanningProducts);
  const loadMaterials = useServerFn(listPlanningMaterials);
  const loadPackaging = useServerFn(listPlanningPackaging);
  const loadRecipes = useServerFn(listRecipes);
  const loadComposition = useServerFn(readComposition);

  const orders = useQuery({ queryKey: key, queryFn: () => listOrders(), refetchOnMount: "always" });
  const products = useQuery({
    queryKey: ["planning-products", userId],
    queryFn: () => loadProducts(),
    refetchOnMount: "always",
  });
  const materials = useQuery({
    queryKey: ["planning-materials", userId],
    queryFn: () => loadMaterials(),
    refetchOnMount: "always",
  });
  const packages = useQuery({
    queryKey: ["planning-packaging", userId],
    queryFn: () => loadPackaging(),
    refetchOnMount: "always",
  });
  const recipes = useQuery({
    queryKey: ["recipe-sheets", userId],
    queryFn: () => loadRecipes(),
    refetchOnMount: "always",
  });

  const [form, setForm] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<ProductionOrder | null>(null);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [sort, setSort] = useState("number");
  const operation = useRef({ signature: "", id: "" });

  const materialsById = useMemo(
    () => new Map(materials.data?.map((item) => [item.id, item])),
    [materials.data],
  );
  const packagingById = useMemo(
    () => new Map(packages.data?.map((item) => [item.id, item])),
    [packages.data],
  );
  const productsById = useMemo(
    () => new Map(products.data?.map((item) => [item.id, item])),
    [products.data],
  );

  // Availability is never reserved: it is an estimate over the current balance, shared by every planned order.
  const demand = useMemo(() => {
    const ingredients = new Map<string, Decimal>();
    const packaging = new Map<string, Decimal>();
    for (const order of orders.data ?? []) {
      if (order.status !== "planejada") continue;
      for (const line of order.ingredients)
        ingredients.set(line.material_id, (ingredients.get(line.material_id) ?? new Decimal(0)).plus(line.total));
      for (const line of order.packaging)
        packaging.set(line.packaging_id, (packaging.get(line.packaging_id) ?? new Decimal(0)).plus(line.total));
    }
    return { ingredients, packaging };
  }, [orders.data]);

  const compositionId = form?.product ?? "";
  const composition = useQuery({
    queryKey: ["product-packaging", userId, compositionId],
    queryFn: () => loadComposition({ data: compositionId }),
    enabled: !!compositionId,
    refetchOnMount: "always",
  });

  function recipeFor(product: PlanningProduct | undefined) {
    if (!product) return { sheet: undefined, yieldUnits: 0, ingredients: [] as { material_id: string; quantity: string; unit: string }[] };
    const sheet = product.recipe_sheet_id
      ? recipes.data?.find((item) => item.id === product.recipe_sheet_id)
      : undefined;
    if (sheet)
      return {
        sheet,
        yieldUnits: sheet.yield_units,
        ingredients: sheet.ingredients.map((item) => ({
          material_id: item.material_id,
          quantity: String(item.quantity),
          unit: item.unit,
        })),
      };
    return {
      sheet: undefined,
      yieldUnits: Number(product.batchYield),
      ingredients: product.recipe.map((item) => ({
        material_id: item.materialId,
        quantity: String(item.quantity),
        unit: materialsById.get(item.materialId)?.unit ?? "",
      })),
    };
  }

  function preview(draft: Draft) {
    const product = productsById.get(draft.product);
    if (!product) return null;
    const batches = Number(draft.batches);
    const recipe = recipeFor(product);
    if (!Number.isInteger(batches) || batches < 1 || batches > 9999) return null;
    if (!Number.isInteger(recipe.yieldUnits) || recipe.yieldUnits < 1) return null;
    const plan = planProductionOrder({
      batches,
      yieldUnits: recipe.yieldUnits,
      presentationSize: product.units_per_presentation ?? 1,
      recipeIngredients: recipe.ingredients,
      materials: materialsById as ReadonlyMap<string, PlanningMaterialRow>,
      composition: composition.data ?? [],
      packaging: packagingById as ReadonlyMap<string, PlanningPackagingRow>,
    });
    return { plan, product, sheet: recipe.sheet, batches };
  }

  function openForm(order?: ProductionOrder) {
    setSelected(null);
    setCancelOpen(false);
    setReason("");
    setMessage("");
    setForm({
      id: order?.id ?? crypto.randomUUID(),
      revision: order?.revision ?? 0,
      product: order?.product_id ?? products.data?.[0]?.id ?? "",
      batches: String(order?.batches ?? 1),
      planned_on: order?.planned_on ?? productionToday(),
      responsible: order?.responsible ?? "",
      notes: order?.notes ?? "",
    });
  }

  async function commit(draft: Draft, action: "salvar" | "cancelar", cancellation?: string) {
    if (busy) return;
    const request: ProductionRequest = {
      id: draft.id,
      operation: "",
      revision: draft.revision,
      action,
      product: draft.product,
      batches: Number(draft.batches),
      planned_on: draft.planned_on,
      responsible: draft.responsible,
      notes: draft.notes,
      ...(cancellation ? { reason: cancellation } : {}),
    };
    const signature = JSON.stringify(request);
    if (operation.current.signature !== signature)
      operation.current = { signature, id: crypto.randomUUID() };
    setBusy(true);
    setMessage("");
    try {
      await saveOrder({ data: { ...request, operation: operation.current.id } });
      await Promise.all([
        client.invalidateQueries({ queryKey: key }),
        client.invalidateQueries({ queryKey: ["planning-products", userId] }),
        client.invalidateQueries({ queryKey: ["planning-materials", userId] }),
        client.invalidateQueries({ queryKey: ["planning-packaging", userId] }),
      ]);
      setForm(null);
      setSelected(null);
      setCancelOpen(false);
      setMessage(
        action === "cancelar"
          ? "Ordem cancelada. O histórico foi preservado e nenhum estoque foi movimentado."
          : "Planejamento salvo. Nenhum estoque foi reservado ou movimentado.",
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Falha ao gravar a ordem de produção.");
    } finally {
      setBusy(false);
    }
  }

  const visible = (orders.data ?? []).filter(
    (order) =>
      (!search.trim() ||
        String(order.number).includes(search.trim()) ||
        order.product_name.toLowerCase().includes(search.trim().toLowerCase())) &&
      (!status || order.status === status) &&
      (!productFilter || order.product_id === productFilter) &&
      (!from || order.planned_on >= from) &&
      (!to || order.planned_on <= to),
  );
  const ordered = [...visible].sort((a, b) => {
    if (sort === "planned_on") return b.planned_on.localeCompare(a.planned_on) || b.number - a.number;
    if (sort === "product") return a.product_name.localeCompare(b.product_name) || b.number - a.number;
    return b.number - a.number;
  });
  const productOptions = new Map(
    (orders.data ?? []).map((order) => [order.product_id, order.product_name]),
  );
  const planned = visible.filter((order) => order.status === "planejada");
  const totals = planned.reduce(
    (sum, order) => ({
      units: sum.units.plus(order.units_total),
      presentations: sum.presentations.plus(order.presentations),
    }),
    { units: new Decimal(0), presentations: new Decimal(0) },
  );

  const loading =
    orders.isPending || products.isPending || materials.isPending || packages.isPending || recipes.isPending;
  const failed =
    orders.isError || products.isError || materials.isError || packages.isError || recipes.isError;

  return (
    <section className="space-y-5" aria-labelledby="production-orders-title">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="eyebrow">PLANEJAMENTO DA PRODUÇÃO</span>
          <h2 id="production-orders-title" className="mt-2 font-serif text-2xl font-medium text-[#4a3c33]">
            Ordens de Produção
          </h2>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-[#897d72]">
            Calcule receitas, fornadas, apresentações comerciais e a necessidade de ingredientes e embalagens
            antes de produzir. Nesta etapa nada é baixado do estoque.
          </p>
        </div>
        <Button
          className="min-h-10 bg-[#815a40] text-white hover:bg-[#69462f]"
          onClick={() => openForm()}
          disabled={!products.data?.length}
        >
          <Plus size={17} /> Nova ordem
        </Button>
      </div>

      {message && (
        <div role="status" className="rounded-lg border border-[#eee2d4] bg-[#fcf7ef] px-4 py-3 text-sm text-[#75563e]">
          {message}
        </div>
      )}
      {failed && (
        <p role="alert" className="rounded-lg border border-[#efd9d0] bg-[#fcf1ed] px-4 py-3 text-sm text-[#96543f]">
          Não foi possível carregar produtos, estoque ou ordens.{" "}
          <button
            type="button"
            className="underline font-semibold"
            onClick={() => void Promise.all([
              orders.refetch(),
              products.refetch(),
              materials.refetch(),
              packages.refetch(),
              recipes.refetch(),
            ])}
          >
            Tentar novamente
          </button>
        </p>
      )}
      {loading && !failed && (
        <p role="status" className="rounded-lg bg-white p-4 text-sm text-[#897d72]">
          Carregando produtos, estoque e ordens…
        </p>
      )}

      {!form && !selected ? (
        <>
          <div className="grid gap-3 rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4 sm:grid-cols-2 lg:grid-cols-3">
            <label className="text-xs font-medium text-[#786c62]">
              Pesquisa
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Número ou produto" className={input} />
            </label>
            <label className="text-xs font-medium text-[#786c62]">
              Situação
              <select className={pick} value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">Todas</option>
                <option value="planejada">Planejada</option>
                <option value="cancelada">Cancelada</option>
              </select>
            </label>
            <label className="text-xs font-medium text-[#786c62]">
              Produto
              <select className={pick} value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
                <option value="">Todos</option>
                {Array.from(productOptions, ([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-[#786c62]">
              Data prevista de
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className={input} />
            </label>
            <label className="text-xs font-medium text-[#786c62]">
              até
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className={input} />
            </label>
            <label className="text-xs font-medium text-[#786c62]">
              Ordenar por
              <select className={pick} value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="number">Número</option>
                <option value="planned_on">Data prevista</option>
                <option value="product">Produto</option>
              </select>
            </label>
          </div>

          {orders.data && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4">
                <span className="text-xs text-[#897d72]">Ordens planejadas</span>
                <strong className="mt-2 block text-2xl font-semibold text-[#4a3c33]">{planned.length}</strong>
              </div>
              <div className="rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4">
                <span className="text-xs text-[#897d72]">Unidades previstas</span>
                <strong className="mt-2 block text-2xl font-semibold text-[#4a3c33]">{quantity(totals.units)}</strong>
              </div>
              <div className="rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4">
                <span className="text-xs text-[#897d72]">Apresentações completas</span>
                <strong className="mt-2 block text-2xl font-semibold text-[#4a3c33]">{quantity(totals.presentations)}</strong>
              </div>
              <div className="rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4">
                <span className="text-xs text-[#897d72]">Canceladas</span>
                <strong className="mt-2 block text-2xl font-semibold text-[#4a3c33]">
                  {visible.filter((order) => order.status === "cancelada").length}
                </strong>
              </div>
            </div>
          )}

          {orders.data && (
            <div className="rounded-xl border border-[#eee7de] bg-[#f7f1e8] px-4 py-3 text-xs leading-6 text-[#786c62]">
              A disponibilidade mostrada em cada ordem é uma <strong>estimativa sobre o saldo atual</strong>. O
              planejamento não reserva estoque: se várias ordens planejadas dependem do mesmo material, some a
              demanda antes de confirmar a produção.
            </div>
          )}

          {orders.data && visible.length === 0 && (
            <div className="rounded-xl border border-[#eee7de] bg-[#fffdfa] px-5 py-12 text-center">
              <span className="mx-auto grid h-12 w-12 place-items-center rounded-2xl bg-[#f5eee5] text-[#8c684c]">
                <Factory size={23} />
              </span>
              <h3 className="mt-4 font-serif text-lg font-medium text-[#4a3c33]">
                {orders.data.length ? "Nenhuma ordem encontrada" : "Nenhuma ordem planejada ainda"}
              </h3>
              <p className="mx-auto mt-2 max-w-md text-sm leading-6 text-[#897d72]">
                {orders.data.length
                  ? "Ajuste a pesquisa ou os filtros para encontrar a ordem."
                  : "Escolha um produto com ficha técnica e informe quantas receitas você pretende fazer."}
              </p>
              {!orders.data.length && products.data?.length ? (
                <button
                  type="button"
                  onClick={() => openForm()}
                  className="mt-4 inline-flex items-center gap-2 text-sm font-semibold text-[#80583e] hover:text-[#5f3d28]"
                >
                  <Plus size={16} /> Planejar a primeira produção
                </button>
              ) : null}
            </div>
          )}

          <div className="space-y-2">
            {ordered.map((order) => (
              <article key={order.id} className="rounded-xl border border-[#eee7de] bg-[#fffdfa] p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#f6e9dd] text-[#9a6844]">
                      <Factory size={19} />
                    </span>
                    <div>
                      <h3 className="font-serif text-base font-medium text-[#4a3c33]">
                        Ordem #{order.number} · {order.product_name}
                      </h3>
                      <p className="mt-1 text-xs text-[#897d72]">
                        {order.batches} {order.batches === 1 ? "receita" : "receitas"} ·{" "}
                        {quantity(order.units_total)} unidades · {quantity(order.presentations)} apresentações
                        {order.remainder > 0 ? ` · ${quantity(order.remainder)} fora da apresentação` : ""} ·{" "}
                        <CalendarDays className="inline h-3 w-3" aria-hidden="true" /> {showDate(order.planned_on)}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={order.status} />
                    <Button variant="outline" size="sm" onClick={() => { setSelected(order); setForm(null); setMessage(""); setCancelOpen(false); }}>
                      Visualizar
                    </Button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </>
      ) : (
        <>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSelected(null);
              setForm(null);
              setCancelOpen(false);
            }}
          >
            <ArrowLeft size={16} /> Voltar à listagem
          </Button>

          {form &&
            (() => {
              const result = preview(form);
              const product = productsById.get(form.product);
              const recipe = recipeFor(product);
              const incompleteSheet = Boolean(product?.recipe_sheet_id) && !recipe.sheet?.active;
              return (
                <form
                  className="space-y-5 rounded-xl border border-[#eee7de] bg-[#fffdfa] p-5"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (!result) {
                      setMessage("Confira o produto, a quantidade de receitas e o rendimento da ficha técnica.");
                      return;
                    }
                    void commit(form, "salvar");
                  }}
                >
                  <div className="flex items-center gap-2 text-sm font-semibold text-[#4a3c33]">
                    <Factory size={18} /> {form.revision ? "Editar ordem planejada" : "Nova ordem de produção"}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-2">
                    <label className="text-xs font-medium text-[#786c62]">
                      Produto
                      <select
                        className={pick}
                        required
                        value={form.product}
                        onChange={(event) => setForm({ ...form, product: event.target.value })}
                      >
                        {!products.data?.length && <option value="">Nenhum produto cadastrado</option>}
                        {products.data?.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <div className="text-xs text-[#786c62]">
                      Ficha técnica vinculada
                      <p className="mt-1.5 rounded-md border border-[#f0e9e1] bg-[#fcfaf7] px-3 py-2.5">
                        {product?.recipe_sheet_id
                          ? recipe.sheet
                            ? `${recipe.sheet.name} · rende ${recipe.sheet.yield_units} unidades${recipe.sheet.active ? "" : " (inativa)"}`
                            : "Carregando ficha técnica…"
                          : `Sem ficha técnica · produto rende ${quantity(product?.batchYield ?? 0)} unidades por receita`}
                      </p>
                    </div>
                    <label className="text-xs font-medium text-[#786c62]">
                      Quantidade de receitas / fornadas
                      <Input
                        type="number"
                        required
                        min={1}
                        max={9999}
                        step={1}
                        value={form.batches}
                        onChange={(event) => setForm({ ...form, batches: event.target.value })}
                        className={input}
                      />
                    </label>
                    <div className="text-xs text-[#786c62]">
                      Unidade de planejamento
                      <p className="mt-1.5 rounded-md border border-[#f0e9e1] bg-[#fcfaf7] px-3 py-2.5">
                        Receita (fornada) · apresentação de {quantity(product?.units_per_presentation ?? 1)} unidades
                      </p>
                    </div>
                    <label className="text-xs font-medium text-[#786c62]">
                      Data prevista de produção
                      <Input
                        type="date"
                        required
                        value={form.planned_on}
                        onChange={(event) => setForm({ ...form, planned_on: event.target.value })}
                        className={input}
                      />
                    </label>
                    <label className="text-xs font-medium text-[#786c62]">
                      Responsável
                      <Input
                        required
                        maxLength={120}
                        value={form.responsible}
                        onChange={(event) => setForm({ ...form, responsible: event.target.value })}
                        placeholder="Quem vai produzir"
                        className={input}
                      />
                    </label>
                    <label className="text-xs font-medium text-[#786c62] sm:col-span-2">
                      Observações
                      <textarea
                        maxLength={4000}
                        rows={3}
                        value={form.notes}
                        onChange={(event) => setForm({ ...form, notes: event.target.value })}
                        className={pick}
                      />
                    </label>
                  </div>

                  {incompleteSheet && (
                    <p role="alert" className="rounded-lg border border-[#efd9d0] bg-[#fcf1ed] px-4 py-3 text-sm text-[#96543f]">
                      A ficha técnica vinculada a este produto está inativa. Reative-a ou escolha outra antes de
                      planejar.
                    </p>
                  )}
                  {!result && (
                    <p role="alert" className="rounded-lg border border-[#efd9d0] bg-[#fcf1ed] px-4 py-3 text-sm text-[#96543f]">
                      Não é possível calcular a previsão. Confira a quantidade de receitas (número inteiro entre 1 e
                      9999) e o rendimento do produto.
                    </p>
                  )}

                  {result && (
                    <>
                      <section className="space-y-2 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
                        <h3 className="text-sm font-semibold text-[#4a3c33]">Previsão</h3>
                        <Metric label="Total de unidades produzidas" value={`${quantity(result.plan.units)} unidades`} strong />
                        <Metric
                          label="Apresentações comerciais completas"
                          value={`${quantity(result.plan.presentations)} apresentações de ${quantity(result.product.units_per_presentation ?? 1)}`}
                          strong
                        />
                        <Metric
                          label="Unidades restantes fora da apresentação"
                          value={
                            result.plan.remainder.isZero()
                              ? "Nenhuma sobra prevista"
                              : `${quantity(result.plan.remainder)} unidades`
                          }
                        />
                      </section>

                      <NeedsTables plan={result.plan} demand={demand} />

                      <section className="space-y-2 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
                        <h3 className="text-sm font-semibold text-[#4a3c33]">Custos estimados</h3>
                        <Metric label="Ingredientes" value={money(result.plan.ingredientCost)} />
                        <Metric
                          label="Embalagens"
                          value={
                            result.plan.packagingCost === null
                              ? "Pendente (custo de embalagem não informado)"
                              : money(result.plan.packagingCost)
                          }
                        />
                        <Metric
                          label="Total estimado conhecido"
                          value={result.plan.totalCost === null ? "Pendente" : money(result.plan.totalCost)}
                          strong
                        />
                        <Metric
                          label="Custo por apresentação comercial"
                          value={result.plan.costPerPresentation === null ? "Pendente" : money(result.plan.costPerPresentation)}
                        />
                        <p className="text-[11px] leading-5 text-[#897d72]">
                          Inclui apenas ingredientes e embalagens cadastrados. Despesas indiretas e preços de venda
                          não são alterados por este planejamento.
                        </p>
                      </section>

                      <div className="flex flex-wrap justify-end gap-2">
                        <Button
                          type="button"
                          variant="outline"
                          onClick={() => {
                            setForm(null);
                            setMessage("");
                          }}
                        >
                          Cancelar
                        </Button>
                        <Button type="submit" disabled={busy || !result || incompleteSheet}>
                          {form.revision ? "Salvar alterações" : "Salvar planejamento"}
                        </Button>
                      </div>
                    </>
                  )}
                </form>
              );
            })()}

          {selected &&
            (() => {
              const order = (orders.data ?? []).find((item) => item.id === selected.id) ?? selected;
              return <OrderDetails
                order={order}
                materialsById={materialsById}
                packagingById={packagingById}
                demand={demand}
                busy={busy}
                cancelOpen={cancelOpen}
                reason={reason}
                setReason={setReason}
                onCancelForm={() => setCancelOpen(true)}
                onEdit={() => openForm(order)}
                onCommitCancel={() => void commit(
                  {
                    id: order.id,
                    revision: order.revision,
                    product: order.product_id,
                    batches: String(order.batches),
                    planned_on: order.planned_on,
                    responsible: order.responsible,
                    notes: order.notes,
                  },
                  "cancelar",
                  reason,
                )}
              />;
            })()}
        </>
      )}

      <p className="text-center text-[11px] text-[#a19488]">
        As ordens planejadas ficam salvas na sua conta. Baixas de estoque e produção executada serão tratadas na
        próxima etapa.
      </p>
    </section>
  );
}

type Demand = { ingredients: Map<string, Decimal>; packaging: Map<string, Decimal> };

function NeedsTables({
  plan,
  demand,
}: {
  plan: ReturnType<typeof planProductionOrder>;
  demand?: Demand;
}) {
  return (
    <>
      <section className="space-y-3 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
        <h3 className="text-sm font-semibold text-[#4a3c33]">Ingredientes necessários</h3>
        {!plan.ingredients.length && (
          <p className="text-xs text-[#897d72]">Nenhum ingrediente vinculado a este produto.</p>
        )}
        {!!plan.ingredients.length && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#eee7de] text-left text-[#897d72]">
                  <th className="py-2 pr-3 font-medium">Ingrediente</th>
                  <th className="py-2 pr-3 font-medium">Unidade</th>
                  <th className="py-2 pr-3 font-medium">Por receita</th>
                  <th className="py-2 pr-3 font-medium">Necessidade</th>
                  <th className="py-2 pr-3 font-medium">Saldo atual</th>
                  <th className="py-2 pr-3 font-medium">Diferença</th>
                  <th className="py-2 font-medium">Situação</th>
                </tr>
              </thead>
              <tbody>
                {plan.ingredients.map((line) => (
                  <tr key={line.materialId} className="border-b border-[#f4efe8]">
                    <td className="py-2 pr-3 text-[#4a3c33]">{line.name}</td>
                    <td className="py-2 pr-3 text-[#786c62]">
                      {line.incompatible ? `${line.recipeUnit} → ${line.stockUnit}` : line.stockUnit}
                    </td>
                    <td className="py-2 pr-3">{quantity(line.perRecipe)}</td>
                    <td className="py-2 pr-3">{quantity(line.total)}</td>
                    <td className="py-2 pr-3">{quantity(line.available)}</td>
                    <td className="py-2 pr-3">
                      {line.incompatible
                        ? "—"
                        : line.shortage.isZero()
                          ? `${quantity(line.available.minus(line.total))} disponível`
                          : `faltam ${quantity(line.shortage)}`}
                    </td>
                    <td className="py-2">
                      {line.incompatible ? (
                        <Availability ok={false} text="Unidade incompatível" />
                      ) : (
                        <Availability ok={line.enough} text={line.enough ? "Disponível" : "Insuficiente"} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-3 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
        <h3 className="text-sm font-semibold text-[#4a3c33]">Embalagens necessárias</h3>
        <p className="text-[11px] text-[#897d72]">
          Calculadas sobre as apresentações comerciais completas ({quantity(plan.presentations)}).
        </p>
        {!plan.packaging.length && (
          <p className="text-xs text-[#897d72]">
            Nenhuma composição de embalagens cadastrada para este produto. Cadastre em Produtos → Composição de
            Embalagens.
          </p>
        )}
        {!!plan.packaging.length && (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-[#eee7de] text-left text-[#897d72]">
                  <th className="py-2 pr-3 font-medium">Embalagem</th>
                  <th className="py-2 pr-3 font-medium">Unidade</th>
                  <th className="py-2 pr-3 font-medium">Por apresentação</th>
                  <th className="py-2 pr-3 font-medium">Necessidade</th>
                  <th className="py-2 pr-3 font-medium">Saldo atual</th>
                  <th className="py-2 pr-3 font-medium">Faltante</th>
                  <th className="py-2 pr-3 font-medium">Custo estimado</th>
                  <th className="py-2 font-medium">Situação</th>
                </tr>
              </thead>
              <tbody>
                {plan.packaging.map((line) => (
                  <tr key={line.packagingId} className="border-b border-[#f4efe8]">
                    <td className="py-2 pr-3 text-[#4a3c33]">
                      {line.code} · {line.name}
                      {!line.active && " (inativa)"}
                    </td>
                    <td className="py-2 pr-3 text-[#786c62]">{line.unit}</td>
                    <td className="py-2 pr-3">{quantity(line.perPresentation)}</td>
                    <td className="py-2 pr-3">{quantity(line.total)}</td>
                    <td className="py-2 pr-3">{quantity(line.available)}</td>
                    <td className="py-2 pr-3">
                      {line.shortage.isZero()
                        ? `${quantity(line.available.minus(line.total))} disponível`
                        : `faltam ${quantity(line.shortage)}`}
                    </td>
                    <td className="py-2 pr-3">
                      {line.cost === null ? "não informado" : money(line.cost)}
                    </td>
                    <td className="py-2">
                      <Availability ok={line.enough} text={line.enough ? "Disponível" : "Insuficiente"} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {plan.incompleteRegistration && (
          <p className="text-[11px] text-[#96543f]">
            Cadastro incompleto: {plan.incompleteReasons.join(", ")}.
          </p>
        )}
        <p className="text-[11px] leading-5 text-[#897d72]">
          Estimativa sobre o saldo atual. Nenhum ingrediente ou embalagem foi reservado ou baixado.
        </p>
      </section>

      {demand && (
        <DemandNote plan={plan} demand={demand} />
      )}
    </>
  );
}

function DemandNote({
  plan,
  demand,
}: {
  plan: ReturnType<typeof planProductionOrder>;
  demand: Demand;
}) {
  const shared = [
    ...plan.ingredients.map((line) => ({
      name: line.name,
      unit: line.stockUnit,
      total: demand.ingredients.get(line.materialId) ?? line.total,
      available: line.available,
    })),
    ...plan.packaging.map((line) => ({
      name: `${line.code} · ${line.name}`,
      unit: line.unit,
      total: demand.packaging.get(line.packagingId) ?? line.total,
      available: line.available,
    })),
  ].filter((item) => item.total.gt(item.available));
  if (!shared.length) return null;
  return (
    <div role="alert" className="rounded-lg border border-[#efd9d0] bg-[#fcf1ed] px-4 py-3 text-xs leading-6 text-[#96543f]">
      Somando todas as ordens planejadas, a demanda ultrapassa o saldo atual de:{" "}
      {shared.map((item) => `${item.name} (${quantity(item.total)} ${item.unit} necessárias × ${quantity(item.available)} em estoque)`).join("; ")}.
    </div>
  );
}

function OrderDetails({
  order,
  materialsById,
  packagingById,
  demand,
  busy,
  cancelOpen,
  reason,
  setReason,
  onCancelForm,
  onEdit,
  onCommitCancel,
}: {
  order: ProductionOrder;
  materialsById: Map<string, PlanningMaterialRow>;
  packagingById: Map<string, PlanningPackagingRow>;
  demand: Demand;
  busy: boolean;
  cancelOpen: boolean;
  reason: string;
  setReason: (value: string) => void;
  onCancelForm: () => void;
  onEdit: () => void;
  onCommitCancel: () => void;
}) {
  // Quantities confirmed in the planning are historical records; balances are read live.
  const live = planProductionOrder({
    batches: order.batches,
    yieldUnits: order.yield_units,
    presentationSize: order.presentation_size,
    recipeIngredients: order.ingredients.map((line) => ({
      material_id: line.material_id,
      quantity: String(line.per_recipe),
      unit: line.stock_unit,
    })),
    materials: materialsById as ReadonlyMap<string, PlanningMaterialRow>,
    composition: order.packaging.map((line) => ({ id: line.packaging_id, quantity: String(line.per_presentation) })),
    packaging: packagingById as ReadonlyMap<string, PlanningPackagingRow>,
  });

  return (
    <article className="space-y-5 rounded-xl border border-[#eee7de] bg-[#fffdfa] p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 place-items-center rounded-xl bg-[#f6e9dd] text-[#9a6844]">
            <Factory size={19} />
          </span>
          <div>
            <h3 className="font-serif text-lg font-medium text-[#4a3c33]">
              Ordem #{order.number} · {order.product_name}
            </h3>
            <p className="mt-1 text-xs text-[#897d72]">
              {order.recipe_name
                ? `Ficha técnica: ${order.recipe_name}`
                : "Produto sem ficha técnica vinculada"}
            </p>
          </div>
        </div>
        <StatusBadge status={order.status} />
      </div>

      <section className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-[#4a3c33]">
            <ClipboardList size={16} /> Dados
          </h4>
          <Metric label="Produto" value={order.product_name} />
          <Metric label="Ficha técnica vinculada" value={order.recipe_name ?? "—"} />
          <Metric
            label="Quantidade planejada"
            value={`${order.batches} ${order.batches === 1 ? "receita" : "receitas"} (${order.unit})`}
          />
          <Metric label="Rendimento aplicado" value={`${quantity(order.yield_units)} unidades por receita`} />
          <Metric label="Data prevista de produção" value={showDate(order.planned_on)} />
          <Metric label="Responsável" value={order.responsible} />
          <Metric label="Observações" value={order.notes || "—"} />
          <Metric label="Criada em" value={dateTime(order.created_at)} />
          <Metric label="Última alteração" value={dateTime(order.updated_at)} />
          <Metric label="Revisão" value={String(order.revision)} />
        </div>

        <div className="space-y-2 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-[#4a3c33]">
            <Cookie size={16} /> Previsão confirmada
          </h4>
          <Metric label="Unidades físicas previstas" value={`${quantity(order.units_total)} unidades`} strong />
          <Metric
            label="Apresentações comerciais completas"
            value={`${quantity(order.presentations)} de ${quantity(order.presentation_size)} unidades`}
            strong
          />
          <Metric
            label="Sobras previstas"
            value={order.remainder === 0 ? "Nenhuma" : `${quantity(order.remainder)} unidades`}
          />
          {order.cancelled_at && (
            <p className="rounded-md border border-[#efd9d0] bg-[#fcf1ed] px-3 py-2 text-xs text-[#96543f]">
              Cancelada em {dateTime(order.cancelled_at)} · {order.cancellation_reason}
            </p>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="flex items-center gap-2 text-sm font-semibold text-[#4a3c33]">
            <Package size={16} /> Necessidades frente ao estoque atual
          </h4>
          <span className="text-[11px] text-[#897d72]">
            Estimativa sem reserva de estoque · saldo consultado agora
          </span>
        </div>
        <NeedsTables plan={live} demand={demand} />
      </section>

      <section className="space-y-2 rounded-lg border border-[#f0e9e1] bg-[#fcfaf7] p-4">
        <h4 className="text-sm font-semibold text-[#4a3c33]">Custos</h4>
        <Metric label="Custo estimado de ingredientes" value={money(order.ingredient_cost)} />
        <Metric
          label="Custo estimado de embalagens"
          value={
            order.packaging_cost === null
              ? order.packaging.length
                ? "Pendente (custo de embalagem não informado)"
                : "Sem embalagem cadastrada"
              : money(order.packaging_cost)
          }
        />
        <Metric
          label="Total estimado conhecido"
          value={
            order.ingredient_cost === null || order.packaging_cost === null
              ? "Pendente"
              : money(new Decimal(order.ingredient_cost).plus(order.packaging_cost))
          }
          strong
        />
        <Metric
          label="Custo por apresentação comercial"
          value={
            order.ingredient_cost === null ||
            order.packaging_cost === null ||
            order.presentations === 0
              ? "Pendente"
              : money(
                  new Decimal(order.ingredient_cost)
                    .plus(order.packaging_cost)
                    .div(order.presentations),
                )
          }
        />
        <p className="text-[11px] leading-5 text-[#897d72]">
          Valores recalculados com as regras atuais no momento da edição. Os custos das produções já registradas
          não são alterados por este planejamento.
        </p>
      </section>

      <div className="flex flex-wrap justify-end gap-2">
        {order.status === "planejada" && (
          <>
            <Button onClick={onEdit} disabled={busy}>
              Editar ordem planejada
            </Button>
            <Button
              variant="outline"
              className="border-[#e2c8bd] text-[#96543f] hover:bg-[#fcf1ed]"
              onClick={onCancelForm}
              disabled={busy}
            >
              <Ban size={16} /> Cancelar ordem
            </Button>
          </>
        )}
      </div>

      {cancelOpen && (
        <form
          className="space-y-3 rounded-lg border border-[#e2c8bd] bg-[#fcf1ed] p-4"
          onSubmit={(event) => {
            event.preventDefault();
            onCommitCancel();
          }}
        >
          <label className="block text-xs font-medium text-[#96543f]">
            Motivo do cancelamento
            <Input
              required
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              className={input}
            />
          </label>
          <p className="text-[11px] leading-5 text-[#96543f]">
            A ordem cancelada permanece no histórico. Nenhum estoque é movimentado e nada é transformado em
            produção concluída.
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="submit" disabled={busy}>
              Confirmar cancelamento
            </Button>
          </div>
        </form>
      )}
    </article>
  );
}
