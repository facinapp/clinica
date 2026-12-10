/** Entrada de data em DD/MM/AAAA. O valor do pai é AAAA-MM-DD. */
import { useEffect, useState } from "preact/hooks";

function mask(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 8);
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

export function parseDateInput(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

export function formatDateInput(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((iso ?? "").trim());
  if (!m) return "";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function DateInput(props: {
  id?: string;
  value: string;
  onChange: (iso: string) => void;
}) {
  const [text, setText] = useState(formatDateInput(props.value));
  useEffect(() => { setText(formatDateInput(props.value)); }, [props.value]);
  return (
    <input
      id={props.id}
      class="field"
      inputMode="numeric"
      placeholder="DD/MM/AAAA"
      value={text}
      onInput={(e) => {
        const v = mask((e.target as HTMLInputElement).value);
        setText(v);
        const iso = parseDateInput(v);
        if (iso) props.onChange(iso);
      }}
    />
  );
}
