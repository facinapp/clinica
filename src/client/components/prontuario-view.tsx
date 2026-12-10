import { useState } from "preact/hooks";
import { api, mensagemErro, type Atendimento } from "../api";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { List, ListRow } from "./ui/list";
import { ScreenState } from "./ui/screen-state";
import { StatusPill } from "./ui/status-pill";

export function ProntuarioView(props: { ir: Ir }) {
  const recurso = useResource(
    () => api<{ atendimentos: Atendimento[] }>("GET", "/api/owner/atendimentos"),
    "prontuario",
  );
  const abertos = (recurso.data?.atendimentos ?? []).filter((a) =>
    a.status === "aguardando" || a.status === "em_atendimento",
  );
  return (
    <section>
      <h1 class="screen-title">Prontuário</h1>
      <p class="screen-lead">Queixa, diagnóstico e receita do atendimento que está na sala.</p>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && abertos.length === 0}
        vazioTitulo="Nenhum prontuário aberto"
        vazioTexto="Faça o check-in e chame o paciente na fila. A visita é registrada aqui e conclui o atendimento."
        vazioAcao="Ir para a fila"
        onVazio={() => props.ir({ nome: "hoje" })}
      >
        <List>
          {abertos.map((a) => (
            <ListRow
              key={a.id}
              titulo={a.paciente_name || a.identifier}
              detalhe={`${a.tipo_name ?? "Atendimento"} · ${a.profissional_name ?? ""}`}
              extra={a.paciente_alergias ? `Alergias: ${a.paciente_alergias}` : undefined}
              aside={<StatusPill status={a.status} />}
              onClick={() => props.ir({ nome: "prontuario-visita", id: a.id })}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}

export function VisitaForm(props: { id: number; ir: Ir }) {
  const atendimento = useResource(
    () => api<Atendimento>("GET", `/api/owner/atendimentos/${props.id}`),
    `visita-${props.id}`,
  );
  const [queixa, setQueixa] = useState("");
  const [pressao, setPressao] = useState("");
  const [diagnostico, setDiagnostico] = useState("");
  const [receita, setReceita] = useState("");
  const [forma, setForma] = useState("pix");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const a = atendimento.data;

  async function salvar() {
    setErro("");
    if (!diagnostico.trim()) { setErro("Informe o diagnóstico."); return; }
    setSalvando(true);
    try {
      await api("POST", `/api/owner/atendimentos/${props.id}/visita`, {
        queixa, pressao, diagnostico, receita, forma_pagamento: forma,
      });
      props.ir({ nome: "atendimento", id: props.id });
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "prontuario" })}>Voltar</button>
      <h1 class="screen-title">Registrar visita</h1>
      <ScreenState carregando={atendimento.carregando} erro={atendimento.erro} onRetry={atendimento.reload} vazio={false}>
        {a && (
          <>
            <p class="screen-lead">{a.paciente_name} · {a.tipo_name}</p>
            {a.paciente_alergias && <p class="alerta-alergia">Alergias: {a.paciente_alergias}</p>}
            {erro && <p class="banner-erro" role="alert">{erro}</p>}
            <label class="label" htmlFor="queixa">Queixa</label>
            <input id="queixa" class="field" value={queixa} onInput={(e) => setQueixa((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="pressao">Pressão</label>
            <input id="pressao" class="field font-mono" placeholder="120/80" value={pressao} onInput={(e) => setPressao((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="diag">Diagnóstico</label>
            <input id="diag" class="field" value={diagnostico} onInput={(e) => setDiagnostico((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="receita">Receita</label>
            <input id="receita" class="field" value={receita} onInput={(e) => setReceita((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="pag-visita">Pagamento</label>
            <select id="pag-visita" class="field" value={forma} onChange={(e) => setForma((e.target as HTMLSelectElement).value)}>
              <option value="pix">Pix</option>
              <option value="dinheiro">Dinheiro</option>
              <option value="cartao">Cartão</option>
            </select>
            <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>
              {salvando ? "Salvando..." : "Registrar e concluir"}
            </button>
          </>
        )}
      </ScreenState>
    </section>
  );
}
