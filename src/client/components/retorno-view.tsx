import { api } from "../api";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { usePlano } from "../plano-context";
import { Card } from "./ui/card";
import { RecursoPago } from "./ui/recurso-pago";
import { ScreenState } from "./ui/screen-state";

interface Item {
  paciente_name: string;
  paciente_phone: string;
  dias_sem_visita: number;
  mensagem: string;
  whatsapp_link: string;
}

export function RetornoView(props: { ir: Ir }) {
  const { plano } = usePlano();
  const liberado = plano?.recursos.hora_de_voltar === true;
  const recurso = useResource(
    () => liberado
      ? api<{ retorno_dias: number; lista: Item[] }>("GET", "/api/retencao/retorno")
      : Promise.resolve({ retorno_dias: 0, lista: [] as Item[] }),
    liberado ? "retorno-on" : "retorno-off",
  );
  const lista = recurso.data?.lista ?? [];
  if (!plano) {
    return <section><h1 class="screen-title">Hora de voltar</h1><p class="screen-lead">Carregando...</p></section>;
  }
  if (!plano.recursos.hora_de_voltar) {
    return (
      <section>
        <h1 class="screen-title">Hora de voltar</h1>
        <RecursoPago
          titulo="Hora de voltar no plano pago"
          texto="Pacientes sem visita há tempo, com a mensagem pronta. O envio continua no seu celular. O prontuário de cada paciente segue aberto no grátis."
          onVerPlano={() => props.ir({ nome: "plano" })}
        />
      </section>
    );
  }
  return (
    <section>
      <h1 class="screen-title">Hora de voltar</h1>
      <p class="screen-lead">
        Pacientes sem visita
        {recurso.data ? ` há mais de ${recurso.data.retorno_dias} dias` : ""}. A mensagem abre no WhatsApp da clínica.
      </p>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo="Ninguém na lista"
        vazioTexto="Quando um paciente passar do prazo sem nova visita, o nome aparece aqui com a mensagem pronta."
      >
        {lista.map((item) => (
          <Card key={`${item.paciente_phone}-${item.dias_sem_visita}`} style={{ marginBottom: 10 }}>
            <p class="row-title">{item.paciente_name}</p>
            <p class="row-detail">{item.dias_sem_visita} dias sem visita</p>
            <p class="row-detail">{item.mensagem}</p>
            {item.whatsapp_link ? (
              <a class="btn-secondary touch-link" href={item.whatsapp_link} target="_blank" rel="noreferrer">
                Abrir WhatsApp
              </a>
            ) : (
              <p class="row-detail">Telefone incompleto para o WhatsApp.</p>
            )}
          </Card>
        ))}
      </ScreenState>
    </section>
  );
}
