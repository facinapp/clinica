import { useEffect, useState } from "preact/hooks";
import { mensagemErro } from "../api";

export function useResource<T>(loader: () => Promise<T>, chave: string) {
  const [data, setData] = useState<T | null>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setErro("");
    loader()
      .then((valor) => { if (vivo) setData(valor); })
      .catch((e: unknown) => {
        if (!vivo) return;
        setErro(mensagemErro(e));
        setData(null);
      })
      .finally(() => { if (vivo) setCarregando(false); });
    return () => { vivo = false; };
  }, [chave, tick]);

  return {
    data,
    erro,
    carregando,
    reload: () => setTick((n) => n + 1),
  };
}
