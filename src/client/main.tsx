import { render } from "preact";
import { App } from "./app";
import { Agendar } from "./public/agendar";
import { Landing } from "./public/landing";
import { Vitrine } from "./public/vitrine";
import "./styles.css";
import { voltarDoThelinkpays } from "./components/assinar-thelinkpays";

void voltarDoThelinkpays();

// Superfícies:
//   /          landing da clínica
//   /agendar   agenda pública em 3 passos
//   /p/<slug>  página pública de uma clínica
//   /painel    painel do dono
const path = window.location.pathname;
if (path.startsWith("/agendar")) {
  render(<Agendar />, document.getElementById("app")!);
} else if (path.startsWith("/p/")) {
  render(<Vitrine />, document.getElementById("app")!);
} else if (path === "/" || path === "") {
  render(<Landing />, document.getElementById("app")!);
} else {
  render(<App />, document.getElementById("app")!);
}
