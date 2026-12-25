import { useState } from "preact/hooks";
import { api, mensagemErro, type Profissional, type TipoAtendimento } from "../api";
import { hojeISO } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { DateInput } from "./date-input";
import { ScreenState } from "./ui/screen-state";

export function AtendimentoNovo(props: { ir: Ir }) {
  const base = useResource(async () => {
    const [tipos, profissionais] = await Promise.all([
      api<{ tipos: TipoAtendimento[] }>("GET", "/api/owner/tipos"),
      api<{ profissionais: Profissional[] }>("GET", "/api/owner/profissionais"),
    ]);
    return { tipos: tipos.tipos, profissionais: profissionais.profissionais };
  }, "novo-atendimento");
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [tipoId, setTipoId] = useState(0);
  const [profissionalId, setProfissionalId] = useState(0);
  const [data, setData] = useState(hojeISO());
  const [hora, setHora] = useState("08:00");
  const [encaixe, setEncaixe] = useState(false);
  // Aceite do paciente (LGPD art. 11): começa desmarcado, o painel pergunta.
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    setErro("");
    if (nome.trim().length < 2) { setErro("Informe o nome do paciente."); return; }
    if (tipoId <= 0 || profissionalId <= 0) { setErro("Escolha o tipo e o profissional."); return; }
    if (!termo) { setErro("Pergunte ao paciente e marque a autorização do uso dos dados."); return; }
    setSalvando(true);
    try {
      const criado = await api<{ atendimento_id: number }>("POST", "/api/owner/atendimentos", {
        nome, telefone, tipo_id: tipoId, profissional_id: profissionalId,
        data, hora, is_encaixe: encaixe, termo_aceito: termo,
      });
      props.ir({ nome: "atendimento", id: criado.atendimento_id });
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  const tipos = base.data?.tipos.filter((t) => t.name !== "Diária de observação") ?? [];
  const profissionais = base.data?.profissionais ?? [];

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "atendimentos" })}>Voltar</button>
      <h1 class="screen-title">Novo atendimento</h1>
      <p class="screen-lead">Horário marcado ou encaixe de quem chegou sem hora.</p>
      <ScreenState carregando={base.carregando} erro={base.erro} onRetry={base.reload} vazio={false}>
        {erro && <p class="banner-erro" role="alert">{erro}</p>}
        <label class="label" htmlFor="nome-atd">Nome do paciente</label>
        <input id="nome-atd" class="field" value={nome} onInput={(e) => setNome((e.target as HTMLInputElement).value)} />
        <label class="label" htmlFor="tel-atd">Telefone com DDD</label>
        <input id="tel-atd" class="field" inputMode="tel" placeholder="(81) 99999-0000" value={telefone} onInput={(e) => setTelefone((e.target as HTMLInputElement).value)} />
        <label class="label" htmlFor="tipo-atd">Tipo</label>
        <select id="tipo-atd" class="field" value={tipoId} onChange={(e) => setTipoId(Number((e.target as HTMLSelectElement).value))}>
          <option value={0}>Escolha</option>
          {tipos.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <label class="label" htmlFor="prof-atd">Profissional</label>
        <select id="prof-atd" class="field" value={profissionalId} onChange={(e) => setProfissionalId(Number((e.target as HTMLSelectElement).value))}>
          <option value={0}>Escolha</option>
          {profissionais.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <label class="label" htmlFor="data-atd">Data</label>
        <DateInput id="data-atd" value={data} onChange={setData} />
        <label class="label" htmlFor="hora-atd">Hora</label>
        <input id="hora-atd" class="field font-mono" value={hora} onInput={(e) => setHora((e.target as HTMLInputElement).value)} />
        <label class="check-row">
          <input type="checkbox" checked={encaixe} onChange={(e) => setEncaixe((e.target as HTMLInputElement).checked)} />
          Encaixe (entra na fila com senha)
        </label>
        <label class="check-row">
          <input type="checkbox" checked={termo} onChange={(e) => setTermo((e.target as HTMLInputElement).checked)} />
          O paciente autorizou a clínica a usar os dados dele, inclusive os de saúde, para o atendimento, e aceitou o termo e a <a href="/privacidade" target="_blank" rel="noopener">política de privacidade</a>.
        </label>
        <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>
          {salvando ? "Salvando..." : "Salvar atendimento"}
        </button>
      </ScreenState>
    </section>
  );
}
