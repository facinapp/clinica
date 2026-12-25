import { api, mensagemErro, getToken, getTenant } from "../api";
import { formatBRL, formatPhoneBR } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { Card } from "./ui/card";
import { ScreenState } from "./ui/screen-state";
import { useState } from "preact/hooks";

interface Evento {
  tipo?: string;
  data?: string;
  identifier?: string;
  valor?: number;
  forma?: string;
  visita?: { diagnostico?: string };
}

interface Detalhe {
  id: number;
  name: string;
  mrn: string;
  phone: string;
  email?: string;
  alergias?: string;
  observacoes?: string;
  timeline?: Evento[];
  nao_receber_whatsapp?: number;
  consentimento_em?: string;
  consentimento_origem?: string;
}

export function PacienteDetalhe(props: { id: number; ir: Ir }) {
  const recurso = useResource(
    () => api<Detalhe>("GET", `/api/owner/pacientes/${props.id}`),
    String(props.id),
  );
  const [erro, setErro] = useState("");
  const p = recurso.data;
  const timeline = p?.timeline ?? [];

  async function registrarConsentimento() {
    setErro("");
    if (!window.confirm("O paciente autorizou agora a clínica a usar os dados dele, inclusive os de saúde?")) return;
    try {
      await api("POST", `/api/owner/pacientes/${props.id}/consentimento`, { termo_aceito: true });
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  // O paciente retirou a autorização (LGPD art. 8º §5º).
  async function revogarConsentimento() {
    setErro("");
    if (!window.confirm("Registrar que o paciente revogou a autorização do uso dos dados?")) return;
    try {
      await api("DELETE", `/api/owner/pacientes/${props.id}/consentimento`);
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  // Pedido do titular (LGPD art. 18): baixa tudo o que a clínica guarda dele.
  async function exportar() {
    setErro("");
    try {
      const headers: Record<string, string> = {};
      const token = getToken();
      const tenant = getTenant();
      if (token) headers.authorization = `Bearer ${token}`;
      if (tenant) headers["x-facin-tenant"] = tenant;
      const res = await fetch(`/api/owner/pacientes/${props.id}/exportar`, { headers });
      if (!res.ok) throw new Error("Não foi possível exportar. Entre de novo e tente outra vez.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `paciente-${p?.mrn || props.id}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function apagar() {
    setErro("");
    if (!p) return;
    if (!window.confirm(`Excluir ${p.name}? O cadastro some da lista e perde telefone e e-mail; os atendimentos em aberto são cancelados. O prontuário fica guardado por lei (20 anos), só para consulta e exportação.`)) return;
    try {
      await api("DELETE", `/api/owner/pacientes/${props.id}`, { confirmar: true });
      props.ir({ nome: "pacientes" });
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function optOut(valor: boolean) {
    setErro("");
    try {
      await api("POST", `/api/owner/pacientes/${props.id}/opt-out`, { nao_receber_whatsapp: valor });
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "pacientes" })}>Voltar</button>
      <ScreenState carregando={recurso.carregando} erro={recurso.erro} onRetry={recurso.reload} vazio={false}>
        {p && (
          <>
            <h1 class="screen-title">{p.name}</h1>
            <p class="screen-lead"><span class="font-mono">{p.mrn}</span> · {formatPhoneBR(p.phone)}</p>
            {erro && <p class="banner-erro" role="alert">{erro}</p>}
            {p.alergias ? <p class="alerta-alergia">Alergias: {p.alergias}</p> : null}
            {p.observacoes ? <p class="row-detail">{p.observacoes}</p> : null}
            <p class="row-detail">
              {p.consentimento_em
                ? `Autorização dos dados registrada em ${p.consentimento_em} (${p.consentimento_origem === "painel" ? "na clínica" : "no agendamento"}).`
                : p.consentimento_origem === "revogado"
                  ? "O paciente revogou a autorização do uso dos dados."
                  : "Autorização do uso dos dados ainda não registrada."}
            </p>
            <div class="action-col">
              <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "paciente-editar", id: p.id })}>
                Editar paciente
              </button>
              <button type="button" class="btn-secondary" onClick={() => optOut(!p.nao_receber_whatsapp)}>
                {p.nao_receber_whatsapp ? "Voltar a receber WhatsApp" : "Não receber WhatsApp"}
              </button>
              {!p.consentimento_em && (
                <button type="button" class="btn-secondary" onClick={registrarConsentimento}>
                  Registrar autorização do paciente
                </button>
              )}
              {p.consentimento_em && (
                <button type="button" class="btn-secondary" onClick={revogarConsentimento}>
                  Registrar revogação da autorização
                </button>
              )}
              <button type="button" class="btn-secondary" onClick={exportar}>
                Exportar dados do paciente (JSON)
              </button>
              <button type="button" class="btn-secondary" style={{ color: "#8B1D1D" }} onClick={apagar}>
                Excluir paciente (o prontuário fica guardado)
              </button>
            </div>
            <h2 class="section-title">Linha do tempo</h2>
            {timeline.length === 0 && (
              <p class="row-detail">Sem visitas, pagamentos ou faltas ainda.</p>
            )}
            {timeline.map((item, i) => (
              <Card key={`${item.data ?? ""}-${i}`} style={{ marginBottom: 8 }}>
                <p class="row-detail">{item.data}</p>
                {item.tipo === "visita" && <p class="row-title">Visita · {item.visita?.diagnostico || "sem diagnóstico"}</p>}
                {item.tipo === "pagamento" && <p class="row-title">Pagamento · {formatBRL(Number(item.valor))} ({item.forma})</p>}
                {item.tipo === "falta" && <p class="row-title" style={{ color: "#8B1D1D" }}>Falta · {item.identifier}</p>}
              </Card>
            ))}
          </>
        )}
      </ScreenState>
    </section>
  );
}
