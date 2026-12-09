/** Painel do dono — hoje (fila), pacientes, leitos e caixa. */
import { useEffect, useState } from "preact/hooks";
import {
  api, getToken, setToken, type Atendimento, type Paciente, type FilaItem, type Leito,
} from "./api";
import { LoginView } from "./components/login-view";
import { SettingsView } from "./components/settings-view";
import { MessagesView } from "./components/messages-view";
import { DateInput } from "./components/date-input";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function hojeISO(): string {
  return new Date().toISOString().slice(0, 10);
}

function statusPill(status: string): { bg: string; color: string; border?: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", border: "#D6A146", label: "Agendado" };
    case "aguardando": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Aguardando" };
    case "em_atendimento": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Em atendimento" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "faltou": return { bg: "#FBE6E4", color: "#8B1D1D", border: "#C8524B", label: "Faltou" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", border: "#C8524B", label: "Cancelado" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: status };
  }
}

type Aba = "hoje" | "pacientes" | "leitos" | "caixa" | "mensagens" | "config";

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [aba, setAba] = useState<Aba>("hoje");

  useEffect(() => {
    const token = getToken();
    if (!token) {
      api<{ hasPin: boolean; accessConfigured: boolean }>("GET", "/api/owner/status")
        .then((s) => {
          if (!s.hasPin && !s.accessConfigured) setLogado(true);
          setChecando(false);
        })
        .catch(() => setChecando(false));
    } else {
      setLogado(true);
      setChecando(false);
    }
  }, []);

  if (checando) return <p style={{ padding: 20, color: "#57534C" }}>Carregando...</p>;
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px 20px 96px", minHeight: "100dvh" }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "12px 0" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 24, color: "#12663D" }}>facin</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("mensagens")}>
            Mensagens
          </button>
          <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setAba("config")}>
            Ajustes
          </button>
          <button
            class="btn-secondary"
            style={{ width: "auto", height: 40, padding: "0 12px" }}
            onClick={() => { setToken(null); setLogado(false); }}
          >
            Sair
          </button>
        </div>
      </header>

      {aba === "hoje" && <Hoje />}
      {aba === "pacientes" && <PacientesTab />}
      {aba === "leitos" && <LeitosTab />}
      {aba === "caixa" && <CaixaTab />}
      {aba === "mensagens" && <MessagesView />}
      {aba === "config" && <SettingsView />}

      <nav
        style={{
          position: "fixed", left: 0, right: 0, bottom: 0, height: 64, background: "#FAF8F4",
          borderTop: "1px solid #D4CEC2", display: "flex", zIndex: 10, maxWidth: 480, margin: "0 auto",
        }}
      >
        {(["hoje", "pacientes", "leitos", "caixa"] as Aba[]).map((t) => (
          <button
            key={t}
            style={{
              flex: 1, height: 64, minWidth: 48, border: "none", cursor: "pointer",
              background: "none", color: aba === t ? "#12663D" : "#57534C",
              fontWeight: aba === t ? 700 : 500, fontSize: 14,
            }}
            onClick={() => setAba(t)}
          >
            {t === "hoje" && "Hoje"}
            {t === "pacientes" && "Pacientes"}
            {t === "leitos" && "Leitos"}
            {t === "caixa" && "Caixa"}
          </button>
        ))}
      </nav>
    </div>
  );
}

function Hoje() {
  const [data, setData] = useState(hojeISO());
  const [fila, setFila] = useState<{
    por_profissional: Array<{ profissional_id: number; profissional_name: string; fila: Atendimento[] }>;
  } | null>(null);
  const [waFila, setWaFila] = useState<FilaItem[]>([]);
  const [erro, setErro] = useState("");
  const [forma, setForma] = useState<Record<number, string>>({});
  const [visitaId, setVisitaId] = useState<number | null>(null);
  const [queixa, setQueixa] = useState("");
  const [diagnostico, setDiagnostico] = useState("");
  const [receita, setReceita] = useState("");

  async function carregar(d: string) {
    try {
      const f = await api<typeof fila & object>("GET", `/api/owner/fila?data=${d}`);
      setFila(f);
      const w = await api<{ fila: FilaItem[] }>("GET", "/api/lembretes");
      setWaFila(w.fila);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { carregar(data); }, [data]);

  async function acao(id: number, status: string) {
    try {
      const body: Record<string, unknown> = { status };
      if (status === "concluido") {
        const f = forma[id];
        if (!f) { setErro("Escolha a forma de pagamento para concluir."); return; }
        body.forma_pagamento = f;
      }
      if (status === "cancelado") body.cancellation_reason = "Cancelado no painel";
      await api("PATCH", `/api/owner/atendimentos/${id}/status`, body);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function fazerCheckIn(id: number) {
    try {
      await api("POST", `/api/owner/atendimentos/${id}/check-in`);
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function salvarVisita(id: number) {
    try {
      const f = forma[id];
      if (!f) { setErro("Escolha a forma de pagamento."); return; }
      await api("POST", `/api/owner/atendimentos/${id}/visita`, {
        queixa, diagnostico, receita, forma_pagamento: f,
      });
      setVisitaId(null);
      setQueixa("");
      setDiagnostico("");
      setReceita("");
      await carregar(data);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Fila de hoje</h1>
      <DateInput value={data} onChange={setData} />
      {erro && <p style={{ color: "#8B1D1D", marginTop: 12 }}>{erro}</p>}

      {waFila.length > 0 && (
        <div class="card" style={{ marginTop: 16, background: "#E3F1EA", border: "none" }}>
          <p style={{ margin: 0, fontWeight: 600 }}>WhatsApp para enviar</p>
          {waFila.slice(0, 3).map((item) => (
            <div key={item.id} style={{ marginTop: 8 }}>
              <p style={{ margin: 0, fontSize: 14 }}>{item.paciente_name} · {item.tipo}</p>
              {item.whatsapp_link && (
                <a
                  class="btn-secondary"
                  style={{ marginTop: 6, height: 40, textDecoration: "none" }}
                  href={item.whatsapp_link}
                  target="_blank"
                  rel="noreferrer"
                  onClick={() => api("POST", `/api/lembretes/${item.id}/enviado`).catch(() => {})}
                >
                  Abrir WhatsApp
                </a>
              )}
            </div>
          ))}
        </div>
      )}

      {!fila && <p style={{ color: "#57534C" }}>Carregando...</p>}
      {fila?.por_profissional.length === 0 && (
        <p style={{ color: "#57534C", marginTop: 16 }}>Ninguém na fila neste dia.</p>
      )}
      {fila?.por_profissional.map((grupo) => (
        <div key={grupo.profissional_id} style={{ marginTop: 20 }}>
          <h2 style={{ fontSize: 19, margin: "0 0 8px" }}>{grupo.profissional_name}</h2>
          {grupo.fila.map((a) => {
            const pill = statusPill(a.status);
            return (
              <div key={a.id} class="card" style={{ marginBottom: 10 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <div>
                    <p style={{ margin: 0, fontWeight: 600 }}>
                      {a.senha ? `${a.senha} · ` : ""}{a.paciente_name}
                    </p>
                    <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
                      <span class="font-mono">{a.start_time}</span> · {a.tipo_name}
                    </p>
                    {a.paciente_alergias && (
                      <p style={{ margin: "6px 0 0", color: "#8B1D1D", fontSize: 13, fontWeight: 600 }}>
                        Alergias: {a.paciente_alergias}
                      </p>
                    )}
                  </div>
                  <span class="pill" style={{ background: pill.bg, color: pill.color, border: pill.border ? `1px solid ${pill.border}` : undefined }}>
                    {pill.label}
                  </span>
                </div>
                <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginTop: 10 }}>
                  {a.status === "agendado" && (
                    <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => fazerCheckIn(a.id)}>
                      Check-in
                    </button>
                  )}
                  {a.status === "aguardando" && (
                    <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => acao(a.id, "em_atendimento")}>
                      Chamar
                    </button>
                  )}
                  {(a.status === "aguardando" || a.status === "em_atendimento") && (
                    <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setVisitaId(a.id)}>
                      Prontuário
                    </button>
                  )}
                  {a.status === "agendado" && (
                    <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => acao(a.id, "faltou")}>
                      Faltou
                    </button>
                  )}
                </div>
                {visitaId === a.id && (
                  <div style={{ marginTop: 12, borderTop: "1px solid #D4CEC2", paddingTop: 12 }}>
                    <label class="label">Queixa</label>
                    <input class="field" value={queixa} onInput={(e) => setQueixa((e.target as HTMLInputElement).value)} />
                    <label class="label" style={{ marginTop: 8 }}>Diagnóstico</label>
                    <input class="field" value={diagnostico} onInput={(e) => setDiagnostico((e.target as HTMLInputElement).value)} />
                    <label class="label" style={{ marginTop: 8 }}>Receita</label>
                    <input class="field" value={receita} onInput={(e) => setReceita((e.target as HTMLInputElement).value)} />
                    <label class="label" style={{ marginTop: 8 }}>Pagamento</label>
                    <select class="field" value={forma[a.id] ?? ""} onChange={(e) => setForma({ ...forma, [a.id]: (e.target as HTMLSelectElement).value })}>
                      <option value="">Escolha</option>
                      <option value="dinheiro">Dinheiro</option>
                      <option value="pix">Pix</option>
                      <option value="cartao">Cartão</option>
                    </select>
                    <button class="btn-primary" style={{ marginTop: 12 }} onClick={() => salvarVisita(a.id)}>
                      Registrar e concluir
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}

function PacientesTab() {
  const [q, setQ] = useState("");
  const [lista, setLista] = useState<Paciente[]>([]);
  const [detalhe, setDetalhe] = useState<null | Record<string, unknown>>(null);
  const [erro, setErro] = useState("");

  async function buscar(termo = q) {
    try {
      const d = await api<{ pacientes: Paciente[] }>("GET", `/api/owner/pacientes?q=${encodeURIComponent(termo)}`);
      setLista(d.pacientes);
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  useEffect(() => { buscar(""); }, []);

  async function abrir(id: number) {
    const d = await api<Record<string, unknown>>("GET", `/api/owner/pacientes/${id}`);
    setDetalhe(d);
  }

  if (detalhe) {
    const timeline = (detalhe.timeline as Array<Record<string, unknown>>) ?? [];
    return (
      <div>
        <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setDetalhe(null)}>
          Voltar
        </button>
        <h1 style={{ fontSize: 24, margin: "16px 0 4px" }}>{String(detalhe.name)}</h1>
        <p style={{ margin: 0, color: "#57534C" }}>
          <span class="font-mono">{String(detalhe.mrn)}</span> · {String(detalhe.phone)}
        </p>
        {detalhe.alergias ? (
          <p style={{ margin: "12px 0", color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12, fontWeight: 600 }}>
            Alergias: {String(detalhe.alergias)}
          </p>
        ) : null}
        <h2 style={{ fontSize: 19, margin: "20px 0 8px" }}>Linha do tempo</h2>
        {timeline.length === 0 && <p style={{ color: "#57534C" }}>Sem eventos ainda.</p>}
        {timeline.map((item, i) => (
          <div key={i} class="card" style={{ marginBottom: 8 }}>
            <p style={{ margin: 0, fontSize: 13, color: "#57534C" }}>{String(item.data)}</p>
            {item.tipo === "visita" && <p style={{ margin: "4px 0 0", fontWeight: 600 }}>Visita · {(item.visita as { diagnostico?: string })?.diagnostico || "sem diagnóstico"}</p>}
            {item.tipo === "pagamento" && <p style={{ margin: "4px 0 0", fontWeight: 600 }}>Pagamento · {formatBRL(Number(item.valor))} ({String(item.forma)})</p>}
            {item.tipo === "falta" && <p style={{ margin: "4px 0 0", fontWeight: 600, color: "#8B1D1D" }}>Falta · {String(item.identifier)}</p>}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Pacientes</h1>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      <input
        class="field"
        placeholder="Buscar por nome, telefone ou P-0001"
        value={q}
        onInput={(e) => {
          const v = (e.target as HTMLInputElement).value;
          setQ(v);
          buscar(v);
        }}
      />
      {lista.map((p) => (
        <button
          key={p.id}
          class="card"
          style={{ width: "100%", textAlign: "left", marginTop: 10, cursor: "pointer" }}
          onClick={() => abrir(p.id)}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>{p.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            <span class="font-mono">{p.mrn}</span> · {p.phone}
          </p>
          {p.alergias && <p style={{ margin: "6px 0 0", color: "#8B1D1D", fontSize: 13 }}>Alergias: {p.alergias}</p>}
        </button>
      ))}
    </div>
  );
}

function LeitosTab() {
  const [leitos, setLeitos] = useState<Leito[]>([]);
  const [internacoes, setInternacoes] = useState<Array<Record<string, unknown>>>([]);
  const [atendimentoId, setAtendimentoId] = useState("");
  const [leitoId, setLeitoId] = useState("");
  const [resumo, setResumo] = useState("");
  const [erro, setErro] = useState("");

  async function carregar() {
    const d = await api<{ leitos: Leito[]; internacoes: Array<Record<string, unknown>> }>("GET", "/api/owner/leitos");
    setLeitos(d.leitos);
    setInternacoes(d.internacoes);
  }

  useEffect(() => { carregar().catch((e) => setErro(e.message)); }, []);

  async function admitir() {
    try {
      await api("POST", "/api/owner/leitos/admitir", {
        leito_id: Number(leitoId), atendimento_id: Number(atendimentoId),
      });
      setAtendimentoId("");
      setLeitoId("");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function alta(id: number) {
    try {
      await api("POST", `/api/owner/internacoes/${id}/alta`, { resumo });
      setResumo("");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Leitos de observação</h1>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      {leitos.map((l) => (
        <div key={l.id} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
          <div>
            <p style={{ margin: 0, fontWeight: 600 }}>{l.codigo} · {l.nome}</p>
          </div>
          <span class="pill" style={{
            background: l.status === "livre" ? "#E3F1EA" : "#FBF0D9",
            color: l.status === "livre" ? "#0D4F2F" : "#78440A",
          }}>
            {l.status === "livre" ? "Livre" : "Ocupado"}
          </span>
        </div>
      ))}

      <h2 style={{ fontSize: 19, margin: "24px 0 8px" }}>Admitir</h2>
      <label class="label">ID do atendimento</label>
      <input class="field font-mono" value={atendimentoId} onInput={(e) => setAtendimentoId((e.target as HTMLInputElement).value)} />
      <label class="label" style={{ marginTop: 8 }}>Leito</label>
      <select class="field" value={leitoId} onChange={(e) => setLeitoId((e.target as HTMLSelectElement).value)}>
        <option value="">Escolha</option>
        {leitos.filter((l) => l.status === "livre").map((l) => (
          <option key={l.id} value={l.id}>{l.codigo}</option>
        ))}
      </select>
      <button class="btn-primary" style={{ marginTop: 12 }} onClick={admitir}>Admitir</button>

      <h2 style={{ fontSize: 19, margin: "24px 0 8px" }}>Em observação</h2>
      {internacoes.length === 0 && <p style={{ color: "#57534C" }}>Nenhuma internação ativa.</p>}
      {internacoes.map((i) => (
        <div key={String(i.id)} class="card" style={{ marginBottom: 8 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{String(i.paciente_name)} · {String(i.leito_codigo)}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>Desde {String(i.admitido_em)}</p>
          <label class="label" style={{ marginTop: 8 }}>Resumo da alta</label>
          <input class="field" value={resumo} onInput={(e) => setResumo((e.target as HTMLInputElement).value)} />
          <button class="btn-secondary" style={{ marginTop: 8 }} onClick={() => alta(Number(i.id))}>Dar alta</button>
        </div>
      ))}
    </div>
  );
}

function CaixaTab() {
  const [data, setData] = useState(hojeISO());
  const [caixa, setCaixa] = useState<null | {
    total: number; por_forma: Record<string, number>;
    por_profissional: Array<{ profissional_name: string; recebido: number; atendimentos: number }>;
    atendimentos: number; sinais: number;
  }>(null);

  useEffect(() => {
    api<NonNullable<typeof caixa>>("GET", `/api/owner/caixa?data=${data}`)
      .then(setCaixa)
      .catch(() => setCaixa(null));
  }, [data]);

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 12px" }}>Caixa do dia</h1>
      <DateInput value={data} onChange={setData} />
      {caixa && (
        <>
          <p class="font-mono" style={{ fontSize: 32, fontWeight: 700, margin: "20px 0 8px" }}>
            {formatBRL(caixa.total)}
          </p>
          <p style={{ color: "#57534C" }}>{caixa.atendimentos} atendimentos · sinais {formatBRL(caixa.sinais)}</p>
          <h2 style={{ fontSize: 19, margin: "20px 0 8px" }}>Por forma</h2>
          {Object.entries(caixa.por_forma).map(([forma, valor]) => (
            <div key={forma} class="card" style={{ marginBottom: 8, display: "flex", justifyContent: "space-between" }}>
              <span>{forma}</span>
              <span class="font-mono" style={{ fontWeight: 700 }}>{formatBRL(valor)}</span>
            </div>
          ))}
          <h2 style={{ fontSize: 19, margin: "20px 0 8px" }}>Por profissional</h2>
          {caixa.por_profissional.map((p) => (
            <div key={p.profissional_name} class="card" style={{ marginBottom: 8 }}>
              <p style={{ margin: 0, fontWeight: 600 }}>{p.profissional_name}</p>
              <p class="font-mono" style={{ margin: "4px 0 0", fontWeight: 700 }}>{formatBRL(p.recebido)}</p>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
