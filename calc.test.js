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

test('Líquido aplica (1 - IR)', () => {
  const g = C.assetDailyGainAndRates({ balance: 1000, rateType: 'cdi', rateValue: 100, irRate: 0.2 }, 14.65, false).dailyGain;
  const n = C.assetDailyGainAndRates({ balance: 1000, rateType: 'cdi', rateValue: 100, irRate: 0.2 }, 14.65, true).dailyGain;
  near(n, g * 0.8);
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

console.log(`\n${passed} testes passaram.`);
