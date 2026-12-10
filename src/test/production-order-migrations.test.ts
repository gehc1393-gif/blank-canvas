import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const STRUCTURE = "20261210000000_production_orders_planning.sql";
const FUNCTION = "20261210000100_fix_production_order_legacy_recipe.sql";

const readMigration = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../../supabase/migrations/${name}`, import.meta.url)), "utf8");

// Só o SQL executável é analisado; os comentários de cabeçalho citam o defeito histórico.
const statements = (name: string) =>
  readMigration(name)
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

const count = (text: string, needle: string) => text.split(needle).length - 1;

describe("Etapa 11.1B · regressão da leitura de receitas antigas", () => {
  const sql = statements(FUNCTION);

  it("não mantém a referência defeituosa à coluna do recordset", () => {
    expect(count(sql, "r.material_id")).toBe(0);
  });

  it("lê a coluna declarada do recordset em SELECT, JOIN, GROUP BY e ORDER BY", () => {
    expect(count(sql, 'as r("materialId" text, quantity numeric)')).toBe(1);
    expect(count(sql, 'r."materialId"')).toBe(4);
    expect(sql).toContain('select r."materialId" as material_id');
    expect(sql).toContain('left join public.materials m on m.user_id=owner_id and m.id=r."materialId"');
    expect(sql).toContain('group by r."materialId", m.id, m.name, m.unit, m.quantity, m."unitCost"');
    expect(sql).toContain('order by m.name nulls first, r."materialId"');
  });

  it("mantém agregação e cálculo do caminho corrigido", () => {
    expect(sql).toContain("sum(r.quantity) as quantity");
    expect(sql).toContain("need := round(mat.quantity * recipe_batches, 6)");
    expect(sql).toContain("'material_id', mat.material_id");
  });

  it("mantém SECURITY DEFINER, search_path fixo e permissões mínimas", () => {
    expect(sql).toContain("security definer");
    expect(sql).toContain("set search_path to ''");
    expect(sql).toContain("revoke all on function public.change_production_order(jsonb) from public,anon");
    expect(sql).toContain("grant execute on function public.change_production_order(jsonb) to authenticated");
  });

  it("o roteiro SQL do defeito corrigido está registrado nos testes", () => {
    const audit = readFileSync(fileURLToPath(new URL("./production-legacy-recipe.test.sql", import.meta.url)), "utf8");
    expect(count(audit, '"materialId"')).toBeGreaterThanOrEqual(3);
    expect(audit).toContain("qa-legacy");
    expect(audit).toContain("TESTE C");
    expect(audit).toContain("TESTE F");
    expect(audit).toContain("delete from auth.users");
  });
});

describe("Etapa 11.1 · migração estrutural das ordens de produção", () => {
  const sql = statements(STRUCTURE);

  it("reproduz as duas tabelas com as regras da etapa", () => {
    expect(sql).toContain("create table public.production_orders");
    expect(sql).toContain("create table public.production_operations");
    expect(sql).toContain("unique(user_id,number)");
    expect(sql).toContain("constraint production_orders_split");
    expect(sql).toContain("constraint production_orders_units");
    expect(sql).toContain("constraint production_orders_cancellation");
    expect(sql).toContain("check(status in ('planejada','cancelada','liberada','em_producao','concluida'))");
  });

  it("mantém RLS, leitura por dono e escrita apenas via RPC", () => {
    expect(count(sql, "enable row level security")).toBe(2);
    expect(sql).toContain(
      "create policy production_order_owner on public.production_orders for select to authenticated using(user_id=(select auth.uid()))",
    );
    expect(sql).toContain(
      "create policy production_operation_owner on public.production_operations for select to authenticated using(user_id=(select auth.uid()))",
    );
    expect(sql).toContain(
      "revoke all on public.production_orders,public.production_operations from public,anon,authenticated",
    );
    expect(count(sql, "anon")).toBe(1);
  });
});
