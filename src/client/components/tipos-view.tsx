import { useState } from "preact/hooks";
import { api, mensagemErro, type TipoAtendimento } from "../api";
import { formatBRL } from "../lib/format";
import { useResource } from "../lib/use-resource";
import type { Ir } from "../nav";
import { Card } from "./ui/card";
import { List, ListRow } from "./ui/list";
import { ScreenState } from "./ui/screen-state";

export function TiposLista(props: { ir: Ir }) {
  const recurso = useResource(
    () => api<{ tipos: TipoAtendimento[] }>("GET", "/api/owner/tipos"),
    "tipos",
  );
  const lista = recurso.data?.tipos ?? [];
  return (
    <section>
      <h1 class="screen-title">Tipos</h1>
      <p class="screen-lead">O que a clínica oferece, com duração e preço.</p>
      <button type="button" class="btn-primary" onClick={() => props.ir({ nome: "tipo-novo" })}>Novo tipo</button>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && lista.length === 0}
        vazioTitulo="Nenhum tipo cadastrado"
        vazioTexto="Sem tipo, a página pública e a agenda ficam sem o que oferecer."
        vazioAcao="Cadastrar tipo"
        onVazio={() => props.ir({ nome: "tipo-novo" })}
      >
        <List>
          {lista.map((t) => (
            <ListRow
              key={t.id}
              titulo={t.name}
              detalhe={`${t.duration} min`}
              aside={<span class="font-mono row-title">{formatBRL(t.price)}</span>}
              onClick={() => props.ir({ nome: "tipo", id: t.id })}
            />
          ))}
        </List>
      </ScreenState>
    </section>
  );
}

export function TipoForm(props: { ir: Ir }) {
  const [nome, setNome] = useState("");
  const [descricao, setDescricao] = useState("");
  const [duracao, setDuracao] = useState("30");
  const [preco, setPreco] = useState("0");
  const [erro, setErro] = useState("");
  const [salvando, setSalvando] = useState(false);

  async function salvar() {
    setErro("");
    if (nome.trim().length < 2) { setErro("Informe o nome."); return; }
    setSalvando(true);
    try {
      const criado = await api<{ id: number }>("POST", "/api/owner/tipos", {
        name: nome,
        description: descricao,
        duration: Number(duracao),
        price: Number(preco),
      });
      props.ir({ nome: "tipo", id: criado.id });
    } catch (e) {
      setErro(mensagemErro(e));
    } finally {
      setSalvando(false);
    }
  }

  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "tipos" })}>Voltar</button>
      <h1 class="screen-title">Novo tipo</h1>
      {erro && <p class="banner-erro" role="alert">{erro}</p>}
      <label class="label" htmlFor="tipo-nome">Nome</label>
      <input id="tipo-nome" class="field" value={nome} onInput={(e) => setNome((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="tipo-desc">Descrição</label>
      <input id="tipo-desc" class="field" value={descricao} onInput={(e) => setDescricao((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="tipo-dur">Duração (minutos)</label>
      <input id="tipo-dur" class="field font-mono" inputMode="numeric" value={duracao} onInput={(e) => setDuracao((e.target as HTMLInputElement).value)} />
      <label class="label" htmlFor="tipo-preco">Preço (R$)</label>
      <input id="tipo-preco" class="field font-mono" inputMode="decimal" value={preco} onInput={(e) => setPreco((e.target as HTMLInputElement).value)} />
      <button type="button" class="btn-primary" disabled={salvando} onClick={salvar}>
        {salvando ? "Salvando..." : "Salvar tipo"}
      </button>
    </section>
  );
}

export function TipoDetalhe(props: { id: number; ir: Ir }) {
  const recurso = useResource(async () => {
    const d = await api<{ tipos: TipoAtendimento[] }>("GET", "/api/owner/tipos");
    return d.tipos.find((t) => t.id === props.id) ?? null;
  }, `tipo-${props.id}`);
  const tipo = recurso.data;
  return (
    <section>
      <button type="button" class="btn-secondary slim" onClick={() => props.ir({ nome: "tipos" })}>Voltar</button>
      <ScreenState
        carregando={recurso.carregando}
        erro={recurso.erro}
        onRetry={recurso.reload}
        vazio={!recurso.carregando && !recurso.erro && !tipo}
        vazioTitulo="Tipo não encontrado"
        vazioTexto="Volte à lista e escolha de novo."
        vazioAcao="Ver tipos"
        onVazio={() => props.ir({ nome: "tipos" })}
      >
        {tipo && (
          <>
            <h1 class="screen-title">{tipo.name}</h1>
            <p class="caixa-total font-mono">{formatBRL(tipo.price)}</p>
            <Card>
              <p class="row-detail">{tipo.duration} minutos</p>
              {tipo.description && <p class="row-title" style={{ marginTop: 8 }}>{tipo.description}</p>}
            </Card>
            <p class="row-detail" style={{ marginTop: 12 }}>
              Este valor aparece na página pública e entra no atendimento novo.
            </p>
          </>
        )}
      </ScreenState>
    </section>
  );
}
