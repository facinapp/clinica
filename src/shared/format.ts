/** Formatação pt-BR compartilhada entre cliente e servidor (funções puras). */

export function digitsOnly(value: string): string {
  return (value ?? "").replace(/\D/g, "");
}

/**
 * Máscara de telefone brasileiro: (00) 00000-0000.
 * Aceita parcial enquanto o usuário digita; 10 dígitos viram (00) 0000-0000.
 */
export function formatPhoneBR(value: string): string {
  const d = digitsOnly(value).slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

/** Telefone válido para agendar: DDD + 8 ou 9 dígitos. */
export function isValidPhoneBR(value: string): boolean {
  const d = digitsOnly(value);
  if (d.length !== 10 && d.length !== 11) return false;
  const ddd = Number(d.slice(0, 2));
  return ddd >= 11 && ddd <= 99;
}

/**
 * Máscara de data brasileira: DD/MM/AAAA.
 * Aceita parcial enquanto o usuário digita. Nunca depende do locale do
 * navegador — o input nativo type="date" renderiza MM/DD/AAAA em celular
 * en-US, e 06/12/2026 virava 12 de junho na tela.
 */
export function formatDateBR(value: string): string {
  const d = digitsOnly(value).slice(0, 8);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

/** "DD/MM/AAAA" -> "AAAA-MM-DD", ou null se a data não existir no calendário. */
export function parseDateBR(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((value ?? "").trim());
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 2100) return null;
  const daysInMonth = new Date(year, month, 0).getDate();
  if (day > daysInMonth) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** "AAAA-MM-DD" -> "DD/MM/AAAA". Vazio/inválido devolve "". */
export function formatISODateBR(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso ?? "").trim());
  if (!m) return "";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * Máscara de hora 24h: HH:MM. Aceita parcial enquanto o usuário digita.
 * O input nativo type="time" mostra AM/PM em celular en-US.
 */
export function formatTimeBR(value: string): string {
  const d = digitsOnly(value).slice(0, 4);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  return `${d.slice(0, 2)}:${d.slice(2)}`;
}

/** Hora 24h válida: HH 00-23, MM 00-59. */
export function isValidTimeBR(value: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec((value ?? "").trim());
  if (!m) return false;
  return Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

export function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

/** Data ISO "AAAA-MM-DD" válida no calendário? */
export function isValidDateBR(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((value ?? "").trim());
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || year < 1900 || year > 2100) return false;
  return day <= new Date(year, month, 0).getDate();
}

/** Minutos desde 00:00 -> "HH:MM" (24h). */
export function minutesToTime(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/**
 * Máscara de placa: ABC1D23 (Mercosul) ou ABC-1234 (antiga).
 * Aceita parcial enquanto o usuário digita; devolve sempre maiúscula.
 */
export function formatPlacaBR(value: string): string {
  const clean = (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);
  if (clean.length === 0) return "";
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)}-${clean.slice(3)}`;
}

/** Placa válida: Mercosul ABC1D23 ou antiga ABC-1234 / ABC1234. */
export function isValidPlacaBR(value: string): boolean {
  const clean = (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return /^[A-Z]{3}[0-9][A-Z][0-9]{2}$/.test(clean) || /^[A-Z]{3}[0-9]{4}$/.test(clean);
}

/** Normaliza a placa para guardar: ABC1D23, sem hífen, maiúscula. */
export function normalizePlacaBR(value: string): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 7);
}
