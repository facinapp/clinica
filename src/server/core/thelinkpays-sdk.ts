// thelinkpays SDK: the plan of an account of your app, and the upgrade link.
// One file, no dependencies, server side only (it carries your secret). Node 18+, Deno, Bun, edge.
// The same file is handed to sellers in the Studio; keep it self-contained.
// facin: ThelinkpaysError sem parameter properties, para rodar no
// node --experimental-strip-types dos testes. O resto é igual ao do Studio.

export interface ThelinkpaysPlan {
  /** Your own id of the account (the one you passed). */
  readonly account: string;
  /** "free" while the account has no paid right on thelinkpays; "paid" while it has one. */
  readonly plan: "free" | "paid";
  /** On "paid": ACTIVE, PAST_DUE (payment being retried) or CANCELED_AT_PERIOD_END. */
  readonly state: string | null;
  /** On "paid": end of the paid period (ISO 8601), or null for a one-off purchase. */
  readonly validUntil: string | null;
  /** On "free": the limits you set in the Studio, e.g. { clients: 20 }. null while paid. */
  readonly limits: Readonly<Record<string, number>> | null;
}

export interface ThelinkpaysOptions {
  /** Your app's secret (tlp_sk_...). Keep it in an environment variable, never in the browser. */
  readonly secret: string;
  /** thelinkpays address, from the THELINKPAYS_URL environment variable. */
  readonly baseUrl: string;
  /** How long a plan answer is reused, in ms. Default 60 000. */
  readonly cacheMs?: number;
  readonly fetch?: typeof fetch;
}

export interface ThelinkpaysUsage {
  /** false = the free limit is reached: show the upgrade. */
  readonly allowed: boolean;
  /** The free limit of this metric; null = no limit (paid, or a metric you did not limit). */
  readonly limit: number | null;
  readonly plan: ThelinkpaysPlan;
}

export class ThelinkpaysError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
    this.name = "ThelinkpaysError";
  }
}

export function createThelinkpays(options: ThelinkpaysOptions) {
  if (!options.secret?.startsWith("tlp_sk_")) {
    throw new ThelinkpaysError(0, "APP_KEY_INVALID", "the secret must start with tlp_sk_");
  }
  if (!options.baseUrl?.startsWith("https://")) {
    throw new ThelinkpaysError(
      0,
      "BASE_URL_INVALID",
      "baseUrl must be the https thelinkpays address",
    );
  }
  const base = options.baseUrl.replace(/\/+$/, "");
  const cacheMs = options.cacheMs ?? 60_000;
  const doFetch = options.fetch ?? fetch;
  const cache = new Map<string, { at: number; plan: ThelinkpaysPlan }>();

  async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await doFetch(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${options.secret}`,
        "content-type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const body = (await res.json().catch(() => ({}))) as {
      error?: { code?: string; message?: string };
    };
    if (!res.ok) {
      throw new ThelinkpaysError(
        res.status,
        body.error?.code ?? "HTTP_ERROR",
        body.error?.message ?? `thelinkpays answered ${res.status}`,
      );
    }
    return body as T;
  }

  /**
   * The plan of one account. Answers are reused for `cacheMs`; if thelinkpays cannot be reached,
   * the last answer for that account is used, and with none the error is thrown.
   */
  async function plan(account: string): Promise<ThelinkpaysPlan> {
    const hit = cache.get(account);
    if (hit && Date.now() - hit.at < cacheMs) return hit.plan;
    try {
      const fresh = await call<ThelinkpaysPlan>(
        `/api/sdk/v1/plan?account=${encodeURIComponent(account)}`,
      );
      cache.set(account, { at: Date.now(), plan: fresh });
      return fresh;
    } catch (err) {
      if (hit && !(err instanceof ThelinkpaysError && err.status > 0 && err.status < 500)) {
        return hit.plan;
      }
      throw err;
    }
  }

  /** Can the account use one more of `metric`, having already used `used`? */
  async function canUse(account: string, metric: string, used: number): Promise<ThelinkpaysUsage> {
    const p = await plan(account);
    const limit = p.plan === "free" ? (p.limits?.[metric] ?? null) : null;
    return { allowed: limit === null || used < limit, limit, plan: p };
  }

  /**
   * A one-time link (30 minutes) that takes the person to thelinkpays to upgrade this account.
   * `returnUrl` must be on your app's own address. Ask for it when the person presses Upgrade.
   */
  async function upgradeUrl(account: string, returnUrl?: string): Promise<string> {
    cache.delete(account);
    const out = await call<{ url: string }>("/api/sdk/v1/upgrade-links", {
      method: "POST",
      body: JSON.stringify({ account, ...(returnUrl ? { returnUrl } : {}) }),
    });
    return out.url;
  }

  /** Forget the cached plan of an account (for example right after the person comes back). */
  function refresh(account: string): void {
    cache.delete(account);
  }

  return { plan, canUse, upgradeUrl, refresh };
}

export type Thelinkpays = ReturnType<typeof createThelinkpays>;
