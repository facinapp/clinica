import { useState } from "preact/hooks";
import { api, mensagemErro } from "../api";
import { formatBRL } from "../lib/format";
import { usePlano, type PlanoEstado } from "../plano-context";
import { AssinarThelinkpays, useThelinkpays } from "./assinar-thelinkpays";

export function PlanoView() {
  const tlp = useThelinkpays();
  const { plano, carregando, erro, reload } = usePlano();
  const [aviso, setAviso] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function definir(nome: "pago" | "gratis") {
    setAviso("");
    setSalvando(true);
    try {
      await api("POST", "/api/owner/plano", { plano: nome });
      reload();
    } catch (e) {
      setAviso(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  async function extras(quantidade: number) {
    setAviso("");
    setSalvando(true);
    try {
      await api("POST", "/api/owner/plano/extras", { profissionais_extras: quantidade });
      reload();
    } catch (e) {
      setAviso(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  if (carregando && !plano) return <p class="screen-lead">Carregando o plano...</p>;
  if (erro && !plano) return <p class="banner-erro">{erro}</p>;
  if (!plano) return null;

  return (
    <section>
      <h1 class="screen-title">Plano</h1>
      <p class="screen-lead">{plano.aviso_texto}</p>
      {aviso && <p class="banner-erro" role="alert">{aviso}</p>}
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
      {!tlp?.ligado && (<>
      <h2 class="section-title">Proposta de valor</h2>
      <p class="row-detail">Nada abaixo é cobrança. Os números aguardam a decisão do facin. A ativação é manual.</p>
      <ul class="proposta">
        <li>Plano pago: {formatBRL(plano.proposta.mensal)} por mês</li>
        <li>No ano, a proposta equivale a {formatBRL(plano.proposta.anual_por_mes)} por mês</li>
        <li>Profissional de saúde extra: {formatBRL(plano.proposta.profissional_extra)} por mês</li>
      </ul>
      {plano.plano === "gratis" ? (
        <button type="button" class="btn-primary" disabled={salvando} onClick={() => definir("pago")}>
          {salvando ? "Salvando..." : "Ativar plano pago manualmente"}
        </button>
      ) : (
        <button type="button" class="btn-secondary" disabled={salvando} onClick={() => definir("gratis")}>
          Voltar ao grátis
        </button>
      )}
      {plano.plano === "pago" && (
        <div style={{ marginTop: 16 }}>
          <p class="row-title">Profissionais de saúde extras: {plano.profissionais_extras}</p>
          <div class="action-row">
            <button type="button" class="btn-secondary slim" onClick={() => extras(plano.profissionais_extras + 1)}>
              Somar 1
            </button>
            <button type="button" class="btn-secondary slim" disabled={plano.profissionais_extras === 0} onClick={() => extras(plano.profissionais_extras - 1)}>
              Tirar 1
            </button>
          </div>
        </div>
      )}
      </>)}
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
