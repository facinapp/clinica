// Ponte para o núcleo comum (src/server/core/): ele importa "../db.js",
// e este app roda os testes direto em TypeScript (node --experimental-strip-types),
// que não troca .js por .ts sozinho. No build do Worker o esbuild segue
// esta ponte até o mesmo db.ts, então o banco ligado é um só.
export * from "./db.ts";
