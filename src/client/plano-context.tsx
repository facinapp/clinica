import { createContext } from "preact";
import { useContext } from "preact/hooks";
import type { ComponentChildren } from "preact";
import { api } from "./api";
import { useResource } from "./lib/use-resource";

export interface PlanoEstado {
  plano: "gratis" | "pago";
  fase: "livre" | "aviso" | "carencia" | "pausado" | "pago";
  uso: number;
  teto: number | null;
  pode_criar: boolean;
  aviso: boolean;
  aviso_texto: string;
  carencia_ate_texto: string | null;
  mostrar_marca: boolean;
  marca: string;
  usuarios_gratis: number;
  profissionais_saude_inclusos: number;
  profissionais_extras: number;
  proposta: { mensal: number; anual_por_mes: number; profissional_extra: number };
  recursos: {
    relatorios: boolean;
    caixa_avancado: boolean;
    fila_unificada: boolean;
    hora_de_voltar: boolean;
  };
}

const Ctx = createContext<{ plano: PlanoEstado | null; carregando: boolean; erro: string; reload: () => void }>({
  plano: null,
  carregando: true,
  erro: "",
  reload: () => {},
});

export function PlanoProvider(props: { children: ComponentChildren }) {
  const recurso = useResource(() => api<PlanoEstado>("GET", "/api/owner/plano"), "plano-painel");
  return (
    <Ctx.Provider value={{ plano: recurso.data, carregando: recurso.carregando, erro: recurso.erro, reload: recurso.reload }}>
      {props.children}
    </Ctx.Provider>
  );
}

export function usePlano() {
  return useContext(Ctx);
}
