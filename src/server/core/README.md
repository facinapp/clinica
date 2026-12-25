# Núcleo comum dos apps facin

Esta pasta é **igual nos 20 apps** (`facinapp/*`). A cópia de referência é a da barbearia.

| Arquivo | O que faz |
|---|---|
| `cripto.ts` | Hash de PIN e senha (PBKDF2), token JWT do dono por tenant |
| `limite.ts` | Limite de tentativas de login e de cadastro (tabela `tentativas_login` no D1) |
| `google.ts` | Verificação do ID token do Google (tokeninfo, `aud`, `iss`, `exp`, `email_verified`) |
| `pix.ts` | BR Code do Pix e validação da chave Pix da loja |
| `cobranca.ts` | Adaptador do thelinkpays sobre o SDK (`canUse`, `upgradeUrl`, `refresh`), com cache de 60 s e plano manual sem chave |
| `thelinkpays-sdk.ts` | SDK oficial do thelinkpays, copiado do Studio › Apps sem mudanças |
| `core.test.ts` | Testes do núcleo e conferência do `MANIFEST.json` |

O que muda de um app para outro **não** entra aqui: a métrica do plano (`lib/plano-config.ts`), as rotas, o schema e as telas.

## Como mudar o núcleo

1. Edite na barbearia (`src/server/core/`).
2. `node scripts/sincronizar-core.mjs` atualiza o `MANIFEST.json` da barbearia.
3. `node scripts/sincronizar-core.mjs ../salao ../bar ...` copia a pasta para os outros apps (cada caminho é a raiz de um repositório clonado ao lado).
4. Rode os testes de cada app e abra um PR por app.

Editar o núcleo direto num app faz o teste `núcleo: os arquivos batem com o MANIFEST.json` falhar.

O núcleo espera, em cada app, `src/server/db.ts` exportando `get` e `run`, e a tabela `tentativas_login` (migração de segurança).
