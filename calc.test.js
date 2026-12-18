// Rode com: node calc.test.js
const assert = require('node:assert/strict');
const C = require('./calc.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok  -', name); }
  catch (e) { console.error('FAIL -', name, '\n', e.message); process.exitCode = 1; }
}
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b} (eps ${eps})`);

// ---------- Datas e feriados ----------
test('Data de migração usa o snapshot mais recente e limita datas futuras', () => {
  assert.equal(C.legacyMigrationCutoffDate('2026-12-01', '2026-12-15', '2026-12-18'), '2026-12-15');
  assert.equal(C.legacyMigrationCutoffDate('2026-12-20', '2026-12-15', '2026-12-18'), '2026-12-18');
  assert.equal(C.legacyMigrationCutoffDate(null, null, '2026-12-18'), '2026-12-17');
  assert.throws(() => C.legacyMigrationCutoffDate(null, null, '2026-02-30'), /Data atual inválida/);
});

test('Páscoa 2026 = 5/abr e 2027 = 28/mar', () => {
  assert.equal(C.easterSunday(2026), '2026-04-05');
  assert.equal(C.easterSunday(2027), '2027-03-28');
});

test('Feriados móveis de 2026', () => {
  const h = C.holidaysOf(2026);
  assert.ok(h.has('2026-02-16') && h.has('2026-02-17')); // Carnaval
  assert.ok(h.has('2026-04-03'));                         // Sexta-feira Santa
  assert.ok(h.has('2026-06-04'));                         // Corpus Christi
});

test('Dia útil: fins de semana e feriados', () => {
  assert.equal(C.isBusinessDay('2026-12-15'), true);  // terça
  assert.equal(C.isBusinessDay('2026-12-19'), false); // sábado
  assert.equal(C.isBusinessDay('2026-12-25'), false); // Natal
  assert.equal(C.isBusinessDay('2026-11-20'), false); // Consciência Negra (2024+)
  assert.equal(C.isBusinessDay('2023-11-20'), true);  // antes de virar feriado nacional
});

test('Contagem de dias úteis pendentes', () => {
  assert.deepEqual(C.pendingBusinessDays('2026-12-10', '2026-12-15'), ['2026-12-11', '2026-12-14']);
  assert.deepEqual(C.pendingBusinessDays('2026-12-23', '2026-12-28'), ['2026-12-24']);
  assert.deepEqual(C.pendingBusinessDays('2026-12-14', '2026-12-15'), []);
  assert.deepEqual(C.pendingBusinessDays('2026-12-15', '2026-12-15'), []);
  assert.deepEqual(C.pendingBusinessDays('2026-12-20', '2026-12-10'), []); // última data no futuro
});

test('Próximo dia útil pula feriado e fim de semana', () => {
  assert.equal(C.nextBusinessDay('2026-12-24'), '2026-12-28');
  assert.equal(C.nextBusinessDay('2026-04-02'), '2026-04-06'); // quinta -> pula sexta santa
});

test('addDaysISO atravessa mês/ano', () => {
  assert.equal(C.addDaysISO('2026-12-31', 1), '2027-01-01');
  assert.equal(C.addDaysISO('2026-03-01', -1), '2026-02-28');
});

// ---------- Rendimento ----------
test('100% do CDI bruto', () => {
  const r = C.assetDailyGainAndRates({ balance: 1000, rateType: 'cdi', rateValue: 100, irRate: 0.175 }, 14.65, false);
  near(r.dailyGain, 1000 * (Math.pow(1.1465, 1 / 252) - 1));
});

test('Rendimento diário permanece bruto; IR não é descontado diariamente', () => {
  const asset = { balance: 1000, rateType: 'cdi', rateValue: 100, irRate: 0.2 };
  const gross = C.assetDailyGainAndRates(asset, 14.65).dailyGain;
  const legacyNetFlag = C.assetDailyGainAndRates(asset, 14.65, true).dailyGain;
  near(legacyNetFlag, gross);
});

test('Teto: até o teto a 121%, excedente a 100%', () => {
  const cdiD = Math.pow(1.1465, 1 / 252) - 1;
  const r = C.assetDailyGainAndRates(
    { balance: 12000, rateType: 'cdi', rateValue: 121, capAmount: 10000, excessRateValue: 100, irRate: 0 }, 14.65, false);
  near(r.dailyGain, 10000 * cdiD * 1.21 + 2000 * cdiD);
});

test('Taxa fixa anual (252 d.u.)', () => {
  const r = C.assetDailyGainAndRates({ balance: 1000, rateType: 'fixed_annual', rateValue: 4.5, irRate: 0 }, 14.65, true);
  near(r.dailyGain, 1000 * (Math.pow(1.045, 1 / 252) - 1));
});

test('252 dias úteis compostos ≈ CDI anual', () => {
  const assets = [{ balance: 100000, rateType: 'cdi', rateValue: 100, irRate: 0, excessRateValue: 100 }];
  C.accrueBusinessDays(assets, 252, 14.65, false);
  assert.ok(Math.abs(assets[0].balance - 114650) < 1, `saldo ${assets[0].balance}`);
});

test('Ativo com saldo zero não rende', () => {
  const assets = [{ balance: 0, rateType: 'cdi', rateValue: 100, irRate: 0 }];
  assert.equal(C.accrueBusinessDays(assets, 10, 14.65, true), 0);
});

// ---------- Tendência de aportes ----------
const D = (date, amount, type = 'deposit') => ({ date, amount, type });

test('Aporte único NÃO vira "todo mês" (bug anterior)', () => {
  const t = C.contributionTrend([D('2026-12-10', 8000)], 0, '2026-12-15');
  assert.equal(t.avgMonthlyDeposit, 0);
  assert.equal(t.source, 'short');
  assert.equal(t.totalDeposits, 8000);
  assert.equal(t.depositCount, 1);
});

test('Histórico curto usa o plano mensal', () => {
  const t = C.contributionTrend([D('2026-12-10', 8000)], 500, '2026-12-15');
  assert.equal(t.avgMonthlyDeposit, 500);
  assert.equal(t.source, 'plan');
});

test('Sem lançamentos usa plano, senão zero', () => {
  assert.equal(C.contributionTrend([], 300, '2026-12-15').avgMonthlyDeposit, 300);
  assert.equal(C.contributionTrend([], 0, '2026-12-15').avgMonthlyDeposit, 0);
});

test('3 meses de aportes → média mensal', () => {
  const t = C.contributionTrend([D('2026-10-05', 1000), D('2026-11-05', 1000), D('2026-12-05', 1000)], 0, '2026-12-15');
  near(t.avgMonthlyDeposit, 1000);
  assert.equal(t.monthsCovered, 3);
  assert.equal(t.source, 'history');
});

test('Mediana de aportes evita projeção inflada por resgate e reaporte pontual', () => {
  const txs = [
    D('2026-06-10', 100000),
    D('2026-06-11', 450000, 'withdraw'),
    D('2026-07-10', 500000)
  ];
  const t = C.contributionTrend(txs, 0, '2026-12-15');
  assert.equal(t.monthsCovered, 6);
  assert.ok(t.avgMonthlyNet > 0);
  assert.equal(t.medianMonthlyNet, 0);
});

test('Aportes e ajustes marcados como contábeis ficam fora da projeção V1', () => {
  const txs = [
    { type: 'deposit', amount: 90000, date: '2026-07-02', excludeFromContribution: true },
    { type: 'deposit', amount: 10000, date: '2026-08-05' }
  ];
  const result = C.contributionTrend(txs, 0, '2026-08-31');
  assert.equal(result.totalDeposits, 10000);
  assert.equal(result.monthsCovered, 1);
  assert.equal(result.source, 'short');
});

test('Janela de 6 meses ignora aporte antigo', () => {
  const t = C.contributionTrend([D('2026-01-10', 6000), D('2026-12-05', 500)], 0, '2026-12-15');
  assert.equal(t.monthsCovered, 6);
  near(t.avgMonthlyDeposit, 500 / 6);
  assert.equal(t.totalDeposits, 6500); // total histórico continua completo (Raio-X)
});

test('Resgates entram na média do mesmo período', () => {
  const t = C.contributionTrend(
    [D('2026-11-05', 1000), D('2026-12-05', 1000), D('2026-12-07', 300, 'withdraw')], 0, '2026-12-15');
  near(t.avgMonthlyDeposit, 1000);
  near(t.avgMonthlyWithdraw, 150);
  assert.equal(t.totalWithdraws, 300);
});

test('Lançamento sem data é tratado como do mês atual', () => {
  const t = C.contributionTrend([{ type: 'deposit', amount: 100 }], 0, '2026-12-15');
  assert.equal(t.totalDeposits, 100);
});


// =====================================================================
// MOTOR V2 (números sintéticos: este arquivo vai para um repositório público)
// =====================================================================
const dep = (id, assetId, date, amountCents) => ({ id, assetId, date, type: 'deposit', amountCents });
const wdr = (id, assetId, date, amountCents) => ({ id, assetId, date, type: 'withdraw', amountCents });
const yld = (id, assetId, date, amountCents, extra) => ({ id, assetId, date, type: 'yield', amountCents, ...(extra || {}) });

test('v2: centavos inteiros', () => {
  assert.equal(C.toCents(1654.61), 165461);
  assert.equal(C.toCents(0.1 + 0.2), 30);
  assert.equal(C.fromCents(165461), 1654.61);
});

test('v2: tabela de IOF (dia 1 = 96%, dia 11 = 63%, dia 29 = 3%, dia 30 = 0)', () => {
  assert.equal(C.iofPct(1), 96);
  assert.equal(C.iofPct(11), 63);
  assert.equal(C.iofPct(29), 3);
  assert.equal(C.iofPct(30), 0);
  assert.equal(C.iofPct(400), 0);
});

test('v2: faixas de IR nas fronteiras 180/181, 360/361, 720/721', () => {
  assert.deepEqual([180, 181, 360, 361, 720, 721].map(C.irPerMille), [225, 200, 200, 175, 175, 150]);
});

test('v2: imposto arredonda para baixo', () => {
  // dia 97: só IR de 22,5%. 1861 * 0,225 = 418,725 -> 418
  assert.deepEqual(C.taxOnGain(1861, 97, 'regressive'), { iofCents: 0, irCents: 418, taxCents: 418 });
  // dia 11: IOF 63% = 504; base 296; IR 22,5% = 66,6 -> 66
  assert.deepEqual(C.taxOnGain(800, 11, 'regressive'), { iofCents: 504, irCents: 66, taxCents: 570 });
});

test('v2: isento, saldo já líquido e ganho zero não pagam imposto', () => {
  const zero = { iofCents: 0, irCents: 0, taxCents: 0 };
  assert.deepEqual(C.taxOnGain(5000, 10, 'exempt'), zero);
  assert.deepEqual(C.taxOnGain(5000, 10, 'net_reported'), zero);
  assert.deepEqual(C.taxOnGain(0, 10, 'regressive'), zero);
  assert.deepEqual(C.taxOnGain(-50, 10, 'regressive'), zero);
});

test('v2: rateio proporcional soma exatamente o total', () => {
  assert.deepEqual(C.allocateProRata(100, [1, 1, 1]), [34, 33, 33]);
  assert.equal(C.allocateProRata(1001, [3, 5, 7]).reduce((s, x) => s + x, 0), 1001);
  assert.deepEqual(C.allocateProRata(0, [5, 5]), [0, 0]);
});

test('v2: rendimento é rateado pelo saldo de cada lote', () => {
  const ev = [dep('a', 'x', '2026-01-05', 100000), dep('b', 'x', '2026-01-06', 300000), yld('y1', 'x', '2026-01-07', 400)];
  const lots = C.replay(ev, {}).assets.x.lots;
  assert.equal(lots[0].grossCents, 100100);
  assert.equal(lots[1].grossCents, 300300);
});

test('v2: aporte do dia não rende no próprio dia', () => {
  const ev = [dep('a', 'x', '2026-01-05', 100000), dep('b', 'x', '2026-01-07', 100000), yld('y1', 'x', '2026-01-07', 10)];
  const lots = C.replay(ev, {}).assets.x.lots;
  assert.equal(lots[0].grossCents, 100010); // lote antigo leva o rendimento
  assert.equal(lots[1].grossCents, 100000); // aporte do dia fica de fora
});

test('v2: resgate consome o lote mais antigo primeiro (PEPS) e calcula imposto por lote', () => {
  const ev = [
    dep('a', 'x', '2026-01-02', 100000), dep('b', 'x', '2026-02-02', 50000),
    yld('y1', 'x', '2026-02-10', 3000, { lotId: 'a' }),
    wdr('w1', 'x', '2026-04-12', 120000)
  ];
  const st = C.replay(ev, {});
  const r = st.assets.x.redemptions[0];
  assert.equal(r.slices.length, 2);
  assert.equal(r.slices[0].lotId, 'a');
  assert.equal(r.slices[0].grossCents, 103000);
  assert.equal(r.slices[0].gainCents, 3000);
  assert.equal(r.slices[0].days, 100);
  assert.equal(r.slices[0].irCents, 675); // 3000 * 22,5%
  assert.equal(r.slices[1].lotId, 'b');
  assert.equal(r.slices[1].grossCents, 17000);
  assert.equal(r.taxCents, 675);
  assert.equal(r.netCents, 120000 - 675);
  assert.equal(st.assets.x.lots.length, 1);
  assert.equal(st.assets.x.lots[0].grossCents, 33000);
});

test('v2: resgate parcial leva ganho proporcional', () => {
  const ev = [dep('a', 'x', '2026-01-02', 100000), yld('y1', 'x', '2026-01-20', 10000), wdr('w1', 'x', '2026-02-20', 55000)];
  const s = C.replay(ev, {}).assets.x.redemptions[0].slices[0];
  assert.equal(s.principalCents, 50000);
  assert.equal(s.gainCents, 5000);
});

test('v2: resgate maior que o saldo é recusado', () => {
  assert.throws(() => C.replay([dep('a', 'x', '2026-01-02', 1000), wdr('w', 'x', '2026-01-03', 1001)], {}), /maior que o saldo/);
});

test('v2: IOF entra quando o resgate é antes de 30 dias', () => {
  const ev = [dep('a', 'x', '2026-12-04', 220000), yld('y', 'x', '2026-12-15', 800, { lotId: 'a' }), wdr('w', 'x', '2026-12-15', 220800)];
  const r = C.replay(ev, {}).assets.x.redemptions[0];
  assert.equal(r.iofCents, 504);
  assert.equal(r.irCents, 66);
  assert.equal(r.netCents, 220800 - 570);
});

test('v2: valuation por lote e ativo isento', () => {
  const ev = [
    dep('a', 'cdb', '2026-09-01', 100000), yld('y1', 'cdb', '2026-12-01', 3000, { lotId: 'a' }),
    dep('f', 'fgts', '2026-01-02', 200000), yld('y2', 'fgts', '2026-12-01', 9000, { lotId: 'f' })
  ];
  const cfg = { cdb: { taxMode: 'regressive' }, fgts: { taxMode: 'exempt' } };
  const v = C.valuation(C.replay(ev, cfg), cfg, '2026-12-15');
  assert.equal(v.assets.cdb.lots[0].days, 105);
  assert.equal(v.assets.cdb.taxCents, 675);
  assert.equal(v.assets.cdb.netCents, 103000 - 675);
  assert.equal(v.assets.fgts.taxCents, 0);
  assert.equal(v.assets.fgts.netCents, 209000);
  assert.equal(v.netCents, v.grossCents - v.taxCents);
});

test('v2: o livro original nunca é alterado e ids duplicados são recusados', () => {
  const ev = Object.freeze([Object.freeze(dep('a', 'x', '2026-01-02', 1000))]);
  const novo = C.appendEvent(ev, dep('b', 'x', '2026-01-03', 500));
  assert.equal(ev.length, 1);
  assert.equal(novo.length, 2);
  assert.throws(() => C.appendEvent(novo, dep('b', 'x', '2026-01-04', 1)), /duplicado/);
  assert.throws(() => C.appendEvent(ev, { id: 'z', assetId: 'x', date: '2026-01-05', type: 'deposit', amountCents: 10.5 }), /centavos/);
});

test('v2: accrueLedger gera um evento por dia útil pendente, com a taxa do dia', () => {
  const base = [dep('a', 'x', '2026-12-01', 10000000)];
  const cfg = { x: { rateType: 'cdi', rateValue: 100, taxMode: 'regressive' } };
  const out = C.accrueLedger(base, cfg, { untilISO: '2026-12-08', cdiAnnualPct: 14.65 });
  const ys = out.filter(e => e.type === 'yield');
  assert.deepEqual(ys.map(e => e.date), ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-07']);
  assert.equal(ys[0].rate.cdiAnnualPct, 14.65);
  assert.equal(base.length, 1); // original intacto
  const gross = C.replay(out, cfg).assets.x.grossCents;
  assert.equal(gross, 10000000 + ys.reduce((s, e) => s + e.amountCents, 0));
});

test('v2: accrueLedger é idempotente e não recalcula o passado com o CDI de hoje', () => {
  const cfg = { x: { rateType: 'cdi', rateValue: 100 } };
  const base = [dep('a', 'x', '2026-12-01', 10000000)];
  const e1 = C.accrueLedger(base, cfg, { untilISO: '2026-12-04', cdiAnnualPct: 10 });
  const e1again = C.accrueLedger(e1, cfg, { untilISO: '2026-12-04', cdiAnnualPct: 10 });
  assert.equal(e1again.length, e1.length);
  const e2 = C.accrueLedger(e1, cfg, { untilISO: '2026-12-09', cdiAnnualPct: 14 });
  assert.deepEqual(e2.slice(0, e1.length), e1); // eventos antigos idênticos
  const novos = e2.slice(e1.length);
  assert.ok(novos.length > 0 && novos.every(e => e.rate.cdiAnnualPct === 14));
});

test('v2: accrueLedger respeita o teto do ativo (121% até o teto, 100% no excedente)', () => {
  const cfg = { p: { rateType: 'cdi', rateValue: 121, capAmount: 10000, excessRateValue: 100 } };
  const base = [dep('a', 'p', '2026-12-01', 1200000)];
  const out = C.accrueLedger(base, cfg, { untilISO: '2026-12-03', cdiAnnualPct: 14.65 });
  const cdiD = Math.pow(1.1465, 1 / 252) - 1;
  const esperado = Math.round((10000 * cdiD * 1.21 + 2000 * cdiD) * 100);
  assert.equal(out.filter(e => e.type === 'yield')[0].amountCents, esperado);
});

const mes = (y, m, tipo, valor) => ({ id: `${tipo}-${y}-${m}-${valor}`, assetId: 'x', date: `${y}-${String(m).padStart(2, '0')}-10`, type: tipo, amountCents: valor });

test('v2: aporte líquido — resgate grande seguido de reaporte não infla a média', () => {
  const ev = [
    mes(2026, 6, 'deposit', 100000), mes(2026, 6, 'withdraw', 450000), // junho: -3.500
    mes(2026, 7, 'deposit', 500000)                                    // julho: +5.000 (reaporte do mesmo dinheiro)
  ];
  const t = C.monthlyNetContribution(ev, '2026-12-15');
  assert.equal(t.monthlyNetCents, 0);
  assert.ok(t.meanCents > 0 && t.medianCents === 0);
  assert.equal(t.monthlyNetCents, 0);
});

test('v2: aporte líquido — rotina estável vira a própria média', () => {
  const ev = [mes(2026, 9, 'deposit', 100000), mes(2026, 10, 'deposit', 100000), mes(2026, 11, 'deposit', 100000), mes(2026, 12, 'deposit', 100000)];
  const t = C.monthlyNetContribution(ev, '2026-12-15');
  assert.equal(t.monthlyNetCents, 100000);
  assert.equal(t.source, 'history');
});

test('v2: aporte líquido — nunca projeta valor negativo', () => {
  const ev = [mes(2026, 10, 'deposit', 100000), mes(2026, 11, 'withdraw', 90000), mes(2026, 12, 'withdraw', 90000)];
  assert.equal(C.monthlyNetContribution(ev, '2026-12-15').monthlyNetCents, 0);
});

test('v2: aporte líquido — histórico curto e sem aportes', () => {
  assert.equal(C.monthlyNetContribution([mes(2026, 12, 'deposit', 800000)], '2026-12-15').source, 'short');
  assert.equal(C.monthlyNetContribution([mes(2026, 12, 'deposit', 800000)], '2026-12-15').monthlyNetCents, 0);
  assert.equal(C.monthlyNetContribution([], '2026-12-15').source, 'none');
  assert.equal(C.monthlyNetContribution([], '2026-12-15').medianCents, 0);
});

test('v2: prazo da meta — só rendimento', () => {
  const r = C.estimateGoalETA({ balanceCents: 100000, goalCents: 101000, monthlyNetCents: 0, effectiveDailyRate: 0.001, todayISO: '2026-12-15' });
  assert.equal(r.reached, true);
  assert.ok(r.businessDays >= 9 && r.businessDays <= 11, `dias úteis: ${r.businessDays}`);
  assert.equal(C.isBusinessDay(r.dateISO), true);
});

test('v2: prazo da meta — aportes mensais entram no 1º dia útil dos meses seguintes', () => {
  const r = C.estimateGoalETA({ balanceCents: 0, goalCents: 300000, monthlyNetCents: 100000, effectiveDailyRate: 0, todayISO: '2026-12-15' });
  assert.equal(r.dateISO, '2027-03-01'); // jan/04 (2/jan é sábado), fev/01 e mar/01
});

test('v2: prazo da meta — já atingida e inalcançável', () => {
  assert.equal(C.estimateGoalETA({ balanceCents: 5, goalCents: 5, todayISO: '2026-12-15' }).businessDays, 0);
  assert.equal(C.estimateGoalETA({ balanceCents: 1, goalCents: 5, monthlyNetCents: 0, effectiveDailyRate: 0, todayISO: '2026-12-15' }).reached, false);
});

test('v2: lote de abertura não inventa ganho', () => {
  const ev = C.openingEvent('x', 123456, '2026-12-16');
  assert.equal(ev.kind, 'opening');
  const lot = C.replay([ev], {}).assets.x.lots[0];
  assert.equal(lot.principalCents, lot.grossCents);
  assert.equal(C.valuation(C.replay([ev], {}), {}, '2026-12-20').taxCents, 0);
});


test('v2: ordem dos movimentos no mesmo dia respeita createdAt', () => {
  const cfg = { x: { taxMode: 'exempt' } };
  const ev = [
    dep('opening', 'x', '2026-12-01', 1000),
    { id: 'w-before', assetId: 'x', date: '2026-12-02', type: 'withdraw', amountCents: 1200, createdAt: 1000 },
    { id: 'd-after', assetId: 'x', date: '2026-12-02', type: 'deposit', amountCents: 500, createdAt: 2000 }
  ];
  assert.throws(() => C.replay(ev, cfg), /maior que o saldo/);
});

test('V2: saldo de abertura e ajustes contábeis não contam como aportes recorrentes', () => {
  const events = [
    { ...dep('opening', 'x', '2026-06-01', 500000), kind: 'opening', source: 'migration' },
    { ...dep('adjust', 'x', '2026-07-02', 25000), excludeFromContribution: true },
    dep('real-deposit', 'x', '2026-08-05', 10000),
    wdr('real-withdraw', 'x', '2026-08-20', 2000)
  ];
  const trend = C.monthlyNetContribution(events, '2026-08-31', { windowMonths: 3, minMonths: 2 });
  assert.equal(trend.monthsCovered, 1);
  assert.equal(trend.source, 'short');
  assert.equal(trend.monthlyNetCents, 0);
});

test('v2: estorno imutável remove o evento original e recalcula o livro', () => {
  const base = [
    dep('base', 'x', '2026-01-02', 100000),
    yld('yield-manual', 'x', '2026-01-05', 10000),
    dep('aporte-extra', 'x', '2026-01-06', 50000),
    { id: 'reversal-1', assetId: 'x', date: '2026-01-10', type: 'reversal', amountCents: 0, reversesEventId: 'aporte-extra' }
  ];
  const state = C.replay(base, {});
  assert.equal(state.assets.x.grossCents, 110000);
  assert.equal(base.length, 4);
  assert.throws(() => C.replay([...base, { ...base[3], id: 'reversal-2' }], {}), /já foi estornado/);
});

test('v2: aporte retroativo recompõe juros e preserva taxa histórica por dia', () => {
  const cfg = { x: { rateType: 'cdi', rateValue: 100, taxMode: 'regressive' } };
  const initial = [dep('open', 'x', '2026-12-01', 10000000)];
  const first = C.accrueLedger(initial, cfg, { untilISO: '2026-12-08', cdiAnnualPct: 10 });
  const withBackdatedDeposit = [...first, dep('backdated', 'x', '2026-12-03', 5000000)];
  const rebuilt = C.accrueLedger(withBackdatedDeposit, cfg, { untilISO: '2026-12-08', cdiAnnualPct: 15 });
  const generated = rebuilt.filter(e => e.type === 'yield' && e.source === 'accrual');
  assert.ok(generated.length > 0);
  assert.ok(generated.filter(e => e.date <= '2026-12-07').every(e => e.rate.cdiAnnualPct === 10));
  const beforeDeposit = generated.filter(e => e.date < '2026-12-03');
  assert.equal(beforeDeposit.length, 1);
  const dayAfterDeposit = generated.find(e => e.date === '2026-12-04');
  assert.ok(dayAfterDeposit.amountCents > 0);
});

test('v2: tratamento tributário fica vinculado ao lote de origem', () => {
  const ev = [
    { ...dep('exempt-lot', 'x', '2026-01-02', 100000), taxMode: 'exempt' },
    yld('gain', 'x', '2026-05-02', 10000),
    wdr('redeem', 'x', '2026-06-02', 110000)
  ];
  const result = C.replay(ev, { x: { taxMode: 'regressive' } }).assets.x.redemptions[0];
  assert.equal(result.taxCents, 0);
});

test('v2: estorno não pode apontar para rendimento automático nem anteceder o evento', () => {
  const events = [
    dep('opening', 'x', '2026-01-02', 100000),
    { id: 'yield-auto', assetId: 'x', date: '2026-01-05', type: 'yield', amountCents: 100, source: 'accrual' },
    { id: 'bad-reversal', assetId: 'x', date: '2026-01-04', type: 'reversal', amountCents: 0, reversesEventId: 'yield-auto' }
  ];
  assert.throws(() => C.replay(events, {}), /incompatível/);
});

test('v2: movimento que referencia evento de outro ativo não pode estornar', () => {
  const ev = [
    dep('a', 'x', '2026-01-02', 1000),
    { id: 'bad-reversal', assetId: 'y', date: '2026-01-03', type: 'reversal', amountCents: 0, reversesEventId: 'a' }
  ];
  assert.throws(() => C.replay(ev, {}), /inexistente, incompatível ou posterior à sua data/);
});

console.log(`\n${passed} testes passaram.`);
