import { useState } from "preact/hooks";
import { api, mensagemErro } from "../api";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { usePlano } from "../plano-context";
import { Card } from "./ui/card";
import { List, ListRow } from "./ui/list";
import { RecursoPago } from "./ui/recurso-pago";
import { ScreenState } from "./ui/screen-state";

interface Mensagem {
  id: number;
  titulo: string;
  envios: number;
  enviados: number;
}

interface Envio {
  id: number;
  paciente_name: string;
  mensagem: string;
  whatsapp_link: string;
}

export function MessagesView(props: { ir: Ir }) {
  const recurso = useResource(
    () => api<{ mensagens: Mensagem[] }>("GET", "/api/mensagens"),
    "mensagens",
  );
  const [titulo, setTitulo] = useState("");
  const [texto, setTexto] = useState("Oi, {nome}. Aqui é da clínica.");
  const [selecionada, setSelecionada] = useState<number | null>(null);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);
  const lista = recurso.data?.mensagens ?? [];

  async function criar() {
    setErro("");
    setSalvando(true);
    try {
      await api("POST", "/api/mensagens", { titulo, mensagem: texto });
      setTitulo("");
      recurso.reload();
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  if (selecionada != null) {
    return <MensagemDetalhe id={selecionada} onVoltar={() => setSelecionada(null)} />;
  }

  return (
    <section>
      <h1 class="screen-title">Mensagens</h1>
      <p class="screen-lead">Aviso para os pacientes. Use {"{nome}"} no lugar do primeiro nome. O WhatsApp abre no seu celular.</p>
      <FilaUnificada ir={props.ir} />
      {erro && <p class="banner-erro" role="alert">{erro}</p>}
      <label class="label" htmlFor="msg-titulo">Título</label>
      <input id="msg-titulo" class="field" value={titulo} onInput={(e) => setTitulo((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="msg-texto">Mensagem</label>
      <textarea id="msg-texto" class="field area" value={texto} onInput={(e) => setTexto((e.target as HTMLTextAreaElement).value)} />
      <button type="button" class="btn-primary" disabled={salvando} onClick={criar}>
        {salvando ? "Salvando..." : "Criar mensagem"}
      </button>
      <h2 class="section-title">Já criadas</h2>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo="Nenhuma mensagem ainda"
        vazioTexto="Escreva um aviso acima. Cada paciente que aceita WhatsApp recebe o texto pronto."
      >
        <List>
          {lista.map((m) => (
            <ListRow
              key={m.id}
              titulo={m.titulo}
              detalhe={`${m.envios} envios · ${m.enviados} enviados`}
              onClick={() => setSelecionada(m.id)}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}

function MensagemDetalhe(props: { id: number; onVoltar: () => void }) {
  const recurso = useResource(
    () => api<{ id: number; mensagem: string; envios: Envio[] }>("GET", `/api/mensagens/${props.id}`),
    `msg-${props.id}`,
  );
  const envios = recurso.data?.envios ?? [];
  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={props.onVoltar}>Voltar</button>
      <h1 class="screen-title">Envios</h1>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && envios.length === 0}
        vazioTitulo="Ninguém para receber"
        vazioTexto="Não há paciente com telefone que aceite WhatsApp."
      >
        {envios.map((envio) => (
          <Card key={envio.id} style={{ marginBottom: 8 }}>
            <p class="row-title">{envio.paciente_name}</p>
            <p class="row-detail">{envio.mensagem}</p>
            {envio.whatsapp_link ? (
              <a
                class="btn-secondary touch-link"
                href={envio.whatsapp_link}
                target="_blank"
                rel="noreferrer"
                onClick={() => api("POST", `/api/mensagens/${props.id}/envios/${envio.id}/enviado`).catch(() => {})}
              >
                Abrir WhatsApp
              </a>
            ) : (
              <p class="row-detail">Telefone incompleto.</p>
            )}
          </Card>
        ))}
      </ScreenState>
    </section>
  );
}

function FilaUnificada(props: { ir: Ir }) {
  const { plano } = usePlano();
  const liberado = plano?.recursos.fila_unificada === true;
  const recurso = useResource(
    () => liberado
      ? api<{
        confirmacoes: Array<{ id: number; paciente_name: string; tipo: string; whatsapp_link: string }>;
        hora_de_voltar: Array<{ paciente_name: string; whatsapp_link: string }>;
      }>("GET", "/api/owner/fila-mensagens")
      : Promise.resolve({ confirmacoes: [], hora_de_voltar: [] }),
    liberado ? "fila-on" : "fila-off",
  );
  if (!plano) return null;
  if (!liberado) {
    return (
      <RecursoPago
        titulo="Fila única de mensagens"
        texto="Confirmações, lembretes e a Hora de voltar numa lista só. O envio continua manual, no seu celular. A confirmação de cada atendimento na fila de hoje segue no grátis."
        onVerPlano={() => props.ir({ nome: "plano" })}
      />
    );
  }
  const dados = recurso.data;
  const vazio = (dados?.confirmacoes.length ?? 0) + (dados?.hora_de_voltar.length ?? 0) === 0;
  return (
    <div style={{ marginTop: 20 }}>
      <h2 class="section-title">Fila do dia</h2>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && vazio}
        vazioTitulo="Nada para enviar agora"
        vazioTexto="Quando houver confirmação, lembrete ou retorno, o botão abre o WhatsApp."
      >
        {dados?.confirmacoes.map((item) => (
          <Card key={`c-${item.id}`} style={{ marginBottom: 8 }}>
            <p class="row-title">{item.paciente_name}</p>
            <p class="row-detail">{item.tipo}</p>
            {item.whatsapp_link && (
              <a class="btn-secondary touch-link" href={item.whatsapp_link} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
            )}
          </Card>
        ))}
        {dados?.hora_de_voltar.map((item) => (
          <Card key={`v-${item.paciente_name}`} style={{ marginBottom: 8 }}>
            <p class="row-title">{item.paciente_name}</p>
            <p class="row-detail">Hora de voltar</p>
            {item.whatsapp_link && (
              <a class="btn-secondary touch-link" href={item.whatsapp_link} target="_blank" rel="noreferrer">Abrir WhatsApp</a>
            )}
          </Card>
        ))}
      </ScreenState>
    </div>
  );
}
