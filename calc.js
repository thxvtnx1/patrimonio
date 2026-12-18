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

  // Usa a data mais recente conhecida para não render juros sobre dinheiro
  // que pode ter entrado depois do último processamento legado. Datas futuras
  // são limitadas ao dia atual para nunca ocultar o saldo no replay.
  function legacyMigrationCutoffDate(lastAccrualISO, updatedAtISO, todayISO) {
    if (!parseISO(todayISO)) throw new Error('Data atual inválida para migração');
    const candidates = [lastAccrualISO, updatedAtISO].filter(parseISO).sort();
    const latest = candidates.length ? candidates[candidates.length - 1] : addDaysISO(todayISO, -1);
    return latest > todayISO ? todayISO : latest;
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

  // Retorna sempre rendimento BRUTO. IR/IOF não são descontos diários:
  // são estimados por lote na valuation e calculados sobre o ganho no resgate.
  function assetDailyGainAndRates(asset, cdiAnnual) {
    const bal = Math.max(0, Number(asset.balance) || 0);
    const rateValue = Math.max(0, Number(asset.rateValue) || 0);
    const cdi = Math.max(0, Number(cdiAnnual) || 0);
    const rType = normalizeRateType(asset.rateType);

    if (rType === 'fixed_annual') {
      const grossDaily = Math.pow(1 + (rateValue / 100), 1 / 252) - 1;
      return {
        dailyGain: bal * grossDaily,
        effectiveDailyRate: grossDaily,
        monthlyRate: Math.pow(1 + grossDaily, 21) - 1,
        annualRate: Math.pow(1 + grossDaily, 252) - 1
      };
    }

    const cdiDaily = Math.pow(1 + (cdi / 100), 1 / 252) - 1;
    const primaryDaily = cdiDaily * (rateValue / 100);
    const excessRatePct = Number(asset.excessRateValue) > 0 ? Number(asset.excessRateValue) : 100;
    const excessDaily = cdiDaily * (excessRatePct / 100);

    let dailyGain;
    if (Number(asset.capAmount) > 0 && bal > Number(asset.capAmount)) {
      dailyGain = (Number(asset.capAmount) * primaryDaily) + ((bal - Number(asset.capAmount)) * excessDaily);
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

  // ---------- Tendência de aportes (mediana líquida, janela móvel de 6 meses) ----------
  const WINDOW_MONTHS = 6;

  function monthIndex(iso) {
    const p = parseISO(iso);
    return p ? p.y * 12 + (p.m - 1) : null;
  }

  // Calcula média e mediana mensal líquidas na janela móvel de até 6 meses.
  // Exclui lançamentos marcados como abertura/ajuste contábil, que não representam aporte recorrente.
  function contributionTrend(transactions, planSum, todayISO) {
    const txs = Array.isArray(transactions) ? transactions : [];
    const curMi = monthIndex(todayISO);
    const norm = (t) => ({
      amount: Number(t.amount) || 0,
      mi: monthIndex(t.date) ?? curMi
    });

    const activeTxs = txs.filter(t => t && t.reversed !== true && t.excludeFromContribution !== true);
    const deposits = activeTxs.filter(t => t.type === 'deposit' && Number(t.amount) > 0).map(norm);
    const withdraws = activeTxs.filter(t => t.type === 'withdraw' && Number(t.amount) > 0).map(norm);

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
      medianMonthlyNet: 0,
      source: 'none'
    };

    if (deposits.length === 0) {
      const pVal = planSum > 0 ? planSum : 0;
      return { ...base, avgMonthlyDeposit: pVal, avgMonthlyNet: pVal, medianMonthlyNet: pVal, source: planSum > 0 ? 'plan' : 'none' };
    }

    const firstMi = Math.min(...deposits.map(t => t.mi));
    const monthsCovered = Math.max(1, Math.min(WINDOW_MONTHS, curMi - firstMi + 1));
    base.monthsCovered = monthsCovered;

    if (monthsCovered < 2) {
      const pVal = planSum > 0 ? planSum : 0;
      return { ...base, avgMonthlyDeposit: pVal, avgMonthlyNet: pVal, medianMonthlyNet: pVal, source: planSum > 0 ? 'plan' : 'short' };
    }

    const startMi = curMi - monthsCovered + 1;
    const inWindow = (t) => t.mi >= startMi && t.mi <= curMi;
    const depWindow = deposits.filter(inWindow).reduce((s, t) => s + t.amount, 0);
    const wdrWindow = withdraws.filter(inWindow).reduce((s, t) => s + t.amount, 0);
    const monthlySeries = [];
    for (let mi = startMi; mi <= curMi; mi++) {
      const depositsInMonth = deposits.filter(t => t.mi === mi).reduce((sum, t) => sum + t.amount, 0);
      const withdrawalsInMonth = withdraws.filter(t => t.mi === mi).reduce((sum, t) => sum + t.amount, 0);
      monthlySeries.push(depositsInMonth - withdrawalsInMonth);
    }
    const avgNet = Math.max(0, (depWindow - wdrWindow) / monthsCovered);
    const sortedNet = monthlySeries.slice().sort((a, b) => a - b);
    const middle = Math.floor(sortedNet.length / 2);
    const medianNet = sortedNet.length % 2
      ? sortedNet[middle]
      : (sortedNet[middle - 1] + sortedNet[middle]) / 2;
    const medianMonthlyNet = Math.max(0, medianNet);

    return {
      ...base,
      avgMonthlyDeposit: depWindow / monthsCovered,
      avgMonthlyWithdraw: wdrWindow / monthsCovered,
      avgMonthlyNet: avgNet,
      medianMonthlyNet,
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
    if (!Number.isSafeInteger(gainCents) || gainCents <= 0 || taxMode === 'exempt' || taxMode === 'net_reported') {
      return { iofCents: 0, irCents: 0, taxCents: 0 };
    }
    const holdingDays = Math.max(0, Math.floor(Number(days) || 0));
    const iofCents = Math.floor(gainCents * iofPct(holdingDays) / 100);
    const taxableGainCents = Math.max(0, gainCents - iofCents);
    const irCents = Math.floor(taxableGainCents * irPerMille(holdingDays) / 1000);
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

  const EVENT_TYPES = ['deposit', 'withdraw', 'yield', 'reversal'];

  function validateEvent(ev) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) throw new Error('Evento inválido');
    if (!EVENT_TYPES.includes(ev.type)) throw new Error(`Tipo de evento inválido: ${ev.type}`);
    if (typeof ev.id !== 'string' || !ev.id.trim() || typeof ev.assetId !== 'string' || !ev.assetId.trim()) {
      throw new Error('Evento sem id ou assetId');
    }
    if (!parseISO(ev.date)) throw new Error(`Data inválida no evento ${ev.id}`);
    if (!Number.isSafeInteger(ev.amountCents) || ev.amountCents < 0) throw new Error(`Valor em centavos inválido no evento ${ev.id}`);
    if (ev.type === 'reversal' && (typeof ev.reversesEventId !== 'string' || !ev.reversesEventId.trim() || ev.amountCents !== 0)) {
      throw new Error(`Estorno inválido no evento ${ev.id}`);
    }
    return ev;
  }

  function appendEvent(events, ev) {
    validateEvent(ev);
    if (!Array.isArray(events)) throw new Error('Livro de eventos inválido');
    if (events.some(e => e.id === ev.id)) throw new Error(`Evento duplicado: ${ev.id}`);
    return events.concat([ev]);
  }

  function applyEvent(state, ev, cfgOf) {
    const a = Object.prototype.hasOwnProperty.call(state.assets, ev.assetId)
      ? state.assets[ev.assetId]
      : (state.assets[ev.assetId] = { lots: [], grossCents: 0, redemptions: [] });
    const cfg = cfgOf(ev.assetId);

    if (ev.type === 'deposit') {
      a.lots.push({
        id: ev.id, date: ev.date, principalCents: ev.amountCents, grossCents: ev.amountCents,
        taxMode: ev.taxMode || cfg.taxMode || 'regressive'
      });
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
          : Math.min(lot.principalCents, Math.round(lot.principalCents * take / lot.grossCents));
        const gainCents = take - principalPart;
        const days = daysBetween(lot.date, ev.date);
        const tax = taxOnGain(gainCents, days, lot.taxMode || cfg.taxMode);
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

  const TYPE_RANK = { yield: 0, deposit: 1, withdraw: 1, reversal: 99 };

  function sortEvents(events) {
    return events
      .map((e, i) => ({ e, i }))
      .sort((x, y) => (x.e.date < y.e.date ? -1 : x.e.date > y.e.date ? 1 : 0)
        || ((TYPE_RANK[x.e.type] ?? 99) - (TYPE_RANK[y.e.type] ?? 99))
        || ((Number(x.e.createdAt) || 0) - (Number(y.e.createdAt) || 0))
        || (x.i - y.i))
      .map(x => x.e);
  }

  function reversalInfo(events) {
    const byId = new Map(events.map(ev => [ev.id, ev]));
    const reversedIds = new Set();
    for (const ev of events) {
      if (ev.type !== 'reversal') continue;
      const target = byId.get(ev.reversesEventId);
      if (!target || !['deposit', 'withdraw'].includes(target.type) || target.assetId !== ev.assetId || ev.date < target.date) {
        throw new Error(`Estorno ${ev.id} aponta para um evento inexistente, incompatível ou posterior à sua data`);
      }
      if (reversedIds.has(target.id)) throw new Error(`Evento ${target.id} já foi estornado`);
      reversedIds.add(target.id);
    }
    return reversedIds;
  }

  function activeLedgerEvents(events) {
    const reversedIds = reversalInfo(events);
    return events.filter(ev => ev.type !== 'reversal' && !reversedIds.has(ev.id));
  }

  function replay(events, assetsCfg, opts) {
    if (!Array.isArray(events)) throw new Error('Livro de eventos inválido');
    const cfgOf = (id) => (assetsCfg && assetsCfg[id]) || {};
    const asOf = opts && opts.asOf;
    const seen = new Set();
    for (const ev of events) {
      validateEvent(ev);
      if (seen.has(ev.id)) throw new Error(`Evento duplicado: ${ev.id}`);
      seen.add(ev.id);
    }
    const state = { assets: Object.create(null) };
    for (const ev of sortEvents(activeLedgerEvents(events))) {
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
        const tax = taxOnGain(gainCents, days, l.taxMode || mode);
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

  // Recalcula o livro em ordem cronológica. Rendimentos automáticos antigos são
  // reconstruídos com a taxa gravada em cada evento, permitindo incluir movimentações
  // retroativas sem aplicar o CDI atual ao passado.
  function accrueLedger(events, assetsCfg, opts) {
    if (!Array.isArray(events)) throw new Error('Livro de eventos inválido');
    const untilISO = opts && opts.untilISO;
    if (!parseISO(untilISO)) throw new Error('Data final inválida para apropriação');
    const cfgOf = (id) => (assetsCfg && assetsCfg[id]) || {};
    const seenIds = new Set();
    events.forEach(ev => {
      validateEvent(ev);
      if (seenIds.has(ev.id)) throw new Error(`Evento duplicado: ${ev.id}`);
      seenIds.add(ev.id);
    });
    const reversedIds = reversalInfo(events);
    const activeEvents = events.filter(ev => ev.type !== 'reversal' && !reversedIds.has(ev.id));
    const generatedInput = activeEvents.filter(e => e && e.type === 'yield' && e.source === 'accrual');
    const manualEvents = activeEvents.filter(e => !(e && e.type === 'yield' && e.source === 'accrual'));
    const auditEvents = events.filter(ev => ev.type === 'reversal' || reversedIds.has(ev.id));

    const historicalRates = new Map();
    generatedInput.forEach(ev => {
      validateEvent(ev);
      if (ev.rate && Number.isFinite(Number(ev.rate.cdiAnnualPct))) {
        historicalRates.set(ev.assetId + '|' + ev.date, { ...ev.rate });
      }
    });

    const earliest = manualEvents.reduce((min, ev) => !min || ev.date < min ? ev.date : min, null);
    if (!earliest) return [...auditEvents, ...generatedInput.filter(ev => ev.date >= untilISO)];
    const latestDay = addDaysISO(untilISO, -1);
    if (daysBetween(earliest, latestDay) > 36600) {
      throw new Error('Período de apropriação excede 100 anos');
    }

    const byDay = new Map();
    for (const ev of manualEvents) {
      if (!byDay.has(ev.date)) byDay.set(ev.date, []);
      byDay.get(ev.date).push(ev);
    }
    const state = { assets: Object.create(null) };
    const generated = [];
    let day = earliest;

    while (day && day < untilISO) {
      const dayEvents = byDay.get(day) || [];
      const manualYields = dayEvents.filter(ev => ev.type === 'yield');
      const nonYieldEvents = dayEvents.filter(ev => ev.type !== 'yield');

      if (isBusinessDay(day)) {
        const liveIds = Object.keys(state.assets).filter(id => state.assets[id].grossCents > 0);
        for (const id of liveIds) {
          const explicitYield = manualYields.filter(ev => ev.assetId === id);
          if (explicitYield.length) {
            explicitYield.forEach(ev => applyEvent(state, ev, cfgOf));
            continue;
          }

          const cfg = cfgOf(id);
          const rateKey = id + '|' + day;
          const historicalRate = historicalRates.get(rateKey);
          const cdi = historicalRate
            ? historicalRate.cdiAnnualPct
            : (typeof opts.cdiOf === 'function' ? opts.cdiOf(day) : opts.cdiAnnualPct);
          const effectiveCfg = historicalRate ? {
            ...cfg,
            rateType: historicalRate.rateType || cfg.rateType,
            rateValue: Number.isFinite(Number(historicalRate.rateValue)) ? Number(historicalRate.rateValue) : cfg.rateValue,
            capAmount: Number.isFinite(Number(historicalRate.capCents)) ? fromCents(Number(historicalRate.capCents)) : cfg.capAmount,
            excessRateValue: Number.isFinite(Number(historicalRate.excessRateValue)) ? Number(historicalRate.excessRateValue) : cfg.excessRateValue
          } : cfg;
          const amountCents = dailyYieldCents(effectiveCfg, state.assets[id].grossCents, Number(cdi) || 0);
          if (amountCents < 0) continue;
          const ev = {
            id: 'y-' + id + '-' + day, assetId: id, date: day, type: 'yield', amountCents, source: 'accrual',
            rate: {
              cdiAnnualPct: Number(cdi) || 0,
              rateType: normalizeRateType(effectiveCfg.rateType),
              rateValue: Number(effectiveCfg.rateValue) || 0,
              capCents: effectiveCfg.capAmount ? toCents(effectiveCfg.capAmount) : 0,
              excessRateValue: Number(effectiveCfg.excessRateValue) || 100
            }
          };
          applyEvent(state, ev, cfgOf);
          generated.push(ev);
        }
      }

      if (!isBusinessDay(day)) manualYields.forEach(ev => applyEvent(state, ev, cfgOf));
      for (const ev of sortEvents(nonYieldEvents)) applyEvent(state, ev, cfgOf);
      day = addDaysISO(day, 1);
    }

    const futureManual = manualEvents.filter(ev => ev.date >= untilISO);
    const futureGenerated = generatedInput.filter(ev => ev.date >= untilISO);
    return sortEvents([
      ...auditEvents,
      ...manualEvents.filter(ev => ev.date < untilISO),
      ...futureManual,
      ...generated,
      ...futureGenerated
    ]);
  }

  // Média e mediana mensais líquidas na janela de até 12 meses.
  // A mediana evita que um resgate grande seguido de reaporte distorça a projeção.
  function monthlyNetContribution(events, todayISO, opts) {
    const windowMonths = Math.max(1, Math.min(120, Math.floor(Number(opts && opts.windowMonths) || 12)));
    const minMonths = Math.max(1, Math.floor(Number(opts && opts.minMonths) || 2));
    const curMi = monthIndex(todayISO);
    if (curMi === null || !Array.isArray(events)) {
      return { source: 'none', monthsCovered: 0, monthlyNetCents: 0, meanCents: 0, medianCents: 0, series: [] };
    }
    const nets = Object.create(null);
    let firstMi = null;
    for (const ev of activeLedgerEvents(events)) {
      if (!ev || ev.kind === 'opening' || ev.source === 'migration' || ev.excludeFromContribution === true
        || (ev.type !== 'deposit' && ev.type !== 'withdraw')) continue;
      const mi = monthIndex(ev.date);
      const amount = Number(ev.amountCents);
      if (mi === null || mi > curMi || !Number.isSafeInteger(amount) || amount < 0) continue;
      nets[mi] = (nets[mi] || 0) + (ev.type === 'deposit' ? amount : -amount);
      if (ev.type === 'deposit' && (firstMi === null || mi < firstMi)) firstMi = mi;
    }
    if (firstMi === null) {
      return { source: 'none', monthsCovered: 0, monthlyNetCents: 0, meanCents: 0, medianCents: 0, series: [] };
    }

    const monthsCovered = Math.max(1, Math.min(windowMonths, curMi - firstMi + 1));
    const series = [];
    for (let k = 0; k < monthsCovered; k++) series.push(nets[curMi - k] || 0);
    const meanCents = Math.round(series.reduce((s, v) => s + v, 0) / monthsCovered);
    const sorted = series.slice().sort((a, b) => a - b);
    const middle = Math.floor(sorted.length / 2);
    const medianCents = sorted.length % 2
      ? sorted[middle]
      : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
    const base = { monthsCovered, meanCents, medianCents, series };
    if (monthsCovered < minMonths) return { ...base, source: 'short', monthlyNetCents: 0 };
    return { ...base, source: 'history', monthlyNetCents: Math.max(0, medianCents) };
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

  function openingEvent(assetId, balanceCents, dateISO, taxMode = 'regressive') {
    return validateEvent({
      id: `open-${assetId}`, assetId, date: dateISO, type: 'deposit',
      amountCents: balanceCents, taxMode, kind: 'opening', source: 'migration'
    });
  }

  return {
    parseISO, addDaysISO, legacyMigrationCutoffDate, easterSunday, holidaysOf, isBusinessDay,
    pendingBusinessDays, nextBusinessDay, normalizeRateType,
    assetDailyGainAndRates, accrueBusinessDays,
    contributionTrend, round2,
    toCents, fromCents, iofPct, irPerMille, daysBetween, taxOnGain, allocateProRata,
    appendEvent, sortEvents, reversalInfo, activeLedgerEvents, replay, valuation, dailyYieldCents, accrueLedger,
    monthlyNetContribution, estimateGoalETA, openingEvent
  };
});
