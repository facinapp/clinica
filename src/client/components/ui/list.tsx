import type { ComponentChildren } from "preact";

export function List(props: { children: ComponentChildren }) {
  return <div class="stack">{props.children}</div>;
}

export function ListRow(props: {
  titulo: string;
  detalhe?: string;
  extra?: string;
  onClick?: () => void;
  aside?: ComponentChildren;
}) {
  return (
    <button type="button" class="card card-btn list-row" onClick={props.onClick}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <p class="row-title">{props.titulo}</p>
        {props.detalhe && <p class="row-detail">{props.detalhe}</p>}
        {props.extra && <p class="row-extra">{props.extra}</p>}
      </div>
      {props.aside}
    </button>
  );
}
