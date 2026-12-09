/**
 * Middleware de tenancy — resolve o tenant do pedido e o coloca no
 * contexto (`c.set("tenantId", ...)`).
 */
import { resolveTenantId } from "../lib/tenancy.ts";

export async function tenantMiddleware(c: {
  req?: { header?: (name: string) => string | undefined; query?: (name: string) => string | undefined | null };
  env?: Record<string, unknown>;
  set?: (key: string, value: unknown) => void;
  get?: (key: string) => unknown;
}, next: () => Promise<void>): Promise<void> {
  const tenant = resolveTenantId(c);
  try {
    c.set?.("tenantId", tenant);
  } catch { /* contexto sem set — as rotas resolvem de novo */ }
  await next();
}
