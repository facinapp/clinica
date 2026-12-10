import { useState } from "preact/hooks";
import { api, mensagemErro, type Profissional } from "../api";
import { rotuloDia } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { Card } from "./ui/card";
import { List, ListRow } from "./ui/list";
import { ScreenState } from "./ui/screen-state";

interface Folga { id: number; profissional_id: number; dia_semana: number }

export function ProfissionaisLista(props: { ir: Ir }) {
  const recurso = useResource(
    () => api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais"),
    "profissionais",
  );
  const lista = recurso.data?.profissionais ?? [];
  return (
    <section>
      <h1 class="screen-title">Profissionais</h1>
      <p class="screen-lead">Quem atende na clínica, com especialidade e registro.</p>
      <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "profissional-novo" })}>Novo profissional</button>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo="Nenhum profissional ainda"
        vazioTexto="Cadastre quem atende para a agenda e a fila terem nome."
        vazioAcao="Cadastrar profissional"
        onVazio={() => props.ir({ nome: "profissional-novo" })}
      >
        <List>
          {lista.map((p) => (
            <ListRow
              key={p.id}
              titulo={p.name}
              detalhe={p.especialidade}
              extra={p.registro}
              onClick={() => props.ir({ nome: "profissional", id: p.id })}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}

export function ProfissionalForm(props: { ir: Ir }) {
  const [nome, setNome] = useState("");
  const [especialidade, setEspecialidade] = useState("");
  const [registro, setRegistro] = useState("");
  const [email, setEmail] = useState("");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    setErro("");
    if (nome.trim().length < 2) { setErro("Informe o nome."); return; }
    setSalvando(true);
    try {
      const criado = await api<{ id: number }>("POST", "/api/owner/profissionais", {
        name: nome, especialidade, registro, email,
      });
      props.ir({ nome: "profissional", id: criado.id });
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "profissionais" })}>Voltar</button>
      <h1 class="screen-title">Novo profissional</h1>
      {erro && <p class="banner-erro" role="alert">{erro}</p>}
      <label class="label" htmlFor="prof-nome">Nome</label>
      <input id="prof-nome" class="field" value={nome} onInput={(e) => setNome((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="prof-esp">Especialidade</label>
      <input id="prof-esp" class="field" value={especialidade} onInput={(e) => setEspecialidade((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="prof-reg">Registro</label>
      <input id="prof-reg" class="field" value={registro} onInput={(e) => setRegistro((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="prof-email">E-mail</label>
      <input id="prof-email" class="field" type="email" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
      <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>
        {salvando ? "Salvando..." : "Salvar profissional"}
      </button>
    </section>
  );
}

export function ProfissionalDetalhe(props: { id: number; ir: Ir }) {
  const recurso = useResource(async () => {
    const [profs, folgas] = await Promise.all([
      api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais"),
      api<{ folgas: Folga[] }>("GET", "/api/settings/folgas"),
    ]);
    const profissional = profs.profissionais.find((p) => p.id === props.id) ?? null;
    return { profissional, folgas: folgas.folgas.filter((f) => f.profissional_id === props.id) };
  }, `prof-${props.id}`);
  const [erro, setErro] = useState("");
  const profissional = recurso.data?.profissional;
  const folgas = recurso.data?.folgas ?? [];

  async function alternar(dia: number) {
    setErro("");
    const atual = folgas.find((f) => f.dia_semana === dia);
    try {
      if (atual) await api("DELETE", `/api/settings/folgas/${atual.id}`);
      else await api("POST", "/api/settings/folgas", { profissional_id: props.id, dia_semana: dia });
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "profissionais" })}>Voltar</button>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && !profissional}
        vazioTitulo="Profissional não encontrado"
        vazioTexto="Ele pode ter saído da lista. Volte e escolha de novo."
        vazioAcao="Ver profissionais"
        onVazio={() => props.ir({ nome: "profissionais" })}
      >
        {profissional && (
          <>
            <h1 class="screen-title">{profissional.name}</h1>
            <p class="screen-lead">{profissional.especialidade}{profissional.registro ? ` · ${profissional.registro}` : ""}</p>
            {erro && <p class="banner-erro" role="alert">{erro}</p>}
            <h2 class="section-title">Folgas fixas</h2>
            <p class="row-detail">Dia marcado fica sem horário na agenda pública.</p>
            {Array.from({ length: 7 }, (_, dia) => {
              const ativa = folgas.some((f) => f.dia_semana === dia);
              return (
                <Card key={dia} style={{ marginBottom: 8 }}>
                  <label class="check-row" style={{ margin: 0 }}>
                    <input type="checkbox" checked={ativa} onChange={() => alternar(dia)} />
                    {rotuloDia(dia)}
                  </label>
                </Card>
              );
            })}
          </>
        )}
      </ScreenState>
    </section>
  );
}
