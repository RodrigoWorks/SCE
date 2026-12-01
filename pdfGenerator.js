/*
 * pdfGenerator.js
 * ------------------------------------------------------------------
 * Gera o relatório A4 de conferência com jsPDF + jspdf-autotable.
 * Linhas com status "PENDENTE" saem em negrito com fundo avermelhado claro.
 */

/**
 * @param {Array<{sku:string, descricao:string, solicitado:number, atendido:number, status:string, statusLabel:string}>} linhas
 * @param {{total:number, atendidos:number, pendentes:number, geradoEm:Date}} resumo
 */
export function criarPdfConferencia(linhas, resumo) {
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  // Cabeçalho
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text('Relatório de Conferência de Atendimento', 105, 15, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(`Gerado em: ${resumo.geradoEm.toLocaleString('pt-BR')}`, 14, 23);
  doc.text(
    `Total de SKUs: ${resumo.total}    Atendidos (100%): ${resumo.atendidos}    Pendências: ${resumo.pendentes}`,
    14,
    29
  );

  // Aviso no PDF: itens atendidos sem solicitação (status EXTRA)
  const extras = linhas.filter((l) => l.status === 'EXTRA');
  let inicioTabela = 35;
  if (extras.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(180, 83, 9);
    doc.text(
      `ATENÇÃO: ${extras.length} item(ns) atendido(s) sem solicitação (Extra / Não solicitado).`,
      14,
      36
    );
    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'normal');
    inicioTabela = 42;
  }

  // Tabela: SKU | DESCRIÇÃO | SOLICITAÇÃO | ATENDIMENTO | STATUS
  doc.autoTable({
    startY: inicioTabela,
    head: [['SKU', 'DESCRIÇÃO', 'SOLICITAÇÃO', 'ATENDIMENTO', 'STATUS']],
    body: linhas.map((l) => [l.sku, l.descricao, l.solicitado, l.atendido, l.statusLabel]),
    styles: { fontSize: 9, cellPadding: 2 },
    headStyles: { fillColor: [33, 37, 41] },
    columnStyles: {
      2: { halign: 'right' },
      3: { halign: 'right' },
    },
    didParseCell(data) {
      if (data.section !== 'body') return;
      const linha = linhas[data.row.index];
      if (linha && linha.status === 'PENDENTE') {
        data.cell.styles.fillColor = [248, 215, 218];
        data.cell.styles.fontStyle = 'bold';
      } else if (linha && linha.status === 'EXTRA') {
        data.cell.styles.fillColor = [255, 243, 205];
        data.cell.styles.fontStyle = 'bold';
      }
    },
  });

  const carimbo = resumo.geradoEm.toISOString().slice(0, 16).replace(/[:T]/g, '-');
  return { doc, nomeArquivo: `conferencia_${carimbo}.pdf` };
}

/** Gera o PDF de conferência e inicia o download. */
export function gerarPdfConferencia(linhas, resumo) {
  const { doc, nomeArquivo } = criarPdfConferencia(linhas, resumo);
  doc.save(nomeArquivo);
}
