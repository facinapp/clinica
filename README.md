# clinica.facin.app

App facin (@facinapp/clinica): Hono + Cloudflare Worker + D1 + Preact.

## Plano pago pelo thelinkpays

O plano pago deste app é vendido como assinatura no [thelinkpays](https://thelinkpays.com).
O app conta o uso no plano grátis e, quando o dono quer mais, o botão
"Assinar o plano pago" abre o checkout no thelinkpays. Ao voltar, o app
confere o plano e libera o pago.

- `THELINKPAYS_URL` fica em `wrangler.toml` (`[vars]`).
- `THELINKPAYS_SECRET` (chave `tlp_sk_…`) é segredo do Worker: no painel da
  Cloudflare, em Settings › Variables and secrets, tipo Secret. A chave sai do
  Studio do thelinkpays, em Apps, e aparece uma vez só.
- Sem a chave, o app segue como antes (ativação manual pelo suporte).
- Publicação: cada merge no branch principal publica pelo Workers Builds.

## Segurança e LGPD

Cada clínica é um tenant no mesmo D1, e o app guarda dado de saúde (LGPD,
art. 11). O que vale hoje:

- **Login.** Sem token válido, toda rota do dono responde 401, mesmo antes
  de existir PIN. O token só vale se foi assinado com o segredo da própria
  clínica (`owner_auth.jwt_secret`) e traz o tenant dela. Não existe mais
  modo piloto aberto, Cloudflare Access, nem `FACIN_OWNER_PIN` /
  `FACIN_JWT_SECRET`.
- **Google.** O `id_token` é conferido no Google (`core/google.ts`). Sem
  `GOOGLE_CLIENT_ID` (secret do Worker), o login com Google responde 503.
  O Google entra pela conta ligada ao `google_sub`; um e-mail que já tem
  conta com senha responde 409 (entre com a senha), para quem cadastrou o
  e-mail de outra pessoa não ficar com a clínica dela.
- **Senha nova.** Trocar a senha troca o segredo da clínica: todo token
  antigo para de valer.
- **PIN.** `/api/owner/setup` só cria o primeiro PIN do piloto (`default`)
  numa instalação nova; clínica cadastrada cria o PIN já logada na conta.
- **Limites** (`core/limite.ts`, contados antes de conferir, à prova de
  pedidos em paralelo; cada bloqueio seguido dobra, até 24 h). PIN e senha:
  5 tentativas por conta ou 20 por IP em 15 min; cadastro, 5 por IP por
  hora; agendar pela agenda pública, 10 por hora por IP em cada clínica;
  consultar, cancelar ou remarcar, 10 por IP em 15 min. PIN e senha em
  PBKDF2 (o hash antigo é trocado no próximo login).
- **Plano.** O pago só vem do thelinkpays ou do suporte; o dono não ativa
  pelo painel.
- **Isolamento.** Todo id que vem do pedido é conferido contra a clínica, e
  todo JOIN amarra o `tenant_id`.
- **Rotas públicas.** Nunca devolvem prontuário, alergias, observações,
  telefone, MRN ou nome de paciente: só data, hora, tipo, profissional e
  status. Consultar, cancelar ou remarcar exige o código do atendimento e o
  telefone.
- **Consentimento.** O paciente marca o aceite na agenda (começa
  desmarcado); no painel, a recepção pergunta e marca. Sem aceite, o
  atendimento ou o cadastro não é criado. A data e a hora ficam em
  `pacientes.consentimento_em` e `atendimentos.termo_aceito_em`. A agenda
  pública nunca grava aceite num paciente que já existe (quem agendou pode
  não ser ele); o painel registra o aceite e a revogação.
- **Direitos do titular.** Na ficha do paciente, o dono exporta tudo em
  JSON (`GET /api/owner/pacientes/:id/exportar`), apaga o paciente com
  todos os registros numa transação (`DELETE /api/owner/pacientes/:id`) e
  registra a revogação do aceite (`DELETE .../consentimento`). O CSV do
  caixa neutraliza fórmulas (`=`, `+`, `-`, `@`).
- **Privacidade.** `/privacidade` diz que a clínica é a controladora e o
  facin é o operador, com o contato da clínica (`?tenant=`) e do facin.
- **Pix e nome por clínica.** Cada clínica cadastra a própria chave Pix em
  Ajustes. `FACIN_PIX_*` e `FACIN_SHOP_NAME` só valem para o piloto.
- **Endereço.** A troca do slug vale uma vez, antes do plano pago, e move
  todas as tabelas da clínica (prontuário, internações, faturamento, plano,
  uso e contadores) numa transação. Endereço com qualquer dado de outra
  clínica (inclusive clínica antiga sem linha em `tenants`) responde 409 e
  nada dele é apagado. O cadastro nunca reaproveita o endereço nem o
  segredo de outra clínica. A conta no thelinkpays é `tenants.conta_id`
  (aleatória; clínicas antigas, o tenant_id) e vai junto na troca.
- **Clínica que não existe.** As rotas públicas respondem 404 para um
  `?tenant=` sem linha em `tenants` (fora o piloto).

Migração para bancos existentes (aplicar **antes** do deploy):

```
npx wrangler d1 execute db-clinica --remote --file=src/server/migrations/002-seguranca.sql
```
