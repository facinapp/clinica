/**
 * Criptografia pura da auth do dono — sem acesso ao banco.
 *
 * Fica separada de `auth.ts` (que lê o D1) para que os testes possam
 * importar `signOwnerToken`/`verifyOwnerToken` direto no Node: o
 * import `../db.js` só resolve dentro do bundle do esbuild, não no
 * carregador de testes.
 *
 * Assinatura HMAC-SHA256 via WebCrypto — funciona no Workers e no Node.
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

export async function hashPin(pin: string): Promise<string> {
  const salt = hex(randomBytes(16));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}`));
  return `${salt}$${hex(new Uint8Array(digest))}`;
}

export async function verifyPin(pin: string, stored: string): Promise<boolean> {
  const [salt, expected] = (stored ?? "").split("$");
  if (!salt || !expected) return false;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${salt}:${pin}`));
  const actual = hex(new Uint8Array(digest));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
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
