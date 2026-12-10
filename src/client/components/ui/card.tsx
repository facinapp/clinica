import type { ComponentChildren } from "preact";

export function Card(props: {
  children: ComponentChildren;
  onClick?: () => void;
  style?: Record<string, string | number>;
}) {
  if (props.onClick) {
    return (
      <button type="button" class="card card-btn" style={props.style} onClick={props.onClick}>
        {props.children}
      </button>
    );
  }
  return (
    <div class="card" style={props.style}>
      {props.children}
    </div>
  );
}
