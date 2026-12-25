import { useEffect, useState } from "preact/hooks";
import { api, mensagemErro, setToken } from "../api";
import { useResource } from "../lib/use-resource";
import { Card } from "./ui/card";
import { ScreenState } from "./ui/screen-state";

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
  pix_chave: string;
  pix_nome: string;
  pix_cidade: string;
  dias_semana: string[];
}

export function SettingsView() {
  const recurso = useResource(() => api<Settings>("GET", "/api/settings"), "ajustes");
  const [s, setS] = useState<Settings | null>(null);
  const [slug, setSlug] = useState("");
  const [senha, setSenha] = useState("");
  const [senhaAtual, setSenhaAtual] = useState("");
  const [pinNovo, setPinNovo] = useState("");
  const [pinAtual, setPinAtual] = useState("");
  const [erro, setErro] = useState("");
  const [ok, setOk] = useState("");
  const base = s ?? recurso.data;

  useEffect(() => {
    if (recurso.data) setS(recurso.data);
  }, [recurso.data]);

  useEffect(() => {
    api<{ tenant: string }>("GET", "/api/auth/me")
      .then((d) => setSlug(d.tenant))
      .catch(() => {});
  }, []);

  async function salvar() {
    if (!base) return;
    setErro("");
    setOk("");
    try {
      const salvo = await api<{ settings: Settings }>("PUT", "/api/settings", base);
      setS(salvo.settings);
      setOk("Ajustes salvos.");
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function trocarSenha() {
    setErro("");
    setOk("");
    try {
      const d = await api<{ token?: string; tenant?: string }>("PUT", "/api/auth/senha", { senha, senha_atual: senhaAtual });
      // Senha nova derruba os tokens antigos: guarda o novo para seguir logado.
      if (d.token) setToken(d.token, d.tenant);
      setSenha("");
      setSenhaAtual("");
      setOk("Senha da conta atualizada.");
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function trocarPin() {
    setErro("");
    setOk("");
    try {
      // PIN atual OU a senha da conta (o mesmo campo serve aos dois).
      const d = await api<{ token?: string; tenant?: string }>("PUT", "/api/owner/pin", {
        pin_novo: pinNovo, pin_atual: pinAtual, senha: pinAtual,
      });
      // PIN novo derruba os tokens antigos: guarda o novo para seguir logado.
      if (d.token) setToken(d.token, d.tenant);
      setPinNovo("");
      setPinAtual("");
      setOk("PIN do painel atualizado.");
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  async function trocarSlug() {
    setErro("");
    setOk("");
    try {
      const d = await api<{ tenant: string; token?: string }>("POST", "/api/auth/slug", { slug });
      // O token antigo era do endereço antigo: guarda o novo para seguir logado.
      if (d.token) setToken(d.token, d.tenant);
      setSlug(d.tenant);
      setOk(`Endereço atualizado: /p/${d.tenant}`);
    } catch (e) {
      setErro(mensagemErro(e));
    }
  }

  return (
    <section>
      <h1 class="screen-title">Ajustes</h1>
      <p class="screen-lead">Nome da clínica, expediente, sinal, a senha da conta e o PIN.</p>
      <ScreenState carregando={recurso.carregando && !base} erro={recurso.erro && !base ? recurso.erro : ""} onRetry={recurso.reload} vazio={false}>
        {base && (
          <>
            {erro && <p class="banner-erro" role="alert">{erro}</p>}
            {ok && <p class="banner-ok" role="status">{ok}</p>}
            <label class="label" htmlFor="nome-clinica">Nome da clínica</label>
            <input id="nome-clinica" class="field" value={base.nome} onInput={(e) => setS({ ...base, nome: (e.target as HTMLInputElement).value })} />
            <label class="label" htmlFor="zap">WhatsApp</label>
            <input id="zap" class="field" value={base.whatsapp} onInput={(e) => setS({ ...base, whatsapp: (e.target as HTMLInputElement).value })} />
            <label class="label" htmlFor="end">Endereço</label>
            <input id="end" class="field" value={base.endereco} onInput={(e) => setS({ ...base, endereco: (e.target as HTMLInputElement).value })} />
            <label class="label" htmlFor="antec">Antecedência mínima (minutos)</label>
            <input id="antec" class="field font-mono" type="number" value={base.antecedencia_minima_min} onInput={(e) => setS({ ...base, antecedencia_minima_min: Number((e.target as HTMLInputElement).value) })} />
            <label class="label" htmlFor="intervalo">Intervalo entre horários (minutos)</label>
            <input id="intervalo" class="field font-mono" type="number" value={base.intervalo_min} onInput={(e) => setS({ ...base, intervalo_min: Number((e.target as HTMLInputElement).value) })} />
            <label class="label" htmlFor="retorno-dias">Dias para a lista Hora de voltar</label>
            <input id="retorno-dias" class="field font-mono" type="number" value={base.retorno_dias} onInput={(e) => setS({ ...base, retorno_dias: Number((e.target as HTMLInputElement).value) })} />
            <label class="label" htmlFor="sinal">Sinal</label>
            <select id="sinal" class="field" value={base.sinal_tipo} onChange={(e) => setS({ ...base, sinal_tipo: (e.target as HTMLSelectElement).value })}>
              <option value="nenhum">Sem sinal</option>
              <option value="fixo">Valor fixo (R$)</option>
              <option value="percentual">Percentual (%)</option>
            </select>
            {base.sinal_tipo !== "nenhum" && (
              <>
                <label class="label" htmlFor="sinal-valor">Valor do sinal</label>
                <input id="sinal-valor" class="field font-mono" type="number" value={base.sinal_valor} onInput={(e) => setS({ ...base, sinal_valor: Number((e.target as HTMLInputElement).value) })} />
              </>
            )}
            <h2 class="section-title">Pix da clínica</h2>
            <p class="row-detail">O sinal cai nesta chave. Sem chave, a agenda não mostra Pix.</p>
            <label class="label" htmlFor="pix-chave">Chave Pix (CPF/CNPJ só números, celular com +55, e-mail ou chave aleatória)</label>
            <input id="pix-chave" class="field" autoComplete="off" maxLength={77} value={base.pix_chave ?? ""} onInput={(e) => setS({ ...base, pix_chave: (e.target as HTMLInputElement).value })} />
            <label class="label" htmlFor="pix-nome">Nome de quem recebe</label>
            <input id="pix-nome" class="field" maxLength={25} value={base.pix_nome ?? ""} onInput={(e) => setS({ ...base, pix_nome: (e.target as HTMLInputElement).value })} />
            <label class="label" htmlFor="pix-cidade">Cidade</label>
            <input id="pix-cidade" class="field" maxLength={15} value={base.pix_cidade ?? ""} onInput={(e) => setS({ ...base, pix_cidade: (e.target as HTMLInputElement).value })} />
            <h2 class="section-title">Expediente</h2>
            {(base.dias_semana ?? []).map((nome, i) => {
              const dia = base.horarios[String(i)] ?? { aberto: false, inicio: "07:00", fim: "19:00" };
              return (
                <Card key={nome} style={{ marginBottom: 8 }}>
                  <label class="check-row" style={{ margin: 0 }}>
                    <input
                      type="checkbox"
                      checked={dia.aberto}
                      onChange={(e) => {
                        const horarios = { ...base.horarios, [String(i)]: { ...dia, aberto: (e.target as HTMLInputElement).checked } };
                        setS({ ...base, horarios });
                      }}
                    />
                    {nome}
                  </label>
                  {dia.aberto && (
                    <div class="split" style={{ marginTop: 8 }}>
                      <input class="field font-mono" value={dia.inicio} onInput={(e) => setS({ ...base, horarios: { ...base.horarios, [String(i)]: { ...dia, inicio: (e.target as HTMLInputElement).value } } })} />
                      <input class="field font-mono" value={dia.fim} onInput={(e) => setS({ ...base, horarios: { ...base.horarios, [String(i)]: { ...dia, fim: (e.target as HTMLInputElement).value } } })} />
                    </div>
                  )}
                </Card>
              );
            })}
            <button type="button" class="btn-primary" onClick={salvar}>Salvar ajustes</button>

            <h2 class="section-title">Senha da conta</h2>
            <p class="row-detail">Para trocar, informe a senha atual. Esqueceu a senha? Fale com o suporte.</p>
            <label class="label" htmlFor="senha-atual">Senha atual</label>
            <input id="senha-atual" class="field" type="password" autoComplete="current-password" value={senhaAtual} onInput={(e) => setSenhaAtual((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="nova-senha">Nova senha</label>
            <input id="nova-senha" class="field" type="password" autoComplete="new-password" value={senha} onInput={(e) => setSenha((e.target as HTMLInputElement).value)} />
            <button type="button" class="btn-secondary" onClick={trocarSenha}>Trocar senha</button>

            <h2 class="section-title">PIN do painel</h2>
            <p class="row-detail">PIN novo de 6 a 8 dígitos. Se já existe um PIN, informe o PIN atual ou a senha da conta.</p>
            <label class="label" htmlFor="pin-atual">PIN atual ou senha da conta</label>
            <input id="pin-atual" class="field" type="password" autoComplete="off" value={pinAtual} onInput={(e) => setPinAtual((e.target as HTMLInputElement).value)} />
            <label class="label" htmlFor="pin-novo">PIN novo</label>
            <input id="pin-novo" class="field font-mono" type="password" inputMode="numeric" maxLength={8} autoComplete="off" value={pinNovo} onInput={(e) => setPinNovo((e.target as HTMLInputElement).value)} />
            <button type="button" class="btn-secondary" onClick={trocarPin}>Salvar PIN</button>

            <h2 class="section-title">Endereço público</h2>
            <p class="row-detail">Página da clínica: /p/{slug || "..."}. Dá para trocar uma vez só, antes do plano pago.</p>
            <label class="label" htmlFor="slug">Endereço</label>
            <input id="slug" class="field" value={slug} onInput={(e) => setSlug((e.target as HTMLInputElement).value)} />
            <button type="button" class="btn-secondary" onClick={trocarSlug}>Trocar endereço</button>
          </>
        )}
      </ScreenState>
    </section>
  );
}
