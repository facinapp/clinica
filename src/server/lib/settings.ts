/**
 * Configurações da clínica — uma linha por tenant na tabela `configuracoes`.
 *
 * Horários: JSON por dia da semana (0 = domingo):
 *   { "0": { "aberto": false, "inicio": "07:00", "fim": "21:00" }, ... }
 * Sem linha no banco, valem os padrões: seg–sex 07:00–19:00, sábado
 * 08:00–12:00, domingo fechado, antecedência mínima 60 min, intervalo
 * entre horários 30 min. A /agendar e a disponibilidade leem daqui.
 */
import { get, query, run } from "../db.ts";
import { isValidTimeBR } from "../../shared/format.ts";

export interface DiaHorario {
  aberto: boolean;
  inicio: string;
  fim: string;
}

export type Horarios = Record<string, DiaHorario>;

export type SinalTipo = "nenhum" | "fixo" | "percentual";

export interface Settings {
  nome: string;
  whatsapp: string;
  endereco: string;
  antecedencia_minima_min: number;
  intervalo_min: number;
  horarios: Horarios;
  /** Janelas de lembrete em minutos antes do horário (padrão: 1 dia e 2h). */
  lembrete_janelas: number[];
  /** Dias sem visita para entrar na lista "Hora de voltar" (padrão 30). */
  retorno_dias: number;
  /** Sinal via Pix: nenhum | fixo (R$) | percentual do total. */
  sinal_tipo: SinalTipo;
  sinal_valor: number;
  /** Pix da própria clínica. Sem chave, a agenda não mostra Pix. */
  pix_chave: string;
  pix_nome: string;
  pix_cidade: string;
}

export const DIAS_SEMANA = [
  "Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira",
  "Quinta-feira", "Sexta-feira", "Sábado",
];

export function defaultHorarios(): Horarios {
  const horarios: Horarios = {};
  for (let d = 0; d <= 6; d++) {
    if (d === 0) horarios["0"] = { aberto: false, inicio: "07:00", fim: "19:00" };
    else if (d === 6) horarios["6"] = { aberto: true, inicio: "08:00", fim: "12:00" };
    else horarios[String(d)] = { aberto: true, inicio: "07:00", fim: "19:00" };
  }
  return horarios;
}

export function defaultSettings(): Settings {
  return {
    nome: "",
    whatsapp: "",
    endereco: "",
    antecedencia_minima_min: 60,
    intervalo_min: 30,
    horarios: defaultHorarios(),
    lembrete_janelas: [1440, 120],
    retorno_dias: 30,
    sinal_tipo: "nenhum",
    sinal_valor: 0,
    pix_chave: "",
    pix_nome: "",
    pix_cidade: "",
  };
}

/** Janelas válidas: 15 min a 7 dias, no máximo 3, sem repetir, em ordem. */
export function parseLembreteJanelas(value: unknown): number[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length === 0 || value.length > 3) return null;
  const nums = value.map((v) => Number(v));
  if (nums.some((n) => !Number.isInteger(n) || n < 15 || n > 60 * 24 * 7)) return null;
  return [...new Set(nums)].sort((a, b) => b - a);
}

export function parseSinalTipo(value: unknown): SinalTipo | null {
  return value === "nenhum" || value === "fixo" || value === "percentual" ? value : null;
}

/** Valida um objeto de horários vindo do cliente. Devolve null quando inválido. */
export function parseHorarios(value: unknown): Horarios | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const out: Horarios = {};
  for (let d = 0; d <= 6; d++) {
    const dia = (value as Record<string, unknown>)[String(d)];
    if (typeof dia !== "object" || dia === null) return null;
    const aberto = (dia as Record<string, unknown>).aberto;
    const inicio = (dia as Record<string, unknown>).inicio;
    const fim = (dia as Record<string, unknown>).fim;
    if (typeof aberto !== "boolean" || typeof inicio !== "string" || typeof fim !== "string") return null;
    if (!isValidTimeBR(inicio) || !isValidTimeBR(fim)) return null;
    if (inicio >= fim) return null;
    out[String(d)] = { aberto, inicio, fim };
  }
  return out;
}

async function nomeDoTenant(tenant: string): Promise<string> {
  const row = await get<{ nome: string }>(
    "SELECT nome FROM tenants WHERE tenant_id = ?",
    [tenant],
  ).catch(() => null);
  return (row?.nome ?? "").trim();
}

export async function getSettings(tenant: string): Promise<Settings> {
  const row = await get<{
    nome: string; whatsapp: string; endereco: string;
    antecedencia_minima_min: number; intervalo_min: number; horarios: string;
    lembrete_janelas: string; retorno_dias: number; sinal_tipo: string;
    sinal_valor: number; pix_chave: string; pix_nome: string; pix_cidade: string;
  }>(
    `SELECT nome, whatsapp, endereco, antecedencia_minima_min, intervalo_min, horarios,
            lembrete_janelas, retorno_dias, sinal_tipo, sinal_valor,
            pix_chave, pix_nome, pix_cidade
     FROM configuracoes WHERE tenant_id = ?`,
    [tenant],
  )
    .catch(() => null);
  const base = defaultSettings();
  const fallbackNome = await nomeDoTenant(tenant);
  if (!row) return { ...base, nome: fallbackNome };
  const parsed = parseHorarios(safeJson(row.horarios));
  const janelas = parseLembreteJanelas(safeJson(row.lembrete_janelas));
  const nomeCfg = (row.nome ?? "").trim();
  return {
    nome: nomeCfg || fallbackNome,
    whatsapp: row.whatsapp ?? "",
    endereco: row.endereco ?? "",
    antecedencia_minima_min: Number.isFinite(row.antecedencia_minima_min) ? row.antecedencia_minima_min : base.antecedencia_minima_min,
    intervalo_min: Number.isFinite(row.intervalo_min) ? row.intervalo_min : base.intervalo_min,
    horarios: parsed ?? base.horarios,
    lembrete_janelas: janelas ?? base.lembrete_janelas,
    retorno_dias: Number.isFinite(row.retorno_dias) && row.retorno_dias > 0 ? row.retorno_dias : base.retorno_dias,
    sinal_tipo: parseSinalTipo(row.sinal_tipo) ?? base.sinal_tipo,
    sinal_valor: Number.isFinite(row.sinal_valor) && row.sinal_valor >= 0 ? row.sinal_valor : 0,
    pix_chave: row.pix_chave ?? "",
    pix_nome: row.pix_nome ?? "",
    pix_cidade: row.pix_cidade ?? "",
  };
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text || "{}");
  } catch {
    return {};
  }
}

export async function saveSettings(tenant: string, settings: Settings): Promise<void> {
  await run(
    `INSERT INTO configuracoes (tenant_id, nome, whatsapp, endereco, antecedencia_minima_min, intervalo_min, horarios, lembrete_janelas, retorno_dias, sinal_tipo, sinal_valor, pix_chave, pix_nome, pix_cidade, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(tenant_id) DO UPDATE SET
       nome = excluded.nome, whatsapp = excluded.whatsapp, endereco = excluded.endereco,
       antecedencia_minima_min = excluded.antecedencia_minima_min,
       intervalo_min = excluded.intervalo_min, horarios = excluded.horarios,
       lembrete_janelas = excluded.lembrete_janelas, retorno_dias = excluded.retorno_dias,
       sinal_tipo = excluded.sinal_tipo, sinal_valor = excluded.sinal_valor,
       pix_chave = excluded.pix_chave, pix_nome = excluded.pix_nome, pix_cidade = excluded.pix_cidade,
       updated_at = datetime('now')`,
    [tenant, settings.nome, settings.whatsapp, settings.endereco,
     settings.antecedencia_minima_min, settings.intervalo_min, JSON.stringify(settings.horarios),
     JSON.stringify(settings.lembrete_janelas), settings.retorno_dias, settings.sinal_tipo,
     settings.sinal_valor, settings.pix_chave, settings.pix_nome, settings.pix_cidade],
  );
}

/** Dia da semana (0 = domingo) de uma data AAAA-MM-DD, no calendário local. */
export function weekdayOf(dateISO: string): number {
  const [y, m, d] = dateISO.split("-").map(Number);
  return new Date(y, m - 1, d, 12).getDay();
}

/** Horário de funcionamento de um dia, ou null quando a clínica fecha nesse dia. */
export function horarioDoDia(settings: Settings, dateISO: string): DiaHorario | null {
  const dia = settings.horarios[String(weekdayOf(dateISO))];
  if (!dia || !dia.aberto) return null;
  return dia;
}

/** Dias da semana (0-6) em que o profissional está de folga fixa. */
export async function folgasDoProfissional(tenant: string, profissionalId: number): Promise<number[]> {
  const rows = await query<{ dia_semana: number }>(
    "SELECT dia_semana FROM folgas_profissional WHERE tenant_id = ? AND profissional_id = ?",
    [tenant, profissionalId],
  );
  return rows.map((r) => r.dia_semana);
}

/** O profissional está de folga fixa neste dia? */
export async function isFolga(tenant: string, profissionalId: number, dateISO: string): Promise<boolean> {
  const folgas = await folgasDoProfissional(tenant, profissionalId);
  return folgas.includes(weekdayOf(dateISO));
}

/**
 * Nome da clínica nas mensagens e telas: o das configurações (ou do
 * cadastro). FACIN_SHOP_NAME do Worker só vale para o tenant piloto
 * (`default`): numa clínica cadastrada, o paciente veria o nome de outra.
 */
export function nomeDaLoja(
  tenant: string, settings: Settings, env: Record<string, unknown> | undefined,
): string {
  if (settings.nome) return settings.nome;
  if (tenant === "default") {
    return (typeof env?.FACIN_SHOP_NAME === "string" && env.FACIN_SHOP_NAME) || "Clínica Piloto";
  }
  return "Sua clínica";
}

/**
 * Pix da clínica: o das configurações. As variáveis FACIN_PIX_* do Worker
 * só valem para o tenant piloto (`default`), nunca para uma clínica
 * cadastrada: o paciente dela pagaria no Pix de outra pessoa.
 */
export function pixDaLoja(
  settings: Settings, tenant: string, env: Record<string, unknown> | undefined, nomeLoja: string,
): { chave: string; nome: string; cidade: string } | null {
  if (settings.pix_chave) {
    return { chave: settings.pix_chave, nome: settings.pix_nome || nomeLoja, cidade: settings.pix_cidade || "BRASIL" };
  }
  if (tenant === "default" && typeof env?.FACIN_PIX_CHAVE === "string" && env.FACIN_PIX_CHAVE) {
    return {
      chave: env.FACIN_PIX_CHAVE,
      nome: (typeof env.FACIN_PIX_NOME === "string" && env.FACIN_PIX_NOME) || nomeLoja,
      cidade: (typeof env.FACIN_PIX_CIDADE === "string" && env.FACIN_PIX_CIDADE) || "BRASIL",
    };
  }
  return null;
}

export { chavePixValida } from "../core/pix.ts";
