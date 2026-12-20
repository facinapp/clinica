/**
 * Plano pago pelo thelinkpays: estado e link de assinatura.
 * As duas rotas são do dono (token do tenant).
 */
import { Hono } from "hono";
import { tenantId } from "../lib/tenancy.ts";
import { requireOwner } from "../lib/auth.ts";
import { linkDeUpgrade, sincronizarPlano, thelinkpaysLigado } from "../lib/thelinkpays.ts";

export const thelinkpaysRoutes = new Hono();

// Com o thelinkpays ligado, o plano pago (e o que se paga à parte) só vem da
// assinatura: o dono não marca o pago sozinho pelo painel. Sem o
// thelinkpays, a rota do app segue como antes.
thelinkpaysRoutes.on(["POST", "PUT", "PATCH"], ["/api/owner/plano", "/api/owner/plano/*"], async (c, next) => {
  if (thelinkpaysLigado()) {
    return c.json({ error: "O plano pago agora é assinado pelo thelinkpays. Use o botão Assinar o plano pago." }, 403);
  }
  await next();
});

thelinkpaysRoutes.get("/api/plano/thelinkpays", async (c) => {
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  const estado = await sincronizarPlano(tenantId(c as never), c.req.query("atualizar") === "1");
  return c.json(estado);
});

thelinkpaysRoutes.post("/api/plano/upgrade", async (c) => {
  if (!(await requireOwner(c as never))) return c.json({ error: "Login necessário." }, 401);
  if (!thelinkpaysLigado()) {
    return c.json({ error: "A assinatura ainda não está disponível. Fale com o suporte para ativar o plano pago." }, 503);
  }
  const tenant = tenantId(c as never);
  const origin = new URL(c.req.url).origin;
  const volta = `${origin}/painel?upgrade=voltou&tenant=${encodeURIComponent(tenant)}`;
  try {
    const url = await linkDeUpgrade(tenant, volta);
    if (!url) return c.json({ error: "A assinatura ainda não está disponível." }, 503);
    return c.json({ url });
  } catch (err) {
    const e = err as { status?: number; code?: string; message?: string };
    console.error("thelinkpays: link de assinatura falhou", e.status ?? 0, e.code ?? "", e.message ?? "");
    return c.json({ error: "Não consegui abrir a assinatura agora. Tente de novo em alguns minutos." }, 502);
  }
});
