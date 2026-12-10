export function Skeleton(props: { linhas?: number }) {
  const n = props.linhas ?? 3;
  return (
    <div class="skeleton-wrap" aria-busy="true" aria-live="polite">
      <p class="sr-only">Carregando</p>
      {Array.from({ length: n }, (_, i) => (
        <div key={i} class="skeleton-bar" style={{ width: i === n - 1 ? "62%" : "100%" }} />
      ))}
    </div>
  );
}
