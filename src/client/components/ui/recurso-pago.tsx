export function RecursoPago(props: { titulo: string; texto: string; onVerPlano: () => void }) {
  return (
    <div class="card recurso-pago">
      <p class="empty-title">{props.titulo}</p>
      <p class="empty-text">{props.texto}</p>
      <button type="button" class="btn-primary" onClick={props.onVerPlano}>Ver o plano</button>
    </div>
  );
}
