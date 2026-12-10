import { api, mensagemErro, type Atendimento, type FilaItem } from "../api";
import { formatBRL, hojeISO } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { DateInput } from "./date-input";
import { List } from "./ui/list";
import { ScreenState } from "./ui/screen-state";
import { StatusPill } from "./ui/status-pill";
import { useState } from "preact/hooks";

interface Fila {
  por_profissional: Array<{ profissional_id: number; profissional_name: string; fila: Atendimento[] }>;
}

export function HojeView(props: { ir: Ir }) {
  const [data, setData] = useState(hojeISO());
  const [acaoErro, setAcaoErro] = useState("");
  const fila = useResource(
    () => api<Fila>("GET", `/api/owner/fila?data=${data}`),
    data,
  );
  const lembretes = useResource(
    () => api<{ fila: FilaItem[] }>("GET", "/api/lembretes"),
    "lembretes",
  );

  const grupos = fila.data?.por_profissional ?? [];
  const total = grupos.reduce((n, g) => n + g.fila.length, 0);

  async function agir(id: number, status: string) {
    setAcaoErro("");
    try {
      await api("PATCH", `/api/owner/atendimentos/${id}/status`, {
        status,
        cancellation_reason: status === "cancelado" ? "Cancelado no painel" : undefined,
      });
      fila.reload();
    } catch (e) {
      setAcaoErro(mensagemErro(e));
    }
  }

  async function checkIn(id: number) {
    setAcaoErro("");
    try {
      await api("POST", `/api/owner/atendimentos/${id}/check-in`);
      fila.reload();
    } catch (e) {
      setAcaoErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <h1 class="screen-title">Fila de hoje</h1>
      <p class="screen-lead">Quem chegou, quem está sendo chamado e quem ainda vai entrar.</p>
      <DateInput value={data} onChange={setData} />
      {acaoErro && <p class="banner-erro" role="alert">{acaoErro}</p>}
      {lembretes.data && lembretes.data.fila.length > 0 && (
        <div class="card tint" style={{ marginTop: 16 }}>
          <p class="row-title">WhatsApp para enviar</p>
          {lembretes.data.fila.slice(0, 3).map((item) => (
            <div key={item.id} style={{ marginTop: 10 }}>
              <p class="row-detail">{item.paciente_name} · {item.tipo}</p>
              {item.whatsapp_link && (
                <a class="btn-secondary touch-link" href={item.whatsapp_link} target="_blank" rel="noreferrer">
                  Abrir WhatsApp
                </a>
              )}
            </div>
          ))}
          <button type="button" class="btn-secondary" style={{ marginTop: 12 }} onClick={() => props.ir({ nome: "mensagens" })}>
            Ver mensagens
          </button>
        </div>
      )}
      <ScreenState
        carregando={fila.carregando}
        erro={fila.erro}
        onRetry={fila.reload}
        vazio={!fila.carregando && !fila.erro && total === 0}
        vazioTitulo="Ninguém na fila neste dia"
        vazioTexto="Marque um atendimento ou registre um encaixe para a fila começar."
        vazioAcao="Novo atendimento"
        onVazio={() => props.ir({ nome: "atendimento-novo" })}
      >
        {grupos.map((grupo) => (
          <div key={grupo.profissional_id} style={{ marginTop: 20 }}>
            <h2 class="section-title">{grupo.profissional_name}</h2>
            <List>
              {grupo.fila.map((a) => (
                <div key={a.id} class="card">
                  <button type="button" class="row-hit" onClick={() => props.ir({ nome: "atendimento", id: a.id })}>
                    <div>
                      <p class="row-title">{a.senha ? `${a.senha} · ` : ""}{a.paciente_name ?? "Paciente"}</p>
                      <p class="row-detail">{a.start_time} · {a.tipo_name ?? "Atendimento"}</p>
                      {a.paciente_alergias && <p class="row-extra">Alergias: {a.paciente_alergias}</p>}
                    </div>
                    <StatusPill status={a.status} />
                  </button>
                  <div class="action-row">
                    {a.status === "agendado" && (
                      <button type="button" class="btn-secondary slim" onClick={() => checkIn(a.id)}>Check-in</button>
                    )}
                    {a.status === "aguardando" && (
                      <button type="button" class="btn-secondary slim" onClick={() => agir(a.id, "em_atendimento")}>Chamar</button>
                    )}
                    {(a.status === "aguardando" || a.status === "em_atendimento") && (
                      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "prontuario-visita", id: a.id })}>
                        Prontuário
                      </button>
                    )}
                    {a.status === "agendado" && (
                      <button type="button" class="btn-secondary slim" onClick={() => agir(a.id, "faltou")}>Faltou</button>
                    )}
                  </div>
                  {a.total > 0 && <p class="row-detail">{formatBRL(a.total)}</p>}
                </div>
              ))}
            </List>
          </div>
        ))}
      </ScreenState>
    </section>
  );
}
