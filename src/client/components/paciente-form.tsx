import { useEffect, useState } from "preact/hooks";
import { api, mensagemErro, type Paciente } from "../api";
import type { Ir } from "../nav";

export function PacienteForm(props: { ir: Ir; id?: number }) {
  const editando = typeof props.id === "number";
  const [nome, setNome] = useState("");
  const [telefone, setTelefone] = useState("");
  const [email, setEmail] = useState("");
  const [alergias, setAlergias] = useState("");
  const [observacoes, setObservacoes] = useState("");
  // Aceite do paciente (LGPD art. 11): começa desmarcado, o painel pergunta.
  const [termo, setTermo] = useState(false);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(editando);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (!editando || props.id == null) return;
    let vivo = true;
    api<Paciente & { observacoes?: string }>("GET", `/api/owner/pacientes/${props.id}`)
      .then((p) => {
        if (!vivo) return;
        setNome(p.name ?? "");
        setTelefone(p.phone ?? "");
        setEmail(p.email ?? "");
        setAlergias(p.alergias ?? "");
        setObservacoes(p.observacoes ?? "");
      })
      .catch((e: unknown) => { if (vivo) setErro(mensagemErro(e)); })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [props.id]);

  async function salvar() {
    setErro("");
    setSalvando(true);
    try {
      if (editando && props.id != null) {
        await api("PUT", `/api/owner/pacientes/${props.id}`, {
          name: nome, phone: telefone, email, alergias, observacoes,
        });
        props.ir({ nome: "paciente", id: props.id });
      } else {
        const criado = await api<{ id: number }>("POST", "/api/owner/pacientes", {
          name: nome, phone: telefone, email, alergias, observacoes, termo_aceito: termo,
        });
        props.ir({ nome: "paciente", id: criado.id });
      }
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "pacientes" })}>Voltar</button>
      <h1 class="screen-title">{editando ? "Editar paciente" : "Novo paciente"}</h1>
      <p class="screen-lead">Nome e telefone com DDD. Alergias ficam em destaque no atendimento.</p>
      {carregando && <p class="screen-lead">Carregando...</p>}
      {erro && <p class="banner-erro" role="alert">{erro}</p>}
      {!carregando && (
        <>
          <label class="label" htmlFor="pac-nome">Nome</label>
          <input id="pac-nome" class="field" value={nome} onInput={(e) => setNome((e.target as HTMLInputElement).value)} />
          <label class="label" htmlFor="pac-tel">Telefone com DDD</label>
          <input id="pac-tel" class="field" inputMode="tel" value={telefone} onInput={(e) => setTelefone((e.target as HTMLInputElement).value)} />
          <label class="label" htmlFor="pac-email">E-mail</label>
          <input id="pac-email" class="field" type="email" value={email} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
          <label class="label" htmlFor="pac-alergia">Alergias</label>
          <input id="pac-alergia" class="field" value={alergias} onInput={(e) => setAlergias((e.target as HTMLInputElement).value)} />
          <label class="label" htmlFor="pac-obs">Observações</label>
          <input id="pac-obs" class="field" value={observacoes} onInput={(e) => setObservacoes((e.target as HTMLInputElement).value)} />
          {!editando && (
            <label class="check-row">
              <input type="checkbox" checked={termo} onChange={(e) => setTermo((e.target as HTMLInputElement).checked)} />
              O paciente autorizou a clínica a usar os dados dele, inclusive os de saúde, para o atendimento.
            </label>
          )}
          <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>
            {salvando ? "Salvando..." : "Salvar paciente"}
          </button>
        </>
      )}
    </section>
  );
}
