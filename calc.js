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
      `${year}-01-01`,
      `${year}-04-21`,
      `${year}-05-01`,
      `${year}-09-07`,
      `${year}-10-12`,
      `${year}-11-02`,
      `${year}-11-15`,
      `${year}-12-25`
    ]);
    if (year >= 2024) set.add(`${year}-11-20`);
    const easter = easterSunday(year);
    set.add(addDaysISO(easter, -48));
    set.add(addDaysISO(easter, -47));
    set.add(addDaysISO(easter, -2));
    set.add(addDaysISO(easter, 60));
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
  function normalizeRateType(rateType) {
    return (rateType === 'fixed_annual' || rateType === 'fixed') ? 'fixed_annual' : 'cdi';
  }

  function assetDailyGainAndRates(asset, cdiAnnual, netMode) {
    const bal = asset.balance || 0;
    const netFactor = netMode ? (1 - (asset.irRate || 0)) : 1;
    const rType = normalizeRateType(asset.rateType);

    if (rType === 'fixed_annual') {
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

  // ---------- Tendência de aportes (média líquida real sem inflação) ----------
  const WINDOW_MONTHS = 6;

  function monthIndex(iso) {
    const p = parseISO(iso);
    return p ? p.y * 12 + (p.m - 1) : null;
  }

  // Calcula a média mensal líquida (+aportes - resgates) na janela de até 6 meses (mês atual incluso).
  // Evita inflação de dois jeitos:
  // 1) Resgate + reaporte no mesmo período se compensam no saldo líquido mensal (piso 0).
  // 2) Com menos de 2 meses de histórico, não chuta hábito de aporte mensal; usa plano se houver.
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
      totalDeposits,
      totalWithdraws,
      maxDeposit,
      depositCount: deposits.length,
      monthsCovered: 0,
      avgMonthlyDeposit: 0,
      avgMonthlyWithdraw: 0,
      avgMonthlyNet: 0,
      source: 'none'
    };

    if (deposits.length === 0) {
      const pVal = planSum > 0 ? planSum : 0;
      return { ...base, avgMonthlyDeposit: pVal, avgMonthlyNet: pVal, source: planSum > 0 ? 'plan' : 'none' };
    }

    const firstMi = Math.min(...deposits.map(t => t.mi));
    const monthsCovered = Math.max(1, Math.min(WINDOW_MONTHS, curMi - firstMi + 1));
    base.monthsCovered = monthsCovered;

    if (monthsCovered < 2) {
      const pVal = planSum > 0 ? planSum : 0;
      return { ...base, avgMonthlyDeposit: pVal, avgMonthlyNet: pVal, source: planSum > 0 ? 'plan' : 'short' };
    }

    const startMi = curMi - monthsCovered + 1;
    const inWindow = (t) => t.mi >= startMi && t.mi <= curMi;
    const depWindow = deposits.filter(inWindow).reduce((s, t) => s + t.amount, 0);
    const wdrWindow = withdraws.filter(inWindow).reduce((s, t) => s + t.amount, 0);
    const netMonthly = Math.max(0, (depWindow - wdrWindow) / monthsCovered);

    return {
      ...base,
      avgMonthlyDeposit: depWindow / monthsCovered,
      avgMonthlyWithdraw: wdrWindow / monthsCovered,
      avgMonthlyNet: netMonthly,
      source: 'history'
    };
  }

  // =====================================================================
  // MOTOR V2 — centavos inteiros + livro de eventos append-only
  // =====================================================================
  const toCents = (reais) => Math.round(Number(reais) * 100);
  const fromCents = (cents) => cents / 100;

  const IOF_TABLE = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3, 0];
  function iofPct(days) {
    if (days >= 30) return 0;
    if (days <= 1) return 96;
    return IOF_TABLE[days - 1];
  }

  function irPerMille(days) {
    if (days <= 180) return 225;
    if (days <= 360) return 200;
    if (days <= 720) return 175;
    return 150;
  }

  function daysBetween(fromISO, toISO) {
    const a = parseISO(fromISO), b = parseISO(toISO);
    if (!a || !b) return 0;
    return Math.round((Date.UTC(b.y, b.m - 1, b.d) - Date.UTC(a.y, a.m - 1, a.d)) / 86400000);
  }

  function taxOnGain(gainCents, days, taxMode) {
    if (taxMode === 'exempt' || taxMode === 'net_reported' || gainCents <= 0) {
      return { iofCents: 0, irCents: 0, taxCents: 0 };
    }
    const iofCents = Math.floor(gainCents * iofPct(days) / 100);
    const irCents = Math.floor((gainCents - iofCents) * irPerMille(days) / 1000);
    return { iofCents, irCents, taxCents: iofCents + irCents };
  }

  function allocateProRata(totalCents, weights) {
    if (!weights.length) return [];
    const sign = totalCents < 0 ? -1 : 1;
    const total = Math.abs(totalCents);
    const sum = weights.reduce((s, w) => s + w, 0);
    if (sum <= 0) {
      const out = weights.map(() => 0);
      out[0] = totalCents;
      return out;
    }
    const raw = weights.map(w => total * w / sum);
    const out = raw.map(Math.floor);
    let rest = total - out.reduce((s, x) => s + x, 0);
    const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((x, y) => (y.f - x.f) || (x.i - y.i));
    for (let k = 0; rest > 0 && k < order.length; k++, rest--) out[order[k].i]++;
    return out.map(v => v * sign);
  }

  const EVENT_TYPES = ['deposit', 'withdraw', 'yield'];

  function validateEvent(ev) {
    if (!ev || typeof ev !== 'object') throw new Error('Evento inválido');
    if (!EVENT_TYPES.includes(ev.type)) throw new Error(`Tipo de evento inválido: ${ev.type}`);
    if (!ev.id || !ev.assetId) throw new Error('Evento sem id ou assetId');
    if (!parseISO(ev.date)) throw new Error(`Data inválida no evento ${ev.id}`);
    if (!Number.isInteger(ev.amountCents) || ev.amountCents < 0) throw new Error(`Valor em centavos inválido no evento ${ev.id}`);
    return ev;
  }

  function appendEvent(events, ev) {
    validateEvent(ev);
    if (events.some(e => e.id === ev.id)) throw new Error(`Evento duplicado: ${ev.id}`);
    return events.concat([ev]);
  }

  function applyEvent(state, ev, cfgOf) {
    const a = state.assets[ev.assetId] || (state.assets[ev.assetId] = { lots: [], grossCents: 0, redemptions: [] });
    const cfg = cfgOf(ev.assetId);

    if (ev.type === 'deposit') {
      a.lots.push({ id: ev.id, date: ev.date, principalCents: ev.amountCents, grossCents: ev.amountCents });
    } else if (ev.type === 'yield') {
      if (ev.lotId) {
        const lot = a.lots.find(l => l.id === ev.lotId);
        if (!lot) throw new Error(`Lote ${ev.lotId} não existe para o rendimento ${ev.id}`);
        lot.grossCents += ev.amountCents;
      } else {
        const live = a.lots.filter(l => l.grossCents > 0);
        if (!live.length && ev.amountCents > 0) throw new Error(`Rendimento ${ev.id} sem saldo no ativo ${ev.assetId}`);
        const parts = allocateProRata(ev.amountCents, live.map(l => l.grossCents));
        live.forEach((l, i) => { l.grossCents += parts[i]; });
      }
    } else if (ev.type === 'withdraw') {
      const total = a.lots.reduce((s, l) => s + l.grossCents, 0);
      if (ev.amountCents > total) {
        throw new Error(`Resgate de ${ev.amountCents} maior que o saldo ${total} (${ev.assetId} em ${ev.date})`);
      }
      a.lots.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0));
      let need = ev.amountCents;
      const slices = [];
      for (const lot of a.lots) {
        if (need <= 0) break;
        if (lot.grossCents <= 0) continue;
        const take = Math.min(need, lot.grossCents);
        const principalPart = take === lot.grossCents
          ? lot.principalCents
          : Math.round(lot.principalCents * take / lot.grossCents);
        const gainCents = take - principalPart;
        const days = daysBetween(lot.date, ev.date);
        const tax = taxOnGain(gainCents, days, cfg.taxMode);
        slices.push({ lotId: lot.id, grossCents: take, principalCents: principalPart, gainCents, days, ...tax });
        lot.grossCents -= take;
        lot.principalCents -= principalPart;
        need -= take;
      }
      a.lots = a.lots.filter(l => l.grossCents > 0);
      const iofCents = slices.reduce((s, x) => s + x.iofCents, 0);
      const irCents = slices.reduce((s, x) => s + x.irCents, 0);
      a.redemptions.push({
        eventId: ev.id, date: ev.date, grossCents: ev.amountCents,
        iofCents, irCents, taxCents: iofCents + irCents,
        netCents: ev.amountCents - iofCents - irCents, slices
      });
    }
    a.grossCents = a.lots.reduce((s, l) => s + l.grossCents, 0);
  }

  const TYPE_RANK = { yield: 0, deposit: 1, withdraw: 2 };

  function sortEvents(events) {
    return events
      .map((e, i) => ({ e, i }))
      .sort((x, y) => (x.e.date < y.e.date ? -1 : x.e.date > y.e.date ? 1 : 0)
        || (TYPE_RANK[x.e.type] - TYPE_RANK[y.e.type]) || (x.i - y.i))
      .map(x => x.e);
  }

  function replay(events, assetsCfg, opts) {
    const cfgOf = (id) => (assetsCfg && assetsCfg[id]) || {};
    const asOf = opts && opts.asOf;
    const state = { assets: {} };
    for (const ev of sortEvents(events)) {
      validateEvent(ev);
      if (asOf && ev.date > asOf) break;
      applyEvent(state, ev, cfgOf);
    }
    return state;
  }

  function valuation(state, assetsCfg, asOfISO) {
    const out = { assets: {}, grossCents: 0, taxCents: 0, netCents: 0 };
    for (const id of Object.keys(state.assets)) {
      const mode = ((assetsCfg && assetsCfg[id]) || {}).taxMode;
      const lots = state.assets[id].lots.map(l => {
        const days = daysBetween(l.date, asOfISO);
        const gainCents = l.grossCents - l.principalCents;
        const tax = taxOnGain(gainCents, days, mode);
        return {
          id: l.id, date: l.date, days, principalCents: l.principalCents, grossCents: l.grossCents,
          gainCents, ...tax, netCents: l.grossCents - tax.taxCents
        };
      });
      const sum = (k) => lots.reduce((s, l) => s + l[k], 0);
      out.assets[id] = { lots, grossCents: sum('grossCents'), taxCents: sum('taxCents'), netCents: sum('netCents') };
      out.grossCents += out.assets[id].grossCents;
      out.taxCents += out.assets[id].taxCents;
      out.netCents += out.assets[id].netCents;
    }
    return out;
  }

  function dailyYieldCents(cfg, balanceCents, cdiAnnualPct) {
    const r = assetDailyGainAndRates({
      balance: balanceCents / 100, rateType: cfg.rateType, rateValue: cfg.rateValue,
      capAmount: cfg.capAmount, excessRateValue: cfg.excessRateValue, irRate: 0
    }, cdiAnnualPct, false);
    return Math.round(r.dailyGain * 100);
  }

  function accrueLedger(events, assetsCfg, opts) {
    const cfgOf = (id) => (assetsCfg && assetsCfg[id]) || {};
    const state = replay(events, assetsCfg);
    const out = events.slice();
    const existing = new Set(events.map(e => e.id));
    const ids = Object.keys(state.assets).filter(id => state.assets[id].grossCents > 0);

    const lastDate = {};
    for (const id of ids) {
      let last = null;
      for (const e of events) {
        if (e.assetId !== id) continue;
        if (!last || e.date > last) last = e.date;
      }
      lastDate[id] = last;
    }

    const dayList = new Set();
    for (const id of ids) {
      for (const d of pendingBusinessDays(lastDate[id], opts.untilISO)) dayList.add(d);
    }
    for (const day of Array.from(dayList).sort()) {
      for (const id of ids) {
        if (day <= lastDate[id]) continue;
        const evId = `y-${id}-${day}`;
        if (existing.has(evId)) continue;
        const cfg = cfgOf(id);
        const cdi = typeof opts.cdiOf === 'function' ? opts.cdiOf(day) : opts.cdiAnnualPct;
        const amountCents = dailyYieldCents(cfg, state.assets[id].grossCents, cdi);
        if (amountCents <= 0) continue;
        const ev = {
          id: evId, assetId: id, date: day, type: 'yield', amountCents, source: 'accrual',
          rate: {
            cdiAnnualPct: cdi, rateType: normalizeRateType(cfg.rateType), rateValue: cfg.rateValue,
            capCents: cfg.capAmount ? toCents(cfg.capAmount) : 0, excessRateValue: cfg.excessRateValue
          }
        };
        applyEvent(state, ev, cfgOf);
        out.push(ev);
        existing.add(evId);
      }
    }
    return out;
  }

  // Média mensal líquida sem inflação (janela até 6 meses, piso 0, sem cortar à toa com min(média, mediana)).
  function monthlyNetContribution(events, todayISO, opts) {
    const windowMonths = (opts && opts.windowMonths) || 6;
    const minMonths = (opts && opts.minMonths) || 2;
    const curMi = monthIndex(todayISO);
    const nets = {};
    let firstMi = null;
    for (const e of events) {
      if (e.type !== 'deposit' && e.type !== 'withdraw') continue;
      const mi = monthIndex(e.date);
      if (mi === null || mi > curMi) continue;
      nets[mi] = (nets[mi] || 0) + (e.type === 'deposit' ? e.amountCents : -e.amountCents);
      if (e.type === 'deposit' && (firstMi === null || mi < firstMi)) firstMi = mi;
    }
    if (firstMi === null) {
      return { source: 'none', monthsCovered: 0, monthlyNetCents: 0, meanCents: 0, series: [] };
    }

    const monthsCovered = Math.max(1, Math.min(windowMonths, curMi - firstMi + 1));
    const series = [];
    for (let k = 0; k < monthsCovered; k++) series.push(nets[curMi - k] || 0);
    const meanCents = Math.round(series.reduce((s, v) => s + v, 0) / monthsCovered);
    const base = { monthsCovered, meanCents, series };
    if (monthsCovered < minMonths) return { ...base, source: 'short', monthlyNetCents: 0 };
    return { ...base, source: 'history', monthlyNetCents: Math.max(0, meanCents) };
  }

  function estimateGoalETA(p) {
    const goal = p.goalCents, rate = p.effectiveDailyRate || 0, monthly = p.monthlyNetCents || 0;
    let bal = p.balanceCents;
    if (bal >= goal) return { reached: true, businessDays: 0, calendarDays: 0, dateISO: p.todayISO };
    if (rate <= 0 && monthly <= 0) return { reached: false };

    const maxDays = Math.round((p.maxYears || 50) * 366);
    const startMi = monthIndex(p.todayISO);
    let lastMi = startMi;
    let bd = 0;
    let day = p.todayISO;
    for (let i = 1; i <= maxDays; i++) {
      day = addDaysISO(p.todayISO, i);
      if (!isBusinessDay(day)) continue;
      bd++;
      bal += Math.round(bal * rate);
      const mi = monthIndex(day);
      if (mi !== lastMi) {
        lastMi = mi;
        bal += monthly;
      }
      if (bal >= goal) return { reached: true, businessDays: bd, calendarDays: i, dateISO: day };
    }
    return { reached: false };
  }

  function openingEvent(assetId, balanceCents, dateISO) {
    return validateEvent({
      id: `open-${assetId}`, assetId, date: dateISO, type: 'deposit',
      amountCents: balanceCents, kind: 'opening', source: 'migration'
    });
  }

  return {
    parseISO, addDaysISO, easterSunday, holidaysOf, isBusinessDay,
    pendingBusinessDays, nextBusinessDay, normalizeRateType,
    assetDailyGainAndRates, accrueBusinessDays,
    contributionTrend, round2,
    toCents, fromCents, iofPct, irPerMille, daysBetween, taxOnGain, allocateProRata,
    appendEvent, sortEvents, replay, valuation, dailyYieldCents, accrueLedger,
    monthlyNetContribution, estimateGoalETA, openingEvent
  };
});
```[cite: 70]

---

### 2. `index.html` ajustado

O único ponto em que o `index.html` precisava de ajuste prático é na normalização de `rateType: "fixed"` (do `minha_carteira_2026.json`) para `"fixed_annual"`, na validação segura de `walletName` em `mergeStateWithDefaults`, e no uso da média líquida real (`trend.avgMonthlyNet`) na projeção e no ritmo[cite: 68, 69, 70]. Segue o `index.html` completo pronto para colar:

```html
<!DOCTYPE html>
<html lang="pt-BR" class="dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>Patrimônio</title>

  <!-- PWA / iOS -->
  <meta name="apple-mobile-web-app-capable" content="yes" />
  <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
  <meta name="apple-mobile-web-app-title" content="Patrimônio" />
  <meta name="theme-color" content="#07090b" />
  <link rel="apple-touch-icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 180 180'%3E%3Crect width='180' height='180' rx='40' fill='%2307090b'/%3E%3Ccircle cx='90' cy='90' r='54' fill='none' stroke='%23fb923c' stroke-width='14' stroke-dasharray='150 340'/%3E%3Ccircle cx='90' cy='90' r='54' fill='none' stroke='%2334d399' stroke-width='14' stroke-dasharray='115 340' stroke-dashoffset='-154'/%3E%3Ccircle cx='90' cy='90' r='54' fill='none' stroke='%23818cf8' stroke-width='14' stroke-dasharray='65 340' stroke-dashoffset='-273'/%3E%3C/svg%3E" />

  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />

  <script>
    tailwind.config = {
      darkMode: 'class',
      theme: {
        extend: {
          fontFamily: {
            sans: ['-apple-system', 'BlinkMacSystemFont', 'SF Pro Display', 'SF Pro Text', 'Inter', 'sans-serif'],
          },
          colors: {
            ink: {
              950: '#07090b',
              900: '#0c1012',
              850: '#111618',
              800: '#161c1f',
              700: '#20282b',
              line: 'rgba(255,255,255,0.07)',
              muted: '#8a9599',
              soft: '#c3cbcd'
            }
          }
        }
      }
    };
  </script>
  <script>
    try {
      if (localStorage.getItem('patrimonio-theme') === 'light') {
        document.documentElement.classList.add('light');
        document.documentElement.classList.remove('dark');
      }
    } catch (e) {}
  </script>

  <style>
    :root {
      --bg: #07090b;
      --accent-text: #6ee7b7;
      --line: rgba(255, 255, 255, 0.07);
      --ease: cubic-bezier(0.22, 1, 0.36, 1);
    }

    * {
      box-sizing: border-box;
      -webkit-tap-highlight-color: transparent;
    }

    html, body {
      max-width: 100%;
      overflow-x: hidden;
      background-color: var(--bg);
      color: #f3f6f6;
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Inter", sans-serif;
      -webkit-font-smoothing: antialiased;
      letter-spacing: -0.006em;
    }

    body {
      padding-top: env(safe-area-inset-top);
      padding-bottom: calc(108px + env(safe-area-inset-bottom));
    }

    @media (min-width: 768px) {
      body { padding-bottom: 64px; }
    }

    .tabular-nums { font-variant-numeric: tabular-nums; }

    .ambient-canvas {
      position: fixed;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      background:
        radial-gradient(120% 60% at 50% -10%, rgba(52, 211, 153, 0.075), transparent 60%),
        var(--bg);
    }

    .glass-panel {
      background: linear-gradient(180deg, rgba(22, 28, 31, 0.72), rgba(14, 18, 20, 0.72));
      backdrop-filter: blur(20px) saturate(140%);
      -webkit-backdrop-filter: blur(20px) saturate(140%);
      border: 1px solid var(--line);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04), 0 24px 48px -28px rgba(0, 0, 0, 0.9);
      transition: border-color 0.2s ease;
    }

    .glass-sub {
      background: rgba(255, 255, 255, 0.028);
      border: 1px solid rgba(255, 255, 255, 0.055);
      transition: border-color 0.18s ease, background-color 0.18s ease;
    }

    .glass-sub:hover { border-color: rgba(255, 255, 255, 0.11); }

    .field {
      width: 100%;
      background: rgba(0, 0, 0, 0.35);
      border: 1px solid rgba(255, 255, 255, 0.08);
      color: #f3f6f6;
      transition: border-color 0.18s ease, box-shadow 0.18s ease;
      color-scheme: dark;
    }

    .field::placeholder { color: #5d686c; }

    .field:focus {
      outline: none;
      border-color: rgba(52, 211, 153, 0.55);
      box-shadow: 0 0 0 3px rgba(52, 211, 153, 0.12);
    }

    .btn-primary {
      background: linear-gradient(180deg, #3ddca1, #10b981);
      color: #04140d;
      font-weight: 600;
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.25), 0 8px 20px -10px rgba(16, 185, 129, 0.6);
      transition: filter 0.18s ease, transform 0.12s ease;
    }

    .btn-primary:hover { filter: brightness(1.05); }
    .btn-primary:active { transform: scale(0.985); }
    .btn-primary:disabled { opacity: 0.6; }

    .eyebrow {
      font-size: 11px;
      font-weight: 500;
      letter-spacing: 0.02em;
      color: #8a9599;
    }

    @keyframes viewEnter {
      from { opacity: 0; transform: translateY(6px); }
      to { opacity: 1; transform: translateY(0); }
    }

    .view-animate { animation: viewEnter 0.32s var(--ease) both; }

    @keyframes lineDraw {
      from { stroke-dashoffset: 1800; }
      to { stroke-dashoffset: 0; }
    }

    .line-animated {
      stroke-dasharray: 1800;
      animation: lineDraw 1s var(--ease) forwards;
    }

    .modal-root {
      background: rgba(3, 5, 6, 0.6);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
    }

    @keyframes fadeIn { from { opacity: 0; } to { opacity: 1; } }
    @keyframes sheetIn {
      from { opacity: 0; transform: translateY(18px) scale(0.985); }
      to { opacity: 1; transform: translateY(0) scale(1); }
    }

    .modal-root.flex { animation: fadeIn 0.2s ease both; }
    .modal-root.flex .modal-sheet { animation: sheetIn 0.3s var(--ease) both; }

    .modal-sheet {
      background: rgba(16, 20, 22, 0.88);
      backdrop-filter: blur(28px) saturate(150%);
      -webkit-backdrop-filter: blur(28px) saturate(150%);
      border: 1px solid var(--line);
      box-shadow: 0 30px 60px -20px rgba(0, 0, 0, 0.8);
      padding-bottom: calc(1.5rem + env(safe-area-inset-bottom));
    }

    @media (min-width: 640px) { .modal-sheet { padding-bottom: 1.5rem; } }

    .sheet-grabber {
      width: 36px;
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.16);
      margin: -0.5rem auto 0;
    }

    @media (min-width: 640px) { .sheet-grabber { display: none; } }

    .app-locked #app-shell {
      filter: blur(24px) brightness(0.45);
      pointer-events: none;
      user-select: none;
    }

    .values-hidden .sensitive-val {
      filter: blur(9px);
      user-select: none;
    }

    .sensitive-val { transition: filter 0.22s ease; }

    input[type="range"] {
      -webkit-appearance: none;
      appearance: none;
      background: transparent;
      cursor: pointer;
      height: 22px;
    }

    input[type="range"]::-webkit-slider-runnable-track {
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
    }

    input[type="range"]::-moz-range-track {
      height: 4px;
      border-radius: 999px;
      background: rgba(255, 255, 255, 0.1);
    }

    input[type="range"]::-webkit-slider-thumb {
      -webkit-appearance: none;
      appearance: none;
      margin-top: -8px;
      height: 20px;
      width: 20px;
      border-radius: 50%;
      background: #f3f6f6;
      border: 0;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5), 0 0 0 4px rgba(52, 211, 153, 0.18);
      transition: transform 0.15s ease;
    }

    input[type="range"]::-moz-range-thumb {
      height: 20px;
      width: 20px;
      border-radius: 50%;
      background: #f3f6f6;
      border: 0;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.5), 0 0 0 4px rgba(52, 211, 153, 0.18);
    }

    input[type="range"]:active::-webkit-slider-thumb { transform: scale(1.1); }

    .donut-slice {
      transition: stroke-width 0.22s var(--ease), opacity 0.22s ease;
      cursor: pointer;
    }

    #donut-slices:hover .donut-slice { opacity: 0.45; }
    #donut-slices .donut-slice:hover { opacity: 1; stroke-width: 18; }

    .no-scrollbar::-webkit-scrollbar { display: none; }
    .no-scrollbar { scrollbar-width: none; }

    ::-webkit-scrollbar { width: 5px; height: 5px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb { background: rgba(255, 255, 255, 0.12); border-radius: 999px; }

    @keyframes syncPulse { 0%, 100% { opacity: 1; } 50% { opacity: 0.3; } }
    .sync-pulse { animation: syncPulse 0.9s ease-in-out infinite; }

    html.light {
      --bg: #eef2f1;
      --accent-text: #047857;
      --line: rgba(15, 40, 30, 0.09);
      color-scheme: light;
    }
    html.light, html.light body { color: #0f1a17; }
    html.light .ambient-canvas {
      background: radial-gradient(120% 60% at 50% -10%, rgba(16, 185, 129, 0.12), transparent 60%), var(--bg);
    }
    html.light .glass-panel {
      background: rgba(255, 255, 255, 0.85);
      box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.9), 0 20px 40px -28px rgba(15, 40, 30, 0.28);
    }
    html.light .glass-sub { background: rgba(15, 40, 30, 0.03); border-color: rgba(15, 40, 30, 0.08); }
    html.light .glass-sub:hover { border-color: rgba(15, 40, 30, 0.16); }
    html.light .field { background: #ffffff; border-color: rgba(15, 40, 30, 0.13); color: #0f1a17; color-scheme: light; }
    html.light .field::placeholder { color: #8b9795; }
    html.light .eyebrow { color: #5b6866; }
    html.light .modal-root { background: rgba(20, 35, 30, 0.28); }
    html.light .modal-sheet { background: rgba(255, 255, 255, 0.95); box-shadow: 0 30px 60px -20px rgba(15, 40, 30, 0.3); }
    html.light .sheet-grabber { background: rgba(15, 40, 30, 0.15); }
    html.light .app-locked #app-shell { filter: blur(24px) saturate(0.6); }
    html.light input[type="range"]::-webkit-slider-runnable-track { background: rgba(15, 40, 30, 0.12); }
    html.light input[type="range"]::-moz-range-track { background: rgba(15, 40, 30, 0.12); }
    html.light input[type="range"]::-webkit-slider-thumb { background: #ffffff; box-shadow: 0 2px 6px rgba(15, 40, 30, 0.25), 0 0 0 4px rgba(16, 185, 129, 0.2); }
    html.light input[type="range"]::-moz-range-thumb { background: #ffffff; box-shadow: 0 2px 6px rgba(15, 40, 30, 0.25), 0 0 0 4px rgba(16, 185, 129, 0.2); }
    html.light ::-webkit-scrollbar-thumb { background: rgba(15, 40, 30, 0.18); }

    html.light .text-white,
    html.light .hover\:text-white:hover { color: #0f1a17; }
    html.light .text-ink-soft { color: #34413e; }
    html.light .text-ink-muted { color: #5b6866; }
    html.light .text-ink-muted\/70 { color: rgba(91, 104, 102, 0.85); }
    html.light .text-emerald-300,
    html.light .text-emerald-200 { color: #047857; }
    html.light .text-rose-300,
    html.light .text-rose-300\/90 { color: #be123c; }
    html.light .border-ink-line { border-color: var(--line); }
    html.light .border-ink-muted { border-color: #8b9795; }
    html.light .border-white\/70 { border-color: rgba(15, 26, 23, 0.6); }
    html.light .bg-emerald-300 { background-color: #10b981; }

    html.light .bg-white\/\[0\.03\] { background-color: rgba(15, 40, 30, 0.03); }
    html.light .bg-white\/\[0\.04\] { background-color: rgba(15, 40, 30, 0.04); }
    html.light .bg-white\/\[0\.05\] { background-color: rgba(15, 40, 30, 0.05); }
    html.light .bg-white\/\[0\.06\] { background-color: rgba(15, 40, 30, 0.06); }
    html.light .bg-white\/\[0\.12\] { background-color: #ffffff; box-shadow: 0 1px 3px rgba(15, 40, 30, 0.14); }
    html.light .bg-white\/10 { background-color: rgba(15, 40, 30, 0.08); }
    html.light .bg-white\/25 { background-color: rgba(15, 26, 23, 0.3); }
    html.light .hover\:bg-white\/10:hover { background-color: rgba(15, 40, 30, 0.08); }
    html.light .hover\:bg-white\/\[0\.02\]:hover { background-color: rgba(15, 40, 30, 0.03); }
    html.light .hover\:bg-white\/\[0\.035\]:hover { background-color: rgba(15, 40, 30, 0.04); }
    html.light .hover\:bg-white\/\[0\.06\]:hover { background-color: rgba(15, 40, 30, 0.06); }
    html.light .hover\:bg-white\/\[0\.08\]:hover { background-color: rgba(15, 40, 30, 0.07); }
    html.light .divide-white\/\[0\.05\] > :not([hidden]) ~ :not([hidden]),
    html.light .divide-white\/\[0\.06\] > :not([hidden]) ~ :not([hidden]) { border-color: rgba(15, 40, 30, 0.08); }

    html.light .bg-black\/60 { background-color: rgba(225, 232, 230, 0.55); }
    html.light .bg-ink-850\/75,
    html.light .bg-ink-800\/90,
    html.light .bg-ink-950\/70 { background-color: rgba(255, 255, 255, 0.86); }
    html.light nav.fixed > div { box-shadow: 0 18px 40px -16px rgba(15, 40, 30, 0.28); }

    html.light circle[stroke="rgba(255,255,255,0.05)"] { stroke: rgba(15, 40, 30, 0.07); }
    html.light #chart-grid line { stroke: rgba(15, 40, 30, 0.09); }
    html.light #chart-grid text { fill: #5b6866; }
    html.light #chart-invested { stroke: #8b9795; }
    html.light #chart-total { stroke: #059669; }
    html.light #chart-bars rect[fill="#ffffff"] { fill: #0f1a17; }
    html.light #goal-line { stroke: rgba(15, 26, 23, 0.5); }
    html.light #goal-line-label { fill: rgba(15, 26, 23, 0.72); }
    html.light #hover-line { stroke: rgba(15, 26, 23, 0.25); }
    html.light #hover-dot { fill: #10b981; stroke: #ffffff; }

    .theme-switch { width: 44px; height: 26px; border-radius: 999px; padding: 3px; background: rgba(255, 255, 255, 0.12); transition: background-color 0.2s ease; flex-shrink: 0; }
    .theme-switch span { display: block; width: 20px; height: 20px; border-radius: 999px; background: #f3f6f6; transition: transform 0.22s var(--ease); }
    .theme-switch[aria-checked="true"] { background: #10b981; }
    .theme-switch[aria-checked="true"] span { transform: translateX(18px); background: #ffffff; }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
    }
  </style>
</head>
<body class="app-locked min-h-screen">

  <div class="ambient-canvas" aria-hidden="true"></div>

  <!-- LOCK SCREEN -->
  <div id="lock-screen" class="fixed inset-0 z-50 flex items-center justify-center p-5 bg-black/60 backdrop-blur-2xl">
    <div class="w-full max-w-[22rem] rounded-[30px] glass-panel px-7 pt-9 pb-7 flex flex-col gap-7">
      <div class="flex flex-col items-center text-center gap-3">
        <div class="w-14 h-14 rounded-[18px] bg-emerald-400/10 border border-emerald-300/15 flex items-center justify-center text-emerald-300">
          <svg class="w-6 h-6" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
          </svg>
        </div>
        <div class="flex flex-col gap-1.5">
          <h1 class="text-[22px] font-semibold tracking-tight text-white">Patrimônio</h1>
          <p id="lock-subtitle" class="text-[13px] text-ink-muted leading-relaxed text-pretty">
            Entre com seu usuário e senha, ou crie uma conta.
          </p>
        </div>
      </div>

      <form id="lock-form" onsubmit="handleLockSubmit(event)" class="flex flex-col gap-4" novalidate>
        <div class="flex flex-col gap-1.5">
          <label for="lock-user-input" class="eyebrow">Usuário</label>
          <input
            id="lock-user-input"
            type="text"
            maxlength="24"
            autocomplete="username"
            autocapitalize="none"
            autocorrect="off"
            spellcheck="false"
            placeholder="seu.usuario"
            class="field py-3.5 px-4 rounded-2xl text-[15px] font-medium"
          />
        </div>
        <div class="flex flex-col gap-1.5">
          <label for="lock-pass-input" class="eyebrow">Senha</label>
          <input
            id="lock-pass-input"
            type="password"
            maxlength="64"
            autocomplete="current-password"
            placeholder="••••••••"
            class="field py-3.5 px-4 rounded-2xl text-[15px] font-medium"
          />
        </div>

        <div id="new-wallet-fields" class="hidden flex flex-col gap-3 pt-1">
          <div class="flex flex-col gap-1.5">
            <label for="lock-confirm-input" class="eyebrow">Confirmar senha</label>
            <input
              id="lock-confirm-input"
              type="password"
              maxlength="64"
              autocomplete="new-password"
              placeholder="••••••••"
              class="field py-3.5 px-4 rounded-2xl text-[15px] font-medium"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <label for="lock-name-input" class="eyebrow">Nome do Cliente / Carteira</label>
            <input
              id="lock-name-input"
              type="text"
              maxlength="28"
              placeholder="Ex: Carteira do Cliente"
              class="field py-3 px-4 rounded-2xl text-sm"
            />
          </div>
          <div class="flex flex-col gap-1.5">
            <label for="lock-base-mode" class="eyebrow">Base inicial da carteira</label>
            <select id="lock-base-mode" class="field py-3 px-3.5 rounded-2xl text-[13px] font-medium">
              <option value="clean">Carteira limpa (adicionar bancos do cliente)</option>
              <option value="preset">Modelo padrão (Inter, PicPay e FGTS)</option>
            </select>
          </div>
        </div>

        <p id="lock-error" role="alert" class="hidden text-xs text-center text-rose-300 font-medium"></p>

        <button
          id="lock-submit-btn"
          type="submit"
          class="btn-primary w-full py-3.5 rounded-2xl text-sm flex items-center justify-center gap-2"
        >
          <span id="lock-btn-text">Entrar</span>
        </button>

        <button id="lock-mode-toggle" type="button" onclick="toggleAuthMode()" class="text-[12px] text-ink-muted hover:text-white transition-colors py-1">
          Não tem conta? Criar conta
        </button>
      </form>

      <p class="text-[11px] text-center text-ink-muted/70">Sincronizado via Firebase Firestore</p>
    </div>
  </div>

  <!-- Toast -->
  <div id="toast" role="status" aria-live="polite" class="fixed top-[calc(env(safe-area-inset-top)+68px)] left-1/2 -translate-x-1/2 z-50 pointer-events-none opacity-0 -translate-y-3 transition-all duration-300">
    <div class="px-4 py-2 rounded-full bg-ink-800/90 backdrop-blur-xl border border-ink-line shadow-2xl text-xs font-medium text-white flex items-center gap-2 whitespace-nowrap">
      <svg class="w-3.5 h-3.5 text-emerald-300" fill="none" stroke="currentColor" stroke-width="2.4" viewBox="0 0 24 24" aria-hidden="true">
        <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
      </svg>
      <span id="toast-msg">Salvo</span>
    </div>
  </div>

  <!-- MAIN APP SHELL -->
  <div id="app-shell" inert class="relative z-10 min-h-screen flex flex-col">

    <header class="sticky top-0 z-30 bg-ink-950/70 backdrop-blur-2xl backdrop-saturate-150 border-b border-ink-line">
      <div class="max-w-5xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-3">
        <button
          type="button"
          onclick="openWalletNameModal()"
          class="flex items-center gap-2.5 min-w-0 text-left group"
          title="Clique para renomear esta carteira"
        >
          <span id="cloud-dot" class="w-2 h-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true"></span>
          <span id="wallet-title-display" class="text-[15px] font-semibold tracking-tight text-white truncate">
            Minha Carteira
          </span>
          <svg class="w-3.5 h-3.5 text-ink-muted shrink-0 opacity-60 group-hover:opacity-100 transition-opacity" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
          </svg>
          <span class="sr-only">Renomear carteira</span>
        </button>

        <nav aria-label="Seções" class="hidden md:flex items-center p-1 rounded-full bg-white/[0.04] border border-ink-line text-[13px]">
          <button onclick="setActiveTab('resumo')" data-tab="resumo" class="nav-pill px-4 py-1.5 rounded-full transition-all">Resumo</button>
          <button onclick="setActiveTab('carteira')" data-tab="carteira" class="nav-pill px-4 py-1.5 rounded-full transition-all">Carteira</button>
          <button onclick="setActiveTab('extrato')" data-tab="extrato" class="nav-pill px-4 py-1.5 rounded-full transition-all">Extrato</button>
          <button onclick="setActiveTab('projecao')" data-tab="projecao" class="nav-pill px-4 py-1.5 rounded-full transition-all">Projeção</button>
        </nav>

        <div class="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onclick="toggleValuesMask()"
            class="w-9 h-9 rounded-full hover:bg-white/[0.06] flex items-center justify-center text-ink-soft hover:text-white transition-colors"
            title="Ocultar ou mostrar saldos"
            aria-label="Ocultar ou mostrar saldos"
          >
            <svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
            </svg>
          </button>

          <button
            type="button"
            onclick="openSettingsModal()"
            class="w-9 h-9 rounded-full hover:bg-white/[0.06] flex items-center justify-center text-ink-soft hover:text-white transition-colors"
            title="Ajustes (CDI, IR, Backup)"
            aria-label="Ajustes"
          >
            <svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M10.325 4.317c.426-1.756 2.924-1.756 3.350 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.310.826 2.370 2.370a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.350a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.310-2.370 2.370a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.350 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.310-.826-2.370-2.370a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.350a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.310 2.370-2.370.996.608 2.296.07 2.572-1.065z" />
              <path stroke-linecap="round" stroke-linejoin="round" d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
          </button>

          <button
            type="button"
            onclick="lockApp()"
            class="w-9 h-9 rounded-full hover:bg-white/[0.06] flex items-center justify-center text-ink-soft hover:text-white transition-colors"
            title="Sair da conta"
            aria-label="Sair da conta"
          >
            <svg class="w-[18px] h-[18px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
            </svg>
          </button>
        </div>
      </div>
    </header>

    <main class="flex-1 max-w-5xl w-full mx-auto px-4 sm:px-6 pt-6 sm:pt-8 flex flex-col gap-6">

      <!-- VIEW 1: RESUMO -->
      <section id="view-resumo" class="tab-view view-animate flex flex-col gap-4 sm:gap-5">
        <div id="empty-wallet-banner" class="hidden rounded-[22px] glass-sub px-4 py-3.5 sm:px-5 flex flex-wrap items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <div class="text-[13px] font-semibold text-white">Carteira pronta para montar</div>
            <p id="empty-wallet-desc" class="text-xs text-ink-muted leading-relaxed">Adicione um banco ou investimento na aba Carteira ou registre um lançamento no Extrato.</p>
          </div>
          <button
            type="button"
            onclick="openCreateAssetModal()"
            class="px-3.5 py-1.5 rounded-full bg-emerald-400/10 hover:bg-emerald-400/20 border border-emerald-300/20 text-emerald-200 text-xs font-semibold transition-colors"
          >
            + Adicionar banco / ativo
          </button>
        </div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-8">
          <div class="flex items-center justify-between gap-3 mb-4 sm:mb-6">
            <span id="tax-badge-text" class="eyebrow">Patrimônio líquido de IR</span>
            <span id="cdi-badge-text" class="tabular-nums text-[11px] font-medium px-2.5 py-1 rounded-full bg-white/[0.04] border border-ink-line text-ink-soft">CDI 14,65% a.a.</span>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-12 gap-6 md:gap-10 items-center">
            <div class="md:col-span-5 relative flex items-center justify-center">
              <svg viewBox="0 0 220 220" class="w-56 h-56 sm:w-60 sm:h-60 overflow-visible" role="img" aria-label="Composição da carteira por ativo">
                <circle cx="110" cy="110" r="82" fill="none" stroke="rgba(255,255,255,0.05)" stroke-width="14" />
                <g id="donut-slices" transform="rotate(-90 110 110)"></g>
              </svg>
              <div class="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-10 text-center">
                <span id="donut-label" class="eyebrow">Total Geral</span>
                <div id="donut-value" class="sensitive-val text-[22px] sm:text-2xl font-semibold tracking-tight text-white tabular-nums mt-1">
                  R$ 0,00
                </div>
                <span id="donut-sub" class="text-xs font-semibold text-emerald-300 tabular-nums mt-1">100%</span>
              </div>
            </div>

            <div class="md:col-span-7 flex flex-col gap-1">
              <div class="flex items-center justify-between px-3 pb-1.5 eyebrow">
                <span>Instituição / Ativo</span>
                <span>Participação</span>
              </div>
              <div id="hero-legend" class="flex flex-col gap-1.5"></div>
            </div>
          </div>

          <div class="mt-6 sm:mt-8 pt-5 sm:pt-6 border-t border-ink-line flex flex-col gap-3">
            <div class="flex items-center justify-between gap-3 text-xs">
              <button type="button" onclick="openGoalModal()" class="text-ink-muted hover:text-white transition-colors flex items-center gap-1.5">
                <span>Meta <strong id="goal-target-label" class="sensitive-val text-white font-semibold tabular-nums">R$ 50.000,00</strong></span>
                <svg class="w-3 h-3 opacity-60" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true">
                  <path stroke-linecap="round" stroke-linejoin="round" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                </svg>
                <span class="sr-only">Editar meta</span>
              </button>
              <span id="goal-pct-label" class="text-[13px] font-semibold text-white tabular-nums">0%</span>
            </div>
            <div class="w-full h-1.5 rounded-full bg-white/[0.06] overflow-hidden" role="presentation">
              <div id="goal-bar" class="h-full rounded-full bg-gradient-to-r from-emerald-600 to-emerald-300 transition-all duration-700" style="width: 0%"></div>
            </div>
            <div class="flex items-center justify-between text-[11px] text-ink-muted">
              <span id="goal-rem-label" class="sensitive-val tabular-nums">Faltam R$ 50.000,00</span>
              <button type="button" onclick="advanceOneBusinessDay()" class="px-2.5 py-1 -mr-2.5 rounded-full text-emerald-300 hover:bg-emerald-400/10 font-medium transition-colors">
                +1 dia útil
              </button>
            </div>
          </div>
        </div>

        <div class="rounded-[24px] glass-panel grid grid-cols-1 sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-white/[0.06]">
          <div class="p-4 sm:p-5 flex sm:flex-col items-center sm:items-start justify-between gap-1">
            <span class="eyebrow">Por dia útil</span>
            <div class="flex flex-col items-end sm:items-start">
              <div id="kpi-day" class="sensitive-val text-base sm:text-xl font-semibold text-emerald-300 tabular-nums tracking-tight">+ R$ 0,00</div>
              <div id="kpi-day-pct" class="text-[11px] text-ink-muted tabular-nums">0,000% d.u.</div>
            </div>
          </div>
          <div class="p-4 sm:p-5 flex sm:flex-col items-center sm:items-start justify-between gap-1">
            <span class="eyebrow">Por mês</span>
            <div class="flex flex-col items-end sm:items-start">
              <div id="kpi-month" class="sensitive-val text-base sm:text-xl font-semibold text-white tabular-nums tracking-tight">+ R$ 0,00</div>
              <div id="kpi-month-pct" class="text-[11px] text-ink-muted tabular-nums">0,00% a.m. (21 d.u.)</div>
            </div>
          </div>
          <div class="p-4 sm:p-5 flex sm:flex-col items-center sm:items-start justify-between gap-1">
            <span class="eyebrow">Por ano</span>
            <div class="flex flex-col items-end sm:items-start">
              <div id="kpi-year" class="sensitive-val text-base sm:text-xl font-semibold text-white tabular-nums tracking-tight">+ R$ 0,00</div>
              <div id="kpi-year-pct" class="text-[11px] text-ink-muted tabular-nums">0,00% a.a. (252 d.u.)</div>
            </div>
          </div>
        </div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-6 flex flex-col gap-5">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex flex-col gap-1 min-w-0 flex-1">
              <h2 class="text-[15px] font-semibold text-white tracking-tight">Raio-X do Ritmo</h2>
              <p id="rhythm-narrative" class="text-xs text-ink-muted leading-relaxed text-pretty">Acompanhe a proporção entre o que saiu do bolso e o que os juros construíram.</p>
            </div>
            <span id="rhythm-eta-pill" class="text-[11px] font-semibold px-3 py-1 rounded-full bg-emerald-400/10 border border-emerald-300/15 text-emerald-200 tabular-nums whitespace-nowrap">
              Horizonte em cálculo
            </span>
          </div>

          <div class="flex flex-col gap-2.5">
            <div class="w-full h-2 rounded-full bg-white/[0.05] overflow-hidden flex">
              <div id="comp-principal-bar" class="h-full bg-emerald-800 transition-all duration-700" style="width: 0%"></div>
              <div id="comp-yield-bar" class="h-full bg-emerald-300 transition-all duration-700" style="width: 0%"></div>
            </div>
            <div class="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] tabular-nums">
              <span class="flex items-center gap-1.5 text-ink-muted">
                <i class="w-2 h-2 rounded-full bg-emerald-800 inline-block" aria-hidden="true"></i>
                Base líquida <strong id="comp-principal-val" class="sensitive-val text-white font-semibold">R$ 0,00</strong>
                <span>(<span id="comp-principal-pct">0%</span>)</span>
              </span>
              <span class="flex items-center gap-1.5 text-ink-muted">
                <i class="w-2 h-2 rounded-full bg-emerald-300 inline-block" aria-hidden="true"></i>
                Juros <strong id="comp-yield-val" class="sensitive-val text-emerald-300 font-semibold">+R$ 0,00</strong>
                <span>(<span id="comp-yield-pct">0%</span>)</span>
              </span>
            </div>
          </div>

          <div class="grid grid-cols-3 gap-2">
            <div class="p-3 sm:p-3.5 rounded-2xl glass-sub flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Média líq. / mês</span>
              <strong id="rhythm-avg-month" class="sensitive-val text-xs sm:text-sm font-semibold text-white tabular-nums truncate">R$ 0,00</strong>
            </div>
            <div class="p-3 sm:p-3.5 rounded-2xl glass-sub flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Maior aporte</span>
              <strong id="rhythm-max-deposit" class="sensitive-val text-xs sm:text-sm font-semibold text-emerald-300 tabular-nums truncate">R$ 0,00</strong>
            </div>
            <div class="p-3 sm:p-3.5 rounded-2xl glass-sub flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Aportes feitos</span>
              <strong id="rhythm-tx-count" class="text-xs sm:text-sm font-semibold text-white tabular-nums">0</strong>
            </div>
          </div>
        </div>
      </section>

      <!-- VIEW 2: CARTEIRA -->
      <section id="view-carteira" class="tab-view view-animate hidden flex flex-col gap-4 sm:gap-5">
        <div class="flex flex-wrap items-center justify-between gap-3 px-1">
          <div class="flex flex-col gap-1 min-w-0">
            <h2 class="text-2xl font-semibold tracking-tight text-white">Carteira</h2>
            <p class="text-[13px] text-ink-muted">Gerencie instituições, investimentos, saldos e identidade visual.</p>
          </div>
          <button type="button" onclick="openCreateAssetModal()" class="btn-primary px-4 py-2.5 rounded-full text-xs flex items-center gap-1.5 shrink-0">
            <span>+ Novo banco / ativo</span>
          </button>
        </div>

        <div id="assets-grid" class="grid grid-cols-1 md:grid-cols-3 gap-3 sm:gap-4"></div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-6 flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-col gap-1 min-w-0 flex-1">
              <h3 class="text-[15px] font-semibold text-white tracking-tight">Plano Mensal de Aportes</h3>
              <p class="text-xs text-ink-muted leading-relaxed">Serve como referência automática de tendência quando não há histórico prévio.</p>
            </div>
            <button type="button" onclick="applyMonthlyPlan()" class="btn-primary px-4 py-2 rounded-full text-xs">
              Aplicar mês agora
            </button>
          </div>
          <div id="monthly-plan-grid" class="grid grid-cols-1 sm:grid-cols-3 gap-2"></div>
        </div>
      </section>

      <!-- VIEW 3: EXTRATO -->
      <section id="view-extrato" class="tab-view view-animate hidden flex flex-col gap-4 sm:gap-5">
        <div class="flex flex-col gap-1 px-1">
          <h2 class="text-2xl font-semibold tracking-tight text-white">Extrato</h2>
          <p class="text-[13px] text-ink-muted">Registre movimentações e acompanhe o histórico.</p>
        </div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-6 flex flex-col gap-4">
          <h3 class="text-[15px] font-semibold text-white tracking-tight">Novo lançamento</h3>
          <form onsubmit="handleQuickMovement(event)" class="grid grid-cols-2 sm:grid-cols-12 gap-2.5">
            <div class="col-span-1 sm:col-span-4">
              <label for="tx-asset" class="sr-only">Ativo</label>
              <select id="tx-asset" class="field px-3.5 py-3 rounded-xl text-[13px] font-medium"></select>
            </div>
            <div class="col-span-1 sm:col-span-3">
              <label for="tx-type" class="sr-only">Tipo</label>
              <select id="tx-type" class="field px-3.5 py-3 rounded-xl text-[13px] font-medium">
                <option value="deposit">+ Aporte</option>
                <option value="withdraw">- Resgate</option>
              </select>
            </div>
            <div class="col-span-2 sm:col-span-5">
              <label for="tx-amount" class="sr-only">Valor em reais</label>
              <input id="tx-amount" type="number" inputmode="decimal" step="0.01" min="0.01" required placeholder="Valor (R$)" class="field px-3.5 py-3 rounded-xl text-[13px] font-semibold tabular-nums" />
            </div>
            <div class="col-span-1 sm:col-span-4">
              <label for="tx-date" class="sr-only">Data</label>
              <input id="tx-date" type="date" required class="field px-3.5 py-3 rounded-xl text-[13px] tabular-nums" />
            </div>
            <div class="col-span-1 sm:col-span-5">
              <label for="tx-note" class="sr-only">Observação</label>
              <input id="tx-note" type="text" placeholder="Observação" class="field px-3.5 py-3 rounded-xl text-[13px]" />
            </div>
            <div class="col-span-2 sm:col-span-3">
              <button type="submit" class="btn-primary w-full py-3 px-4 rounded-xl text-[13px]">Lançar</button>
            </div>
          </form>
        </div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-6 flex flex-col gap-4">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h3 class="text-[15px] font-semibold text-white tracking-tight">Histórico</h3>
            <div id="history-filters" class="flex items-center gap-1 p-1 rounded-full bg-white/[0.04] border border-ink-line overflow-x-auto no-scrollbar max-w-full"></div>
          </div>

          <div class="grid grid-cols-3 rounded-2xl glass-sub divide-x divide-white/[0.06]">
            <div class="p-3 flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Aportado</span>
              <strong id="sum-in" class="sensitive-val text-xs sm:text-sm font-semibold text-emerald-300 tabular-nums truncate">R$ 0,00</strong>
            </div>
            <div class="p-3 flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Resgatado</span>
              <strong id="sum-out" class="sensitive-val text-xs sm:text-sm font-semibold text-ink-soft tabular-nums truncate">R$ 0,00</strong>
            </div>
            <div class="p-3 flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] text-ink-muted">Líquido</span>
              <strong id="sum-net" class="sensitive-val text-xs sm:text-sm font-semibold text-white tabular-nums truncate">R$ 0,00</strong>
            </div>
          </div>

          <div id="history-list" class="flex flex-col max-h-[28rem] overflow-y-auto divide-y divide-white/[0.05]"></div>
        </div>
      </section>

      <!-- VIEW 4: PROJEÇÃO & TENDÊNCIA -->
      <section id="view-projecao" class="tab-view view-animate hidden flex flex-col gap-4 sm:gap-5">
        <div class="flex flex-wrap items-end justify-between gap-3 px-1">
          <div class="flex flex-col gap-1 min-w-0">
            <h2 class="text-2xl font-semibold tracking-tight text-white">Projeção</h2>
            <p id="trend-source-caption" class="text-[13px] text-ink-muted">Média líquida de aportes: R$ 0,00/mês</p>
          </div>
          <div class="inline-flex p-1 rounded-full bg-white/[0.04] border border-ink-line" role="group" aria-label="Horizonte">
            <button onclick="setHorizon(1)" data-horizon="1" class="horizon-btn px-3 py-1 rounded-full text-xs font-medium transition-all">1a</button>
            <button onclick="setHorizon(2)" data-horizon="2" class="horizon-btn px-3 py-1 rounded-full text-xs font-medium transition-all">2a</button>
            <button onclick="setHorizon(5)" data-horizon="5" class="horizon-btn px-3 py-1 rounded-full text-xs font-medium transition-all">5a</button>
            <button onclick="setHorizon(10)" data-horizon="10" class="horizon-btn px-3 py-1 rounded-full text-xs font-medium transition-all">10a</button>
          </div>
        </div>

        <div class="rounded-[28px] glass-panel p-5 sm:p-6 flex flex-col gap-5">
          <div class="flex flex-wrap items-end justify-between gap-4">
            <div class="flex flex-col gap-0.5">
              <span id="proj-years-label" class="eyebrow">Em 5 anos</span>
              <strong id="proj-total-val" class="sensitive-val text-3xl sm:text-4xl font-semibold tracking-tight text-white tabular-nums">R$ 0,00</strong>
              <span id="proj-interest-val" class="sensitive-val text-xs text-emerald-300 tabular-nums">Juros: +R$ 0,00</span>
            </div>
            <div id="goal-eta-box" class="flex flex-col items-start sm:items-end gap-0.5 text-xs">
              <span class="text-ink-muted">Meta <strong id="proj-goal-amount" class="sensitive-val text-white font-semibold tabular-nums">R$ 50.000,00</strong></span>
              <strong id="proj-goal-eta" class="text-emerald-300 tabular-nums">Calculando horizonte...</strong>
            </div>
          </div>

          <div class="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-ink-muted">
            <span class="flex items-center gap-1.5"><i class="w-3.5 h-[2px] bg-emerald-300 inline-block rounded" aria-hidden="true"></i> Tendência</span>
            <span class="flex items-center gap-1.5"><i class="w-3.5 border-t border-dashed border-ink-muted inline-block" aria-hidden="true"></i> Investido</span>
            <span class="flex items-center gap-1.5"><i class="w-3.5 border-t border-dashed border-white/70 inline-block" aria-hidden="true"></i> Meta</span>
            <span class="flex items-center gap-1.5"><i class="w-2 h-2 bg-emerald-500/60 inline-block rounded-sm" aria-hidden="true"></i> Aportes</span>
            <span class="flex items-center gap-1.5"><i class="w-2 h-2 bg-white/25 inline-block rounded-sm" aria-hidden="true"></i> Retiradas</span>
          </div>

          <div class="flex flex-col gap-2">
            <div id="chart-readout" aria-live="polite" class="min-h-[34px] px-3 py-2 rounded-xl bg-white/[0.03] border border-ink-line text-[11px] sm:text-xs text-ink-muted tabular-nums truncate">Passe o cursor ou toque no gráfico</div>
            <svg id="growth-svg" viewBox="0 0 800 250" class="w-full h-56 sm:h-72 overflow-visible select-none touch-none" role="img" aria-label="Gráfico de projeção do patrimônio">
              <defs>
                <linearGradient id="studioArea" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#34d399" stop-opacity="0.22" />
                  <stop offset="100%" stop-color="#34d399" stop-opacity="0" />
                </linearGradient>
              </defs>
              <g id="chart-grid"></g>
              <g id="chart-bars"></g>
              <path id="chart-area" fill="url(#studioArea)" />
              <path id="chart-invested" fill="none" stroke="#5d686c" stroke-width="1.4" stroke-dasharray="4 4" />
              <line id="goal-line" x1="58" y1="0" x2="784" y2="0" stroke="rgba(255,255,255,0.55)" stroke-width="1" stroke-dasharray="4 4" class="hidden" />
              <text id="goal-line-label" x="782" y="0" text-anchor="end" fill="rgba(255,255,255,0.75)" font-size="10" font-weight="600" class="hidden">Meta</text>
              <path id="chart-total" fill="none" stroke="#6ee7b7" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" class="line-animated" />
              <line id="hover-line" x1="0" y1="16" x2="0" y2="220" stroke="rgba(255,255,255,0.3)" stroke-width="1" class="hidden" />
              <circle id="hover-dot" cx="0" cy="0" r="5" fill="#a7f3d0" stroke="#07090b" stroke-width="2.5" class="hidden" />
              <rect id="chart-hit" x="58" y="16" width="724" height="204" fill="transparent" class="cursor-crosshair" />
            </svg>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div class="p-4 rounded-2xl glass-sub flex flex-col gap-2.5">
              <div class="flex items-center justify-between text-xs">
                <label for="sim-extra-slider" class="text-ink-muted">Ajuste mensal extra na tendência</label>
                <strong id="sim-extra-label" class="text-white font-semibold tabular-nums">R$ 0,00</strong>
              </div>
              <input id="sim-extra-slider" type="range" min="-2000" max="5000" step="50" value="0" class="w-full" />
              <div class="flex justify-between text-[10px] text-ink-muted/70 tabular-nums">
                <span>-R$ 2 mil</span><span>+R$ 5 mil</span>
              </div>
            </div>

            <div class="p-4 rounded-2xl glass-sub flex flex-col gap-2.5">
              <label for="sim-fgts-input" class="text-xs text-ink-muted">Aporte mensal extra FGTS / previdência (R$)</label>
              <input id="sim-fgts-input" type="number" inputmode="decimal" min="0" step="10" placeholder="0,00" class="field px-3.5 py-2.5 rounded-xl text-[13px] font-semibold tabular-nums" />
            </div>
          </div>

          <div class="overflow-x-auto">
            <table class="w-full min-w-[420px] text-left border-collapse text-xs">
              <thead>
                <tr class="border-b border-ink-line text-ink-muted">
                  <th scope="col" class="py-2.5 font-medium">Prazo</th>
                  <th scope="col" class="py-2.5 font-medium text-right">Base + Aportes</th>
                  <th scope="col" class="py-2.5 font-medium text-right">Juros</th>
                  <th scope="col" class="py-2.5 font-medium text-right">Tendência</th>
                </tr>
              </thead>
              <tbody id="milestones-body" class="divide-y divide-white/[0.05] tabular-nums"></tbody>
            </table>
          </div>
        </div>
      </section>

    </main>

    <!-- MOBILE BOTTOM TAB BAR -->
    <nav aria-label="Seções" class="md:hidden fixed inset-x-0 bottom-0 z-30 px-4 pb-[calc(env(safe-area-inset-bottom)+12px)] pointer-events-none">
      <div class="pointer-events-auto mx-auto max-w-sm grid grid-cols-4 h-16 rounded-[22px] bg-ink-850/75 backdrop-blur-2xl backdrop-saturate-150 border border-ink-line shadow-[0_18px_40px_-12px_rgba(0,0,0,0.85)]">
        <button onclick="setActiveTab('resumo')" data-tab="resumo" class="mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors">
          <svg class="w-[22px] h-[22px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M11 3.055A9.001 9.001 0 1020.945 13H11V3.055z" />
            <path stroke-linecap="round" stroke-linejoin="round" d="M20.488 9H15V3.512A9.025 9.025 0 0120.488 9z" />
          </svg>
          <span>Resumo</span>
        </button>

        <button onclick="setActiveTab('carteira')" data-tab="carteira" class="mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors">
          <svg class="w-[22px] h-[22px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
          </svg>
          <span>Carteira</span>
        </button>

        <button onclick="setActiveTab('extrato')" data-tab="extrato" class="mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors">
          <svg class="w-[22px] h-[22px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
          <span>Extrato</span>
        </button>

        <button onclick="setActiveTab('projecao')" data-tab="projecao" class="mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors">
          <svg class="w-[22px] h-[22px]" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" aria-hidden="true">
            <path stroke-linecap="round" stroke-linejoin="round" d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
          </svg>
          <span>Projeção</span>
        </button>
      </div>
    </nav>
  </div>

  <!-- MODALS -->
  <div id="settings-modal" class="modal-root fixed inset-0 z-40 hidden items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="settings-title">
    <div class="modal-sheet w-full max-w-md rounded-t-[30px] sm:rounded-[28px] p-6 flex flex-col gap-5 max-h-[90vh] overflow-y-auto">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="flex items-center justify-between">
        <h3 id="settings-title" class="text-lg font-semibold tracking-tight text-white">Ajustes</h3>
        <button onclick="closeModal('settings-modal')" aria-label="Fechar" class="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/10 flex items-center justify-center text-ink-soft hover:text-white transition-colors">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <div class="flex flex-col gap-2">
        <span class="eyebrow px-1">Aparência</span>
        <div class="rounded-2xl glass-sub p-3.5 flex items-center justify-between gap-3">
          <div class="flex flex-col gap-0.5">
            <span id="theme-switch-label" class="text-[13px] font-medium text-white">Modo claro</span>
            <span class="text-[11px] text-ink-muted">Salvo apenas neste dispositivo</span>
          </div>
          <button id="theme-switch" type="button" role="switch" aria-checked="false" aria-labelledby="theme-switch-label" onclick="toggleTheme()" class="theme-switch">
            <span aria-hidden="true"></span>
          </button>
        </div>
      </div>

      <div class="flex flex-col gap-2">
        <span class="eyebrow px-1">Cálculo</span>
        <div class="rounded-2xl glass-sub divide-y divide-white/[0.06]">
          <div class="p-3.5 flex items-center justify-between gap-3">
            <div class="flex flex-col gap-0.5">
              <label for="settings-cdi-input" class="text-[13px] font-medium text-white">Taxa CDI anual</label>
              <span class="text-[11px] text-ink-muted">Base de cálculo dos ativos atrelados ao CDI</span>
            </div>
            <div class="flex items-center gap-1.5">
              <input id="settings-cdi-input" type="number" inputmode="decimal" step="0.05" min="0" max="50" onchange="updateCdiRate(this.value)" class="field w-20 px-2.5 py-1.5 rounded-xl text-right text-sm font-semibold text-emerald-300 tabular-nums" />
              <span class="text-xs text-ink-muted">%</span>
            </div>
          </div>

          <div class="p-3.5 flex items-center justify-between gap-3">
            <div class="flex flex-col gap-0.5">
              <div class="text-[13px] font-medium text-white">Descontar Imposto de Renda</div>
              <div class="text-[11px] text-ink-muted">Exibir rendimento líquido de IR</div>
            </div>
            <button id="settings-tax-btn" type="button" onclick="toggleTaxMode()" class="px-3.5 py-1.5 rounded-full text-xs font-semibold transition-colors">
              Líquido
            </button>
          </div>

          <button type="button" onclick="advanceOneBusinessDay(); closeModal('settings-modal');" class="w-full p-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02] transition-colors">
            <div class="flex flex-col gap-0.5">
              <div class="text-[13px] font-medium text-white">Avançar 1 dia útil</div>
              <div class="text-[11px] text-ink-muted">Aplicar juros compostos diários nos saldos</div>
            </div>
            <span class="text-xs font-semibold text-emerald-300 tabular-nums">+1 d.u.</span>
          </button>
        </div>
      </div>

      <div class="flex flex-col gap-2">
        <span class="eyebrow px-1">Carteira e backup</span>
        <div class="rounded-2xl glass-sub divide-y divide-white/[0.06]">
          <button type="button" onclick="exportTemplateJSON()" class="w-full p-3.5 flex items-center justify-between gap-3 text-left hover:bg-white/[0.02] transition-colors">
            <div class="flex flex-col gap-0.5">
              <div class="text-[13px] font-medium text-white">Exportar modelo (sem saldos)</div>
              <div class="text-[11px] text-ink-muted">Estrutura, taxas e meta para montar a conta de outro cliente</div>
            </div>
            <svg class="w-4 h-4 text-ink-muted shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" d="M9 5l7 7-7 7" /></svg>
          </button>

          <div class="grid grid-cols-2 divide-x divide-white/[0.06]">
            <button type="button" onclick="exportJSON()" class="py-3.5 px-4 text-[13px] font-medium text-white hover:bg-white/[0.02] transition-colors">
              Exportar JSON
            </button>
            <label class="py-3.5 px-4 text-[13px] font-medium text-white text-center cursor-pointer hover:bg-white/[0.02] transition-colors">
              Importar JSON
              <input type="file" accept=".json" onchange="importJSON(event)" class="hidden" />
            </label>
          </div>
        </div>
      </div>

      <button type="button" onclick="resetWalletToZero()" class="w-full py-3 rounded-2xl text-[13px] text-rose-300/90 hover:bg-rose-400/[0.06] font-medium transition-colors">
        Zerar saldos desta carteira
      </button>
    </div>
  </div>

  <div id="asset-modal" class="modal-root fixed inset-0 z-40 hidden items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="asset-modal-title">
    <div class="modal-sheet w-full max-w-md rounded-t-[30px] sm:rounded-[28px] p-6 flex flex-col gap-5 max-h-[90vh] overflow-y-auto">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="flex items-start justify-between gap-3">
        <div class="flex flex-col gap-1">
          <h3 id="asset-modal-title" class="text-lg font-semibold tracking-tight text-white">Ativo</h3>
          <p id="asset-modal-sub" class="text-xs text-ink-muted">Detalhes</p>
        </div>
        <button onclick="closeModal('asset-modal')" aria-label="Fechar" class="w-8 h-8 shrink-0 rounded-full bg-white/[0.06] hover:bg-white/10 flex items-center justify-center text-ink-soft hover:text-white transition-colors">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>

      <div id="am-mode-tabs" class="grid grid-cols-3 gap-1 p-1 rounded-full bg-white/[0.04] border border-ink-line text-xs font-medium">
        <button type="button" onclick="setAssetModalMode('deposit')" id="am-tab-deposit" class="py-1.5 rounded-full transition-all">+ Aporte</button>
        <button type="button" onclick="setAssetModalMode('withdraw')" id="am-tab-withdraw" class="py-1.5 rounded-full transition-all">- Resgate</button>
        <button type="button" onclick="setAssetModalMode('edit')" id="am-tab-edit" class="py-1.5 rounded-full transition-all">Editar</button>
      </div>

      <form onsubmit="handleAssetModalSubmit(event)" class="flex flex-col gap-4">
        <input type="hidden" id="am-id" />
        <input type="hidden" id="am-mode" value="deposit" />

        <div id="am-move-group" class="flex flex-col gap-2">
          <label id="am-move-label" for="am-amount" class="eyebrow">Valor (R$)</label>
          <input id="am-amount" type="number" inputmode="decimal" step="0.01" min="0.01" placeholder="0,00" class="field px-4 py-3.5 rounded-2xl text-2xl font-semibold tracking-tight tabular-nums" />
          <p class="text-[11px] text-ink-muted">Saldo atual <strong id="am-cur-bal" class="text-white font-semibold tabular-nums">R$ 0,00</strong></p>
        </div>

        <div id="am-edit-group" class="hidden flex flex-col gap-3.5">
          <div id="am-identity-group" class="hidden flex flex-col gap-3">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="flex flex-col gap-1.5">
                <label for="am-edit-inst" class="eyebrow">Banco / Instituição</label>
                <input id="am-edit-inst" type="text" maxlength="24" placeholder="Ex: Inter, PicPay, Nubank" class="field px-3 py-2.5 rounded-xl text-[13px] font-medium" />
              </div>
              <div class="flex flex-col gap-1.5">
                <label for="am-edit-name" class="eyebrow">Produto / Investimento</label>
                <input id="am-edit-name" type="text" maxlength="36" placeholder="Ex: CDB Liquidez Diária" class="field px-3 py-2.5 rounded-xl text-[13px]" />
              </div>
            </div>
          </div>

          <div class="flex flex-col gap-1.5">
            <span class="eyebrow">Identidade visual (cor do banco)</span>
            <div id="am-color-presets" class="flex flex-wrap items-center gap-1.5"></div>
            <div class="flex items-center gap-2 pt-0.5">
              <input id="am-edit-color" type="color" value="#10b981" aria-label="Cor personalizada" class="w-9 h-9 rounded-lg bg-transparent border border-ink-line cursor-pointer shrink-0" />
              <span class="text-[11px] text-ink-muted">Usada na rosca, legenda, cards e extrato</span>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1.5">
              <label for="am-edit-bal" class="eyebrow">Saldo atual (R$)</label>
              <input id="am-edit-bal" type="number" inputmode="decimal" step="0.01" min="0" class="field px-3 py-2.5 rounded-xl text-sm font-semibold tabular-nums" />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="am-edit-rate-type" class="eyebrow">Tipo de rendimento</label>
              <select id="am-edit-rate-type" onchange="syncAssetRateLabels()" class="field px-3 py-2.5 rounded-xl text-[13px]">
                <option value="cdi">% do CDI</option>
                <option value="fixed_annual">Taxa fixa anual (% a.a.)</option>
              </select>
            </div>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1.5">
              <label id="am-edit-rate-lbl" for="am-edit-rate" class="eyebrow">% do CDI</label>
              <input id="am-edit-rate" type="number" inputmode="decimal" step="0.1" min="0" class="field px-3 py-2.5 rounded-xl text-sm font-semibold tabular-nums" />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="am-edit-ir" class="eyebrow">Alíquota de IR</label>
              <select id="am-edit-ir" class="field px-3 py-2.5 rounded-xl text-[13px]">
                <option value="0.225">22,5% (Até 180 dias)</option>
                <option value="0.20">20,0% (181 a 360 dias)</option>
                <option value="0.175">17,5% (361 a 720 dias)</option>
                <option value="0.15">15,0% (Acima de 720 dias)</option>
                <option value="0">0,0% (Isento)</option>
              </select>
            </div>
          </div>

          <div id="am-cap-group" class="grid grid-cols-2 gap-3">
            <div class="flex flex-col gap-1.5">
              <label for="am-edit-cap" class="eyebrow">Teto de aporte (R$)</label>
              <input id="am-edit-cap" type="number" inputmode="decimal" step="100" min="0" placeholder="Sem teto" class="field px-3 py-2.5 rounded-xl text-[13px] font-semibold tabular-nums" />
            </div>
            <div class="flex flex-col gap-1.5">
              <label for="am-edit-excess" class="eyebrow">Taxa excedente (% CDI)</label>
              <input id="am-edit-excess" type="number" inputmode="decimal" step="0.5" min="0" placeholder="100" class="field px-3 py-2.5 rounded-xl text-[13px] font-semibold tabular-nums" />
            </div>
          </div>

          <button id="am-delete-btn" type="button" onclick="deleteCurrentAsset()" class="hidden w-full py-2.5 rounded-xl text-xs font-medium text-rose-300 hover:bg-rose-400/10 transition-colors">
            Remover este ativo da carteira
          </button>
        </div>

        <button type="submit" class="btn-primary w-full py-3.5 rounded-2xl text-[13px]">Confirmar</button>
      </form>
    </div>
  </div>

  <div id="goal-modal" class="modal-root fixed inset-0 z-40 hidden items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="goal-title">
    <div class="modal-sheet w-full max-w-sm rounded-t-[30px] sm:rounded-[28px] p-6 flex flex-col gap-5">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="flex items-center justify-between">
        <h3 id="goal-title" class="text-lg font-semibold tracking-tight text-white">Meta Patrimonial</h3>
        <button onclick="closeModal('goal-modal')" aria-label="Fechar" class="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/10 flex items-center justify-center text-ink-soft hover:text-white transition-colors">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <form onsubmit="handleGoalSubmit(event)" class="flex flex-col gap-4">
        <label for="goal-input" class="sr-only">Valor da meta em reais</label>
        <input id="goal-input" type="number" inputmode="decimal" step="100" min="100" required class="field px-4 py-3.5 rounded-2xl text-2xl font-semibold tracking-tight tabular-nums" />
        <button type="submit" class="btn-primary w-full py-3.5 rounded-2xl text-[13px]">Salvar Meta</button>
      </form>
    </div>
  </div>

  <div id="name-modal" class="modal-root fixed inset-0 z-40 hidden items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="name-title">
    <div class="modal-sheet w-full max-w-sm rounded-t-[30px] sm:rounded-[28px] p-6 flex flex-col gap-5">
      <div class="sheet-grabber" aria-hidden="true"></div>
      <div class="flex items-center justify-between">
        <h3 id="name-title" class="text-lg font-semibold tracking-tight text-white">Nome da Carteira / Cliente</h3>
        <button onclick="closeModal('name-modal')" aria-label="Fechar" class="w-8 h-8 rounded-full bg-white/[0.06] hover:bg-white/10 flex items-center justify-center text-ink-soft hover:text-white transition-colors">
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
        </button>
      </div>
      <form onsubmit="handleNameSubmit(event)" class="flex flex-col gap-4">
        <label for="wallet-name-input" class="sr-only">Nome da carteira</label>
        <input id="wallet-name-input" type="text" maxlength="28" required placeholder="Ex: Cliente A" class="field px-4 py-3 rounded-2xl text-sm font-medium" />
        <button type="submit" class="btn-primary w-full py-3.5 rounded-2xl text-[13px]">Salvar Nome</button>
      </form>
    </div>
  </div>

  <script src="calc.js"></script>

  <script type="module">
    import { initializeApp, getApps } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
    import { getFirestore, doc, getDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
    import { getAuth, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

    const FIREBASE_CONFIG = {
      apiKey: "AIzaSyB-eAiluMilcQSf5PdKVMhBQs_A3_uI9MI",
      authDomain: "patrimonio-d3dd0.firebaseapp.com",
      projectId: "patrimonio-d3dd0",
      storageBucket: "patrimonio-d3dd0.firebasestorage.app",
      messagingSenderId: "321245694333",
      appId: "1:321245694333:web:7c3eba594952e01ddba414",
      measurementId: "G-ED9V9LMVN2"
    };

    const app = getApps().length ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
    const db = getFirestore(app);
    const auth = getAuth(app);

    window._fb = { db, auth, doc, getDoc, setDoc, onSnapshot, createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut, unsub: null };

    onAuthStateChanged(auth, (user) => {
      if (window.handleAuthState) window.handleAuthState(user);
    });
  </script>

  <script>
    const BANK_IDENTITY_PRESETS = [
      { label: 'Inter', color: '#f97316' },
      { label: 'PicPay', color: '#10b981' },
      { label: 'Nubank', color: '#a855f7' },
      { label: 'FGTS', color: '#6366f1' },
      { label: 'Itaú', color: '#fb923c' },
      { label: 'BTG', color: '#38bdf8' },
      { label: 'Mercado Pago', color: '#0ea5e9' },
      { label: 'Caixa', color: '#2563eb' }
    ];

    function getDefaultPresetAssets() {
      return [
        {
          id: 'inter-cdb',
          institution: 'Inter',
          name: 'CDB Liquidez Diária',
          balance: 0,
          rateType: 'cdi',
          rateValue: 100,
          capAmount: 0,
          excessRateValue: 100,
          irRate: 0.175,
          monthlyPlan: 0,
          color: '#f97316'
        },
        {
          id: 'picpay-porquinho',
          institution: 'PicPay',
          name: 'Cofrinho Turbinado',
          balance: 0,
          rateType: 'cdi',
          rateValue: 121,
          capAmount: 10000,
          excessRateValue: 100,
          irRate: 0.20,
          monthlyPlan: 0,
          color: '#10b981'
        },
        {
          id: 'fgts-conta',
          institution: 'FGTS',
          name: '3% a.a. + TR (Isento)',
          balance: 0,
          rateType: 'fixed_annual',
          rateValue: 4.50,
          capAmount: 0,
          excessRateValue: 0,
          irRate: 0,
          monthlyPlan: 0,
          color: '#818cf8'
        }
      ];
    }

    function createEmptyWallet(name = 'Minha Carteira', mode = 'clean') {
      return {
        walletName: name,
        cdiAnnual: 14.65,
        netMode: true,
        goalTarget: 50000,
        horizonYears: 5,
        simMonthlyExtra: 0,
        simFgtsMonthly: 0,
        lastAccrual: PatrimonioCalc.addDaysISO(localISODate(), -1),
        autoAccrual: true,
        updatedAt: Date.now(),
        transactions: [],
        assets: mode === 'preset' ? getDefaultPresetAssets() : []
      };
    }

    let currentUid = null;
    let authMode = 'login';
    let pendingWalletInit = null;
    let unlocking = false;
    let state = createEmptyWallet('Minha Carteira', 'clean');
    let activeTab = 'resumo';
    let historyFilter = 'all';
    let valuesHidden = false;
    let currentSimData = null;
    let isRemoteSyncing = false;

    const brlFmt = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
    const formatBRL = (v) => brlFmt.format(v || 0);
    const formatPct = (d, digits = 2) => (d * 100).toFixed(digits).replace('.', ',') + '%';

    function inferColorByInstitution(inst = '') {
      const k = inst.trim().toLowerCase();
      if (k.includes('inter')) return '#f97316';
      if (k.includes('picpay')) return '#10b981';
      if (k.includes('nubank') || k.includes('nu ')) return '#a855f7';
      if (k.includes('fgts') || k.includes('caixa')) return '#6366f1';
      if (k.includes('itau') || k.includes('itaú')) return '#fb923c';
      if (k.includes('btg')) return '#38bdf8';
      if (k.includes('mercado')) return '#0ea5e9';
      return '#34d399';
    }

    const toneOf = (assetOrId) => {
      if (typeof assetOrId === 'object' && assetOrId?.color) return assetOrId.color;
      const found = state.assets.find(a => a.id === assetOrId);
      if (found?.color) return found.color;
      return '#34d399';
    };

    let chartViewW = 800;

    function localISODate() {
      const d = new Date();
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      return d.toISOString().slice(0, 10);
    }

    function renderColorPresets(selectedColor) {
      const wrap = document.getElementById('am-color-presets');
      wrap.innerHTML = BANK_IDENTITY_PRESETS.map(p => {
        const active = p.color.toLowerCase() === (selectedColor || '').toLowerCase();
        return `
          <button
            type="button"
            onclick="selectPresetColor('${p.color}')"
            class="px-2.5 py-1 rounded-full text-[11px] font-medium flex items-center gap-1.5 border transition-all ${active ? 'bg-white/[0.12] border-white/40 text-white' : 'bg-white/[0.03] border-ink-line text-ink-soft hover:text-white'}"
          >
            <span class="w-2 h-2 rounded-full shrink-0" style="background:${p.color}"></span>
            <span>${p.label}</span>
          </button>
        `;
      }).join('');
    }

    function selectPresetColor(hex) {
      document.getElementById('am-edit-color').value = hex;
      renderColorPresets(hex);
    }

    const AUTH_EMAIL_SUFFIX = '@patrimonio-d3dd0.firebaseapp.com';
    const normalizeUsername = (raw) => String(raw || '').trim().toLowerCase();
    const isValidUsername = (u) => /^[a-z0-9._-]{3,24}$/.test(u);
    const usernameToEmail = (u) => u + AUTH_EMAIL_SUFFIX;

    function authErrorMessage(err) {
      switch (err && err.code) {
        case 'auth/invalid-credential':
        case 'auth/invalid-login-credentials':
        case 'auth/wrong-password':
        case 'auth/user-not-found':
          return 'Usuário ou senha incorretos.';
        case 'auth/email-already-in-use':
          return 'Esse usuário já existe. Escolha outro ou entre.';
        case 'auth/weak-password':
          return 'Senha fraca. Use pelo menos 8 caracteres.';
        case 'auth/too-many-requests':
          return 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
        case 'auth/network-request-failed':
          return 'Sem conexão. Verifique a internet.';
        default:
          return 'Não foi possível entrar. Código: ' + ((err && err.code) || (err && err.message) || 'desconhecido');
      }
    }

    function showLockError(msg) {
      const el = document.getElementById('lock-error');
      el.textContent = msg;
      el.classList.remove('hidden');
    }

    function setLockBusy(busy, text) {
      const btn = document.getElementById('lock-submit-btn');
      btn.disabled = busy;
      document.getElementById('lock-btn-text').textContent =
        text || (authMode === 'register' ? 'Criar conta' : 'Entrar');
    }

    function toggleAuthMode(forceMode) {
      authMode = forceMode || (authMode === 'login' ? 'register' : 'login');
      const reg = authMode === 'register';
      document.getElementById('new-wallet-fields').classList.toggle('hidden', !reg);
      document.getElementById('lock-pass-input').setAttribute('autocomplete', reg ? 'new-password' : 'current-password');
      document.getElementById('lock-btn-text').textContent = reg ? 'Criar conta' : 'Entrar';
      document.getElementById('lock-mode-toggle').textContent = reg ? 'Já tenho conta. Entrar' : 'Não tem conta? Criar conta';
      document.getElementById('lock-subtitle').textContent = reg
        ? 'Escolha um usuário (letras, números, ponto, hífen) e uma senha de 8+ caracteres. Cada conta tem sua carteira isolada.'
        : 'Entre com seu usuário e senha, ou crie uma conta.';
      document.getElementById('lock-error').classList.add('hidden');
    }

    async function handleLockSubmit(e) {
      e.preventDefault();
      document.getElementById('lock-error').classList.add('hidden');

      const username = normalizeUsername(document.getElementById('lock-user-input').value);
      const password = document.getElementById('lock-pass-input').value;

      if (!isValidUsername(username)) {
        showLockError('Usuário: 3 a 24 caracteres (letras, números, ponto, hífen ou _).');
        return;
      }
      if (!password) {
        showLockError('Digite a senha.');
        return;
      }
      if (!window._fb?.auth) {
        showLockError('Conectando ao servidor, tente novamente em 1 segundo.');
        return;
      }

      const registering = authMode === 'register';
      if (registering) {
        if (password.length < 8) {
          showLockError('Use uma senha com pelo menos 8 caracteres.');
          return;
        }
        if (password !== document.getElementById('lock-confirm-input').value) {
          showLockError('As senhas não coincidem.');
          return;
        }
        pendingWalletInit = {
          name: document.getElementById('lock-name-input').value.trim().slice(0, 28) || 'Minha Carteira',
          mode: document.getElementById('lock-base-mode').value === 'preset' ? 'preset' : 'clean'
        };
      }

      setLockBusy(true, registering ? 'Criando conta...' : 'Entrando...');
      try {
        const fb = window._fb;
        if (registering) {
          await fb.createUserWithEmailAndPassword(fb.auth, usernameToEmail(username), password);
        } else {
          await fb.signInWithEmailAndPassword(fb.auth, usernameToEmail(username), password);
        }
      } catch (err) {
        console.error(err);
        pendingWalletInit = null;
        showLockError(authErrorMessage(err));
        setLockBusy(false);
      }
    }

    async function handleAuthState(user) {
      if (!user) {
        showLockScreen();
        return;
      }
      if (unlocking || currentUid === user.uid) return;
      unlocking = true;
      try {
        const docRef = window._fb.doc(window._fb.db, 'wallets', user.uid);
        const snap = await window._fb.getDoc(docRef);
        if (snap.exists()) {
          state = mergeStateWithDefaults(snap.data());
        } else {
          const init = pendingWalletInit || { name: 'Minha Carteira', mode: 'clean' };
          state = createEmptyWallet(init.name, init.mode);
          await window._fb.setDoc(docRef, state);
        }
        pendingWalletInit = null;
        finishUnlock(user.uid, docRef);
      } catch (err) {
        console.error(err);
        showLockError('Não foi possível carregar a carteira. Verifique sua conexão e as regras do Firestore.');
        setLockBusy(false);
        window._fb.signOut(window._fb.auth).catch(() => {});
      } finally {
        unlocking = false;
      }
    }

    const SAFE_COLOR = /^#[0-9a-fA-F]{6}$/;
    const finiteOr = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
    const safeId = (v, fallback) => {
      const s = String(v ?? '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
      return s || fallback;
    };
    const isoFromTimestamp = (ts) => {
      const d = new Date(ts);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      return d.toISOString().slice(0, 10);
    };

    function mergeStateWithDefaults(remote) {
      remote = remote || {};
      const walletName = String(remote.walletName || 'Minha Carteira').trim().slice(0, 28) || 'Minha Carteira';
      const base = createEmptyWallet(walletName, 'clean');

      const assets = Array.isArray(remote.assets)
        ? remote.assets.map((a, idx) => {
            const institution = String(a.institution || 'Instituição').slice(0, 40);
            const rType = PatrimonioCalc.normalizeRateType(a.rateType);
            return {
              id: safeId(a.id, `asset-${idx}-${Date.now()}`),
              institution,
              name: String(a.name || 'Investimento').slice(0, 60),
              balance: finiteOr(a.balance, 0),
              rateType: rType,
              rateValue: finiteOr(a.rateValue ?? 100, 100),
              capAmount: finiteOr(a.capAmount, 0),
              excessRateValue: finiteOr(a.excessRateValue ?? 100, 100),
              irRate: finiteOr(a.irRate ?? 0.15, 0.15),
              monthlyPlan: finiteOr(a.monthlyPlan, 0),
              color: SAFE_COLOR.test(String(a.color || '')) ? a.color : inferColorByInstitution(institution)
            };
          })
        : [];

      const transactions = Array.isArray(remote.transactions)
        ? remote.transactions.map((t, i) => ({
            id: safeId(t.id, `tx-${i}-${Date.now()}`),
            assetId: safeId(t.assetId, ''),
            institution: String(t.institution || '').slice(0, 40),
            color: SAFE_COLOR.test(String(t.color || '')) ? t.color : '#34d399',
            type: t.type === 'withdraw' ? 'withdraw' : 'deposit',
            amount: finiteOr(t.amount, 0),
            date: /^\d{4}-\d{2}-\d{2}$/.test(String(t.date || '')) ? t.date : localISODate(),
            note: String(t.note || '').slice(0, 200)
          }))
        : [];

      let lastAccrual = base.lastAccrual;
      if (PatrimonioCalc.parseISO(remote.lastAccrual)) lastAccrual = remote.lastAccrual;
      else if (Number.isFinite(Number(remote.updatedAt)) && Number(remote.updatedAt) > 0) lastAccrual = isoFromTimestamp(Number(remote.updatedAt));

      return {
        ...base,
        ...remote,
        walletName,
        cdiAnnual: finiteOr(remote.cdiAnnual, base.cdiAnnual),
        netMode: remote.netMode !== false,
        goalTarget: finiteOr(remote.goalTarget, base.goalTarget),
        horizonYears: [1, 2, 5, 10].includes(Number(remote.horizonYears)) ? Number(remote.horizonYears) : base.horizonYears,
        simMonthlyExtra: finiteOr(remote.simMonthlyExtra, 0),
        simFgtsMonthly: finiteOr(remote.simFgtsMonthly, 0),
        updatedAt: finiteOr(remote.updatedAt, Date.now()),
        autoAccrual: remote.autoAccrual !== false,
        lastAccrual,
        assets,
        transactions
      };
    }

    function finishUnlock(uid, docRef) {
      currentUid = uid;
      historyFilter = 'all';

      accrueToToday();
      renderAll();

      if (window._fb.unsub) window._fb.unsub();
      window._fb.unsub = window._fb.onSnapshot(docRef, (snap) => {
        if (!snap.exists() || isRemoteSyncing) return;
        const remote = snap.data();
        if (remote.updatedAt && remote.updatedAt !== state.updatedAt) {
          state = mergeStateWithDefaults(remote);
          renderAll();
        }
      });

      document.body.classList.remove('app-locked');
      document.getElementById('app-shell').inert = false;
      document.getElementById('lock-screen').classList.add('hidden');
      ['lock-user-input', 'lock-pass-input', 'lock-confirm-input', 'lock-name-input'].forEach(id => {
        document.getElementById(id).value = '';
      });
      toggleAuthMode('login');
      setLockBusy(false);
    }

    function lockApp() {
      if (window._fb?.auth) {
        window._fb.signOut(window._fb.auth).catch(console.error);
      } else {
        showLockScreen();
      }
    }

    function showLockScreen() {
      if (window._fb?.unsub) {
        window._fb.unsub();
        window._fb.unsub = null;
      }
      currentUid = null;
      state = createEmptyWallet('Minha Carteira', 'clean');
      renderAll();

      document.getElementById('lock-screen').classList.remove('hidden');
      document.body.classList.add('app-locked');
      document.getElementById('app-shell').inert = true;
      document.getElementById('lock-pass-input').value = '';
      document.getElementById('lock-confirm-input').value = '';
      setLockBusy(false);
    }

    document.addEventListener('visibilitychange', () => {
      if (!currentUid) return;
      if (document.hidden) {
        if (!valuesHidden) toggleValuesMask();
      } else {
        accrueToToday();
      }
    });
    setInterval(() => { if (currentUid && !document.hidden) accrueToToday(); }, 30 * 60 * 1000);

    function accrueToToday() {
      if (!currentUid || state.autoAccrual === false) return;
      const C = PatrimonioCalc;
      const today = localISODate();
      const yesterday = C.addDaysISO(today, -1);
      if (!C.parseISO(state.lastAccrual)) state.lastAccrual = yesterday;
      if (state.lastAccrual >= yesterday) return;

      const days = C.pendingBusinessDays(state.lastAccrual, today);
      let gain = 0;
      if (days.length && state.assets.length) {
        gain = C.accrueBusinessDays(state.assets, days.length, state.cdiAnnual, state.netMode);
      }
      state.lastAccrual = yesterday;
      renderAll();
      const msg = days.length && state.assets.length
        ? `Rendimento de ${days.length} ${days.length === 1 ? 'dia útil' : 'dias úteis'}: +${formatBRL(gain)}`
        : null;
      saveToCloud(msg);
    }

    async function saveToCloud(toastMsg = null) {
      if (!currentUid || !window._fb?.db) return;
      state.updatedAt = Date.now();
      if (toastMsg) showToast(toastMsg);

      try {
        isRemoteSyncing = true;
        const dot = document.getElementById('cloud-dot');
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-300 shrink-0 sync-pulse';
        const docRef = window._fb.doc(window._fb.db, 'wallets', currentUid);
        await window._fb.setDoc(docRef, state);
        if (dot) dot.className = 'w-2 h-2 rounded-full bg-emerald-400 shrink-0';
      } catch (err) {
        console.error(err);
        showToast('Falha ao sincronizar');
      } finally {
        isRemoteSyncing = false;
      }
    }

    function getAssetDailyGainAndRates(asset) {
      return PatrimonioCalc.assetDailyGainAndRates(asset, state.cdiAnnual, state.netMode);
    }

    function computeHistoricalContributionTrend() {
      const planSum = state.assets.reduce((s, a) => s + (a.monthlyPlan || 0), 0);
      const t = PatrimonioCalc.contributionTrend(state.transactions, planSum, localISODate());

      let sourceLabel;
      if (t.source === 'history') {
        sourceLabel = `Média líquida (${t.monthsCovered}m): ${formatBRL(t.avgMonthlyNet)}/mês • Bruto: ${formatBRL(t.avgMonthlyDeposit)}/mês`;
      } else if (t.source === 'plan') {
        sourceLabel = `Histórico curto • usando o plano mensal: ${formatBRL(t.avgMonthlyNet)}/mês`;
      } else if (t.source === 'short') {
        sourceLabel = 'Histórico curto (menos de 2 meses) • defina o plano mensal para projetar';
      } else {
        sourceLabel = 'Sem aportes anteriores registrados • Tendência em R$ 0,00/mês';
      }
      return { ...t, sourceLabel };
    }

    function renderAll() {
      renderHeaderAndTabs();
      renderSummary();
      renderAssets();
      renderExtrato();
      renderProjection();
    }

    function renderHeaderAndTabs() {
      document.getElementById('wallet-title-display').textContent = state.walletName || 'Minha Carteira';
      document.getElementById('settings-cdi-input').value = state.cdiAnnual;

      const taxBtn = document.getElementById('settings-tax-btn');
      if (state.netMode) {
        taxBtn.textContent = 'Líquido (c/ IR)';
        taxBtn.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold bg-emerald-400 text-emerald-950 transition-colors whitespace-nowrap';
        document.getElementById('tax-badge-text').textContent = 'Patrimônio líquido de IR';
      } else {
        taxBtn.textContent = 'Bruto';
        taxBtn.className = 'px-3.5 py-1.5 rounded-full text-xs font-semibold bg-white/10 text-white transition-colors whitespace-nowrap';
        document.getElementById('tax-badge-text').textContent = 'Patrimônio bruto (sem IR)';
      }

      document.getElementById('cdi-badge-text').textContent = `CDI ${String(state.cdiAnnual).replace('.', ',')}% a.a.`;

      document.querySelectorAll('.nav-pill').forEach(btn => {
        const isActive = btn.dataset.tab === activeTab;
        btn.className = isActive
          ? 'nav-pill px-4 py-1.5 rounded-full bg-white/[0.12] text-white font-semibold shadow-sm transition-all'
          : 'nav-pill px-4 py-1.5 rounded-full text-ink-muted hover:text-white font-medium transition-all';
        btn.setAttribute('aria-current', isActive ? 'page' : 'false');
      });

      document.querySelectorAll('.mobile-tab').forEach(btn => {
        const isActive = btn.dataset.tab === activeTab;
        btn.className = isActive
          ? 'mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-semibold text-emerald-300 transition-colors'
          : 'mobile-tab flex flex-col items-center justify-center gap-1 text-[10px] font-medium text-ink-muted transition-colors';
        btn.setAttribute('aria-current', isActive ? 'page' : 'false');
      });

      document.querySelectorAll('.tab-view').forEach(sec => {
        sec.classList.toggle('hidden', sec.id !== `view-${activeTab}`);
      });

      document.querySelectorAll('.horizon-btn').forEach(btn => {
        const isActive = Number(btn.dataset.horizon) === state.horizonYears;
        btn.className = isActive
          ? 'horizon-btn px-3 py-1 rounded-full text-xs font-semibold bg-white/[0.12] text-white tabular-nums transition-all'
          : 'horizon-btn px-3 py-1 rounded-full text-xs font-medium text-ink-muted hover:text-white tabular-nums transition-all';
      });
    }

    function renderSummary() {
      let totalBal = 0;
      let totalDaily = 0;
      let totalMonthly = 0;
      let totalAnnual = 0;

      state.assets.forEach(a => {
        const info = getAssetDailyGainAndRates(a);
        totalBal += a.balance;
        totalDaily += info.dailyGain;
        totalMonthly += a.balance * info.monthlyRate;
        totalAnnual += a.balance * info.annualRate;
      });

      const banner = document.getElementById('empty-wallet-banner');
      banner.classList.toggle('hidden', state.assets.length > 0 && (totalBal > 0 || state.transactions.length > 0));
      document.getElementById('empty-wallet-desc').textContent = state.assets.length === 0
        ? 'Esta carteira está limpa. Cadastre os bancos ou investimentos desejados para começar.'
        : 'Adicione um aporte ou movimentação para ativar o ritmo e a projeção.';

      const dPct = totalBal > 0 ? totalDaily / totalBal : 0;
      const mPct = totalBal > 0 ? totalMonthly / totalBal : 0;
      const aPct = totalBal > 0 ? totalAnnual / totalBal : 0;

      document.getElementById('kpi-day').textContent = `+ ${formatBRL(totalDaily)}`;
      document.getElementById('kpi-day-pct').textContent = `${formatPct(dPct, 3)} d.u.`;
      document.getElementById('kpi-month').textContent = `+ ${formatBRL(totalMonthly)}`;
      document.getElementById('kpi-month-pct').textContent = `${formatPct(mPct, 2)} a.m. (21 d.u.)`;
      document.getElementById('kpi-year').textContent = `+ ${formatBRL(totalAnnual)}`;
      document.getElementById('kpi-year-pct').textContent = `${formatPct(aPct, 2)} a.a. (252 d.u.)`;

      const radius = 82;
      const circ = 2 * Math.PI * radius;
      let offsetAcc = 0;

      const activeSlices = state.assets.filter(a => a.balance > 0).length;
      const sliceGap = activeSlices > 1 ? 3 : 0;

      document.getElementById('donut-slices').innerHTML = state.assets.map(a => {
        const frac = totalBal > 0 ? a.balance / totalBal : 0;
        const dash = Math.max(0, frac * circ);
        const visibleDash = Math.max(0, dash - sliceGap);
        const gap = circ - visibleDash;
        const off = -offsetAcc;
        offsetAcc += dash;
        const pctStr = (frac * 100).toFixed(1).replace('.', ',') + '%';
        const tone = toneOf(a);

        return `<circle cx="110" cy="110" r="${radius}" fill="none" stroke="${tone}" stroke-width="14"
          stroke-dasharray="${visibleDash} ${gap}" stroke-dashoffset="${off}" class="donut-slice"
          onmouseenter="focusDonut('${escapeAttr(a.institution)}', '${formatBRL(a.balance)}', '${pctStr}', '${tone}')"
          onmouseleave="resetDonut(${totalBal})"
          ontouchstart="focusDonut('${escapeAttr(a.institution)}', '${formatBRL(a.balance)}', '${pctStr}', '${tone}')" />`;
      }).join('');

      resetDonut(totalBal);

      const legendEl = document.getElementById('hero-legend');
      if (state.assets.length === 0) {
        legendEl.innerHTML = `
          <div class="p-4 rounded-2xl glass-sub flex items-center justify-between gap-3">
            <span class="text-xs text-ink-muted">Nenhum banco ou ativo cadastrado ainda.</span>
            <button type="button" onclick="openCreateAssetModal()" class="text-xs font-semibold text-emerald-300 hover:underline shrink-0">+ Adicionar</button>
          </div>
        `;
      } else {
        legendEl.innerHTML = state.assets.map(a => {
          const frac = totalBal > 0 ? a.balance / totalBal : 0;
          const pct = (frac * 100).toFixed(1).replace('.', ',');
          const tone = toneOf(a);
          return `
            <button type="button" onclick="openAssetModal('${a.id}', 'deposit')" class="w-full text-left p-3 rounded-2xl hover:bg-white/[0.035] flex flex-col gap-2 transition-colors">
              <div class="flex items-center justify-between gap-3">
                <div class="flex items-center gap-2.5 min-w-0">
                  <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${tone}"></span>
                  <span class="text-[13px] font-medium text-white truncate">${escapeHtml(a.institution)}</span>
                  <span class="text-[11px] text-ink-muted truncate hidden sm:inline">• ${escapeHtml(a.name)}</span>
                </div>
                <div class="flex items-center gap-2.5 shrink-0">
                  <span class="sensitive-val text-xs text-ink-muted tabular-nums">${formatBRL(a.balance)}</span>
                  <span class="text-[13px] font-semibold tabular-nums text-white">${pct}%</span>
                </div>
              </div>
              <div class="w-full h-1 rounded-full bg-white/[0.05] overflow-hidden">
                <div class="h-full rounded-full transition-all duration-700" style="width:${(frac * 100).toFixed(2)}%;background:${tone}"></div>
              </div>
            </button>
          `;
        }).join('');
      }

      const goal = state.goalTarget || 50000;
      const pctGoal = Math.min(100, (totalBal / goal) * 100);
      const rem = Math.max(0, goal - totalBal);

      document.getElementById('goal-target-label').textContent = formatBRL(goal);
      document.getElementById('goal-pct-label').textContent = `${pctGoal.toFixed(1).replace('.', ',')}%`;
      document.getElementById('goal-bar').style.width = `${pctGoal}%`;
      document.getElementById('goal-rem-label').textContent = rem > 0 ? `Faltam ${formatBRL(rem)}` : 'Meta atingida';

      renderRhythmXRay(totalBal, totalMonthly);
    }

    function renderRhythmXRay(totalBal, estMonthlyYield) {
      const trend = computeHistoricalContributionTrend();
      const netPrincipal = Math.max(0, trend.totalDeposits - trend.totalWithdraws);
      const hasTxPrincipal = netPrincipal > 0 || totalBal > 0;
      const principalBase = netPrincipal > 0 ? Math.min(totalBal, netPrincipal) : totalBal;
      const estimatedYield = Math.max(0, totalBal - principalBase);

      const pPct = totalBal > 0 ? (principalBase / totalBal) * 100 : 0;
      const yPct = totalBal > 0 ? (estimatedYield / totalBal) * 100 : 0;

      document.getElementById('comp-principal-val').textContent = formatBRL(principalBase);
      document.getElementById('comp-principal-pct').textContent = hasTxPrincipal ? `${pPct.toFixed(0)}%` : '0%';
      document.getElementById('comp-yield-val').textContent = `+${formatBRL(estimatedYield)}`;
      document.getElementById('comp-yield-pct').textContent = totalBal > 0 ? `${yPct.toFixed(0)}%` : '0%';

      document.getElementById('comp-principal-bar').style.width = `${pPct}%`;
      document.getElementById('comp-yield-bar').style.width = `${yPct}%`;

      document.getElementById('rhythm-avg-month').textContent = formatBRL(trend.avgMonthlyNet);
      document.getElementById('rhythm-max-deposit').textContent = formatBRL(trend.maxDeposit);
      document.getElementById('rhythm-tx-count').textContent = String(trend.depositCount);

      const etaMonths = estimateMonthsToGoal(totalBal);
      const etaPill = document.getElementById('rhythm-eta-pill');
      if (totalBal >= state.goalTarget) {
        etaPill.textContent = 'Meta concluída';
      } else if (etaMonths !== null) {
        etaPill.textContent = `Meta em ~${formatMonthsLabel(etaMonths)}`;
      } else {
        etaPill.textContent = 'Adicione aportes p/ prazo';
      }

      const narr = document.getElementById('rhythm-narrative');
      if (totalBal <= 0) {
        narr.textContent = 'Cadastre seus bancos/investimentos ou aportes para ver a composição entre base e juros.';
      } else if (estMonthlyYield > 0 && trend.avgMonthlyNet > 0) {
        const ratio = ((estMonthlyYield / trend.avgMonthlyNet) * 100).toFixed(0);
        narr.textContent = `Seu rendimento mensal estimado já equivale a ${ratio}% da sua média líquida mensal.`;
      } else {
        narr.textContent = `Composição atual da carteira sob a ótica de ${state.netMode ? 'rendimento líquido' : 'rendimento bruto'}.`;
      }
    }

    function pickPrimaryTargetAsset(assetsList) {
      if (!assetsList.length) return null;
      const cdiSorted = assetsList.filter(a => a.rateType === 'cdi').sort((a, b) => b.rateValue - a.rateValue);
      return cdiSorted.length ? cdiSorted[0] : assetsList[0];
    }

    function estimateMonthsToGoal(startBalance) {
      const goal = state.goalTarget || 50000;
      if (startBalance >= goal) return 0;
      if (state.assets.length === 0) return null;

      const trend = computeHistoricalContributionTrend();
      const monthlyFlow = Math.max(0, trend.avgMonthlyNet + state.simMonthlyExtra);
      const extraFixedFlow = state.simFgtsMonthly || 0;

      let simAssets = state.assets.map(a => ({ ...a }));
      const target = pickPrimaryTargetAsset(simAssets);
      const fixedTarget = simAssets.find(a => a.rateType === 'fixed_annual') || target;

      let total = startBalance;
      if (total <= 0 && monthlyFlow <= 0 && extraFixedFlow <= 0) return null;

      for (let m = 1; m <= 360; m++) {
        simAssets.forEach(a => {
          const r = getAssetDailyGainAndRates(a);
          a.balance = a.balance * (1 + r.monthlyRate);
          if (target && a.id === target.id && monthlyFlow > 0) a.balance += monthlyFlow;
          if (fixedTarget && a.id === fixedTarget.id && extraFixedFlow > 0) a.balance += extraFixedFlow;
        });
        total = simAssets.reduce((s, a) => s + a.balance, 0);
        if (total >= goal) return m;
      }
      return null;
    }

    function formatMonthsLabel(months) {
      if (months <= 0) return '0 meses';
      if (months < 12) return `${months} ${months === 1 ? 'mês' : 'meses'}`;
      const yrs = Math.floor(months / 12);
      const remM = months % 12;
      if (remM === 0) return `${yrs} ${yrs === 1 ? 'ano' : 'anos'}`;
      return `${yrs}a ${remM}m`;
    }

    function focusDonut(name, val, pct, color) {
      document.getElementById('donut-label').textContent = name;
      document.getElementById('donut-value').textContent = val;
      const sub = document.getElementById('donut-sub');
      sub.textContent = pct;
      sub.style.color = color;
    }

    function resetDonut(total) {
      document.getElementById('donut-label').textContent = 'Total Geral';
      document.getElementById('donut-value').textContent = formatBRL(total);
      const sub = document.getElementById('donut-sub');
      sub.textContent = '100%';
      sub.style.color = 'var(--accent-text)';
    }

    function renderAssets() {
      const grid = document.getElementById('assets-grid');
      if (state.assets.length === 0) {
        grid.innerHTML = `
          <div class="md:col-span-3 rounded-[24px] glass-panel p-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
            <div class="flex flex-col gap-1">
              <div class="text-sm font-semibold text-white">Nenhum banco ou investimento ainda</div>
              <p class="text-xs text-ink-muted">Monte esta carteira livremente com as instituições e taxas que o cliente usar.</p>
            </div>
            <button type="button" onclick="openCreateAssetModal()" class="btn-primary px-4 py-2.5 rounded-xl text-xs shrink-0">+ Adicionar primeiro ativo</button>
          </div>
        `;
      } else {
        grid.innerHTML = state.assets.map(a => {
          const info = getAssetDailyGainAndRates(a);
          const rateBadge = a.rateType === 'cdi' ? `${a.rateValue}% CDI` : `${a.rateValue}% a.a.`;
          const subInfo = (a.capAmount && a.capAmount > 0)
            ? `Teto ${formatBRL(a.capAmount)}`
            : (a.irRate > 0 ? `IR ${(a.irRate * 100).toFixed(1).replace('.', ',')}%` : 'Isento de IR');

          const tone = toneOf(a);

          return `
            <article class="rounded-[24px] glass-panel p-5 flex flex-col justify-between gap-5" style="border-top: 2px solid ${tone}">
              <div class="flex flex-col gap-4">
                <div class="flex items-center justify-between gap-3">
                  <div class="flex items-center gap-2.5 min-w-0">
                    <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:${tone}"></span>
                    <span class="text-[15px] font-semibold text-white tracking-tight truncate">${escapeHtml(a.institution)}</span>
                  </div>
                  <span class="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-white/[0.05] border border-ink-line text-ink-soft tabular-nums whitespace-nowrap">${rateBadge}</span>
                </div>

                <div class="flex flex-col gap-0.5">
                  <div class="sensitive-val text-[28px] leading-tight font-semibold text-white tracking-tight tabular-nums">${formatBRL(a.balance)}</div>
                  <div class="text-[11px] text-ink-muted truncate">${escapeHtml(a.name)} • ${subInfo}</div>
                </div>

                <div class="flex items-center justify-between text-xs pt-3 border-t border-ink-line">
                  <span class="text-ink-muted">Rende / dia útil</span>
                  <span class="sensitive-val font-semibold tabular-nums" style="color:${tone}">+ ${formatBRL(info.dailyGain)}</span>
                </div>
              </div>

              <div class="grid grid-cols-3 gap-1.5">
                <button onclick="openAssetModal('${a.id}', 'deposit')" class="py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] text-white text-xs font-semibold transition-colors">+ Aporte</button>
                <button onclick="openAssetModal('${a.id}', 'withdraw')" class="py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-ink-soft text-xs font-medium transition-colors">- Resgate</button>
                <button onclick="openAssetModal('${a.id}', 'edit')" class="py-2.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] text-ink-soft hover:text-white text-xs font-medium transition-colors">Editar</button>
              </div>
            </article>
          `;
        }).join('');
      }

      const planGrid = document.getElementById('monthly-plan-grid');
      if (state.assets.length === 0) {
        planGrid.innerHTML = `<div class="sm:col-span-3 text-xs text-ink-muted">Adicione um ativo acima para definir aporte mensal.</div>`;
      } else {
        planGrid.innerHTML = state.assets.map(a => `
          <label class="p-3 rounded-2xl glass-sub flex items-center justify-between gap-2 cursor-text">
            <span class="flex items-center gap-2 min-w-0">
              <span class="w-2 h-2 rounded-full shrink-0" style="background:${toneOf(a)}"></span>
              <span class="text-[13px] font-medium text-white truncate">${escapeHtml(a.institution)}</span>
            </span>
            <input
              type="number"
              inputmode="decimal"
              min="0"
              step="10"
              value="${a.monthlyPlan || ''}"
              placeholder="0,00"
              aria-label="Plano mensal ${escapeAttr(a.institution)}"
              onchange="updatePlan('${a.id}', this.value)"
              class="field w-28 px-2.5 py-1.5 rounded-lg text-right text-[13px] font-semibold tabular-nums"
            />
          </label>
        `).join('');
      }
    }

    function renderExtrato() {
      const sel = document.getElementById('tx-asset');
      const prev = sel.value;
      if (state.assets.length === 0) {
        sel.innerHTML = `<option value="">Cadastre um ativo primeiro</option>`;
      } else {
        sel.innerHTML = state.assets.map(a => `<option value="${a.id}">${escapeHtml(a.institution)} — ${escapeHtml(a.name)}</option>`).join('');
        if (prev && state.assets.some(a => a.id === prev)) sel.value = prev;
      }

      const dateEl = document.getElementById('tx-date');
      if (!dateEl.value) dateEl.value = localISODate();

      if (historyFilter !== 'all' && !state.assets.some(a => a.id === historyFilter)) {
        historyFilter = 'all';
      }

      const filtersEl = document.getElementById('history-filters');
      filtersEl.innerHTML = [
        `<button onclick="setHistoryFilter('all')" data-filter="all" class="hist-filter px-3 py-1 rounded-full text-xs font-medium transition-colors whitespace-nowrap">Todos</button>`,
        ...state.assets.map(a =>
          `<button onclick="setHistoryFilter('${a.id}')" data-filter="${a.id}" class="hist-filter px-3 py-1 rounded-full text-xs font-medium transition-colors whitespace-nowrap flex items-center gap-1.5"><span class="w-1.5 h-1.5 rounded-full" style="background:${toneOf(a)}"></span>${escapeHtml(a.institution)}</button>`
        )
      ].join('');

      document.querySelectorAll('.hist-filter').forEach(btn => {
        const active = btn.dataset.filter === historyFilter;
        btn.className = active
          ? 'hist-filter px-3 py-1 rounded-full text-xs font-semibold bg-white/[0.12] text-white whitespace-nowrap transition-colors flex items-center gap-1.5'
          : 'hist-filter px-3 py-1 rounded-full text-xs font-medium text-ink-muted hover:text-white whitespace-nowrap transition-colors flex items-center gap-1.5';
      });

      const filtered = historyFilter === 'all'
        ? state.transactions
        : state.transactions.filter(t => t.assetId === historyFilter);

      let totalIn = 0;
      let totalOut = 0;
      filtered.forEach(t => {
        if (t.type === 'deposit') totalIn += t.amount;
        else totalOut += t.amount;
      });

      document.getElementById('sum-in').textContent = formatBRL(totalIn);
      document.getElementById('sum-out').textContent = formatBRL(totalOut);
      document.getElementById('sum-net').textContent = formatBRL(totalIn - totalOut);

      const list = document.getElementById('history-list');
      if (filtered.length === 0) {
        list.innerHTML = `<div class="py-12 text-center text-xs text-ink-muted">Nenhuma movimentação encontrada.</div>`;
        return;
      }

      list.innerHTML = filtered.map(tx => {
        const isDep = tx.type === 'deposit';
        const brDate = tx.date ? tx.date.split('-').reverse().join('/') : '';
        const tone = toneOf(tx.assetId);
        return `
          <div class="group py-3 flex items-center justify-between gap-3 text-xs">
            <div class="flex items-center gap-3 min-w-0">
              <span class="w-8 h-8 rounded-full shrink-0 flex items-center justify-center text-[13px] font-semibold ${isDep ? 'bg-emerald-400/10 text-emerald-300' : 'bg-white/[0.05] text-ink-soft'}" aria-hidden="true">${isDep ? '+' : '−'}</span>
              <div class="min-w-0">
                <div class="flex items-center gap-1.5 min-w-0">
                  <span class="w-2 h-2 rounded-full shrink-0" style="background:${tone}"></span>
                  <span class="text-[13px] font-medium text-white truncate">${escapeHtml(tx.institution)}</span>
                  ${tx.note ? `<span class="text-ink-muted truncate">• ${escapeHtml(tx.note)}</span>` : ''}
                </div>
                <div class="text-[11px] text-ink-muted tabular-nums">${brDate} · ${isDep ? 'Aporte' : 'Resgate'}</div>
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <span class="sensitive-val text-[13px] font-semibold tabular-nums ${isDep ? 'text-emerald-300' : 'text-ink-soft'}">
                ${isDep ? '+' : '−'} ${formatBRL(tx.amount)}
              </span>
              <button onclick="undoTx('${tx.id}')" aria-label="Estornar lançamento" title="Estornar" class="w-7 h-7 rounded-full text-ink-muted hover:text-white hover:bg-white/[0.08] flex items-center justify-center transition-colors">
                <svg class="w-3 h-3" fill="none" stroke="currentColor" stroke-width="2.2" viewBox="0 0 24 24" aria-hidden="true"><path stroke-linecap="round" d="M6 6l12 12M18 6L6 18" /></svg>
              </button>
            </div>
          </div>
        `;
      }).join('');
    }

    function renderProjection() {
      document.getElementById('sim-extra-slider').value = state.simMonthlyExtra;
      const extraPrefix = state.simMonthlyExtra > 0 ? '+' : '';
      document.getElementById('sim-extra-label').textContent = `${extraPrefix}${formatBRL(state.simMonthlyExtra)}`;
      document.getElementById('sim-fgts-input').value = state.simFgtsMonthly || '';

      const goal = state.goalTarget || 50000;
      document.getElementById('proj-goal-amount').textContent = formatBRL(goal);

      const startTotal = state.assets.reduce((s, a) => s + a.balance, 0);
      const etaMonths = estimateMonthsToGoal(startTotal);
      const etaEl = document.getElementById('proj-goal-eta');
      if (startTotal >= goal) {
        etaEl.textContent = 'Meta já alcançada';
        etaEl.className = 'text-emerald-300 font-semibold tabular-nums';
      } else if (etaMonths !== null) {
        etaEl.textContent = `Estimativa: ~${formatMonthsLabel(etaMonths)}`;
        etaEl.className = 'text-white font-semibold tabular-nums';
      } else {
        etaEl.textContent = state.assets.length === 0 ? 'Adicione um ativo para simular' : 'Sem aporte mensal para alcançar';
        etaEl.className = 'text-ink-muted font-medium';
      }

      const trend = computeHistoricalContributionTrend();
      document.getElementById('trend-source-caption').textContent = trend.sourceLabel;

      const horizonMonths = state.horizonYears * 12;
      const maxM = Math.max(horizonMonths, 60);

      let simAssets = state.assets.map(a => ({ ...a }));
      let investedLine = startTotal;

      const labels = ['Hoje'];
      const totalSeries = [investedLine];
      const investedSeries = [investedLine];
      const depositBars = [0];
      const withdrawBars = [0];
      const snaps = {};

      const target = pickPrimaryTargetAsset(simAssets);
      const fixedTarget = simAssets.find(a => a.rateType === 'fixed_annual') || target;

      // Usa a média líquida real sem inflação + ajuste manual
      const effectiveMonthlyFlow = Math.max(0, trend.avgMonthlyNet + state.simMonthlyExtra);
      const monthlyWithdrawFlow = 0;

      for (let m = 1; m <= maxM; m++) {
        let monthDeposit = effectiveMonthlyFlow;
        let monthWithdraw = monthlyWithdrawFlow;

        simAssets.forEach(a => {
          const r = getAssetDailyGainAndRates(a);
          a.balance = a.balance * (1 + r.monthlyRate);

          if (target && a.id === target.id && effectiveMonthlyFlow > 0) {
            a.balance += effectiveMonthlyFlow;
            investedLine += effectiveMonthlyFlow;
          }

          if (fixedTarget && a.id === fixedTarget.id && state.simFgtsMonthly > 0) {
            a.balance += state.simFgtsMonthly;
            investedLine += state.simFgtsMonthly;
            monthDeposit += state.simFgtsMonthly;
          }
        });

        const sum = simAssets.reduce((s, a) => s + a.balance, 0);
        labels.push(m % 12 === 0 ? `${m / 12}a` : `M${m}`);
        totalSeries.push(sum);
        investedSeries.push(investedLine);
        depositBars.push(monthDeposit);
        withdrawBars.push(monthWithdraw);

        if ([6, 12, 36, 60].includes(m)) {
          snaps[m] = { total: sum, invested: investedLine };
        }
      }

      const hLabels = labels.slice(0, horizonMonths + 1);
      const hTotal = totalSeries.slice(0, horizonMonths + 1);
      const hInvested = investedSeries.slice(0, horizonMonths + 1);
      const hDeposits = depositBars.slice(0, horizonMonths + 1);
      const hWithdraws = withdrawBars.slice(0, horizonMonths + 1);

      const finalVal = hTotal[hTotal.length - 1];
      const finalInv = hInvested[hInvested.length - 1];

      document.getElementById('proj-years-label').textContent = `Em ${state.horizonYears} ${state.horizonYears === 1 ? 'ano' : 'anos'}`;
      document.getElementById('proj-total-val').textContent = formatBRL(finalVal);
      document.getElementById('proj-interest-val').textContent = `Juros: +${formatBRL(Math.max(0, finalVal - finalInv))}`;

      drawCombinedChart(hLabels, hTotal, hInvested, hDeposits, hWithdraws, goal);

      const rows = [
        { m: 6, label: '6 Meses' },
        { m: 12, label: '1 Ano' },
        { m: 36, label: '3 Anos' },
        { m: 60, label: '5 Anos' }
      ];
      document.getElementById('milestones-body').innerHTML = rows.map(r => {
        const s = snaps[r.m] || { total: 0, invested: 0 };
        return `
          <tr>
            <td class="py-3 font-medium text-white">${r.label}</td>
            <td class="sensitive-val py-3 text-right text-ink-muted">${formatBRL(s.invested)}</td>
            <td class="sensitive-val py-3 text-right text-emerald-300">+${formatBRL(Math.max(0, s.total - s.invested))}</td>
            <td class="sensitive-val py-3 text-right font-semibold text-white">${formatBRL(s.total)}</td>
          </tr>
        `;
      }).join('');
    }

    function drawCombinedChart(labels, totalSeries, investedSeries, depositBars, withdrawBars, goalTarget) {
      const svgEl = document.getElementById('growth-svg');
      const W = Math.max(300, Math.round(svgEl.clientWidth || 800));
      const H = Math.max(200, Math.round(svgEl.clientHeight || 250));
      chartViewW = W;
      svgEl.setAttribute('viewBox', `0 0 ${W} ${H}`);

      const padL = 58, padR = 16, padT = 16, padB = 30;
      const pW = W - padL - padR;
      const pH = H - padT - padB;
      const baseY = padT + pH;

      const hitEl = document.getElementById('chart-hit');
      hitEl.setAttribute('width', pW);
      hitEl.setAttribute('height', pH);
      const hoverLineEl = document.getElementById('hover-line');
      hoverLineEl.setAttribute('y1', padT);
      hoverLineEl.setAttribute('y2', baseY);
      document.getElementById('goal-line').setAttribute('x2', W - padR);
      document.getElementById('goal-line-label').setAttribute('x', W - padR - 2);

      const minV = Math.min(...investedSeries) * 0.96;
      const maxV = Math.max(...totalSeries, 100) * 1.04;
      const span = Math.max(1, maxV - minV);

      const maxFlow = Math.max(...depositBars, ...withdrawBars, 1);
      const maxBarHeight = pH * 0.24;

      const n = totalSeries.length;
      const getX = i => padL + (i / Math.max(1, n - 1)) * pW;
      const getY = v => padT + pH - ((v - minV) / span) * pH;

      let grid = '';
      for (let i = 0; i <= 3; i++) {
        const val = minV + (span * i) / 3;
        const y = getY(val);
        const txt = val >= 1000 ? `R$${(val / 1000).toFixed(0)}k` : `R$${val.toFixed(0)}`;
        grid += `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="rgba(255,255,255,${i === 0 ? 0.1 : 0.05})" />
                 <text x="${padL - 10}" y="${y + 4}" text-anchor="end" fill="#8a9599" font-size="11" style="font-variant-numeric: tabular-nums">${txt}</text>`;
      }

      const tickCount = Math.min(6, labels.length);
      const tickIdx = new Set();
      for (let t = 0; t < tickCount; t++) {
        tickIdx.add(Math.round((t / Math.max(1, tickCount - 1)) * (labels.length - 1)));
      }
      tickIdx.forEach(i => {
        const x = Math.round(padL + (i / Math.max(1, labels.length - 1)) * pW);
        const anchor = i === 0 ? 'start' : (i === labels.length - 1 ? 'end' : 'middle');
        grid += `<text x="${x}" y="${H - 8}" text-anchor="${anchor}" fill="#8a9599" font-size="11" style="font-variant-numeric: tabular-nums">${labels[i]}</text>`;
      });
      document.getElementById('chart-grid').innerHTML = grid;

      const goalLine = document.getElementById('goal-line');
      const goalLabel = document.getElementById('goal-line-label');
      if (goalTarget && goalTarget >= minV && goalTarget <= maxV) {
        const gy = getY(goalTarget);
        goalLine.setAttribute('y1', gy.toFixed(1));
        goalLine.setAttribute('y2', gy.toFixed(1));
        goalLine.classList.remove('hidden');

        goalLabel.setAttribute('y', Math.max(padT + 10, gy - 5).toFixed(1));
        goalLabel.classList.remove('hidden');
      } else {
        goalLine.classList.add('hidden');
        goalLabel.classList.add('hidden');
      }

      const stepW = pW / Math.max(1, n);
      const barW = Math.max(2, Math.min(10, stepW * 0.55));
      let barsSvg = '';

      for (let i = 1; i < n; i++) {
        const cx = getX(i);
        const depH = (depositBars[i] / maxFlow) * maxBarHeight;
        const wdrH = (withdrawBars[i] / maxFlow) * maxBarHeight;

        if (depH > 0.5) {
          barsSvg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(baseY - depH).toFixed(1)}" width="${barW.toFixed(1)}" height="${depH.toFixed(1)}" rx="1.5" fill="#10b981" fill-opacity="0.4" />`;
        }
        if (wdrH > 0.5) {
          barsSvg += `<rect x="${(cx - barW / 2).toFixed(1)}" y="${(baseY - wdrH).toFixed(1)}" width="${barW.toFixed(1)}" height="${wdrH.toFixed(1)}" rx="1.5" fill="#ffffff" fill-opacity="0.22" />`;
        }
      }
      document.getElementById('chart-bars').innerHTML = barsSvg;

      const tPts = totalSeries.map((v, i) => `${getX(i).toFixed(1)},${getY(v).toFixed(1)}`);
      const iPts = investedSeries.map((v, i) => `${getX(i).toFixed(1)},${getY(v).toFixed(1)}`);

      const dTotal = `M ${tPts.join(' L ')}`;
      const totalEl = document.getElementById('chart-total');
      totalEl.setAttribute('d', dTotal);
      totalEl.classList.remove('line-animated');
      void totalEl.offsetWidth;
      totalEl.classList.add('line-animated');

      document.getElementById('chart-invested').setAttribute('d', `M ${iPts.join(' L ')}`);
      document.getElementById('chart-area').setAttribute('d', `${dTotal} L ${getX(n - 1).toFixed(1)},${baseY} L ${padL},${baseY} Z`);

      currentSimData = totalSeries.map((v, i) => ({
        x: getX(i),
        y: getY(v),
        label: labels[i],
        total: v,
        invested: investedSeries[i],
        deposit: depositBars[i] || 0,
        withdraw: withdrawBars[i] || 0
      }));
    }

    function downloadJSON(obj, filename) {
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(obj, null, 2));
      const a = document.createElement('a');
      a.href = dataStr;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }

    function exportTemplateJSON() {
      const tpl = JSON.parse(JSON.stringify(state));
      tpl.walletName = ('Modelo ' + (state.walletName || 'Carteira')).slice(0, 28);
      tpl.transactions = [];
      tpl.assets.forEach(a => { a.balance = 0; });
      tpl.lastAccrual = PatrimonioCalc.addDaysISO(localISODate(), -1);
      downloadJSON(tpl, 'patrimonio_modelo.json');
      showToast('Modelo exportado (sem saldos)');
    }

    function setActiveTab(tab) {
      activeTab = tab;
      renderHeaderAndTabs();
      if (tab === 'projecao') requestAnimationFrame(renderProjection);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    let resizeTimer;
    window.addEventListener('resize', () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => { if (activeTab === 'projecao') renderProjection(); }, 150);
    });

    function isLightTheme() {
      return document.documentElement.classList.contains('light');
    }

    function syncThemeUI() {
      const light = isLightTheme();
      const sw = document.getElementById('theme-switch');
      if (sw) sw.setAttribute('aria-checked', String(light));
      document.querySelector('meta[name="theme-color"]').setAttribute('content', light ? '#eef2f1' : '#07090b');
    }

    function toggleTheme() {
      const light = !isLightTheme();
      document.documentElement.classList.toggle('light', light);
      document.documentElement.classList.toggle('dark', !light);
      try { localStorage.setItem('patrimonio-theme', light ? 'light' : 'dark'); } catch (e) {}
      syncThemeUI();
      renderAll();
    }

    function setHistoryFilter(f) {
      historyFilter = f;
      renderExtrato();
    }

    function toggleValuesMask() {
      valuesHidden = !valuesHidden;
      document.body.classList.toggle('values-hidden', valuesHidden);
    }

    function toggleTaxMode() {
      state.netMode = !state.netMode;
      renderAll();
      saveToCloud(state.netMode ? 'Modo Líquido (IR)' : 'Modo Bruto');
    }

    function updateCdiRate(val) {
      const n = parseFloat(val);
      if (!isNaN(n) && n >= 0) {
        state.cdiAnnual = n;
        renderAll();
        saveToCloud('CDI atualizado');
      }
    }

    function advanceOneBusinessDay() {
      const C = PatrimonioCalc;
      const from = C.parseISO(state.lastAccrual) ? state.lastAccrual : C.addDaysISO(localISODate(), -1);
      const next = C.nextBusinessDay(from);
      const gain = C.accrueBusinessDays(state.assets, 1, state.cdiAnnual, state.netMode);
      state.lastAccrual = next;
      renderAll();
      saveToCloud(`+1 dia útil aplicado (+${formatBRL(gain)})`);
    }

    function setHorizon(y) {
      state.horizonYears = y;
      renderHeaderAndTabs();
      renderProjection();
    }

    function recordTx(asset, type, amount, dateStr, note = '') {
      state.transactions.unshift({
        id: 'tx-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
        assetId: asset.id,
        institution: asset.institution,
        color: asset.color,
        type,
        amount: Number(amount.toFixed(2)),
        date: dateStr || localISODate(),
        note: note.trim()
      });
    }

    function handleQuickMovement(e) {
      e.preventDefault();
      const id = document.getElementById('tx-asset').value;
      const type = document.getElementById('tx-type').value;
      const amount = parseFloat(document.getElementById('tx-amount').value);
      const dateStr = document.getElementById('tx-date').value;
      const note = document.getElementById('tx-note').value;

      const asset = state.assets.find(a => a.id === id);
      if (!asset) {
        showToast('Cadastre um ativo na aba Carteira');
        return;
      }
      if (isNaN(amount) || amount <= 0) return;

      if (type === 'deposit') {
        asset.balance = Number((asset.balance + amount).toFixed(2));
        recordTx(asset, 'deposit', amount, dateStr, note);
      } else {
        asset.balance = Math.max(0, Number((asset.balance - amount).toFixed(2)));
        recordTx(asset, 'withdraw', amount, dateStr, note);
      }

      document.getElementById('tx-amount').value = '';
      document.getElementById('tx-note').value = '';
      renderAll();
      saveToCloud('Lançamento salvo');
    }

    function updatePlan(id, val) {
      const a = state.assets.find(x => x.id === id);
      if (!a) return;
      const n = parseFloat(val);
      a.monthlyPlan = !isNaN(n) && n >= 0 ? Number(n.toFixed(2)) : 0;
      renderProjection();
      saveToCloud('Plano mensal salvo');
    }

    function applyMonthlyPlan() {
      const today = localISODate();
      let added = 0;
      state.assets.forEach(a => {
        if (a.monthlyPlan > 0) {
          a.balance = Number((a.balance + a.monthlyPlan).toFixed(2));
          recordTx(a, 'deposit', a.monthlyPlan, today, 'Plano mensal');
          added += a.monthlyPlan;
        }
      });
      if (added === 0) {
        showToast('Defina valores no plano mensal');
        return;
      }
      renderAll();
      saveToCloud(`+${formatBRL(added)} aplicados`);
    }

    function undoTx(txId) {
      const idx = state.transactions.findIndex(t => t.id === txId);
      if (idx === -1) return;
      const tx = state.transactions[idx];
      const asset = state.assets.find(a => a.id === tx.assetId);
      if (asset) {
        asset.balance = tx.type === 'deposit'
          ? Math.max(0, Number((asset.balance - tx.amount).toFixed(2)))
          : Number((asset.balance + tx.amount).toFixed(2));
      }
      state.transactions.splice(idx, 1);
      renderAll();
      saveToCloud('Lançamento estornado');
    }

    function syncAssetRateLabels() {
      const rateType = document.getElementById('am-edit-rate-type').value;
      const isFixed = rateType === 'fixed_annual';
      document.getElementById('am-edit-rate-lbl').textContent = isFixed ? 'Taxa anual (% a.a.)' : '% do CDI';
      document.getElementById('am-cap-group').classList.toggle('hidden', isFixed);
    }

    function openCreateAssetModal() {
      document.getElementById('am-id').value = '';
      document.getElementById('asset-modal-title').textContent = 'Novo Banco / Investimento';
      document.getElementById('asset-modal-sub').textContent = 'Configure a instituição, taxa e identidade visual';
      document.getElementById('am-cur-bal').textContent = formatBRL(0);
      document.getElementById('am-amount').value = '';

      document.getElementById('am-edit-inst').value = '';
      document.getElementById('am-edit-name').value = '';
      document.getElementById('am-edit-bal').value = '0.00';
      document.getElementById('am-edit-rate-type').value = 'cdi';
      document.getElementById('am-edit-rate').value = '100';
      document.getElementById('am-edit-cap').value = '';
      document.getElementById('am-edit-excess').value = '100';
      document.getElementById('am-edit-ir').value = '0.175';

      const defaultColor = '#10b981';
      document.getElementById('am-edit-color').value = defaultColor;
      renderColorPresets(defaultColor);

      document.getElementById('am-mode-tabs').classList.add('hidden');
      document.getElementById('am-identity-group').classList.remove('hidden');
      document.getElementById('am-delete-btn').classList.add('hidden');

      document.getElementById('am-mode').value = 'create';
      document.getElementById('am-move-group').classList.add('hidden');
      document.getElementById('am-edit-group').classList.remove('hidden');
      syncAssetRateLabels();
      openModal('asset-modal');
    }

    function openAssetModal(id, mode = 'deposit') {
      const a = state.assets.find(x => x.id === id);
      if (!a) return;

      document.getElementById('am-id').value = a.id;
      document.getElementById('asset-modal-title').textContent = a.institution;
      document.getElementById('asset-modal-sub').textContent = a.name;
      document.getElementById('am-cur-bal').textContent = formatBRL(a.balance);
      document.getElementById('am-amount').value = '';

      document.getElementById('am-edit-inst').value = a.institution;
      document.getElementById('am-edit-name').value = a.name;
      document.getElementById('am-edit-bal').value = Number(a.balance || 0).toFixed(2);
      document.getElementById('am-edit-rate-type').value = PatrimonioCalc.normalizeRateType(a.rateType);
      document.getElementById('am-edit-rate').value = a.rateValue;
      document.getElementById('am-edit-cap').value = a.capAmount || '';
      document.getElementById('am-edit-excess').value = a.excessRateValue || 100;
      document.getElementById('am-edit-ir').value = String(a.irRate ?? 0);

      const tone = toneOf(a);
      document.getElementById('am-edit-color').value = tone;
      renderColorPresets(tone);

      document.getElementById('am-mode-tabs').classList.remove('hidden');
      document.getElementById('am-identity-group').classList.remove('hidden');
      document.getElementById('am-delete-btn').classList.remove('hidden');

      syncAssetRateLabels();
      setAssetModalMode(mode);
      openModal('asset-modal');
    }

    function setAssetModalMode(mode) {
      document.getElementById('am-mode').value = mode;
      ['deposit', 'withdraw', 'edit'].forEach(m => {
        const btn = document.getElementById(`am-tab-${m}`);
        btn.className = m === mode
          ? 'py-1.5 rounded-full bg-white/[0.12] text-white font-semibold transition-all'
          : 'py-1.5 rounded-full text-ink-muted hover:text-white transition-all';
      });
      document.getElementById('am-move-group').classList.toggle('hidden', mode === 'edit');
      document.getElementById('am-edit-group').classList.toggle('hidden', mode !== 'edit');
      document.getElementById('am-move-label').textContent = mode === 'deposit' ? 'Valor do Aporte (R$)' : 'Valor do Resgate (R$)';
    }

    function handleAssetModalSubmit(e) {
      e.preventDefault();
      const id = document.getElementById('am-id').value;
      const mode = document.getElementById('am-mode').value;
      const today = localISODate();

      if (mode === 'create') {
        const inst = document.getElementById('am-edit-inst').value.trim() || 'Banco';
        const name = document.getElementById('am-edit-name').value.trim() || 'Conta / Investimento';
        const bal = parseFloat(document.getElementById('am-edit-bal').value);
        const rateType = document.getElementById('am-edit-rate-type').value;
        const rate = parseFloat(document.getElementById('am-edit-rate').value);
        const cap = parseFloat(document.getElementById('am-edit-cap').value);
        const exc = parseFloat(document.getElementById('am-edit-excess').value);
        const ir = parseFloat(document.getElementById('am-edit-ir').value);
        const color = document.getElementById('am-edit-color').value || inferColorByInstitution(inst);

        const cleanBal = !isNaN(bal) && bal >= 0 ? Number(bal.toFixed(2)) : 0;
        const slug = inst.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'ativo';
        const newAsset = {
          id: `${slug}-${Date.now().toString(36)}`,
          institution: inst,
          name,
          balance: cleanBal,
          rateType: rateType === 'fixed_annual' ? 'fixed_annual' : 'cdi',
          rateValue: !isNaN(rate) && rate >= 0 ? rate : (rateType === 'cdi' ? 100 : 8),
          capAmount: rateType !== 'fixed_annual' && !isNaN(cap) && cap > 0 ? cap : 0,
          excessRateValue: !isNaN(exc) && exc >= 0 ? exc : 100,
          irRate: !isNaN(ir) && ir >= 0 ? ir : 0,
          monthlyPlan: 0,
          color
        };

        state.assets.push(newAsset);
        if (cleanBal > 0) {
          recordTx(newAsset, 'deposit', cleanBal, today, 'Saldo inicial');
        }
        closeModal('asset-modal');
        renderAll();
        saveToCloud('Ativo adicionado');
        return;
      }

      const a = state.assets.find(x => x.id === id);
      if (!a) return;

      if (mode === 'deposit' || mode === 'withdraw') {
        const val = parseFloat(document.getElementById('am-amount').value);
        if (isNaN(val) || val <= 0) return;
        if (mode === 'deposit') {
          a.balance = Number((a.balance + val).toFixed(2));
          recordTx(a, 'deposit', val, today, 'Aporte');
        } else {
          a.balance = Math.max(0, Number((a.balance - val).toFixed(2)));
          recordTx(a, 'withdraw', val, today, 'Resgate');
        }
      } else {
        const inst = document.getElementById('am-edit-inst').value.trim();
        const name = document.getElementById('am-edit-name').value.trim();
        const bal = parseFloat(document.getElementById('am-edit-bal').value);
        const rateType = document.getElementById('am-edit-rate-type').value;
        const rate = parseFloat(document.getElementById('am-edit-rate').value);
        const cap = parseFloat(document.getElementById('am-edit-cap').value);
        const exc = parseFloat(document.getElementById('am-edit-excess').value);
        const color = document.getElementById('am-edit-color').value;

        if (inst) a.institution = inst;
        if (name) a.name = name;
        if (color) a.color = color;
        if (!isNaN(bal) && bal >= 0) a.balance = Number(bal.toFixed(2));
        a.rateType = rateType === 'fixed_annual' ? 'fixed_annual' : 'cdi';
        if (!isNaN(rate) && rate >= 0) a.rateValue = rate;
        a.capAmount = a.rateType !== 'fixed_annual' && !isNaN(cap) && cap > 0 ? cap : 0;
        a.excessRateValue = !isNaN(exc) && exc >= 0 ? exc : 100;
        a.irRate = parseFloat(document.getElementById('am-edit-ir').value);
      }

      closeModal('asset-modal');
      renderAll();
      saveToCloud('Atualizado');
    }

    function deleteCurrentAsset() {
      const id = document.getElementById('am-id').value;
      if (!id) return;
      state.assets = state.assets.filter(a => a.id !== id);
      if (historyFilter === id) historyFilter = 'all';
      closeModal('asset-modal');
      renderAll();
      saveToCloud('Ativo removido');
    }

    function openSettingsModal() { openModal('settings-modal'); }
    function openGoalModal() {
      document.getElementById('goal-input').value = state.goalTarget || 50000;
      openModal('goal-modal');
    }
    function handleGoalSubmit(e) {
      e.preventDefault();
      const v = parseFloat(document.getElementById('goal-input').value);
      if (!isNaN(v) && v > 0) {
        state.goalTarget = v;
        closeModal('goal-modal');
        renderAll();
        saveToCloud('Meta atualizada');
      }
    }

    function openWalletNameModal() {
      document.getElementById('wallet-name-input').value = state.walletName || '';
      openModal('name-modal');
    }
    function handleNameSubmit(e) {
      e.preventDefault();
      const name = document.getElementById('wallet-name-input').value.trim();
      if (name) {
        state.walletName = name;
        closeModal('name-modal');
        renderHeaderAndTabs();
        saveToCloud('Nome atualizado');
      }
    }

    function resetWalletToZero() {
      state.assets.forEach(a => { a.balance = 0; });
      state.transactions = [];
      closeModal('settings-modal');
      renderAll();
      saveToCloud('Saldos zerados');
    }

    function exportJSON() {
      const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(state, null, 2));
      const a = document.createElement('a');
      a.href = dataStr;
      a.download = `patrimonio_${(state.walletName || 'carteira').toLowerCase().replace(/\s+/g, '_')}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      showToast('Backup exportado');
    }

    function importJSON(e) {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try {
          const parsed = JSON.parse(ev.target.result);
          if (parsed && Array.isArray(parsed.assets)) {
            state = mergeStateWithDefaults(parsed);
            closeModal('settings-modal');
            renderAll();
            saveToCloud('Backup importado');
          }
        } catch {
          showToast('Arquivo inválido');
        }
      };
      reader.readAsText(file);
    }

    function openModal(id) {
      const el = document.getElementById(id);
      el.classList.remove('hidden');
      el.classList.add('flex');
    }
    function closeModal(id) {
      const el = document.getElementById(id);
      el.classList.add('hidden');
      el.classList.remove('flex');
    }

    function escapeHtml(str = '') {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function escapeAttr(str = '') {
      return escapeHtml(str).replace(/'/g, '&#39;');
    }

    let toastTimer;
    function showToast(msg) {
      const el = document.getElementById('toast');
      document.getElementById('toast-msg').textContent = msg;
      el.classList.remove('opacity-0', '-translate-y-3');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => el.classList.add('opacity-0', '-translate-y-3'), 2200);
    }

    document.getElementById('sim-extra-slider').addEventListener('input', (e) => {
      state.simMonthlyExtra = Number(e.target.value);
      renderProjection();
      renderSummary();
    });
    document.getElementById('sim-fgts-input').addEventListener('input', (e) => {
      const v = parseFloat(e.target.value);
      state.simFgtsMonthly = !isNaN(v) && v >= 0 ? v : 0;
      renderProjection();
      renderSummary();
    });

    function onChartMove(clientX) {
      if (!currentSimData) return;
      const svg = document.getElementById('growth-svg');
      const rect = svg.getBoundingClientRect();
      const x = ((clientX - rect.left) / rect.width) * chartViewW;
      let best = currentSimData[0];
      let diff = Infinity;
      for (const p of currentSimData) {
        const d = Math.abs(p.x - x);
        if (d < diff) { diff = d; best = p; }
      }
      const line = document.getElementById('hover-line');
      const dot = document.getElementById('hover-dot');
      line.setAttribute('x1', best.x);
      line.setAttribute('x2', best.x);
      line.classList.remove('hidden');
      dot.setAttribute('cx', best.x);
      dot.setAttribute('cy', best.y);
      dot.classList.remove('hidden');

      const flowNote = best.withdraw > 0
        ? ` • Retirada ${formatBRL(best.withdraw)}`
        : (best.deposit > 0 ? ` • Aporte ${formatBRL(best.deposit)}` : '');

      document.getElementById('chart-readout').innerHTML =
        `<strong class="text-white">${best.label}</strong> • Tendência <span class="sensitive-val text-emerald-300 font-semibold">${formatBRL(best.total)}</span> • Investido <span class="sensitive-val text-ink-soft">${formatBRL(best.invested)}</span><span class="sensitive-val">${flowNote}</span>`;
    }

    const hit = document.getElementById('chart-hit');
    hit.addEventListener('mousemove', e => onChartMove(e.clientX));
    hit.addEventListener('touchstart', e => { if (e.touches[0]) onChartMove(e.touches[0].clientX); }, { passive: true });
    hit.addEventListener('touchmove', e => { if (e.touches[0]) onChartMove(e.touches[0].clientX); }, { passive: true });
    hit.addEventListener('mouseleave', () => {
      document.getElementById('hover-line').classList.add('hidden');
      document.getElementById('hover-dot').classList.add('hidden');
      document.getElementById('chart-readout').textContent = 'Passe o cursor ou toque no gráfico';
    });

    window.addEventListener('DOMContentLoaded', () => { syncThemeUI(); renderAll(); });
  </script>
</body>
</html>
```[cite: 68]

Assim que você colar o `calc.js` e o `index.html` e importar o `minha_carteira_2026.json`, já dá para ver na tela o saldo, o rendimento diário, a média líquida real e a projeção rodando juntos[cite: 68, 69, 70]. Depois a gente avalia se quer evoluir algum detalhe visual ou de lotes/imposto.
