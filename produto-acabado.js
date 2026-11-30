/*
 * produto-acabado.js
 * ------------------------------------------------------------------
 * Conferência de Produto Acabado: contagem física x arquivo do Bling.
 *
 *  - DIVERGÊNCIA = FÍSICO − BLING (positivo = sobra no físico; negativo = falta).
 *  - SKU presente em apenas um dos lados, ou sem quantidade em algum lado,
 *    vira ALERTA: o usuário confere e informa o valor que falta na tabela.
 *  - Leitura: CSV/TXT (separadores ; , | ou tab), XLSX (SheetJS) e PDF (pdf.js).
 *  - Formato genérico: SKU, DESCRIÇÃO e QUANTIDADE (a quantidade é a última coluna).
 *
 * ATENÇÃO: os formatos reais (contagem e Bling) podem ter layout próprio.
 * Ajuste as funções "linhaPdfParaRegistro" e "textoParaRegistros" quando
 * houver os arquivos de exemplo.
 */

import { extrairLinhasDoPdf, normalizarSku } from './pdfParser.js';

const KEY_FISICO = 'produtoAcabado.fisico.v1';
const KEY_AJUSTES = 'produtoAcabado.ajustesBling.v1';

const STATUS = {
  OK:            { label: 'OK',                               badge: 'bg-success',           alerta: false, linha: '' },
  DIVERGENTE:    { label: 'Divergente',                       badge: 'bg-danger',            alerta: false, linha: 'table-danger' },
  SO_FISICO:     { label: 'Alerta: não está no Bling',        badge: 'bg-warning text-dark', alerta: true,  linha: 'table-warning' },
  SO_BLING:      { label: 'Alerta: não está na contagem',     badge: 'bg-warning text-dark', alerta: true,  linha: 'table-warning' },
  SEM_CONTAGEM:  { label: 'Alerta: sem quantidade física',    badge: 'bg-warning text-dark', alerta: true,  linha: 'table-warning' },
  SEM_BLING_QTD: { label: 'Alerta: sem quantidade no Bling',  badge: 'bg-warning text-dark', alerta: true,  linha: 'table-warning' },
};

// ----------------------------------------------------------------
// Estado
// ----------------------------------------------------------------
let fisico = new Map();         // sku -> { sku, descricao, quantidade | null }
let bling = new Map();          // sku -> { sku, descricao, quantidade | null }
let ajustesBling = new Map();   // sku -> quantidade informada manualmente (SKU sem quantidade no Bling)
let filtro = 'todos';           // 'todos' | 'divergentes' | 'alertas' | 'ok'
let busca = '';
let previewDoc = null;
let previewNome = '';
let previewUrl = null;

const $ = (id) => document.getElementById(id);

const esc = (valor) =>
  String(valor ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

// ----------------------------------------------------------------
// Persistência da contagem física e dos ajustes (localStorage)
// ----------------------------------------------------------------
function salvar() {
  try {
    localStorage.setItem(KEY_FISICO, JSON.stringify([...fisico.values()]));
    localStorage.setItem(KEY_AJUSTES, JSON.stringify([...ajustesBling]));
  } catch {
    // Armazenamento indisponível (ex.: navegação privada): segue sem persistir.
  }
}

function carregar() {
  try {
    fisico = new Map(JSON.parse(localStorage.getItem(KEY_FISICO) || '[]').map((i) => [i.sku, i]));
    ajustesBling = new Map(JSON.parse(localStorage.getItem(KEY_AJUSTES) || '[]'));
  } catch {
    fisico = new Map();
    ajustesBling = new Map();
  }
}

// ----------------------------------------------------------------
// Quantidades e registros
// ----------------------------------------------------------------
const RE_NUMERO = /^-?\d[\d.,]*$/;

/**
 * Converte texto em quantidade. Aceita "50", "1.234", "1.234,5" e "10.5".
 * Retorna null para vazio ou inválido.
 */
function parseQuantidade(texto) {
  const v = String(texto ?? '').trim().replace(/\s/g, '');
  if (!RE_NUMERO.test(v)) return null;
  let n = v;
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(v)) n = v.replace(/\./g, '');
  n = n.replace(',', '.');
  const num = Number(n);
  return Number.isFinite(num) ? num : null;
}

const RE_CABECALHO = /^(sku|c[oó]digo|produto)$/i;

/**
 * Converte um array de colunas (CSV ou XLSX) em registro.
 * Regra: SKU na 1ª coluna; quantidade na última (se numérica); o resto é descrição.
 */
function linhaParaRegistro(colunas) {
  const c = colunas.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (c.length === 0 || RE_CABECALHO.test(c[0])) return null;

  const sku = normalizarSku(c[0]);
  if (!sku) return null;

  if (c.length === 1) return { sku, descricao: '', quantidade: null };

  if (c.length === 2) {
    const q = parseQuantidade(c[1]);
    return q !== null
      ? { sku, descricao: '', quantidade: q }
      : { sku, descricao: c[1], quantidade: null };
  }

  const quantidade = parseQuantidade(c[c.length - 1]);
  const partes = quantidade === null ? c.slice(1) : c.slice(1, -1);
  return { sku, descricao: partes.join(' '), quantidade };
}

/**
 * Texto (CSV/TXT) para registros.
 * Usa ; | tab como separadores. Se não houver, usa vírgula.
 * Caso especial "SKU,DESCRIÇÃO;QUANTIDADE": a vírgula da 1ª coluna separa SKU e descrição.
 */
function textoParaRegistros(texto) {
  const registros = [];
  for (const bruta of texto.split(/\r?\n/)) {
    const linha = bruta.trim();
    if (!linha || /^sku\b/i.test(linha)) continue;

    let colunas = linha.split(/[;\t|]/);

    // Exportação do Bling (sem cabeçalho): USUÁRIO;CATEGORIA;SKU;QUANTIDADE;DESCRIÇÃO
    if (colunas.length >= 5) {
      const sku = normalizarSku(colunas[2]);
      if (sku) {
        registros.push({
          sku,
          descricao: colunas.slice(4).join(' ').trim(),
          quantidade: parseQuantidade(colunas[3]),
        });
      }
      continue;
    }

    if (colunas.length === 1) {
      colunas = linha.split(',');
    } else if (colunas[0].includes(',')) {
      const i = colunas[0].indexOf(',');
      colunas = [colunas[0].slice(0, i), colunas[0].slice(i + 1), ...colunas.slice(1)];
    }

    colunas = colunas.map((c) => c.trim().replace(/^"|"$/g, ''));
    const registro = linhaParaRegistro(colunas);
    if (registro) registros.push(registro);
  }
  return registros;
}

/**
 * Linha extraída de PDF para registro.
 * Padrões (em ordem):
 *   SKU  DESCRIÇÃO  QTD   (quantidade inteira no fim)
 *   SKU  QTD
 *   SKU  DESCRIÇÃO        (sem quantidade; o SKU precisa ter dígitos e a descrição começar com letra)
 * Linhas de total, caixa, página e cabeçalho são ignoradas.
 */
const RE_IGNORAR_PDF = /\b(total|caixa|p[aá]gina|barcode|qtd|quantidade)\b/i;

function linhaPdfParaRegistro(linha) {
  if (RE_IGNORAR_PDF.test(linha)) return null;

  let m = linha.match(/^(\S+)\s+(.+?)\s+(-?\d+)$/);
  if (m) return { sku: normalizarSku(m[1]), descricao: m[2].trim(), quantidade: Number(m[3]) };

  m = linha.match(/^(\S+)\s+(-?\d+)$/);
  if (m) return { sku: normalizarSku(m[1]), descricao: '', quantidade: Number(m[2]) };

  m = linha.match(/^([A-Za-z0-9][A-Za-z0-9._/-]*\d[A-Za-z0-9._/-]*)\s+([A-Za-zÀ-ú].*)$/);
  if (m) return { sku: normalizarSku(m[1]), descricao: m[2].trim(), quantidade: null };

  return null;
}

/**
 * Ficha de pré-inventário (XLSX): acha a linha de cabeçalho (CÓDIGO / SKU, PRODUTO,
 * QUANTIDADE) e lê as colunas pelo nome. Sem quantidade preenchida, fica nula.
 */
function xlsxParaRegistros(linhas) {
  const idxCabecalho = linhas.findIndex((r) =>
    r.some((c) => /c[oó]digo|sku/i.test(String(c))) && r.some((c) => /produto/i.test(String(c))));
  if (idxCabecalho < 0) return linhas.map(linhaParaRegistro).filter(Boolean);

  const cab = linhas[idxCabecalho].map((c) => String(c).trim().toUpperCase());
  const colSku = cab.findIndex((c) => /C[OÓ]DIGO|SKU/.test(c));
  const colDesc = cab.findIndex((c) => /PRODUTO|DESCRI/.test(c));
  const colQtd = cab.findIndex((c) => /QUANTIDADE/.test(c));

  const registros = [];
  for (const r of linhas.slice(idxCabecalho + 1)) {
    const sku = normalizarSku(r[colSku]);
    if (!sku) continue;
    registros.push({
      sku,
      descricao: String(r[colDesc] ?? '').trim(),
      quantidade: colQtd < 0 ? null : parseQuantidade(r[colQtd]),
    });
  }
  return registros;
}

/** Lê o arquivo (PDF, XLSX ou CSV/TXT) e devolve os registros. */
async function lerArquivo(arquivo) {
  const nome = arquivo.name.toLowerCase();

  if (nome.endsWith('.pdf')) {
    const linhas = await extrairLinhasDoPdf(arquivo);
    return linhas.map(linhaPdfParaRegistro).filter(Boolean);
  }

  if (nome.endsWith('.xlsx') || nome.endsWith('.xls')) {
    const wb = window.XLSX.read(await arquivo.arrayBuffer(), { type: 'array' });
    // Ficha com várias abas: usa a aba "Produto Acabado"; se não existir, a primeira
    const nomeAba = wb.SheetNames.find((n) => /produto\s+acabado$/i.test(n.trim())) ?? wb.SheetNames[0];
    const linhas = window.XLSX.utils.sheet_to_json(wb.Sheets[nomeAba], { header: 1, raw: false, defval: '' });
    return xlsxParaRegistros(linhas);
  }

  return textoParaRegistros(await arquivo.text());
}

/** Soma o registro ao mapa. Quantidades nulas permanecem nulas se ambas forem nulas. */
function agregar(mapa, registro) {
  const atual = mapa.get(registro.sku);
  if (!atual) {
    mapa.set(registro.sku, { ...registro });
    return;
  }
  if (!atual.descricao) atual.descricao = registro.descricao;
  atual.quantidade = atual.quantidade === null && registro.quantidade === null
    ? null
    : (atual.quantidade ?? 0) + (registro.quantidade ?? 0);
}

// ----------------------------------------------------------------
// Regra de negócio: contagem física x Bling
// ----------------------------------------------------------------

/** União dos SKUs dos dois lados, com status e divergência (FÍSICO − BLING). */
function montarLinhas() {
  const skus = new Set([...fisico.keys(), ...bling.keys(), ...ajustesBling.keys()]);

  return [...skus]
    .map((sku) => {
      const f = fisico.get(sku);
      const b = bling.get(sku);
      const fQ = f?.quantidade ?? null;
      const bQ = ajustesBling.has(sku) ? ajustesBling.get(sku) : (b?.quantidade ?? null);
      const temBling = !!b || ajustesBling.has(sku);

      let status;
      let diferenca = null;
      if (!f) status = 'SO_BLING';
      else if (!temBling) status = 'SO_FISICO';
      else if (fQ === null) status = 'SEM_CONTAGEM';
      else if (bQ === null) status = 'SEM_BLING_QTD';
      else {
        diferenca = fQ - bQ;
        status = diferenca === 0 ? 'OK' : 'DIVERGENTE';
      }

      return {
        sku,
        descricao: f?.descricao || b?.descricao || '',
        fisico: fQ,
        bling: bQ,
        diferenca,
        status,
      };
    })
    .sort((x, y) => x.sku.localeCompare(y.sku, 'pt-BR', { numeric: true }));
}

function passaFiltro(linha) {
  if (filtro === 'divergentes' && linha.status !== 'DIVERGENTE') return false;
  if (filtro === 'alertas' && !STATUS[linha.status].alerta) return false;
  if (filtro === 'ok' && linha.status !== 'OK') return false;

  if (busca) {
    const termo = busca.toLowerCase();
    return linha.sku.toLowerCase().includes(termo)
      || linha.descricao.toLowerCase().includes(termo);
  }
  return true;
}

const fmt = (n) => (n === null ? '—' : String(n));

const fmtDiferenca = (d) => {
  if (d === null) return '—';
  return `${d > 0 ? '+' : ''}${d}`;
};

// ----------------------------------------------------------------
// Renderização
// ----------------------------------------------------------------
function linhaHtml(l) {
  const st = STATUS[l.status];

  const fisicoCel = `<input type="text" inputmode="decimal" class="form-control form-control-sm text-end"
      style="min-width:90px" value="${esc(l.fisico ?? '')}" placeholder="informar"
      data-fisico="${esc(l.sku)}" aria-label="Contagem física de ${esc(l.sku)}">`;

  // Bling é editável quando o SKU não existe no arquivo, não tem quantidade ou já tem ajuste manual
  const b = bling.get(l.sku);
  const editavelBling = !b || b.quantidade === null || ajustesBling.has(l.sku);
  const blingCel = editavelBling
    ? `<input type="text" inputmode="decimal" class="form-control form-control-sm text-end"
        style="min-width:90px" value="${esc(l.bling ?? '')}" placeholder="informar"
        data-bling="${esc(l.sku)}" aria-label="Quantidade no Bling de ${esc(l.sku)}">`
    : esc(fmt(l.bling));

  const difClasse = l.diferenca === null ? ''
    : l.diferenca < 0 ? 'text-danger fw-semibold'
    : l.diferenca > 0 ? 'text-warning fw-semibold'
    : '';

  return `
    <tr class="${st.linha}">
      <td>${esc(l.sku)}</td>
      <td>${esc(l.descricao)}</td>
      <td class="text-end">${fisicoCel}</td>
      <td class="text-end">${blingCel}</td>
      <td class="text-end ${difClasse}">${fmtDiferenca(l.diferenca)}</td>
      <td><span class="badge ${st.badge}">${esc(st.label)}</span></td>
    </tr>`;
}

function renderTudo() {
  const linhas = montarLinhas();

  $('card-total').textContent = linhas.length;
  $('card-ok').textContent = linhas.filter((l) => l.status === 'OK').length;
  $('card-divergente').textContent = linhas.filter((l) => l.status === 'DIVERGENTE').length;
  $('card-alerta').textContent = linhas.filter((l) => STATUS[l.status].alerta).length;
  $('qtd-fisico').textContent = fisico.size;

  const visiveis = linhas.filter(passaFiltro);
  $('tbody-conferencia').innerHTML = visiveis.length
    ? visiveis.map(linhaHtml).join('')
    : '<tr><td colspan="6" class="text-center text-muted">Nenhum item para exibir.</td></tr>';
}

// ----------------------------------------------------------------
// Entrada: contagem física
// ----------------------------------------------------------------
function mensagem(id, texto, erro = false) {
  $(id).className = erro ? 'small mt-2 text-danger' : 'small mt-2 text-success';
  $(id).textContent = texto;
}

async function onFisicoArquivo(arquivo) {
  if (fisico.size > 0 && !confirm('Substituir a contagem física atual pelo arquivo?')) return;

  $('status-fisico').textContent = 'Lendo arquivo da contagem...';
  try {
    const registros = await lerArquivo(arquivo);
    fisico = new Map();
    registros.forEach((r) => agregar(fisico, r));
    salvar();
    $('status-fisico').textContent = `${arquivo.name}: ${fisico.size} SKU(s) lido(s).`;
  } catch (err) {
    console.error(err);
    $('status-fisico').textContent = 'Erro ao ler o arquivo da contagem. Verifique o formato.';
  }
  renderTudo();
}

async function onBlingArquivo(arquivo) {
  $('status-bling').textContent = 'Lendo arquivo do Bling...';
  try {
    const registros = await lerArquivo(arquivo);
    bling = new Map();
    registros.forEach((r) => agregar(bling, r));
    $('status-bling').textContent = `${arquivo.name}: ${bling.size} SKU(s) lido(s).`;
  } catch (err) {
    console.error(err);
    bling = new Map();
    $('status-bling').textContent = 'Erro ao ler o arquivo do Bling. Verifique o formato.';
  }
  renderTudo();
}

function ligarUpload(idZona, idInput, handler) {
  const zona = $(idZona);
  $(idInput).addEventListener('change', (e) => {
    if (e.target.files[0]) handler(e.target.files[0]);
  });
  ['dragenter', 'dragover'].forEach((ev) =>
    zona.addEventListener(ev, (e) => {
      e.preventDefault();
      zona.classList.add('dragover');
    })
  );
  ['dragleave', 'drop'].forEach((ev) =>
    zona.addEventListener(ev, (e) => {
      e.preventDefault();
      zona.classList.remove('dragover');
    })
  );
  zona.addEventListener('drop', (e) => {
    const arquivo = e.dataTransfer.files[0];
    if (arquivo) handler(arquivo);
  });
}

// ----------------------------------------------------------------
// Relatório (pré-visualização e PDF)
// ----------------------------------------------------------------
function prepararRelatorio() {
  const linhas = montarLinhas();
  if (linhas.length === 0) {
    alert('Não há itens para exportar.');
    return null;
  }

  const alertas = linhas.filter((l) => STATUS[l.status].alerta).length;
  if (alertas > 0) {
    const continuar = confirm(
      `Atenção: ${alertas} item(ns) estão em alerta (não estão nos dois lados ou estão sem quantidade).\n\n`
      + 'Deseja gerar o relatório mesmo assim?'
    );
    if (!continuar) return null;
  }

  return {
    linhas,
    resumo: {
      total: linhas.length,
      ok: linhas.filter((l) => l.status === 'OK').length,
      divergentes: linhas.filter((l) => l.status === 'DIVERGENTE').length,
      alertas,
      geradoEm: new Date(),
    },
  };
}

function criarPdf(linhas, resumo) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('Relatório de Conferência - Produto Acabado', 148, 14, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Gerado em: ${resumo.geradoEm.toLocaleString('pt-BR')}`, 14, 22);
  doc.text(
    `Total de SKUs: ${resumo.total}    OK: ${resumo.ok}    Divergentes: ${resumo.divergentes}    Alertas: ${resumo.alertas}`,
    14,
    28
  );

  doc.autoTable({
    startY: 34,
    head: [['SKU', 'DESCRIÇÃO', 'FÍSICO', 'BLING', 'DIVERGÊNCIA (Físico − Bling)', 'STATUS']],
    body: linhas.map((l) => [
      l.sku,
      l.descricao,
      fmt(l.fisico),
      fmt(l.bling),
      fmtDiferenca(l.diferenca),
      STATUS[l.status].label,
    ]),
    styles: { fontSize: 9, cellPadding: 2 },
    headStyles: { fillColor: [33, 37, 41] },
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right' },
      4: { halign: 'right' },
    },
    didParseCell(data) {
      if (data.section !== 'body') return;
      const linha = linhas[data.row.index];
      if (!linha) return;
      if (linha.status === 'DIVERGENTE') {
        data.cell.styles.fillColor = [248, 215, 218];
        data.cell.styles.fontStyle = 'bold';
      } else if (STATUS[linha.status].alerta) {
        data.cell.styles.fillColor = [255, 243, 205];
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const carimbo = resumo.geradoEm.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return { doc, nomeArquivo: `produto-acabado_${carimbo}.pdf` };
}

function abrirPreview() {
  const relatorio = prepararRelatorio();
  if (!relatorio) return;

  const { doc, nomeArquivo } = criarPdf(relatorio.linhas, relatorio.resumo);
  previewDoc = doc;
  previewNome = nomeArquivo;

  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = doc.output('bloburl');
  $('iframe-preview-pa').src = previewUrl;

  window.bootstrap.Modal.getOrCreateInstance($('modal-preview-pa')).show();
}

// ----------------------------------------------------------------
// Eventos
// ----------------------------------------------------------------
function bindEventos() {
  // Formulário manual: soma à quantidade física existente
  $('form-fisico').addEventListener('submit', (e) => {
    e.preventDefault();
    const sku = normalizarSku($('fis-sku').value);
    if (!sku) {
      mensagem('msg-fisico', 'Erro: SKU vazio', true);
      return;
    }

    const texto = $('fis-qtd').value.trim();
    const quantidade = texto === '' ? null : parseQuantidade(texto);
    if (texto !== '' && quantidade === null) {
      mensagem('msg-fisico', 'Erro: quantidade inválida', true);
      return;
    }

    agregar(fisico, { sku, descricao: $('fis-desc').value.trim(), quantidade });
    salvar();
    mensagem('msg-fisico', '');
    e.target.reset();
    $('fis-sku').focus();
    renderTudo();
  });

  // Colagem em lote: soma à quantidade física existente
  $('btn-fis-lote').addEventListener('click', () => {
    const registros = textoParaRegistros($('txt-fis-lote').value);
    registros.forEach((r) => agregar(fisico, r));
    salvar();
    mensagem('msg-fis-lote', `${registros.length} linha(s) importada(s).`);
    if (registros.length) $('txt-fis-lote').value = '';
    renderTudo();
  });

  // Edição inline da contagem física: substitui o valor do item
  // Edição inline do Bling: informa a quantidade quando o SKU não tem ou não tem quantidade
  $('tbody-conferencia').addEventListener('change', (e) => {
    const inputFisico = e.target.closest('[data-fisico]');
    const inputBling = e.target.closest('[data-bling]');

    if (inputFisico) {
      const sku = inputFisico.dataset.fisico;
      const texto = inputFisico.value.trim();
      const quantidade = texto === '' ? null : parseQuantidade(texto);
      if (texto !== '' && quantidade === null) {
        alert('Quantidade inválida.');
        renderTudo();
        return;
      }
      const atual = fisico.get(sku);
      const descricao = atual?.descricao || bling.get(sku)?.descricao || '';
      fisico.set(sku, { sku, descricao, quantidade });
      salvar();
      renderTudo();
      return;
    }

    if (inputBling) {
      const sku = inputBling.dataset.bling;
      const texto = inputBling.value.trim();
      if (texto === '') {
        ajustesBling.delete(sku);
      } else {
        const quantidade = parseQuantidade(texto);
        if (quantidade === null) {
          alert('Quantidade inválida.');
          renderTudo();
          return;
        }
        ajustesBling.set(sku, quantidade);
      }
      salvar();
      renderTudo();
    }
  });

  // Limpar tudo
  $('btn-limpar-tudo').addEventListener('click', () => {
    if (!confirm('Apagar a contagem física, o arquivo do Bling e os ajustes informados?')) return;
    fisico = new Map();
    bling = new Map();
    ajustesBling = new Map();
    $('status-fisico').textContent = '';
    $('status-bling').textContent = '';
    $('inp-fisico').value = '';
    $('inp-bling').value = '';
    salvar();
    renderTudo();
  });

  // Uploads
  ligarUpload('dropzone-fisico', 'inp-fisico', onFisicoArquivo);
  ligarUpload('dropzone-bling', 'inp-bling', onBlingArquivo);

  // Filtros e busca
  document.querySelectorAll('input[name="filtro-pa"]').forEach((radio) =>
    radio.addEventListener('change', () => {
      filtro = radio.value;
      renderTudo();
    })
  );
  $('busca-pa').addEventListener('input', (e) => {
    busca = e.target.value.trim();
    renderTudo();
  });

  // Relatório
  $('btn-preview-pa').addEventListener('click', abrirPreview);
  $('btn-baixar-pa').addEventListener('click', () => {
    if (previewDoc) previewDoc.save(previewNome);
  });
  $('btn-gerar-pa').addEventListener('click', () => {
    const relatorio = prepararRelatorio();
    if (!relatorio) return;
    const { doc, nomeArquivo } = criarPdf(relatorio.linhas, relatorio.resumo);
    doc.save(nomeArquivo);
  });
}

// ----------------------------------------------------------------
// Inicialização
// ----------------------------------------------------------------
carregar();
bindEventos();
renderTudo();
