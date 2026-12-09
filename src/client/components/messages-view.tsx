/** Mensagens manuais do dono com {nome}. */
import { useEffect, useState } from "preact/hooks";
import { api } from "../api";

export function MessagesView() {
  const [mensagens, setMensagens] = useState<Array<Record<string, unknown>>>([]);
  const [titulo, setTitulo] = useState("");
  const [texto, setTexto] = useState("Oi, {nome}. Aqui é da clínica.");
  const [selecionada, setSelecionada] = useState<null | {
    id: number; mensagem: string; envios: Array<Record<string, unknown>>;
  }>(null);
  const [erro, setErro] = useState("");

  async function carregar() {
    const d = await api<{ mensagens: Array<Record<string, unknown>> }>("GET", "/api/mensagens");
    setMensagens(d.mensagens);
  }

  useEffect(() => {
    carregar().catch((e) => setErro(e.message));
  }, []);

  async function criar() {
    setErro("");
    try {
      await api("POST", "/api/mensagens", { titulo, mensagem: texto });
      setTitulo("");
      await carregar();
    } catch (e) {
      setErro((e as Error).message);
    }
  }

  async function abrir(id: number) {
    const d = await api<{ id: number; mensagem: string; envios: Array<Record<string, unknown>> }>(
      "GET", `/api/mensagens/${id}`,
    );
    setSelecionada(d);
  }

  if (selecionada) {
    return (
      <div>
        <button class="btn-secondary" style={{ width: "auto", height: 40, padding: "0 12px" }} onClick={() => setSelecionada(null)}>
          Voltar
        </button>
        <h1 style={{ fontSize: 24, margin: "16px 0" }}>Envios</h1>
        {selecionada.envios.map((e) => (
          <div key={String(e.id)} class="card" style={{ marginBottom: 8 }}>
            <p style={{ margin: 0, fontWeight: 600 }}>{String(e.paciente_name)}</p>
            <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{String(e.mensagem)}</p>
            {e.whatsapp_link ? (
              <a
                class="btn-secondary"
                style={{ marginTop: 8, textDecoration: "none" }}
                href={String(e.whatsapp_link)}
                target="_blank"
                rel="noreferrer"
                onClick={() => api("POST", `/api/mensagens/${selecionada.id}/envios/${e.id}/enviado`).catch(() => {})}
              >
                Abrir WhatsApp
              </a>
            ) : (
              <p style={{ color: "#8B1D1D", fontSize: 13 }}>Telefone inválido</p>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div>
      <h1 style={{ fontSize: 24, margin: "0 0 16px" }}>Mensagens</h1>
      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}
      <label class="label">Título</label>
      <input class="field" value={titulo} onInput={(e) => setTitulo((e.target as HTMLInputElement).value)} />
      <label class="label" style={{ marginTop: 12 }}>Mensagem (use {"{nome}"})</label>
      <textarea
        class="field"
        style={{ height: 100, paddingTop: 12 }}
        value={texto}
        onInput={(e) => setTexto((e.target as HTMLTextAreaElement).value)}
      />
      <button class="btn-primary" style={{ marginTop: 12 }} onClick={criar}>Criar mensagem</button>

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Enviadas / agendadas</h2>
      {mensagens.map((m) => (
        <button
          key={String(m.id)}
          class="card"
          style={{ width: "100%", textAlign: "left", marginBottom: 8, cursor: "pointer" }}
          onClick={() => abrir(Number(m.id))}
        >
          <p style={{ margin: 0, fontWeight: 600 }}>{String(m.titulo)}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>
            {String(m.envios)} envios · {String(m.enviados)} enviados
          </p>
        </button>
      ))}
    </div>
  );
}
