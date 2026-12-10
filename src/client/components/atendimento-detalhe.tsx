import { useState } from "preact/hooks";
import { api, mensagemErro, type Atendimento } from "../api";
import { formatBRL, formaPagamento } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { Card } from "./ui/card";
import { ScreenState } from "./ui/screen-state";
import { StatusPill } from "./ui/status-pill";

interface Detalhe extends Atendimento {
  visita_id?: number | null;
  faturamento?: { id: number; status: string; total: number; pago: number } | null;
}

export function AtendimentoDetalhe(props: { id: number; ir: Ir }) {
  const recurso = useResource(
    () => api<Detalhe>("GET", `/api/owner/atendimentos/${props.id}`),
    String(props.id),
  );
  const [erro, setErro] = useState("");
  const [forma, setForma] = useState("pix");
  const a = recurso.data;

  async function agir(status: string) {
    if (!a) return;
    setErro("");
    try {
      const body: Record<string, string> = { status };
      if (status === "concluido") body.forma_pagamento = forma;
      if (status === "cancelado") body.cancellation_reason = "Cancelado no painel";
      await api("PATCH", `/api/owner/atendimentos/${a.id}/status`, body);
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function checkIn() {
    if (!a) return;
    setErro("");
    try {
      await api("POST", `/api/owner/atendimentos/${a.id}/check-in`);
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "atendimentos" })}>Voltar</button>
      <ScreenState carregando={recurso.carregando} erro={recurso.erro} onRetry={recurso.reload} vazio={false}>
        {a && (
          <>
            <div class="screen-head">
              <h1 class="screen-title">{a.paciente_name || "Atendimento"}</h1>
              <StatusPill status={a.status} />
            </div>
            <p class="screen-lead font-mono">{a.identifier}{a.senha ? ` · senha ${a.senha}` : ""}</p>
            {erro && <p class="banner-erro" role="alert">{erro}</p>}
            <Card>
              <p class="row-title">{a.tipo_name || "Atendimento"}</p>
              <p class="row-detail">{a.profissional_name}</p>
              <p class="row-detail">{a.scheduled_date.split("-").reverse().join("/")} às {a.start_time}</p>
              <p class="row-title" style={{ marginTop: 8 }}>{formatBRL(a.total)}</p>
              {a.forma_pagamento && <p class="row-detail">{formaPagamento(a.forma_pagamento)}</p>}
              {a.paciente_alergias && <p class="alerta-alergia">Alergias: {a.paciente_alergias}</p>}
              {a.observacoes && <p class="row-detail">{a.observacoes}</p>}
            </Card>
            {a.faturamento && (
              <Card style={{ marginTop: 12 }}>
                <p class="row-title">Faturamento</p>
                <p class="row-detail">Total {formatBRL(a.faturamento.total)} · pago {formatBRL(a.faturamento.pago)}</p>
              </Card>
            )}
            <div class="action-col">
              {a.status === "agendado" && (
                <button type="button" class="btn-primary" onClick={checkIn}>Fazer check-in</button>
              )}
              {a.status === "aguardando" && (
                <button type="button" class="btn-primary" onClick={() => agir("em_atendimento")}>Chamar para atendimento</button>
              )}
              {(a.status === "aguardando" || a.status === "em_atendimento") && (
                <>
                  <label class="label" htmlFor="forma">Pagamento para concluir</label>
                  <select id="forma" class="field" value={forma} onChange={(e) => setForma((e.target as HTMLSelectElement).value)}>
                    <option value="pix">Pix</option>
                    <option value="dinheiro">Dinheiro</option>
                    <option value="cartao">Cartão</option>
                  </select>
                  <button type="button" class="btn-secondary" onClick={() => props.ir({ nome: "prontuario-visita", id: a.id })}>
                    Abrir prontuário
                  </button>
                </>
              )}
              {a.paciente_id > 0 && (
                <button type="button" class="btn-secondary" onClick={() => props.ir({ nome: "paciente", id: a.paciente_id })}>
                  Ver paciente
                </button>
              )}
              {a.status === "agendado" && (
                <button type="button" class="btn-secondary" onClick={() => agir("faltou")}>Marcar falta</button>
              )}
              {a.status !== "cancelado" && a.status !== "concluido" && (
                <button type="button" class="btn-secondary" onClick={() => agir("cancelado")}>Cancelar atendimento</button>
              )}
            </div>
          </>
        )}
      </ScreenState>
    </section>
  );
}
