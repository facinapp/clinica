/**
 * Cobrança do plano: a única porta entre o app e o thelinkpays.
 *
 * NÚCLEO COMUM (src/server/core/): este arquivo é igual nos 20 apps facin.
 * Não edite aqui num app: edite na barbearia e rode
 * `node scripts/sincronizar-core.mjs`. O teste core/core.test.ts falha se
 * a cópia divergir.
 *
 * O resto do app só conhece a interface `Cobranca`. Há duas implementações:
 *
 *  - `thelinkpays`: com THELINKPAYS_SECRET no Worker, pelo SDK oficial do
 *    Studio (core/thelinkpays-sdk.ts, copiado sem mudanças). O thelinkpays decide se a conta é paga e
 *    qual é o limite do grátis (`plan.limits.<métrica>`); o app só conta o
 *    próprio uso e manda junto. A métrica de cada app fica fora do núcleo,
 *    em lib/plano-config.ts (`METRICA_THELINKPAYS`).
 *  - `manual`: sem chave, ou com chave inválida (local, testes, staging). Vale o plano
 *    gravado no D1 pelo suporte e o teto local do app.
 *
 * A conta no thelinkpays é `tenants.conta_id`: um id aleatório gerado na
 * criação, que não muda quando o slug muda e nunca se repete.
 *
 * Uma resposta vale 60 s para o mesmo uso, então visitas à página pública
 * não viram uma chamada ao thelinkpays cada uma. Se o thelinkpays não
 * responder, reaproveita a última resposta da conta. Sem nenhuma resposta
 * anterior, deixa usar e registra o erro: o dono nunca fica travado por
 * falha da cobrança.
 */
import { get } from "../db.js";
import { createThelinkpays, type Thelinkpays } from "./thelinkpays-sdk.ts";

/** Formato que o adaptador espera do SDK do thelinkpays. */
export interface RespostaCanUse {
  allowed: boolean;
  plan?: {
    id?: string;
    name?: string;
    free?: boolean;
    limits?: Record<string, number | null | undefined>;
  } | null;
}

export interface ThelinkpaysSdk {
  canUse(account: string, metric: string, used: number): Promise<RespostaCanUse>;
  upgradeUrl(account: string, returnUrl: string): Promise<string> | string;
  refresh(account: string): Promise<unknown>;
}

export interface DecisaoCobranca {
  /** De onde veio a decisão. `sem_resposta`: thelinkpays fora e nenhuma resposta guardada. */
  fonte: "thelinkpays" | "cache" | "sem_resposta";
  permitido: boolean;
  pago: boolean;
  /** Limite do grátis para a métrica; null = sem limite. */
  limite: number | null;
}

export interface Cobranca {
  readonly tipo: "thelinkpays" | "manual";
  /** null no modo manual: vale a regra local do plano. */
  podeUsar(conta: string, metrica: string, usado: number): Promise<DecisaoCobranca | null>;
  /** Link de upgrade (vale 30 minutos). null quando não há cobrança online. */
  linkUpgrade(conta: string, voltarPara: string): Promise<string | null>;
  /** Chamado na volta do upgrade, para o plano novo valer na hora. */
  atualizar(conta: string): Promise<void>;
}

export const cobrancaManual: Cobranca = {
  tipo: "manual",
  async podeUsar() { return null; },
  async linkUpgrade() { return null; },
  async atualizar() { /* nada para atualizar: o plano manual está no D1 */ },
};

/**
 * Traduz a resposta do SDK. É o único ponto que conhece o formato dela:
 * se o SDK entregue mudar o formato, ajuste aqui.
 */
export function decisaoDoSdk(resp: RespostaCanUse, metrica: string): Omit<DecisaoCobranca, "fonte"> {
  const bruto = resp.plan?.limits?.[metrica];
  const limite = typeof bruto === "number" && Number.isFinite(bruto) && bruto >= 0 ? Math.floor(bruto) : null;
  const permitido = resp.allowed === true;
  let pago: boolean;
  if (resp.plan?.free === true) pago = false;
  else if (resp.plan?.free === false) pago = true;
  else pago = limite === null && permitido;
  return { permitido, pago, limite };
}

/**
 * Por quanto tempo uma resposta do thelinkpays vale sem perguntar de novo,
 * para o mesmo uso. A página pública e a agenda consultam o plano a cada
 * visita: sem isso, qualquer visitante anônimo faria o Worker chamar o
 * thelinkpays uma vez por pedido.
 */
export const VALIDADE_RESPOSTA_MS = 60 * 1000;

export function criarCobrancaThelinkpays(
  sdk: ThelinkpaysSdk,
  log: (msg: string, err?: unknown) => void = (msg, err) => console.error(msg, err),
  agora: () => number = Date.now,
): Cobranca {
  const ultima = new Map<string, Omit<DecisaoCobranca, "fonte">>();
  const recente = new Map<string, { usado: number; em: number }>();
  return {
    tipo: "thelinkpays",
    async podeUsar(conta, metrica, usado) {
      const chave = `${conta}:${metrica}`;
      const guardadaRecente = recente.get(chave);
      const decisaoGuardada = ultima.get(chave);
      if (decisaoGuardada && guardadaRecente && guardadaRecente.usado === usado
          && agora() - guardadaRecente.em < VALIDADE_RESPOSTA_MS) {
        return { fonte: "cache", ...decisaoGuardada };
      }
      try {
        const decisao = decisaoDoSdk(await sdk.canUse(conta, metrica, usado), metrica);
        ultima.set(chave, decisao);
        recente.set(chave, { usado, em: agora() });
        return { fonte: "thelinkpays", ...decisao };
      } catch (err) {
        const guardada = ultima.get(chave);
        if (guardada) {
          log(`thelinkpays: canUse falhou para ${conta}, usando a última resposta`, err);
          return { fonte: "cache", ...guardada };
        }
        log(`thelinkpays: canUse falhou para ${conta} e não há resposta anterior; liberando`, err);
        return { fonte: "sem_resposta", permitido: true, pago: false, limite: null };
      }
    },
    async linkUpgrade(conta, voltarPara) {
      try {
        const url = await sdk.upgradeUrl(conta, voltarPara);
        return typeof url === "string" && /^https:\/\//.test(url) ? url : null;
      } catch (err) {
        log(`thelinkpays: upgradeUrl falhou para ${conta}`, err);
        return null;
      }
    },
    async atualizar(conta) {
      try {
        await sdk.refresh(conta);
        for (const chave of [...ultima.keys()]) if (chave.startsWith(`${conta}:`)) ultima.delete(chave);
        for (const chave of [...recente.keys()]) if (chave.startsWith(`${conta}:`)) recente.delete(chave);
      } catch (err) {
        log(`thelinkpays: refresh falhou para ${conta}`, err);
      }
    },
  };
}

// ── Qual cobrança vale neste Worker ───────────────────────────────────

/** Adapta o SDK oficial (`canUse` devolve `{ allowed, limit, plan }`) à interface daqui. */
export function adaptarSdk(cliente: Pick<Thelinkpays, "canUse" | "upgradeUrl" | "refresh">): ThelinkpaysSdk {
  return {
    async canUse(conta, metrica, usado) {
      const r = await cliente.canUse(conta, metrica, usado);
      return {
        allowed: r.allowed,
        plan: { free: r.plan.plan === "free", limits: r.plan.limits ? { ...r.plan.limits } : {} },
      };
    },
    upgradeUrl: (conta, voltarPara) => cliente.upgradeUrl(conta, voltarPara),
    async refresh(conta) { cliente.refresh(conta); },
  };
}

let ativa: Cobranca = cobrancaManual;
let ativaChave = "";
let avisouInvalida = false;

/** Monta (uma vez por isolate) a cobrança a partir das variáveis do Worker. */
export function cobrancaDoAmbiente(env: Record<string, unknown> | undefined): Cobranca {
  const segredo = typeof env?.THELINKPAYS_SECRET === "string" ? env.THELINKPAYS_SECRET : "";
  if (!segredo) return cobrancaManual;
  const baseUrl = typeof env?.THELINKPAYS_URL === "string" && env.THELINKPAYS_URL ? env.THELINKPAYS_URL : "https://thelinkpays.com";
  const chave = `${baseUrl}|${segredo}`;
  if (ativa.tipo === "thelinkpays" && ativaChave === chave) return ativa;
  try {
    ativa = criarCobrancaThelinkpays(adaptarSdk(createThelinkpays({ secret: segredo, baseUrl })));
    ativaChave = chave;
    return ativa;
  } catch (err) {
    if (!avisouInvalida) {
      // Sem a chave no log: só o código do erro do SDK.
      console.error("thelinkpays: configuração inválida, usando o plano manual", (err as { code?: string }).code ?? "");
      avisouInvalida = true;
    }
    return cobrancaManual;
  }
}

let atual: Cobranca = cobrancaManual;

/** Define a cobrança do pedido (middleware em index.ts; testes usam direto). */
export function usarCobranca(c: Cobranca): void {
  atual = c;
}

export function cobrancaAtual(): Cobranca {
  return atual;
}

/**
 * Conta do tenant no thelinkpays, guardada em `tenants.conta_id`: um id
 * aleatório gerado na criação (tenants antigos guardam o slug da criação).
 * Não muda quando o dono troca o slug. O piloto sem linha usa o tenant_id.
 */
export async function contaDoTenant(tenant: string): Promise<string> {
  const row = await get<{ conta_id: string }>("SELECT conta_id FROM tenants WHERE tenant_id = ?", [tenant]).catch(() => null);
  return row?.conta_id || tenant;
}
