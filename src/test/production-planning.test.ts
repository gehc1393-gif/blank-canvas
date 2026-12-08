import Decimal from "decimal.js";
import { describe, expect, it } from "vitest";
import {
  planProductionOrder,
  planProductionQuantity,
  productionRequestSchema,
  type PlanningMaterial,
  type PlanningPackaging,
} from "@/lib/production-schema";

const flour = (quantity: string, unitCost = "5"): PlanningMaterial => ({
  id: "flour",
  name: "Farinha de trigo",
  unit: "kg",
  quantity,
  unitCost,
});

const ribbon = (overrides: Partial<PlanningPackaging> = {}): PlanningPackaging => ({
  id: "ribbon",
  code: "QA-FITA",
  name: "Fita de ráfia",
  use_unit: "m",
  active: true,
  stock_balance: "10",
  purchase_price: "15",
  purchase_quantity: "100",
  ...overrides,
});

const context = (input: {
  batches: number;
  yieldUnits?: number;
  presentationSize?: number;
  materials?: PlanningMaterial[];
  packaging?: PlanningPackaging[];
  composition?: { id: string; quantity: string }[];
}) =>
  planProductionOrder({
    batches: input.batches,
    yieldUnits: input.yieldUnits ?? 20,
    presentationSize: input.presentationSize ?? 10,
    recipeIngredients: [{ material_id: "flour", quantity: "500", unit: "g" }],
    materials: new Map((input.materials ?? [flour("10")]).map((item) => [item.id, item])),
    composition: input.composition ?? [],
    packaging: new Map((input.packaging ?? []).map((item) => [item.id, item])),
  });

describe("Etapa 11.1 · quantidade a produzir", () => {
  it("TESTE A · 3 receitas de 20 cookies resultam em 60 cookies", () => {
    const forecast = planProductionQuantity(3, 20, 10);
    expect(forecast.units.toString()).toBe("60");
  });

  it("TESTE B · 60 cookies em pacotes de 10 fecham 6 apresentações", () => {
    const forecast = planProductionQuantity(3, 20, 10);
    expect(forecast.presentations.toString()).toBe("6");
    expect(forecast.remainder.toString()).toBe("0");
  });

  it("TESTE C · 49 cookies em pacotes de 11 fecham 4 pacotes e sobram 5", () => {
    const forecast = planProductionQuantity(7, 7, 11);
    expect(forecast.units.toString()).toBe("49");
    expect(forecast.presentations.toString()).toBe("4");
    expect(forecast.remainder.toString()).toBe("5");
  });

  it("TESTE C (variação) · a produção nunca é arredondada para a apresentação", () => {
    const plan = context({ batches: 1, yieldUnits: 49, presentationSize: 11 });
    expect(plan.units.toString()).toBe("49");
    expect(plan.presentations.toString()).toBe("4");
    expect(plan.remainder.toString()).toBe("5");
  });
});

describe("Etapa 11.1 · necessidade de ingredientes", () => {
  it("TESTE D · 500 g por receita × 3 receitas = 1,5 kg", () => {
    const plan = context({ batches: 3 });
    const [line] = plan.ingredients;
    expect(line.stockUnit).toBe("kg");
    expect(line.perRecipe.toString()).toBe("0.5");
    expect(line.total.toString()).toBe("1.5");
    expect(line.available.toString()).toBe("10");
    expect(line.shortage.toString()).toBe("0");
    expect(line.enough).toBe(true);
  });

  it("TESTE D (variação) · kg na ficha e kg no estoque não mudam de unidade", () => {
    const plan = planProductionOrder({
      batches: 2,
      yieldUnits: 20,
      presentationSize: 10,
      recipeIngredients: [{ material_id: "flour", quantity: "0.5", unit: "kg" }],
      materials: new Map([flour("10")]),
      composition: [],
      packaging: new Map(),
    });
    expect(plan.ingredients[0].total.toString()).toBe("1");
  });

  it("TESTE F · saldo insuficiente é sinalizado sem gerar movimentação", () => {
    const materials = [flour("1")];
    const plan = context({ batches: 3, materials });
    const [line] = plan.ingredients;
    expect(line.enough).toBe(false);
    expect(line.shortage.toString()).toBe("0.5");
    expect(plan.missingIngredients).toHaveLength(1);
    // The consulted balance is untouched: planning never writes to stock.
    expect(materials[0].quantity).toBe("1");
  });

  it("agrupa o mesmo ingrediente e mantém a demanda total", () => {
    const plan = planProductionOrder({
      batches: 2,
      yieldUnits: 20,
      presentationSize: 10,
      recipeIngredients: [
        { material_id: "flour", quantity: "300", unit: "g" },
        { material_id: "flour", quantity: "200", unit: "g" },
      ],
      materials: new Map([flour("10")]),
      composition: [],
      packaging: new Map(),
    });
    expect(plan.ingredients).toHaveLength(1);
    expect(plan.ingredients[0].total.toString()).toBe("1");
  });

  it("marca unidade incompatível em vez de assumir conversão", () => {
    const plan = planProductionOrder({
      batches: 1,
      yieldUnits: 20,
      presentationSize: 10,
      recipeIngredients: [{ material_id: "flour", quantity: "2", unit: "unidade" }],
      materials: new Map([flour("10")]),
      composition: [],
      packaging: new Map(),
    });
    expect(plan.ingredients[0].incompatible).toBe(true);
    expect(plan.ingredients[0].cost).toBeNull();
    expect(plan.ingredientCost).toBeNull();
    expect(plan.incompleteReasons).toContain("Unidade de ingrediente");
  });
});

describe("Etapa 11.1 · necessidade de embalagens", () => {
  it("TESTE E · 6 apresentações × 0,30 m de fita = 1,80 m", () => {
    const plan = context({
      batches: 3,
      packaging: [ribbon()],
      composition: [{ id: "ribbon", quantity: "0.3" }],
    });
    expect(plan.presentations.toString()).toBe("6");
    expect(plan.packaging[0].total.toString()).toBe("1.8");
    expect(plan.packaging[0].available.toString()).toBe("10");
    expect(plan.packaging[0].shortage.toString()).toBe("0");
  });

  it("sinaliza embalagem faltante sem descontar o saldo", () => {
    const packaging = [ribbon({ stock_balance: "1" })];
    const plan = context({ batches: 3, packaging, composition: [{ id: "ribbon", quantity: "0.3" }] });
    expect(plan.packaging[0].shortage.toString()).toBe("0.8");
    expect(plan.missingPackaging).toHaveLength(1);
    expect(packaging[0].stock_balance).toBe("1");
  });

  it("TESTE G · custo de embalagem não informado deixa o total pendente", () => {
    const plan = context({
      batches: 3,
      packaging: [ribbon({ purchase_price: "0" })],
      composition: [
        { id: "ribbon", quantity: "0.3" },
        { id: "sachet", quantity: "1" },
      ],
    });
    expect(plan.packaging[0].unitCost).toBeNull();
    expect(plan.packaging[0].cost).toBeNull();
    expect(plan.packagingCost).toBeNull();
    expect(plan.totalCost).toBeNull();
    expect(plan.costPerPresentation).toBeNull();
    expect(plan.incompleteReasons).toContain("Custo de embalagem");
  });

  it("composição vazia é cadastro incompleto, custo zero assumido apenas para embalagens", () => {
    const plan = context({ batches: 3 });
    expect(plan.packaging).toHaveLength(0);
    expect(plan.incompleteReasons).toContain("Embalagens");
    // Ingredient cost is still known: 3 × 0,5 kg × R$ 5.
    expect(plan.ingredientCost?.toString()).toBe("7.5");
    expect(plan.totalCost?.toString()).toBe("7.5");
  });

  it("TESTE E/G combinados · custo por apresentação comercial", () => {
    const plan = context({
      batches: 3,
      packaging: [
        ribbon(),
        {
          id: "sachet",
          code: "QA-SACO",
          name: "Saco kraft",
          use_unit: "unidade",
          active: true,
          stock_balance: "50",
          purchase_price: "40",
          purchase_quantity: "50",
        },
      ],
      composition: [
        { id: "ribbon", quantity: "0.3" },
        { id: "sachet", quantity: "1" },
      ],
    });
    // Embalagens: 1,8 m × 0,15 + 6 un × 0,80 = 0,27 + 4,80 = 5,07
    expect(plan.packagingCost?.toString()).toBe("5.07");
    // Ingredientes 7,50 + embalagens 5,07 = 12,57 para 6 pacotes
    expect(plan.totalCost?.toString()).toBe("12.57");
    expect(plan.costPerPresentation?.toString()).toBe("2.095");
  });
});

describe("Etapa 11.1 · requisição da ordem", () => {
  const base = {
    id: "2f7c1c0a-6c6f-4a3a-9b0f-6b9d6c1a2e3d",
    operation: "9c1a2e3d-2f7c-4a3a-9b0f-6b9d6c1a2e3d",
    revision: 0,
    action: "salvar" as const,
    product: "1732000000000-ab12cd",
    batches: 3,
    planned_on: "2026-12-20",
    responsible: "Ana",
    notes: "",
  };

  it("aceita o planejamento básico", () => {
    expect(productionRequestSchema.parse(base).batches).toBe(3);
  });

  it("rejeita quantidades não inteiras de receitas", () => {
    expect(() => productionRequestSchema.parse({ ...base, batches: 2.5 })).toThrow();
  });

  it("rejeita responsável vazio e datas fora do padrão", () => {
    expect(() => productionRequestSchema.parse({ ...base, responsible: "   " })).toThrow();
    expect(() => productionRequestSchema.parse({ ...base, planned_on: "20/12/2026" })).toThrow();
  });

  it("mantém as situações previstas para esta etapa", () => {
    expect(productionRequestSchema.shape.action.options).toEqual(["salvar", "cancelar"]);
  });
});

describe("Etapa 11.1 · o planejamento não altera valores consultados", () => {
  it("TESTE N (lógica pura) · Decimal compartilhado não é mutado", () => {
    const material = flour("10");
    const pack = ribbon();
    const first = context({ batches: 3, materials: [material], packaging: [pack], composition: [{ id: "ribbon", quantity: "0.3" }] });
    const second = context({ batches: 3, materials: [material], packaging: [pack], composition: [{ id: "ribbon", quantity: "0.3" }] });
    expect(first.ingredients[0].total.toString()).toBe(second.ingredients[0].total.toString());
    expect(first.packaging[0].total.toString()).toBe(second.packaging[0].total.toString());
    expect(material.quantity).toBe("10");
    expect(pack.stock_balance).toBe("10");
    expect(new Decimal(0)).not.toBe(first.ingredientCost);
  });
});
