import { api } from "../api";
import { formatBRL } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { usePlano } from "../plano-context";
import { Card } from "./ui/card";
import { RecursoPago } from "./ui/recurso-pago";
import { ScreenState } from "./ui/screen-state";

interface Relatorio {
  de: string;
  ate: string;
  por_profissional: Array<{ profissional: string; concluidos: number; faltas: number; receita: number }>;
  por_tipo: Array<{ tipo: string; concluidos: number; receita: number }>;
  taxa_falta: number;
  concluidos: number;
  faltas: number;
  minutos_ate_conclusao: number | null;
  leitos: { internacoes: number; diarias: number };
}

export function RelatoriosView(props: { ir: Ir }) {
  const { plano } = usePlano();
  const recurso = useResource(
    () => api<Relatorio>("GET", "/api/owner/relatorios"),
    plano?.recursos.relatorios ? "relatorios" : "relatorios-off",
  );
  if (plano && !plano.recursos.relatorios) {
    return (
      <section>
        <h1 class="screen-title">Relatórios</h1>
        <RecursoPago
          titulo="Relatórios no plano pago"
          texto="Atendimentos por profissional, faltas, receita por tipo e a ocupação dos leitos. O prontuário e a fila do dia continuam no grátis."
          onVerPlano={() => props.ir({ nome: "plano" })}
        />
      </section>
    );
  }
  const r = recurso.data;
  return (
    <section>
      <h1 class="screen-title">Relatórios</h1>
      <p class="screen-lead">O mês corrente, em atendimentos concluídos.</p>
      <ScreenState carregando={recurso.carregando} erro={recurso.erro} onRetry={recurso.reload} vazio={false}>
        {r && (
          <>
            <div class="plano-grid">
              <Card>
                <p class="row-detail">Concluídos</p>
                <p class="caixa-total font-mono">{r.concluidos}</p>
              </Card>
              <Card>
                <p class="row-detail">Taxa de falta</p>
                <p class="caixa-total font-mono">{Math.round(r.taxa_falta * 100)}%</p>
              </Card>
            </div>
            <p class="row-detail" style={{ marginTop: 12 }}>
              {r.minutos_ate_conclusao == null
                ? "Ainda sem tempo médio da marcação até a conclusão."
                : `Tempo médio da marcação até a conclusão: ${r.minutos_ate_conclusao} min.`}
            </p>
            <h2 class="section-title">Por profissional</h2>
            {r.por_profissional.length === 0 && <p class="row-detail">Nenhum atendimento neste período.</p>}
            {r.por_profissional.map((p) => (
              <Card key={p.profissional} style={{ marginBottom: 8 }}>
                <p class="row-title">{p.profissional}</p>
                <p class="row-detail">{p.concluidos} concluídos · {p.faltas} faltas</p>
                <p class="font-mono">{formatBRL(Number(p.receita))}</p>
              </Card>
            ))}
            <h2 class="section-title">Por tipo</h2>
            {r.por_tipo.map((t) => (
              <Card key={t.tipo} style={{ marginBottom: 8 }}>
                <div class="split">
                  <div>
                    <p class="row-title">{t.tipo}</p>
                    <p class="row-detail">{t.concluidos} concluídos</p>
                  </div>
                  <span class="font-mono row-title">{formatBRL(Number(t.receita))}</span>
                </div>
              </Card>
            ))}
            <h2 class="section-title">Leitos de observação</h2>
            <Card>
              <p class="row-title">{r.leitos.internacoes} internações no período</p>
              <p class="row-detail">Diárias lançadas: {formatBRL(Number(r.leitos.diarias))}</p>
            </Card>
          </>
        )}
      </ScreenState>
    </section>
  );
}
