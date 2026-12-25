/**
 * Limite de tentativas guardado no D1 (tabela `tentativas_login`).
 *
 * Serve ao login (PIN e senha) e ao cadastro em /comecar. Cada chave tem uma
 * janela: passou de `max` falhas dentro dela, a chave fica bloqueada por
 * `bloqueioMs`. Um login certo limpa a chave do PIN ou da senha.
 *
 * Não é à prova de corrida (dois pedidos ao mesmo tempo podem contar como
 * um), mas transforma "10 mil PINs em minutos" em "5 por quarto de hora".
 *
 * NÚCLEO COMUM (src/server/core/): igual nos 20 apps facin. Não edite aqui
 * num app: edite na barbearia e rode `node scripts/sincronizar-core.mjs`.
 * O teste core/core.test.ts falha se a cópia divergir.
 */
import { get, run } from "../db.js";

export interface RegraLimite {
  max: number;
  janelaMs: number;
  bloqueioMs: number;
}

const MIN = 60 * 1000;

/** Por tenant (PIN) ou por e-mail (senha): 5 erros em 15 min bloqueiam 15 min. */
export const LIMITE_CONTA: RegraLimite = { max: 5, janelaMs: 15 * MIN, bloqueioMs: 15 * MIN };
/** Por IP, somando todos os logins: 20 erros em 15 min bloqueiam 30 min. */
export const LIMITE_IP: RegraLimite = { max: 20, janelaMs: 15 * MIN, bloqueioMs: 30 * MIN };
/** Cadastros por IP: 5 por hora. */
export const LIMITE_CADASTRO: RegraLimite = { max: 5, janelaMs: 60 * MIN, bloqueioMs: 60 * MIN };

/** IP do pedido no Worker (Cloudflare preenche `cf-connecting-ip`). */
export function ipDoPedido(c: { req?: { header?: (name: string) => string | undefined } }): string {
  const ip = c.req?.header?.("cf-connecting-ip") ?? c.req?.header?.("x-real-ip") ?? "";
  return ip.trim().slice(0, 64) || "sem-ip";
}

interface Linha {
  tentativas: number;
  janela_inicio: number;
  bloqueado_ate: number;
}

async function ler(chave: string): Promise<Linha | null> {
  const row = await get<Linha>(
    "SELECT tentativas, janela_inicio, bloqueado_ate FROM tentativas_login WHERE chave = ?", [chave],
  ).catch(() => null);
  return row ?? null;
}

/** Segundos que faltam de bloqueio para estas chaves (0 = liberado). */
export async function segundosBloqueado(chaves: string[], agora: number = Date.now()): Promise<number> {
  let maior = 0;
  for (const chave of chaves) {
    const row = await ler(chave);
    if (row && row.bloqueado_ate > agora) maior = Math.max(maior, row.bloqueado_ate - agora);
  }
  return Math.ceil(maior / 1000);
}

/** Conta uma tentativa (falha no login, ou um cadastro). Bloqueia ao passar do máximo. */
export async function registrarTentativa(chave: string, regra: RegraLimite, agora: number = Date.now()): Promise<void> {
  const row = await ler(chave);
  const novaJanela = !row || agora - row.janela_inicio > regra.janelaMs;
  const tentativas = novaJanela ? 1 : row.tentativas + 1;
  const inicio = novaJanela ? agora : row.janela_inicio;
  const bloqueadoAte = tentativas >= regra.max ? agora + regra.bloqueioMs : (row?.bloqueado_ate ?? 0);
  await run(
    `INSERT INTO tentativas_login (chave, tentativas, janela_inicio, bloqueado_ate) VALUES (?, ?, ?, ?)
     ON CONFLICT(chave) DO UPDATE SET tentativas = excluded.tentativas,
       janela_inicio = excluded.janela_inicio, bloqueado_ate = excluded.bloqueado_ate`,
    [chave, tentativas, inicio, bloqueadoAte],
  );
}

/** Login certo: zera a chave da conta (o IP continua contando). */
export async function limparTentativas(chave: string): Promise<void> {
  await run("DELETE FROM tentativas_login WHERE chave = ?", [chave]).catch(() => undefined);
}

export function mensagemBloqueio(segundos: number): string {
  const minutos = Math.max(1, Math.ceil(segundos / 60));
  return `Muitas tentativas. Tente de novo em ${minutos} minuto${minutos === 1 ? "" : "s"}.`;
}
