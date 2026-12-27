// KTBudget — Budget vs Actual (KPIs, Category View, YTD View & 12-Mo Drilldown)

const ACTIVE_SCOPE_STORAGE_KEY = 'ktbudget_active_scope';
let activeScope = (function loadActiveScope() {
  try {
    const saved = localStorage.getItem(ACTIVE_SCOPE_STORAGE_KEY);
    if (saved === 'personal' || saved === 'business' || saved === 'all') return saved;
  } catch (e) {}
  return 'personal';
})();

function setActiveScope(scope) {
  if (scope !== 'personal' && scope !== 'business' && scope !== 'all') return;
  activeScope = scope;
  try {
    localStorage.setItem(ACTIVE_SCOPE_STORAGE_KEY, activeScope);
  } catch (e) {}

  // Sync Budget vs Actual table Impact filter with master scope toggle
  bvaState.impact = activeScope === 'all' ? '' : activeScope;
  const impEl = document.getElementById('bvaFilterImpact');
  if (impEl) impEl.value = bvaState.impact;

  renderKpis();
  renderTaxSummary();
  renderBudgetTable();
}

function getGroupBucketKey(g) {
  const isGoal = g.Goal === 'Yes';
  const isBiz = (g.Impact || 'personal').toLowerCase() === 'business';
  if (!isGoal && !isBiz) return 'personalOperating';
  if (!isGoal && isBiz) return 'businessOperating';
  if (isGoal && !isBiz) return 'personalGoals';
  return 'businessGoals';
}

function renderKpis() {
  const priorMo = getPriorMonth(appState.selectedMonth);
  const [currYear, currMonthStr] = appState.selectedMonth.split('-');
  const M = parseInt(currMonthStr, 10) || 1;
  const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthShort = monthNamesShort[Math.max(0, Math.min(11, M - 1))] || currMonthStr;
  const moLabel = M === 1 ? '1 mo' : `${M} mos`;

  const isNonExpenseGroup = (grpId) => isNonExpenseGroupId(grpId);
  const isIncomeGroup = (grpId) => isIncomeGroupId(grpId);

  const makeBucket = () => ({ target: 0, ytdTargetPace: 0, actual: 0, prior: 0, ytdActual: 0, totalTargetPool: 0, groupCount: 0 });
  const buckets = {
      personalOperating: makeBucket(),
      businessOperating: makeBucket(),
      personalGoals: makeBucket(),
      businessGoals: makeBucket()
  };

  const incomeByImpact = { personal: 0, business: 0 };

  db.groups.forEach(g => {
      if (isNonExpenseGroup(g.Group_ID) || g.isCustodial) return;
      const bKey = getGroupBucketKey(g);
      const bucket = buckets[bKey];
      bucket.groupCount += 1;

      const groupGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
      let childrenTargetsTotal = 0;
      let childrenYtdPaceTotal = 0;

      groupGc.forEach(gc => {
          childrenTargetsTotal += getEffectiveMonthlyTarget(gc.Category_ID, appState.selectedMonth);
          childrenYtdPaceTotal += getEffectiveYtdTargetPace(gc.Category_ID, appState.selectedMonth);
      });

      const grpBg = getEffectiveBudgetRule(g.Group_ID, appState.selectedMonth);
      if (isTotalTargetRule(grpBg)) {
          bucket.totalTargetPool += Number(grpBg.Amount !== undefined ? grpBg.Amount : grpBg.Target_Value) || 0;
      }
      const grpTarget = getEffectiveMonthlyTarget(g.Group_ID, appState.selectedMonth);
      const grpYtdPace = getEffectiveYtdTargetPace(g.Group_ID, appState.selectedMonth);
      bucket.target += Math.max(grpTarget, childrenTargetsTotal);
      bucket.ytdTargetPace += Math.max(grpYtdPace, childrenYtdPaceTotal);
  });

  db.transactions.forEach(t => {
    if (t.Include !== '1') return;
    const amt = Number(t.Amount) || 0;
    let resolvedGrpId = t.Group_ID;
    if (!resolvedGrpId && t.Category_ID) {
        const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
        if (gc) resolvedGrpId = gc.Group_ID;
    }
    if (!resolvedGrpId) return;
    if (isCustodialGroup(resolvedGrpId)) return;

    if (isIncomeGroup(resolvedGrpId)) {
      if (t.Month === appState.selectedMonth) {
        const gObj = db.groups.find(x => x.Group_ID === resolvedGrpId);
        const imp = (gObj && (gObj.Impact || '').toLowerCase() === 'business') ? 'business' : 'personal';
        incomeByImpact[imp] += amt;
      }
      return;
    }
    if (isNonExpenseGroup(resolvedGrpId)) return;

    const grpObj = db.groups.find(x => x.Group_ID === resolvedGrpId);
    if (!grpObj) return;
    const bucket = buckets[getGroupBucketKey(grpObj)];
    if (t.Month === appState.selectedMonth) bucket.actual += amt;
    if (t.Month === priorMo) bucket.prior += amt;
    if (t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth) {
      bucket.ytdActual += amt;
    }
  });

  const combineScope = (pers, biz, scope) => {
    if (scope === 'personal') return pers;
    if (scope === 'business') return biz;
    return {
      target: pers.target + biz.target,
      ytdTargetPace: pers.ytdTargetPace + biz.ytdTargetPace,
      actual: pers.actual + biz.actual,
      prior: pers.prior + biz.prior,
      ytdActual: pers.ytdActual + biz.ytdActual,
      totalTargetPool: pers.totalTargetPool + biz.totalTargetPool,
      groupCount: pers.groupCount + biz.groupCount
    };
  };

  const scopeLabelMap = { personal: 'Personal', business: 'Business', all: 'All (Personal + Business)' };

  // --- Master Header Metadata & Segmented Scope Toggle ---
  const masterMetaEl = document.getElementById('kpiMasterPeriodMeta');
  if (masterMetaEl) {
    masterMetaEl.textContent = `• ${monthShort} ${currYear} (YTD: Jan–${monthShort}, ${moLabel})`;
  }

  ['personal', 'business', 'all'].forEach(sc => {
    const btn = document.getElementById(`kpiScopeBtn-${sc}`);
    if (btn) {
      btn.className = activeScope === sc
        ? 'px-3 py-1 rounded-md text-[11px] font-bold transition bg-white text-indigo-700 shadow-sm'
        : 'px-3 py-1 rounded-md text-[11px] font-bold transition text-slate-600 hover:text-slate-900';
    }
  });

  // --- ROW 1: MONTHLY OPERATING BUDGET ---
  const opData = combineScope(buckets.personalOperating, buckets.businessOperating, activeScope);
  const opIncome = activeScope === 'personal'
    ? incomeByImpact.personal
    : (activeScope === 'business' ? incomeByImpact.business : (incomeByImpact.personal + incomeByImpact.business));
  const opIsEmpty = Math.abs(opData.target) < 0.005
    && Math.abs(opData.actual) < 0.005
    && Math.abs(opData.prior) < 0.005
    && Math.abs(opData.ytdActual) < 0.005;

  const opMetaEl = document.getElementById('kpiOpScopeMeta');
  if (opMetaEl) opMetaEl.textContent = `• ${scopeLabelMap[activeScope]} (${opData.groupCount} group${opData.groupCount === 1 ? '' : 's'})`;

  const opSplitPill = document.getElementById('kpiOpAllSplitPill');
  if (opSplitPill) {
    if (activeScope === 'all' && !opIsEmpty) {
      opSplitPill.textContent = `Personal ${fmtCurrency(buckets.personalOperating.actual)} • Business ${fmtCurrency(buckets.businessOperating.actual)}`;
      opSplitPill.classList.remove('hidden');
    } else {
      opSplitPill.classList.add('hidden');
    }
  }

  const opGrid = document.getElementById('kpiOpCardsGrid');
  const opEmpty = document.getElementById('kpiOpEmptyStrip');
  if (opGrid && opEmpty) {
    opGrid.classList.toggle('hidden', opIsEmpty);
    opEmpty.classList.toggle('hidden', !opIsEmpty);
    if (opIsEmpty) {
      const emptyTxt = document.getElementById('kpiOpEmptyText');
      if (emptyTxt) emptyTxt.textContent = `No ${scopeLabelMap[activeScope]} Operating targets or YTD actuals through ${appState.selectedMonth}.`;
    }
  }

  const opVar = opData.target - opData.actual;
  const curActualLabelEl = document.getElementById('kpiCurrentActualLabel');
  if (curActualLabelEl) curActualLabelEl.textContent = `${monthShort} Actual`;

  document.getElementById('kpiMonthlyTarget').textContent = fmtWholeCurrency(opData.target);
  document.getElementById('kpiTargetSub').textContent = `${scopeLabelMap[activeScope]} Operating Groups • Click to audit`;
  document.getElementById('kpiCurrentActual').textContent = fmtWholeCurrency(opData.actual);

  const priorDiff = opData.actual - opData.prior;
  const priorDeltaStr = opData.prior > 0.004 ? ` (${fmtWholeCurrency(priorDiff, true)})` : '';
  const incShareStr = opIncome > 0.004 ? ` • ${Math.round((opData.actual / opIncome) * 100)}% of Income` : '';
  document.getElementById('kpiPriorActualSub').textContent = `Prior: ${fmtWholeCurrency(opData.prior)}${priorDeltaStr}${incShareStr}`;

  document.getElementById('kpiVariance').textContent = fmtWholeCurrency(opVar, true);
  document.getElementById('kpiVariance').className = `text-2xl font-extrabold mt-1 font-mono-num ${opData.target === 0 && Math.abs(opData.actual) < 0.005 ? 'text-slate-700' : (opVar < -0.5 ? 'text-rose-600' : 'text-emerald-600')}`;

  const opVarSubEl = document.getElementById('kpiVarianceSub');
  if (opData.target > 0) {
    const opUtil = Math.round((opData.actual / opData.target) * 100);
    opVarSubEl.textContent = opVar < -0.5
      ? `⚠ Over ${monthShort} target (${opUtil}%)`
      : `✓ Under target (${opUtil}%)`;
    opVarSubEl.className = `text-[11px] font-medium mt-1 leading-snug ${opVar < -0.5 ? 'text-rose-600' : 'text-emerald-600'}`;
  } else {
    opVarSubEl.textContent = 'No monthly target set (—)';
    opVarSubEl.className = 'text-[11px] font-medium mt-1 leading-snug text-slate-500';
  }

  // Operating Card 4: YTD Pace with Status Pill (Green <= +2%, Amber +2% to +7%, Red > +7%) & Explicit Variance
  const ytdTargetPace = opData.ytdTargetPace;
  const ytdPaceVar = ytdTargetPace - opData.ytdActual;
  const ytdOverAmt = opData.ytdActual - ytdTargetPace;
  const ytdOverPct = ytdTargetPace > 0.004 ? ((ytdOverAmt / ytdTargetPace) * 100) : 0;
  const ytdPaceEl = document.getElementById('kpiYtdPaceVariance');
  const ytdPaceSubEl = document.getElementById('kpiYtdPaceSub');
  const ytdPillEl = document.getElementById('kpiYtdPaceStatusPill');

  let paceTier = 'green';
  if (ytdTargetPace > 0.004 && ytdOverPct > 7) paceTier = 'red';
  else if (ytdTargetPace > 0.004 && ytdOverPct > 2) paceTier = 'amber';

  if (opData.target === 0 && Math.abs(opData.ytdActual) < 0.005) {
    ytdPaceEl.textContent = '$0';
    ytdPaceEl.className = 'text-2xl font-extrabold mt-1 font-mono-num text-slate-700';
    if (ytdPillEl) {
      ytdPillEl.textContent = '—';
      ytdPillEl.className = 'px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-slate-100 text-slate-600';
    }
    ytdPaceSubEl.textContent = `YTD: $0 / $0 (${moLabel})`;
  } else {
    const valColor = paceTier === 'red' ? 'text-rose-600' : (paceTier === 'amber' ? 'text-amber-600' : 'text-emerald-600');
    ytdPaceEl.textContent = fmtWholeCurrency(ytdPaceVar, true);
    ytdPaceEl.className = `text-2xl font-extrabold mt-1 font-mono-num ${valColor}`;
    if (ytdPillEl) {
      if (paceTier === 'red') {
        ytdPillEl.textContent = 'Over Pace';
        ytdPillEl.className = 'px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-rose-100 text-rose-800 border border-rose-200';
      } else if (paceTier === 'amber') {
        ytdPillEl.textContent = 'Watch';
        ytdPillEl.className = 'px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-amber-100 text-amber-900 border border-amber-200';
      } else {
        ytdPillEl.textContent = 'On Pace';
        ytdPillEl.className = 'px-1.5 py-0.5 rounded-full text-[9px] font-extrabold uppercase bg-emerald-100 text-emerald-800 border border-emerald-200';
      }
    }
    const pctStr = ytdTargetPace > 0.004 ? `${ytdOverPct >= 0 ? '+' : ''}${ytdOverPct.toFixed(1)}%` : '—';
    const dirWord = ytdOverAmt > 0.5 ? 'over pace' : 'under pace';
    ytdPaceSubEl.textContent = `${fmtWholeCurrency(opData.ytdActual)} / ${fmtWholeCurrency(ytdTargetPace)} (${fmtWholeCurrency(ytdOverAmt, true)} • ${pctStr} ${dirWord})`;
  }

  // Operating Budget Nudge Banner: Top Driver (Expense Operating Category only) + Course-Correction Hint
  const nudgeBanner = document.getElementById('kpiOpNudgeBanner');
  const nudgeText = document.getElementById('kpiOpNudgeText');
  const nudgeHint = document.getElementById('kpiOpNudgeHint');
  if (nudgeBanner && nudgeText && nudgeHint) {
    if (!opIsEmpty && ytdTargetPace > 0.004 && ytdOverAmt > 0.5) {
      let topDriver = null;
      db.groups.forEach(g => {
        if (isNonExpenseGroup(g.Group_ID) || g.Goal === 'Yes' || g.isCustodial) return;
        const gImp = (g.Impact || 'personal').toLowerCase();
        if (activeScope !== 'all' && gImp !== activeScope) return;
        const gGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        gGc.forEach(gc => {
          const catObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
          const catYtdTarget = getEffectiveYtdTargetPace(gc.Category_ID, appState.selectedMonth);
          const catYtdAct = db.transactions
            .filter(t => t.Include === '1' && t.Category_ID === gc.Category_ID && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth)
            .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
          const over = catYtdAct - catYtdTarget;
          if (over > 0.5 && (!topDriver || over > topDriver.over)) {
            topDriver = { name: catObj ? catObj.Name : gc.Category_ID, over };
          }
        });
      });

      let fullYearOpTarget = 0;
      for (let m = 1; m <= 12; m++) {
        const mStr = `${currYear}-${String(m).padStart(2, '0')}`;
        db.groups.forEach(g => {
          if (isNonExpenseGroup(g.Group_ID) || g.Goal === 'Yes' || g.isCustodial) return;
          const gImp = (g.Impact || 'personal').toLowerCase();
          if (activeScope !== 'all' && gImp !== activeScope) return;
          const gGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
          let cSum = 0;
          gGc.forEach(gc => { cSum += getEffectiveMonthlyTarget(gc.Category_ID, mStr); });
          const gT = getEffectiveMonthlyTarget(g.Group_ID, mStr);
          fullYearOpTarget += Math.max(gT, cSum);
        });
      }

      const driverHtml = topDriver
        ? ` — top driver: <strong>${topDriver.name}</strong> (<span class="font-mono-num">${fmtWholeCurrency(topDriver.over, true)}</span>)`
        : '';
      nudgeText.innerHTML = `<strong>${paceTier === 'red' ? '🚨' : '⚠'} Pace alert:</strong> <span class="font-mono-num font-bold">${fmtWholeCurrency(ytdOverAmt, true)}</span> over YTD plan${driverHtml}.`;

      const remMonths = 12 - M;
      if (remMonths > 0) {
        const remPerMo = Math.max(0, (fullYearOpTarget - opData.ytdActual) / remMonths);
        nudgeHint.textContent = `Stay under ${fmtWholeCurrency(remPerMo)}/mo for the rest of ${currYear} to finish on plan`;
      } else {
        nudgeHint.textContent = `Final month of ${currYear} — ${fmtWholeCurrency(ytdOverAmt)} over annual pace`;
      }

      nudgeBanner.className = paceTier === 'red'
        ? 'rounded-lg px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-rose-50 border-rose-300 text-rose-950'
        : 'rounded-lg px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-50 border-amber-300 text-amber-950';
      nudgeBanner.classList.remove('hidden');
    } else {
      nudgeBanner.classList.add('hidden');
    }
  }

  // --- ROW 2: GOALS SUMMARY ---
  const gData = combineScope(buckets.personalGoals, buckets.businessGoals, activeScope);
  const gIsEmpty = Math.abs(gData.target) < 0.005
    && Math.abs(gData.actual) < 0.005
    && Math.abs(gData.prior) < 0.005
    && Math.abs(gData.ytdActual) < 0.005
    && Math.abs(gData.totalTargetPool) < 0.005;

  const gMetaEl = document.getElementById('kpiGoalScopeMeta');
  if (gMetaEl) gMetaEl.textContent = `• ${scopeLabelMap[activeScope]} (${gData.groupCount} goal${gData.groupCount === 1 ? '' : 's'})`;

  const gSplitPill = document.getElementById('kpiGoalAllSplitPill');
  if (gSplitPill) {
    if (activeScope === 'all' && !gIsEmpty) {
      gSplitPill.textContent = `Personal ${fmtCurrency(buckets.personalGoals.actual)} • Business ${fmtCurrency(buckets.businessGoals.actual)}`;
      gSplitPill.classList.remove('hidden');
    } else {
      gSplitPill.classList.add('hidden');
    }
  }

  const poolPill = document.getElementById('kpiGoalTotalPoolPill');
  if (poolPill) {
    if (gData.totalTargetPool > 0) {
      poolPill.textContent = `Total Target Balances: ${fmtCurrency(gData.totalTargetPool)}`;
      poolPill.classList.remove('hidden');
    } else {
      poolPill.classList.add('hidden');
    }
  }

  const gGrid = document.getElementById('kpiGoalCardsGrid');
  const gEmpty = document.getElementById('kpiGoalEmptyStrip');
  if (gGrid && gEmpty) {
    gGrid.classList.toggle('hidden', gIsEmpty);
    gEmpty.classList.toggle('hidden', !gIsEmpty);
    if (gIsEmpty) {
      const emptyTxt = document.getElementById('kpiGoalEmptyText');
      if (emptyTxt) emptyTxt.textContent = `No ${scopeLabelMap[activeScope]} Goal targets or YTD activity through ${appState.selectedMonth}.`;
    }
  }

  const gCurLabel = document.getElementById('kpiGoalCurrentActualLabel');
  if (gCurLabel) gCurLabel.textContent = `${monthShort} Goal Actual`;

  const gVar = gData.target - gData.actual;
  document.getElementById('kpiGoalMonthlyTarget').textContent = fmtWholeCurrency(gData.target);
  document.getElementById('kpiGoalTargetSub').textContent = gData.totalTargetPool > 0
    ? 'Scheduled Goals • Excl. Total Targets'
    : `${scopeLabelMap[activeScope]} Monthly Goal Targets`;
  document.getElementById('kpiGoalCurrentActual').textContent = fmtWholeCurrency(gData.actual);
  document.getElementById('kpiGoalPriorActualSub').textContent = `Prior (${priorMo}): ${fmtWholeCurrency(gData.prior)}`;
  document.getElementById('kpiGoalVariance').textContent = fmtWholeCurrency(gVar, true);
  document.getElementById('kpiGoalVariance').className = `text-2xl font-extrabold mt-1 font-mono-num ${gData.target === 0 ? 'text-slate-700' : (gVar < -0.5 ? 'text-rose-600' : 'text-emerald-600')}`;

  const gVarSubEl = document.getElementById('kpiGoalVarianceSub');
  if (gData.target > 0) {
    const gUtil = Math.round((gData.actual / gData.target) * 100);
    gVarSubEl.textContent = gVar < -0.5
      ? `⚠ Over monthly goal target (${gUtil}%)`
      : `✓ Within monthly goal target (${gUtil}%)`;
    gVarSubEl.className = `text-[11px] font-medium mt-1 leading-snug ${gVar < -0.5 ? 'text-rose-600' : 'text-emerald-600'}`;
  } else {
    gVarSubEl.textContent = gData.totalTargetPool > 0 ? 'Tracked via Total Target balance' : 'No monthly goal schedule';
    gVarSubEl.className = 'text-[11px] font-medium mt-1 leading-snug text-slate-500';
  }

  // Goals Card 4: YTD Goal Actual
  document.getElementById('kpiGoalYtdActual').textContent = fmtWholeCurrency(gData.ytdActual);
  const gYtdSubEl = document.getElementById('kpiGoalYtdSub');
  if (gData.target > 0 || gData.ytdTargetPace > 0) {
    gYtdSubEl.textContent = `vs. ${fmtWholeCurrency(gData.ytdTargetPace)} scheduled pace (${moLabel})`;
  } else if (gData.totalTargetPool > 0) {
    gYtdSubEl.textContent = `Jan–${monthShort} (${moLabel}) • Total Targets: ${fmtWholeCurrency(gData.totalTargetPool)}`;
  } else {
    gYtdSubEl.textContent = `Jan–${monthShort} Goal activity (${moLabel})`;
  }
}


function renderTaxSummary() {
  const previewEl = document.getElementById('taxSummaryPreview');
  const scopeBadgeEl = document.getElementById('taxSummaryScopeBadge');
  const grossEl = document.getElementById('taxKpiGrossIncome');
  const grossSubEl = document.getElementById('taxKpiGrossSub');
  const expectedEl = document.getElementById('taxKpiExpectedTax');
  const expectedSubEl = document.getElementById('taxKpiExpectedSub');
  const targetRateBadgeEl = document.getElementById('taxKpiTargetRateBadge');
  const estResLabelEl = document.getElementById('taxKpiReserveLabel');
  const estResEl = document.getElementById('taxKpiEstReserve');
  const estResSubEl = document.getElementById('taxKpiEstReserveSub');
  const coveredEl = document.getElementById('taxKpiTotalCovered');
  const rateSubEl = document.getElementById('taxKpiEffRateSub');
  const shortfallBanner = document.getElementById('taxShortfallBanner');
  const shortfallBannerText = document.getElementById('taxShortfallBannerText');
  const tbody = document.getElementById('taxBreakdownBody');
  if (!previewEl || !grossEl || !tbody) return;

  const [currYear, currMonthStr] = appState.selectedMonth.split('-');
  const M = parseInt(currMonthStr, 10) || 1;
  const scopeLabelMap = { personal: 'Personal', business: 'Business', all: 'All' };
  if (scopeBadgeEl) scopeBadgeEl.textContent = scopeLabelMap[activeScope] || 'Personal';

  const matchesScope = (impact) => {
    const norm = (impact || 'personal').toLowerCase();
    return activeScope === 'all' || norm === activeScope;
  };

  // 1. Aggregate YTD Income (Net, Withheld at Source, Gross, Untaxed Net) by Income category
  let ytdNetIncome = 0;
  let ytdWithheld = 0;
  let withheldTxnCount = 0;
  let hasNegIncomeAny = false;
  const grossByScope = { personal: 0, business: 0 };
  const incomeSourceRows = new Map();

  db.transactions.forEach(t => {
    if (t.Include !== '1' || !t.Month || !t.Month.startsWith(`${currYear}-`) || t.Month > appState.selectedMonth) return;
    let grpId = t.Group_ID;
    if (!grpId && t.Category_ID) {
      const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
      if (gc) grpId = gc.Group_ID;
    }
    if (!isIncomeGroupId(grpId) || isCustodialGroup(grpId)) return;

    const grpObj = db.groups.find(g => g.Group_ID === grpId);
    const catObj = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
    const impact = (catObj && catObj.Impact) || (grpObj && grpObj.Impact) || 'personal';
    if (!matchesScope(impact)) return;

    const net = Number(t.Amount) || 0;
    const tw = Math.max(0, Number(t.Tax_Withheld) || 0);
    const normImp = (impact || 'personal').toLowerCase() === 'business' ? 'business' : 'personal';
    grossByScope[normImp] += (net + tw);
    ytdNetIncome += net;
    ytdWithheld += tw;
    if (tw > 0) withheldTxnCount += 1;

    const key = t.Category_ID ? `C|${t.Category_ID}` : `G|${grpId}`;
    if (!incomeSourceRows.has(key)) {
      incomeSourceRows.set(key, {
        label: catObj ? catObj.Name : (grpObj ? `${grpObj.Name} (Direct)` : 'Income'),
        net: 0,
        withheld: 0,
        untaxedNet: 0,
        taxedCount: 0
      });
    }
    const row = incomeSourceRows.get(key);
    row.net += net;
    row.withheld += tw;
    if (tw > 0) row.taxedCount += 1;
    else row.untaxedNet += net;
  });

  const ytdGrossIncome = ytdNetIncome + ytdWithheld;

  // 2. Aggregate % of Income rules matching activeScope (deduplicated by Target_Ref_ID)
  let ytdEstAccrued = 0;
  let ytdEstPaid = 0;
  const taxRuleRows = [];
  const seenRuleTargets = new Set();

  db.budgets.forEach(b => {
    if (!isPctIncomeRule(b) || !b.Target_Ref_ID || seenRuleTargets.has(b.Target_Ref_ID)) return;
    const activeRules = getEffectiveBudgetRules(b.Target_Ref_ID, appState.selectedMonth).filter(isPctIncomeRule);
    if (activeRules.length === 0) return;
    const primaryRule = activeRules[0];

    let targetName = primaryRule.Target_Ref_ID;
    let impact = 'personal';
    let isGroupScope = primaryRule.Scope_Level === 'Group';
    if (isGroupScope) {
      const g = db.groups.find(x => x.Group_ID === primaryRule.Target_Ref_ID);
      if (g) {
        if (isIncomeGroupId(g.Group_ID) || g.isCustodial) return;
        targetName = g.Name;
        impact = g.Impact || 'personal';
      }
    } else {
      const c = db.categories.find(x => x.Category_ID === primaryRule.Target_Ref_ID);
      const gc = db.group_category.find(x => x.Category_ID === primaryRule.Target_Ref_ID);
      const pg = gc ? db.groups.find(x => x.Group_ID === gc.Group_ID) : null;
      if (pg && (isIncomeGroupId(pg.Group_ID) || pg.isCustodial)) return;
      if (c) {
        targetName = c.Name;
        impact = c.Impact || (pg && pg.Impact) || 'personal';
      }
    }
    if (!matchesScope(impact)) return;
    seenRuleTargets.add(primaryRule.Target_Ref_ID);

    const accrued = activeRules.reduce((s, r) => s + getRuleYtdTargetPace(r, appState.selectedMonth), 0);
    let paid = 0;
    if (isGroupScope) {
      const catIds = db.group_category.filter(x => x.Group_ID === primaryRule.Target_Ref_ID).map(x => x.Category_ID);
      paid = db.transactions
        .filter(t => t.Include === '1' && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth && (t.Group_ID === primaryRule.Target_Ref_ID || (t.Category_ID && catIds.includes(t.Category_ID))))
        .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
    } else {
      paid = db.transactions
        .filter(t => t.Include === '1' && t.Category_ID === primaryRule.Target_Ref_ID && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth)
        .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
    }
    const negWarn = activeRules.some(r => hasNegativeSourceIncomeYtd(r, appState.selectedMonth));
    if (negWarn) hasNegIncomeAny = true;

    const sourceBadgeText = activeRules.length === 1
      ? `${Number(primaryRule.Amount) || 0}% of ${getPctIncomeSourceLabel(primaryRule)}`
      : activeRules.map(r => `${Number(r.Amount) || 0}% ${getPctIncomeSourceLabel(r)}`).join(' + ');

    ytdEstAccrued += accrued;
    ytdEstPaid += paid;
    taxRuleRows.push({
      label: targetName,
      sourceBadgeText,
      accrued,
      paid,
      reserveDue: accrued - paid,
      negWarn
    });
  });

  // 2b. Bound Direct Tax Categories & Fallback countsAsTaxPayment categories (excluding categories already counted in seenRuleTargets)
  const persTaxCfg = (typeof getScopeTaxSettings === 'function') ? getScopeTaxSettings('personal') : { targetRate: 0, directTaxCategoryId: null };
  const bizTaxCfg = (typeof getScopeTaxSettings === 'function') ? getScopeTaxSettings('business') : { targetRate: 0, directTaxCategoryId: null };
  const boundDirectIds = new Set();
  if ((activeScope === 'personal' || activeScope === 'all') && persTaxCfg.directTaxCategoryId) boundDirectIds.add(persTaxCfg.directTaxCategoryId);
  if ((activeScope === 'business' || activeScope === 'all') && bizTaxCfg.directTaxCategoryId) boundDirectIds.add(bizTaxCfg.directTaxCategoryId);

  let ytdDirectFlagPaid = 0;
  const directTaxCatRows = [];
  db.categories.forEach(c => {
    const isBound = boundDirectIds.has(c.Category_ID);
    const isFallbackFlag = Boolean(c.countsAsTaxPayment);
    if ((!isBound && !isFallbackFlag) || seenRuleTargets.has(c.Category_ID)) return;
    const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
    const pg = gc ? db.groups.find(x => x.Group_ID === gc.Group_ID) : null;
    if (pg && (getGroupClass(pg) !== 'Expense' || pg.isCustodial)) return;
    const impact = c.Impact || (pg && pg.Impact) || 'personal';
    if (!isBound && !matchesScope(impact)) return;

    const paid = db.transactions
      .filter(t => t.Include === '1' && t.Category_ID === c.Category_ID && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth)
      .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
    ytdDirectFlagPaid += paid;
    directTaxCatRows.push({ label: c.Name, paid, isBound });
  });

  const ytdDirectTotalPaid = ytdEstPaid + ytdDirectFlagPaid;
  const estReserveDue = ytdEstAccrued - ytdEstPaid;
  const totalCovered = ytdWithheld + ytdDirectTotalPaid;
  const effRatePaid = ytdGrossIncome > 0.004 ? ((totalCovered / ytdGrossIncome) * 100) : 0;

  let expectedTax = 0;
  let hasTargetRate = false;
  let rateDisplayLabel = '';
  if (activeScope === 'personal') {
    hasTargetRate = persTaxCfg.targetRate > 0;
    expectedTax = grossByScope.personal * persTaxCfg.targetRate;
    rateDisplayLabel = `${Math.round(persTaxCfg.targetRate * 10000) / 100}%`;
  } else if (activeScope === 'business') {
    hasTargetRate = bizTaxCfg.targetRate > 0;
    expectedTax = grossByScope.business * bizTaxCfg.targetRate;
    rateDisplayLabel = `${Math.round(bizTaxCfg.targetRate * 10000) / 100}%`;
  } else {
    hasTargetRate = persTaxCfg.targetRate > 0 || bizTaxCfg.targetRate > 0;
    expectedTax = (grossByScope.personal * persTaxCfg.targetRate) + (grossByScope.business * bizTaxCfg.targetRate);
    const blended = ytdGrossIncome > 0.004 ? ((expectedTax / ytdGrossIncome) * 100) : 0;
    rateDisplayLabel = `${blended.toFixed(1)}% blended`;
  }
  const targetRate = activeScope === 'business'
    ? Math.round(bizTaxCfg.targetRate * 10000) / 100
    : Math.round(persTaxCfg.targetRate * 10000) / 100;
  const shortfall = hasTargetRate ? (expectedTax - totalCovered) : estReserveDue;

  // Update header preview (whole dollars)
  const reservePreviewStr = hasTargetRate
    ? (shortfall > 0.5
        ? `Shortfall: ${fmtWholeCurrency(shortfall)} (of ${fmtWholeCurrency(expectedTax)} @ ${rateDisplayLabel})`
        : `On Track (+${fmtWholeCurrency(Math.abs(shortfall))} ahead @ ${rateDisplayLabel})`)
    : (estReserveDue > 0.5
        ? `Est. Reserve Due: ${fmtWholeCurrency(estReserveDue)}`
        : (ytdEstAccrued > 0 || ytdDirectTotalPaid > 0 ? `Est. Paid Ahead: +${fmtWholeCurrency(Math.abs(estReserveDue))}` : 'Reserve Due: $0'));
  previewEl.textContent = `Gross: ${fmtWholeCurrency(ytdGrossIncome)} · Covered: ${fmtWholeCurrency(totalCovered)} (${effRatePaid.toFixed(1)}%) · ${reservePreviewStr}`;

  // Update Shortfall / On-Track Nudge Banner
  if (shortfallBanner && shortfallBannerText) {
    if (!hasTargetRate) {
      shortfallBannerText.innerHTML = `💡 <strong>Configure Tax Settings</strong> (target rate % &amp; Direct Tax category) to calculate <strong>Expected Tax</strong> and projected shortfall automatically.`;
      shortfallBanner.className = 'rounded-lg px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-slate-50 border-slate-200 text-slate-700';
      shortfallBanner.classList.remove('hidden');
    } else if (shortfall > 0.5) {
      shortfallBannerText.innerHTML = `⚠ <strong>Projected Shortfall:</strong> <span class="font-mono-num font-bold">${fmtWholeCurrency(shortfall)}</span> remaining to cover expected taxes (<span class="font-mono-num">${fmtWholeCurrency(totalCovered)}</span> covered of <span class="font-mono-num">${fmtWholeCurrency(expectedTax)}</span> expected at ${rateDisplayLabel}).`;
      shortfallBanner.className = 'rounded-lg px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-amber-50 border-amber-300 text-amber-950';
      shortfallBanner.classList.remove('hidden');
    } else {
      shortfallBannerText.innerHTML = `✓ <strong>On Track:</strong> Taxes covered exceed projected liability by <span class="font-mono-num font-bold">${fmtWholeCurrency(Math.abs(shortfall))}</span> (<span class="font-mono-num">${fmtWholeCurrency(totalCovered)}</span> covered of <span class="font-mono-num">${fmtWholeCurrency(expectedTax)}</span> expected at ${rateDisplayLabel}).`;
      shortfallBanner.className = 'rounded-lg px-3.5 py-2.5 border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-emerald-50 border-emerald-300 text-emerald-950';
      shortfallBanner.classList.remove('hidden');
    }
  }

  // Update 4 KPI cards (whole dollars)
  grossEl.textContent = fmtWholeCurrency(ytdGrossIncome);
  grossSubEl.textContent = `Net: ${fmtWholeCurrency(ytdNetIncome)} + Withheld: ${fmtWholeCurrency(ytdWithheld)}`;

  coveredEl.textContent = fmtWholeCurrency(totalCovered);
  rateSubEl.textContent = `Withheld: ${fmtWholeCurrency(ytdWithheld)} + Direct: ${fmtWholeCurrency(ytdDirectTotalPaid)} (${effRatePaid.toFixed(1)}%)`;

  if (targetRateBadgeEl) {
    targetRateBadgeEl.textContent = hasTargetRate ? `⚙ ${rateDisplayLabel}` : '⚙ Tax Settings';
  }
  if (expectedEl && expectedSubEl) {
    if (hasTargetRate) {
      expectedEl.textContent = fmtWholeCurrency(expectedTax);
      expectedEl.className = 'text-2xl font-extrabold text-indigo-700 mt-1 font-mono-num';
      expectedSubEl.textContent = `${fmtWholeCurrency(ytdGrossIncome)} Gross × ${rateDisplayLabel}`;
    } else {
      expectedEl.textContent = '—';
      expectedEl.className = 'text-2xl font-extrabold text-slate-400 mt-1 font-mono-num';
      expectedSubEl.textContent = 'Click to open Tax Settings';
    }
  }

  if (estResLabelEl) {
    estResLabelEl.textContent = hasTargetRate ? 'Reserve Due (Shortfall)' : 'Est. Tax Reserve Due';
  }
  if (hasTargetRate) {
    if (shortfall > 0.5) {
      estResEl.textContent = fmtWholeCurrency(shortfall);
      estResEl.className = 'text-2xl font-extrabold text-amber-700 mt-1 font-mono-num';
      estResSubEl.textContent = `Expected ${fmtWholeCurrency(expectedTax)} − Covered ${fmtWholeCurrency(totalCovered)}`;
    } else {
      estResEl.textContent = `+${fmtWholeCurrency(Math.abs(shortfall))}`;
      estResEl.className = 'text-2xl font-extrabold text-emerald-700 mt-1 font-mono-num';
      estResSubEl.textContent = `Ahead of ${targetRate}% target${hasNegIncomeAny ? ' · ⚠ Neg. income' : ''}`;
    }
  } else {
    if (estReserveDue > 0.5) {
      estResEl.textContent = fmtWholeCurrency(estReserveDue);
      estResEl.className = 'text-2xl font-extrabold text-amber-700 mt-1 font-mono-num';
    } else if (ytdEstAccrued > 0 || ytdEstPaid > 0) {
      estResEl.textContent = `+${fmtWholeCurrency(Math.abs(estReserveDue))}`;
      estResEl.className = 'text-2xl font-extrabold text-emerald-700 mt-1 font-mono-num';
    } else {
      estResEl.textContent = '$0';
      estResEl.className = 'text-2xl font-extrabold text-slate-700 mt-1 font-mono-num';
    }
    estResSubEl.textContent = `Accrued: ${fmtWholeCurrency(ytdEstAccrued)} · Paid: ${fmtWholeCurrency(ytdEstPaid)}${hasNegIncomeAny ? ' · ⚠ Neg. income' : ''}`;
  }

  // Render breakdown rows
  let rowsHtml = '';
  const sortedIncome = Array.from(incomeSourceRows.values()).sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
  sortedIncome.forEach(r => {
    const gross = r.net + r.withheld;
    const negTag = r.net < -0.004 ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-bold" title="True Income should be positive — use Transactions Ledger → ± Flip Sign">⚠ Neg. income</span>' : '';
    rowsHtml += `
      <tr class="hover:bg-slate-50">
        <td class="py-2 pl-3.5 pr-2 font-semibold text-slate-800">${r.label}${negTag}</td>
        <td class="py-2 px-2"><span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">Income</span></td>
        <td class="py-2 px-2 text-right font-mono-num text-slate-700">${fmtCurrency(r.net)}</td>
        <td class="py-2 px-2 text-right font-mono-num ${r.withheld > 0 ? 'text-indigo-700 font-bold' : 'text-slate-400'}">${fmtCurrency(r.withheld)}</td>
        <td class="py-2 pl-2 pr-3.5 text-right font-mono-num font-bold text-slate-900">${fmtCurrency(gross)}</td>
      </tr>`;
  });

  taxRuleRows.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase())).forEach(r => {
    const resCls = r.reserveDue > 0.004 ? 'text-amber-700 font-bold' : 'text-emerald-700 font-bold';
    const resTxt = r.reserveDue > 0.004 ? `Due: ${fmtCurrency(r.reserveDue)}` : `Ahead: +${fmtCurrency(Math.abs(r.reserveDue))}`;
    const negTag = r.negWarn ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[9px] font-bold">⚠ Neg. income</span>' : '';
    rowsHtml += `
      <tr class="bg-indigo-50/20 hover:bg-indigo-50/50">
        <td class="py-2 pl-3.5 pr-2 font-semibold text-indigo-950">${r.label}${negTag}</td>
        <td class="py-2 px-2"><span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[10px] font-bold">${r.sourceBadgeText}</span></td>
        <td class="py-2 px-2 text-right font-mono-num text-slate-700">${fmtCurrency(r.paid)} <span class="text-[9px] text-slate-400">paid</span></td>
        <td class="py-2 px-2 text-right font-mono-num text-indigo-800 font-semibold">${fmtCurrency(r.accrued)} <span class="text-[9px] text-slate-400">accr</span></td>
        <td class="py-2 pl-2 pr-3.5 text-right font-mono-num ${resCls}">${resTxt}</td>
      </tr>`;
  });

  directTaxCatRows.sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase())).forEach(r => {
    const tagText = r.isBound ? '🛡 Direct Tax Category' : 'Direct Tax (Fallback)';
    const tagCls = r.isBound ? 'bg-sky-100 text-sky-900 border border-sky-200' : 'bg-emerald-100 text-emerald-900';
    rowsHtml += `
      <tr class="hover:bg-slate-50 bg-emerald-50/25">
        <td class="py-2 pl-3.5 pr-2 font-semibold text-slate-800">${r.label}</td>
        <td class="py-2 px-2"><span class="px-1.5 py-0.5 rounded ${tagCls} text-[10px] font-bold">${tagText}</span></td>
        <td class="py-2 px-2 text-right font-mono-num font-bold text-emerald-700">${fmtCurrency(r.paid)}</td>
        <td class="py-2 px-2 text-right font-mono-num text-slate-400">—</td>
        <td class="py-2 pl-2 pr-3.5 text-right font-mono-num text-emerald-700 font-semibold">Included in Covered</td>
      </tr>`;
  });

  tbody.innerHTML = rowsHtml || `<tr><td colspan="5" class="py-4 text-center text-slate-400 italic">No Income activity, direct tax payments, or % of Income tax rules recorded for ${currYear} in this scope yet.</td></tr>`;

  renderTaxSummaryNudges(matchesScope);
}

let taxNudgesExpanded = true;
const DISMISSED_NUDGES_STORAGE_KEY = 'ktbudget_dismissed_nudges_v1';

function loadDismissedNudges() {
  try {
    const raw = localStorage.getItem(DISMISSED_NUDGES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return parsed;
    }
  } catch (e) {}
  return {};
}

function saveDismissedNudges(map) {
  try {
    localStorage.setItem(DISMISSED_NUDGES_STORAGE_KEY, JSON.stringify(map || {}));
  } catch (e) {}
}

function dismissActiveNudge(dismissKey) {
  if (!dismissKey) return;
  const map = loadDismissedNudges();
  map[dismissKey] = true;
  saveDismissedNudges(map);
  renderTaxSummary();
  if (typeof renderTodosSuggestedActions === 'function') renderTodosSuggestedActions();
}

function resetDismissedNudges() {
  saveDismissedNudges({});
  renderTaxSummary();
  if (typeof renderTodosSuggestedActions === 'function') renderTodosSuggestedActions();
}

function getDismissedNudgeCount(yearMonth) {
  const allIncludingDismissed = getActiveNudges('all', yearMonth, true);
  const map = loadDismissedNudges();
  return allIncludingDismissed.filter(n => Boolean(map[n.dismissKey])).length;
}

function getActiveNudges(scope = 'all', yearMonth = appState.selectedMonth, includeDismissed = false) {
  const currMo = yearMonth || appState.selectedMonth;
  const currYear = currMo.split('-')[0];
  const priorMo = getPriorMonth(currMo);
  const dismissedMap = loadDismissedNudges();
  const matchesScope = (imp) => {
    const norm = (imp || 'personal').toLowerCase() === 'business' ? 'business' : 'personal';
    return scope === 'all' || norm === scope;
  };

  const nudges = [];
  const pushNudge = (n) => {
    const prefix = n.dismissScope === 'year' ? currYear : currMo;
    n.dismissKey = `${prefix}::${n.id}`;
    if (!includeDismissed && dismissedMap[n.dismissKey]) return;
    nudges.push(n);
  };

  // --- 1. TAX WITHHOLDING & UNWITHHELD INCOME SCAN ---
  const byIncCat = new Map();
  const hasIncomeByScope = { personal: false, business: false };

  db.transactions.forEach(t => {
    if (t.Include !== '1' || !t.Category_ID || !t.Month) return;
    const isYtd = t.Month.startsWith(`${currYear}-`) && t.Month <= currMo;
    if (!isYtd && t.Month !== priorMo) return;

    let grpId = t.Group_ID;
    if (!grpId) {
      const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
      if (gc) grpId = gc.Group_ID;
    }
    if (!isIncomeGroupId(grpId) || isCustodialGroup(grpId)) return;

    const grpObj = db.groups.find(g => g.Group_ID === grpId);
    const catObj = db.categories.find(c => c.Category_ID === t.Category_ID);
    const impact = ((catObj && catObj.Impact) || (grpObj && grpObj.Impact) || 'personal').toLowerCase() === 'business' ? 'business' : 'personal';
    if (!matchesScope(impact)) return;

    if (isYtd && ((Number(t.Amount) || 0) + Math.max(0, Number(t.Tax_Withheld) || 0)) > 0.004) {
      hasIncomeByScope[impact] = true;
    }

    if (!byIncCat.has(t.Category_ID)) {
      byIncCat.set(t.Category_ID, {
        catId: t.Category_ID,
        grpId: grpId,
        scope: impact,
        catName: catObj ? catObj.Name : t.Category_ID,
        taxExempt: Boolean(catObj && catObj.taxExempt),
        hasDefaultWh: Boolean(catObj && catObj.defaultWithholdingMode && catObj.defaultWithholdingMode !== 'none' && Number(catObj.defaultWithholdingValue) > 0),
        months: new Map(),
        ytdNet: 0,
        ytdTw: 0
      });
    }
    const rec = byIncCat.get(t.Category_ID);
    if (!rec.months.has(t.Month)) rec.months.set(t.Month, { net: 0, tw: 0 });
    const mRec = rec.months.get(t.Month);
    const netAmt = Number(t.Amount) || 0;
    const twAmt = Math.max(0, Number(t.Tax_Withheld) || 0);
    mRec.net += netAmt;
    mRec.tw += twAmt;
    if (isYtd) {
      rec.ytdNet += netAmt;
      rec.ytdTw += twAmt;
    }
  });

  // Active % of Income rules covering categories or parent income groups
  const coveredIncomeCats = new Set();
  const coveredIncomeGroups = new Set();
  db.budgets.forEach(b => {
    if (!isPctIncomeRule(b) || !b.Source_Ref_ID) return;
    if (b.Start_Month && currMo < b.Start_Month) return;
    if (b.Target_Month && currMo > b.Target_Month) return;
    if (b.Source_Scope === 'Group') coveredIncomeGroups.add(b.Source_Ref_ID);
    else coveredIncomeCats.add(b.Source_Ref_ID);
  });

  byIncCat.forEach(rec => {
    const currData = rec.months.get(currMo) || { net: 0, tw: 0 };
    const prevData = rec.months.get(priorMo) || { net: 0, tw: 0 };
    const anyWithheld = Array.from(rec.months.values()).some(m => m.tw > 0.004);

    // 1a. Missing Withholding
    if (anyWithheld || rec.hasDefaultWh) {
      const ytdMonthsSorted = Array.from(rec.months.keys())
        .filter(m => m.startsWith(`${currYear}-`) && m <= currMo)
        .sort()
        .reverse();
      ytdMonthsSorted.forEach(m => {
        const mData = rec.months.get(m);
        if (mData && mData.net > 0.004 && mData.tw <= 0.004) {
          const msg = (m === currMo && prevData.tw > 0.004)
            ? `${rec.catName}: $0 withheld in ${currMo} (was ${fmtCurrency(prevData.tw)} in ${priorMo}).`
            : (anyWithheld
                ? `${rec.catName}: $0 withheld in ${m} (other months have withholding).`
                : `${rec.catName}: $0 withheld in ${m} (category default withholding is configured).`);
          pushNudge({
            id: `wh_missing_${rec.catId}_${m}`,
            dismissScope: 'month',
            scope: rec.scope,
            category: 'tax_withholding',
            message: msg,
            meta: { catId: rec.catId, month: m }
          });
        }
      });
    }

    // 1b. Net Shifted, Withholding Unchanged
    if (prevData.tw > 0.004 && currData.tw > 0.004 && Math.abs(currData.tw - prevData.tw) < 0.005) {
      const absDelta = Math.abs(currData.net - prevData.net);
      const pctDelta = Math.abs(prevData.net) > 0.004 ? (absDelta / Math.abs(prevData.net)) : (absDelta > 25 ? 1 : 0);
      if (absDelta > 25 && pctDelta > 0.05) {
        pushNudge({
          id: `wh_shifted_${rec.catId}`,
          dismissScope: 'month',
          scope: rec.scope,
          category: 'tax_withholding',
          message: `${rec.catName}: Net changed in ${currMo} while Tax Withheld stayed at ${fmtCurrency(currData.tw)} — check for annual adjustment.`,
          meta: { catId: rec.catId, month: currMo }
        });
      }
    }

    // 2. Unwithheld / Uncovered Income Detection
    const isCoveredByRule = coveredIncomeCats.has(rec.catId) || coveredIncomeGroups.has(rec.grpId);
    if (rec.ytdNet > 0.004 && rec.ytdTw <= 0.004 && !rec.taxExempt && !isCoveredByRule && !rec.hasDefaultWh) {
      pushNudge({
        id: `unwithheld_inc_${rec.catId}`,
        dismissScope: 'year',
        scope: rec.scope,
        category: 'unwithheld_income',
        message: `${rec.catName} has ${fmtWholeCurrency(rec.ytdNet)} YTD net income with $0 withheld and no % of Income tax rule.`,
        meta: { catId: rec.catId, ytdNet: rec.ytdNet }
      });
    }
  });

  // --- 3. DIRECT TAX CATEGORY SETUP & FALLBACK CONSOLIDATION ---
  ['personal', 'business'].forEach(sc => {
    if (!matchesScope(sc)) return;
    const cfg = (typeof getScopeTaxSettings === 'function') ? getScopeTaxSettings(sc) : { targetRate: 0, directTaxCategoryId: null };
    const scLabel = sc === 'business' ? 'Business' : 'Personal';
    if (hasIncomeByScope[sc] && !cfg.directTaxCategoryId) {
      pushNudge({
        id: `direct_tax_setup_${sc}`,
        dismissScope: 'year',
        scope: sc,
        category: 'tax_setup',
        message: `No Direct / Estimated Tax category is bound for ${scLabel}. Bind one in Tax Settings to enable YTD smoothing & automatic coverage tracking.`,
        meta: { scope: sc }
      });
    }
  });

  db.categories.forEach(c => {
    if (!c.countsAsTaxPayment) return;
    const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
    const pg = gc ? db.groups.find(x => x.Group_ID === gc.Group_ID) : null;
    if (pg && getGroupClass(pg) !== 'Expense') return;
    const impact = ((c.Impact || (pg && pg.Impact) || 'personal').toLowerCase() === 'business') ? 'business' : 'personal';
    if (!matchesScope(impact)) return;
    const cfg = (typeof getScopeTaxSettings === 'function') ? getScopeTaxSettings(impact) : { directTaxCategoryId: null };
    if (cfg.directTaxCategoryId !== c.Category_ID) {
      pushNudge({
        id: `tax_consolidate_${c.Category_ID}`,
        dismissScope: 'year',
        scope: impact,
        category: 'tax_consolidate',
        message: `"${c.Name}" uses the fallback "Counts as Tax Payment" flag. Bind it as your hardened Direct Tax category (or dismiss to keep multiple tax categories).`,
        meta: { catId: c.Category_ID }
      });
    }
  });

  // --- 4. UNBUDGETED OPERATING SPEND & 5. INVESTIGATE BALANCE ---
  db.groups.forEach(g => {
    if (g.isCustodial) return;
    const gImpact = (g.Impact || 'personal').toLowerCase() === 'business' ? 'business' : 'personal';
    if (!matchesScope(gImpact)) return;
    const grpName = g.Name || '';

    // 5. Investigate Balance Nudge
    if (/investigate/i.test(grpName)) {
      const catIds = db.group_category.filter(gc => gc.Group_ID === g.Group_ID).map(gc => gc.Category_ID);
      const ytdInv = db.transactions
        .filter(t => t.Include === '1' && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= currMo && (t.Group_ID === g.Group_ID || (t.Category_ID && catIds.includes(t.Category_ID))))
        .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      if (Math.abs(ytdInv) > 0.004) {
        pushNudge({
          id: `investigate_bal_${g.Group_ID}`,
          dismissScope: 'month',
          scope: gImpact,
          category: 'investigate',
          message: `${grpName} has a non-zero YTD balance of ${fmtCurrency(ytdInv)} through ${currMo}. Review and recategorize items.`,
          meta: { groupId: g.Group_ID, amount: ytdInv }
        });
      }
      return;
    }

    // 4. Unbudgeted Operating Spend (Operating Expense groups only, Goal !== Yes, Budget !== No)
    if (getGroupClass(g) !== 'Expense' || g.Goal === 'Yes' || g.Budget === 'No') return;
    const groupGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
    let unbudgCount = 0;
    let unbudgTotal = 0;
    const unbudgNames = [];

    groupGc.forEach(gc => {
      const cObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
      if (cObj && cObj.Budget === 'No') return;
      const ytdT = getEffectiveYtdTargetPace(gc.Category_ID, currMo);
      if (Math.abs(ytdT) >= 0.005) return;
      const ytdA = db.transactions
        .filter(t => t.Include === '1' && t.Category_ID === gc.Category_ID && t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= currMo)
        .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      if (ytdA > 0.004) {
        unbudgCount += 1;
        unbudgTotal += ytdA;
        if (cObj) unbudgNames.push(cObj.Name);
      }
    });

    if (unbudgCount > 0) {
      pushNudge({
        id: `unbudg_spend_${g.Group_ID}`,
        dismissScope: 'month',
        scope: gImpact,
        category: 'unbudgeted_spend',
        message: `${unbudgCount} categor${unbudgCount === 1 ? 'y' : 'ies'} in ${grpName} ha${unbudgCount === 1 ? 's' : 've'} $0 YTD target (${fmtWholeCurrency(unbudgTotal)} actual). Set targets or review.`,
        meta: { groupId: g.Group_ID, groupName: grpName, count: unbudgCount, amount: unbudgTotal, names: unbudgNames }
      });
    }
  });

  // --- 6. BILL PAY LIVE NUDGES (Manual due <=5d / past due, Check Missing Autopay, Unsplit Parent Blueprints) ---
  if (typeof matchBillsForMonth === 'function' && Array.isArray(db.bills) && db.bills.length > 0) {
    const billMatches = matchBillsForMonth(currMo);
    billMatches.forEach(r => {
      if (r.isPaused || (r.bill && r.bill.isActive === false)) return;
      const bImpact = getBillImpact(r.bill);
      if (!matchesScope(bImpact)) return;
      if (r.status === 'action_needed' || r.status === 'due_soon') {
        pushNudge({
          id: `bill_manual_${r.bill.id}`,
          dismissScope: 'month',
          scope: bImpact,
          category: 'bill_due',
          message: `Bill "${r.bill.name}" (${fmtCurrency(r.expectedAmt)}, Manual, Day ${r.dueDay}) is ${r.status === 'action_needed' ? 'past due (Action Needed)' : r.label}.`,
          meta: { billId: r.bill.id, month: currMo }
        });
      } else if (r.status === 'check_missing') {
        pushNudge({
          id: `bill_autopay_${r.bill.id}`,
          dismissScope: 'month',
          scope: bImpact,
          category: 'bill_autopay',
          message: `Autopay bill "${r.bill.name}" (${fmtCurrency(r.expectedAmt)}, Day ${r.dueDay}) has no match past its grace window — Check Missing Autopay.`,
          meta: { billId: r.bill.id, month: currMo }
        });
      }
      if (r.needsSplitBlueprint && r.matchedTxn) {
        pushNudge({
          id: `bill_split_${r.bill.id}`,
          dismissScope: 'month',
          scope: bImpact,
          category: 'bill_split',
          message: `Parent bill "${r.bill.name}" (${fmtCurrency(r.matchedTxn.Amount)}) arrived unsplit — apply its Split Blueprint ([✂]) to allocate bundled child bills.`,
          meta: { billId: r.bill.id, txnId: r.matchedTxn.Txn_ID, month: currMo }
        });
      }
    });
  }

  return nudges;
}

function toggleTaxNudgesStrip() {
  taxNudgesExpanded = !taxNudgesExpanded;
  const listEl = document.getElementById('taxNudgesList');
  const chevEl = document.getElementById('taxNudgesChevron');
  if (listEl) listEl.classList.toggle('hidden', !taxNudgesExpanded);
  if (chevEl) chevEl.textContent = taxNudgesExpanded ? '▾' : '▸';
}

function toggleTaxHowToGuide() {
  const box = document.getElementById('taxHowToGuideBox');
  if (box) box.classList.toggle('hidden');
}

function jumpToTaxHowToGuide() {
  switchTab('bva');
  expandCollapsibleSection('bva-tax');
  const box = document.getElementById('taxHowToGuideBox');
  if (box) {
    box.classList.remove('hidden');
    setTimeout(() => box.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
  }
}

function openTaxSettingsModal() {
  const modal = document.getElementById('taxSettingsModal');
  if (!modal) return;

  const persCfg = getScopeTaxSettings('personal');
  const bizCfg = getScopeTaxSettings('business');

  // Build alphabetically sorted Expense category options (excluding Income & Transfer groups)
  const expCats = db.categories
    .map(c => {
      const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
      const pg = gc ? db.groups.find(g => g.Group_ID === gc.Group_ID) : null;
      return { cat: c, grp: pg };
    })
    .filter(item => !item.grp || getGroupClass(item.grp) === 'Expense')
    .sort((a, b) => (a.cat.Name || '').toLowerCase().localeCompare((b.cat.Name || '').toLowerCase()));

  const buildOpts = (selectedId) => {
    let html = `<option value="">— Not Bound —</option>`;
    expCats.forEach(({ cat, grp }) => {
      const grpSuffix = grp ? ` (${grp.Name})` : '';
      const sel = cat.Category_ID === selectedId ? ' selected' : '';
      html += `<option value="${cat.Category_ID}"${sel}>${escapeHtmlAttr(cat.Name + grpSuffix)}</option>`;
    });
    return html;
  };

  modal.classList.remove('hidden');
  modal.classList.add('flex');

  const pRateEl = document.getElementById('taxSetPersRate');
  const bRateEl = document.getElementById('taxSetBizRate');
  const pCatEl = document.getElementById('taxSetPersDirectCat');
  const bCatEl = document.getElementById('taxSetBizDirectCat');
  const errEl = document.getElementById('taxSettingsError');
  if (errEl) { errEl.textContent = ''; errEl.classList.add('hidden'); }

  if (pRateEl) pRateEl.value = persCfg.targetRate > 0 ? Math.round(persCfg.targetRate * 10000) / 100 : '';
  if (bRateEl) bRateEl.value = bizCfg.targetRate > 0 ? Math.round(bizCfg.targetRate * 10000) / 100 : '';
  if (pCatEl) {
    pCatEl.innerHTML = buildOpts(persCfg.directTaxCategoryId);
    setSelectValueSafe(pCatEl, persCfg.directTaxCategoryId || '');
  }
  if (bCatEl) {
    bCatEl.innerHTML = buildOpts(bizCfg.directTaxCategoryId);
    setSelectValueSafe(bCatEl, bizCfg.directTaxCategoryId || '');
  }
}

function closeTaxSettingsModal() {
  const modal = document.getElementById('taxSettingsModal');
  if (modal) {
    modal.classList.add('hidden');
    modal.classList.remove('flex');
  }
}

function saveTaxSettingsModal() {
  const pRaw = (document.getElementById('taxSetPersRate')?.value || '').trim();
  const bRaw = (document.getElementById('taxSetBizRate')?.value || '').trim();
  const pCat = (document.getElementById('taxSetPersDirectCat')?.value || '').trim() || null;
  const bCat = (document.getElementById('taxSetBizDirectCat')?.value || '').trim() || null;
  const errEl = document.getElementById('taxSettingsError');

  const pNum = pRaw === '' ? 0 : Number(pRaw);
  const bNum = bRaw === '' ? 0 : Number(bRaw);
  if (!Number.isFinite(pNum) || pNum < 0 || pNum > 60 || !Number.isFinite(bNum) || bNum < 0 || bNum > 60) {
    if (errEl) {
      errEl.textContent = 'Target Effective Tax Rates must be between 0% and 60%.';
      errEl.classList.remove('hidden');
    }
    return;
  }

  pushUndoSnapshot('Updated Tax Settings');
  db.taxSettings = {
    Personal: { targetRate: Math.round((pNum / 100) * 10000) / 10000, directTaxCategoryId: pCat },
    Business: { targetRate: Math.round((bNum / 100) * 10000) / 10000, directTaxCategoryId: bCat }
  };
  saveDataToLocal();
  closeTaxSettingsModal();
  renderAll();
}

function bindDirectTaxCategoryQuick(scope, catId) {
  if (!catId) return;
  const key = (scope || '').toLowerCase() === 'business' ? 'Business' : 'Personal';
  const cat = db.categories.find(c => c.Category_ID === catId);
  pushUndoSnapshot(`Bound "${cat ? cat.Name : catId}" as ${key} Direct Tax Category`);
  if (!db.taxSettings) db.taxSettings = { Personal: { targetRate: 0, directTaxCategoryId: null }, Business: { targetRate: 0, directTaxCategoryId: null } };
  if (!db.taxSettings[key]) db.taxSettings[key] = { targetRate: 0, directTaxCategoryId: null };
  db.taxSettings[key].directTaxCategoryId = catId;
  saveDataToLocal();
  renderAll();
}

function markIncomeCategoryTaxExempt(catId) {
  const cat = db.categories.find(c => c.Category_ID === catId);
  if (!cat) return;
  pushUndoSnapshot(`Marked "${cat.Name}" as Tax-Exempt`);
  cat.taxExempt = true;
  saveDataToLocal();
  renderAll();
}

function startAddTaxRuleForIncome(incomeCatId, scope) {
  const cfg = getScopeTaxSettings(scope);
  const currYear = appState.selectedMonth.split('-')[0];
  const preselectTarget = cfg.directTaxCategoryId ? `Category|${cfg.directTaxCategoryId}` : '';

  openBudgetModal(-1, false, preselectTarget);
  setSelectValueSafe('newBudgType', 'pct_income');
  toggleBudgetTargetDate();
  buildIncomeSourceDropdown(`Category|${incomeCatId}`);
  setSelectValueSafe('newBudgSourceScope', `Category|${incomeCatId}`);
  const startEl = document.getElementById('newBudgStartMonth');
  if (startEl) startEl.value = `${currYear}-01`;
  const amtEl = document.getElementById('newBudgAmount');
  if (amtEl && cfg.targetRate > 0) amtEl.value = Math.round(cfg.targetRate * 10000) / 100;
  handleBudgetSourceScopeChange();
}

function renderTaxSummaryNudges() {
  const strip = document.getElementById('taxNudgesStrip');
  const listEl = document.getElementById('taxNudgesList');
  const titleEl = document.getElementById('taxNudgesTitle');
  const chevEl = document.getElementById('taxNudgesChevron');
  const headerPill = document.getElementById('taxNudgeHeaderPill');
  if (!strip || !listEl) return;

  const currMo = appState.selectedMonth;
  const taxKinds = new Set(['tax_withholding', 'tax_setup', 'tax_consolidate', 'unwithheld_income']);
  const nudges = getActiveNudges(activeScope, currMo).filter(n => taxKinds.has(n.category));

  if (nudges.length === 0) {
    strip.classList.add('hidden');
    if (headerPill) headerPill.classList.add('hidden');
    listEl.innerHTML = '';
    return;
  }

  strip.classList.remove('hidden');
  if (titleEl) titleEl.textContent = `Tax & Withholding Nudges (${nudges.length}) through ${currMo}`;
  if (chevEl) chevEl.textContent = taxNudgesExpanded ? '▾' : '▸';
  listEl.classList.toggle('hidden', !taxNudgesExpanded);
  if (headerPill) {
    headerPill.textContent = `⚠ ${nudges.length} nudge${nudges.length === 1 ? '' : 's'}`;
    headerPill.classList.remove('hidden');
  }

  listEl.innerHTML = nudges.map(n => {
    const safeMsg = typeof escapeHtmlAttr === 'function' ? escapeHtmlAttr(n.message) : n.message;
    const safeDismissKey = escapeHtmlAttr(n.dismissKey);
    let actionBtns = '';

    if (n.category === 'tax_withholding') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeMo = escapeHtmlAttr(n.meta.month || currMo);
      actionBtns = `<button type="button" onclick="jumpToLedger('${safeMo}', 'Category', '${safeCatId}')" class="text-[10px] font-bold text-indigo-700 hover:underline">Inspect ${safeMo} &rarr;</button>`;
    } else if (n.category === 'tax_setup') {
      actionBtns = `<button type="button" onclick="openTaxSettingsModal()" class="px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-bold text-[10px]">⚙ Bind Direct Tax</button>`;
    } else if (n.category === 'tax_consolidate') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeScope = escapeHtmlAttr(n.scope || 'personal');
      actionBtns = `<button type="button" onclick="bindDirectTaxCategoryQuick('${safeScope}', '${safeCatId}')" class="px-2 py-0.5 rounded bg-sky-600 hover:bg-sky-700 text-white font-bold text-[10px]">Bind as Direct Tax</button>`;
    } else if (n.category === 'unwithheld_income') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeScope = escapeHtmlAttr(n.scope || 'personal');
      actionBtns = `
        <button type="button" onclick="startAddTaxRuleForIncome('${safeCatId}', '${safeScope}')" class="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[10px]">+ Add to Tax Rule</button>
        <button type="button" onclick="markIncomeCategoryTaxExempt('${safeCatId}')" class="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[10px]">Mark Tax-Exempt</button>
      `;
    }

    return `
      <div class="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-amber-50/70 transition text-xs text-amber-950">
        <span>${safeMsg}</span>
        <div class="flex items-center gap-2 shrink-0 self-end sm:self-center">
          ${actionBtns}
          <button type="button" onclick="dismissActiveNudge('${safeDismissKey}')" class="text-[10px] text-slate-400 hover:text-slate-700 font-semibold" title="Dismiss">✕</button>
        </div>
      </div>
    `;
  }).join('');
}

let bvaState = {
  viewMode: 'category',
  search: '',
  account: '',
  group: '',
  impact: activeScope === 'all' ? '' : activeScope,
  category: '',
  catSortCol: '',
  catSortDir: 'asc',
  sortCol: 'Default',
  sortDir: 'asc'
};

function setBvaViewMode(mode) {
  bvaState.viewMode = mode;
  const isCat = mode === 'category';
  const isYtd = mode === 'ytd';
  const isBill = mode === 'billpay';

  document.getElementById('bvaCategoryViewContainer').classList.toggle('hidden', !isCat);
  document.getElementById('bvaYtdViewContainer').classList.toggle('hidden', !isYtd);
  document.getElementById('bvaBillPayViewContainer')?.classList.toggle('hidden', !isBill);
  document.getElementById('bvaFilterBar')?.classList.toggle('hidden', isBill);

  const secToggle = document.getElementById('bvaCatSectionToggle');
  if (secToggle) secToggle.classList.toggle('hidden', !isCat);
  const statusTextEl = document.getElementById('bvaStatusText');
  if (statusTextEl) statusTextEl.classList.toggle('hidden', !isYtd);

  const activeCls = 'px-3 py-1.5 rounded-md text-xs font-bold transition active:scale-[0.98] bg-white text-indigo-700 shadow-sm';
  const activeBillCls = 'px-3 py-1.5 rounded-md text-xs font-bold transition active:scale-[0.98] bg-teal-600 text-white shadow-sm';
  const idleCls = 'px-3 py-1.5 rounded-md text-xs font-bold transition active:scale-[0.98] text-slate-600 hover:text-slate-900';
  document.getElementById('bvaToggleCatBtn').className = isCat ? activeCls : idleCls;
  document.getElementById('bvaToggleYtdBtn').className = isYtd ? activeCls : idleCls;
  const billBtn = document.getElementById('bvaToggleBillBtn');
  if (billBtn) billBtn.className = isBill ? activeBillCls : idleCls;

  // Subtle teal border & left-rail visual contrast across BvA summary sections when in Bill Pay Mode
  document.getElementById('bvaBillModePill')?.classList.toggle('hidden', !isBill);
  const kpiCard = document.getElementById('bvaKpiCard');
  if (kpiCard) {
    kpiCard.className = isBill
      ? 'bg-white rounded-xl border border-teal-300/90 border-l-4 border-l-teal-500 shadow-sm overflow-hidden transition-colors'
      : 'bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden transition-colors';
  }
  const taxCard = document.getElementById('bvaTaxCard');
  if (taxCard) {
    taxCard.className = isBill
      ? 'bg-white rounded-xl border border-teal-300/90 border-l-4 border-l-teal-500 shadow-sm overflow-hidden transition-colors'
      : 'bg-white rounded-xl border border-sky-200 shadow-sm overflow-hidden transition-colors';
  }
  const viewBarCard = document.getElementById('bvaViewBarCard');
  if (viewBarCard) {
    viewBarCard.className = isBill
      ? 'bg-teal-50/25 rounded-xl border border-teal-400/90 border-l-4 border-l-teal-600 shadow-sm overflow-hidden transition-colors'
      : 'bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden transition-colors';
  }

  document.getElementById('bvaSubtitle').textContent = isYtd
    ? '12-Month YTD View by Account & Category. Click [12-Mo] for a vertical breakdown or click any month amount to jump directly to Transactions Ledger.'
    : (isBill
        ? 'Bill Pay Mode: Compact 12-Month Schedule (default), Current Month checklist, and 30/90/12-Month Forward Runway.'
        : 'Filter once across Operating Budget & Goals, or switch to YTD View (By Account) or Bill Pay.');

  if (isBill) {
    if (typeof renderBillPayView === 'function') renderBillPayView();
  } else {
    renderBudgetTable();
  }
}

function syncBvaFilterDropdowns() {
  const accSel = document.getElementById('bvaFilterAccount');
  const grpSel = document.getElementById('bvaFilterGroup');
  const catSel = document.getElementById('bvaFilterCategory');
  if (!accSel || !grpSel || !catSel) return;

  const curAcc = bvaState.account;
  const curGrp = bvaState.group;
  const curCat = bvaState.category;

  const sortedAccounts = [...db.accounts].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
  const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
  const sortedCategories = [...db.categories].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));

  accSel.innerHTML = '<option value="">All Accounts</option>' + sortedAccounts.map(a => `<option value="${a.Account_ID}">${a.Name} (${a.Type})</option>`).join('');
  grpSel.innerHTML = '<option value="">All Groups &amp; Goals</option>' + sortedGroups.map(g => `<option value="${g.Group_ID}">${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name}</option>`).join('');
  catSel.innerHTML = '<option value="">All Categories</option>' + sortedCategories.map(c => `<option value="${c.Category_ID}">${c.Name}</option>`).join('');

  accSel.value = curAcc;
  grpSel.value = curGrp;
  catSel.value = curCat;
  const impSel = document.getElementById('bvaFilterImpact');
  if (impSel) impSel.value = bvaState.impact;
}

function handleBvaSearchFocus() {
  if (bvaState.viewMode !== 'category') return;
  if (!collapsibleState['bva-operating'] && !collapsibleState['bva-goals']) {
    expandCollapsibleSection('bva-operating');
  }
}

function updateBvaFilters() {
  bvaState.search = (document.getElementById('bvaFilterSearch').value || '').toLowerCase().trim();
  bvaState.account = document.getElementById('bvaFilterAccount').value;
  bvaState.group = document.getElementById('bvaFilterGroup').value;
  const impEl = document.getElementById('bvaFilterImpact');
  bvaState.impact = impEl ? impEl.value : '';
  bvaState.category = document.getElementById('bvaFilterCategory').value;
  const hasTargetedFilter = Boolean(bvaState.search || bvaState.group || bvaState.category);
  renderBudgetTable(hasTargetedFilter);
}

function clearBvaFilters() {
  document.getElementById('bvaFilterSearch').value = '';
  document.getElementById('bvaFilterAccount').value = '';
  document.getElementById('bvaFilterGroup').value = '';
  const syncedImpact = activeScope === 'all' ? '' : activeScope;
  const impEl = document.getElementById('bvaFilterImpact');
  if (impEl) impEl.value = syncedImpact;
  document.getElementById('bvaFilterCategory').value = '';
  bvaState.search = '';
  bvaState.account = '';
  bvaState.group = '';
  bvaState.impact = syncedImpact;
  bvaState.category = '';
  bvaState.catSortCol = '';
  bvaState.catSortDir = 'asc';
  bvaState.sortCol = 'Default';
  bvaState.sortDir = 'asc';
  document.querySelectorAll('[id^="bvaCatSort-"]').forEach(el => { el.innerHTML = '⇕'; el.classList.remove('sort-active'); });
  renderBudgetTable();
}

function sortBvaCat(col) {
  if (bvaState.catSortCol === col) {
    bvaState.catSortDir = bvaState.catSortDir === 'asc' ? 'desc' : 'asc';
  } else {
    bvaState.catSortCol = col;
    bvaState.catSortDir = (col === 'Name' || col === 'Rule') ? 'asc' : 'desc';
  }
  renderBudgetTable();
}

function renderBvaTable(rows, tableId) {
  const cols = [
    { key: 'Name', label: tableId === 'goals' ? 'Goal / Category' : 'Group / Category', align: 'left', pad: 'pl-5 pr-3' },
    { key: 'Rule', label: 'Priority / Rule', align: 'left', pad: 'px-3' },
    { key: 'Target', label: 'Monthly Target', align: 'right', pad: 'px-3 text-right' },
    { key: 'Actual', label: 'Current Actual', align: 'right', pad: 'px-3 text-right' },
    { key: 'Variance', label: 'Variance', align: 'right', pad: 'px-3 text-right' },
    { key: 'Prior', label: 'Prior Actual', align: 'right', pad: 'px-3 text-right' },
    { key: 'Ytd', label: 'YTD Actual', align: 'right', pad: 'px-3 text-right' },
    { key: 'Meter', label: 'Meter', align: 'center', pad: 'px-3 text-center' }
  ];

  const isGoals = tableId === 'goals';
  const tableCls = isGoals ? 'sticky-table-emerald' : 'sticky-table';
  const theadRowCls = isGoals
    ? 'border-b border-emerald-200 bg-emerald-50/60 text-[11px] font-bold uppercase tracking-wider text-emerald-900 select-none'
    : 'border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-400 select-none';

  const headersHtml = cols.map(c => {
    const isActive = bvaState.catSortCol === c.key;
    const icon = isActive ? (bvaState.catSortDir === 'asc' ? '▲' : '▼') : '⇕';
    const activeCls = isActive ? 'sort-active' : '';
    return `<th class="py-3.5 ${c.pad} hover:text-slate-700 transition cursor-pointer" onclick="sortBvaCat('${c.key}')">${c.label} <span id="bvaCatSort-${tableId}-${c.key}" class="sort-icon ${activeCls}">${icon}</span></th>`;
  }).join('');

  const bodyHtml = rows.length > 0
    ? rows.map(r => r.html).join('')
    : `<tr><td colspan="9" class="py-6 text-center text-slate-400 italic">No matching groups for current filters.</td></tr>`;

  return `
    <table class="${tableCls} w-full text-left border-collapse min-w-[1050px]">
      <thead>
        <tr class="${theadRowCls}">
          ${headersHtml}
          <th class="py-3.5 pl-3 pr-5 text-right cursor-default">Actions</th>
        </tr>
      </thead>
      <tbody class="divide-y divide-slate-100 text-xs">${bodyHtml}</tbody>
    </table>
  `;
}

function sortBvaYtd(col) {
  if (bvaState.sortCol === col) {
    bvaState.sortDir = bvaState.sortDir === 'asc' ? 'desc' : 'asc';
  } else {
    bvaState.sortCol = col;
    bvaState.sortDir = (col === 'CategoryName') ? 'asc' : 'desc';
  }
  renderBvaYtdTable();
}

function renderBudgetTable(autoExpandOnFilter = false) {
  syncBvaFilterDropdowns();
  if (bvaState.viewMode === 'ytd') {
    renderBvaYtdTable();
    return;
  }

  const priorMo = getPriorMonth(appState.selectedMonth);
  const currYear = appState.selectedMonth.split('-')[0];
  const acctFilter = bvaState.account;
  const grpFilter = bvaState.group;
  const impactFilter = bvaState.impact;
  const catFilter = bvaState.category;
  const searchFilter = bvaState.search;

  const sortedGroupsForBva = [...db.groups].sort((a, b) =>
    (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase())
  );

  const filteredGroupEntries = [];
  sortedGroupsForBva.forEach(g => {
    if (grpFilter && g.Group_ID !== grpFilter) return;
    if (impactFilter && !g.isCustodial && (g.Impact || 'personal').toLowerCase() !== impactFilter) return;

    const grpClass = getGroupClass(g);
    const isIncomeGrp = grpClass === 'Income';
    const isTransferGrp = grpClass === 'Transfer';
    const isGoalGrp = g.Goal === 'Yes';
    const goalMode = isGoalGrp ? getGroupGoalMode(g) : '';
    const isSaveUpGoal = goalMode === 'save_up';
    const isInflowGoal = goalMode === 'repayment';
    const isPositiveGoal = isInflowGoal || isSaveUpGoal || isIncomeGrp;
    const groupGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
    const grpMatchesSearch = !searchFilter || g.Name.toLowerCase().includes(searchFilter);

    let childItems = [];
    let sumChildTargets = 0, sumChildActuals = 0, sumChildPrior = 0, sumChildYtd = 0;

    groupGc.forEach(gc => {
      if (catFilter && gc.Category_ID !== catFilter) return;

      const catObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
      const catDisplayName = catObj ? catObj.Name : (gc.Display_Label.split('::')[1] || gc.Display_Label);
      const groupCatLabel = `${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name}::${catDisplayName}`;

      if (searchFilter && !grpMatchesSearch && !catDisplayName.toLowerCase().includes(searchFilter) && !groupCatLabel.toLowerCase().includes(searchFilter)) {
        return;
      }

      const catActiveRules = getEffectiveBudgetRules(gc.Category_ID, appState.selectedMonth);
      const bg = catActiveRules[0] || null;
      const isCatTotalTarget = isTotalTargetRule(bg);
      const isCatPctIncome = isPctIncomeRule(bg);
      const isDirectTaxCat = (typeof isDirectTaxCategoryId === 'function') && isDirectTaxCategoryId(gc.Category_ID);
      const monthsElapsed = parseInt(appState.selectedMonth.split('-')[1], 10) || 1;
      const catTotalTargetAmt = isCatTotalTarget ? (Number(bg.Amount !== undefined ? bg.Amount : bg.Target_Value) || 0) : 0;
      const target = getEffectiveMonthlyTarget(gc.Category_ID, appState.selectedMonth);
      const rType = bg ? formatRuleTypeLabel(bg.Rule_Type || bg.Type || 'Each Month') : '-';
      const priorityBadge = (bg && bg.Priority_Type) ? `<span class="mr-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-[9px] uppercase tracking-wider text-slate-500 font-bold">${bg.Priority_Type.substring(0,1)}</span>` : '';
      const impactBadge = (catObj && catObj.Impact === 'business') ? `<span class="ml-1.5 text-[9px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1 py-0.2 rounded">biz</span>` : '';
      const catNoteText = (bg && bg.Notes) ? bg.Notes.trim() : '';
      const catNoteBadge = catNoteText ? `<span class="ml-1.5 cursor-help text-[11px]" title="Note: ${catNoteText.replace(/"/g, '&quot;')}">📝</span>` : '';

      const matchTxn = (t) => t.Include === '1' && t.Category_ID === gc.Category_ID && (!acctFilter || t.Account_ID === acctFilter);
      const actual = db.transactions.filter(t => matchTxn(t) && t.Month === appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      const priorActual = db.transactions.filter(t => matchTxn(t) && t.Month === priorMo).reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      const ytdActual = db.transactions.filter(t => matchTxn(t) && t.Month.startsWith(currYear) && t.Month <= appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      const cumActual = db.transactions.filter(t => matchTxn(t) && (!bg || !bg.Start_Month || t.Month >= bg.Start_Month) && t.Month <= appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0);

      if (acctFilter && actual === 0 && priorActual === 0 && ytdActual === 0) return;

      let variance, meter, varColorClass, varDisplay, meterDisplay, ruleDisplayHtml, ytdCellHtml;
      ytdCellHtml = fmtCurrency(ytdActual);

      if (isTransferGrp) {
        variance = 0;
        meter = 0;
        varColorClass = 'text-slate-400';
        varDisplay = '—';
        meterDisplay = '—';
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-500">${rType}</span>`;
      } else if (isCatTotalTarget) {
        const progressVal = isInflowGoal ? -cumActual : cumActual;
        variance = catTotalTargetAmt - progressVal;
        meter = catTotalTargetAmt > 0 ? Math.round((progressVal / catTotalTargetAmt) * 100) : 0;
        varColorClass = isPositiveGoal ? (variance <= 0.004 ? 'text-emerald-600 font-bold' : 'text-indigo-700') : (variance < -0.004 ? 'text-rose-600' : 'text-emerald-600');
        varDisplay = `${fmtCurrency(variance)} <span class="text-[9px] text-slate-400 font-normal">rem</span>`;
        meterDisplay = `${meter}%`;
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-emerald-100 text-emerald-800 font-semibold" title="Total Target Balance: ${fmtCurrency(catTotalTargetAmt)}">Total Target (${fmtCurrency(catTotalTargetAmt)})</span>`;
      } else if (isCatPctIncome) {
        const pctRules = catActiveRules.filter(isPctIncomeRule);
        const rate = Number(bg.Amount) || 0;
        const srcLabel = getPctIncomeSourceLabel(bg);
        const hasNegSrc = pctRules.some(r => getSourceIncomeActual(r, appState.selectedMonth) < -0.004 || hasNegativeSourceIncomeYtd(r, appState.selectedMonth));
        const ytdAccrued = pctRules.reduce((s, r) => s + getRuleYtdTargetPace(r, appState.selectedMonth), 0);
        const reserveDue = ytdAccrued - ytdActual;
        variance = target - actual;
        meter = ytdAccrued > 0 ? Math.round((ytdActual / ytdAccrued) * 100) : 0;
        varColorClass = isDirectTaxCat ? 'text-slate-600' : (variance < -0.004 ? 'text-rose-600' : 'text-emerald-600');
        varDisplay = isDirectTaxCat
          ? `<span title="Direct Tax smoothing active — quarterly payments evaluated on YTD pace, not monthly alarms">${fmtCurrency(variance, true)}</span>`
          : fmtCurrency(variance, true);
        meterDisplay = ytdAccrued > 0 ? `<span title="YTD Paid (${fmtCurrency(ytdActual)}) vs YTD Accrued (${fmtCurrency(ytdAccrued)})">${meter}%</span>` : '—';
        const badgeText = pctRules.length === 1
          ? `${rate}% of ${srcLabel}`
          : `${pctRules.length} sources (${pctRules.map(r => `${Number(r.Amount) || 0}% ${getPctIncomeSourceLabel(r)}`).join(' + ')})`;
        const negWarnHtml = hasNegSrc ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-bold cursor-help" title="Source income has negative net amount(s) clamped to $0. True Income should be positive — use Transactions Ledger → ± Flip Sign.">⚠ Neg. income</span>` : '';
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-indigo-100 text-indigo-800 font-semibold" title="${badgeText.replace(/"/g, '&quot;')}">${badgeText}</span>${negWarnHtml}`;
        const reserveColor = reserveDue > 0.004 ? 'text-amber-700' : 'text-emerald-700';
        const reserveText = reserveDue > 0.004 ? `Res due: ${fmtCurrency(reserveDue)}` : `Paid ahead: ${fmtCurrency(Math.abs(reserveDue))}`;
        const ytdAvgLine = isDirectTaxCat ? `<span class="block text-[9px] font-normal text-slate-500" title="Smoothed YTD monthly run-rate (${monthsElapsed} mo)">YTD avg: ${fmtCurrency(ytdActual / monthsElapsed)}/mo</span>` : '';
        ytdCellHtml = `${fmtCurrency(ytdActual)}<span class="block text-[9px] font-semibold ${reserveColor}" title="YTD Accrued (${fmtCurrency(ytdAccrued)}) minus YTD Paid (${fmtCurrency(ytdActual)})">${reserveText}</span>${ytdAvgLine}`;
      } else if (isIncomeGrp) {
        variance = actual - target;
        meter = target > 0 ? Math.round((actual / target) * 100) : 0;
        varColorClass = variance < -0.004 ? 'text-rose-600' : 'text-emerald-600';
        varDisplay = fmtCurrency(variance, true);
        meterDisplay = target > 0 ? `${meter}%` : '—';
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200">${rType}</span>`;
      } else if (isSaveUpGoal || isInflowGoal) {
        const effectiveMonthActual = isInflowGoal ? -actual : actual;
        variance = effectiveMonthActual - target;
        meter = target > 0 ? Math.round((effectiveMonthActual / target) * 100) : 0;
        varColorClass = variance < -0.004 ? 'text-amber-600' : 'text-emerald-600';
        varDisplay = fmtCurrency(variance, true);
        meterDisplay = target > 0 ? `${meter}%` : '—';
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600">${rType}</span>`;
      } else {
        variance = target - actual;
        if (isDirectTaxCat) {
          const ytdT = getEffectiveYtdTargetPace(gc.Category_ID, appState.selectedMonth);
          meter = ytdT > 0 ? Math.round((ytdActual / ytdT) * 100) : 0;
          varColorClass = 'text-slate-600';
          varDisplay = `<span title="Direct Tax smoothing active — quarterly payments evaluated on YTD pace, not monthly alarms">${fmtCurrency(variance, true)}</span>`;
          meterDisplay = ytdT > 0 ? `<span title="YTD Direct Paid (${fmtCurrency(ytdActual)}) vs YTD Target (${fmtCurrency(ytdT)})">${meter}%</span>` : '—';
          ytdCellHtml = `${fmtCurrency(ytdActual)}<span class="block text-[9px] font-normal text-slate-500" title="Smoothed YTD monthly run-rate (${monthsElapsed} mo)">YTD avg: ${fmtCurrency(ytdActual / monthsElapsed)}/mo</span>`;
        } else {
          meter = target > 0 ? Math.round((actual / target) * 100) : 0;
          varColorClass = variance < -0.004 ? 'text-rose-600' : 'text-emerald-600';
          varDisplay = fmtCurrency(variance, true);
          meterDisplay = target > 0 ? `${meter}%` : '—';
        }
        ruleDisplayHtml = `<span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600">${rType}</span>`;
      }

      sumChildTargets += target; sumChildActuals += actual; sumChildPrior += priorActual; sumChildYtd += ytdActual;

      const escapedCatName = catDisplayName.replace(/'/g, "\\'");
      const escapedTooltip = groupCatLabel.replace(/"/g, '&quot;');
      const rowBgClass = isGoalGrp ? 'bg-emerald-50/20 hover:bg-emerald-50/60' : 'hover:bg-slate-50';
      const rowHtml = `
            <tr class="${rowBgClass}">
              <td class="py-2 pl-8 pr-3 text-slate-700 font-medium text-[11px]">
                ${priorityBadge}<span title="${escapedTooltip}" class="cursor-help border-b border-dotted border-slate-400">${catDisplayName}</span>${isDirectTaxCat ? '<span class="ml-1.5 text-[9px] font-bold text-sky-800 bg-sky-50 border border-sky-200 px-1 py-0.2 rounded" title="Hardened Direct / Estimated Tax category (YTD smoothing active)">🛡 Direct Tax</span>' : ''}${impactBadge}${catNoteBadge}
              </td>
              <td class="py-2 px-3">${ruleDisplayHtml}</td>
              <td class="py-2 px-3 text-right font-mono-num" title="Monthly Target: ${fmtCurrency(target)}">${fmtCurrency(target)}</td>
              <td class="py-2 px-3 text-right font-mono-num font-bold text-slate-900" title="Current Actual (${appState.selectedMonth}): ${fmtCurrency(actual)}">${fmtCurrency(actual)}</td>
              <td class="py-2 px-3 text-right font-mono-num ${varColorClass}" title="Variance: ${fmtCurrency(variance, true)}">${varDisplay}</td>
              <td class="py-2 px-3 text-right font-mono-num text-slate-500" title="Prior Actual (${priorMo}): ${fmtCurrency(priorActual)}">${fmtCurrency(priorActual)}</td>
              <td class="py-2 px-3 text-right font-mono-num text-indigo-700" title="YTD Actual (${currYear}): ${fmtCurrency(ytdActual)}">${ytdCellHtml}</td>
              <td class="py-2 px-3 text-center font-mono-num text-slate-500" title="Meter / Progress">${meterDisplay}</td>
              <td class="py-2 pl-3 pr-5 text-right">
                <button onclick="openDrillDown('Category', '${gc.Category_ID}', '${escapedCatName}')" class="px-2 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded text-[10px] font-semibold transition">[12-Mo]</button>
              </td>
            </tr>
          `;

      childItems.push({
        Name: catDisplayName.toLowerCase(),
        Rule: rType.toLowerCase(),
        Target: target,
        Actual: actual,
        Variance: variance,
        Prior: priorActual,
        Ytd: ytdActual,
        Meter: meter,
        html: rowHtml
      });
    });

    // Default alphabetical sort on child categories unless user clicked a column header
    if (bvaState.catSortCol) {
      const col = bvaState.catSortCol;
      const dir = bvaState.catSortDir === 'asc' ? 1 : -1;
      childItems.sort((a, b) => {
        if (a[col] < b[col]) return -1 * dir;
        if (a[col] > b[col]) return 1 * dir;
        return 0;
      });
    } else {
      childItems.sort((a, b) => a.Name.localeCompare(b.Name));
    }

    let childRowsHtml = childItems.map(c => c.html).join('');
    let visibleChildrenCount = childItems.length;

    const matchDirectTxn = (t) => t.Include === '1' && t.Group_ID === g.Group_ID && !t.Category_ID && (!acctFilter || t.Account_ID === acctFilter);
    const directActual = !catFilter ? db.transactions.filter(t => matchDirectTxn(t) && t.Month === appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0) : 0;
    const directPrior = !catFilter ? db.transactions.filter(t => matchDirectTxn(t) && t.Month === priorMo).reduce((s, t) => s + (Number(t.Amount) || 0), 0) : 0;
    const directYtd = !catFilter ? db.transactions.filter(t => matchDirectTxn(t) && t.Month.startsWith(currYear) && t.Month <= appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0) : 0;

    sumChildActuals += directActual;
    sumChildPrior += directPrior;
    sumChildYtd += directYtd;

    if ((directActual !== 0 || directPrior !== 0 || directYtd !== 0) && groupGc.length > 0) {
      visibleChildrenCount++;
      childRowsHtml += `
            <tr class="${isGoalGrp ? 'bg-emerald-50/30' : 'bg-slate-50/60'}">
              <td class="py-2 pl-8 pr-3 text-slate-600 italic text-[11px]" title="${g.Name}::Direct">↳ Direct to ${isGoalGrp ? 'Goal' : 'Group'} (No Sub-Category)</td>
              <td class="py-2 px-3"><span class="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-500">Direct</span></td>
              <td class="py-2 px-3 text-right font-mono-num text-slate-400">$0.00</td>
              <td class="py-2 px-3 text-right font-mono-num font-bold text-slate-800">${fmtCurrency(directActual)}</td>
              <td class="py-2 px-3 text-right font-mono-num text-slate-500">${isTransferGrp ? '—' : fmtCurrency((isIncomeGrp || isSaveUpGoal) ? directActual : -directActual, true)}</td>
              <td class="py-2 px-3 text-right font-mono-num text-slate-500">${fmtCurrency(directPrior)}</td>
              <td class="py-2 px-3 text-right font-mono-num text-indigo-700">${fmtCurrency(directYtd)}</td>
              <td class="py-2 px-3 text-center font-mono-num text-slate-400">-</td>
              <td class="py-2 pl-3 pr-5 text-right"></td>
            </tr>
          `;
    }

    const hasDirectActivity = (directActual !== 0 || directPrior !== 0 || directYtd !== 0);
    if ((searchFilter || catFilter || acctFilter) && visibleChildrenCount === 0) {
      const keepForDirect = !catFilter && hasDirectActivity && (!searchFilter || grpMatchesSearch);
      const keepForSearchOnly = grpMatchesSearch && !catFilter && !acctFilter;
      if (!keepForDirect && !keepForSearchOnly) return;
    }
    const grpBg = getEffectiveBudgetRule(g.Group_ID, appState.selectedMonth);
    const isGrpTotalTarget = isTotalTargetRule(grpBg);
    const grpTotalTargetAmt = isGrpTotalTarget ? (Number(grpBg.Amount !== undefined ? grpBg.Amount : grpBg.Target_Value) || 0) : 0;
    const explicitGroupTarget = getMonthlyTargetCalculation(grpBg, appState.selectedMonth);
    const effectiveGroupTarget = (catFilter || acctFilter) ? sumChildTargets : Math.max(explicitGroupTarget, sumChildTargets);
    const unallocated = isGrpTotalTarget ? 0 : (effectiveGroupTarget - sumChildTargets);

    // Cumulative actuals for Total Target evaluation (respecting optional Start_Month, Account, Category filters)
    const grpCatIds = groupGc.map(x => x.Category_ID);
    const grpCumRaw = isGrpTotalTarget
      ? db.transactions.filter(t => {
          if (t.Include !== '1') return false;
          if (acctFilter && t.Account_ID !== acctFilter) return false;
          if (catFilter && t.Category_ID !== catFilter) return false;
          const inGroup = t.Group_ID === g.Group_ID || (t.Category_ID && grpCatIds.includes(t.Category_ID));
          if (!inGroup) return false;
          if (grpBg && grpBg.Start_Month && t.Month < grpBg.Start_Month) return false;
          return t.Month <= appState.selectedMonth;
        }).reduce((s, t) => s + (Number(t.Amount) || 0), 0)
      : 0;

    let grpVariance, grpMeter, grpVarColor, grpVarDisplay, grpMeterHtml, grpRuleHtml, grpYtdCellHtml;
    if (isTransferGrp) {
      grpVariance = 0;
      grpMeter = 0;
      grpVarColor = 'text-slate-400';
      grpVarDisplay = '—';
      grpMeterHtml = '—';
      const grpRuleLabel = grpBg ? formatRuleTypeLabel(grpBg.Rule_Type || grpBg.Type || g.Type || '') : (g.Type || '');
      grpRuleHtml = `<span class="text-[10px] font-medium text-slate-500">${grpRuleLabel}</span>`;
      grpYtdCellHtml = fmtCurrency(sumChildYtd);
    } else if (isGrpTotalTarget) {
      const progressActual = isInflowGoal ? -grpCumRaw : grpCumRaw;
      grpVariance = grpTotalTargetAmt - progressActual;
      grpMeter = grpTotalTargetAmt > 0 ? Math.round((progressActual / grpTotalTargetAmt) * 100) : 0;
      const barPct = Math.max(0, Math.min(grpMeter, 100));
      grpVarColor = isPositiveGoal
        ? (grpVariance <= 0.004 ? 'text-emerald-700' : 'text-indigo-800')
        : (grpVariance < -0.004 ? 'text-rose-600' : 'text-emerald-700');
      const progressWord = isInflowGoal ? 'repaid' : (isSaveUpGoal ? 'saved' : (isIncomeGrp ? 'earned' : 'cumulative'));
      const subPrefix = isInflowGoal ? 'Repaid' : (isSaveUpGoal ? 'Saved' : 'Cum');
      grpVarDisplay = `${fmtCurrency(grpVariance)}<span class="block text-[9px] font-normal text-slate-500">remaining</span>`;
      grpMeterHtml = `<div title="${fmtCurrency(progressActual)} of ${fmtCurrency(grpTotalTargetAmt)} (${progressWord})">
          <span class="font-bold">${grpMeter}%</span>
          <div class="w-16 mx-auto bg-emerald-200/80 h-1.5 rounded-full mt-0.5 overflow-hidden"><div class="${(!isPositiveGoal && grpMeter > 100) ? 'bg-rose-600' : 'bg-emerald-600'} h-full rounded-full" style="width:${barPct}%"></div></div>
        </div>`;
      grpRuleHtml = `<span class="inline-flex items-center px-2 py-0.5 rounded bg-emerald-200/80 text-emerald-950 text-[10px] font-bold">Total Target</span>
        <span class="block text-[10px] font-mono-num text-emerald-800 mt-0.5">${fmtCurrency(grpTotalTargetAmt)}</span>`;
      const showCumSub = Math.abs(progressActual - sumChildYtd) > 0.005 || isInflowGoal || isSaveUpGoal;
      grpYtdCellHtml = `${fmtCurrency(sumChildYtd)}${showCumSub ? `<span class="block text-[9px] font-normal text-emerald-800" title="Cumulative progress evaluated against Total Target">${subPrefix}: ${fmtCurrency(progressActual)}</span>` : ''}`;
    } else if (isPctIncomeRule(grpBg)) {
      const rate = Number(grpBg.Amount) || 0;
      const srcLabel = getPctIncomeSourceLabel(grpBg);
      const hasNegSrc = hasNegativeSourceIncomeYtd(grpBg, appState.selectedMonth);
      const ytdAccrued = getRuleYtdTargetPace(grpBg, appState.selectedMonth);
      const reserveDue = ytdAccrued - sumChildYtd;
      grpVariance = effectiveGroupTarget - sumChildActuals;
      grpMeter = ytdAccrued > 0 ? Math.round((sumChildYtd / ytdAccrued) * 100) : 0;
      grpVarColor = grpVariance < -0.004 ? 'text-rose-600' : 'text-emerald-700';
      grpVarDisplay = fmtCurrency(grpVariance, true);
      grpMeterHtml = ytdAccrued > 0 ? `<span title="YTD Paid (${fmtCurrency(sumChildYtd)}) vs YTD Accrued (${fmtCurrency(ytdAccrued)})">${grpMeter}%</span>` : '—';
      const negWarnHtml = hasNegSrc ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9px] font-bold cursor-help" title="Source income has negative net amount(s). Flip True Income rows to positive in Transactions Ledger.">⚠ Neg. income</span>` : '';
      grpRuleHtml = `<span class="inline-flex items-center px-2 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-bold">${rate}% of ${srcLabel}</span>${negWarnHtml}`;
      const reserveColor = reserveDue > 0.004 ? 'text-amber-700' : 'text-emerald-700';
      const reserveText = reserveDue > 0.004 ? `Res due: ${fmtCurrency(reserveDue)}` : `Paid ahead: ${fmtCurrency(Math.abs(reserveDue))}`;
      grpYtdCellHtml = `${fmtCurrency(sumChildYtd)}<span class="block text-[9px] font-semibold ${reserveColor}" title="YTD Accrued (${fmtCurrency(ytdAccrued)}) minus YTD Paid (${fmtCurrency(sumChildYtd)})">${reserveText}</span>`;
    } else if (isIncomeGrp) {
      grpVariance = sumChildActuals - effectiveGroupTarget;
      grpMeter = effectiveGroupTarget > 0 ? Math.round((sumChildActuals / effectiveGroupTarget) * 100) : 0;
      grpVarColor = grpVariance < -0.004 ? 'text-rose-600' : 'text-emerald-700';
      grpVarDisplay = fmtCurrency(grpVariance, true);
      grpMeterHtml = effectiveGroupTarget > 0 ? `${grpMeter}%` : '—';
      const grpRuleLabel = grpBg ? formatRuleTypeLabel(grpBg.Rule_Type || grpBg.Type || g.Type || '') : (g.Type || '');
      grpRuleHtml = `<span class="text-[10px] font-medium text-emerald-800">${grpRuleLabel}</span>`;
      grpYtdCellHtml = fmtCurrency(sumChildYtd);
    } else if (isSaveUpGoal || isInflowGoal) {
      const effectiveGrpActual = isInflowGoal ? -sumChildActuals : sumChildActuals;
      grpVariance = effectiveGrpActual - effectiveGroupTarget;
      grpMeter = effectiveGroupTarget > 0 ? Math.round((effectiveGrpActual / effectiveGroupTarget) * 100) : 0;
      grpVarColor = grpVariance < -0.004 ? 'text-amber-600' : 'text-emerald-700';
      grpVarDisplay = fmtCurrency(grpVariance, true);
      grpMeterHtml = effectiveGroupTarget > 0 ? `${grpMeter}%` : '—';
      const grpRuleLabel = grpBg ? formatRuleTypeLabel(grpBg.Rule_Type || grpBg.Type || g.Type || '') : (g.Type || '');
      grpRuleHtml = `<span class="text-[10px] font-medium text-emerald-800">${grpRuleLabel}</span>`;
      grpYtdCellHtml = fmtCurrency(sumChildYtd);
    } else {
      grpVariance = effectiveGroupTarget - sumChildActuals;
      grpMeter = effectiveGroupTarget > 0 ? Math.round((sumChildActuals / effectiveGroupTarget) * 100) : 0;
      grpVarColor = grpVariance < -0.004 ? 'text-rose-600' : 'text-emerald-700';
      grpVarDisplay = fmtCurrency(grpVariance, true);
      grpMeterHtml = effectiveGroupTarget > 0 ? `${grpMeter}%` : '—';
      const grpRuleLabel = grpBg ? formatRuleTypeLabel(grpBg.Rule_Type || grpBg.Type || g.Type || '') : (g.Type || '');
      grpRuleHtml = `<span class="text-[10px] font-medium ${isGoalGrp ? 'text-emerald-800' : 'text-slate-500'}">${grpRuleLabel}</span>`;
      grpYtdCellHtml = fmtCurrency(sumChildYtd);
    }

    let unallocatedRow = '';
    if (!isGrpTotalTarget && !catFilter && !acctFilter && unallocated > 0.001 && groupGc.length > 0) {
        unallocatedRow = `
                <tr class="bg-amber-50/40">
                  <td class="py-2 pl-8 pr-3 text-amber-700 font-semibold text-[11px] italic">⚠ Unallocated ${isGoalGrp ? 'Goal' : 'Group'} Buffer</td>
                  <td class="py-2 px-3">-</td>
                  <td class="py-2 px-3 text-right font-mono-num text-amber-700 font-bold">${fmtCurrency(unallocated)}</td>
                  <td class="py-2 px-3 text-right font-mono-num font-bold text-slate-400">$0.00</td>
                  <td class="py-2 px-3 text-right font-mono-num text-amber-600">${isTransferGrp ? '—' : fmtCurrency(isIncomeGrp ? -unallocated : unallocated, true)}</td>
                  <td class="py-2 px-3 text-right font-mono-num text-slate-400">$0.00</td>
                  <td class="py-2 px-3 text-right font-mono-num text-slate-400">$0.00</td>
                  <td class="py-2 px-3 text-center font-mono-num text-slate-400">0%</td>
                  <td class="py-2 pl-3 pr-5 text-right"></td>
                </tr>
            `;
    }

    const isCustodialGrp = Boolean(g.isCustodial);
    const escapedGrpName = g.Name.replace(/'/g, "\\'");
    const grpImpactClass = g.Impact === 'business' ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-slate-200 text-slate-600';
    const goalHeaderClass = isGoalGrp
        ? (isCustodialGrp
            ? 'bg-slate-100/90 font-bold text-slate-900 border-t-2 border-slate-400 border-l-4 border-l-slate-600'
            : 'bg-emerald-100/80 font-bold text-emerald-950 border-t-2 border-emerald-400 border-l-4 border-l-emerald-600')
        : 'bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300';
    const goalBadge = isGoalGrp
        ? `<span class="inline-flex items-center mr-1.5 px-2 py-0.5 rounded ${isCustodialGrp ? 'bg-slate-700' : 'bg-emerald-600'} text-white text-[9px] font-extrabold uppercase tracking-wider shadow-sm">🎯 Goal</span>`
        : '';
    const scopeOrCustodialBadge = isCustodialGrp
        ? getCustodialBadgeHtml(g)
        : `<span class="ml-2 text-[9px] font-semibold px-1.5 py-0.5 rounded ${grpImpactClass}">${g.Impact || 'personal'}</span>`;
    const classBadge = (!isGoalGrp && grpClass !== 'Expense') ? ` <span class="ml-1.5">${getClassBadgeHtml(grpClass)}</span>` : '';
    const goalModeBadge = isGoalGrp ? getGoalModeBadgeHtml(g) : '';
    const grpNoteText = ((grpBg && grpBg.Notes) || g.Description || '').trim();
    const grpNoteBadge = grpNoteText ? `<span class="ml-1.5 cursor-help text-[11px]" title="Note: ${grpNoteText.replace(/"/g, '&quot;')}">📝</span>` : '';

    const groupHeader = `
          <tr class="${goalHeaderClass}">
            <td class="py-3 pl-4 uppercase tracking-wide text-xs">
                ${goalBadge}${g.Name} ${scopeOrCustodialBadge}${classBadge}${goalModeBadge}${grpNoteBadge}
            </td>
            <td class="py-3 px-3">${grpRuleHtml}</td>
            <td class="py-3 px-3 text-right font-mono-num" title="Group Monthly Target: ${fmtCurrency(effectiveGroupTarget)}">${fmtCurrency(effectiveGroupTarget)}</td>
            <td class="py-3 px-3 text-right font-mono-num" title="Group Current Actual (${appState.selectedMonth}): ${fmtCurrency(sumChildActuals)}">${fmtCurrency(sumChildActuals)}</td>
            <td class="py-3 px-3 text-right font-mono-num ${grpVarColor}" title="Group Variance: ${fmtCurrency(grpVariance, true)}">${grpVarDisplay}</td>
            <td class="py-3 px-3 text-right font-mono-num text-slate-600" title="Group Prior Actual (${priorMo}): ${fmtCurrency(sumChildPrior)}">${fmtCurrency(sumChildPrior)}</td>
            <td class="py-3 px-3 text-right font-mono-num text-indigo-800" title="Group YTD Actual (${currYear}): ${fmtCurrency(sumChildYtd)}">${grpYtdCellHtml}</td>
            <td class="py-3 px-3 text-center font-mono-num ${isGoalGrp ? 'text-emerald-900' : 'text-slate-700'}" title="Group Progress">${grpMeterHtml}</td>
            <td class="py-3 pl-3 pr-5 text-right">
              <button onclick="openDrillDown('Group', '${g.Group_ID}', '${isGoalGrp ? '🎯 GOAL: ' : 'GROUP: '}${escapedGrpName}')" class="px-2 py-1 ${isGoalGrp ? 'bg-emerald-200 hover:bg-emerald-300 text-emerald-950' : 'bg-slate-200 hover:bg-slate-300 text-slate-700'} rounded text-[10px] font-semibold transition">[12-Mo]</button>
            </td>
          </tr>
        `;

    filteredGroupEntries.push({
      group: g,
      isGoal: isGoalGrp,
      isCustodial: isCustodialGrp,
      grpClass,
      currentActual: sumChildActuals,
      monthlyTarget: effectiveGroupTarget,
      variance: grpVariance,
      ytdActual: sumChildYtd,
      html: groupHeader + childRowsHtml + unallocatedRow
    });
  });

  const operatingRows = filteredGroupEntries.filter(r => !r.isGoal);
  const goalRows = filteredGroupEntries.filter(r => r.isGoal);

  // Render both cards using the shared table renderer
  const opContainer = document.getElementById('bvaOperatingTableContainer');
  const glContainer = document.getElementById('bvaGoalsTableContainer');
  if (opContainer) opContainer.innerHTML = renderBvaTable(operatingRows, 'operating');
  if (glContainer) glContainer.innerHTML = renderBvaTable(goalRows, 'goals');

  // Update header counts & summaries
  const opCountEl = document.getElementById('bvaOperatingCount');
  const glCountEl = document.getElementById('bvaGoalsCount');
  const opSumEl = document.getElementById('bvaOperatingSummary');
  const glSumEl = document.getElementById('bvaGoalsSummary');

  if (opCountEl) opCountEl.textContent = `(${operatingRows.length})`;
  if (glCountEl) glCountEl.textContent = `(${goalRows.length})`;
  const qOpEl = document.getElementById('bvaQuickOpCount');
  const qGlEl = document.getElementById('bvaQuickGoalCount');
  if (qOpEl) qOpEl.textContent = `(${operatingRows.length})`;
  if (qGlEl) qGlEl.textContent = `(${goalRows.length})`;

  // For Operating summary, sum non-custodial Expense groups (avoiding Transfer/Income/Custodial distortion)
  const opNonCust = operatingRows.filter(r => !r.isCustodial);
  const opCustCount = operatingRows.length - opNonCust.length;
  const opExpRows = opNonCust.filter(r => r.grpClass === 'Expense');
  const opSumSource = opExpRows.length > 0 ? opExpRows : opNonCust;
  const opActual = opSumSource.reduce((s, r) => s + r.currentActual, 0);
  const opTarget = opSumSource.reduce((s, r) => s + r.monthlyTarget, 0);
  const opVar = opExpRows.length > 0 ? (opTarget - opActual) : opSumSource.reduce((s, r) => s + r.variance, 0);

  if (opSumEl) {
    const varColor = opSumSource.length === 0 ? 'text-slate-400' : (opVar < -0.004 ? 'text-rose-600' : 'text-emerald-700');
    const opCustNote = opCustCount > 0 ? ` · <span class="text-slate-500">🏦 ${opCustCount} custodial</span>` : '';
    opSumEl.innerHTML = `Actual: <span class="text-slate-900">${fmtCurrency(opActual)}</span> · Target: <span class="text-slate-700">${fmtCurrency(opTarget)}</span> · Var: <span class="${varColor}">${fmtCurrency(opVar, true)}</span>${opCustNote}`;
  }

  const glNonCust = goalRows.filter(r => !r.isCustodial);
  const glCustCount = goalRows.length - glNonCust.length;
  const glActual = glNonCust.reduce((s, r) => s + r.currentActual, 0);
  const glYtd = glNonCust.reduce((s, r) => s + r.ytdActual, 0);
  if (glSumEl) {
    if (glNonCust.length === 0 && glCustCount > 0) {
      glSumEl.innerHTML = `<span class="text-slate-600">🏦 ${glCustCount} custodial goal${glCustCount === 1 ? '' : 's'} (excluded from roll-ups)</span>`;
    } else {
      const glCustNote = glCustCount > 0 ? ` · <span class="text-slate-600">🏦 ${glCustCount} custodial excl.</span>` : '';
      glSumEl.innerHTML = `Current: <span class="text-emerald-950">${fmtCurrency(glActual)}</span> · YTD: <span class="text-indigo-800">${fmtCurrency(glYtd)}</span>${glCustNote}`;
    }
  }

  const statusEl = document.getElementById('bvaStatusText');
  if (statusEl) {
    statusEl.textContent = `(${operatingRows.length} op · ${goalRows.length} goal${goalRows.length === 1 ? '' : 's'})`;
  }

  // Targeted-filter auto-expand rule (preserves active Goals/Operating toggle while typing in Search)
  if (autoExpandOnFilter) {
    const activeEl = document.activeElement;
    const isTypingSearch = Boolean(activeEl && activeEl.id === 'bvaFilterSearch');
    if (!collapsibleState['bva-operating'] && !collapsibleState['bva-goals']) {
      if (operatingRows.length > 0) expandCollapsibleSection('bva-operating');
      else if (goalRows.length > 0) expandCollapsibleSection('bva-goals');
    } else if (!isTypingSearch) {
      if (operatingRows.length > 0 && goalRows.length === 0) {
        expandCollapsibleSection('bva-operating');
      } else if (goalRows.length > 0 && operatingRows.length === 0) {
        expandCollapsibleSection('bva-goals');
      }
    }
  }
}

function renderBvaYtdTable() {
  const currYear = appState.selectedMonth.split('-')[0];
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  const sortIconHtml = (col) => {
    if (bvaState.sortCol === col) {
      return `<span class="sort-icon sort-active">${bvaState.sortDir === 'asc' ? '▲' : '▼'}</span>`;
    }
    if (bvaState.sortCol === 'Default' && col === 'CategoryName') {
      return `<span class="sort-icon sort-active">▲</span>`;
    }
    return `<span class="sort-icon">⇕</span>`;
  };

  const monthHeaders = monthNames.map((mName, idx) => {
    const colKey = `M_${idx + 1}`;
    const monthStr = `${currYear}-${String(idx + 1).padStart(2, '0')}`;
    const isSel = monthStr === appState.selectedMonth;
    return `<th class="py-3.5 px-2.5 text-right hover:text-slate-700 transition cursor-pointer ${isSel ? 'bg-indigo-50/80 text-indigo-800' : ''}" onclick="sortBvaYtd('${colKey}')">${mName} ${sortIconHtml(colKey)}</th>`;
  }).join('');

  document.getElementById('bvaYtdTableHeadRow').innerHTML = `
        <th class="py-3.5 pl-5 pr-3 hover:text-slate-700 transition cursor-pointer" onclick="sortBvaYtd('CategoryName')">Account / Category <span class="text-[9px] font-normal lowercase text-slate-400">(hover category for Group::Category)</span> ${sortIconHtml('CategoryName')}</th>
        <th class="py-3.5 px-3 text-right hover:text-slate-700 transition cursor-pointer" onclick="sortBvaYtd('MonthlyTarget')">Monthly Target ${sortIconHtml('MonthlyTarget')}</th>
        <th class="py-3.5 px-3 text-right hover:text-slate-700 transition cursor-pointer bg-slate-100/70" onclick="sortBvaYtd('YtdActual')">YTD Actual ${sortIconHtml('YtdActual')}</th>
        ${monthHeaders}
      `;

  const rowMap = new Map();
  const catHasActivity = new Set();
  const grpHasActivity = new Set();

  db.transactions.forEach(t => {
    if (t.Include !== '1' || !t.Month || !t.Month.startsWith(currYear)) return;
    const accId = t.Account_ID || 'Unassigned';
    const catId = t.Category_ID || '';
    const grpId = t.Group_ID || '';
    if (catId) catHasActivity.add(catId);
    if (grpId) grpHasActivity.add(grpId);

    const key = `${accId}||${catId}||${catId ? '' : grpId}`;

    if (!rowMap.has(key)) {
      const accObj = db.accounts.find(a => a.Account_ID === accId);
      const catObj = catId ? db.categories.find(c => c.Category_ID === catId) : null;
      const gcObj = catId ? db.group_category.find(gc => gc.Category_ID === catId) : null;
      const resolvedGrpId = grpId || (gcObj ? gcObj.Group_ID : '');
      const grpObj = db.groups.find(g => g.Group_ID === resolvedGrpId);

      const isGoalGrp = Boolean(grpObj && grpObj.Goal === 'Yes');
      const grpName = grpObj ? grpObj.Name : 'Uncategorized';
      const catName = catObj
        ? catObj.Name
        : (isGoalGrp ? `${grpName} (Direct)` : (catId || `${grpName} (Direct)`));
      const hoverLabel = `${isGoalGrp ? '🎯 GOAL: ' : ''}${grpName}::${catObj ? catObj.Name : 'Direct'}`;

      const bg = getEffectiveBudgetRule(catId || resolvedGrpId, appState.selectedMonth);
      const priorityType = bg && bg.Priority_Type ? bg.Priority_Type : '';
      const impactType = (catObj && catObj.Impact) ? catObj.Impact : (grpObj && grpObj.Impact ? grpObj.Impact : 'personal');
      const monthlyTarget = getMonthlyTargetCalculation(bg, appState.selectedMonth);

      const entry = {
        Account_ID: accId,
        AccountName: accObj ? accObj.Name : accId,
        AccountType: accObj ? accObj.Type : '',
        Group_ID: resolvedGrpId,
        GroupName: grpName,
        IsGoalGroup: isGoalGrp,
        IsCustodial: Boolean(grpObj && grpObj.isCustodial),
        Category_ID: catId,
        CategoryName: catName,
        PriorityType: priorityType,
        Impact: impactType,
        HoverLabel: hoverLabel,
        MonthlyTarget: monthlyTarget,
        YtdActual: 0
      };
      for (let m = 1; m <= 12; m++) entry[`M_${m}`] = 0;
      rowMap.set(key, entry);
    }

    const entry = rowMap.get(key);
    const amt = Number(t.Amount) || 0;
    const mNum = parseInt(t.Month.split('-')[1], 10);
    if (mNum >= 1 && mNum <= 12) {
      entry[`M_${mNum}`] += amt;
    }
    if (t.Month <= appState.selectedMonth) {
      entry.YtdActual += amt;
    }
  });

  db.group_category.forEach(gc => {
    if (catHasActivity.has(gc.Category_ID)) return;
    const catObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
    const grpObj = db.groups.find(g => g.Group_ID === gc.Group_ID);
    if (!catObj || !grpObj) return;
    const bg = getEffectiveBudgetRule(gc.Category_ID, appState.selectedMonth);
    const monthlyTarget = getMonthlyTargetCalculation(bg, appState.selectedMonth);
    const isGoalGrp = grpObj.Goal === 'Yes';
    const linkedAccObj = grpObj.Linked_Account ? db.accounts.find(a => a.Account_ID === grpObj.Linked_Account) : null;
    const entry = {
      Account_ID: grpObj.Linked_Account || 'UNASSIGNED_ACCT',
      AccountName: linkedAccObj ? linkedAccObj.Name : (grpObj.Linked_Account || 'Unassigned / No Activity Yet'),
      AccountType: linkedAccObj ? linkedAccObj.Type : '',
      Group_ID: grpObj.Group_ID,
      GroupName: grpObj.Name,
      IsGoalGroup: isGoalGrp,
      IsCustodial: Boolean(grpObj.isCustodial),
      Category_ID: catObj.Category_ID,
      CategoryName: catObj.Name,
      PriorityType: bg && bg.Priority_Type ? bg.Priority_Type : '',
      Impact: catObj.Impact || grpObj.Impact || 'personal',
      HoverLabel: `${isGoalGrp ? '🎯 GOAL: ' : ''}${grpObj.Name}::${catObj.Name}`,
      MonthlyTarget: monthlyTarget,
      YtdActual: 0
    };
    for (let m = 1; m <= 12; m++) entry[`M_${m}`] = 0;
    rowMap.set(`NONE||${catObj.Category_ID}||`, entry);
  });

  db.groups.filter(g => g.Goal === 'Yes').forEach(g => {
    const hasChildCats = db.group_category.some(gc => gc.Group_ID === g.Group_ID);
    if (hasChildCats || grpHasActivity.has(g.Group_ID)) return;
    const bg = getEffectiveBudgetRule(g.Group_ID, appState.selectedMonth);
    const monthlyTarget = getMonthlyTargetCalculation(bg, appState.selectedMonth);
    const accObj = g.Linked_Account ? db.accounts.find(a => a.Account_ID === g.Linked_Account) : null;
    const entry = {
      Account_ID: g.Linked_Account || 'UNASSIGNED_ACCT',
      AccountName: accObj ? accObj.Name : (g.Linked_Account || 'Unassigned / No Activity Yet'),
      AccountType: accObj ? accObj.Type : '',
      Group_ID: g.Group_ID,
      GroupName: g.Name,
      IsGoalGroup: true,
      IsCustodial: Boolean(g.isCustodial),
      Category_ID: '',
      CategoryName: `${g.Name} (Direct)`,
      PriorityType: bg && bg.Priority_Type ? bg.Priority_Type : '',
      Impact: g.Impact || 'personal',
      HoverLabel: `🎯 GOAL: ${g.Name}::Direct`,
      MonthlyTarget: monthlyTarget,
      YtdActual: 0
    };
    for (let m = 1; m <= 12; m++) entry[`M_${m}`] = 0;
    rowMap.set(`NONE||||${g.Group_ID}`, entry);
  });

  let rows = Array.from(rowMap.values());

  if (bvaState.account) {
    rows = rows.filter(r => r.Account_ID === bvaState.account);
  }
  if (bvaState.group) {
    rows = rows.filter(r => r.Group_ID === bvaState.group);
  }
  if (bvaState.impact) {
    rows = rows.filter(r => r.IsCustodial || (r.Impact || 'personal').toLowerCase() === bvaState.impact);
  }
  if (bvaState.category) {
    rows = rows.filter(r => r.Category_ID === bvaState.category);
  }
  if (bvaState.search) {
    rows = rows.filter(r =>
      r.AccountName.toLowerCase().includes(bvaState.search) ||
      r.CategoryName.toLowerCase().includes(bvaState.search) ||
      r.GroupName.toLowerCase().includes(bvaState.search) ||
      r.HoverLabel.toLowerCase().includes(bvaState.search)
    );
  }

  const tbody = document.getElementById('bvaYtdTableBody');
  const tfoot = document.getElementById('bvaYtdTableFoot');

  if (rows.length === 0) {
    document.getElementById('bvaStatusText').textContent = `(0 accts · 0 cats)`;
    tbody.innerHTML = `<tr><td colspan="15" class="py-8 text-center text-slate-400 italic">No activity found for ${currYear} matching your current filters.</td></tr>`;
    tfoot.innerHTML = '';
    return;
  }

  const acctGroupsMap = new Map();
  rows.forEach(r => {
    const aKey = r.Account_ID || 'UNASSIGNED_ACCT';
    if (!acctGroupsMap.has(aKey)) {
      acctGroupsMap.set(aKey, {
        Account_ID: aKey,
        AccountName: r.AccountName,
        AccountType: r.AccountType,
        items: []
      });
    }
    acctGroupsMap.get(aKey).items.push(r);
  });

  const acctGroups = Array.from(acctGroupsMap.values()).sort((a, b) => {
    if (a.Account_ID === 'UNASSIGNED_ACCT' && b.Account_ID !== 'UNASSIGNED_ACCT') return 1;
    if (b.Account_ID === 'UNASSIGNED_ACCT' && a.Account_ID !== 'UNASSIGNED_ACCT') return -1;
    return a.AccountName.toLowerCase().localeCompare(b.AccountName.toLowerCase());
  });

  let totTarget = 0;
  let totYtd = 0;
  let custodialRowsInYtd = 0;
  const totMonths = Array(13).fill(0);
  const seenGlobalTargetKeys = new Set();

  tbody.innerHTML = acctGroups.map(grp => {
    grp.items.sort((a, b) => {
      if (bvaState.sortCol === 'Default' || bvaState.sortCol === 'CategoryName') {
        const cmp = a.CategoryName.toLowerCase().localeCompare(b.CategoryName.toLowerCase());
        return bvaState.sortCol === 'CategoryName' && bvaState.sortDir === 'desc' ? -cmp : cmp;
      }
      const valA = Number(a[bvaState.sortCol]) || 0;
      const valB = Number(b[bvaState.sortCol]) || 0;
      if (valA < valB) return bvaState.sortDir === 'asc' ? -1 : 1;
      if (valA > valB) return bvaState.sortDir === 'asc' ? 1 : -1;
      return a.CategoryName.toLowerCase().localeCompare(b.CategoryName.toLowerCase());
    });

    let acctTargetSum = 0;
    let acctYtdSum = 0;
    const acctMonthSums = Array(13).fill(0);

    const childRowsHtml = grp.items.map(r => {
      const targetKey = r.Category_ID || `GRP_${r.Group_ID}`;
      if (r.IsCustodial) {
        custodialRowsInYtd++;
      } else {
        if (!seenGlobalTargetKeys.has(targetKey)) {
          seenGlobalTargetKeys.add(targetKey);
          totTarget += r.MonthlyTarget;
        }
        totYtd += r.YtdActual;
      }
      acctTargetSum += r.MonthlyTarget;
      acctYtdSum += r.YtdActual;

      const escapedHover = r.HoverLabel.replace(/"/g, '&quot;');
      const priorityBadge = r.PriorityType ? `<span class="mr-1.5 px-1.5 py-0.5 rounded bg-slate-100 text-[9px] uppercase tracking-wider text-slate-500 font-bold">${r.PriorityType.substring(0, 1)}</span>` : '';
      const impactBadge = r.IsCustodial
        ? `<span class="ml-1.5 inline-flex items-center px-1.5 py-0.2 rounded bg-slate-700 text-white text-[9px] font-bold" title="Custodial / Pass-Through — excluded from Grand Totals">🏦 Custodial</span>`
        : (r.Impact === 'business' ? `<span class="ml-1.5 text-[9px] font-semibold text-amber-700 bg-amber-50 border border-amber-200 px-1 py-0.2 rounded">biz</span>` : '');
      const goalBadge = r.IsGoalGroup ? `<span class="inline-block mr-1 px-1.5 py-0.5 rounded ${r.IsCustodial ? 'bg-slate-700' : 'bg-emerald-600'} text-white text-[9px] font-extrabold uppercase tracking-wider">🎯 Goal</span>` : '';

      const realAcctId = r.Account_ID === 'UNASSIGNED_ACCT' ? '' : (r.Account_ID || '');
      const rowScope = r.Category_ID ? 'Category' : 'Group';
      const rowRefId = r.Category_ID || r.Group_ID;
      const safeRowRef = String(rowRefId || '').replace(/'/g, "\'");
      const safeRealAcct = String(realAcctId).replace(/'/g, "\'");
      const safeRowTitle = (realAcctId ? `${r.AccountName} • ${r.CategoryName}` : r.CategoryName).replace(/'/g, "\'");

      let monthCells = '';
      for (let m = 1; m <= 12; m++) {
        const mVal = r[`M_${m}`];
        acctMonthSums[m] += mVal;
        if (!r.IsCustodial) totMonths[m] += mVal;
        const monthStr = `${currYear}-${String(m).padStart(2, '0')}`;
        const isSel = monthStr === appState.selectedMonth;
        const isClickable = Math.abs(mVal) > 0.004 && Boolean(rowRefId);
        const cellColor = mVal === 0 ? 'text-slate-300' : (mVal < 0 ? 'text-emerald-600 font-semibold' : 'text-slate-800');
        const clickAttr = isClickable ? `onclick="jumpToLedger('${monthStr}', '${rowScope}', '${safeRowRef}', '${safeRealAcct}')"` : '';
        const hoverCls = isClickable ? 'cursor-pointer hover:bg-indigo-100/70 hover:underline transition' : '';
        const tipSuffix = isClickable ? ' — Click to inspect in Ledger' : '';
        monthCells += `<td ${clickAttr} class="py-2 px-2.5 text-right font-mono-num ${cellColor} ${isSel ? 'bg-indigo-50/40 font-bold' : ''} ${hoverCls}" title="${r.CategoryName.replace(/"/g, '&quot;')} • ${monthNames[m - 1]} ${currYear}: ${fmtCurrency(mVal)}${tipSuffix}">${mVal === 0 ? '-' : fmtCurrency(mVal)}</td>`;
      }

      const rowBgClass = r.IsGoalGroup ? 'bg-emerald-50/20 hover:bg-emerald-50/60' : 'hover:bg-slate-50';
      const stickyFirstBg = r.IsGoalGroup ? 'bg-emerald-50' : 'bg-white';
      const rowDrillBtn = rowRefId
        ? `<button type="button" onclick="openDrillDown('${rowScope}', '${safeRowRef}', '${safeRowTitle}', '${safeRealAcct}')" class="ml-2 px-1.5 py-0.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded text-[9px] font-bold transition" title="Open 12-Month Breakdown">[12-Mo]</button>`
        : '';
      return `
            <tr class="${rowBgClass}">
              <td class="py-2 pl-8 pr-3 text-slate-700 font-medium text-[11px] whitespace-nowrap ${stickyFirstBg}">
                ${priorityBadge}${goalBadge}<span title="${escapedHover}" class="cursor-help border-b border-dotted border-slate-400 hover:text-indigo-700">${r.CategoryName}</span>${impactBadge}${rowDrillBtn}
              </td>
              <td class="py-2 px-3 text-right font-mono-num text-slate-600" title="Monthly Target: ${fmtCurrency(r.MonthlyTarget)}">${fmtCurrency(r.MonthlyTarget)}</td>
              <td class="py-2 px-3 text-right font-mono-num font-bold text-indigo-700 bg-slate-50/60" title="YTD Actual (${currYear}): ${fmtCurrency(r.YtdActual)}">${fmtCurrency(r.YtdActual)}</td>
              ${monthCells}
            </tr>
          `;
    }).join('');

    const isRealAcct = grp.Account_ID && grp.Account_ID !== 'UNASSIGNED_ACCT';
    const safeGrpAcctId = String(grp.Account_ID || '').replace(/'/g, "\'");
    const safeGrpAcctName = String(grp.AccountName || '').replace(/'/g, "\'");

    let acctMonthCells = '';
    for (let m = 1; m <= 12; m++) {
      const mSum = acctMonthSums[m];
      const monthStr = `${currYear}-${String(m).padStart(2, '0')}`;
      const isSel = monthStr === appState.selectedMonth;
      const isClickable = isRealAcct && Math.abs(mSum) > 0.004;
      const clickAttr = isClickable ? `onclick="jumpToLedger('${monthStr}', 'Account', '${safeGrpAcctId}', '${safeGrpAcctId}')"` : '';
      const hoverCls = isClickable ? 'cursor-pointer hover:bg-indigo-200/70 hover:underline transition' : '';
      const tipSuffix = isClickable ? ' — Click to inspect account transactions in Ledger' : '';
      acctMonthCells += `<td ${clickAttr} class="py-3 px-2.5 text-right font-mono-num ${mSum === 0 ? 'text-slate-400' : 'text-slate-900'} ${isSel ? 'bg-indigo-100/50 text-indigo-950' : ''} ${hoverCls}" title="${grp.AccountName.replace(/"/g, '&quot;')} • ${monthNames[m - 1]} ${currYear}: ${fmtCurrency(mSum)}${tipSuffix}">${fmtCurrency(mSum)}</td>`;
    }

    const typeBadge = grp.AccountType
      ? `<span class="ml-2 text-[9px] font-semibold px-1.5 py-0.5 rounded bg-slate-200 text-slate-600">${grp.AccountType}</span>`
      : '';
    const acctDrillBtn = isRealAcct
      ? `<button type="button" onclick="openDrillDown('Account', '${safeGrpAcctId}', '${safeGrpAcctName}', '${safeGrpAcctId}')" class="ml-2 px-2 py-0.5 bg-slate-200 hover:bg-indigo-100 hover:text-indigo-800 text-slate-700 rounded text-[10px] font-bold normal-case tracking-normal transition" title="Open 12-Month Account Activity">[12-Mo]</button>`
      : '';

    const acctHeaderHtml = `
          <tr class="bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300">
            <td class="py-3 pl-4 pr-3 uppercase tracking-wide text-xs whitespace-nowrap bg-slate-100">
              ${grp.AccountName}${typeBadge}${acctDrillBtn}
            </td>
            <td class="py-3 px-3 text-right font-mono-num" title="Account Monthly Target Sum: ${fmtCurrency(acctTargetSum)}">${fmtCurrency(acctTargetSum)}</td>
            <td class="py-3 px-3 text-right font-mono-num text-indigo-900 bg-slate-200/50" title="Account YTD Actual: ${fmtCurrency(acctYtdSum)}">${fmtCurrency(acctYtdSum)}</td>
            ${acctMonthCells}
          </tr>
        `;

    return acctHeaderHtml + childRowsHtml;
  }).join('');

  document.getElementById('bvaStatusText').textContent = `(${acctGroups.length} acct${acctGroups.length === 1 ? '' : 's'} · ${rows.length} cat${rows.length === 1 ? '' : 's'})`;

  let footMonthCells = '';
  for (let m = 1; m <= 12; m++) {
    const monthStr = `${currYear}-${String(m).padStart(2, '0')}`;
    const isSel = monthStr === appState.selectedMonth;
    footMonthCells += `<td class="py-3 px-2.5 text-right font-mono-num ${isSel ? 'bg-indigo-100/70 text-indigo-950' : 'text-slate-800'}">${fmtCurrency(totMonths[m])}</td>`;
  }

  tfoot.innerHTML = `
        <tr>
          <td class="py-3 pl-4 pr-3 uppercase text-[10px] tracking-wider text-slate-500 bg-slate-100">Grand Totals (Unique Category Targets${custodialRowsInYtd > 0 ? ' · Excl. Custodial' : ''})</td>
          <td class="py-3 px-3 text-right font-mono-num text-slate-900">${fmtCurrency(totTarget)}</td>
          <td class="py-3 px-3 text-right font-mono-num text-indigo-900 bg-slate-200/60">${fmtCurrency(totYtd)}</td>
          ${footMonthCells}
        </tr>
      `;
}

function formatDrillDownVariance(grpClass, goalMode, target, actual, isMuted = false) {
    if (grpClass === 'Transfer') {
        return { text: '—', cls: 'text-slate-400' };
    }
    let variance;
    let negColor = 'text-rose-600';
    if (grpClass === 'Income') {
        variance = actual - target;
    } else if (goalMode === 'save_up') {
        variance = actual - target;
        negColor = 'text-amber-600';
    } else if (goalMode === 'repayment') {
        variance = (-actual) - target;
        negColor = 'text-amber-600';
    } else {
        variance = target - actual;
    }
    const cls = isMuted ? 'text-slate-400' : (variance < -0.004 ? negColor : 'text-emerald-600');
    return { text: fmtCurrency(variance, true), cls };
}

function openDrillDown(scope, refId, displayName, accountId = '') {
    const isAcctScope = scope === 'Account';
    const filterAcctId = (accountId && accountId !== 'UNASSIGNED_ACCT') ? accountId : (isAcctScope && refId !== 'UNASSIGNED_ACCT' ? refId : '');
    const safeRefId = String(refId || '').replace(/'/g, "\'");
    const safeFilterAcct = String(filterAcctId).replace(/'/g, "\'");

    document.getElementById('drillDownTitle').textContent = isAcctScope
        ? `12-Month Account Activity: ${displayName}`
        : `12-Month Trend: ${displayName}`;
    const [currYear, selMonthStr] = appState.selectedMonth.split('-');
    const selMonthNum = parseInt(selMonthStr, 10) || 1;
    const monthNamesShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const selMonthShort = monthNamesShort[Math.max(0, Math.min(11, selMonthNum - 1))] || selMonthStr;

    const col2Head = document.getElementById('drillDownCol2Head');
    const col3Head = document.getElementById('drillDownCol3Head');
    const col4Head = document.getElementById('drillDownCol4Head');
    const budgetLbl = document.getElementById('drillDownBudgetLabel');
    const acctBadgeEl = document.getElementById('drillDownAccountBadge');

    if (col2Head) col2Head.textContent = isAcctScope ? 'Txns' : 'Target';
    if (col3Head) col3Head.textContent = isAcctScope ? 'Activity' : 'Actual';
    if (col4Head) col4Head.textContent = isAcctScope ? 'Avg / Txn' : 'Variance';
    if (budgetLbl) budgetLbl.textContent = isAcctScope ? 'Balance:' : 'Budget:';

    // Determine latest posted month in currYear across the ledger so earlier-month views don't falsely mark posted months as Proj
    let latestLedgerMonth = '';
    db.transactions.forEach(t => {
        if (t.Include === '1' && t.Month && t.Month.startsWith(`${currYear}-`)) {
            if (!latestLedgerMonth || t.Month > latestLedgerMonth) latestLedgerMonth = t.Month;
        }
    });
    if (!latestLedgerMonth) latestLedgerMonth = appState.selectedMonth;
    const effectivePostedCutoff = latestLedgerMonth;

    let html = '';
    let sumForAverage = 0;
    let monthsWithDataCount = 0;
    let hasProjMonths = false;

    if (isAcctScope) {
        let ytdTxns = 0, ytdActual = 0;
        let totalTxns = 0, totalActual = 0;

        for (let m = 1; m <= 12; m++) {
            const monthStr = `${currYear}-${m.toString().padStart(2, '0')}`;
            const monthTxns = db.transactions.filter(t => t.Include === '1' && t.Month === monthStr && t.Account_ID === refId);
            const txnCount = monthTxns.length;
            const actual = monthTxns.reduce((s, t) => s + (Number(t.Amount) || 0), 0);
            const avgPerTxn = txnCount > 0 ? (actual / txnCount) : 0;

            const isProj = monthStr > effectivePostedCutoff && txnCount === 0;
            const isLaterPosted = monthStr > appState.selectedMonth && !isProj;
            const isCurrent = monthStr === appState.selectedMonth;
            if (isProj) hasProjMonths = true;

            if (!isProj) {
                sumForAverage += actual;
                monthsWithDataCount++;
            }
            if (monthStr <= appState.selectedMonth) {
                ytdTxns += txnCount;
                ytdActual += actual;
            }
            totalTxns += txnCount;
            totalActual += actual;

            const rowClass = isProj
                ? 'opacity-65 bg-slate-50'
                : (isCurrent ? 'bg-indigo-50/70 font-semibold' : (isLaterPosted ? 'bg-slate-50/40' : ''));
            const monthTag = isProj
                ? '<span class="text-[9px] uppercase tracking-wide text-slate-400 ml-1">Proj</span>'
                : (isLaterPosted ? '<span class="text-[9px] uppercase tracking-wide text-indigo-400 ml-1" title="Posted month after your selected Budget Month">Posted</span>' : '');

            html += `<tr onclick="jumpToLedger('${monthStr}', 'Account', '${safeRefId}', '${safeRefId}')" class="border-b border-slate-100 ${rowClass} hover:bg-indigo-50 cursor-pointer transition" title="Click to view ${displayName.replace(/"/g, '&quot;')} transactions for ${monthStr}">
                    <td class="py-2.5 px-4">${monthStr} ${monthTag}</td>
                    <td class="py-2.5 px-4 text-right font-mono-num ${txnCount === 0 ? 'text-slate-400' : 'text-slate-700'}">${txnCount} txn${txnCount === 1 ? '' : 's'}</td>
                    <td class="py-2.5 px-4 text-right font-mono-num text-slate-800 ${isCurrent ? 'font-bold' : ''}">${fmtCurrency(actual)}</td>
                    <td class="py-2.5 px-4 text-right font-mono-num text-slate-500">${txnCount > 0 ? fmtCurrency(avgPerTxn) : '—'}</td>
                </tr>`;
        }

        const ytdAvgTxn = ytdTxns > 0 ? fmtCurrency(ytdActual / ytdTxns) : '—';
        const yrAvgTxn = totalTxns > 0 ? fmtCurrency(totalActual / totalTxns) : '—';

        html += `<tr class="bg-indigo-50/70 font-bold border-t-2 border-indigo-200">
                <td class="py-2.5 px-4 uppercase text-[10px] tracking-widest text-indigo-800">YTD (Jan–${selMonthShort})</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-900">${ytdTxns} txns</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-900">${fmtCurrency(ytdActual)}</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-600">${ytdAvgTxn}</td>
            </tr>`;
        html += `<tr class="bg-slate-100 font-bold border-t border-slate-300">
                <td class="py-2.5 px-4 uppercase text-[10px] tracking-widest text-slate-500">Full Year (12-Mo)${hasProjMonths ? ' <span class="text-[9px] font-normal normal-case text-slate-400">(incl. Proj)</span>' : ''}</td>
                <td class="py-2.5 px-4 text-right font-mono-num">${totalTxns} txns</td>
                <td class="py-2.5 px-4 text-right font-mono-num">${fmtCurrency(totalActual)}</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-600">${yrAvgTxn}</td>
            </tr>`;

        const accIdx = db.accounts.findIndex(a => a.Account_ID === refId);
        const accObj = accIdx >= 0 ? db.accounts[accIdx] : null;
        document.getElementById('drillDownBudget').textContent = accObj ? fmtCurrency(accObj.Balance) : '—';
        const avgActual = monthsWithDataCount > 0 ? (sumForAverage / monthsWithDataCount) : 0;
        const ddAvgEl = document.getElementById('drillDownAvg');
        ddAvgEl.textContent = fmtCurrency(avgActual);
        ddAvgEl.title = `Average monthly activity across ${monthsWithDataCount} posted month${monthsWithDataCount === 1 ? '' : 's'} in ${currYear}`;

        if (acctBadgeEl) acctBadgeEl.classList.add('hidden');
        document.getElementById('drillDownTotalTargetWrap')?.classList.add('hidden');
        document.getElementById('drillDownNotesBox')?.classList.add('hidden');
        document.getElementById('drillDownTaxReserveWrap')?.classList.add('hidden');

        const editBtn = document.getElementById('drillDownEditBudgetBtn');
        if (editBtn) {
            if (accIdx >= 0) {
                editBtn.textContent = '✎ Edit Account';
                editBtn.classList.remove('hidden');
                editBtn.onclick = function() {
                    closeDrillDown();
                    openAccountModal(accIdx);
                };
            } else {
                editBtn.classList.add('hidden');
            }
        }
        const ledgerBtn = document.getElementById('drillDownLedgerBtn');
        if (ledgerBtn) {
            ledgerBtn.onclick = function() { jumpToLedger('', 'Account', refId, refId); };
        }

        document.getElementById('drillDownTableBody').innerHTML = html;
        document.getElementById('drillDownModal').classList.remove('hidden');
        document.getElementById('drillDownModal').classList.add('flex');
        return;
    }

    // Resolve parent group to determine explicit Class & Goal Mode
    let parentGrp = null;
    if (scope === 'Group') {
        parentGrp = db.groups.find(g => g.Group_ID === refId) || null;
    } else {
        const gc = db.group_category.find(x => x.Category_ID === refId);
        if (gc) parentGrp = db.groups.find(g => g.Group_ID === gc.Group_ID) || null;
    }
    const grpClass = getGroupClass(parentGrp);
    const goalMode = parentGrp && parentGrp.Goal === 'Yes' ? getGroupGoalMode(parentGrp) : '';

    let totalTarget = 0, totalActual = 0;
    let ytdTarget = 0, ytdActual = 0;
    let currentMonthBudget = 0;
    
    for(let m = 1; m <= 12; m++) {
        const monthStr = `${currYear}-${m.toString().padStart(2, '0')}`;
        let target = 0;
        let actual = 0;
        
        if (scope === 'Group') {
            const groupGc = db.group_category.filter(x => x.Group_ID === refId);
            let childrenTargetsTotal = 0;

            groupGc.forEach(gc => {
                childrenTargetsTotal += getEffectiveMonthlyTarget(gc.Category_ID, monthStr);
            });

            const grpTarget = getEffectiveMonthlyTarget(refId, monthStr);
            target = Math.max(grpTarget, childrenTargetsTotal);

            const catIds = groupGc.map(x => x.Category_ID);
            actual = db.transactions.filter(t => t.Include === '1' && t.Month === monthStr && (!filterAcctId || t.Account_ID === filterAcctId) && (t.Group_ID === refId || (t.Category_ID && catIds.includes(t.Category_ID)))).reduce((s,t) => s + (Number(t.Amount)||0), 0);
        } else {
            target = getEffectiveMonthlyTarget(refId, monthStr);
            actual = db.transactions.filter(t => t.Include === '1' && t.Category_ID === refId && t.Month === monthStr && (!filterAcctId || t.Account_ID === filterAcctId)).reduce((s,t) => s + (Number(t.Amount)||0), 0);
        }
        
        if (monthStr === appState.selectedMonth) {
            currentMonthBudget = target;
        }

        const isProj = monthStr > effectivePostedCutoff && Math.abs(actual) < 0.005;
        const isLaterPosted = monthStr > appState.selectedMonth && !isProj;
        const isCurrent = monthStr === appState.selectedMonth;
        if (isProj) hasProjMonths = true;

        if (!isProj) {
            sumForAverage += actual;
            monthsWithDataCount++;
        }

        if (monthStr <= appState.selectedMonth) {
            ytdTarget += target;
            ytdActual += actual;
        }
        totalTarget += target;
        totalActual += actual;

        const isDirectTaxDd = (scope === 'Category' && typeof isDirectTaxCategoryId === 'function' && isDirectTaxCategoryId(refId));
        const varInfo = formatDrillDownVariance(grpClass, goalMode, target, actual, isProj);
        if (isDirectTaxDd && !isProj && varInfo.cls === 'text-rose-600') {
            varInfo.cls = 'text-slate-600';
        }
        const rowClass = isProj
            ? 'opacity-65 bg-slate-50'
            : (isCurrent ? 'bg-indigo-50/70 font-semibold' : (isLaterPosted ? 'bg-slate-50/40' : ''));
        const monthTag = isProj
            ? '<span class="text-[9px] uppercase tracking-wide text-slate-400 ml-1">Proj</span>'
            : (isLaterPosted ? '<span class="text-[9px] uppercase tracking-wide text-indigo-400 ml-1" title="Posted month after your selected Budget Month">Posted</span>' : '');
        
        html += `<tr onclick="jumpToLedger('${monthStr}', '${scope}', '${safeRefId}', '${safeFilterAcct}')" class="border-b border-slate-100 ${rowClass} hover:bg-indigo-50 cursor-pointer transition" title="Click to view ledger for this month">
                <td class="py-2.5 px-4">${monthStr} ${monthTag}</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-800">${fmtCurrency(target)}</td>
                <td class="py-2.5 px-4 text-right font-mono-num text-slate-800 ${isCurrent ? 'font-bold' : ''}">${fmtCurrency(actual)}</td>
                <td class="py-2.5 px-4 text-right font-mono-num ${varInfo.cls}">${varInfo.text}</td>
            </tr>`;
    }

    const ytdVarInfo = formatDrillDownVariance(grpClass, goalMode, ytdTarget, ytdActual, false);
    const yrVarInfo = formatDrillDownVariance(grpClass, goalMode, totalTarget, totalActual, hasProjMonths);

    html += `<tr class="bg-indigo-50/70 font-bold border-t-2 border-indigo-200">
            <td class="py-2.5 px-4 uppercase text-[10px] tracking-widest text-indigo-800">YTD (Jan–${selMonthShort})</td>
            <td class="py-2.5 px-4 text-right font-mono-num text-slate-900">${fmtCurrency(ytdTarget)}</td>
            <td class="py-2.5 px-4 text-right font-mono-num text-slate-900">${fmtCurrency(ytdActual)}</td>
            <td class="py-2.5 px-4 text-right font-mono-num ${ytdVarInfo.cls}">${ytdVarInfo.text}</td>
        </tr>`;
    html += `<tr class="bg-slate-100 font-bold border-t border-slate-300">
            <td class="py-2.5 px-4 uppercase text-[10px] tracking-widest text-slate-500">Full Year (12-Mo)${hasProjMonths ? ' <span class="text-[9px] font-normal normal-case text-slate-400">(incl. Proj)</span>' : ''}</td>
            <td class="py-2.5 px-4 text-right font-mono-num">${fmtCurrency(totalTarget)}</td>
            <td class="py-2.5 px-4 text-right font-mono-num">${fmtCurrency(totalActual)}</td>
            <td class="py-2.5 px-4 text-right font-mono-num ${yrVarInfo.cls}">${yrVarInfo.text}</td>
        </tr>`;
    
    document.getElementById('drillDownBudget').textContent = fmtCurrency(currentMonthBudget);
    const avgActual = monthsWithDataCount > 0 ? (sumForAverage / monthsWithDataCount) : 0;
    const ddAvgEl = document.getElementById('drillDownAvg');
    ddAvgEl.textContent = fmtCurrency(avgActual);
    ddAvgEl.title = `Average across ${monthsWithDataCount} posted month${monthsWithDataCount === 1 ? '' : 's'} in ${currYear}`;

    const ddDtWrap = document.getElementById('drillDownDirectTaxAvgWrap');
    const ddDtVal = document.getElementById('drillDownDirectTaxAvgVal');
    if (ddDtWrap && ddDtVal) {
        if (scope === 'Category' && typeof isDirectTaxCategoryId === 'function' && isDirectTaxCategoryId(refId)) {
            ddDtVal.textContent = `${fmtCurrency(ytdActual / Math.max(1, selMonthNum))}/mo`;
            ddDtWrap.classList.remove('hidden');
        } else {
            ddDtWrap.classList.add('hidden');
        }
    }

    if (acctBadgeEl) {
        if (filterAcctId) {
            const accObj = db.accounts.find(a => a.Account_ID === filterAcctId);
            const accLabel = accObj ? accObj.Name : filterAcctId;
            acctBadgeEl.textContent = `Filtered to account: ${accLabel} (Target column reflects the global budget across all accounts)`;
            acctBadgeEl.classList.remove('hidden');
        } else {
            acctBadgeEl.classList.add('hidden');
        }
    }

    const ddTotWrap = document.getElementById('drillDownTotalTargetWrap');
    const ddTotEl = document.getElementById('drillDownTotalTarget');
    const refRule = getEffectiveBudgetRule(refId, appState.selectedMonth);
    if (ddTotWrap && ddTotEl) {
        if (isTotalTargetRule(refRule)) {
            ddTotEl.textContent = fmtCurrency(Number(refRule.Amount !== undefined ? refRule.Amount : refRule.Target_Value) || 0);
            ddTotWrap.classList.remove('hidden');
        } else {
            ddTotWrap.classList.add('hidden');
        }
    }

    // Show active budget note / comment in 12-Month Drill-Down header
    const ddNotesBox = document.getElementById('drillDownNotesBox');
    const ddNotesText = document.getElementById('drillDownNotesText');
    if (ddNotesBox && ddNotesText) {
        const grpObj = scope === 'Group' ? db.groups.find(g => g.Group_ID === refId) : null;
        const noteStr = ((refRule && refRule.Notes) || (grpObj && grpObj.Description) || '').trim();
        if (noteStr) {
            ddNotesText.textContent = noteStr;
            ddNotesBox.classList.remove('hidden');
        } else {
            ddNotesText.textContent = '';
            ddNotesBox.classList.add('hidden');
        }
    }

    // Show Tax Reserve / Escrow readout when rule is % of Income
    const ddTaxWrap = document.getElementById('drillDownTaxReserveWrap');
    if (ddTaxWrap) {
        if (isPctIncomeRule(refRule)) {
            const activePctRules = getEffectiveBudgetRules(refId, appState.selectedMonth).filter(isPctIncomeRule);
            const rate = Number(refRule.Amount) || 0;
            const srcLabel = activePctRules.length > 1
                ? activePctRules.map(r => `${Number(r.Amount) || 0}% ${getPctIncomeSourceLabel(r)}`).join(' + ')
                : getPctIncomeSourceLabel(refRule);
            const ytdAccrued = activePctRules.reduce((s, r) => s + getRuleYtdTargetPace(r, appState.selectedMonth), 0);
            const ytdPaid = scope === 'Group'
                ? (() => {
                    const catIds = db.group_category.filter(x => x.Group_ID === refId).map(x => x.Category_ID);
                    return db.transactions.filter(t => t.Include === '1' && t.Month && t.Month.startsWith(currYear) && t.Month <= appState.selectedMonth && (t.Group_ID === refId || (t.Category_ID && catIds.includes(t.Category_ID)))).reduce((s, t) => s + (Number(t.Amount) || 0), 0);
                })()
                : db.transactions.filter(t => t.Include === '1' && t.Category_ID === refId && t.Month && t.Month.startsWith(currYear) && t.Month <= appState.selectedMonth).reduce((s, t) => s + (Number(t.Amount) || 0), 0);
            const reserveDue = ytdAccrued - ytdPaid;

            const hasNegSrc = activePctRules.some(r => hasNegativeSourceIncomeYtd(r, appState.selectedMonth));
            document.getElementById('drillDownTaxSourceLabel').textContent = `💰 ${rate}% of ${srcLabel}${hasNegSrc ? ' (⚠ Neg. income detected)' : ''}`;
            document.getElementById('drillDownTaxAccrued').textContent = fmtCurrency(ytdAccrued);
            document.getElementById('drillDownTaxPaid').textContent = fmtCurrency(ytdPaid);
            const resEl = document.getElementById('drillDownTaxReserveStatus');
            if (reserveDue > 0.004) {
                resEl.innerHTML = `Reserve Due: <strong class="text-amber-700">${fmtCurrency(reserveDue)}</strong>`;
            } else {
                resEl.innerHTML = `Paid Ahead: <strong class="text-emerald-700">+${fmtCurrency(Math.abs(reserveDue))}</strong>`;
            }
            ddTaxWrap.classList.remove('hidden');
        } else {
            ddTaxWrap.classList.add('hidden');
        }
    }

    const editBtn = document.getElementById('drillDownEditBudgetBtn');
    if (editBtn) {
        const activeRuleForBtn = getEffectiveBudgetRule(refId, appState.selectedMonth);
        const existingRuleIdx = activeRuleForBtn ? db.budgets.indexOf(activeRuleForBtn) : db.budgets.findIndex(b => b.Target_Ref_ID === refId);
        const hasRule = existingRuleIdx >= 0;
        editBtn.textContent = hasRule ? '✎ Adjust Target' : '+ Set Target';
        editBtn.className = hasRule
            ? 'bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold px-2.5 py-1 rounded transition border border-indigo-100 text-[10px]'
            : 'bg-emerald-600 hover:bg-emerald-700 text-white font-bold px-2.5 py-1 rounded transition border border-emerald-600 text-[10px] shadow-sm';
        editBtn.classList.remove('hidden');
        editBtn.onclick = function() {
            closeDrillDown();
            let isGoalContext = false;
            if (scope === 'Group') {
                const grp = db.groups.find(g => g.Group_ID === refId);
                isGoalContext = Boolean(grp && grp.Goal === 'Yes');
            } else {
                const gc = db.group_category.find(x => x.Category_ID === refId);
                const grp = gc ? db.groups.find(g => g.Group_ID === gc.Group_ID) : null;
                isGoalContext = Boolean(grp && grp.Goal === 'Yes');
            }
            const activeRule = getEffectiveBudgetRule(refId, appState.selectedMonth);
            const existingIdx = activeRule ? db.budgets.indexOf(activeRule) : db.budgets.findIndex(b => b.Target_Ref_ID === refId);
            openBudgetModal(existingIdx, isGoalContext, `${scope}|${refId}`);
        };
    }

    const ledgerBtn = document.getElementById('drillDownLedgerBtn');
    if (ledgerBtn) {
        ledgerBtn.onclick = function() { jumpToLedger('', scope, refId, filterAcctId); };
    }

    document.getElementById('drillDownTableBody').innerHTML = html;
    document.getElementById('drillDownModal').classList.remove('hidden');
    document.getElementById('drillDownModal').classList.add('flex');
}

function closeDrillDown() {
    document.getElementById('drillDownModal').classList.add('hidden');
    document.getElementById('drillDownModal').classList.remove('flex');
}

function jumpToLedger(month, scope, refId, accountId = '') {
    closeDrillDown();
    
    const monthSelect = document.getElementById('filterMonth');
    if (month && !Array.from(monthSelect.options).some(opt => opt.value === month)) {
        monthSelect.innerHTML += `<option value="${month}">${month}</option>`;
    }
    
    document.getElementById('filterMerchant').value = '';
    document.getElementById('filterAccount').value = '';
    document.getElementById('filterGroup').value = '';
    document.getElementById('filterCategory').value = '';
    
    // Default to All Months so user sees surrounding months, with clicked month highlighted & scrolled into view
    document.getElementById('filterMonth').value = '';
    ledgerState.highlightMonth = month || '';
    ledgerState.taxCoveredOnly = false;

    // Reset sort to Date descending so highlighted month rows form one contiguous block
    ledgerState.sortCol = 'Date';
    ledgerState.sortDir = 'desc';
    document.querySelectorAll('[id^="sort-"]').forEach(el => { el.innerHTML = '⇕'; el.classList.remove('sort-active'); });
    const dateIcon = document.getElementById('sort-Date');
    if (dateIcon) {
        dateIcon.innerHTML = '▼';
        dateIcon.classList.add('sort-active');
    }

    const filterAcctId = (accountId && accountId !== 'UNASSIGNED_ACCT') ? accountId : '';
    if (scope === 'Account') {
        if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions();
        const targetAcct = (refId && refId !== 'UNASSIGNED_ACCT') ? refId : filterAcctId;
        if (targetAcct) document.getElementById('filterAccount').value = targetAcct;
    } else {
        if (scope === 'Group') {
            document.getElementById('filterGroup').value = refId;
            if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions();
        } else if (scope === 'Category') {
            const parentGc = (db.group_category || []).find(gc => gc.Category_ID === refId);
            if (parentGc && parentGc.Group_ID) {
                document.getElementById('filterGroup').value = parentGc.Group_ID;
            }
            if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions();
            document.getElementById('filterCategory').value = refId;
        } else {
            if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions();
        }
        if (filterAcctId) {
            document.getElementById('filterAccount').value = filterAcctId;
        }
    }
    
    updateLedgerFilters(true);
    switchTab('ledger');
    if (typeof flashLedgerFilterBar === 'function') flashLedgerFilterBar();
    if (month && typeof scrollToHighlightedMonthRow === 'function') scrollToHighlightedMonthRow();
}


// --- v6.0.0: KPI CLICK-TO-AUDIT BREAKDOWN MODAL ---
function closeKpiAuditModal() {
  const m = document.getElementById('kpiAuditModal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function openKpiAuditModal(metricKey) {
  const m = document.getElementById('kpiAuditModal');
  const titleEl = document.getElementById('kpiAuditTitle');
  const subEl = document.getElementById('kpiAuditSubtitle');
  const headEl = document.getElementById('kpiAuditHeadRow');
  const bodyEl = document.getElementById('kpiAuditBody');
  const footEl = document.getElementById('kpiAuditFoot');
  const trendBtn = document.getElementById('kpiAuditTrendBtn');
  if (!m || !headEl || !bodyEl || !footEl) return;

  const isGoals = metricKey.startsWith('goal_');
  const isYtd = metricKey.endsWith('_ytd');
  const [currYear, currMonthStr] = appState.selectedMonth.split('-');
  const M = parseInt(currMonthStr, 10) || 1;
  const monthShort = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Math.max(0, Math.min(11, M - 1))];
  const scopeLabelMap = { personal: 'Personal', business: 'Business', all: 'All (Personal + Business)' };
  const scopeLabel = scopeLabelMap[activeScope] || 'Personal';

  const titleMap = {
    op_target: `Monthly Operating Target Audit (${monthShort} ${currYear})`,
    op_actual: `${monthShort} ${currYear} Operating Spend Audit`,
    op_variance: `${monthShort} ${currYear} Operating Variance Audit`,
    op_ytd: `YTD Operating Pace Audit (Jan–${monthShort} ${currYear})`,
    goal_target: `Monthly Goal Target Audit (${monthShort} ${currYear})`,
    goal_actual: `${monthShort} ${currYear} Goal Activity Audit`,
    goal_ytd: `YTD Goal Activity Audit (Jan–${monthShort} ${currYear})`
  };
  titleEl.textContent = titleMap[metricKey] || 'Summary Audit Breakdown';
  subEl.textContent = `Scope: ${scopeLabel} • Exact full-cent breakdown matching the top-level summary pill (rounded to whole dollars).`;

  if (trendBtn) {
    trendBtn.onclick = function() {
      closeKpiAuditModal();
      openKpiTrendModal(isGoals ? 'goals' : 'operating');
    };
  }

  headEl.innerHTML = `
    <th class="py-2.5 pl-4 pr-2">Group / Category</th>
    <th class="py-2.5 px-2 text-right">${isYtd ? 'YTD Target' : 'Monthly Target'}</th>
    <th class="py-2.5 px-2 text-right">${isYtd ? 'YTD Actual' : `${monthShort} Actual`}</th>
    <th class="py-2.5 pl-2 pr-4 text-right">Variance (Under +)</th>
  `;

  const rows = [];
  let grandTarget = 0;
  let grandActual = 0;

  const matchingGroups = db.groups
    .filter(g => {
      if (isNonExpenseGroupId(g.Group_ID) || g.isCustodial) return false;
      if (isGoals ? g.Goal !== 'Yes' : g.Goal === 'Yes') return false;
      const imp = (g.Impact || 'personal').toLowerCase();
      return activeScope === 'all' || imp === activeScope;
    })
    .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));

  matchingGroups.forEach(g => {
    const groupGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
    let childrenTarget = 0;
    let childrenActual = 0;
    const childRows = [];

    groupGc.forEach(gc => {
      const cat = db.categories.find(c => c.Category_ID === gc.Category_ID);
      const tAmt = isYtd
        ? getEffectiveYtdTargetPace(gc.Category_ID, appState.selectedMonth)
        : getEffectiveMonthlyTarget(gc.Category_ID, appState.selectedMonth);
      const aAmt = db.transactions
        .filter(t => t.Include === '1' && t.Category_ID === gc.Category_ID && (
          isYtd
            ? (t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth)
            : (t.Month === appState.selectedMonth)
        ))
        .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
      childrenTarget += tAmt;
      childrenActual += aAmt;
      if (Math.abs(tAmt) > 0.004 || Math.abs(aAmt) > 0.004) {
        childRows.push({ name: cat ? cat.Name : gc.Category_ID, target: tAmt, actual: aAmt, isBuffer: false });
      }
    });

    const directActual = db.transactions
      .filter(t => t.Include === '1' && t.Group_ID === g.Group_ID && !t.Category_ID && (
        isYtd
          ? (t.Month && t.Month.startsWith(`${currYear}-`) && t.Month <= appState.selectedMonth)
          : (t.Month === appState.selectedMonth)
      ))
      .reduce((s, t) => s + (Number(t.Amount) || 0), 0);
    childrenActual += directActual;
    if (Math.abs(directActual) > 0.004 && groupGc.length > 0) {
      childRows.push({ name: `Direct to ${g.Name} (No Sub-Category)`, target: 0, actual: directActual, isBuffer: false });
    }

    const grpTargetRuleAmt = isYtd
      ? getEffectiveYtdTargetPace(g.Group_ID, appState.selectedMonth)
      : getEffectiveMonthlyTarget(g.Group_ID, appState.selectedMonth);
    const effectiveGrpTarget = Math.max(grpTargetRuleAmt, childrenTarget);
    const unallocatedBuffer = Math.max(0, effectiveGrpTarget - childrenTarget);

    if (unallocatedBuffer > 0.004 && groupGc.length > 0) {
      childRows.push({ name: `⚠ Unallocated ${g.Name} Group Buffer`, target: unallocatedBuffer, actual: 0, isBuffer: true });
    }

    if (Math.abs(effectiveGrpTarget) < 0.005 && Math.abs(childrenActual) < 0.005) return;

    grandTarget += effectiveGrpTarget;
    grandActual += childrenActual;

    const grpVar = effectiveGrpTarget - childrenActual;
    rows.push(`
      <tr class="bg-slate-100/90 font-bold text-slate-900">
        <td class="py-2 pl-4 pr-2">${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name}</td>
        <td class="py-2 px-2 text-right font-mono-num">${fmtCurrency(effectiveGrpTarget)}</td>
        <td class="py-2 px-2 text-right font-mono-num">${fmtCurrency(childrenActual)}</td>
        <td class="py-2 pl-2 pr-4 text-right font-mono-num ${grpVar < -0.004 ? 'text-rose-600' : 'text-emerald-700'}">${fmtCurrency(grpVar, true)}</td>
      </tr>
    `);
    childRows.sort((a, b) => (a.isBuffer ? 1 : 0) - (b.isBuffer ? 1 : 0) || b.target - a.target || b.actual - a.actual);
    childRows.forEach(c => {
      const cVar = c.target - c.actual;
      rows.push(`
        <tr class="${c.isBuffer ? 'bg-amber-50/50 text-amber-800 italic' : 'hover:bg-slate-50 text-slate-700'}">
          <td class="py-1.5 pl-8 pr-2">${c.name}</td>
          <td class="py-1.5 px-2 text-right font-mono-num">${fmtCurrency(c.target)}</td>
          <td class="py-1.5 px-2 text-right font-mono-num">${fmtCurrency(c.actual)}</td>
          <td class="py-1.5 pl-2 pr-4 text-right font-mono-num ${cVar < -0.004 ? 'text-rose-600' : 'text-emerald-600'}">${fmtCurrency(cVar, true)}</td>
        </tr>
      `);
    });
  });

  bodyEl.innerHTML = rows.length > 0
    ? rows.join('')
    : `<tr><td colspan="4" class="py-6 text-center text-slate-400 italic">No budget targets or transactions for this scope and period.</td></tr>`;

  const grandVar = grandTarget - grandActual;
  footEl.innerHTML = `
    <tr>
      <td class="py-2.5 pl-4 pr-2 text-slate-900">TOTAL (Pill shows ${fmtWholeCurrency(grandTarget)} / ${fmtWholeCurrency(grandActual)})</td>
      <td class="py-2.5 px-2 text-right font-mono-num text-slate-900">${fmtCurrency(grandTarget)}</td>
      <td class="py-2.5 px-2 text-right font-mono-num text-slate-900">${fmtCurrency(grandActual)}</td>
      <td class="py-2.5 pl-2 pr-4 text-right font-mono-num ${grandVar < -0.004 ? 'text-rose-600' : 'text-emerald-700'}">${fmtCurrency(grandVar, true)}</td>
    </tr>
  `;

  const auditNudgeEl = document.getElementById('kpiAuditNudgeBanner');
  if (auditNudgeEl) {
    if (metricKey === 'op_ytd') {
      const unbudgNudges = getActiveNudges(activeScope, appState.selectedMonth, true).filter(n => n.category === 'unbudgeted_spend');
      if (unbudgNudges.length > 0) {
        const lines = unbudgNudges.map(n => `<div>⚠ ${escapeHtmlAttr(n.message)}</div>`).join('');
        auditNudgeEl.innerHTML = `
          <div class="space-y-1 flex-1">${lines}</div>
          <div class="flex items-center gap-2 shrink-0">
            <button type="button" onclick="closeKpiAuditModal(); if(typeof setCanvasSortMode==='function') setCanvasSortMode('rule_first'); switchTab('canvas'); expandCollapsibleSection('canvas-std');" class="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-bold text-[11px] transition">Budget Canvas &rarr;</button>
            <button type="button" onclick="closeKpiAuditModal(); switchTab('structure'); expandCollapsibleSection('struct-categories');" class="px-2 py-1 rounded bg-white hover:bg-amber-100 text-amber-950 border border-amber-300 font-semibold text-[11px] transition">Budget Database</button>
          </div>
        `;
        auditNudgeEl.classList.remove('hidden');
        auditNudgeEl.classList.add('flex');
      } else {
        auditNudgeEl.classList.add('hidden');
        auditNudgeEl.classList.remove('flex');
      }
    } else {
      auditNudgeEl.classList.add('hidden');
      auditNudgeEl.classList.remove('flex');
    }
  }

  m.classList.remove('hidden');
  m.classList.add('flex');
}

// --- v6.0.0: REUSABLE 12-MONTH TREND POP-UP (PURE INLINE SVG + STEPPED TARGET LINE + CLICK-TO-LEDGER) ---
function closeKpiTrendModal() {
  const m = document.getElementById('kpiTrendModal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function getTaxCoveredCategoryIds(scope = 'all') {
  const taxCatIds = new Set();
  if (typeof getScopeTaxSettings === 'function') {
    const pId = getScopeTaxSettings('personal').directTaxCategoryId;
    const bId = getScopeTaxSettings('business').directTaxCategoryId;
    if ((scope === 'personal' || scope === 'all') && pId) taxCatIds.add(pId);
    if ((scope === 'business' || scope === 'all') && bId) taxCatIds.add(bId);
  }
  db.categories.forEach(c => {
    if (!c.countsAsTaxPayment) return;
    const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
    const pg = gc ? db.groups.find(g => g.Group_ID === gc.Group_ID) : null;
    const imp = (c.Impact || (pg && pg.Impact) || 'personal').toLowerCase();
    if (scope === 'all' || imp === scope) taxCatIds.add(c.Category_ID);
  });
  db.budgets.forEach(b => {
    if (isPctIncomeRule(b) && b.Target_Ref_ID && b.Scope_Level !== 'Group') {
      const c = db.categories.find(x => x.Category_ID === b.Target_Ref_ID);
      const gc = db.group_category.find(x => x.Category_ID === b.Target_Ref_ID);
      const pg = gc ? db.groups.find(g => g.Group_ID === gc.Group_ID) : null;
      const imp = ((c && c.Impact) || (pg && pg.Impact) || 'personal').toLowerCase();
      if (scope === 'all' || imp === scope) taxCatIds.add(b.Target_Ref_ID);
    }
  });
  return taxCatIds;
}

function jumpFromTrendToLedger(monthStr, metricKey) {
  closeKpiTrendModal();
  const monthSelect = document.getElementById('filterMonth');
  if (monthStr && monthSelect && !Array.from(monthSelect.options).some(opt => opt.value === monthStr)) {
    monthSelect.innerHTML += `<option value="${monthStr}">${monthStr}</option>`;
  }
  document.getElementById('filterMerchant').value = '';
  document.getElementById('filterAccount').value = '';
  document.getElementById('filterGroup').value = '';
  document.getElementById('filterCategory').value = '';
  document.getElementById('filterMonth').value = monthStr || '';

  if (metricKey === 'income') {
    const incGrps = db.groups.filter(g => isIncomeGroupId(g.Group_ID));
    if (incGrps.length === 1) document.getElementById('filterGroup').value = incGrps[0].Group_ID;
  }

  ledgerState.highlightMonth = '';
  ledgerState.taxCoveredOnly = (metricKey === 'taxes');
  ledgerState.taxCoveredScope = activeScope;
  ledgerState.sortCol = 'Date';
  ledgerState.sortDir = 'desc';
  updateLedgerFilters(false, metricKey === 'taxes');
  switchTab('ledger');
  if (typeof flashLedgerFilterBar === 'function') flashLedgerFilterBar();
}

function openKpiTrendModal(metricKey) {
  const m = document.getElementById('kpiTrendModal');
  const titleEl = document.getElementById('kpiTrendTitle');
  const subEl = document.getElementById('kpiTrendSubtitle');
  const legendEl = document.getElementById('kpiTrendLegend');
  const chartWrap = document.getElementById('kpiTrendChartWrap');
  const footerEl = document.getElementById('kpiTrendFooterStats');
  if (!m || !chartWrap || !footerEl) return;

  const [currYear, currMonthStr] = appState.selectedMonth.split('-');
  const selectedM = parseInt(currMonthStr, 10) || 1;
  const scopeLabelMap = { personal: 'Personal', business: 'Business', all: 'All (Personal + Business)' };
  const scopeLabel = scopeLabelMap[activeScope] || 'Personal';
  const monthNames = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

  const matchesScope = (impact) => {
    const norm = (impact || 'personal').toLowerCase();
    return activeScope === 'all' || norm === activeScope;
  };

  const taxCatIds = new Set();
  if (metricKey === 'taxes') {
    if (typeof getScopeTaxSettings === 'function') {
      const pId = getScopeTaxSettings('personal').directTaxCategoryId;
      const bId = getScopeTaxSettings('business').directTaxCategoryId;
      if ((activeScope === 'personal' || activeScope === 'all') && pId) taxCatIds.add(pId);
      if ((activeScope === 'business' || activeScope === 'all') && bId) taxCatIds.add(bId);
    }
    db.categories.forEach(c => {
      if (c.countsAsTaxPayment) taxCatIds.add(c.Category_ID);
    });
    db.budgets.forEach(b => {
      if (isPctIncomeRule(b) && b.Target_Ref_ID && b.Scope_Level !== 'Group') {
        taxCatIds.add(b.Target_Ref_ID);
      }
    });
  }

  const targetRate = (typeof getTargetEffectiveTaxRate === 'function') ? getTargetEffectiveTaxRate() : 0;

  const points = [];
  for (let i = 0; i < 12; i++) {
    const moNum = i + 1;
    const mStr = `${currYear}-${String(moNum).padStart(2, '0')}`;
    let actual = 0;
    let target = 0;

    if (metricKey === 'operating' || metricKey === 'goals') {
      const wantGoals = (metricKey === 'goals');
      db.groups.forEach(g => {
        if (isNonExpenseGroupId(g.Group_ID) || g.isCustodial) return;
        if (wantGoals ? g.Goal !== 'Yes' : g.Goal === 'Yes') return;
        if (!matchesScope(g.Impact)) return;
        const gGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        let cTarget = 0;
        gGc.forEach(gc => { cTarget += getEffectiveMonthlyTarget(gc.Category_ID, mStr); });
        const gTarget = getEffectiveMonthlyTarget(g.Group_ID, mStr);
        target += Math.max(gTarget, cTarget);
      });

      db.transactions.forEach(t => {
        if (t.Include !== '1' || t.Month !== mStr) return;
        let grpId = t.Group_ID;
        if (!grpId && t.Category_ID) {
          const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
          if (gc) grpId = gc.Group_ID;
        }
        if (!grpId || isNonExpenseGroupId(grpId)) return;
        const gObj = db.groups.find(g => g.Group_ID === grpId);
        if (!gObj || gObj.isCustodial) return;
        if (wantGoals ? gObj.Goal !== 'Yes' : gObj.Goal === 'Yes') return;
        if (!matchesScope(gObj.Impact)) return;
        actual += (Number(t.Amount) || 0);
      });
    } else if (metricKey === 'income') {
      db.groups.filter(g => isIncomeGroupId(g.Group_ID) && !g.isCustodial && matchesScope(g.Impact)).forEach(g => {
        const gGc = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        let cT = 0;
        gGc.forEach(gc => { cT += getEffectiveMonthlyTarget(gc.Category_ID, mStr); });
        target += Math.max(getEffectiveMonthlyTarget(g.Group_ID, mStr), cT);
      });
      db.transactions.forEach(t => {
        if (t.Include !== '1' || t.Month !== mStr) return;
        let grpId = t.Group_ID;
        if (!grpId && t.Category_ID) {
          const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
          if (gc) grpId = gc.Group_ID;
        }
        if (!isIncomeGroupId(grpId) || isCustodialGroup(grpId)) return;
        const gObj = db.groups.find(g => g.Group_ID === grpId);
        const catObj = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
        if (!matchesScope((catObj && catObj.Impact) || (gObj && gObj.Impact))) return;
        actual += (Number(t.Amount) || 0) + Math.max(0, Number(t.Tax_Withheld) || 0);
      });
    } else if (metricKey === 'taxes') {
      let moGross = 0;
      db.transactions.forEach(t => {
        if (t.Include !== '1' || t.Month !== mStr) return;
        let grpId = t.Group_ID;
        if (!grpId && t.Category_ID) {
          const gc = db.group_category.find(x => x.Category_ID === t.Category_ID);
          if (gc) grpId = gc.Group_ID;
        }
        const gObj = grpId ? db.groups.find(g => g.Group_ID === grpId) : null;
        const catObj = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
        if (!matchesScope((catObj && catObj.Impact) || (gObj && gObj.Impact))) return;
        if (isIncomeGroupId(grpId)) {
          const tw = Math.max(0, Number(t.Tax_Withheld) || 0);
          actual += tw;
          moGross += (Number(t.Amount) || 0) + tw;
        } else if (t.Category_ID && taxCatIds.has(t.Category_ID)) {
          actual += (Number(t.Amount) || 0);
        }
      });
      target = targetRate > 0 ? (moGross * (targetRate / 100)) : 0;
    }

    points.push({ moNum, mStr, label: monthNames[i], actual, target });
  }

  const titleMap = {
    operating: `12-Month Operating Spend Trend (${currYear})`,
    goals: `12-Month Goals Activity Trend (${currYear})`,
    income: `12-Month Gross Income Trend (${currYear})`,
    taxes: `12-Month Taxes Covered Trend (${currYear})`
  };
  titleEl.textContent = titleMap[metricKey] || `12-Month Trend (${currYear})`;
  subEl.textContent = `Scope: ${scopeLabel} • Per-month stepped dashed Target line • Active month: ${monthNames[selectedM - 1]} ${currYear}`;

  const isSpendMetric = (metricKey === 'operating' || metricKey === 'goals');
  legendEl.innerHTML = isSpendMetric
    ? `
      <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-emerald-500 inline-block"></span>Under / On Target</span>
      <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-amber-500 inline-block"></span>Slightly Over (&le;7%)</span>
      <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-rose-500 inline-block"></span>Over Target (&gt;7%)</span>
      <span class="inline-flex items-center gap-1.5"><span class="w-5 border-t-2 border-dashed border-indigo-600 inline-block"></span>Monthly Target (Stepped)</span>
    `
    : `
      <span class="inline-flex items-center gap-1.5"><span class="w-3 h-3 rounded-sm bg-sky-500 inline-block"></span>${metricKey === 'income' ? 'Monthly Gross Income' : 'Taxes Covered (Withheld + Direct)'}</span>
      <span class="inline-flex items-center gap-1.5"><span class="w-5 border-t-2 border-dashed border-indigo-600 inline-block"></span>${metricKey === 'taxes' && targetRate > 0 ? `Expected Tax (${targetRate}%)` : 'Monthly Target (Stepped)'}</span>
    `;

  const W = 660, H = 220;
  const padL = 56, padR = 14, padT = 18, padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(100, ...points.map(p => Math.max(Math.abs(p.actual), p.target))) * 1.12;
  const stepX = plotW / 12;
  const barW = Math.max(16, Math.floor(stepX * 0.58));

  const yFor = (val) => padT + plotH - (Math.max(0, val) / maxVal) * plotH;

  let gridSvg = '';
  for (let g = 0; g <= 4; g++) {
    const v = (maxVal / 4) * g;
    const y = yFor(v);
    gridSvg += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1" />`;
    gridSvg += `<text x="${padL - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" font-size="9" fill="#64748b" font-family="JetBrains Mono, monospace">${fmtWholeCurrency(v)}</text>`;
  }

  let barsSvg = '';
  let stepPathParts = [];
  points.forEach((p, idx) => {
    const xSlot = padL + idx * stepX;
    const xBar = xSlot + (stepX - barW) / 2;
    const clampedActual = Math.max(0, p.actual);
    const yTop = yFor(clampedActual);
    const barH = Math.max(clampedActual > 0 ? 2 : 0, (padT + plotH) - yTop);

    let fill = '#0ea5e9';
    if (isSpendMetric) {
      if (p.target > 0.004) {
        const overPct = ((p.actual - p.target) / p.target) * 100;
        fill = overPct > 7 ? '#e11d48' : (overPct > 2 ? '#f59e0b' : '#10b981');
      } else {
        fill = p.actual > 0.004 ? '#6366f1' : '#cbd5e1';
      }
    } else if (metricKey === 'taxes') {
      fill = (p.target > 0.004 && p.actual + 0.5 < p.target) ? '#f59e0b' : '#10b981';
    }

    const isSelectedMo = (p.moNum === selectedM);
    const isFuture = (p.moNum > selectedM);
    const opacityAttr = isFuture ? 'opacity="0.45"' : '';
    const varStr = p.target > 0.004 ? ` | Var: ${fmtWholeCurrency(p.target - p.actual, true)}` : '';
    const tip = `${p.label} ${currYear} (${p.mStr}) — Actual: ${fmtCurrency(p.actual)} | Target: ${fmtCurrency(p.target)}${varStr} (Click to inspect in Ledger)`;

    barsSvg += `
      <g class="trend-bar-group" onclick="jumpFromTrendToLedger('${p.mStr}', '${metricKey}')">
        <title>${tip}</title>
        <rect x="${xSlot.toFixed(1)}" y="${padT}" width="${stepX.toFixed(1)}" height="${plotH}" fill="${isSelectedMo ? 'rgba(99,102,241,0.08)' : 'transparent'}" />
        <rect class="trend-bar-rect" x="${xBar.toFixed(1)}" y="${yTop.toFixed(1)}" width="${barW}" height="${barH.toFixed(1)}" rx="3" fill="${fill}" ${opacityAttr} />
        <text x="${(xSlot + stepX / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" font-weight="${isSelectedMo ? '800' : '600'}" fill="${isSelectedMo ? '#4338ca' : '#475569'}">${p.label}</text>
      </g>
    `;

    const yT = yFor(p.target);
    const x1 = xSlot + 2;
    const x2 = xSlot + stepX - 2;
    if (idx === 0) {
      stepPathParts.push(`M ${x1.toFixed(1)} ${yT.toFixed(1)} L ${x2.toFixed(1)} ${yT.toFixed(1)}`);
    } else {
      stepPathParts.push(`L ${x1.toFixed(1)} ${yT.toFixed(1)} L ${x2.toFixed(1)} ${yT.toFixed(1)}`);
    }
  });

  const hasAnyTarget = points.some(p => p.target > 0.004);
  const targetLineSvg = hasAnyTarget
    ? `<path d="${stepPathParts.join(' ')}" fill="none" stroke="#4f46e5" stroke-width="2" stroke-dasharray="5 3" pointer-events="none" />`
    : '';

  chartWrap.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" class="w-full h-auto min-w-[540px]" role="img" aria-label="12-Month Trend Bar Chart">
      ${gridSvg}
      ${barsSvg}
      ${targetLineSvg}
    </svg>
  `;

  const ytdPts = points.slice(0, selectedM);
  const ytdActualSum = ytdPts.reduce((s, p) => s + p.actual, 0);
  const ytdTargetSum = ytdPts.reduce((s, p) => s + p.target, 0);
  const avgMo = ytdPts.length > 0 ? (ytdActualSum / ytdPts.length) : 0;
  const nonZeroPts = ytdPts.filter(p => Math.abs(p.actual) > 0.004);
  const statPool = nonZeroPts.length > 0 ? nonZeroPts : ytdPts;
  const minPt = statPool.reduce((best, p) => (p.actual < best.actual ? p : best), statPool[0]);
  const maxPt = statPool.reduce((best, p) => (p.actual > best.actual ? p : best), statPool[0]);
  const cumVar = ytdTargetSum - ytdActualSum;

  footerEl.innerHTML = `
    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
      <div class="text-[10px] font-bold uppercase text-slate-400">YTD Monthly Avg</div>
      <div class="text-sm font-extrabold font-mono-num text-slate-900 mt-0.5">${fmtWholeCurrency(avgMo)}</div>
    </div>
    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
      <div class="text-[10px] font-bold uppercase text-slate-400">Min Month</div>
      <div class="text-sm font-extrabold font-mono-num text-slate-900 mt-0.5">${minPt ? `${fmtWholeCurrency(minPt.actual)} (${minPt.label})` : '—'}</div>
    </div>
    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
      <div class="text-[10px] font-bold uppercase text-slate-400">Max Month</div>
      <div class="text-sm font-extrabold font-mono-num text-slate-900 mt-0.5">${maxPt ? `${fmtWholeCurrency(maxPt.actual)} (${maxPt.label})` : '—'}</div>
    </div>
    <div class="bg-slate-50 border border-slate-200 rounded-lg p-2.5">
      <div class="text-[10px] font-bold uppercase text-slate-400">${isSpendMetric ? 'Cum. YTD Variance' : 'Cum. YTD Total'}</div>
      <div class="text-sm font-extrabold font-mono-num mt-0.5 ${isSpendMetric ? (cumVar < -0.5 ? 'text-rose-600' : 'text-emerald-700') : 'text-indigo-700'}">${isSpendMetric ? fmtWholeCurrency(cumVar, true) : fmtWholeCurrency(ytdActualSum)}</div>
    </div>
  `;

  m.classList.remove('hidden');
  m.classList.add('flex');
}
