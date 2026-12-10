/** Entrada do painel: conta (e-mail e senha) ou PIN da clínica. */
import { useEffect, useState } from "preact/hooks";
import { api, setToken } from "../api";

export function LoginView(props: { onLogin: (tenant: string) => void }) {
  const [modo, setModo] = useState<"conta" | "pin">("conta");
  const [pin, setPin] = useState("");
  const [email, setEmail] = useState("");
  const [senha, setSenha] = useState("");
  const [nomeClinica, setNomeClinica] = useState("");
  const [cadastro, setCadastro] = useState(false);
  const [recuperar, setRecuperar] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(false);
  const [criarPin, setCriarPin] = useState(false);
  const [nomeNegocio, setNomeNegocio] = useState("");

  useEffect(() => {
    api<{ nome?: string; shopName?: string }>("GET", "/api/public/loja")
      .then((d) => setNomeNegocio(d.nome || d.shopName || ""))
      .catch(() => {});
  }, []);

  async function entrarPin() {
    setErro("");
    setCarregando(true);
    try {
      if (criarPin) await api("POST", "/api/owner/setup", { pin });
      const d = await api<{ token: string; tenant: string }>("POST", "/api/owner/login", { pin });
      setToken(d.token, d.tenant);
      props.onLogin(d.tenant);
    } catch (e) {
      const msg = (e as Error).message;
      if (msg.includes("Nenhum PIN criado")) {
        setCriarPin(true);
        setErro("Crie o PIN do painel, de 4 a 8 dígitos. Só a primeira vez.");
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
      const body = cadastro ? { email, senha, nome_clinica: nomeClinica } : { email, senha };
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
    <div class="shell">
      <p class="marca">facin</p>
      <p class="produto">Clínica</p>
      <h1 class="screen-title">{nomeNegocio || "Sua clínica"}</h1>
      <p class="screen-lead">Painel da clínica. Entre com a conta ou com o PIN.</p>

      <div class="modo-row" role="tablist">
        <button type="button" class={modo === "conta" ? "modo on" : "modo"} onClick={() => { setModo("conta"); setErro(""); }}>
          Conta
        </button>
        <button type="button" class={modo === "pin" ? "modo on" : "modo"} onClick={() => { setModo("pin"); setErro(""); setRecuperar(false); }}>
          PIN
        </button>
      </div>

      {erro && <p class="banner-erro" role="alert">{erro}</p>}

      {modo === "conta" && !recuperar && (
        <div>
          <p class="row-detail">E-mail e senha da conta da clínica.</p>
          {cadastro && (
            <>
              <label class="label" htmlFor="nome-cad">Nome da clínica</label>
              <input id="nome-cad" class="field" value={nomeClinica} onInput={(e) => setNomeClinica((e.target as HTMLInputElement).value)} />
            </>
          )}
          <label class="label" htmlFor="email">E-mail</label>
          <input id="email" class="field" type="email" autoComplete="username" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          <label class="label" htmlFor="senha">Senha</label>
          <input id="senha" class="field" type="password" autoComplete={cadastro ? "new-password" : "current-password"} value={senha} onInput={(e) => setSenha((e.target as HTMLInputElement).value)} />
          <button type="button" class="btn-primary" disabled={carregando} onClick={entrarConta}>
            {carregando ? "Entrando..." : cadastro ? "Criar conta" : "Entrar"}
          </button>
          <button type="button" class="btn-secondary" onClick={() => { setCadastro(!cadastro); setErro(""); }}>
            {cadastro ? "Já tenho conta" : "Criar conta da clínica"}
          </button>
          {!cadastro && (
            <button type="button" class="link-btn" onClick={() => { setRecuperar(true); setErro(""); }}>
              Esqueci a senha
            </button>
          )}
        </div>
      )}

      {modo === "conta" && recuperar && (
        <div class="card">
          <p class="row-title">Recuperar a senha</p>
          <p class="row-detail">
            Entre com o PIN da clínica. Em Ajustes, no fim da tela, defina a senha nova da conta.
          </p>
          <button type="button" class="btn-primary" onClick={() => { setModo("pin"); setRecuperar(false); }}>
            Entrar com o PIN
          </button>
          <button type="button" class="btn-secondary" onClick={() => setRecuperar(false)}>Voltar para a conta</button>
        </div>
      )}

      {modo === "pin" && (
        <div>
          <p class="row-detail">{criarPin ? "Crie o PIN de 4 a 8 dígitos. Ele abre o painel neste aparelho." : "PIN da clínica, de 4 a 8 dígitos."}</p>
          <label class="label" htmlFor="pin">{criarPin ? "Novo PIN" : "PIN"}</label>
          <input
            id="pin"
            class="field font-mono"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            value={pin}
            maxLength={8}
            onInput={(e) => setPin((e.target as HTMLInputElement).value.replace(/\D/g, "").slice(0, 8))}
          />
          <button type="button" class="btn-primary" disabled={carregando || pin.length < 4} onClick={entrarPin}>
            {carregando ? "Entrando..." : criarPin ? "Criar PIN e entrar" : "Entrar com PIN"}
          </button>
        </div>
      )}
    </div>
  );
}
