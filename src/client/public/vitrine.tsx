/** Página pública de uma clínica — /p/<slug>. */
import { useEffect, useState } from "preact/hooks";
import { api, type TipoAtendimento, type Profissional } from "../api";

function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function Vitrine() {
  const slug = window.location.pathname.split("/p/")[1]?.split("/")[0] ?? "";
  const [nome, setNome] = useState("");
  const [tipos, setTipos] = useState<TipoAtendimento[]>([]);
  const [profissionais, setProfissionais] = useState<Profissional[]>([]);
  const [erro, setErro] = useState("");

  useEffect(() => {
    const qs = `?tenant=${encodeURIComponent(slug)}`;
    api<{ nome: string }>("GET", `/api/public/loja${qs}`)
      .then((d) => setNome(d.nome || slug))
      .catch(() => setNome(slug));
    api<{ tipos: TipoAtendimento[] }>("GET", `/api/public/tipos${qs}`)
      .then((d) => setTipos(d.tipos))
      .catch((e) => setErro(e.message));
    api<{ profissionais: Profissional[] }>("GET", `/api/public/profissionais${qs}`)
      .then((d) => setProfissionais(d.profissionais))
      .catch(() => {});
  }, [slug]);

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", minHeight: "100dvh" }}>
      <header style={{ padding: "24px 0 8px" }}>
        <p style={{ margin: 0, fontWeight: 700, fontSize: 28, color: "#12663D", letterSpacing: "-0.02em" }}>facin</p>
        <h1 style={{ margin: "12px 0 8px", fontSize: 32, lineHeight: 1.15, letterSpacing: "-0.02em" }}>
          {nome || "Clínica"}
        </h1>
        <p style={{ margin: 0, color: "#4A4640", fontSize: 17 }}>
          Escolha o atendimento, o profissional e o horário. Sem aplicativo, sem cadastro.
        </p>
      </header>

      <a href={`/agendar?tenant=${encodeURIComponent(slug)}`} class="btn-primary" style={{ textDecoration: "none", margin: "20px 0" }}>
        Agendar atendimento
      </a>

      {erro && <p style={{ color: "#8B1D1D" }}>{erro}</p>}

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Atendimentos</h2>
      {tipos.map((tipo) => (
        <div key={tipo.id} class="card" style={{ marginBottom: 12 }}>
          <div style={{ display: "flex", justifyContent: "space-between", gap: 12 }}>
            <div>
              <p style={{ margin: 0, fontWeight: 600, fontSize: 17 }}>{tipo.name}</p>
              <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{tipo.description}</p>
              <p style={{ margin: "8px 0 0", color: "#57534C", fontSize: 14 }}>{tipo.duration} min</p>
            </div>
            <p class="font-mono" style={{ margin: 0, fontWeight: 700, whiteSpace: "nowrap" }}>
              {formatBRL(tipo.price)}
            </p>
          </div>
        </div>
      ))}

      <h2 style={{ fontSize: 19, margin: "28px 0 12px" }}>Equipe</h2>
      {profissionais.map((prof) => (
        <div key={prof.id} class="card" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0, fontWeight: 600 }}>{prof.name}</p>
          <p style={{ margin: "4px 0 0", color: "#57534C", fontSize: 14 }}>{prof.especialidade}</p>
        </div>
      ))}

      <footer style={{ marginTop: 32, paddingTop: 16, borderTop: "1px solid #D4CEC2", color: "#57534C", fontSize: 14 }}>
        <p style={{ margin: 0 }}>clinica.facin.app. Fila, prontuário e observação para clínicas.</p>
        <p style={{ margin: "8px 0 0" }}>
          <a href="/privacidade" style={{ color: "#12663D" }}>Política de Privacidade</a>
        </p>
      </footer>
    </div>
  );
}
