/** Cliente HTTP mínimo do facin-clinica (fetch + JSON). */

const TOKEN_KEY = "facin_token";
const TENANT_KEY = "facin_tenant";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null, tenant?: string): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
    if (tenant) localStorage.setItem(TENANT_KEY, tenant);
  } catch { /* sem storage — segue sem sessão */ }
}

export function getTenant(): string | null {
  try {
    return localStorage.getItem(TENANT_KEY);
  } catch {
    return null;
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Erro ${res.status}`);
  }
  return data as T;
}

export interface TipoAtendimento {
  id: number;
  name: string;
  description: string;
  duration: number;
  price: number;
  color: string;
}

export interface Profissional {
  id: number;
  name: string;
  especialidade: string;
  registro?: string;
  color?: string;
}

export interface Paciente {
  id: number;
  mrn: string;
  name: string;
  email: string;
  phone: string;
  alergias?: string;
  nao_receber_whatsapp?: number;
}

export interface Atendimento {
  id: number;
  identifier: string;
  paciente_id: number;
  tipo_id: number;
  profissional_id: number;
  scheduled_date: string;
  start_time: string;
  end_time: string;
  status: string;
  origem: string;
  is_encaixe: number;
  senha: string;
  observacoes: string;
  total: number;
  forma_pagamento: string;
  sinal_valor: number;
  sinal_status: string;
  paciente_name?: string;
  paciente_phone?: string;
  paciente_mrn?: string;
  paciente_alergias?: string;
  tipo_name?: string;
  profissional_name?: string;
}

export interface FilaItem {
  id: number;
  atendimento_id: number;
  identifier: string;
  paciente_name: string;
  paciente_phone: string;
  tipo: string;
  janela_min: number | null;
  mensagem: string;
  enviar_apos: string;
  status: string;
  whatsapp_link: string;
  scheduled_date: string;
  start_time: string;
}

export interface Leito {
  id: number;
  codigo: string;
  nome: string;
  status: string;
}
