import { statusAtendimento } from "../../lib/format";

export function StatusPill(props: { status: string }) {
  const visual = statusAtendimento(props.status);
  return (
    <span
      class="pill"
      style={{
        background: visual.bg,
        color: visual.color,
        border: visual.border ? `1px solid ${visual.border}` : undefined,
      }}
    >
      {visual.label}
    </span>
  );
}
