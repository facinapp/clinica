// Política de Privacidade pública do facin.app — GET /privacidade.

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
  <p>clinica.facin.app é a plataforma de gestão para clínicas, com prontuário, fila de atendimento e observação.</p>

  <h2>Dados que coletamos</h2>
  <ul>
    <li><strong>Do paciente</strong>, que agenda um atendimento: nome, telefone, agendamentos e tipo de atendimento escolhido.</li>
    <li><strong>Do dono da clínica:</strong> quando ele entra com a conta Google, nome e e-mail da conta Google; quando cria a conta com e-mail e senha, o e-mail informado.</li>
  </ul>

  <h2>Para que usamos os dados</h2>
  <p>Usamos os dados para o agendamento, a fila do dia, o prontuário e os lembretes.</p>

  <h2>Compartilhamento</h2>
  <p>Não vendemos os seus dados nem os compartilhamos com terceiros. Só o necessário para o facin funcionar, a hospedagem na Cloudflare e o login via Google.</p>

  <h2>Exclusão dos dados</h2>
  <p>Para pedir a exclusão dos seus dados, fale com a clínica onde você agendou. Apagamos os dados do paciente (nome, telefone e histórico de atendimentos) em até 30 dias.</p>

  <h2>Contato</h2>
  <p><a href="mailto:usefacin@gmail.com">usefacin@gmail.com</a></p>

  <p><a class="voltar" href="/">Voltar para o agendamento</a></p>
  <footer>clinica.facin.app. Fila, prontuário e observação para clínicas.</footer>
</main>
</body>
</html>`;

export function registerPrivacidadeRoute(app: {
  get: (path: string, handler: (c: { html: (body: string) => Response }) => Response) => void;
}): void {
  app.get("/privacidade", (c) => c.html(PRIVACIDADE_HTML));
}
