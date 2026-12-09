/**
 * Cloudflare Access (Zero Trust) — validação do JWT no Worker (plano A do
 * login com Google, mesmo padrão da barbearia).
 *
 * A aplicação Access do clínica ainda NÃO existe: será criada depois do
 * deploy do staging (time facin, destinos /api/owner/* + /painel*, Google
 * + One-time PIN, instant auth off). Até lá o wrangler.toml traz
 * CF_ACCESS_AUD="PREENCHER_APOS_ACCESS" e o Access fica desligado: o
 * painel segue em modo piloto aberto até o PIN existir (Fase 2). A
 * landing, a /agendar e a /privacidade NUNCA passam pelo Access — só as
 * rotas do dono.
 */

/** Decodifica a parte payload de um JWT sem verificar (só para ler `kid`). */
export function decodeJwtHeader(token: string): { kid?: string; alg?: string } | null {
  try {
    const [header] = token.split(".");
    return JSON.parse(new TextDecoder().decode(base64urlDecode(header)));
  } catch {
    return null;
  }
}

function base64urlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

export interface AccessClaims {
  email: string;
  aud: string | string[];
  iss: string;
  exp: number;
}

/**
 * Verifica um JWT do Access contra o JWKS do time. Função pura (o JWKS vem
 * de fora) para poder ser testada sem rede. Devolve os claims ou null.
 */
export async function verifyAccessJwt(
  token: string,
  jwks: { keys: JsonWebKey[] },
  teamDomain: string,
  expectedAud: string,
): Promise<AccessClaims | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const header = decodeJwtHeader(token);
    if (!header || header.alg !== "RS256" || !header.kid) return null;
    const key = jwks.keys.find((k) => k.kid === header.kid);
    if (!key) return null;
    const cryptoKey = await crypto.subtle.importKey(
      "jwk", key, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"],
    );
    const data = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
    const signature = base64urlDecode(parts[2]);
    const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", cryptoKey, signature, data);
    if (!valid) return null;
    const claims = JSON.parse(new TextDecoder().decode(base64urlDecode(parts[1]))) as AccessClaims;
    if (claims.iss !== `https://${teamDomain}/`) return null;
    const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!auds.includes(expectedAud)) return null;
    if (typeof claims.exp !== "number" || claims.exp * 1000 < Date.now()) return null;
    if (typeof claims.email !== "string" || !claims.email.includes("@")) return null;
    return claims;
  } catch {
    return null;
  }
}

let jwksCache: { teamDomain: string; at: number; jwks: { keys: JsonWebKey[] } } | null = null;

/** Busca o JWKS do time do Access (cache de 10 min por isolate). */
export async function fetchAccessJwks(teamDomain: string): Promise<{ keys: JsonWebKey[] } | null> {
  const now = Date.now();
  if (jwksCache && jwksCache.teamDomain === teamDomain && now - jwksCache.at < 10 * 60 * 1000) {
    return jwksCache.jwks;
  }
  try {
    const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
    if (!res.ok) return null;
    const jwks = (await res.json()) as { keys: JsonWebKey[] };
    jwksCache = { teamDomain, at: now, jwks };
    return jwks;
  } catch {
    return null;
  }
}

/**
 * Valida o header do Access de um pedido. Sem CF_ACCESS_TEAM_DOMAIN /
 * CF_ACCESS_AUD configurados, devolve null (Access desligado). O valor
 * "PREENCHER_APOS_ACCESS" (placeholder do wrangler.toml antes da
 * aplicação existir) também conta como não configurado.
 */
export async function verifyAccessRequest(
  c: { env?: Record<string, unknown>; req?: { header?: (name: string) => string | undefined } },
): Promise<AccessClaims | null> {
  const teamDomain = c.env?.CF_ACCESS_TEAM_DOMAIN;
  const aud = c.env?.CF_ACCESS_AUD;
  if (typeof teamDomain !== "string" || !teamDomain || typeof aud !== "string" || !aud) return null;
  if (aud.startsWith("PREENCHER_")) return null;
  const token = c.req?.header?.("cf-access-jwt-assertion") ?? "";
  if (!token) return null;
  const jwks = await fetchAccessJwks(teamDomain);
  if (!jwks) return null;
  return verifyAccessJwt(token, jwks, teamDomain, aud);
}
