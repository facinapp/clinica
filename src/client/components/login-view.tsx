/** Login do dono — PIN ou conta (e-mail e senha). */
import { useState } from "preact/hooks";
import { api, setToken } from "../api";

export function LoginView(props: { onLogin: (tenant: string) => void }) {
  const [modo, setModo] = useState<"pin" | "conta">("pin");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [nomeClinica, setNomeClinica] = useState("");
  const [cadastro, setCadastro] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [criarPin, setCriarPin] = useState(false);

  async function entrarPin() {
    setErro("");
    setCarregando(true);
    try {
      if (criarPin) {
        await api("POST", "/api/owner/setup", { pin });
      }
      const d = await api<{ token: string; tenant: string }>("POST", "/api/owner/login", { pin });
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes("Nenhum PIN criado")) {
        setCriarPin(true);
        setErro("Crie o PIN de acesso do painel (4 a 8 dígitos). Só a primeira vez.");
      } else {
        setErro(msg);
      }
    } finally {
      setCarregando(false);
    }
  }

  async function entrarConta() {
    setErro("");
    setCarregando(true);
    try {
      const path = cadastro ? "/api/auth/cadastro" : "/api/auth/login";
      const body = cadastro
        ? { email, senha, nome_clinica: nomeClinica }
        : { email, senha };
      const d = await api<{ token: string; tenant: string }>("POST", path, body);
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      setErro((e as Error).message);
    } finally {
      setCarregando(false);
    }
  }

  return (
    <div style={{ maxWidth: 480, margin: "0 auto", padding: "20px", minHeight: "100dvh" }}>
      <p style={{ fontWeight: 700, fontSize: 28, color: "#12663D", margin: "24px 0 4px" }}>facin</p>
      <h1 style={{ fontSize: 28, margin: "0 0 4px" }}>Painel do dono</h1>
      <p style={{ color: "#57534C", margin: "0 0 20px" }}>
        Entre com o PIN da clínica ou com a sua conta.
      </p>

      <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
        <button
          class="btn-secondary"
          style={{ background: modo === "pin" ? "#E3F1EA" : undefined, borderColor: modo === "pin" ? "#12663D" : undefined }}
          onClick={() => setModo("pin")}
        >
          PIN
        </button>
        <button
          class="btn-secondary"
          style={{ background: modo === "conta" ? "#E3F1EA" : undefined, borderColor: modo === "conta" ? "#12663D" : undefined }}
          onClick={() => setModo("conta")}
        >
          Conta
        </button>
      </div>

      {erro && (
        <p style={{ color: "#8B1D1D", background: "#FBE6E4", border: "1px solid #C8524B", borderRadius: 12, padding: 12 }}>
          {erro}
        </p>
      )}

      {modo === "pin" && (
        <div>
          <label class="label">{criarPin ? "Crie o PIN" : "PIN"}</label>
          <input
            class="field font-mono"
            type="password"
            inputMode="numeric"
            value={pin}
            maxLength={8}
            onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
          />
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={carregando || pin.length < 4} onClick={entrarPin}>
            {carregando ? "Entrando..." : criarPin ? "Criar PIN e entrar" : "Entrar"}
          </button>
        </div>
      )}

      {modo === "conta" && (
        <div>
          {cadastro && (
            <>
              <label class="label">Nome da clínica</label>
              <input class="field" value={nomeClinica} onInput={(e) => setNomeClinica((e.target as HTMLInputElement).value)} />
            </>
          )}
          <label class="label" style={{ marginTop: cadastro ? 12 : 0 }}>E-mail</label>
          <input class="field" type="email" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          <label class="label" style={{ marginTop: 12 }}>Senha</label>
          <input class="field" type="password" value={senha} onInput={(e) => setSenha((e.target as HTMLInputElement).value)} />
          <button class="btn-primary" style={{ marginTop: 16 }} disabled={carregando} onClick={entrarConta}>
            {carregando ? "Entrando..." : cadastro ? "Criar conta" : "Entrar"}
          </button>
          <button
            class="btn-secondary"
            style={{ marginTop: 8 }}
            onClick={() => setCadastro(!cadastro)}
          >
            {cadastro ? "Já tenho conta" : "Criar conta da clínica"}
          </button>
        </div>
      )}
    </div>
  );
}
