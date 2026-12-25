/**
 * Limite de tentativas guardado no D1 (tabela `tentativas_login`).
 *
 * Serve ao login (PIN e senha), ao cadastro em /comecar e às rotas públicas.
 * Cada chave tem uma janela: passou de `max` tentativas dentro dela, a chave
 * fica bloqueada por `bloqueioMs`. Cada bloqueio seguido dobra o anterior (até
 * 24 h); a chave só volta do zero 24 h depois do último bloqueio, ou quando o
 * login dá certo (`limparTentativas`).
 *
 * Use `tentar` ANTES de conferir a senha: ele conta a tentativa e responde se
 * ela pode seguir numa instrução só do D1, então uma rajada de pedidos em
 * paralelo não passa do limite. `segundosBloqueado` + `registrarTentativa`
 * (conferir antes, contar depois da falha) continuam para quem ainda usa,
 * mas não aguentam pedidos simultâneos.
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
  /** Teto em 24 h, contado à parte (chave `<chave>|dia`). Segura quem espera a janela vencer entre as rodadas. */
  maxDia?: number;
  /** false: todo bloqueio dura `bloqueioMs` (sem dobrar) e a janela recomeça sozinha. Padrão: true. */
  progressivo?: boolean;
}

const MIN = 60 * 1000;

/** Por tenant (PIN) ou por e-mail (senha): 5 erros em 15 min bloqueiam 15 min. */
export const LIMITE_CONTA: RegraLimite = { max: 5, janelaMs: 15 * MIN, bloqueioMs: 15 * MIN, maxDia: 20 };
/** Por IP, somando todos os logins: 20 erros em 15 min bloqueiam 30 min. */
export const LIMITE_IP: RegraLimite = { max: 20, janelaMs: 15 * MIN, bloqueioMs: 30 * MIN, maxDia: 100 };
/** Cadastros por IP: 5 por hora. */
export const LIMITE_CADASTRO: RegraLimite = { max: 5, janelaMs: 60 * MIN, bloqueioMs: 60 * MIN };
/**
 * Criar algo numa rota pública (agendar, pedir, reservar), por IP e loja: 30 por
 * hora, sem dobrar (muita gente divide o mesmo IP: Wi-Fi da loja, operadora).
 * Conte só depois de validar o pedido, para erro de formulário não pesar.
 */
export const LIMITE_PUBLICO: RegraLimite = { max: 30, janelaMs: 60 * MIN, bloqueioMs: 30 * MIN, progressivo: false };
/** Consultar, cancelar ou remarcar por código + telefone, por IP e loja: 20 em 15 min, sem dobrar. */
export const LIMITE_CONSULTA: RegraLimite = { max: 20, janelaMs: 15 * MIN, bloqueioMs: 15 * MIN, progressivo: false };

const DIA = 24 * 60 * MIN;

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
    for (const k of [chave, `${chave}|dia`]) {
      const row = await ler(k);
      if (row && row.bloqueado_ate > agora) maior = Math.max(maior, row.bloqueado_ate - agora);
    }
  }
  return Math.ceil(maior / 1000);
}

/**
 * Conta uma tentativa numa instrução só (sem ler antes) e devolve a linha nova.
 * `folga` 0: bloqueia ao chegar em `max` (contar depois da falha).
 * `folga` 1: bloqueia ao passar de `max` (contar antes de conferir): a
 * tentativa barrada também conta, então cada rodada tem `max + 1` contagens.
 * Enquanto a chave está bloqueada a tentativa não conta, para o bloqueio não
 * crescer sozinho com pedidos de quem já está barrado.
 */
/** As chaves que uma regra conta: a da janela e, com `maxDia`, a do dia. */
function chavesDa(chave: string, regra: RegraLimite): Array<[string, RegraLimite]> {
  const lista: Array<[string, RegraLimite]> = [[chave, regra]];
  if (regra.maxDia && regra.maxDia > 0) {
    lista.push([`${chave}|dia`, { max: regra.maxDia, janelaMs: DIA, bloqueioMs: DIA, progressivo: false }]);
  }
  return lista;
}

async function contar(chave: string, regra: RegraLimite, agora: number, folga: 0 | 1): Promise<Linha | null> {
  const max = Math.max(1, Math.floor(regra.max));
  // Valores do SQL abaixo: ?1 chave, ?2 agora, ?3 max, ?4 bloqueio, ?5 janela, ?6 dia, ?7 folga, ?8 progressivo.
  const recomeca = "(((tentativas < ?3 + ?7 OR ?8 = 0) AND ?2 - janela_inicio > ?5) OR (bloqueado_ate > 0 AND ?2 > bloqueado_ate + ?6))";
  const bloqueada = "(bloqueado_ate > ?2)";
  const nova = `(CASE WHEN ${bloqueada} THEN tentativas WHEN ${recomeca} THEN 1 ELSE tentativas + 1 END)`;
  const dispara = `(NOT ${bloqueada} AND ${nova} % (?3 + ?7) = 0)`;
  const duracao = `(CASE WHEN ?8 = 0 THEN ?4 ELSE MIN(?4 << MIN(${nova} / (?3 + ?7) - 1, 20), ?6) END)`;
  const sql = `INSERT INTO tentativas_login (chave, tentativas, janela_inicio, bloqueado_ate)
    VALUES (?1, 1, ?2, CASE WHEN 1 % (?3 + ?7) = 0 THEN ?2 + ?4 ELSE 0 END)
    ON CONFLICT(chave) DO UPDATE SET
      bloqueado_ate = CASE WHEN ${dispara} THEN ?2 + ${duracao}
                           WHEN ${bloqueada} THEN bloqueado_ate
                           WHEN ${recomeca} THEN 0 ELSE bloqueado_ate END,
      janela_inicio = CASE WHEN NOT ${bloqueada} AND ${recomeca} THEN ?2 ELSE janela_inicio END,
      tentativas = ${nova}
    RETURNING tentativas, janela_inicio, bloqueado_ate`;
  const row = await get<Linha>(sql, [chave, agora, max, Math.floor(regra.bloqueioMs), Math.floor(regra.janelaMs), DIA, folga, regra.progressivo === false ? 0 : 1]);
  return row ?? null;
}

/** Conta uma falha (login errado, ou um cadastro feito). Bloqueia ao chegar no máximo. */
export async function registrarTentativa(chave: string, regra: RegraLimite, agora: number = Date.now()): Promise<void> {
  for (const [k, r] of chavesDa(chave, regra)) await contar(k, r, agora, 0);
}

/**
 * Conta a tentativa ANTES de fazer a coisa e diz se ela pode seguir.
 * Devolve 0 quando pode, ou os segundos de espera (responda 429). Conta em
 * todas as chaves, mesmo quando uma já barrou, para o IP não escapar.
 * Login certo: chame `limparTentativas` na chave da conta.
 */
export async function tentar(regras: Array<[string, RegraLimite]>, agora: number = Date.now()): Promise<number> {
  let espera = 0;
  for (const [chave, regra] of regras) {
    for (const [k, r] of chavesDa(chave, regra)) {
      const row = await contar(k, r, agora, 1);
      if (row && row.bloqueado_ate > agora) espera = Math.max(espera, row.bloqueado_ate - agora);
    }
  }
  return Math.ceil(espera / 1000);
}

/** Desfaz uma tentativa contada por `tentar` que não deve pesar (ex.: pedido inválido antes de conferir nada). */
export async function devolverTentativa(chave: string): Promise<void> {
  await run(
    "UPDATE tentativas_login SET tentativas = MAX(tentativas - 1, 0) WHERE chave = ? AND bloqueado_ate = 0",
    [chave],
  ).catch(() => undefined);
}

/** Login certo: zera a chave da conta (o IP continua contando). */
export async function limparTentativas(chave: string): Promise<void> {
  await run("DELETE FROM tentativas_login WHERE chave IN (?, ?)", [chave, `${chave}|dia`]).catch(() => undefined);
}

export function mensagemBloqueio(segundos: number): string {
  const minutos = Math.max(1, Math.ceil(segundos / 60));
  return `Muitas tentativas. Tente de novo em ${minutos} minuto${minutos === 1 ? "" : "s"}.`;
}
