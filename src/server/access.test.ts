import test from "node:test";
import assert from "node:assert/strict";
import { decodeJwtHeader, verifyAccessJwt, verifyAccessRequest } from "./lib/access.ts";

test("Access: decodeJwtHeader lê kid e alg", () => {
  const header = btoa(JSON.stringify({ alg: "RS256", kid: "abc" }))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const decoded = decodeJwtHeader(`${header}.payload.sig`);
  assert.equal(decoded?.alg, "RS256");
  assert.equal(decoded?.kid, "abc");
});

test("Access: verifyAccessJwt rejeita token malformado", async () => {
  const result = await verifyAccessJwt("a.b", { keys: [] }, "facin.cloudflareaccess.com", "aud");
  assert.equal(result, null);
});

test("Access: PREENCHER_APOS_ACCESS conta como não configurado", async () => {
  const claims = await verifyAccessRequest({
    env: {
      CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com",
      CF_ACCESS_AUD: "PREENCHER_APOS_ACCESS",
    },
    req: { header: () => "fake.jwt.token" },
  });
  assert.equal(claims, null);
});

test("Access: sem AUD devolve null", async () => {
  const claims = await verifyAccessRequest({
    env: { CF_ACCESS_TEAM_DOMAIN: "facin.cloudflareaccess.com" },
    req: { header: () => "x" },
  });
  assert.equal(claims, null);
});
