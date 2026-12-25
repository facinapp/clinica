/**
 * Criptografia pura da auth do dono — sem acesso ao banco.
 *
 * Fica separada de `auth.ts` (que lê o D1) para que os testes possam
 * importar `signOwnerToken`/`verifyOwnerToken` direto no Node: o
 * import `../db.js` só resolve dentro do bundle do esbuild, não no
 * carregador de testes.
 *
 * Assinatura HMAC-SHA256 via WebCrypto — funciona no Workers e no Node.
 *
 * NÚCLEO COMUM (src/server/core/): igual nos 20 apps facin. Não edite aqui
 * num app: edite na barbearia e rode `node scripts/sincronizar-core.mjs`.
 * O teste core/core.test.ts falha se a cópia divergir.
 */
function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64urlDecode(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
}

async function hmac(secret: string, data: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return new Uint8Array(sig);
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}

/** PIN do dono: 4 a 8 dígitos, só números. Simples de lembrar e de digitar no celular. */
export function isValidPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin ?? "");
}

/**
 * PIN novo (criar ou trocar): 6 a 8 dígitos. PIN de 4 dígitos cai por
 * tentativa e erro mesmo com limite; os antigos continuam entrando
 * (`isValidPin`) até o dono trocar.
 */
export function isValidPinNovo(pin: string): boolean {
  return /^\d{6,8}$/.test(pin);
}

/**
 * Hash do PIN e da senha: PBKDF2-SHA256 com sal aleatório, formato
 * `pbkdf2$<iterações>$<sal>$<hash>`. 100 mil iterações é o teto do
 * PBKDF2 no Workers. O formato antigo (`sal$sha256`, uma passada só)
 * continua sendo aceito no login e é trocado pelo novo na hora.
 */
const PBKDF2_ITERACOES = 100_000;

async function pbkdf2(segredo: string, salHex: string, iteracoes: number): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(segredo), "PBKDF2", false, ["deriveBits"]);
  const sal = Uint8Array.from(salHex.match(/.{2}/g) ?? [], (h) => parseInt(h, 16));
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: iteracoes }, key, 256);
  return hex(new Uint8Array(bits));
}

function iguais(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function hashPin(pin: string): Promise<string> {
  const salt = hex(randomBytes(16));
  return `pbkdf2$${PBKDF2_ITERACOES}$${salt}$${await pbkdf2(pin, salt, PBKDF2_ITERACOES)}`;
}

/** true quando o hash guardado ainda é o formato antigo e deve ser refeito no próximo login certo. */
export function hashLegado(stored: string): boolean {
  return !!stored && !stored.startsWith("pbkdf2$");
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  if ((stored ?? "").startsWith("pbkdf2$")) {
    const [, iter, salt, expected] = stored.split("$");
    const n = Number(iter);
    if (!salt || !expected || !Number.isInteger(n) || n < 1 || n > PBKDF2_ITERACOES) return false;
    return iguais(await pbkdf2(pin, salt, n), expected);
  }
  const [salt, expected] = (stored ?? "").split("$");
  if (!salt || !expected) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}`));
  return iguais(hex(new Uint8Array(digest)), expected);
}

export function generateJwtSecret(): string {
  return hex(randomBytes(32));
}

export async function signOwnerToken(secret: string, tenant: string, expiresInSeconds = 8 * 3600): Promise<string> {
  const header = base64url(new TextEncoder().encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = base64url(new TextEncoder().encode(JSON.stringify({
    sub: "owner", tenant, exp: Math.floor(Date.now() / 1000) + expiresInSeconds,
  })));
  const signature = base64url(await hmac(secret, `${header}.${payload}`));
  return `${header}.${payload}.${signature}`;
}

export async function verifyOwnerToken(token: string, secret: string, tenant: string): Promise<boolean> {
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [header, payload, signature] = parts;
  const expected = base64url(await hmac(secret, `${header}.${payload}`));
  if (expected.length !== signature.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (diff !== 0) return false;
  try {
    const data = JSON.parse(new TextDecoder().decode(base64urlDecode(payload))) as { tenant?: string; exp?: number };
    if (data.tenant !== tenant) return false;
    if (typeof data.exp !== "number" || data.exp * 1000 < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}
