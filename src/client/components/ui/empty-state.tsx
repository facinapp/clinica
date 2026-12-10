export function EmptyState(props: {
  titulo: string;
  texto: string;
  acao?: string;
  onAcao?: () => void;
}) {
  return (
    <div class="card empty-state">
      <p class="empty-title">{props.titulo}</p>
      <p class="empty-text">{props.texto}</p>
      {props.acao && props.onAcao && (
        <button type="button" class="btn-primary" onClick={props.onAcao}>{props.acao}</button>
      )}
    </div>
  );
}
