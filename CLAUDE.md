# facin.app · clinica

Agenda, fila, pacientes, visitas (prontuário), leitos de observação e faturamento para clínicas. Um dos 20 apps da facin, vendido por assinatura no thelinkpays. Worker `facin-clinica`, D1 `db-clinica`. É app de saúde: guarda alergias, queixa, diagnóstico e receita (LGPD art. 11).

## Comandos

```bash
npm ci
npm test         # node --test com SQLite em memória; 59 testes em ~2,5 s
npm run build    # vite build, gera dist/
```

Não existe lint nem typecheck: `npx tsc --noEmit` falha no código atual (cerca de 250 erros, a maioria TS5097 de import com `.ts`), então não serve de verificação. A prova de que uma mudança funciona é `npm test` e `npm run build` passando. O CI (`.github/workflows/ci.yml`) roda os dois em todo PR.

## Mapa

- `src/server/index.ts`: entrada do Worker (`main` do `wrangler.toml`). Monta o app Hono e a guarda de `/api/*`. A lista `ABERTO` e o prefixo `/api/public/` são as únicas rotas de API sem login; `/api/owner/*` passa por `requireOwnerStrict`, o resto por `requireOwner`.
- `src/server/routes/`: uma rota por área (`public`, `owner`, `auth`, `settings`, `plano`, `thelinkpays`, `lembretes`, `mensagens`, `retencao`, `privacidade`).
- `src/server/lib/`: regras de negócio. `tenancy.ts` resolve a clínica do pedido (contexto, `?tenant=`, header `x-facin-tenant`, `FACIN_TENANT_ID`, `default`), `auth.ts` e `access.ts` validam o dono, `thelinkpays.ts` e `plg*.ts` cuidam do plano e dos limites.
- `src/server/schema.sql`: o schema inteiro. Os testes sobem este arquivo num SQLite em memória (`test-db.ts`), então schema e testes nunca divergem.
- `src/server/migrations/`: migrações do D1 (`001-plg.sql`).
- `src/client/`: painel em Preact e Tailwind 4. `public/` são as telas sem login (landing, vitrine, agendar).
- `src/shared/`: código usado pelos dois lados.

Não há código morto versionado (sem Express, Docker ou PHP) nem AGENTS.md.

## Regras que não podem quebrar

1. **Toda query filtra `tenant_id`.** Cada clínica cliente é um tenant dentro do mesmo D1. Um id que chega no corpo ou na URL (`paciente_id`, `profissional_id`, `tipo_id`, `leito_id`, `atendimento_id`) é conferido contra o tenant antes de usar, e todo JOIN repete o filtro.
   Estado atual: os JOINs de `ATENDIMENTO_SELECT` (`lib/atendimentos.ts:85-87`) ligam só por id, sem `tenant_id`.
2. **Sem credencial válida, `/api/*` responde 401.** Não existe modo aberto. Rota nova de API nasce protegida; só entra em `ABERTO` ou em `/api/public/` com motivo escrito no PR. O PIN só é criado por dono já logado e o login Google confere o token.
   Estado atual: ainda existe modo piloto aberto para tenant sem PIN quando o Access não está configurado (`lib/auth.ts:138-141` e `:224`); `/api/owner/setup` está em `ABERTO` (`index.ts:46`); `/api/auth/google` só decodifica o `id_token`, sem verificar assinatura (`routes/auth.ts:42`, `:127`); `FACIN_OWNER_PIN` vale para todo tenant (`lib/auth.ts:112`); PIN e senha usam SHA-256 com sal, sem limite de tentativas (`lib/owner-crypto.ts:46`).
3. **Rota pública não devolve dado pessoal só com o telefone** e não dispara chamada ao thelinkpays.
   Estado atual: `GET /api/public/meus-agendamentos` devolve os atendimentos completos só com o telefone (`routes/public.ts:182-193`). Nenhuma rota pública chama o thelinkpays.
4. **O plano só muda pelo thelinkpays ou pelo suporte.** O dono não se promove sozinho.
   Estado atual: com `THELINKPAYS_SECRET` no Worker, `POST /api/owner/plano` responde 403 (`routes/thelinkpays.ts:15`); sem a chave, o dono ainda grava `pago` sozinho (`routes/plano.ts:38`).
5. **Segredos nunca entram no git**: `THELINKPAYS_SECRET`, `FACIN_JWT_SECRET` e `FACIN_OWNER_PIN` são secrets do Worker. `wrangler.toml` só leva vars públicas.
6. **Nenhuma rota pública devolve dado clínico** (alergias, observações, prontuário, visita, internação).
   Estado atual: `meus-agendamentos` e a resposta de `POST /api/public/agendamentos` (`routes/public.ts:178`) trazem `paciente_alergias`, `paciente_mrn` e `observacoes`.
7. **Consentimento do paciente nunca é marcado sozinho.** `termo_aceito` só vira verdadeiro por ato do paciente.
   Estado atual: o atendimento criado pelo painel grava `termoAceito: true` fixo (`routes/owner.ts:174`).

Mudança que encosta em auth, tenancy, cobrança, rota pública ou dado clínico vem com teste que prova a regra (por exemplo, a clínica B tentando ler a clínica A e recebendo 404 ou 401).

## Testes

Não há `makeClient`: cada arquivo de teste tem um `setup()` próprio que chama `makeTestDb()` (`src/server/test-db.ts`), monta `createApp()` e faz `app.request(path, init, env)` com o banco no `env.DB`. Sem header de autorização o pedido é anônimo; para outro tenant use o header `x-facin-tenant`. Os testes ficam em `src/server/*.test.ts` e `src/shared/*.test.ts`.

## Entrega

- Branch padrão: `main`. O README diz que **cada merge nela publica pelo Workers Builds**. Por isso o trabalho termina em PR aberto com CI verde; merge e deploy são do Tales.
- Nunca rodar `wrangler deploy`, `wrangler d1 execute --remote` nem `wrangler secret` sem pedido explícito.
- Mudança de schema: `schema.sql` sozinho não altera o D1 de produção, que já tem dados. Inclua a migração em `src/server/migrations/` e diga no PR qual comando o Tales precisa rodar (o `wrangler.toml` não declara `migrations_dir`).
- Faça o que foi pedido. Não corrija, otimize nem estenda nada fora do pedido, a menos que o pedido não funcione sem isso; o que encontrar pelo caminho vai como nota no PR.
- Antes de dizer que terminou, rode `npm test` e `npm run build` e relate o resultado real.

## Os outros 19 apps

Os repositórios `facinapp/*` nasceram do mesmo molde e repetem `lib/auth.ts`, `lib/tenancy.ts`, `lib/owner-crypto.ts` e a camada do thelinkpays. Uma correção nesses arquivos quase sempre vale para os outros, então avise no PR quando for o caso em vez de corrigir só aqui em silêncio.
