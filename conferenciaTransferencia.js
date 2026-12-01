/*
 * conferenciaTransferencia.js
 * ------------------------------------------------------------------
 * Lê o comprovante de transferência entre depósitos e compara,
 * SKU a SKU, com as quantidades atendidas (seção 2).
 *
 * Formato esperado de cada linha:
 *   PRODUTO  CÓDIGO(SKU)  QUANTIDADE  PREÇO UNIT.  CUSTO UNIT.
 *
 * ATENÇÃO: o comprovante precisa ter camada de texto. PDFs impressos
 * como vetor/imagem (ex.: "Microsoft: Print To PDF" de tela) não geram
 * texto para o pdf.js; nesse caso o app avisa em vez de comparar.
 */

import { extrairLinhasDoPdf, normalizarSku } from './pdfParser.js';

// Descrição (não-gulosa) + SKU (3+ dígitos) + quantidade + preço + custo
export const REGEX_TRANSFERENCIA =
  /^(.+?)\s+(\d{3,})\s+(\d+)\s+\d+(?:[.,]\d+)?\s+\d+(?:[.,]\d+)?$/;

// Cabeçalho e rodapé do comprovante (data, depósitos, observações, assinatura)
const REGEX_CABECALHO_TRANSF =
  /\b(COMPROVANTE|Produto|C[óo]digo|Quantidade|Pre[çc]o|Custo|Unit[áa]rio|Data|Dep[óo]sito|Observa[çc][õo]es|Assinatura)\b/i;

export const SITUACAO_TRANSF = {
  OK:                     { label: 'Confere',                   badge: 'bg-success' },
  QUANTIDADE_DIVERGENTE:  { label: 'Quantidade divergente',     badge: 'bg-warning text-dark' },
  FALTA_NA_TRANSFERENCIA: { label: 'Atendido, não transferido', badge: 'bg-danger' },
  SOBRA_NA_TRANSFERENCIA: { label: 'Transferido, não atendido', badge: 'bg-info text-dark' },
};

/**
 * @returns {{ transferencia: Map<string, {sku, descricao, quantidade}>, naoReconhecidas: string[] }}
 */
export function interpretarLinhasTransferencia(linhas) {
  const transferencia = new Map();
  const naoReconhecidas = [];

  for (const linha of linhas) {
    const m = linha.match(REGEX_TRANSFERENCIA);
    if (!m) {
      if (!REGEX_CABECALHO_TRANSF.test(linha)) naoReconhecidas.push(linha);
      continue;
    }

    const sku = normalizarSku(m[2]);
    const quantidade = Number.parseInt(m[3], 10);

    const existente = transferencia.get(sku);
    if (existente) {
      existente.quantidade += quantidade;
    } else {
      transferencia.set(sku, { sku, descricao: m[1].trim(), quantidade });
    }
  }

  return { transferencia, naoReconhecidas };
}

/**
 * Compara o atendimento (Map sku -> {quantidade}) com a transferência.
 * @returns {{ linhas: Array, contagemDivergencias: number }}
 */
export function compararTransferencia(atendimento, transferencia) {
  const skus = new Set([...atendimento.keys(), ...transferencia.keys()]);

  const linhas = [...skus].map((sku) => {
    const at = atendimento.get(sku);
    const tr = transferencia.get(sku);
    const atendido = at?.quantidade ?? 0;
    const transferido = tr?.quantidade ?? 0;

    let situacao;
    if (at && tr && atendido === transferido) situacao = 'OK';
    else if (at && tr) situacao = 'QUANTIDADE_DIVERGENTE';
    else if (at)       situacao = 'FALTA_NA_TRANSFERENCIA';
    else               situacao = 'SOBRA_NA_TRANSFERENCIA';

    return {
      sku,
      descricao: tr?.descricao || at?.descricao || '',
      atendido,
      transferido,
      situacao,
    };
  });

  linhas.sort((x, y) => x.sku.localeCompare(y.sku, 'pt-BR', { numeric: true }));

  return {
    linhas,
    contagemDivergencias: linhas.filter((l) => l.situacao !== 'OK').length,
  };
}

/**
 * Lê o comprovante (File) e devolve o mapa da transferência.
 * Lança erro específico se o PDF não tiver texto extraível.
 */
export async function lerComprovanteTransferencia(arquivo) {
  const linhas = await extrairLinhasDoPdf(arquivo);
  if (linhas.length === 0) {
    throw new Error('SEM_TEXTO');
  }
  return interpretarLinhasTransferencia(linhas);
}
