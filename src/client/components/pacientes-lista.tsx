import { useState } from "preact/hooks";
import { api, type Paciente } from "../api";
import { formatPhoneBR } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { List, ListRow } from "./ui/list";
import { ScreenState } from "./ui/screen-state";

export function PacientesLista(props: { ir: Ir }) {
  const [q, setQ] = useState("");
  const recurso = useResource(
    () => api<{ pacientes: Paciente[] }>("GET", `/api/owner/pacientes?q=${encodeURIComponent(q)}`),
    q,
  );
  const lista = recurso.data?.pacientes ?? [];
  return (
    <section>
      <h1 class="screen-title">Pacientes</h1>
      <p class="screen-lead">Busque pelo nome, telefone ou número do prontuário.</p>
      <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "paciente-novo" })}>Novo paciente</button>
      <label class="label" htmlFor="busca-pac">Busca</label>
      <input
        id="busca-pac"
        class="field"
        placeholder="Nome, telefone ou P-0001"
        value={q}
        onInput={(e) => setQ((e.target as HTMLInputElement).value)}
      />
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo={q ? "Nenhum paciente com essa busca" : "Nenhum paciente ainda"}
        vazioTexto={q ? "Tente outro nome, telefone ou número." : "Cadastre o paciente para guardar alergias, telefone e a linha do tempo."}
        vazioAcao={q ? undefined : "Cadastrar paciente"}
        onVazio={q ? undefined : () => props.ir({ nome: "paciente-novo" })}
      >
        <List>
          {lista.map((p) => (
            <ListRow
              key={p.id}
              titulo={p.name}
              detalhe={`${p.mrn} · ${formatPhoneBR(p.phone)}`}
              extra={p.alergias ? `Alergias: ${p.alergias}` : undefined}
              onClick={() => props.ir({ nome: "paciente", id: p.id })}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}
