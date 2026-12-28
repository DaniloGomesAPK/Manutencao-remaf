import assert from 'node:assert/strict';
import { test } from 'node:test';
import { STATUS_CONTROLE_ORDEM, atualizarNFControleOrdem, categoriaResumoControleOrdem, emptyControleOrdem, filtrarOrdensDoDashboard, resumoStatusControleOrdens, validateControleOrdem } from '../models/ControleOrdem';
import { camposPreenchidosPDF, dataControleOrdem, gerarPDFDetalhesControleOrdens, ordenarControleOrdensPorData, valorControleOrdem } from '../utils/controleOrdensReport';
import { agruparPagamentosPorData, hojePagamentos, pagamentosFuturosConcluidos } from '../utils/controleOrdensPagamentos';

test('excludes cancelled orders from the dashboard, including orders with an invoice and future payment', () => {
  const base = emptyControleOrdem('empresa-teste');
  const rows = [
    { ...base, id: 'aguardando', status: 'Aguardando PC' as const },
    { ...base, id: 'cancelado', status: 'Cancelado' as const },
    { ...base, id: 'cancelado-com-nf', status: 'Cancelado' as const, nf: 'NF-1', pagamento: '2026-12-01' },
    { ...base, id: 'concluido', status: 'Concluído' as const, pagamento: '2026-12-01' },
  ];

  const exibidas = filtrarOrdensDoDashboard(rows);
  assert.deepEqual(exibidas.map(row => row.id), ['aguardando', 'concluido']);
  assert.deepEqual(pagamentosFuturosConcluidos(exibidas, '2026-11-23').map(row => row.id), ['concluido']);
  assert.deepEqual(filtrarOrdensDoDashboard([rows[1]]), []);
  assert.equal(rows.length, 4);
});

test('groups future payments by day and sums values in cents while keeping each order', () => {
  const base = { ...emptyControleOrdem('empresa-teste'), status: 'Concluído' as const };
  const ordens = [
    { ...base, id: 'later', pagamento: '2026-12-10', valor: '2.192,00' },
    { ...base, id: 'first', pagamento: '2026-12-01', valor: '1.100,00' },
    { ...base, id: 'second', pagamento: '2026-12-01', valor: '5.346,97' },
    { ...base, id: 'past', pagamento: '2026-11-22', valor: '10.000,00' },
  ];
  const dias = agruparPagamentosPorData(pagamentosFuturosConcluidos(ordens, '2026-11-23'));
  assert.deepEqual(dias.map(dia => [dia.data, dia.totalCentavos, dia.ordens.map(ordem => ordem.id)]), [
    ['2026-12-01', 644697, ['first', 'second']],
    ['2026-12-10', 219200, ['later']],
  ]);
  assert.deepEqual(agruparPagamentosPorData([]), []);
});

test('lists only future payments of completed orders, soonest first, using the date in Bahia', () => {
  const hoje = hojePagamentos(new Date('2026-11-24T01:30:00Z'));
  assert.equal(hoje, '2026-11-23');
  assert.equal(hojePagamentos(new Date('2026-11-24T03:00:00Z')), '2026-11-24');

  const base = { ...emptyControleOrdem('empresa-teste'), status: 'Concluído' as const };
  const rows = [
    { ...base, id: 'latest', pagamento: '2026-12-04' },
    { ...base, id: 'past', pagamento: '2026-11-22' },
    { ...base, id: 'pending', status: 'Emitir NF' as const, pagamento: '2026-11-25' },
    { ...base, id: 'today', pagamento: '2026-11-23' },
    { ...base, id: 'missing' },
    { ...base, id: 'invalid', pagamento: '2026-11-31' },
    { ...base, id: 'next', status: 'Emitir NF' as const, nf: 'NF-1', pagamento: '2026-11-24' },
  ];

  assert.deepEqual(pagamentosFuturosConcluidos(rows, hoje).map(row => row.id), ['next', 'latest']);
  assert.deepEqual(pagamentosFuturosConcluidos(rows, '2026-11-24').map(row => row.id), ['latest']);
  assert.equal(rows[0].id, 'latest');
});

test('PDF includes only filled fields and keeps an explicitly entered zero value', () => {
  const row = { ...emptyControleOrdem('empresa-teste'), data: '2026-10-30', servico: 'Revisão', valor: '  ', frs: '', nf: '' };
  assert.deepEqual(camposPreenchidosPDF(row), [
    ['Data', '30/10/2026'], ['Serviço', 'Revisão'],
  ]);
  assert.deepEqual(camposPreenchidosPDF({ ...row, valor: '0' }), [
    ['Data', '30/10/2026'], ['Serviço', 'Revisão'], ['Valor', 'R$ 0,00'],
  ]);
});

test('orders control and dashboard details by visible date, with undated rows last', () => {
  const base = emptyControleOrdem('empresa-teste');
  const rows = [
    { ...base, id: 'older', data: '2026-09-23', updatedAt: '2026-10-30T12:00:00Z' },
    { ...base, id: 'undated', data: '', updatedAt: '2026-10-31T12:00:00Z' },
    { ...base, id: 'newer', data: '2026-10-30', updatedAt: '2026-10-01T12:00:00Z' },
  ];
  assert.deepEqual(ordenarControleOrdensPorData(rows).map(row => row.id), ['newer', 'older', 'undated']);
  assert.equal(rows[0].id, 'older');
});

test('offers exactly the requested predefined status choices', () => {
  assert.deepEqual([...STATUS_CONTROLE_ORDEM], [
    'Aguardando PC', 'Falta de acordo', 'Falta orçamento',
    'Aguardando FRS', 'Emitir NF', 'Concluído', 'Cancelado',
  ]);
});

test('allows an extra task without a protocol and requires its description', () => {
  const blank = emptyControleOrdem('empresa-teste');
  assert.match(validateControleOrdem(blank) || '', /Preencha ao menos uma informação/);
  assert.match(validateControleOrdem({ ...blank, status: 'Outra tarefa' }) || '', /Descreva a tarefa/);
  assert.equal(validateControleOrdem({
    ...blank, status: 'Outra tarefa', tarefaExtra: 'Confirmar prazo com o cliente',
  }), null);
});

test('blocks a row without a tenant id', () => {
  assert.match(validateControleOrdem({
    ...emptyControleOrdem(''), protocolo: 'OS-0001',
  }) || '', /identificar a empresa/);
});

test('keeps the expected payment date in a manual row', () => {
  const row = { ...emptyControleOrdem('empresa-teste'), pagamento: '2026-11-05' };
  assert.equal(validateControleOrdem(row), null);
  assert.match(validateControleOrdem({ ...row, pagamento: 'próxima semana' }) || '', /data válida/);
});

test('entering an NF concludes the row and removing it clears the automatic status', () => {
  const row = { ...emptyControleOrdem('empresa-teste'), status: 'Emitir NF' as const };
  const completed = atualizarNFControleOrdem(row, 'NF-123');
  assert.equal(completed.status, 'Concluído');
  assert.equal(atualizarNFControleOrdem(completed, '').status, '');
});

test('dashboard counts existing records with an NF as concluded without changing them', () => {
  const legacy = { ...emptyControleOrdem('empresa-teste'), id: '1', nf: 'NF-456', status: 'Emitir NF' as const };
  const waiting = { ...emptyControleOrdem('empresa-teste'), id: '2', status: 'Aguardando PC' as const };
  assert.deepEqual(resumoStatusControleOrdens([legacy, waiting]), {
    'Concluído': 1,
    'Aguardando PC': 1,
  });
  assert.equal(legacy.status, 'Emitir NF');
});

test('detail categories match chart groups, including NF and custom tasks', () => {
  const row = emptyControleOrdem('empresa-teste');
  assert.equal(categoriaResumoControleOrdem({ ...row, status: 'Emitir NF', nf: 'NF-1' }), 'Concluído');
  assert.equal(categoriaResumoControleOrdem({ ...row, status: 'Outra tarefa', tarefaExtra: 'Ligar' }), 'Outra tarefa');
  assert.equal(categoriaResumoControleOrdem(row), 'Sem status');
});

test('report handles Brazilian values and generates an A4 PDF from supplied records', async () => {
  assert.equal(valorControleOrdem('R$ 1.210,50'), 1210.5);
  assert.equal(dataControleOrdem('2026-10-29'), '29/10/2026');
  const row = { ...emptyControleOrdem('empresa-teste'), id: '1', protocolo: 'OS-1', valor: '1.210,50' };
  const pdf = await gerarPDFDetalhesControleOrdens({
    empresa: 'Empresa de teste', status: 'Concluído', rows: [row], generatedAt: new Date('2026-10-29T12:00:00Z'),
  });
  assert.equal(pdf.type, 'application/pdf');
  assert.match(Buffer.from(await pdf.arrayBuffer()).subarray(0, 8).toString(), /^%PDF-/);
  assert.ok(pdf.size > 1000);
});

test('permite reabrir ou cancelar com NF sem manter o pagamento previsto no resumo', () => {
  const ordem = atualizarNFControleOrdem(emptyControleOrdem('empresa'), '17');
  for (const status of ['Emitir NF', 'Cancelado', 'Aguardando PC'] as const) {
    const editada = { ...ordem, status, statusManual: true, pagamento: '2027-01-15' };
    assert.equal(categoriaResumoControleOrdem(editada), status);
    assert.equal(editada.nf, '17');
    assert.deepEqual(pagamentosFuturosConcluidos([editada], '2026-12-28'), []);
    assert.equal(categoriaResumoControleOrdem(atualizarNFControleOrdem(editada, '18')), 'Concluído');
  }
});
