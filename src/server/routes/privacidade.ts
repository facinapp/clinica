// Política de Privacidade pública do facin.app — GET /privacidade.
// A clínica é a controladora dos dados dos pacientes e o facin é o operador
// (LGPD art. 5º, VI e VII). Com ?tenant=, a página mostra o contato da
// clínica, que é com quem o titular fala primeiro.
import { tenantId, DEFAULT_TENANT } from "../lib/tenancy.ts";
import { getSettings, nomeDaLoja } from "../lib/settings.ts";


export const PRIVACIDADE_HTML = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Política de Privacidade</title>
<style>
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: #F4F1EA;
    color: #181715;
    font-family: Outfit, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    line-height: 1.6;
  }
  main { max-width: 40rem; margin: 0 auto; padding: 2.5rem 1.25rem 3rem; }
  .marca {
    font-size: 1.5rem;
    font-weight: 800;
    letter-spacing: -0.02em;
    color: #12663D;
    margin: 0;
  }
  h1 { font-size: 1.75rem; line-height: 1.25; letter-spacing: -0.02em; margin: 1.5rem 0 0.5rem; }
  h2 { font-size: 1.125rem; margin: 2rem 0 0.5rem; color: #12663D; }
  p, li { margin: 0.5rem 0; }
  ul { padding-left: 1.25rem; }
  a { color: #12663D; }
  .voltar { display: inline-block; margin-top: 2.5rem; font-weight: 600; text-decoration: none; }
  footer { margin-top: 2.5rem; padding-top: 1rem; border-top: 1px solid #D4CEC2; color: #57534C; font-size: 0.875rem; }
</style>
</head>
<body>
<main>
  <p class="marca">facin.app</p>
  <h1>Política de Privacidade</h1>
  <p>clinica.facin.app guarda a fila, o prontuário e a observação da clínica.</p>
  {{CLINICA}}
  <h2>Quem cuida dos seus dados</h2>
  <ul>
    <li><strong>A clínica onde você agenda é a controladora</strong> dos seus dados (LGPD, art. 5º, VI): é ela que decide o que guardar no seu cadastro e no seu prontuário e responde pelos seus pedidos.</li>
    <li><strong>O facin é o operador</strong> (LGPD, art. 5º, VII): fornece o sistema e trata os dados só em nome da clínica e conforme as instruções dela. O facin não usa os dados de pacientes para nada além de fazer o sistema funcionar.</li>
  </ul>

  <h2>Dados que coletamos</h2>
  <ul>
    <li><strong>Do paciente:</strong> nome, telefone, e-mail (opcional), agendamentos, tipo de atendimento e profissional. No atendimento, a clínica registra dados de saúde no prontuário: alergias, queixa, sinais vitais (pressão, temperatura, frequência cardíaca, peso), diagnóstico, receita, retorno, internação em observação e alta, além do faturamento e dos pagamentos.</li>
    <li><strong>Do dono da clínica:</strong> quando ele entra com a conta Google, nome e e-mail da conta Google; quando cria a conta com e-mail e senha, o e-mail informado.</li>
  </ul>

  <h2>Para que e com que base legal</h2>
  <p>Usamos os dados para o agendamento, a fila do dia, o prontuário, o faturamento e os lembretes por WhatsApp. Os dados de saúde são dado pessoal sensível (LGPD, art. 11): a clínica trata esses dados com o seu consentimento específico, que você dá ao marcar o aceite no agendamento ou na recepção (guardamos a data e a hora do aceite), e para a tutela da sua saúde em procedimento feito por profissionais de saúde (art. 11, II, f).</p>

  <h2>Compartilhamento</h2>
  <p>Não vendemos os seus dados nem os compartilhamos com terceiros. Só o necessário para o sistema funcionar: a hospedagem na Cloudflare e o login via Google do dono da clínica. Nenhuma página pública mostra prontuário, alergias, observações ou o nome de outros pacientes.</p>

  <h2>Seus direitos</h2>
  <p>Você pode pedir à clínica a confirmação de que ela tem dados seus, uma cópia de tudo o que ela guarda, a correção, a exclusão e a revogação do consentimento (LGPD, art. 18). A clínica tem no painel como exportar todos os dados de um paciente e excluir o cadastro: o contato (telefone e e-mail) é apagado, os agendamentos em aberto são cancelados e os lembretes param. O prontuário é guardado pelo prazo que as normas de saúde exigem (20 anos, Lei 13.787/2018), fora das listas da clínica e sem edição.</p>

  <h2>Contato</h2>
  <p>Para exercer os seus direitos, fale primeiro com a clínica onde você foi atendido (contato acima, quando a clínica cadastrou). Se não conseguir falar com a clínica, ou para assuntos do sistema, escreva para o facin: <a href="mailto:usefacin@gmail.com">usefacin@gmail.com</a>. Encaminhamos o pedido para a clínica.</p>

  <p><a class="voltar" href="/">Voltar para o agendamento</a></p>
  <footer>clinica.facin.app. Fila, prontuário e observação para clínicas.</footer>
</main>
</body>
</html>`;

function escapeHtml(texto: string): string {
  return texto.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}

/** Bloco com o nome e o contato da clínica (a controladora), quando há. */
export function blocoDaClinica(nome: string, whatsapp: string, endereco: string): string {
  if (!nome) return "";
  const partes = [`<strong>${escapeHtml(nome)}</strong>`];
  if (whatsapp) partes.push(`WhatsApp ${escapeHtml(whatsapp)}`);
  if (endereco) partes.push(escapeHtml(endereco));
  return `<p>Controladora dos seus dados nesta página: ${partes.join(" · ")}.</p>`;
}

/** Página com o contato da clínica do pedido (`?tenant=`), quando há. */
export function privacidadeHtml(nome = "", whatsapp = "", endereco = ""): string {
  return PRIVACIDADE_HTML.replace("{{CLINICA}}", blocoDaClinica(nome, whatsapp, endereco));
}

export function registerPrivacidadeRoute(app: {
  get: (path: string, handler: (c: any) => Response | Promise<Response>) => void;
}): void {
  app.get("/privacidade", async (c) => {
    const tenant = tenantId(c);
    const settings = await getSettings(tenant).catch(() => null);
    // Clínica sem nome cadastrado (ou tenant inexistente) não ganha bloco.
    const nome = !settings ? "" : settings.nome || (tenant === DEFAULT_TENANT
      ? nomeDaLoja(tenant, settings, c.env as Record<string, unknown> | undefined) : "");
    return c.html(privacidadeHtml(nome, settings?.whatsapp ?? "", settings?.endereco ?? ""));
  });
}
