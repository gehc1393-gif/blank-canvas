import Decimal from "decimal.js";
import { z } from "zod";
import { calculateIngredientCost } from "./recipe-cost";
import { ingredientUnitShift } from "./recipe-schema";
import { packagingCost } from "./packaging-schema";

// Keep the same precision contract used by the approved cost helpers.
const Qty = Decimal.clone({ precision: 60, rounding: Decimal.ROUND_HALF_UP });

export const productionStatuses = ["planejada", "cancelada"] as const;
// Reserved for Etapa 11.2. They are stored by the database but never offered here.
export const reservedProductionStatuses = ["liberada", "em_producao", "concluida"] as const;

export const productionRequestSchema = z.object({
  id: z.string().uuid(),
  operation: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  action: z.enum(["salvar", "cancelar"]),
  product: z.string().min(1).max(100),
  batches: z.number().int().min(1).max(9999),
  planned_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  responsible: z.string().trim().min(1).max(120),
  notes: z.string().max(4000),
  reason: z.string().trim().max(500).optional(),
});
export type ProductionRequest = z.infer<typeof productionRequestSchema>;

export type IngredientSnapshot = {
  material_id: string;
  name: string;
  recipe_unit: string;
  stock_unit: string;
  per_recipe: number;
  total: number;
  available: number;
  shortage: number;
  enough: boolean;
  cost: number;
};

export type PackagingSnapshot = {
  packaging_id: string;
  code: string;
  name: string;
  unit: string;
  active: boolean;
  per_presentation: number;
  total: number;
  available: number;
  shortage: number;
  enough: boolean;
  unit_cost: number | null;
  cost: number | null;
};

export type ProductionOrder = {
  id: string;
  number: number;
  product_id: string;
  product_name: string;
  recipe_sheet_id: string | null;
  recipe_name: string | null;
  planned_on: string;
  batches: number;
  unit: string;
  yield_units: number;
  units_total: number;
  presentation_size: number;
  presentations: number;
  remainder: number;
  responsible: string;
  notes: string;
  status: string;
  ingredients: IngredientSnapshot[];
  packaging: PackagingSnapshot[];
  ingredient_cost: number | null;
  packaging_cost: number | null;
  cost_pending: boolean;
  packaging_defined: boolean;
  revision: number;
  created_by: string;
  created_at: string;
  updated_at: string;
  cancelled_by: string | null;
  cancelled_at: string | null;
  cancellation_reason: string | null;
};

export type PlanningMaterial = {
  id: string;
  name: string;
  unit: string;
  quantity: string;
  unitCost: string;
};

export type PlanningPackaging = {
  id: string;
  code: string;
  name: string;
  use_unit: string;
  active: boolean;
  stock_balance: string;
  purchase_price: string;
  purchase_quantity: string;
};

export type PlanningRecipeIngredient = {
  material_id: string;
  quantity: string;
  unit: string;
};

/** Splits physical units into full commercial presentations without ever rounding the production itself. */
export function planProductionQuantity(
  batches: number,
  yieldUnits: number,
  presentationSize: number,
) {
  const units = new Qty(batches).times(yieldUnits);
  const presentations = units.divToInt(presentationSize);
  return {
    units,
    presentations,
    remainder: units.minus(presentations.times(presentationSize)),
  };
}

function aggregateIngredients(items: PlanningRecipeIngredient[]) {
  const byMaterial = new Map<string, PlanningRecipeIngredient>();
  for (const item of items) {
    const current = byMaterial.get(item.material_id);
    byMaterial.set(
      item.material_id,
      current
        ? { ...current, quantity: new Qty(current.quantity).plus(item.quantity).toString() }
        : { ...item },
    );
  }
  return [...byMaterial.values()];
}

export type PlannedIngredient = {
  materialId: string;
  name: string;
  recipeUnit: string;
  stockUnit: string;
  perRecipe: Decimal;
  total: Decimal;
  available: Decimal;
  shortage: Decimal;
  enough: boolean;
  cost: Decimal | null;
  incompatible: boolean;
};

export type PlannedPackaging = {
  packagingId: string;
  code: string;
  name: string;
  unit: string;
  active: boolean;
  perPresentation: Decimal;
  total: Decimal;
  available: Decimal;
  shortage: Decimal;
  enough: boolean;
  unitCost: Decimal | null;
  cost: Decimal | null;
};

export type ProductionPlan = {
  units: Decimal;
  presentations: Decimal;
  remainder: Decimal;
  ingredients: PlannedIngredient[];
  packaging: PlannedPackaging[];
  ingredientCost: Decimal | null;
  packagingCost: Decimal | null;
  totalCost: Decimal | null;
  costPerPresentation: Decimal | null;
  missingIngredients: PlannedIngredient[];
  missingPackaging: PlannedPackaging[];
  incompleteRegistration: boolean;
  incompleteReasons: string[];
};

export function planProductionOrder(input: {
  batches: number;
  yieldUnits: number;
  presentationSize: number;
  recipeIngredients: PlanningRecipeIngredient[];
  materials: ReadonlyMap<string, PlanningMaterial>;
  composition: { id: string; quantity: string | number }[];
  packaging: ReadonlyMap<string, PlanningPackaging>;
}): ProductionPlan {
  const forecast = planProductionQuantity(
    input.batches,
    input.yieldUnits,
    input.presentationSize,
  );

  const ingredients: PlannedIngredient[] = aggregateIngredients(input.recipeIngredients).map(
    (item) => {
      const material = input.materials.get(item.material_id);
      const shift = material ? ingredientUnitShift(item.unit, material.unit) : undefined;
      const perRecipe =
        shift === undefined
          ? new Qty(0)
          : new Qty(item.quantity).times(new Qty(10).pow(shift));
      const total = perRecipe.times(input.batches);
      const available = material ? new Qty(material.quantity) : new Qty(0);
      return {
        materialId: item.material_id,
        name: material?.name ?? "Ingrediente indisponível",
        recipeUnit: item.unit,
        stockUnit: material?.unit ?? "—",
        perRecipe,
        total,
        available,
        shortage: Decimal.max(new Qty(0), total.minus(available)),
        enough: material !== undefined && total.lte(available),
        cost:
          shift === undefined || !material
            ? null
            : calculateIngredientCost(item.quantity, item.unit, material)?.times(input.batches) ??
              null,
        incompatible: shift === undefined,
      };
    },
  );

  const packaging: PlannedPackaging[] = input.composition.map((item) => {
    const row = input.packaging.get(item.id);
    const perPresentation = new Qty(item.quantity);
    const total = perPresentation.times(forecast.presentations);
    const available = row ? new Qty(row.stock_balance) : new Qty(0);
    const unitCost = row
      ? packagingCost(
          Number(row.purchase_price),
          Number(row.purchase_quantity),
          1,
        )
      : null;
    return {
      packagingId: item.id,
      code: row?.code ?? "—",
      name: row?.name ?? "Embalagem indisponível",
      unit: row?.use_unit ?? "—",
      active: row?.active ?? false,
      perPresentation,
      total,
      available,
      shortage: Decimal.max(new Qty(0), total.minus(available)),
      enough: row !== undefined && total.lte(available),
      unitCost,
      cost: unitCost === null ? null : unitCost.times(total),
    };
  });

  const ingredientCost = ingredients.some((line) => line.cost === null)
    ? null
    : ingredients.reduce((sum, line) => sum.plus(line.cost ?? 0), new Qty(0));
  const packagingCostTotal = packaging.some((line) => line.cost === null)
    ? null
    : packaging.reduce((sum, line) => sum.plus(line.cost ?? 0), new Qty(0));
  const totalCost =
    ingredientCost === null || packagingCostTotal === null
      ? null
      : ingredientCost.plus(packagingCostTotal);

  const incompleteReasons: string[] = [];
  if (input.composition.length === 0) incompleteReasons.push("Embalagens");
  if (packaging.some((line) => !line.active)) incompleteReasons.push("Embalagens inativas");
  if (packagingCostTotal === null) incompleteReasons.push("Custo de embalagem");
  if (ingredients.some((line) => line.incompatible))
    incompleteReasons.push("Unidade de ingrediente");

  return {
    units: forecast.units,
    presentations: forecast.presentations,
    remainder: forecast.remainder,
    ingredients,
    packaging,
    ingredientCost,
    packagingCost: packagingCostTotal,
    totalCost,
    costPerPresentation:
      totalCost === null || forecast.presentations.isZero()
        ? null
        : totalCost.div(forecast.presentations),
    missingIngredients: ingredients.filter((line) => !line.enough),
    missingPackaging: packaging.filter((line) => !line.enough),
    incompleteRegistration: incompleteReasons.length > 0,
    incompleteReasons,
  };
}

export const productionToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
