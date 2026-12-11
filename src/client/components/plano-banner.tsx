import { usePlano } from "../plano-context";

export function PlanoBanner(props: { onAbrir: () => void }) {
  const { plano, carregando } = usePlano();
  if (carregando || !plano) return null;
  const pct = plano.teto ? Math.min(100, Math.round((plano.uso / plano.teto) * 100)) : 100;
  return (
    <button type="button" class={`plano-banner fase-${plano.fase}`} onClick={props.onAbrir}>
      <span class="plano-kicker">{plano.plano === "pago" ? "Plano pago" : "Plano grátis"}</span>
      <span class="plano-texto">{plano.aviso_texto}</span>
      {plano.teto != null && (
        <span class="meter" aria-hidden="true">
          <span class="meter-fill" style={{ width: `${pct}%` }} />
        </span>
      )}
    </button>
  );
}
