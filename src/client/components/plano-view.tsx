import { usePlano, type PlanoEstado } from "../plano-context";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

export function PlanoView() {
  const tlp = useThelinkpays();
  const { plano, carregando, erro, reload } = usePlano();

  if (carregando && !plano) return <p class="screen-lead">Carregando o plano...</p>;
  if (erro && !plano) return <p class="banner-erro">{erro}</p>;
  if (!plano) return null;

  return (
    <section>
      <h1 class="screen-title">Plano</h1>
      <p class="screen-lead">{plano.aviso_texto}</p>
      <Uso plano={plano} />
      <div class="plano-grid">
        <article class="card">
          <p class="row-title">No grátis</p>
          <p class="row-detail">{plano.usuarios_gratis} acessos no painel: recepção e um profissional.</p>
          <p class="row-detail">Fila, agenda, prontuário, leitos, caixa do dia e WhatsApp manual.</p>
          <p class="row-detail">Até {plano.teto ?? 50} atendimentos concluídos por mês.</p>
        </article>
        <article class="card">
          <p class="row-title">No pago</p>
          <p class="row-detail">Atendimentos concluídos sem limite.</p>
          <p class="row-detail">Relatórios, caixa por período e a fila única de mensagens.</p>
          <p class="row-detail">Recepção e enfermagem sem limite, e até {plano.profissionais_saude_inclusos} profissionais de saúde.</p>
          <p class="row-detail">A marca some da página pública.</p>
        </article>
      </div>
      <AssinarThelinkpays estado={tlp} />
      {!tlp?.ligado && plano.plano === "gratis" && (
        <p class="row-detail">Para ativar o plano pago, fale com o suporte do facin.</p>
      )}
    </section>
  );
}

function Uso(props: { plano: PlanoEstado }) {
  const { plano } = props;
  if (plano.teto == null) {
    return <p class="caixa-total font-mono">{plano.uso}</p>;
  }
  const pct = Math.min(100, Math.round((plano.uso / plano.teto) * 100));
  return (
    <div class="card" style={{ marginTop: 16 }}>
      <div class="split">
        <span class="row-title">{plano.uso} de {plano.teto}</span>
        <span class="row-detail">neste mês</span>
      </div>
      <span class="meter" style={{ marginTop: 10 }}>
        <span class="meter-fill" style={{ width: `${pct}%` }} />
      </span>
    </div>
  );
}
