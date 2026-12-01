/*
 * app.js
 * ------------------------------------------------------------------
 * Controla o estado da aplicação (Solicitado vs. Atendido), a interface
 * e as regras de cruzamento.
 */

import {
  extrairLinhasDoPdf,
  interpretarLinhasAtendimento,
  normalizarSku,
} from './pdfParser.js';
import { criarPdfConferencia, gerarPdfConferencia } from './pdfGenerator.js';
import {
  compararTransferencia,
  lerComprovanteTransferencia,
  SITUACAO_TRANSF,
} from './conferenciaTransferencia.js';

const STORAGE_KEY = 'conferencia.solicitacao.v1';

const STATUS = {
  ATENDIDO:  { label: 'Atendido',                          badge: 'bg-success' },
  PENDENTE:  { label: 'Aguardando disponibilidade',        badge: 'bg-warning text-dark' },
  EXTRA:     { label: 'Atendido (Extra / Não solicitado)', badge: 'bg-info text-dark' },
  SEM_QTD:   { label: 'Sem quantidade',                    badge: 'bg-secondary' },
};

// ----------------------------------------------------------------
// Estado
// ----------------------------------------------------------------
let solicitacao = new Map();   // sku -> { sku, descricao, quantidade }
let atendimento = new Map();   // sku -> { sku, descricao, quantidade }
let naoReconhecidasSol = [];   // linhas do PDF de solicitação que o parser não entendeu
let naoReconhecidasAt = [];    // linhas do PDF de atendimento que o parser não entendeu
let naoReconhecidas = [];      // união das duas listas (usada no painel de revisão)
let transferencia = new Map(); // sku -> { sku, descricao, quantidade } (comprovante de transferência)
let naoReconhecidasTr = [];    // linhas do comprovante que o parser não entendeu
let previewDoc = null;         // documento jsPDF aberto na pré-visualização
let previewNome = '';
let previewUrl = null;
let filtro = 'todos';          // 'todos' | 'pendentes' | 'atendidos'
let busca = '';
let editando = false;

const $ = (id) => document.getElementById(id);

const esc = (valor) =>
  String(valor ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

// ----------------------------------------------------------------
// Persistência da solicitação (localStorage)
// ----------------------------------------------------------------
function salvarSolicitacao() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify([...solicitacao.values()]));
}

function carregarSolicitacao() {
  try {
    const dados = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]');
    solicitacao = new Map(dados.map((i) => [i.sku, i]));
  } catch {
    solicitacao = new Map();
  }
}

// ----------------------------------------------------------------
// Entrada de dados da solicitação
// ----------------------------------------------------------------

/** Quantidade válida: somente dígitos (inteiro >= 0). Retorna número ou null. */
function parseQuantidade(texto) {
  const limpo = String(texto ?? '').trim();
  return /^\d+$/.test(limpo) ? Number.parseInt(limpo, 10) : null;
}

/**
 * Adiciona um item à solicitação. Se o SKU já existir, soma a quantidade
 * (mesma regra usada para SKUs repetidos no PDF).
 * @returns {string|null} mensagem de erro, ou null em caso de sucesso
 */
function adicionarSolicitacao(skuBruto, descricao, qtdBruta) {
  const sku = normalizarSku(skuBruto);
  if (!sku) return 'SKU vazio';

  const quantidade = parseQuantidade(qtdBruta);
  if (quantidade === null) return 'quantidade inválida (use um inteiro >= 0)';

  const atual = solicitacao.get(sku);
  if (atual) {
    atual.quantidade += quantidade;
    if (descricao && descricao.trim()) atual.descricao = descricao.trim();
  } else {
    solicitacao.set(sku, { sku, descricao: (descricao || '').trim(), quantidade });
  }

  salvarSolicitacao();
  return null;
}

/**
 * Importa linhas coladas no formato SKU | DESCRIÇÃO | QTD.
 * Aceita tabulação (Excel/Sheets), ';', '|' ou ','. Cabeçalho é ignorado.
 */
function importarLote(texto) {
  const linhas = texto.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  let ok = 0;
  const erros = [];

  linhas.forEach((linha, idx) => {
    const sep = linha.includes('\t') ? '\t'
      : linha.includes(';') ? ';'
      : linha.includes('|') ? '|'
      : ',';
    const colunas = linha.split(sep).map((c) => c.trim());

    // Ignora cabeçalho (ex.: "SKU | DESCRIÇÃO | QTD")
    if (idx === 0 && /^sku$/i.test(colunas[0])) return;

    let sku;
    let descricao = '';
    let qtd;
    if (colunas.length >= 3) {
      sku = colunas[0];
      descricao = colunas.slice(1, -1).join(' ');
      qtd = colunas[colunas.length - 1];
    } else if (colunas.length === 2) {
      [sku, qtd] = colunas;
    } else {
      erros.push(`Linha ${idx + 1}: formato não reconhecido`);
      return;
    }

    const erro = adicionarSolicitacao(sku, descricao, qtd);
    if (erro) erros.push(`Linha ${idx + 1}: ${erro}`);
    else ok++;
  });

  return { ok, erros };
}

// ----------------------------------------------------------------
// Regra de negócio: cruzamento Solicitado x Atendido
// ----------------------------------------------------------------

/**
 * Regra de status (valores ausentes já foram convertidos para 0):
 *  - SOLICITAÇÃO > 0 e ATENDIMENTO >= SOLICITAÇÃO -> ATENDIDO
 *  - SOLICITAÇÃO > 0 e ATENDIMENTO <  SOLICITAÇÃO -> PENDENTE
 *  - SOLICITAÇÃO == 0 e ATENDIMENTO > 0           -> EXTRA
 *  - demais casos (ambos zero)                    -> SEM_QTD
 */
function calcularStatus(solicitado, atendido) {
  if (solicitado > 0 && atendido >= solicitado) return 'ATENDIDO';
  if (solicitado > 0 && atendido < solicitado) return 'PENDENTE';
  if (solicitado === 0 && atendido > 0) return 'EXTRA';
  return 'SEM_QTD';
}

/** União dos SKUs da solicitação e do atendimento, com regra do zero. */
function montarLinhas() {
  const skus = new Set([...solicitacao.keys(), ...atendimento.keys()]);

  return [...skus]
    .map((sku) => {
      const s = solicitacao.get(sku);
      const a = atendimento.get(sku);
      const solicitado = s?.quantidade ?? 0;
      const atendido = a?.quantidade ?? 0;
      const status = calcularStatus(solicitado, atendido);
      return {
        sku,
        descricao: s?.descricao || a?.descricao || '',
        solicitado,
        atendido,
        status,
        statusLabel: STATUS[status].label,
      };
    })
    .sort((x, y) => x.sku.localeCompare(y.sku, 'pt-BR', { numeric: true }));
}

function passaFiltro(linha) {
  if (filtro === 'pendentes' && linha.status !== 'PENDENTE') return false;
  if (filtro === 'atendidos' && linha.status !== 'ATENDIDO') return false;

  if (busca) {
    const termo = busca.toLowerCase();
    return linha.sku.toLowerCase().includes(termo)
      || linha.descricao.toLowerCase().includes(termo);
  }
  return true;
}

// ----------------------------------------------------------------
// Renderização
// ----------------------------------------------------------------
function renderSolicitacao() {
  const itens = [...solicitacao.values()];
  $('qtd-solicitacao').textContent = itens.length;

  $('tbody-solicitacao').innerHTML = itens.length
    ? itens.map((i) => `
        <tr>
          <td>${esc(i.sku)}</td>
          <td>${esc(i.descricao)}</td>
          <td class="text-end">${i.quantidade}</td>
          <td class="text-end">
            <button class="btn btn-outline-danger btn-sm" data-remover="${esc(i.sku)}"
                    aria-label="Remover ${esc(i.sku)}">✕</button>
          </td>
        </tr>`).join('')
    : '<tr><td colspan="4" class="text-center text-muted">Nenhum item solicitado.</td></tr>';
}

function renderConferencia() {
  const linhas = montarLinhas();
  const atendidos = linhas.filter((l) => l.status === 'ATENDIDO').length;
  const pendentes = linhas.filter((l) => l.status === 'PENDENTE').length;

  $('card-total').textContent = linhas.length;
  $('card-atendido').textContent = atendidos;
  $('card-pendente').textContent = pendentes;

  const visiveis = linhas.filter(passaFiltro);
  $('tbody-conferencia').innerHTML = visiveis.length
    ? visiveis.map((l) => `
        <tr class="${l.status === 'PENDENTE' ? 'pendente-row' : ''}">
          <td>${esc(l.sku)}</td>
          <td>${esc(l.descricao)}</td>
          <td class="text-end">${l.solicitado}</td>
          <td class="text-end">${editando
            ? `<input type="text" inputmode="numeric" class="form-control form-control-sm text-end"
                      style="min-width:90px" value="${l.atendido}" data-editar="${esc(l.sku)}"
                      aria-label="Quantidade atendida de ${esc(l.sku)}">`
            : l.atendido}</td>
          <td><span class="badge ${STATUS[l.status].badge}">${esc(l.statusLabel)}</span></td>
        </tr>`).join('')
    : '<tr><td colspan="5" class="text-center text-muted">Nenhum item para exibir.</td></tr>';

  // Painel de revisão manual (linhas do PDF não reconhecidas pelo parser)
  $('painel-revisao').classList.toggle('d-none', naoReconhecidas.length === 0);
  $('qtd-nao-reconhecidas').textContent = naoReconhecidas.length;
  $('lista-nao-reconhecidas').innerHTML = naoReconhecidas
    .slice(0, 50)
    .map((l) => `<li>${esc(l)}</li>`)
    .join('');
}

function render() {
  renderSolicitacao();
  renderConferencia();
  renderTransferencia();
}

// ----------------------------------------------------------------
// Eventos
// ----------------------------------------------------------------
function bindEventos() {
  // Formulário manual (Enter envia)
  $('form-manual').addEventListener('submit', (e) => {
    e.preventDefault();
    const erro = adicionarSolicitacao($('inp-sku').value, $('inp-desc').value, $('inp-qtd').value);
    $('msg-manual').textContent = erro ? `Erro: ${erro}` : '';
    if (!erro) {
      e.target.reset();
      $('inp-sku').focus();
    }
    render();
  });

  // Importação em lote
  $('btn-importar-lote').addEventListener('click', () => {
    const { ok, erros } = importarLote($('txt-lote').value);
    $('msg-lote').className = erros.length ? 'small mt-2 text-danger' : 'small mt-2 text-success';
    $('msg-lote').textContent = `${ok} item(ns) importado(s).`
      + (erros.length ? ` ${erros.length} erro(s): ${erros.slice(0, 3).join('; ')}` : '');
    if (ok > 0) $('txt-lote').value = '';
    render();
  });

  // Remover item da solicitação (delegação)
  $('tbody-solicitacao').addEventListener('click', (e) => {
    const sku = e.target.closest('[data-remover]')?.dataset.remover;
    if (!sku) return;
    solicitacao.delete(sku);
    salvarSolicitacao();
    render();
  });

  // Limpar tudo com confirmação
  $('btn-limpar-tudo').addEventListener('click', () => {
    if (!confirm('Apagar todos os itens solicitados e o atendimento carregado?')) return;
    solicitacao = new Map();
    atendimento = new Map();
    naoReconhecidasSol = [];
    naoReconhecidasAt = [];
    transferencia = new Map();
    naoReconhecidasTr = [];
    $('pdf-transf-status').textContent = '';
    $('inp-pdf-transf').value = '';
    atualizarRevisao();
    $('pdf-status').textContent = '';
    $('pdf-sol-status').textContent = '';
    $('inp-pdf').value = '';
    $('inp-pdf-sol').value = '';
    salvarSolicitacao();
    render();
  });

  // Uploads dos dois PDFs (seletor e drag-and-drop)
  ligarUpload('dropzone-sol', 'inp-pdf-sol', onPdfSolicitacaoSelecionado);
  ligarUpload('dropzone', 'inp-pdf', onPdfAtendimentoSelecionado);
  ligarUpload('dropzone-transf', 'inp-pdf-transf', onPdfTransferenciaSelecionado);

  // Filtros, busca e modo de edição
  document.querySelectorAll('input[name="filtro"]').forEach((radio) =>
    radio.addEventListener('change', () => {
      filtro = radio.value;
      renderConferencia();
    })
  );
  $('busca').addEventListener('input', (e) => {
    busca = e.target.value.trim();
    renderConferencia();
  });
  $('chk-editar').addEventListener('change', (e) => {
    editando = e.target.checked;
    renderConferencia();
  });

  // Edição manual da quantidade atendida
  $('tbody-conferencia').addEventListener('change', (e) => {
    const input = e.target.closest('[data-editar]');
    if (!input) return;

    const sku = input.dataset.editar;
    const quantidade = parseQuantidade(input.value);
    if (quantidade === null) {
      alert('Quantidade inválida. Use um inteiro maior ou igual a zero.');
      renderConferencia();
      return;
    }

    const solicitado = solicitacao.get(sku);
    const atual = atendimento.get(sku);
    atendimento.set(sku, {
      sku,
      descricao: atual?.descricao || solicitado?.descricao || '',
      quantidade,
    });
    renderConferencia();
  });

  // Pré-visualização do relatório (modal com o PDF gerado)
  $('btn-preview').addEventListener('click', abrirPreview);
  $('btn-baixar-preview').addEventListener('click', () => {
    if (previewDoc) previewDoc.save(previewNome);
  });

  // Gerar e baixar o PDF final
  $('btn-gerar-pdf').addEventListener('click', () => {
    const relatorio = prepararRelatorio();
    if (relatorio) gerarPdfConferencia(relatorio.linhas, relatorio.resumo);
  });
}

/** Lê um PDF com o mesmo parser (SKU | DESCRIÇÃO | QTD) usado nos dois arquivos. */
async function lerPdf(arquivo, rotulo) {
  const linhas = await extrairLinhasDoPdf(arquivo);
  const { atendimento: mapa, naoReconhecidas: nr } = interpretarLinhasAtendimento(linhas);
  return { mapa, naoReconhecidas: nr.map((l) => `${rotulo}: ${l}`) };
}

function atualizarRevisao() {
  naoReconhecidas = [...naoReconhecidasSol, ...naoReconhecidasAt];
}

/** PDF da solicitação: substitui a lista de itens solicitados. */
async function onPdfSolicitacaoSelecionado(arquivo) {
  if (solicitacao.size > 0 && !confirm('Substituir os itens solicitados atuais pelos do PDF?')) return;

  $('pdf-sol-status').textContent = 'Lendo PDF da solicitação...';
  try {
    const { mapa, naoReconhecidas: nr } = await lerPdf(arquivo, 'Solicitação');
    solicitacao = mapa;
    naoReconhecidasSol = nr;
    salvarSolicitacao();
    $('pdf-sol-status').textContent =
      `${arquivo.name}: ${solicitacao.size} item(ns) lido(s), ${nr.length} linha(s) não reconhecida(s).`;
  } catch (err) {
    console.error(err);
    naoReconhecidasSol = [];
    $('pdf-sol-status').textContent =
      'Erro ao ler o PDF da solicitação. Verifique se é um PDF com texto (não escaneado).';
  }
  atualizarRevisao();
  render();
}

/** PDF de atendimento: alimenta a coluna ATENDIMENTO. */
async function onPdfAtendimentoSelecionado(arquivo) {
  $('pdf-status').textContent = 'Lendo PDF de atendimento...';
  try {
    const { mapa, naoReconhecidas: nr } = await lerPdf(arquivo, 'Atendimento');
    atendimento = mapa;
    naoReconhecidasAt = nr;
    $('pdf-status').textContent =
      `${arquivo.name}: ${atendimento.size} SKU(s) lido(s), ${nr.length} linha(s) não reconhecida(s).`;
  } catch (err) {
    console.error(err);
    atendimento = new Map();
    naoReconhecidasAt = [];
    $('pdf-status').textContent =
      'Erro ao ler o PDF de atendimento. Verifique se é um PDF com texto (não escaneado).';
  }
  atualizarRevisao();
  render();
}

/** Liga drag-and-drop e seletor de arquivo a um handler de PDF. */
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

/** Dados do relatório (linhas + resumo) ou null se não houver itens. */
function prepararRelatorio() {
  const linhas = montarLinhas();
  if (linhas.length === 0) {
    alert('Não há itens para exportar.');
    return null;
  }

  // Aviso antes de gerar: itens atendidos que não foram solicitados
  const extras = linhas.filter((l) => l.status === 'EXTRA');
  if (extras.length > 0) {
    const lista = extras
      .slice(0, 10)
      .map((l) => `• ${l.sku}${l.descricao ? ' - ' + l.descricao : ''} (${l.atendido} un.)`)
      .join('\n');
    const mais = extras.length > 10 ? `\n... e mais ${extras.length - 10}` : '';
    const continuar = confirm(
      `Atenção: ${extras.length} item(ns) foram atendidos mas NÃO estavam na solicitação:\n\n`
      + `${lista}${mais}\n\nDeseja gerar o relatório mesmo assim?`
    );
    if (!continuar) return null;
  }

  return {
    linhas,
    resumo: {
      total: linhas.length,
      atendidos: linhas.filter((l) => l.status === 'ATENDIDO').length,
      pendentes: linhas.filter((l) => l.status === 'PENDENTE').length,
      geradoEm: new Date(),
    },
  };
}

/** Monta o PDF final e exibe no modal, sem baixar. */
function abrirPreview() {
  const relatorio = prepararRelatorio();
  if (!relatorio) return;

  const { doc, nomeArquivo } = criarPdfConferencia(relatorio.linhas, relatorio.resumo);
  previewDoc = doc;
  previewNome = nomeArquivo;

  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = doc.output('bloburl');
  $('iframe-preview').src = previewUrl;

  window.bootstrap.Modal.getOrCreateInstance($('modal-preview')).show();
}

// ----------------------------------------------------------------
// Seção 4: conferência da transferência x atendimento
// ----------------------------------------------------------------

/** Handler do comprovante de transferência. */
async function onPdfTransferenciaSelecionado(arquivo) {
  $('pdf-transf-status').textContent = 'Lendo comprovante de transferência...';
  try {
    const { transferencia: mapa, naoReconhecidas: nr } = await lerComprovanteTransferencia(arquivo);
    transferencia = mapa;
    naoReconhecidasTr = nr;
    $('pdf-transf-status').textContent =
      `${arquivo.name}: ${transferencia.size} SKU(s) lido(s), ${nr.length} linha(s) não reconhecida(s).`;
  } catch (err) {
    console.error(err);
    transferencia = new Map();
    naoReconhecidasTr = [];
    $('pdf-transf-status').textContent = err.message === 'SEM_TEXTO'
      ? 'Este PDF não tem texto selecionável (foi salvo como imagem/vetor). Gere o comprovante de novo como PDF com texto.'
      : 'Erro ao ler o comprovante. Verifique se é um PDF com texto (não escaneado).';
  }
  render();
}

/** Renderiza a seção 4: veredito geral e tabela SKU a SKU. */
function renderTransferencia() {
  const veredito = $('transf-veredito');
  const tbody = $('tbody-transferencia');

  if (transferencia.size === 0) {
    veredito.classList.add('d-none');
    tbody.innerHTML = '<tr><td colspan="4" class="text-center text-muted">Carregue o comprovante de transferência.</td></tr>';
    return;
  }

  if (atendimento.size === 0) {
    veredito.className = 'alert alert-warning mb-2';
    veredito.textContent = 'Carregue o PDF de atendimento (seção 2) para comparar.';
    veredito.classList.remove('d-none');
    tbody.innerHTML = '';
    return;
  }

  const { linhas, contagemDivergencias } = compararTransferencia(atendimento, transferencia);
  const exato = contagemDivergencias === 0 && naoReconhecidasTr.length === 0;

  veredito.className = `alert ${exato ? 'alert-success' : 'alert-danger'} mb-2`;
  veredito.textContent = exato
    ? 'Transferência corresponde EXATAMENTE aos SKUs atendidos.'
    : `Não corresponde exatamente: ${contagemDivergencias} divergência(s)`
      + (naoReconhecidasTr.length ? ` e ${naoReconhecidasTr.length} linha(s) não reconhecida(s).` : '.');
  veredito.classList.remove('d-none');

  tbody.innerHTML = linhas.map((l) => `
      <tr>
        <td>${esc(l.sku)}</td>
        <td class="text-end">${l.atendido}</td>
        <td class="text-end">${l.transferido}</td>
        <td><span class="badge ${SITUACAO_TRANSF[l.situacao].badge}">${SITUACAO_TRANSF[l.situacao].label}</span></td>
      </tr>`).join('');
}

// ----------------------------------------------------------------
// Inicialização
// ----------------------------------------------------------------
carregarSolicitacao();
bindEventos();
render();
