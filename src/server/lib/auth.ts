/**
 * Auth do dono — token por tenant, segredo guardado no D1 (`owner_auth`).
 *
 * Cada tenant tem uma linha em `owner_auth` com o segredo que assina o token
 * dele e, quando o dono usa PIN, o hash do PIN (PBKDF2, core/cripto.ts).
 * Contas de e-mail/senha ou Google têm a linha com `pin_hash` vazio.
 *
 * Não existe modo aberto: sem token válido do próprio tenant, as rotas do
 * dono respondem 401, mesmo que a clínica ainda não tenha PIN. Também não
 * existe mais Cloudflare Access nem PIN/segredo global por variável de
 * ambiente (FACIN_OWNER_PIN/FACIN_JWT_SECRET): um PIN do Worker valeria para
 * todas as clínicas, e o Access aceitava o tenant de qualquer header.
 *
 * O token só vale se foi assinado com o `jwt_secret` deste tenant e traz
 * este tenant no claim.
 */
import { get, run } from "../db.ts";
import {
  signOwnerToken, verifyOwnerToken, hashPin, verifyPin, hashLegado, isValidPin, isValidPinNovo, generateJwtSecret,
} from "../core/cripto.ts";
import { tenantId, DEFAULT_TENANT } from "./tenancy.ts";

export interface OwnerClaims {
  tenant: string;
  iss?: string;
}

export { isValidPin, isValidPinNovo };

interface OwnerAuthRow {
  pin_hash: string;
  jwt_secret: string;
}

async function getOwnerAuth(tenant: string): Promise<OwnerAuthRow | null> {
  const row = await get<OwnerAuthRow>(
    "SELECT pin_hash, jwt_secret FROM owner_auth WHERE tenant_id = ?",
    [tenant],
  ).catch(() => null);
  return row ?? null;
}

/** O tenant já tem PIN? Uma linha de owner_auth com pin_hash vazio (conta
 * de e-mail/Google) NÃO conta como PIN. */
export async function ownerHasPin(_c: unknown, tenant: string): Promise<boolean> {
  const row = await getOwnerAuth(tenant);
  return row !== null && row.pin_hash !== "";
}

/**
 * O pedido traz o segredo do suporte? Header `x-facin-suporte` igual ao
 * `FACIN_SUPORTE_TOKEN` do Worker (24+ caracteres), comparado em tempo
 * constante. Sem o segredo configurado, ninguém é suporte.
 */
export function ehSuporte(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): boolean {
  const segredo = String(c.env?.FACIN_SUPORTE_TOKEN ?? "");
  if (segredo.length < 24) return false;
  const enviado = String(c.req?.header?.("x-facin-suporte") ?? "");
  const a = new TextEncoder().encode(enviado);
  const b = new TextEncoder().encode(segredo);
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/**
 * Primeiro PIN do tenant piloto (`default`), sem login: só o suporte, com o
 * header `x-facin-suporte` (FACIN_SUPORTE_TOKEN). Antes, numa instalação sem
 * nenhum `owner_auth`, o primeiro visitante anônimo criava o PIN do piloto
 * e lia os pacientes dele. Clínicas de verdade nascem no cadastro já com a
 * linha criada, então nunca passam por aqui.
 */
export async function podeCriarPrimeiroPin(
  c: Parameters<typeof ehSuporte>[0], tenant: string,
): Promise<boolean> {
  return tenant === DEFAULT_TENANT && ehSuporte(c);
}

/**
 * Cria o PIN do dono do piloto (pelo suporte). `status` 404 quando o pedido
 * não pode criar PIN por aqui (sem o segredo do suporte, ou outra clínica),
 * 409 quando já existe acesso, 400 quando o PIN é inválido (PIN novo: 6 a 8
 * dígitos). Nunca sobrescreve uma linha existente de `owner_auth`.
 */
export async function setupOwnerPin(
  c: Parameters<typeof ehSuporte>[0],
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; status?: 400 | 404 | 409; error?: string }> {
  if (!(await podeCriarPrimeiroPin(c, tenant))) {
    return { ok: false, status: 404, error: "Clínica não encontrada. Para criar a sua, faça o cadastro com e-mail e senha." };
  }
  if (await getOwnerAuth(tenant)) return { ok: false, status: 409, error: "O acesso desta clínica já está criado — entre com o PIN ou com a conta." };
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  const res = await run(
    "INSERT OR IGNORE INTO owner_auth (tenant_id, pin_hash, jwt_secret) VALUES (?, ?, ?)",
    [tenant, await hashPin(pin), generateJwtSecret()],
  );
  if (!res.changes) return { ok: false, status: 409, error: "O acesso desta clínica já está criado — entre com o PIN ou com a conta." };
  return { ok: true };
}

/** Valida o PIN e devolve o token de sessão (24h). Hash antigo é refeito em PBKDF2. */
export async function loginOwnerPin(
  _c: unknown,
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; token?: string; error?: string }> {
  if (!isValidPin(pin)) return { ok: false, error: "PIN inválido." };
  const row = await getOwnerAuth(tenant);
  if (!row || !row.pin_hash) return { ok: false, error: "Nenhum PIN criado para esta clínica." };
  if (!(await verifyPin(pin, row.pin_hash))) {
    return { ok: false, error: "PIN incorreto." };
  }
  if (hashLegado(row.pin_hash)) {
    await run("UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ?", [await hashPin(pin), tenant])
      .catch(() => undefined);
  }
  return { ok: true, token: await signOwnerToken(row.jwt_secret, tenant, 24 * 60 * 60) };
}

/**
 * Valida o token do dono de um pedido. Devolve os claims ou null.
 * Só o Bearer assinado com o segredo do tenant do pedido passa.
 */
export async function verifyOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  const tenant = tenantId(c);
  const auth = c.req?.header?.("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return null;
  const row = await getOwnerAuth(tenant);
  if (!row?.jwt_secret) return null;
  if (!(await verifyOwnerToken(token, row.jwt_secret, tenant))) return null;
  return { tenant, iss: "facin" };
}

/** Guarda de rota do dono: sem login válido, null (a rota responde 401). */
export async function requireOwner(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/** Guarda das rotas `/api/owner/*`. Mesma regra de `requireOwner`. */
export async function requireOwnerStrict(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<OwnerClaims | null> {
  return verifyOwner(c);
}

/**
 * PIN de uma clínica que entrou pela conta (e-mail/Google): só com o token do
 * dono, e só quando ainda não há PIN. Trocar um PIN existente é
 * `trocarPinDoDono`, que pede o PIN atual ou a senha da conta.
 */
export async function criarPinDaConta(
  tenant: string,
  pin: string,
): Promise<{ ok: boolean; status?: 400 | 409; error?: string }> {
  if (!isValidPinNovo(pin)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  const res = await run(
    "UPDATE owner_auth SET pin_hash = ?, updated_at = datetime('now') WHERE tenant_id = ? AND pin_hash = ''",
    [await hashPin(pin), tenant],
  );
  if (!res.changes) return { ok: false, status: 409, error: "PIN já criado para esta clínica. Para trocar, informe o PIN atual ou a senha da conta." };
  return { ok: true };
}

/**
 * Troca (ou cria) o PIN do dono já logado. Com PIN existente, exige o PIN
 * atual OU a senha da conta: um token sozinho (aparelho esquecido aberto,
 * token vazado) não troca o PIN. PIN novo: 6 a 8 dígitos. Troca o segredo
 * do tenant (todo token antigo cai) e devolve um token novo.
 */
export async function trocarPinDoDono(
  tenant: string,
  input: { pinNovo: string; pinAtual?: string; senha?: string },
): Promise<{ ok: boolean; status?: 400 | 401 | 404; error?: string; token?: string }> {
  if (!isValidPinNovo(input.pinNovo)) return { ok: false, status: 400, error: "PIN inválido. Use de 6 a 8 dígitos." };
  const row = await getOwnerAuth(tenant);
  if (!row) return { ok: false, status: 404, error: "Clínica não encontrada." };
  if (row.pin_hash) {
    let confere = false;
    if (input.pinAtual && isValidPin(input.pinAtual)) confere = await verifyPin(input.pinAtual, row.pin_hash);
    if (!confere && input.senha) {
      const contas = await get<{ senha_hash: string }>(
        "SELECT senha_hash FROM tenant_contas WHERE tenant_id = ? AND senha_hash <> '' LIMIT 1", [tenant],
      ).catch(() => null);
      if (contas?.senha_hash) confere = await verifyPin(input.senha, contas.senha_hash);
    }
    if (!confere) return { ok: false, status: 401, error: "PIN atual ou senha da conta incorretos." };
  }
  const segredo = generateJwtSecret();
  const res = await run(
    "UPDATE owner_auth SET pin_hash = ?, jwt_secret = ?, updated_at = datetime('now') WHERE tenant_id = ? AND pin_hash = ?",
    [await hashPin(input.pinNovo), segredo, tenant, row.pin_hash],
  );
  // Outro pedido trocou o PIN no meio: este não vale.
  if (!res.changes) return { ok: false, status: 401, error: "PIN atual ou senha da conta incorretos." };
  return { ok: true, token: await signOwnerToken(segredo, tenant, 24 * 60 * 60) };
}

/** Decodifica o token (sem verificar) só para ler o tenant do claim. O
 * middleware usa isso para achar o tenant do pedido; quem decide se o token
 * vale é `verifyOwner`, que confere a assinatura com o segredo desse tenant. */
export function parseOwnerToken(token: string): { tenant?: string } | null {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const padded = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const payload = JSON.parse(
      new TextDecoder().decode(
        Uint8Array.from(atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)), (ch) => ch.charCodeAt(0)),
      ),
    ) as { tenant?: string };
    return payload;
  } catch {
    return null;
  }
}
