/** Casca do painel: entra, escolhe o módulo e mostra uma tela por vez. */
import { useEffect, useState } from "preact/hooks";
import { api, getToken, setToken } from "./api";
import { AtendimentoDetalhe } from "./components/atendimento-detalhe";
import { AtendimentoNovo } from "./components/atendimento-novo";
import { AtendimentosLista } from "./components/atendimentos-lista";
import { CaixaView } from "./components/caixa-view";
import { HojeView } from "./components/hoje-view";
import { LeitosView } from "./components/leitos-view";
import { LoginView } from "./components/login-view";
import { MessagesView } from "./components/messages-view";
import { PacienteDetalhe } from "./components/paciente-detalhe";
import { PacienteForm } from "./components/paciente-form";
import { PacientesLista } from "./components/pacientes-lista";
import { ProfissionalDetalhe, ProfissionalForm, ProfissionaisLista } from "./components/profissionais-view";
import { ProntuarioView, VisitaForm } from "./components/prontuario-view";
import { RetornoView } from "./components/retorno-view";
import { PlanoBanner } from "./components/plano-banner";
import { PlanoView } from "./components/plano-view";
import { RelatoriosView } from "./components/relatorios-view";
import { SettingsView } from "./components/settings-view";
import { TipoDetalhe, TipoForm, TiposLista } from "./components/tipos-view";
import { Skeleton } from "./components/ui/skeleton";
import { MODULOS, moduloDe, type Rota } from "./nav";
import { PlanoProvider } from "./plano-context";

export function App() {
  const [logado, setLogado] = useState(false);
  const [checando, setChecando] = useState(true);
  const [rota, setRota] = useState<Rota>({ nome: "hoje" });
  const [nome, setNome] = useState("Clínica");
  const ativo = moduloDe(rota);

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

  useEffect(() => {
    if (!logado) return;
    api<{ nome?: string; shopName?: string }>("GET", "/api/settings")
      .then((d) => setNome(d.nome || d.shopName || "Clínica"))
      .catch(() => {});
  }, [logado]);

  if (checando) {
    return <div class="shell"><Skeleton linhas={4} /></div>;
  }
  if (!logado) return <LoginView onLogin={() => setLogado(true)} />;

  return (
    <div class="shell">
      <PlanoProvider>
      <header class="topbar">
        <div>
          <p class="marca">facin</p>
          <p class="negocio">{nome}</p>
        </div>
        <button
          type="button"
          class="btn-secondary slim"
          onClick={() => { setToken(null); setLogado(false); setRota({ nome: "hoje" }); }}
        >
          Sair
        </button>
      </header>
      <PlanoBanner onAbrir={() => setRota({ nome: "plano" })} />

      {rota.nome === "hoje" && <HojeView ir={setRota} />}
      {rota.nome === "atendimentos" && <AtendimentosLista ir={setRota} />}
      {rota.nome === "atendimento-novo" && <AtendimentoNovo ir={setRota} />}
      {rota.nome === "atendimento" && <AtendimentoDetalhe id={rota.id} ir={setRota} />}
      {rota.nome === "pacientes" && <PacientesLista ir={setRota} />}
      {rota.nome === "paciente-novo" && <PacienteForm ir={setRota} />}
      {rota.nome === "paciente" && <PacienteDetalhe id={rota.id} ir={setRota} />}
      {rota.nome === "paciente-editar" && <PacienteForm id={rota.id} ir={setRota} />}
      {rota.nome === "prontuario" && <ProntuarioView ir={setRota} />}
      {rota.nome === "prontuario-visita" && <VisitaForm id={rota.id} ir={setRota} />}
      {rota.nome === "leitos" && <LeitosView />}
      {rota.nome === "caixa" && <CaixaView ir={setRota} />}
      {rota.nome === "profissionais" && <ProfissionaisLista ir={setRota} />}
      {rota.nome === "profissional-novo" && <ProfissionalForm ir={setRota} />}
      {rota.nome === "profissional" && <ProfissionalDetalhe id={rota.id} ir={setRota} />}
      {rota.nome === "tipos" && <TiposLista ir={setRota} />}
      {rota.nome === "tipo-novo" && <TipoForm ir={setRota} />}
      {rota.nome === "tipo" && <TipoDetalhe id={rota.id} ir={setRota} />}
      {rota.nome === "retorno" && <RetornoView ir={setRota} />}
      {rota.nome === "mensagens" && <MessagesView ir={setRota} />}
      {rota.nome === "ajustes" && <SettingsView />}
      {rota.nome === "plano" && <PlanoView />}
      {rota.nome === "relatorios" && <RelatoriosView ir={setRota} />}

      <nav class="module-nav" aria-label="Módulos da clínica">
        {MODULOS.map((m) => (
          <button
            key={m.nome}
            type="button"
            class={ativo === m.nome ? "on" : ""}
            onClick={() => setRota({ nome: m.nome })}
          >
            {m.label}
          </button>
        ))}
      </nav>
      </PlanoProvider>
    </div>
  );
}
