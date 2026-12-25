/**
 * Ajuda dos testes: entra como dono do tenant do pedido.
 *
 * Não existe mais modo piloto aberto, então as rotas do dono exigem token.
 * `comoDono` acrescenta o `Authorization` do tenant do pedido (header
 * `x-facin-tenant`, `?tenant=` ou `default`), criando a linha `owner_auth`
 * quando o teste ainda não criou. Um teste que quer o pedido SEM token passa
 * `authorization: ""`; quem passa um token próprio fica com o dele.
 *
 * Rotas abertas (setup/login/status do dono, /api/public, as entradas de
 * /api/auth, /api/suporte e páginas) seguem sem token, para não mexer no
 * que testam.
 */
import { signOwnerToken } from "./core/cripto.ts";

/** O pedaço do DatabaseSync (node:sqlite) que a ajuda usa. */
interface BancoDeTeste {
  prepare(sql: string): { get(...params: unknown[]): unknown; run(...params: unknown[]): unknown };
}

const ABERTAS = [
  /^\/api\/owner\/(setup|login|status)\b/,
  /^\/api\/public\//,
  /^\/api\/auth\/(login|cadastro|google|recuperar)\b/,
  /^\/api\/suporte\//,
  /^\/api\/health\b/,
];

export async function comoDono(
  db: BancoDeTeste, path: string, headers: Record<string, string> = {},
): Promise<Record<string, string>> {
  const chaves = Object.keys(headers).map((k) => k.toLowerCase());
  if (chaves.includes("authorization")) {
    const out = { ...headers };
    for (const k of Object.keys(out)) if (k.toLowerCase() === "authorization" && !out[k]) delete out[k];
    return out;
  }
  const url = new URL(path, "https://teste.local");
  if (!url.pathname.startsWith("/api/") || ABERTAS.some((re) => re.test(url.pathname))) return headers;
  const tenant = url.searchParams.get("tenant") ?? headers["x-facin-tenant"] ?? "default";
  let row = db.prepare("SELECT jwt_secret FROM owner_auth WHERE tenant_id = ?").get(tenant) as { jwt_secret: string } | undefined;
  if (!row) {
    db.prepare("INSERT INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, '', ?)").run(tenant, `segredo-teste-${tenant}`);
    row = { jwt_secret: `segredo-teste-${tenant}` };
  }
  return { ...headers, authorization: `Bearer ${await signOwnerToken(row.jwt_secret, tenant)}` };
}

/** O atendimento como o dono vê no banco. A resposta pública não traz mais
 * id, paciente_id nem dado do paciente, então os testes buscam aqui. */
export async function atendimentoNoBanco(
  db: { get<T>(sql: string, params?: unknown[]): Promise<T | null> },
  identifier: string,
  tenant = "default",
): Promise<{ id: number; paciente_id: number; sinal_status: string; total: number }> {
  const row = await db.get<{ id: number; paciente_id: number; sinal_status: string; total: number }>(
    "SELECT id, paciente_id, sinal_status, total FROM atendimentos WHERE identifier = ? AND tenant_id = ?",
    [identifier, tenant],
  );
  if (!row) throw new Error(`Atendimento ${identifier} não encontrado no tenant ${tenant}.`);
  return row;
}
