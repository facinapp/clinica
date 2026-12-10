export function ErrorState(props: { mensagem: string; onRetry: () => void }) {
  return (
    <div class="error-state" role="alert">
      <p class="error-title">Não foi possível carregar</p>
      <p class="error-text">{props.mensagem}</p>
      <button type="button" class="btn-primary" onClick={props.onRetry}>Tentar de novo</button>
    </div>
  );
}
