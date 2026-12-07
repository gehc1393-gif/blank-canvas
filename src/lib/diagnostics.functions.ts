import { createServerFn } from "@tanstack/react-start";

export type SupabaseProbe = { ok: boolean; detail: string };

/**
 * Probes Supabase from the server (not the browser) so a "Failed to fetch"
 * in the preview can be told apart: the whole machine can't reach Supabase
 * (project paused, firewall) vs. only the browser/iframe being blocked.
 */
export const checkSupabaseHealth = createServerFn({ method: "POST" }).handler(async (): Promise<SupabaseProbe> => {
  const url = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"];

  if (!url || !key) {
    return { ok: false, detail: "SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY não estão configurados no servidor." };
  }

  try {
    const response = await fetch(`${url}/auth/v1/health`, {
      headers: { apikey: key },
      signal: AbortSignal.timeout(8000),
    });
    const body = await response.text();
    return { ok: response.ok, detail: `${response.status} ${body.slice(0, 120)}` };
  } catch (error) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
});
