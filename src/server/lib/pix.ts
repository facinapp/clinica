/**
 * Pix copia-e-cola (BR Code / EMV) — função pura, sem inventar preço.
 *
 * O valor SEMPRE vem do cadastro do serviço feito pelo dono (soma dos
 * serviços da OS). Sem chave Pix configurada (`FACIN_PIX_CHAVE`),
 * nenhum código é gerado — a UI simplesmente não mostra o Pix.
 */

function emv(id: string, value: string): string {
  return `${id}${String(value.length).padStart(2, "0")}${value}`;
}

/** CRC16-CCITT (0xFFFF, polinômio 0x1021) do BR Code. */
export function crc16ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

export function buildPixPayload(opts: {
  chave: string;
  nome: string;
  cidade?: string;
  valor: number; // reais; 0 = sem valor fixo (cliente digita)
  txid?: string;
}): string {
  const gui = emv("00", "br.gov.bcb.pix") + emv("01", opts.chave);
  const parts = [
    emv("00", "02"),
    emv("26", gui),
    emv("52", "0000"),
    emv("53", "986"),
  ];
  if (opts.valor > 0) parts.push(emv("54", opts.valor.toFixed(2)));
  parts.push(
    emv("58", "BR"),
    emv("59", opts.nome.slice(0, 25)),
    emv("60", (opts.cidade ?? "BRASIL").slice(0, 15)),
    emv("62", emv("05", (opts.txid ?? "FACIN").replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "FACIN")),
    "6304",
  );
  const withoutCrc = parts.join("");
  return withoutCrc + crc16ccitt(withoutCrc);
}

/** Recomputa o CRC e confere o formato mínimo de um BR Code. */
export function validatePixPayload(payload: string): boolean {
  if (!payload.startsWith("000202") || payload.length < 20) return false;
  const body = payload.slice(0, -4);
  return payload.slice(-4) === crc16ccitt(body);
}
