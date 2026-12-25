/**
 * Login com Google: confere o ID token no tokeninfo do Google.
 *
 * Um ID token só vale se o Google o reconhece, se foi emitido para o nosso
 * Client ID (`aud`), se não expirou e se o e-mail foi verificado. Decodificar
 * o JWT sem conferir nada deixaria qualquer pessoa montar um token com o
 * e-mail de um dono e entrar na loja dele.
 *
 * NÚCLEO COMUM (src/server/core/): igual nos 20 apps facin. Não edite aqui
 * num app: edite na barbearia e rode `node scripts/sincronizar-core.mjs`.
 * O teste core/core.test.ts falha se a cópia divergir.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface ContaGoogle {
  email: string;
  nome: string;
  sub: string;
}

/** Devolve {email, nome, sub} do token, ou null se ele não vale. Sem Client ID, sempre null. */
export async function verificarIdTokenGoogle(
  clientId: unknown,
  idToken: string,
  buscar: typeof fetch = fetch,
): Promise<ContaGoogle | null> {
  if (typeof clientId !== "string" || !clientId) return null;
  if (typeof idToken !== "string" || !idToken || idToken.length > 4096) return null;
  try {
    const res = await buscar(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, unknown>;
    if (data.aud !== clientId) return null;
    if (data.iss !== "accounts.google.com" && data.iss !== "https://accounts.google.com") return null;
    if (data.email_verified !== "true" && data.email_verified !== true) return null;
    const exp = Number(data.exp);
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return null;
    if (typeof data.email !== "string" || !EMAIL_RE.test(data.email)) return null;
    if (typeof data.sub !== "string" || !data.sub) return null;
    return {
      email: data.email.toLowerCase(),
      nome: typeof data.name === "string" ? data.name : "",
      sub: data.sub,
    };
  } catch {
    return null;
  }
}
