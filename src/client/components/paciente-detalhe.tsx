import { api, mensagemErro } from "../api";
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
}

export function PacienteDetalhe(props: { id: number; ir: Ir }) {
  const recurso = useResource(
    () => api<Detalhe>("GET", `/api/owner/pacientes/${props.id}`),
    String(props.id),
  );
  const [erro, setErro] = useState("");
  const p = recurso.data;
  const timeline = p?.timeline ?? [];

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
            <div class="action-col">
              <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "paciente-editar", id: p.id })}>
                Editar paciente
              </button>
              <button type="button" class="btn-secondary" onClick={() => optOut(!p.nao_receber_whatsapp)}>
                {p.nao_receber_whatsapp ? "Voltar a receber WhatsApp" : "Não receber WhatsApp"}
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
