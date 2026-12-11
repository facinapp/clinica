import { useState } from "preact/hooks";
import { api } from "../api";
import { formatBRL, formaPagamento, hojeISO } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { usePlano } from "../plano-context";
import { DateInput } from "./date-input";
import { Card } from "./ui/card";
import { RecursoPago } from "./ui/recurso-pago";
import { ScreenState } from "./ui/screen-state";

interface Caixa {
  total: number;
  por_forma: Record<string, number>;
  por_profissional: Array<{ profissional_name: string; recebido: number; atendimentos: number }>;
  atendimentos: number;
  sinais: number;
}

export function CaixaView(props: { ir: Ir }) {
  const [data, setData] = useState(hojeISO());
  const recurso = useResource(
    () => api<Caixa>("GET", `/api/owner/caixa?data=${data}`),
    data,
  );
  const caixa = recurso.data;
  const formas = Object.entries(caixa?.por_forma ?? {});
  return (
    <section>
      <h1 class="screen-title">Caixa</h1>
      <p class="screen-lead">O que entrou no dia, por forma de pagamento e por profissional.</p>
      <DateInput value={data} onChange={setData} />
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={Boolean(caixa) && (caixa?.atendimentos ?? 0) === 0 && (caixa?.total ?? 0) === 0}
        vazioTitulo="Nada no caixa neste dia"
        vazioTexto="Quando um atendimento for concluído com pagamento, o valor aparece aqui."
      >
        {caixa && (
          <>
            <p class="caixa-total font-mono">{formatBRL(caixa.total)}</p>
            <p class="row-detail">{caixa.atendimentos} atendimentos · sinais {formatBRL(caixa.sinais)}</p>
            <h2 class="section-title">Por forma</h2>
            {formas.length === 0 && <p class="row-detail">Nenhum pagamento lançado.</p>}
            {formas.map(([forma, valor]) => (
              <Card key={forma} style={{ marginBottom: 8 }}>
                <div class="split">
                  <span>{formaPagamento(forma)}</span>
                  <span class="font-mono row-title">{formatBRL(valor)}</span>
                </div>
              </Card>
            ))}
            <h2 class="section-title">Por profissional</h2>
            {(caixa.por_profissional ?? []).map((p) => (
              <Card key={p.profissional_name} style={{ marginBottom: 8 }}>
                <p class="row-title">{p.profissional_name}</p>
                <p class="font-mono">{formatBRL(p.recebido)}</p>
                <p class="row-detail">{p.atendimentos} atendimentos</p>
              </Card>
            ))}
          </>
        )}
      </ScreenState>
      <CaixaAvancado ir={props.ir} />
    </section>
  );
}

function CaixaAvancado(props: { ir: Ir }) {
  const { plano } = usePlano();
  const recurso = useResource(
    () => api<{
      resumo: { total: number; pago: number; saldo: number; lancamentos: number };
      por_profissional: Array<{ profissional: string; recebido: number; lancamentos: number }>;
      em_aberto: Array<{ numero: string; paciente_name: string; saldo: number; idade_dias: number; status: string }>;
    }>("GET", "/api/owner/caixa-avancado"),
    plano?.recursos.caixa_avancado ? "caixa-avancado" : "caixa-avancado-off",
  );
  if (!plano) return null;
  if (!plano.recursos.caixa_avancado) {
    return (
      <RecursoPago
        titulo="Caixa por período"
        texto="Fechamento do período, recebimento por profissional e contas em aberto. O caixa de hoje continua no grátis."
        onVerPlano={() => props.ir({ nome: "plano" })}
      />
    );
  }
  const dados = recurso.data;
  return (
    <div style={{ marginTop: 28 }}>
      <h2 class="section-title">Por período</h2>
      <ScreenState carregando={recurso.carregando} erro={recurso.erro} onRetry={recurso.reload} vazio={false}>
        {dados && (
          <>
            <p class="row-title">{formatBRL(Number(dados.resumo.pago))} recebidos</p>
            <p class="row-detail">{dados.resumo.lancamentos} lançamentos · saldo {formatBRL(Number(dados.resumo.saldo))}</p>
            {dados.por_profissional.map((p) => (
              <Card key={p.profissional} style={{ marginTop: 8 }}>
                <div class="split">
                  <span>{p.profissional}</span>
                  <span class="font-mono">{formatBRL(Number(p.recebido))}</span>
                </div>
              </Card>
            ))}
            <h2 class="section-title">Em aberto</h2>
            {dados.em_aberto.length === 0 && <p class="row-detail">Nenhuma conta em aberto.</p>}
            {dados.em_aberto.map((f) => (
              <Card key={f.numero} style={{ marginBottom: 8 }}>
                <p class="row-title">{f.paciente_name || f.numero}</p>
                <p class="row-detail">{f.idade_dias} dias · saldo {formatBRL(Number(f.saldo))}</p>
              </Card>
            ))}
          </>
        )}
      </ScreenState>
    </div>
  );
}
