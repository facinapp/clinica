/**
 * Assinatura do plano pago pelo thelinkpays.
 *
 * Aparece na tela do plano só quando o thelinkpays está ligado no Worker e
 * o plano ainda é o grátis. O botão pede um link de uso único e leva o dono
 * para pagar; na volta (`?upgrade=voltou`), `voltarDoThelinkpays` relê o
 * plano antes de a tela abrir.
 */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

export interface EstadoThelinkpays {
  ligado: boolean;
  plano: "gratis" | "pago";
  origem: string;
}

/** Chamado no main.tsx: na volta do pagamento, relê o plano e limpa a URL. */
export async function voltarDoThelinkpays(): Promise<void> {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (url.searchParams.get("upgrade") !== "voltou") return;
  try {
    await api<EstadoThelinkpays>("GET", "/api/plano/thelinkpays?atualizar=1");
  } catch { /* sem login ainda: a tela do plano relê depois */ }
  url.searchParams.delete("upgrade");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

/**
 * Estado da assinatura. `ligado` true = o plano pago é vendido no
 * thelinkpays: a tela do plano esconde a ativação manual e os preços de
 * proposta.
 */
export function useThelinkpays(): EstadoThelinkpays | null {
  const [estado, setEstado] = useState<EstadoThelinkpays | null>(null);
  useEffect(() => {
    let vivo = true;
    api<EstadoThelinkpays>("GET", "/api/plano/thelinkpays")
      .then((e) => { if (vivo) setEstado(e); })
      .catch(() => { /* sem thelinkpays: a tela segue como antes */ });
    return () => { vivo = false; };
  }, []);
  return estado;
}

export function AssinarThelinkpays({ estado }: { estado: EstadoThelinkpays | null }) {
  const [abrindo, setAbrindo] = useState(false);
  const [erro, setErro] = useState("");

  if (!estado?.ligado) return null;

  if (estado.plano === "pago") {
    if (estado.origem !== "thelinkpays") return null;
    return (
      <p class="text-sm" role="status">
        Plano pago ativo pela assinatura no thelinkpays.
      </p>
    );
  }

  async function assinar() {
    setErro("");
    setAbrindo(true);
    try {
      const { url } = await api<{ url: string }>("POST", "/api/plano/upgrade", {});
      window.location.assign(url);
    } catch (e) {
      setErro((e as Error).message || "Não consegui abrir a assinatura agora.");
      setAbrindo(false);
    }
  }

  return (
    <div class="flex flex-col gap-2">
      <button type="button" class="btn-primary" onClick={assinar} disabled={abrindo}>
        {abrindo ? "Abrindo a assinatura…" : "Assinar o plano pago"}
      </button>
      <p class="text-sm">O pagamento é feito no thelinkpays. Ao voltar, o plano já aparece aqui.</p>
      {erro && <p class="text-sm" role="alert">{erro}</p>}
    </div>
  );
}
