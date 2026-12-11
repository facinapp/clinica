import { useState } from "preact/hooks";
import { api, type TipoAtendimento } from "../api";
import { formatBRL, formatPhoneBR, rotuloDia } from "../lib/format";
import { useResource } from "../lib/use-resource";
import { ErrorState } from "../components/ui/error-state";
import { Skeleton } from "../components/ui/skeleton";

interface Horario { aberto: boolean; inicio: string; fim: string }

interface Loja {
  nome: string;
  whatsapp: string;
  endereco: string;
  horarios?: Record<string, Horario>;
  mostrar_marca?: boolean;
  marca?: string;
}

export function PaginaPublica(props: { tenant?: string }) {
  const qs = props.tenant ? `?tenant=${encodeURIComponent(props.tenant)}` : "";
  const [tentativa, setTentativa] = useState(0);
  const recurso = useResource(async () => {
    const [loja, tipos] = await Promise.all([
      api<Loja>("GET", `/api/public/loja${qs}`),
      api<{ tipos: TipoAtendimento[] }>("GET", `/api/public/tipos${qs}`),
    ]);
    return { loja, tipos: tipos.tipos };
  }, `${props.tenant ?? "padrao"}-${tentativa}`);

  const loja = recurso.data?.loja;
  const tipos = recurso.data?.tipos ?? [];
  const horas = loja?.horarios
    ? Object.entries(loja.horarios)
      .filter(([, dia]) => dia?.aberto && dia.inicio && dia.fim)
      .map(([idx, dia]) => ({ dia: rotuloDia(Number(idx)), ...dia }))
    : [];
  const telefone = (loja?.whatsapp ?? "").trim();
  const endereco = (loja?.endereco ?? "").trim();
  const agendar = props.tenant ? `/agendar?tenant=${encodeURIComponent(props.tenant)}` : "/agendar";

  return (
    <div class="shell">
      <header class="pub-head">
        <p class="marca">facin</p>
        <h1 class="pub-nome">{loja?.nome || (recurso.carregando ? "Carregando a clínica" : "Clínica")}</h1>
        <p class="screen-lead">Escolha o atendimento, o profissional e o horário. Sem aplicativo, sem cadastro.</p>
      </header>
      <a href={agendar} class="btn-primary" style={{ textDecoration: "none" }}>Agendar atendimento</a>

      {recurso.carregando && <Skeleton linhas={4} />}
      {recurso.erro && <ErrorState mensagem={recurso.erro} onRetry={() => setTentativa((n) => n + 1)} />}

      {tipos.length > 0 && (
        <section>
          <h2 class="section-title">Atendimentos e preços</h2>
          {tipos.map((tipo) => (
            <div key={tipo.id} class="card" style={{ marginBottom: 12 }}>
              <div class="split">
                <div>
                  <p class="row-title">{tipo.name}</p>
                  {tipo.description && <p class="row-detail">{tipo.description}</p>}
                  <p class="row-detail">{tipo.duration} min</p>
                </div>
                <p class="font-mono row-title">{formatBRL(tipo.price)}</p>
              </div>
            </div>
          ))}
        </section>
      )}

      {endereco && (
        <section>
          <h2 class="section-title">Endereço</h2>
          <p class="row-title">{endereco}</p>
        </section>
      )}

      {telefone && (
        <section>
          <h2 class="section-title">Telefone</h2>
          <p class="row-title">{formatPhoneBR(telefone) || telefone}</p>
        </section>
      )}

      {horas.length > 0 && (
        <section>
          <h2 class="section-title">Horários</h2>
          {horas.map((h) => (
            <div key={h.dia} class="split" style={{ marginBottom: 8 }}>
              <span>{h.dia}</span>
              <span class="font-mono">{h.inicio} às {h.fim}</span>
            </div>
          ))}
        </section>
      )}

      <footer class="pub-foot">
        {loja?.mostrar_marca !== false && loja?.marca && <p class="marca-linha">{loja.marca}</p>}
        <p>clinica.facin.app. Fila, prontuário e observação para clínicas.</p>
        <p>
          <a href="/privacidade">Política de Privacidade</a>
          {!props.tenant && <> · <a href="/painel">Painel</a></>}
        </p>
      </footer>
    </div>
  );
}
