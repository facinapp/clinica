/** Entrada de data em DD/MM/AAAA (o input nativo mostra MM/DD/AAAA em celular en-US). */
import { useState } from "preact/hooks";

function formatDate(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 8);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

export function DateInput(props: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState(props.value);
  return (
    <input
      id={props.id}
      class="field"
      inputMode="numeric"
      placeholder={props.placeholder ?? "DD/MM/AAAA"}
      value={text}
      onInput={(e) => {
        const v = formatDate((e.target as HTMLInputElement).value);
        setText(v);
        props.onChange(v);
      }}
    />
  );
}

/** "DD/MM/AAAA" -> "AAAA-MM-DD", ou null. */
export function parseDateInput(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

/** "AAAA-MM-DD" -> "DD/MM/AAAA". */
export function formatDateInput(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}
