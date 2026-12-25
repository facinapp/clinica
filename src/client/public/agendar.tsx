/** Agenda pública em 3 passos: atendimento, horário, seus dados. */
import { useEffect, useState } from "preact/hooks";
import { api, type TipoAtendimento, type Profissional, type Atendimento } from "../api";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function formatPhone(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 11);
  if (d.length === 0) return "";
  if (d.length <= 2) return `(${d}`;
  if (d.length <= 6) return `(${d.slice(0, 2)}) ${d.slice(2)}`;
  if (d.length <= 10) return `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
  return `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}`;
}

function formatDate(value: string): string {
  const d = value.replace(/\D/g, "").slice(0, 8);
  if (d.length === 0) return "";
  if (d.length <= 2) return d;
  if (d.length <= 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

function parseDateBR(value: string): string | null {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(value.trim());
  if (!m) return null;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function formatISODateBR(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

interface Slot {
  hora: string;
  profissionais: { id: number; name: string }[];
}

export function Agendar() {
  const params = new URLSearchParams(window.location.search);
  const tenantParam = params.get("tenant") ?? "";
  const [passo, setPasso] = useState(1);
  const [tipos, setTipos] = useState<TipoAtendimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [tipoId, setTipoId] = useState(0);
  const [profissionalId, setProfissionalId] = useState(0);
  const [data, setData] = useState("");
  const [slots, setSlots] = useState<Slot[]>([]);
  const [hora, setHora] = useState("");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [observacoes, setObservacoes] = useState("");
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [marca, setMarca] = useState("");
  const [sucesso, setSucesso] = useState<null | {
    identifier: string; total: number; sinal_valor: number; pix_payload: string; atendimento: Atendimento | null;
  }>(null);

  const qs = tenantParam ? `?tenant=${encodeURIComponent(tenantParam)}` : "";

  useEffect(() => {
    api<{ mostrar_marca?: boolean; marca?: string }>("GET", `/api/public/loja${qs}`)
      .then((d) => setMarca(d.mostrar_marca === false ? "" : (d.marca ?? "")))
      .catch(() => {});
    api<{ tipos: TipoAtendimento[] }>("GET", `/api/public/tipos${qs}`)
      .then((d) => setTipos(d.tipos))
      .catch((e) => setErro(e.message));
    api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`)
      .then((d) => setProfissionais(d.profissionais))
      .catch(() => {});
  }, []);

  async function buscarHorarios(tipo: number, profissional: number, dataBR: string) {
    const iso = parseDateBR(dataBR);
    if (!iso) return;
    setCarregando(true);
    setErro("");
    try {
      const d = await api<{ horarios: Slot[] }>(
        "GET",
        `/api/public/disponibilidade?tipo_id=${tipo}&profissional_id=${profissional}&data=${iso}${tenantParam ? `&tenant=${encodeURIComponent(tenantParam)}` : ""}`,
      );
      setSlots(d.horarios);
    } catch (e) {
      setErro((e as Error).message);
      setSlots([]);
    } finally {
      setCarregando(false);
    }
  }

  function escolherTipo(id: number) {
    setTipoId(id);
    setHora("");
    setSlots([]);
    setPasso(2);
  }

  async function confirmar() {
    setErro("");
    setCarregando(true);
    try {
      const iso = parseDateBR(data);
      if (!iso) throw new Error("Data inválida.");
      const d = await api<{
        identifier: string; total: number; sinal_valor: number; pix_payload: string; atendimento: Atendimento | null;
      }>("POST", `/api/public/agendamentos${qs}`, {
        nome, telefone, email, tipo_id: tipoId, profissional_id: profissionalId,
        data: iso, hora, observacoes, termo_aceito: termo,
      });
      setSucesso(d);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  const tipo = tipos.find((a) => a.id === tipoId);
  const profissional = profissionais.find((p) => p.id === profissionalId);

  if (sucesso) {
    return (
      <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", minHeight: "100dvh" }}>
        <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 8px" }}>facin</p>
        <h1 style={{ fontSize: 28, margin: "0 0 8px" }}>Atendimento marcado</h1>
        <p style={{ color: "#4A4640", fontSize: 17 }}>
          Seu horário está reservado. A clínica confirma por WhatsApp.
        </p>
        <div class="card" style={{ marginTop: 20 }}>
          <p style={{ margin: 0, color: "#57534C", fontSize: 14 }}>Seu código</p>
          <p class="font-mono" style={{ margin: "4px 0 0", fontSize: 24, fontWeight: 700 }}>{sucesso.identifier}</p>
          {sucesso.atendimento && (
            <p style={{ margin: "12px 0 0", color: "#4A4640" }}>
              {sucesso.atendimento.tipo_name} com {sucesso.atendimento.profissional_name}, {formatISODateBR(sucesso.atendimento.scheduled_date)} às {sucesso.atendimento.start_time}
            </p>
          )}
          <p style={{ margin: "8px 0 0", color: "#4A4640" }}>
            Total: {formatBRL(sucesso.total)}. Pague na clínica.
          </p>
        </div>
        {sucesso.pix_payload && (
          <div class="card" style={{ marginTop: 12 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>Sinal via Pix: {formatBRL(sucesso.sinal_valor)}</p>
            <p style={{ margin: "6px 0 0", color: "#4A4640", fontSize: 14 }}>
              Copie o código e pague no aplicativo do seu banco.
            </p>
            <p class="font-mono" style={{ margin: "12px 0 0", fontSize: 12, wordBreak: "break-all", color: "#57534C" }}>
              {sucesso.pix_payload}
            </p>
            <button
              class="btn-secondary"
              style={{ marginTop: 12 }}
              onClick={() => navigator.clipboard?.writeText(sucesso.pix_payload)}
            >
              Copiar código Pix
            </button>
          </div>
        )}
        <a href="/agendar" class="btn-primary" style={{ textDecoration: "none", marginTop: 20 }}>
          Agendar outro atendimento
        </a>
        <p style={{ marginTop: 16, textAlign: "center" }}>
          <a href="/" style={{ color: "#12663D" }}>Voltar</a>
        </p>
        {marca && <p class="marca-linha" style={{ textAlign: "center" }}>{marca}</p>}
      </div>
    );
  }

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", minHeight: "100dvh" }}>
      <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 4px" }}>facin</p>
      <h1 style={{ fontSize: 28, margin: "0 0 4px" }}>Agende seu atendimento</h1>
      <p style={{ color: "#57534C", margin: "0 0 20px" }}>
        {passo === 1 && "1 Atendimento"}
        {passo === 2 && "2 Horário"}
        {passo === 3 && "3 Seus dados"}
      </p>

      {erro && (
        <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
          {erro}
        </p>
      )}

      {passo === 1 && (
        <div>
          <p style={{ color: "#4A4640" }}>Qual atendimento você precisa?</p>
          {tipos.map((a) => (
            <button
              key={a.id}
              class="card"
              style={{ width: "100%", textAlign: "left", marginBottom: 12, cursor: "pointer", border: "1px solid #D4CEC2" }}
              onClick={() => escolherTipo(a.id)}
            >
              <div style={{ display: "flex", justifyContent: "space-between" }}>
                <div>
                  <p style={{ margin: 0, fontWeight: 600 }}>{a.name}</p>
                  <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{a.duration} min</p>
                </div>
                <p class="font-mono" style={{ margin: 0, fontWeight: 700 }}>{formatBRL(a.price)}</p>
              </div>
            </button>
          ))}
        </div>
      )}

      {passo === 2 && (
        <div>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px", marginBottom: 16 }} onClick={() => setPasso(1)}>
            Voltar
          </button>
          <p style={{ fontWeight: 600 }}>{tipo?.name}</p>
          <label class="label">Profissional</label>
          <select
            class="field"
            value={profissionalId}
            onChange={(e) => {
              setProfissionalId(Number((e.target as HTMLSelectElement).value));
              setHora("");
              if (data) buscarHorarios(tipoId, Number((e.target as HTMLSelectElement).value), data);
            }}
          >
            <option value={0}>Qualquer profissional</option>
            {profissionais.map((p) => (
              <option key={p.id} value={p.id}>{p.name} · {p.especialidade}</option>
            ))}
          </select>
          <label class="label" style={{ marginTop: 16 }}>Data</label>
          <input
            class="field"
            value={data}
            placeholder="DD/MM/AAAA"
            inputMode="numeric"
            onInput={(e) => {
              const v = formatDate((e.target as HTMLInputElement).value);
              setData(v);
              setHora("");
              if (v.length === 10) buscarHorarios(tipoId, profissionalId, v);
            }}
          />
          {carregando && <p style={{ color: "#57534C" }}>Buscando horários...</p>}
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, marginTop: 16 }}>
            {slots.map((s) => (
              <button
                key={s.hora}
                class="btn-secondary"
                style={{
                  height: 48,
                  background: hora === s.hora ? "#E3F1EA" : undefined,
                  borderColor: hora === s.hora ? "#12663D" : undefined,
                }}
                onClick={() => {
                  setHora(s.hora);
                  if (profissionalId === 0 && s.profissionais[0]) setProfissionalId(s.profissionais[0].id);
                }}
              >
                <span class="font-mono">{s.hora}</span>
              </button>
            ))}
          </div>
          {data.length === 10 && !carregando && slots.length === 0 && (
            <p style={{ color: "#57534C" }}>Nenhum horário livre neste dia.</p>
          )}
          <button
            class="btn-primary"
            style={{ marginTop: 20 }}
            disabled={!hora}
            onClick={() => setPasso(3)}
          >
            Continuar
          </button>
        </div>
      )}

      {passo === 3 && (
        <div>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px", marginBottom: 16 }} onClick={() => setPasso(2)}>
            Voltar
          </button>
          <p style={{ color: "#4A4640", marginBottom: 16 }}>
            {tipo?.name} com {profissional?.name || "profissional"}, {data} às {hora}
          </p>
          <label class="label">Nome completo</label>
          <input class="field" value={nome} onInput={(e) => setNome((e.target as HTMLInputElement).value)} />
          <label class="label" style={{ marginTop: 12 }}>Telefone com DDD</label>
          <input
            class="field"
            value={telefone}
            inputMode="tel"
            placeholder="(00) 00000-0000"
            onInput={(e) => setTelefone(formatPhone((e.target as HTMLInputElement).value))}
          />
          <label class="label" style={{ marginTop: 12 }}>E-mail (opcional)</label>
          <input class="field" value={email} type="email" onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          <label class="label" style={{ marginTop: 12 }}>Observações</label>
          <input class="field" value={observacoes} onInput={(e) => setObservacoes((e.target as HTMLInputElement).value)} />
          <label style={{ display: "flex", gap: 10, alignItems: "flex-start", marginTop: 16, fontSize: 14, color: "#4A4640" }}>
            <input type="checkbox" checked={termo} onChange={(e) => setTermo((e.target as HTMLInputElement).checked)} style={{ marginTop: 4 }} />
            <span>
              Autorizo a clínica a usar meus dados, inclusive os de saúde, para o meu atendimento, e
              aceito o termo de responsabilidade e a <a href={`/privacidade${qs}`} target="_blank" rel="noopener">política de privacidade</a>.
            </span>
          </label>
          <button class="btn-primary" style={{ marginTop: 20 }} disabled={carregando} onClick={confirmar}>
            {carregando ? "Agendando..." : "Confirmar agendamento"}
          </button>
        </div>
      )}
    </div>
  );
}
