/*
 * calc.js — cálculos puros do Patrimônio (sem DOM, sem Firebase).
 * Carrega no navegador como window.PatrimonioCalc e no Node via require().
 * Testes: node calc.test.js
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PatrimonioCalc = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const pad = (n) => String(n).padStart(2, '0');
  const round2 = (n) => Number(Number(n).toFixed(2));

  // ---------- Datas (sempre strings 'YYYY-MM-DD', sem fuso) ----------
  function parseISO(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3];
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return { y, m: mo, d };
  }

  function toISO(dt) {
    return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  }

  function addDaysISO(iso, n) {
    const p = parseISO(iso);
    if (!p) return null;
    const dt = new Date(Date.UTC(p.y, p.m - 1, p.d + n));
    return toISO(dt);
  }

  // ---------- Feriados nacionais (calendário ANBIMA) ----------
  function easterSunday(year) {
    // Algoritmo de Meeus/Jones/Butcher (calendário gregoriano)
    const a = year % 19;
    const b = Math.floor(year / 100);
    const c = year % 100;
    const d = Math.floor(b / 4);
    const e = b % 4;
    const f = Math.floor((b + 8) / 25);
    const g = Math.floor((b - f + 1) / 3);
    const h = (19 * a + b - d - g + 15) % 30;
    const i = Math.floor(c / 4);
    const k = c % 4;
    const l = (32 + 2 * e + 2 * i - h - k) % 7;
    const m = Math.floor((a + 11 * h + 22 * l) / 451);
    const month = Math.floor((h + l - 7 * m + 114) / 31);
    const day = ((h + l - 7 * m + 114) % 31) + 1;
    return `${year}-${pad(month)}-${pad(day)}`;
  }

  const holidayCache = {};
  function holidaysOf(year) {
    if (holidayCache[year]) return holidayCache[year];
    const set = new Set([
      `${year}-01-01`, // Confraternização Universal
      `${year}-04-21`, // Tiradentes
      `${year}-05-01`, // Dia do Trabalho
      `${year}-09-07`, // Independência
      `${year}-10-12`, // N. S. Aparecida
      `${year}-11-02`, // Finados
      `${year}-11-15`, // Proclamação da República
      `${year}-12-25`  // Natal
    ]);
    if (year >= 2024) set.add(`${year}-11-20`); // Consciência Negra (nacional desde 2024)
    const easter = easterSunday(year);
    set.add(addDaysISO(easter, -48)); // Segunda de Carnaval
    set.add(addDaysISO(easter, -47)); // Terça de Carnaval
    set.add(addDaysISO(easter, -2));  // Sexta-feira Santa
    set.add(addDaysISO(easter, 60));  // Corpus Christi
    holidayCache[year] = set;
    return set;
  }

  function isBusinessDay(iso) {
    const p = parseISO(iso);
    if (!p) return false;
    const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    if (dow === 0 || dow === 6) return false;
    return !holidaysOf(p.y).has(iso);
  }

  // Dias úteis D com lastISO < D < untilISO (rendimento de um dia só é creditado depois que ele passa).
  function pendingBusinessDays(lastISO, untilISO, maxDays) {
    const out = [];
    if (!parseISO(lastISO) || !parseISO(untilISO)) return out;
    const limit = maxDays || 3700;
    let cur = addDaysISO(lastISO, 1);
    let guard = 0;
    while (cur && cur < untilISO && guard++ < limit) {
      if (isBusinessDay(cur)) out.push(cur);
      cur = addDaysISO(cur, 1);
    }
    return out;
  }

  function nextBusinessDay(iso) {
    let cur = addDaysISO(iso, 1);
    let guard = 0;
    while (cur && !isBusinessDay(cur) && guard++ < 15) cur = addDaysISO(cur, 1);
    return cur;
  }

  // ---------- Rendimento ----------
  function assetDailyGainAndRates(asset, cdiAnnual, netMode) {
    const bal = asset.balance || 0;
    const netFactor = netMode ? (1 - (asset.irRate || 0)) : 1;

    if (asset.rateType === 'fixed_annual') {
      const grossDaily = Math.pow(1 + ((asset.rateValue || 0) / 100), 1 / 252) - 1;
      const daily = grossDaily * netFactor;
      return {
        dailyGain: bal * daily,
        effectiveDailyRate: daily,
        monthlyRate: Math.pow(1 + daily, 21) - 1,
        annualRate: Math.pow(1 + daily, 252) - 1
      };
    }

    const cdiDaily = Math.pow(1 + (cdiAnnual / 100), 1 / 252) - 1;
    const primaryDaily = cdiDaily * ((asset.rateValue || 0) / 100) * netFactor;
    const excessRatePct = asset.excessRateValue > 0 ? asset.excessRateValue : 100;
    const excessDaily = cdiDaily * (excessRatePct / 100) * netFactor;

    let dailyGain;
    if (asset.capAmount && asset.capAmount > 0 && bal > asset.capAmount) {
      dailyGain = (asset.capAmount * primaryDaily) + ((bal - asset.capAmount) * excessDaily);
    } else {
      dailyGain = bal * primaryDaily;
    }

    const effectiveDailyRate = bal > 0 ? (dailyGain / bal) : primaryDaily;
    return {
      dailyGain,
      effectiveDailyRate,
      monthlyRate: Math.pow(1 + effectiveDailyRate, 21) - 1,
      annualRate: Math.pow(1 + effectiveDailyRate, 252) - 1
    };
  }

  // Aplica N dias úteis (capitalização composta diária). Altera asset.balance. Retorna o rendimento total creditado.
  function accrueBusinessDays(assets, numDays, cdiAnnual, netMode) {
    let total = 0;
    for (let i = 0; i < numDays; i++) {
      for (const a of assets) {
        const before = a.balance || 0;
        const gain = assetDailyGainAndRates(a, cdiAnnual, netMode).dailyGain;
        a.balance = round2(before + gain);
        total += a.balance - before;
      }
    }
    return round2(total);
  }

  // ---------- Tendência de aportes ----------
  // Média mensal dos últimos até 6 meses de calendário (mês atual incluso).
  // Com menos de 2 meses de histórico a média é enganosa (um aporte único vira "todo mês"),
  // então usamos o plano mensal; sem plano, a tendência fica em zero.
  const WINDOW_MONTHS = 6;

  function monthIndex(iso) {
    const p = parseISO(iso);
    return p ? p.y * 12 + (p.m - 1) : null;
  }

  function contributionTrend(transactions, planSum, todayISO) {
    const txs = Array.isArray(transactions) ? transactions : [];
    const curMi = monthIndex(todayISO);
    const norm = (t) => ({
      amount: Number(t.amount) || 0,
      mi: monthIndex(t.date) ?? curMi
    });

    const deposits = txs.filter(t => t.type === 'deposit' && Number(t.amount) > 0).map(norm);
    const withdraws = txs.filter(t => t.type === 'withdraw' && Number(t.amount) > 0).map(norm);

    const totalDeposits = deposits.reduce((s, t) => s + t.amount, 0);
    const totalWithdraws = withdraws.reduce((s, t) => s + t.amount, 0);
    const maxDeposit = deposits.reduce((m, t) => Math.max(m, t.amount), 0);
    const base = {
      totalDeposits, totalWithdraws, maxDeposit,
      depositCount: deposits.length,
      monthsCovered: 0,
      avgMonthlyDeposit: 0,
      avgMonthlyWithdraw: 0,
      source: 'none'
    };

    if (deposits.length === 0) {
      return planSum > 0 ? { ...base, avgMonthlyDeposit: planSum, source: 'plan' } : base;
    }

    const firstMi = Math.min(...deposits.map(t => t.mi));
    const monthsCovered = Math.max(1, Math.min(WINDOW_MONTHS, curMi - firstMi + 1));
    base.monthsCovered = monthsCovered;

    if (monthsCovered < 2) {
      return planSum > 0 ? { ...base, avgMonthlyDeposit: planSum, source: 'plan' } : { ...base, source: 'short' };
    }

    const startMi = curMi - monthsCovered + 1;
    const inWindow = (t) => t.mi >= startMi && t.mi <= curMi;
    const depWindow = deposits.filter(inWindow).reduce((s, t) => s + t.amount, 0);
    const wdrWindow = withdraws.filter(inWindow).reduce((s, t) => s + t.amount, 0);

    return {
      ...base,
      avgMonthlyDeposit: depWindow / monthsCovered,
      avgMonthlyWithdraw: wdrWindow / monthsCovered,
      source: 'history'
    };
  }

  return {
    parseISO, addDaysISO, easterSunday, holidaysOf, isBusinessDay,
    pendingBusinessDays, nextBusinessDay,
    assetDailyGainAndRates, accrueBusinessDays,
    contributionTrend, round2
  };
});
