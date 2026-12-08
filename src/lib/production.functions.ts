import { createServerFn } from "@tanstack/react-start";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { productionRequestSchema, type ProductionOrder } from "./production-schema";

const db = (client: unknown) => client as SupabaseClient;

export const productionList = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rows: ProductionOrder[] = [];
    for (let offset = 0; ; offset += 200) {
      const result = await db(context.supabase)
        .from("production_orders")
        .select("*")
        .eq("user_id", context.userId)
        .order("number", { ascending: false })
        .range(offset, offset + 199);
      if (result.error) throw new Error("Falha ao consultar as ordens de produção.");
      rows.push(...(result.data as unknown as ProductionOrder[]));
      if (result.data.length < 200) return rows;
    }
  });

const productRow = z.object({
  id: z.string().min(1).max(100),
  name: z.string(),
  batchYield: z.string(),
  recipe: z.array(
    z.object({ materialId: z.string().min(1).max(100), quantity: z.number().finite().positive() }),
  ),
  units_per_presentation: z.number().int().positive().nullable(),
  recipe_sheet_id: z.string().uuid().nullable(),
});
export type PlanningProduct = z.infer<typeof productRow>;

export const listPlanningProducts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rows: PlanningProduct[] = [];
    for (let offset = 0; ; offset += 200) {
      const result = await db(context.supabase)
        .from("products")
        .select("id,name,batchYield::text,recipe,units_per_presentation,recipe_sheet_id")
        .eq("user_id", context.userId)
        .order("name")
        .range(offset, offset + 199);
      if (result.error) throw new Error("Falha ao consultar os produtos cadastrados.");
      rows.push(...productRow.array().parse(result.data));
      if (result.data.length < 200) return rows;
    }
  });

const materialRow = z.object({
  id: z.string(),
  name: z.string(),
  unit: z.string(),
  quantity: z.string(),
  unitCost: z.string(),
});

export type PlanningMaterialRow = z.infer<typeof materialRow>;

export const listPlanningMaterials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rows: PlanningMaterialRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await db(context.supabase)
        .from("materials")
        .select("id,name,unit,quantity::text,unitCost::text")
        .eq("user_id", context.userId)
        .order("name")
        .range(offset, offset + 499);
      if (result.error) throw new Error("Falha ao consultar o estoque de ingredientes.");
      rows.push(...materialRow.array().parse(result.data));
      if (result.data.length < 500) return rows;
    }
  });

const packagingRow = z.object({
  id: z.string().uuid(),
  code: z.string(),
  name: z.string(),
  use_unit: z.string(),
  active: z.boolean(),
  stock_balance: z.string(),
  purchase_price: z.string(),
  purchase_quantity: z.string(),
});

export type PlanningPackagingRow = z.infer<typeof packagingRow>;

export const listPlanningPackaging = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const rows: PlanningPackagingRow[] = [];
    for (let offset = 0; ; offset += 500) {
      const result = await db(context.supabase)
        .from("packaging")
        .select(
          "id,code,name,use_unit,active,stock_balance::text,purchase_price::text,purchase_quantity::text",
        )
        .eq("user_id", context.userId)
        .order("code")
        .range(offset, offset + 499);
      if (result.error) throw new Error("Falha ao consultar as embalagens.");
      rows.push(...packagingRow.array().parse(result.data));
      if (result.data.length < 500) return rows;
    }
  });

export const changeProduction = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .validator((value: unknown) => productionRequestSchema.parse(value))
  .handler(async ({ context, data }) => {
    const result = await db(context.supabase).rpc("change_production_order", { p: data });
    if (result.error)
      throw new Error(
        result.error.code === "P0001"
          ? result.error.message
          : "Falha ao gravar a ordem de produção. Confira os dados.",
      );
  });
