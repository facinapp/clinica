import { PaginaPublica } from "./pagina-publica";

export function Vitrine() {
  const slug = window.location.pathname.split("/p/")[1]?.split("/")[0] ?? "";
  return <PaginaPublica tenant={slug} />;
}
