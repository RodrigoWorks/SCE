/*
 * pdfParser.js
 * ------------------------------------------------------------------
 * Extrai o texto de um PDF de atendimento (pdf.js) e interpreta cada
 * linha no padrão:  [SKU]  [DESCRIÇÃO]  [Quantidade atendida]
 *
 * ATENÇÃO: se o layout do PDF mudar, ajuste REGEX_LINHA (e, se
 * necessário, REGEX_SKU_QTD). Linhas que não casarem com nenhuma
 * regex vão para "naoReconhecidas" e aparecem no painel de revisão.
 */

/* global pdfjsLib */

// Carrega o worker do pdf.js (necessário para ler PDFs fora do thread principal).
if (typeof pdfjsLib !== 'undefined') {
  pdfjsLib.GlobalWorkerOptions.workerSrc =
    'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
}

/**
 * Padrão principal: SKU (1º token alfanumérico), DESCRIÇÃO (texto do meio,
 * não-guloso) e QUANTIDADE (último número da linha).
 * Ex.: "ABC-123  Luva nitrílica G  10"  ->  sku=ABC-123, desc=Luva nitrílica G, qtd=10
 */
export const REGEX_LINHA = /^([A-Za-z0-9][A-Za-z0-9._/-]*)\s+(.+?)\s+(\d+)$/;

/**
 * Fallback: linha sem descrição, apenas "SKU  QTD".
 * Ex.: "ABC-123 10"
 */
export const REGEX_SKU_QTD = /^([A-Za-z0-9][A-Za-z0-9._/-]*)\s+(\d+)$/;

/** Linhas de cabeçalho (ex.: "SKU  DESCRIÇÃO  QUANTIDADE ATENDIDA") são ignoradas. */
export const REGEX_CABECALHO = /\b(SKU|DESCRI[ÇC][ÃA]O|QUANTIDADE|ATENDID[AO])\b/i;

/**
 * Padroniza o SKU para o cruzamento exato (JOIN):
 * remove espaços nas pontas, colapsa espaços internos e converte para maiúsculas.
 */
export function normalizarSku(valor) {
  return String(valor ?? '').replace(/\s+/g, ' ').trim().toUpperCase();
}

/**
 * Agrupa os fragmentos de texto do pdf.js em linhas pela coordenada Y.
 * Fragmentos com Y próximo (tolerância de 3 pt) são considerados na mesma linha.
 */
function agruparEmLinhas(items) {
  const fragmentos = items
    .filter((i) => i.str && i.str.trim())
    .map((i) => ({ x: i.transform[4], y: i.transform[5], s: i.str }))
    .sort((a, b) => b.y - a.y || a.x - b.x);

  const grupos = [];
  let atual = null;
  for (const f of fragmentos) {
    if (!atual || Math.abs(atual.y - f.y) > 3) {
      atual = { y: f.y, partes: [] };
      grupos.push(atual);
    }
    atual.partes.push(f);
  }

  return grupos
    .map((g) =>
      g.partes
        .sort((a, b) => a.x - b.x)
        .map((p) => p.s)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
}

/**
 * Lê o PDF (File/Blob) e devolve um array de linhas de texto, na ordem das páginas.
 * @param {File} file
 * @returns {Promise<string[]>}
 */
export async function extrairLinhasDoPdf(file) {
  const buffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: buffer }).promise;

  const linhas = [];
  for (let numero = 1; numero <= pdf.numPages; numero++) {
    const pagina = await pdf.getPage(numero);
    const conteudo = await pagina.getTextContent();
    linhas.push(...agruparEmLinhas(conteudo.items));
  }
  return linhas;
}

/**
 * Interpreta as linhas extraídas e monta o mapa de quantidades atendidas.
 * - SKUs repetidos têm as quantidades somadas.
 * - Linhas de cabeçalho são ignoradas.
 * - Linhas que não casam com nenhum padrão vão para "naoReconhecidas".
 *
 * @param {string[]} linhas
 * @returns {{ atendimento: Map<string, {sku:string, descricao:string, quantidade:number}>, naoReconhecidas: string[] }}
 */
export function interpretarLinhasAtendimento(linhas) {
  const atendimento = new Map();
  const naoReconhecidas = [];

  for (const linha of linhas) {
    let dados = null;

    const m1 = linha.match(REGEX_LINHA);
    if (m1) {
      dados = { sku: m1[1], descricao: m1[2], qtd: m1[3] };
    } else {
      const m2 = linha.match(REGEX_SKU_QTD);
      if (m2) dados = { sku: m2[1], descricao: '', qtd: m2[2] };
    }

    if (!dados) {
      if (!REGEX_CABECALHO.test(linha)) naoReconhecidas.push(linha);
      continue;
    }

    const sku = normalizarSku(dados.sku);
    const quantidade = Number.parseInt(dados.qtd, 10);
    const descricao = dados.descricao.trim();

    const existente = atendimento.get(sku);
    if (existente) {
      existente.quantidade += quantidade;
      if (!existente.descricao) existente.descricao = descricao;
    } else {
      atendimento.set(sku, { sku, descricao, quantidade });
    }
  }

  return { atendimento, naoReconhecidas };
}
