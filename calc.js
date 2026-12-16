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

  // =====================================================================
  // MOTOR V2 — centavos inteiros + livro de eventos append-only
  // Nada aqui altera os dados recebidos: toda função devolve estruturas novas.
  // =====================================================================

  const toCents = (reais) => Math.round(Number(reais) * 100);
  const fromCents = (cents) => cents / 100;

  // IOF regressivo (% do rendimento) por dia corrido de aplicação: dia 1 = 96% ... dia 30 = 0%.
  const IOF_TABLE = [96, 93, 90, 86, 83, 80, 76, 73, 70, 66, 63, 60, 56, 53, 50, 46, 43, 40, 36, 33, 30, 26, 23, 20, 16, 13, 10, 6, 3, 0];
  function iofPct(days) {
    if (days >= 30) return 0;
    if (days <= 1) return 96;
    return IOF_TABLE[days - 1];
  }

  // IR regressivo em milésimos (225 = 22,5%).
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

  // taxMode: 'regressive' (padrão) | 'exempt' (ex.: FGTS, LCI/LCA) | 'net_reported' (saldo já líquido, ex.: extrato do PicPay).
  // Imposto sobre o ganho de uma fatia resgatada. Arredonda para baixo (confere com os extratos do Inter).
  function taxOnGain(gainCents, days, taxMode) {
    if (taxMode === 'exempt' || taxMode === 'net_reported' || gainCents <= 0) {
      return { iofCents: 0, irCents: 0, taxCents: 0 };
    }
    const iofCents = Math.floor(gainCents * iofPct(days) / 100);
    const irCents = Math.floor((gainCents - iofCents) * irPerMille(days) / 1000);
    return { iofCents, irCents, taxCents: iofCents + irCents };
  }

  // Rateio proporcional em centavos (maior resto): a soma das partes é sempre exatamente o total.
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

  // Livro append-only: devolve um array novo, nunca altera o anterior.
  function appendEvent(events, ev) {
    validateEvent(ev);
    if (events.some(e => e.id === ev.id)) throw new Error(`Evento duplicado: ${ev.id}`);
    return events.concat([ev]);
  }

  // Aplica um evento ao estado. Ordem no mesmo dia (feita em replay): rendimento → aporte → resgate,
  // assim um aporte do dia não rende no próprio dia e um resgate do dia já leva o rendimento.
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
      a.lots.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : 0)); // PEPS (sort estável)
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

  // Reconstrói o estado a partir do livro. assetsCfg = { [assetId]: { taxMode, ... } }. opts.asOf limita a data.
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

  // Valor bruto, impostos e líquido de cada ativo/lote numa data (como se tudo fosse resgatado nesse dia).
  function valuation(state, assetsCfg, asOfISO) {
    const out = { assets: {}, grossCents: 0, taxCents: 0, netCents: 0 };
    for (const id of Object.keys(state.assets)) {
      const mode = ((assetsCfg && assetsCfg[id]) || {}).taxMode;
      const lots = state.assets[id].lots.map(l => {
        const days = daysBetween(l.date, asOfISO);
        const gainCents = l.grossCents - l.principalCents;
        const tax = taxOnGain(gainCents, days, mode);
        return { id: l.id, date: l.date, days, principalCents: l.principalCents, grossCents: l.grossCents,
          gainCents, ...tax, netCents: l.grossCents - tax.taxCents };
      });
      const sum = (k) => lots.reduce((s, l) => s + l[k], 0);
      out.assets[id] = { lots, grossCents: sum('grossCents'), taxCents: sum('taxCents'), netCents: sum('netCents') };
      out.grossCents += out.assets[id].grossCents;
      out.taxCents += out.assets[id].taxCents;
      out.netCents += out.assets[id].netCents;
    }
    return out;
  }

  // Rendimento bruto do dia, em centavos, para o ativo inteiro (teto tipo PicPay incluso).
  function dailyYieldCents(cfg, balanceCents, cdiAnnualPct) {
    const r = assetDailyGainAndRates({
      balance: balanceCents / 100, rateType: cfg.rateType, rateValue: cfg.rateValue,
      capAmount: cfg.capAmount, excessRateValue: cfg.excessRateValue, irRate: 0
    }, cdiAnnualPct, false);
    return Math.round(r.dailyGain * 100);
  }

  // Gera os eventos de rendimento dos dias úteis pendentes (D > último rendimento e D < untilISO).
  // Cada evento grava a taxa usada naquele dia; eventos antigos nunca são recalculados.
  // opts: { untilISO, cdiAnnualPct (ou cdiOf(dateISO)) }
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
            cdiAnnualPct: cdi, rateType: cfg.rateType || 'cdi', rateValue: cfg.rateValue,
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

  // Aporte líquido mensal (aportes − resgates) por mês de calendário na janela de até 6 meses (mês atual incluso).
  // Usa o MENOR entre média e mediana, nunca abaixo de zero: um resgate grande seguido do reaporte do mesmo
  // dinheiro não infla a projeção, e a projeção automática nunca fica negativa.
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
    if (firstMi === null) return { source: 'none', monthsCovered: 0, monthlyNetCents: 0, meanCents: 0, medianCents: 0, series: [] };

    const monthsCovered = Math.max(1, Math.min(windowMonths, curMi - firstMi + 1));
    const series = [];
    for (let k = 0; k < monthsCovered; k++) series.push(nets[curMi - k] || 0);
    const meanCents = Math.floor(series.reduce((s, v) => s + v, 0) / monthsCovered);
    const sorted = series.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const medianCents = sorted.length % 2 ? sorted[mid] : Math.floor((sorted[mid - 1] + sorted[mid]) / 2);
    const base = { monthsCovered, meanCents, medianCents, series };
    if (monthsCovered < minMonths) return { ...base, source: 'short', monthlyNetCents: 0 };
    return { ...base, source: 'history', monthlyNetCents: Math.max(0, Math.min(meanCents, medianCents)) };
  }

  // Prazo até a meta, em dias úteis, simulando dia a dia. Aporte mensal entra no 1º dia útil de cada mês
  // posterior ao atual. Chamado de novo a cada +1 d.u., o prazo acompanha o saldo atualizado.
  // p: { balanceCents, goalCents, monthlyNetCents, effectiveDailyRate, todayISO, maxYears }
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

  // Lote de abertura para migrar um saldo antigo: principal = saldo, então nenhum ganho acumulado é inventado.
  // A data define a faixa de IR dos ganhos futuros; a mais recente é a mais conservadora.
  function openingEvent(assetId, balanceCents, dateISO) {
    return validateEvent({
      id: `open-${assetId}`, assetId, date: dateISO, type: 'deposit',
      amountCents: balanceCents, kind: 'opening', source: 'migration'
    });
  }

  return {
    parseISO, addDaysISO, easterSunday, holidaysOf, isBusinessDay,
    pendingBusinessDays, nextBusinessDay,
    assetDailyGainAndRates, accrueBusinessDays,
    contributionTrend, round2,
    // motor v2
    toCents, fromCents, iofPct, irPerMille, daysBetween, taxOnGain, allocateProRata,
    appendEvent, sortEvents, replay, valuation, dailyYieldCents, accrueLedger,
    monthlyNetContribution, estimateGoalETA, openingEvent
  };
});
