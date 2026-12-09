/** Configurações da clínica — expediente, lembretes e sinal. */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

interface Settings {
  nome: string;
  whatsapp: string;
  endereco: string;
  antecedencia_minima_min: number;
  intervalo_min: number;
  horarios: Record<string, { aberto: boolean; inicio: string; fim: string }>;
  lembrete_janelas: number[];
  retorno_dias: number;
  sinal_tipo: string;
  sinal_valor: number;
  dias_semana: string[];
}

export function SettingsView() {
  const [s, setS] = useState<Settings | null>(null);
  const [slug, setSlug] = useState("");
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");

  useEffect(() => {
    api<Settings>("GET", "/api/settings")
      .then(setS)
      .catch((e) => setErro(e.message));
    api<{ tenant: string }>("GET", "/api/auth/me")
      .then((d) => setSlug(d.tenant))
      .catch(() => {});
  }, []);

  async function salvar() {
    if (!s) return;
    setErro("");
    setOk("");
    try {
      await api("PUT", "/api/settings", s);
      setOk("Configurações salvas.");
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function trocarSlug() {
    setErro("");
    setOk("");
    try {
      const d = await api<{ tenant: string }>("POST", "/api/auth/slug", { slug });
      setSlug(d.tenant);
      setOk(`Endereço atualizado: /p/${d.tenant}`);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  if (!s) return <p style={{ color: "#57534C" }}>Carregando...</p>;

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 16px" }}>Ajustes</h1>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      {ok && <p style={{ color: "#0D4F2F", background: "#E3F1EA", padding: 12, borderRadius: 12 }}>{ok}</p>}

      <label class="label">Nome da clínica</label>
      <input class="field" value={s.nome} onInput={(e) => setS({ ...s, nome: (e.target as HTMLInputElement).value })} />

      <label class="label" style={{ marginTop: 12 }}>WhatsApp</label>
      <input class="field" value={s.whatsapp} onInput={(e) => setS({ ...s, whatsapp: (e.target as HTMLInputElement).value })} />

      <label class="label" style={{ marginTop: 12 }}>Endereço</label>
      <input class="field" value={s.endereco} onInput={(e) => setS({ ...s, endereco: (e.target as HTMLInputElement).value })} />

      <label class="label" style={{ marginTop: 12 }}>Antecedência mínima (min)</label>
      <input
        class="field font-mono"
        type="number"
        value={s.antecedencia_minima_min}
        onInput={(e) => setS({ ...s, antecedencia_minima_min: Number((e.target as HTMLInputElement).value) })}
      />

      <label class="label" style={{ marginTop: 12 }}>Intervalo entre horários (min)</label>
      <input
        class="field font-mono"
        type="number"
        value={s.intervalo_min}
        onInput={(e) => setS({ ...s, intervalo_min: Number((e.target as HTMLInputElement).value) })}
      />

      <label class="label" style={{ marginTop: 12 }}>Dias para "Hora de voltar"</label>
      <input
        class="field font-mono"
        type="number"
        value={s.retorno_dias}
        onInput={(e) => setS({ ...s, retorno_dias: Number((e.target as HTMLInputElement).value) })}
      />

      <label class="label" style={{ marginTop: 12 }}>Sinal</label>
      <select
        class="field"
        value={s.sinal_tipo}
        onChange={(e) => setS({ ...s, sinal_tipo: (e.target as HTMLSelectElement).value })}
      >
        <option value="nenhum">Sem sinal</option>
        <option value="fixo">Valor fixo (R$)</option>
        <option value="percentual">Percentual (%)</option>
      </select>
      {s.sinal_tipo !== "nenhum" && (
        <>
          <label class="label" style={{ marginTop: 12 }}>Valor do sinal</label>
          <input
            class="field font-mono"
            type="number"
            value={s.sinal_valor}
            onInput={(e) => setS({ ...s, sinal_valor: Number((e.target as HTMLInputElement).value) })}
          />
        </>
      )}

      <h2 style={{ fontSize: 19, margin: "24px 0 12px" }}>Expediente</h2>
      {(s.dias_semana ?? []).map((nome, i) => {
        const dia = s.horarios[String(i)] ?? { aberto: false, inicio: "07:00", fim: "19:00" };
        return (
          <div key={i} class="card" style={{ marginBottom: 8 }}>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="checkbox"
                checked={dia.aberto}
                onChange={(e) => {
                  const horarios = { ...s.horarios, [String(i)]: { ...dia, aberto: (e.target as HTMLInputElement).checked } };
                  setS({ ...s, horarios });
                }}
              />
              <span style={{ fontWeight: 600 }}>{nome}</span>
            </label>
            {dia.aberto && (
              <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                <input
                  class="field font-mono"
                  style={{ flex: 1 }}
                  value={dia.inicio}
                  onInput={(e) => {
                    const horarios = { ...s.horarios, [String(i)]: { ...dia, inicio: (e.target as HTMLInputElement).value } };
                    setS({ ...s, horarios });
                  }}
                />
                <input
                  class="field font-mono"
                  style={{ flex: 1 }}
                  value={dia.fim}
                  onInput={(e) => {
                    const horarios = { ...s.horarios, [String(i)]: { ...dia, fim: (e.target as HTMLInputElement).value } };
                    setS({ ...s, horarios });
                  }}
                />
              </div>
            )}
          </div>
        );
      })}

      <button class="btn-primary" style={{ marginTop: 16 }} onClick={salvar}>Salvar</button>

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Endereço público</h2>
      <p style={{ color: "#57534C", fontSize: 14 }}>Link da clínica: /p/{slug || "..."}</p>
      <label class="label">Slug</label>
      <input class="field" value={slug} onInput={(e) => setSlug((e.target as HTMLInputElement).value)} />
      <button class="btn-secondary" style={{ marginTop: 12 }} onClick={trocarSlug}>Trocar endereço</button>
    </div>
  );
}
