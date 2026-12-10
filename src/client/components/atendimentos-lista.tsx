import { api, type Atendimento } from "../api";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { List, ListRow } from "./ui/list";
import { ScreenState } from "./ui/screen-state";
import { StatusPill } from "./ui/status-pill";

export function AtendimentosLista(props: { ir: Ir }) {
  const recurso = useResource(
    () => api<{ atendimentos: Atendimento[] }>("GET", "/api/owner/atendimentos"),
    "atendimentos",
  );
  const lista = recurso.data?.atendimentos ?? [];
  return (
    <section>
      <div class="screen-head">
        <div>
          <h1 class="screen-title">Atendimentos</h1>
          <p class="screen-lead">Agenda da clínica, do mais recente ao mais antigo.</p>
        </div>
      </div>
      <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "atendimento-novo" })}>
        Novo atendimento
      </button>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo="Nenhum atendimento ainda"
        vazioTexto="O primeiro atendimento pode ser um horário marcado ou um encaixe de quem chegou sem hora."
        vazioAcao="Marcar atendimento"
        onVazio={() => props.ir({ nome: "atendimento-novo" })}
      >
        <List>
          {lista.map((a) => (
            <ListRow
              key={a.id}
              titulo={a.paciente_name || a.identifier}
              detalhe={`${a.scheduled_date.split("-").reverse().join("/")} às ${a.start_time} · ${a.tipo_name ?? "Atendimento"}`}
              extra={a.profissional_name}
              aside={<StatusPill status={a.status} />}
              onClick={() => props.ir({ nome: "atendimento", id: a.id })}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}
