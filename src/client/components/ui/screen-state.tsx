import type { ComponentChildren } from "preact";
import { EmptyState } from "./empty-state";
import { ErrorState } from "./error-state";
import { Skeleton } from "./skeleton";

export function ScreenState(props: {
  carregando: boolean;
  erro: string;
  onRetry: () => void;
  vazio?: boolean;
  vazioTitulo?: string;
  vazioTexto?: string;
  vazioAcao?: string;
  onVazio?: () => void;
  children: ComponentChildren;
}) {
  if (props.carregando) return <Skeleton />;
  if (props.erro) return <ErrorState mensagem={props.erro} onRetry={props.onRetry} />;
  if (props.vazio) {
    return (
      <EmptyState
        titulo={props.vazioTitulo ?? "Nada por aqui"}
        texto={props.vazioTexto ?? "Quando houver registro, ele aparece nesta lista."}
        acao={props.vazioAcao}
        onAcao={props.onVazio}
      />
    );
  }
  return <>{props.children}</>;
}
