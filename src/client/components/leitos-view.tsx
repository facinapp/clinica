import { useState } from "preact/hooks";
import { api, mensagemErro, type Leito } from "../api";
import { useResource } from "../lib/use-resource";
import { Card } from "./ui/card";
import { ScreenState } from "./ui/screen-state";

interface Internacao {
  id: number;
  paciente_name: string;
  leito_codigo: string;
  admitido_em: string;
}

interface Payload {
  leitos: Leito[];
  internacoes: Internacao[];
}

export function LeitosView() {
  const recurso = useResource(() => api<Payload>("GET", "/api/owner/leitos"), "leitos");
  const [atendimentoId, setAtendimentoId] = useState("");
  const [leitoId, setLeitoId] = useState("");
  const [resumo, setResumo] = useState("");
  const [erro, setErro] = useState("");
  const leitos = recurso.data?.leitos ?? [];
  const internacoes = recurso.data?.internacoes ?? [];
  const livres = leitos.filter((l) => l.status === "livre");

  async function admitir() {
    setErro("");
    try {
      await api("POST", "/api/owner/leitos/admitir", {
        leito_id: Number(leitoId),
        atendimento_id: Number(atendimentoId),
      });
      setAtendimentoId("");
      setLeitoId("");
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function alta(id: number) {
    setErro("");
    try {
      await api("POST", `/api/owner/internacoes/${id}/alta`, { resumo });
      setResumo("");
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <h1 class="screen-title">Leitos</h1>
      <p class="screen-lead">Observação curta. Admite a partir de um atendimento e dá alta com um resumo.</p>
      {erro && <p class="banner-erro" role="alert">{erro}</p>}
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && leitos.length === 0}
        vazioTitulo="Nenhum leito cadastrado"
        vazioTexto="Os leitos de observação aparecem aqui quando a clínica já tem o mapa."
      >
        {leitos.map((l) => (
          <Card key={l.id} style={{ marginBottom: 8 }}>
            <div class="split">
              <p class="row-title">{l.codigo} · {l.nome}</p>
              <span class="pill" style={{
                background: l.status === "livre" ? "#E3F1EA" : "#FBF0D9",
                color: l.status === "livre" ? "#0D4F2F" : "#78440A",
              }}>{l.status === "livre" ? "Livre" : "Ocupado"}</span>
            </div>
          </Card>
        ))}
        <h2 class="section-title">Admitir</h2>
        <label class="label" htmlFor="atd-leito">Número do atendimento</label>
        <input id="atd-leito" class="field font-mono" value={atendimentoId} onInput={(e) => setAtendimentoId((e.target as HTMLInputElement).value)} />
        <label class="label" htmlFor="leito">Leito livre</label>
        <select id="leito" class="field" value={leitoId} onChange={(e) => setLeitoId((e.target as HTMLSelectElement).value)}>
          <option value="">Escolha</option>
          {livres.map((l) => <option key={l.id} value={l.id}>{l.codigo} · {l.nome}</option>)}
        </select>
        <button type="button" class="btn-primary" onClick={admitir}>Admitir</button>
        <h2 class="section-title">Em observação</h2>
        {internacoes.length === 0 && <p class="row-detail">Nenhuma internação ativa.</p>}
        {internacoes.map((i) => (
          <Card key={i.id} style={{ marginBottom: 8 }}>
            <p class="row-title">{i.paciente_name} · {i.leito_codigo}</p>
            <p class="row-detail">Desde {i.admitido_em}</p>
            <label class="label" htmlFor={`alta-${i.id}`}>Resumo da alta</label>
            <input id={`alta-${i.id}`} class="field" value={resumo} onInput={(e) => setResumo((e.target as HTMLInputElement).value)} />
            <button type="button" class="btn-secondary" onClick={() => alta(i.id)}>Dar alta</button>
          </Card>
        ))}
      </ScreenState>
    </section>
  );
}
