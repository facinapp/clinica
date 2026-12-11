/**
 * Plano da clínica: contador de atendimentos concluídos, carência de 72h
 * e recursos do plano pago. O incremento acontece só na conclusão e uma
 * vez por atendimento. A diária de observação não é outro atendimento.
 */
import { db, get, query, run } from "../db.ts";
import {
  MARCA_PUBLICA, MSG_PAUSA_CRIACAO, PLG,
} from "./plg-config.ts";

export { MARCA_PUBLICA, MSG_PAUSA_CRIACAO, PLG };

export type PlanoNome = "gratis" | "pago";
export type FasePlano = "livre" | "aviso" | "carencia" | "pausado" | "pago";

export interface PlanoRow {
  tenant_id: string;
  plano: string;
  ativado_em: string | null;
  origem: string;
  carencia_mes: string | null;
  carencia_inicio: string | null;
  carencia_ate: string | null;
  profissionais_extras: number;
}

export interface EstadoPlano {
  plano: PlanoNome;
  origem: string;
  ativado_em: string | null;
  mes: string;
  uso: number;
  teto: number | null;
  fase: FasePlano;
  pode_criar: boolean;
  aviso: boolean;
  carencia_ate: string | null;
  carencia_ate_texto: string | null;
  mostrar_marca: boolean;
  marca: string;
  aviso_texto: string;
  usuarios_gratis: number;
  profissionais_saude_inclusos: number;
  profissionais_extras: number;
  proposta: {
    mensal: number;
    anual_por_mes: number;
    profissional_extra: number;
  };
  recursos: {
    relatorios: boolean;
    caixa_avancado: boolean;
    fila_unificada: boolean;
    hora_de_voltar: boolean;
  };
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenant_plano (
  tenant_id TEXT PRIMARY KEY,
  plano TEXT NOT NULL DEFAULT 'gratis',
  ativado_em TEXT,
  origem TEXT NOT NULL DEFAULT 'manual',
  carencia_mes TEXT,
  carencia_inicio TEXT,
  carencia_ate TEXT,
  profissionais_extras INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS uso_mensal (
  tenant_id TEXT NOT NULL,
  mes TEXT NOT NULL,
  atendimentos INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, mes)
);
CREATE TABLE IF NOT EXISTS uso_conclusoes (
  tenant_id TEXT NOT NULL,
  atendimento_id INTEGER NOT NULL,
  mes TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (tenant_id, atendimento_id)
);
`;

let schemaPronto = false;

export async function ensurePlgSchema(): Promise<void> {
  if (schemaPronto) return;
  await db().exec(SCHEMA);
  schemaPronto = true;
}

/** Mês AAAA-MM no fuso de São Paulo. Sem horário de verão desde 2019. */
export function mesSaoPaulo(agora: Date = new Date()): string {
  const partes = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).format(agora);
  return partes.slice(0, 7);
}

export function textoQuando(iso: string): string {
  const data = new Date(iso);
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(data);
}

export function avaliarPlano(input: {
  plano: PlanoNome;
  uso: number;
  carenciaMes: string | null;
  carenciaAte: string | null;
  mes: string;
  agora: Date;
  teto?: number;
}): { fase: FasePlano; podeCriar: boolean; aviso: boolean; teto: number | null } {
  if (input.plano === "pago") {
    return { fase: "pago", podeCriar: true, aviso: false, teto: null };
  }
  const teto = input.teto ?? PLG.tetoAtendimentosGratis;
  const aviso = input.uso >= Math.ceil(teto * PLG.avisoAPartirDe);
  if (input.uso < teto) {
    return { fase: aviso ? "aviso" : "livre", podeCriar: true, aviso, teto };
  }
  const desteMes = input.carenciaMes === input.mes && !!input.carenciaAte;
  if (!desteMes) {
    return { fase: "carencia", podeCriar: true, aviso: true, teto };
  }
  const fim = new Date(input.carenciaAte as string).getTime();
  if (fim > input.agora.getTime()) {
    return { fase: "carencia", podeCriar: true, aviso: true, teto };
  }
  return { fase: "pausado", podeCriar: false, aviso: true, teto };
}

function recursosDe(plano: PlanoNome) {
  const pago = plano === "pago";
  return {
    relatorios: pago,
    caixa_avancado: pago,
    fila_unificada: pago,
    hora_de_voltar: pago,
  };
}

async function lerLinha(tenant: string): Promise<PlanoRow | null> {
  return get<PlanoRow>(
    `SELECT tenant_id, plano, ativado_em, origem, carencia_mes, carencia_inicio, carencia_ate, profissionais_extras
     FROM tenant_plano WHERE tenant_id = ?`,
    [tenant],
  );
}

async function usoDoMes(tenant: string, mes: string): Promise<number> {
  const row = await get<{ atendimentos: number }>(
    "SELECT atendimentos FROM uso_mensal WHERE tenant_id = ? AND mes = ?",
    [tenant, mes],
  );
  return Number(row?.atendimentos ?? 0);
}

async function abrirCarencia(tenant: string, mes: string, agora: Date): Promise<void> {
  const inicio = agora.toISOString();
  const ate = new Date(agora.getTime() + PLG.carenciaHoras * 60 * 60 * 1000).toISOString();
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, origem, carencia_mes, carencia_inicio, carencia_ate, profissionais_extras, updated_at)
     VALUES (?, 'gratis', 'manual', ?, ?, ?, 0, datetime('now'))
     ON CONFLICT(tenant_id) DO UPDATE SET
       carencia_mes = excluded.carencia_mes,
       carencia_inicio = excluded.carencia_inicio,
       carencia_ate = excluded.carencia_ate,
       updated_at = datetime('now')`,
    [tenant, mes, inicio, ate],
  );
}

/** Abre a carência uma vez no mês em que o uso chega ao teto. Não reinicia o relógio. */
async function sincronizarCarencia(tenant: string, agora: Date): Promise<void> {
  await ensurePlgSchema();
  const mes = mesSaoPaulo(agora);
  const linha = await lerLinha(tenant);
  if ((linha?.plano ?? "gratis") === "pago") return;
  const uso = await usoDoMes(tenant, mes);
  if (uso < PLG.tetoAtendimentosGratis) return;
  if (linha?.carencia_mes === mes) return;
  await abrirCarencia(tenant, mes, agora);
}

function montarEstado(linha: PlanoRow | null, uso: number, mes: string, agora: Date): EstadoPlano {
  const plano: PlanoNome = linha?.plano === "pago" ? "pago" : "gratis";
  const aval = avaliarPlano({
    plano,
    uso,
    carenciaMes: linha?.carencia_mes ?? null,
    carenciaAte: linha?.carencia_ate ?? null,
    mes,
    agora,
  });
  const carenciaAte = aval.fase === "carencia" || aval.fase === "pausado" ? linha?.carencia_ate ?? null : null;
  const carenciaTexto = carenciaAte ? textoQuando(carenciaAte) : null;
  const avisoTexto = textoDoEstado(aval.fase, uso, aval.teto, carenciaTexto);
  return {
    plano,
    origem: linha?.origem || "manual",
    ativado_em: linha?.ativado_em ?? null,
    mes,
    uso,
    teto: aval.teto,
    fase: aval.fase,
    pode_criar: aval.podeCriar,
    aviso: aval.aviso,
    carencia_ate: carenciaAte,
    carencia_ate_texto: carenciaTexto,
    mostrar_marca: plano !== "pago",
    marca: MARCA_PUBLICA,
    aviso_texto: avisoTexto,
    usuarios_gratis: PLG.usuariosGratis,
    profissionais_saude_inclusos: PLG.profissionaisSaudeInclusosPago + Number(linha?.profissionais_extras ?? 0),
    profissionais_extras: Number(linha?.profissionais_extras ?? 0),
    proposta: {
      mensal: PLG.propostaMensal,
      anual_por_mes: PLG.propostaAnualPorMes,
      profissional_extra: PLG.propostaProfissionalExtra,
    },
    recursos: recursosDe(plano),
  };
}

function textoDoEstado(fase: FasePlano, uso: number, teto: number | null, quando: string | null): string {
  if (fase === "pago") {
    return `Plano pago. ${uso} atendimentos concluídos neste mês, sem limite.`;
  }
  if (fase === "pausado") {
    return "A carência acabou. Novos atendimentos estão pausados. A fila de quem já chegou, o prontuário e o caixa seguem abertos.";
  }
  if (fase === "carencia") {
    return `A clínica chegou a ${teto} atendimentos concluídos neste mês. Tudo segue funcionando até ${quando ?? "o fim da carência"}. Depois disso, novos atendimentos pausam.`;
  }
  if (fase === "aviso") {
    return `${uso} de ${teto} atendimentos concluídos neste mês. O plano grátis avisa a partir daqui.`;
  }
  return `${uso} de ${teto} atendimentos concluídos neste mês.`;
}

export async function lerPlano(tenant: string, agora: Date = new Date()): Promise<EstadoPlano> {
  await sincronizarCarencia(tenant, agora);
  const mes = mesSaoPaulo(agora);
  const linha = await lerLinha(tenant);
  const uso = await usoDoMes(tenant, mes);
  return montarEstado(linha, uso, mes, agora);
}

export async function podeCriarAtendimento(tenant: string, agora: Date = new Date()): Promise<boolean> {
  const estado = await lerPlano(tenant, agora);
  return estado.pode_criar;
}

/**
 * Conta a conclusão do atendimento no mês de São Paulo.
 * A segunda chamada do mesmo atendimento não soma de novo.
 */
export async function registrarConclusao(
  tenant: string,
  atendimentoId: number,
  agora: Date = new Date(),
): Promise<{ contou: boolean; uso: number }> {
  await ensurePlgSchema();
  if (!Number.isInteger(atendimentoId) || atendimentoId <= 0) {
    return { contou: false, uso: 0 };
  }
  const mes = mesSaoPaulo(agora);
  const ins = await run(
    `INSERT INTO uso_conclusoes (tenant_id, atendimento_id, mes) VALUES (?, ?, ?)
     ON CONFLICT(tenant_id, atendimento_id) DO NOTHING`,
    [tenant, atendimentoId, mes],
  );
  const contou = Number(ins.changes ?? 0) > 0;
  if (contou) {
    await run(
      `INSERT INTO uso_mensal (tenant_id, mes, atendimentos) VALUES (?, ?, 1)
       ON CONFLICT(tenant_id, mes) DO UPDATE SET atendimentos = atendimentos + 1`,
      [tenant, mes],
    );
  }
  const uso = await usoDoMes(tenant, mes);
  if (contou) await sincronizarCarencia(tenant, agora);
  return { contou, uso };
}

export async function definirPlano(
  tenant: string,
  plano: PlanoNome,
  agora: Date = new Date(),
): Promise<EstadoPlano> {
  await ensurePlgSchema();
  const ativado = plano === "pago" ? agora.toISOString() : null;
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, ativado_em, origem, profissionais_extras, updated_at)
     VALUES (?, ?, ?, 'manual', 0, datetime('now'))
     ON CONFLICT(tenant_id) DO UPDATE SET
       plano = excluded.plano,
       ativado_em = excluded.ativado_em,
       origem = 'manual',
       updated_at = datetime('now')`,
    [tenant, plano, ativado],
  );
  return lerPlano(tenant, agora);
}

export async function definirProfissionaisExtras(
  tenant: string,
  quantidade: number,
): Promise<EstadoPlano> {
  await ensurePlgSchema();
  const n = Math.max(0, Math.min(30, Math.floor(quantidade)));
  await run(
    `INSERT INTO tenant_plano (tenant_id, plano, origem, profissionais_extras, updated_at)
     VALUES (?, 'gratis', 'manual', ?, datetime('now'))
     ON CONFLICT(tenant_id) DO UPDATE SET
       profissionais_extras = excluded.profissionais_extras,
       updated_at = datetime('now')`,
    [tenant, n],
  );
  return lerPlano(tenant);
}

export async function usoPorTenant(tenant: string, mes: string): Promise<number> {
  await ensurePlgSchema();
  return usoDoMes(tenant, mes);
}

export async function listarUso(tenant: string): Promise<Array<{ mes: string; atendimentos: number }>> {
  await ensurePlgSchema();
  return query<{ mes: string; atendimentos: number }>(
    "SELECT mes, atendimentos FROM uso_mensal WHERE tenant_id = ? ORDER BY mes",
    [tenant],
  );
}
