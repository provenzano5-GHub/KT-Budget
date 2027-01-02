// KTBudget — Accounts, Todos, Budget Canvas, Goals & Groups/Categories CRUD

function renderAccountsAndTodos() {
  const accCountEl = document.getElementById('count-struct-accounts');
  if (accCountEl) accCountEl.textContent = `(${db.accounts.length})`;

  const sortedAccsWithIdx = db.accounts
    .map((a, idx) => ({ ...a, origIdx: idx }))
    .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));

  document.getElementById('accountsGrid').innerHTML = sortedAccsWithIdx.map((a) => `
        <div class="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2 relative group">
          <div class="absolute top-3 right-3 flex items-center gap-2 opacity-0 group-hover:opacity-100 transition">
            <button onclick="openAccountModal(${a.origIdx})" class="text-indigo-600 hover:text-indigo-800 text-xs font-bold">✎ Edit</button>
          </div>
          <div class="flex justify-between items-center pr-14"><h3 class="font-bold text-slate-900">${a.Name}</h3><span class="text-xs px-2 py-0.5 rounded bg-slate-200 text-slate-800 font-semibold">${a.Type}</span></div>
          <div class="text-2xl font-extrabold font-mono-num text-slate-900">${fmtCurrency(a.Balance)}</div>
        </div>
      `).join('');

  const todosBody = document.getElementById('todosTableBody');
  if (!db.todos || db.todos.length === 0) {
      todosBody.innerHTML = `<tr><td colspan="6" class="py-6 text-center text-slate-400 italic">No Todo items yet. Click "+ Add Todo" to create one.</td></tr>`;
  } else {
      todosBody.innerHTML = db.todos.map((td, idx) => {
          const isDone = td.Completed === '1';
          const prioColor = td.Priority === 'High' ? 'bg-rose-100 text-rose-800' : (td.Priority === 'Low' ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800');
          return `
              <tr class="hover:bg-slate-50 ${isDone ? 'opacity-50 line-through' : ''}">
                <td class="py-3 pl-4"><input type="checkbox" ${isDone ? 'checked' : ''} onchange="toggleTodoComplete(${idx}, this.checked)" class="cursor-pointer" /></td>
                <td class="py-3 font-semibold text-slate-800">${td.Task || ''}</td>
                <td class="py-3 text-slate-600"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">${td.Type || 'General'}</span></td>
                <td class="py-3 font-mono-num text-slate-600">${td.Due_Date || '-'}</td>
                <td class="py-3"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${prioColor}">${td.Priority || 'Medium'}</span></td>
                <td class="py-3 pl-2 pr-4 text-right whitespace-nowrap">
                  <button onclick="openTodoModal(${idx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-sm mr-6" title="Edit">✎</button>
                  <button onclick="deleteTodo(${idx})" class="text-slate-400 hover:text-rose-600 font-bold text-lg leading-none align-middle" title="Delete">&times;</button>
                </td>
              </tr>`;
      }).join('');
  }

  if (typeof renderTodosSuggestedActions === 'function') {
      renderTodosSuggestedActions();
  }
}

function renderTodosSuggestedActions() {
  const bodyEl = document.getElementById('todosNudgesBody');
  const countBadge = document.getElementById('todosNudgesCountBadge');
  const navBadge = document.getElementById('todosNudgeNavBadge');
  const resetBtn = document.getElementById('resetDismissedNudgesBtn');
  if (!bodyEl || typeof getActiveNudges !== 'function') return;

  const nudges = getActiveNudges('all', appState.selectedMonth);
  const dismissedCount = typeof getDismissedNudgeCount === 'function' ? getDismissedNudgeCount(appState.selectedMonth) : 0;

  if (countBadge) countBadge.textContent = `(${nudges.length})`;
  if (navBadge) {
    navBadge.textContent = String(nudges.length);
    navBadge.classList.toggle('hidden', nudges.length === 0);
  }
  if (resetBtn) {
    resetBtn.textContent = `Reset dismissed (${dismissedCount})`;
    resetBtn.classList.toggle('hidden', dismissedCount === 0);
  }

  if (nudges.length === 0) {
    bodyEl.innerHTML = `<div class="py-5 px-4 text-center text-emerald-700 bg-emerald-50/50 rounded-lg border border-emerald-200 text-xs font-semibold">✓ All caught up! No active budget or tax nudges for ${appState.selectedMonth}.</div>`;
    return;
  }

  const personalNudges = nudges.filter(n => n.scope !== 'business');
  const businessNudges = nudges.filter(n => n.scope === 'business');

  const kindBadgeMap = {
    tax_withholding: ['Withholding', 'bg-amber-100 text-amber-900 border-amber-300'],
    tax_setup: ['Tax Setup', 'bg-sky-100 text-sky-900 border-sky-300'],
    tax_consolidate: ['Tax Consolidate', 'bg-sky-100 text-sky-900 border-sky-300'],
    unwithheld_income: ['Unwithheld Income', 'bg-indigo-100 text-indigo-900 border-indigo-300'],
    unbudgeted_spend: ['Unbudgeted Spend', 'bg-amber-100 text-amber-900 border-amber-300'],
    investigate: ['Investigate', 'bg-rose-100 text-rose-900 border-rose-300'],
    bill_due: ['Bill Due', 'bg-amber-100 text-amber-900 border-amber-300'],
    bill_autopay: ['Missing Autopay', 'bg-rose-100 text-rose-900 border-rose-300'],
    bill_split: ['Split Blueprint', 'bg-indigo-100 text-indigo-900 border-indigo-300']
  };

  const renderNudgeRow = (n) => {
    const [kLabel, kCls] = kindBadgeMap[n.category] || ['Nudge', 'bg-slate-100 text-slate-700 border-slate-200'];
    const safeDismissKey = escapeHtmlAttr(n.dismissKey);
    const safeMsg = escapeHtmlAttr(n.message);
    let actionsHtml = '';

    if (n.category === 'tax_withholding') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeMo = escapeHtmlAttr(n.meta.month || appState.selectedMonth);
      actionsHtml = `<button type="button" onclick="jumpToLedger('${safeMo}', 'Category', '${safeCatId}')" class="px-2.5 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-[11px] transition">Inspect ${safeMo} &rarr;</button>`;
    } else if (n.category === 'tax_setup') {
      actionsHtml = `
        <button type="button" onclick="openTaxSettingsModal()" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-bold text-[11px] transition">⚙ Bind Direct Tax</button>
        <button type="button" onclick="jumpToTaxHowToGuide()" class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition">ⓘ How-To</button>
      `;
    } else if (n.category === 'tax_consolidate') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeScope = escapeHtmlAttr(n.scope || 'personal');
      actionsHtml = `
        <button type="button" onclick="bindDirectTaxCategoryQuick('${safeScope}', '${safeCatId}')" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-bold text-[11px] transition">Bind as Direct Tax</button>
        <button type="button" onclick="openTaxSettingsModal()" class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition">Tax Settings</button>
      `;
    } else if (n.category === 'unwithheld_income') {
      const safeCatId = escapeHtmlAttr(n.meta.catId || '');
      const safeScope = escapeHtmlAttr(n.scope || 'personal');
      actionsHtml = `
        <button type="button" onclick="startAddTaxRuleForIncome('${safeCatId}', '${safeScope}')" class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] transition">+ Add to Tax Rule</button>
        <button type="button" onclick="markIncomeCategoryTaxExempt('${safeCatId}')" class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition">Mark Tax-Exempt</button>
        <button type="button" onclick="jumpToTaxHowToGuide()" class="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 font-semibold text-[11px] transition">ⓘ Guide</button>
      `;
    } else if (n.category === 'unbudgeted_spend') {
      actionsHtml = `
        <button type="button" onclick="if(typeof setCanvasSortMode==='function') setCanvasSortMode('rule_first'); switchTab('canvas'); expandCollapsibleSection('canvas-std');" class="px-2.5 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-[11px] transition">Budget Canvas &rarr;</button>
        <button type="button" onclick="switchTab('structure'); expandCollapsibleSection('struct-categories');" class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition">Budget Database</button>
      `;
    } else if (n.category === 'investigate') {
      const safeGrpId = escapeHtmlAttr(n.meta.groupId || '');
      actionsHtml = `<button type="button" onclick="jumpToLedger('', 'Group', '${safeGrpId}')" class="px-2.5 py-1 rounded bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-bold text-[11px] transition">Review in Ledger &rarr;</button>`;
    } else if (n.category === 'bill_due' || n.category === 'bill_autopay') {
      const safeBillId = escapeHtmlAttr(n.meta.billId || '');
      const safeMo = escapeHtmlAttr(n.meta.month || appState.selectedMonth);
      const isAutopay = n.category === 'bill_autopay';
      actionsHtml = `
        <button type="button" onclick="jumpFromBillToLedger('${safeBillId}', '${safeMo}', 'category')" class="px-2.5 py-1 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 font-bold text-[11px] transition" title="Open Ledger filtered to this bill's category with ${safeMo} highlighted">🔍 Inspect Ledger</button>
        <button type="button" onclick="openBillModalById('${safeBillId}')" class="px-2 py-1 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-[11px] transition" title="Edit bill keywords, due day, or pause">✎ Edit Bill</button>
        <button type="button" onclick="openLogBillTransaction('${safeBillId}', '${safeMo}')" class="px-2 py-1 rounded ${isAutopay ? 'bg-white hover:bg-emerald-50 text-emerald-700 border border-emerald-300' : 'bg-emerald-600 hover:bg-emerald-700 text-white'} font-bold text-[11px] transition">+ Log Payment</button>
      `;
    } else if (n.category === 'bill_split') {
      const safeBillId = escapeHtmlAttr(n.meta.billId || '');
      const safeTxnId = escapeHtmlAttr(n.meta.txnId || '');
      actionsHtml = `<button type="button" onclick="applyBillSplitBlueprint('${safeTxnId}', '${safeBillId}')" class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-[11px] transition">✂ Apply Split Blueprint</button>`;
    }

    return `
      <div class="px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-white hover:bg-slate-50/80 transition">
        <div class="min-w-0 flex-1 flex items-start gap-2">
          <span class="mt-0.5 px-1.5 py-0.5 rounded border text-[9px] font-bold uppercase tracking-wider shrink-0 ${kCls}">${kLabel}</span>
          <span class="text-xs text-slate-800 leading-snug">${safeMsg}</span>
        </div>
        <div class="flex items-center gap-1.5 flex-wrap shrink-0 self-end sm:self-center">
          ${actionsHtml}
          <button type="button" onclick="dismissActiveNudge('${safeDismissKey}')" class="px-2 py-1 rounded text-slate-400 hover:text-slate-700 hover:bg-slate-100 font-semibold text-[11px] transition" title="Dismiss for this ${n.dismissScope === 'year' ? 'year' : 'month'}">Dismiss</button>
        </div>
      </div>
    `;
  };

  const renderGroupBlock = (title, badgeCls, items) => {
    if (items.length === 0) return '';
    return `
      <div class="border border-slate-200 rounded-xl overflow-hidden">
        <div class="px-3.5 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
          <span class="text-[11px] font-extrabold uppercase tracking-wider text-slate-700">${title}</span>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-bold font-mono-num ${badgeCls}">${items.length}</span>
        </div>
        <div class="divide-y divide-slate-100">${items.map(renderNudgeRow).join('')}</div>
      </div>
    `;
  };

  bodyEl.innerHTML =
    renderGroupBlock('Personal Scope', 'bg-indigo-100 text-indigo-800', personalNudges) +
    renderGroupBlock('Business Scope', 'bg-amber-100 text-amber-900', businessNudges);
}

// --- BUDGET CANVAS & GOALS TAB (DEFAULT: NO RULE FIRST, CLICKABLE RULE TYPE SORT, BUDGET=NO FILTERED) ---
let canvasSortMode = 'rule_first'; // 'rule_first' | 'alpha'
let showNonBudgetedCanvas = false;

function setCanvasSortMode(mode) {
  canvasSortMode = (mode === 'alpha') ? 'alpha' : 'rule_first';
  renderBudgetAndGoalSetup();
}

function toggleCanvasSortMode() {
  canvasSortMode = (canvasSortMode === 'rule_first') ? 'alpha' : 'rule_first';
  renderBudgetAndGoalSetup();
}

function toggleShowNonBudgetedCanvas(checked) {
  showNonBudgetedCanvas = Boolean(checked);
  renderBudgetAndGoalSetup();
}

function renderBudgetAndGoalSetup() {
  const allStdGrps = db.groups.filter(g => g.Goal !== 'Yes');
  const hiddenStdCount = allStdGrps.filter(g => g.Budget === 'No').length;
  const stdGrps = showNonBudgetedCanvas ? allStdGrps : allStdGrps.filter(g => g.Budget !== 'No');
  const goalGrps = db.groups.filter(g => g.Goal === 'Yes');

  const nonBudgWrap = document.getElementById('canvasNonBudgetedToggleWrap');
  const nonBudgLbl = document.getElementById('canvasNonBudgetedLabel');
  const nonBudgChk = document.getElementById('canvasShowNonBudgetedChk');
  if (nonBudgWrap) nonBudgWrap.classList.toggle('hidden', hiddenStdCount === 0);
  if (nonBudgLbl) nonBudgLbl.textContent = `Show non-budgeted (${hiddenStdCount})`;
  if (nonBudgChk) nonBudgChk.checked = showNonBudgetedCanvas;

  ['std', 'goals'].forEach(k => {
    const iconEl = document.getElementById(`canvasRuleSortIcon-${k}`);
    if (iconEl) {
      iconEl.textContent = canvasSortMode === 'rule_first' ? '▲ No Rule 1st' : '⇕ A–Z';
      iconEl.classList.toggle('sort-active', canvasSortMode === 'rule_first');
    }
  });
  const stdGrpIds = new Set(stdGrps.map(g => g.Group_ID));
  const goalGrpIds = new Set(goalGrps.map(g => g.Group_ID));

  const stdCatCount = db.group_category.filter(gc => stdGrpIds.has(gc.Group_ID) && db.categories.some(c => c.Category_ID === gc.Category_ID)).length;
  const goalCatCount = db.group_category.filter(gc => goalGrpIds.has(gc.Group_ID) && db.categories.some(c => c.Category_ID === gc.Category_ID)).length;

  const stdCountEl = document.getElementById('count-canvas-std');
  if (stdCountEl) stdCountEl.textContent = `(${stdGrps.length} grp${stdGrps.length === 1 ? '' : 's'} · ${stdCatCount} cat${stdCatCount === 1 ? '' : 's'})`;

  const goalCountEl = document.getElementById('count-canvas-goals');
  if (goalCountEl) goalCountEl.textContent = `(${goalGrps.length} grp${goalGrps.length === 1 ? '' : 's'} · ${goalCatCount} cat${goalCatCount === 1 ? '' : 's'})`;

  const qStdEl = document.getElementById('canvasQuickStdCount');
  const qGoalEl = document.getElementById('canvasQuickGoalCount');
  if (qStdEl) qStdEl.textContent = `(${stdGrps.length})`;
  if (qGoalEl) qGoalEl.textContent = `(${goalGrps.length})`;

  document.getElementById('budgetSetupTableBody').innerHTML = renderUnifiedCanvasRows(false);
  document.getElementById('goalsSetupTableBody').innerHTML = renderUnifiedCanvasRows(true);
}

function renderUnifiedCanvasRows(isGoalSection) {
  const targetGroups = db.groups
    .filter(g => (g.Goal === 'Yes') === isGoalSection && (isGoalSection || showNonBudgetedCanvas || g.Budget !== 'No'))
    .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));

  if (targetGroups.length === 0) {
    const emptyMsg = isGoalSection
      ? 'No Goal Groups configured yet. Click "+ New Goal Group" to create a Goal container, or "+ Add/Set Goal Target" to set targets.'
      : 'No Standard Budget Groups configured yet. Click "+ New Group" or "+ Add/Set Budget Target" to begin.';
    return `<tr><td colspan="7" class="py-6 text-center text-slate-400 italic">${emptyMsg}</td></tr>`;
  }

  return targetGroups.map(g => {
    const grpIdx = db.groups.findIndex(x => x.Group_ID === g.Group_ID);
    const grpHist = getBudgetRuleHistory(g.Group_ID);
    const activeGrpRule = getEffectiveBudgetRule(g.Group_ID, appState.selectedMonth) || (grpHist.length ? db.budgets[grpHist[grpHist.length - 1].origIdx] : null);
    const grpBgIdx = activeGrpRule ? db.budgets.indexOf(activeGrpRule) : -1;
    const grpBg = grpBgIdx >= 0 ? db.budgets[grpBgIdx] : null;
    const grpHistBadge = grpHist.length > 1
      ? `<button onclick="openBudgetModal(${grpBgIdx}, ${isGoalSection})" class="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 text-[9px] font-bold hover:bg-indigo-200" title="View all ${grpHist.length} effective-dated rules">🕒 ${grpHist.length} rules</button>`
      : '';

    const groupGc = db.group_category
      .filter(gc => {
        if (gc.Group_ID !== g.Group_ID) return false;
        const cObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
        if (!cObj) return false;
        if (!isGoalSection && !showNonBudgetedCanvas && cObj.Budget === 'No') return false;
        return true;
      })
      .sort((a, b) => {
        const catA = db.categories.find(c => c.Category_ID === a.Category_ID)?.Name || '';
        const catB = db.categories.find(c => c.Category_ID === b.Category_ID)?.Name || '';
        if (canvasSortMode === 'rule_first') {
          const histA = getBudgetRuleHistory(a.Category_ID);
          const ruleA = getEffectiveBudgetRule(a.Category_ID, appState.selectedMonth) || (histA.length ? db.budgets[histA[histA.length - 1].origIdx] : null);
          const histB = getBudgetRuleHistory(b.Category_ID);
          const ruleB = getEffectiveBudgetRule(b.Category_ID, appState.selectedMonth) || (histB.length ? db.budgets[histB[histB.length - 1].origIdx] : null);
          const hasA = ruleA ? 1 : 0;
          const hasB = ruleB ? 1 : 0;
          if (hasA !== hasB) return hasA - hasB; // No Rule (0) first!
          if (hasA === 1) {
            const rtA = formatRuleTypeLabel(ruleA.Rule_Type || ruleA.Type || 'Each Month').toLowerCase();
            const rtB = formatRuleTypeLabel(ruleB.Rule_Type || ruleB.Type || 'Each Month').toLowerCase();
            const rtCmp = rtA.localeCompare(rtB);
            if (rtCmp !== 0) return rtCmp;
          }
        }
        return catA.toLowerCase().localeCompare(catB.toLowerCase());
      });

    let sumChildBaseAmounts = 0;
    const childRowsHtml = groupGc.map(gc => {
      const catObj = db.categories.find(c => c.Category_ID === gc.Category_ID);
      if (!catObj) return '';
      const catHist = getBudgetRuleHistory(catObj.Category_ID);
      const activeCatRule = getEffectiveBudgetRule(catObj.Category_ID, appState.selectedMonth) || (catHist.length ? db.budgets[catHist[catHist.length - 1].origIdx] : null);
      const catBgIdx = activeCatRule ? db.budgets.indexOf(activeCatRule) : -1;
      const catBg = catBgIdx >= 0 ? db.budgets[catBgIdx] : null;
      const catHistBadge = catHist.length > 1
        ? `<button onclick="openBudgetModal(${catBgIdx}, ${isGoalSection})" class="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[9px] font-bold hover:bg-indigo-100" title="View all ${catHist.length} effective-dated rules">🕒 ${catHist.length} rules</button>`
        : '';

      const cActiveRules = getEffectiveBudgetRules(catObj.Category_ID, appState.selectedMonth);
      const cIsTotal = isTotalTargetRule(catBg);
      const cIsPct = isPctIncomeRule(catBg);
      const cAmt = catBg ? (Number(catBg.Amount) || 0) : 0;
      const cCalcCurMo = cIsPct ? getEffectiveMonthlyTarget(catObj.Category_ID, appState.selectedMonth) : cAmt;
      sumChildBaseAmounts += cCalcCurMo;

      const cPctExtraCount = cIsPct ? Math.max(0, cActiveRules.filter(isPctIncomeRule).length - 1) : 0;
      const cRule = catBg
        ? (cIsTotal
            ? '<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-bold text-[10px]">Total Target</span>'
            : (cIsPct
                ? `<span class="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px]">${cAmt}% of ${getPctIncomeSourceLabel(catBg)}${cPctExtraCount > 0 ? ` +${cPctExtraCount} more` : ''}</span>`
                : formatRuleTypeLabel(catBg.Rule_Type || catBg.Type || 'Each Month')))
        : '<span class="text-slate-300 italic">No Rule</span>';
      const cAmtDisplayHtml = cIsPct
        ? `${cPctExtraCount > 0 ? `${cActiveRules.length} sources` : `${cAmt}%`}<span class="block text-[9px] text-indigo-600 font-normal">(${fmtCurrency(cCalcCurMo)}/mo)</span>`
        : fmtCurrency(cAmt);
      const cPrio = catBg && catBg.Priority_Type ? catBg.Priority_Type : '-';
      const cImpact = catObj.Impact || g.Impact || 'personal';
      const cImpBadge = cImpact === 'business' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600';
      const cStartEnd = catBg
        ? (cIsTotal
            ? `${catBg.Start_Month || '<span class="text-slate-400 italic">All-time</span>'} &rarr; <span class="text-emerald-700 italic">Open-ended</span>`
            : `${catBg.Start_Month || appState.selectedMonth} &rarr; ${catBg.Target_Month ? catBg.Target_Month : '<span class="text-slate-300 italic">Continuous</span>'}`)
        : '-';

      const accId = (catBg && catBg.Linked_Account) || '';
      const accObj = accId ? db.accounts.find(a => a.Account_ID === accId) : null;
      const accBadge = accObj ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 font-semibold text-[10px] mr-1.5">${accObj.Name}</span>` : '';
      const cNotes = (catBg && catBg.Notes) ? catBg.Notes : '';

      const escapedCatName = (catObj.Name || '').replace(/'/g, "\\'");
      const editBtnHtml = catBgIdx >= 0
        ? `<button onclick="openDrillDown('Category', '${catObj.Category_ID}', '${escapedCatName}')" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs" title="View 12-Month history before editing target">✎ Edit Target</button>`
        : `<button onclick="openDrillDown('Category', '${catObj.Category_ID}', '${escapedCatName}')" class="text-emerald-600 hover:text-emerald-800 font-bold text-xs" title="View 12-Month history before setting target">+ Set Target</button>`;

      return `
            <tr class="${isGoalSection ? 'bg-emerald-50/10 hover:bg-emerald-50/40' : 'hover:bg-slate-50'}">
              <td class="py-2.5 pl-8 pr-3 font-medium text-slate-700">
                ↳ ${catObj.Name} <span class="text-[10px] font-mono-num text-slate-400 ml-1">(${catObj.Category_ID})</span>${(() => {
                    if (isGoalSection || getGroupClass(g) === 'Transfer' || catObj.Budget === 'No' || typeof getScheduledBillsSumForCategory !== 'function') return '';
                    const billSum = getScheduledBillsSumForCategory(catObj.Category_ID, appState.selectedMonth);
                    const moTarget = getEffectiveMonthlyTarget(catObj.Category_ID, appState.selectedMonth);
                    if (billSum > moTarget + 0.01 && billSum > 0) {
                        return ` <button type="button" onclick="openDrillDown('Category', '${catObj.Category_ID}', '${escapedCatName}')" class="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 hover:bg-amber-200 text-amber-900 border border-amber-300 text-[9px] font-bold transition" title="Scheduled recurring bills (${fmtCurrency(billSum)}) exceed this month's target (${fmtCurrency(moTarget)}). Click to adjust target.">⚠ Bills ${fmtCurrency(billSum)} &gt; Target</button>`;
                    }
                    return '';
                })()}
              </td>
              <td class="py-2.5">
                <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${cImpBadge}">${cImpact}</span>
                ${cPrio !== '-' ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 text-[10px] font-bold">${cPrio}</span>` : ''}
              </td>
              <td class="py-2.5 text-slate-600 font-medium">${cRule}${catHistBadge}</td>
              <td class="py-2.5 text-right font-mono-num font-semibold ${cAmt > 0 ? 'text-slate-900' : 'text-slate-400'}">${cAmtDisplayHtml}</td>
              <td class="py-2.5 text-center text-xs text-slate-500 font-mono-num">${cStartEnd}</td>
              <td class="py-2.5 text-slate-500 text-[11px]">${accBadge}${cNotes}</td>
              <td class="py-2.5 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell ${isGoalSection ? 'bg-emerald-50/90' : 'bg-white'}">${editBtnHtml}</td>
            </tr>
          `;
    }).join('');

    // Parent (Group or Goal) Header Row
    const gIsTotal = isTotalTargetRule(grpBg);
    const gIsPct = isPctIncomeRule(grpBg);
    const gAmt = grpBg ? (Number(grpBg.Amount) || 0) : 0;
    const gCalcCurMo = gIsPct ? getMonthlyTargetCalculation(grpBg, appState.selectedMonth) : gAmt;
    const effectiveDisplayAmt = gAmt > 0 ? gCalcCurMo : sumChildBaseAmounts;
    const amtSubLabel = gIsTotal
      ? '<span class="block text-[9px] text-emerald-700 font-normal">(Total balance • $0/mo)</span>'
      : (gIsPct
          ? `<span class="block text-[9px] text-indigo-700 font-normal">(${gAmt}% this mo)</span>`
          : ((gAmt === 0 && sumChildBaseAmounts > 0) ? '<span class="block text-[9px] text-slate-400 font-normal">(Sum of children)</span>' : ''));
    const gRule = grpBg
      ? (gIsTotal
          ? '<span class="px-2 py-0.5 rounded bg-emerald-200/80 text-emerald-950 font-bold text-[10px]">Total Target</span>'
          : (gIsPct
              ? `<span class="px-2 py-0.5 rounded bg-indigo-100 text-indigo-800 font-bold text-[10px]">${gAmt}% of ${getPctIncomeSourceLabel(grpBg)}</span>`
              : formatRuleTypeLabel(grpBg.Rule_Type || grpBg.Type || 'Each Month')))
      : `<span class="text-slate-400 font-normal">${g.Type || 'Group Container'}</span>`;
    const gPrio = grpBg && grpBg.Priority_Type ? grpBg.Priority_Type : '';
    const gImpact = g.Impact || 'personal';
    const gImpBadge = gImpact === 'business' ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-slate-200 text-slate-700';
    const gClass = getGroupClass(g);
    const gClassBadge = (!isGoalSection && gClass !== 'Expense') ? ` <span class="ml-1">${getClassBadgeHtml(gClass)}</span>` : '';
    const gInflowBadge = isGoalSection ? getGoalModeBadgeHtml(g) : gClassBadge;
    const gStartEnd = grpBg
      ? (gIsTotal
          ? `${grpBg.Start_Month || '<span class="text-slate-400 italic">All-time</span>'} &rarr; <span class="text-emerald-700 italic">Open-ended</span>`
          : `${grpBg.Start_Month || appState.selectedMonth} &rarr; ${grpBg.Target_Month ? grpBg.Target_Month : '<span class="text-slate-400 italic">Continuous</span>'}`)
      : '-';

    const gAccId = (grpBg && grpBg.Linked_Account) || g.Linked_Account || '';
    const gAccObj = gAccId ? db.accounts.find(a => a.Account_ID === gAccId) : null;
    const gAccBadge = gAccObj ? `<span class="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 font-semibold text-[10px] mr-1.5">${gAccObj.Name}</span>` : '';
    const gNotes = (grpBg && grpBg.Notes) || g.Description || '';

    const headerBgClass = isGoalSection
      ? 'bg-emerald-100/70 font-bold text-emerald-950 border-t-2 border-emerald-300'
      : 'bg-slate-100 font-bold text-slate-900 border-t-2 border-slate-300';
    const parentIcon = isGoalSection ? '🎯 GOAL:' : '📁 GROUP:';

    const escapedGrpName = (g.Name || '').replace(/'/g, "\\'");
    const parentDrillTitle = `${isGoalSection ? '🎯 GOAL: ' : 'GROUP: '}${escapedGrpName}`;
    const parentActionsHtml = grpBgIdx >= 0
      ? `<button onclick="openDrillDown('Group', '${g.Group_ID}', '${parentDrillTitle}')" class="${isGoalSection ? 'text-emerald-800 hover:text-emerald-950' : 'text-indigo-700 hover:text-indigo-900'} font-bold text-xs mr-2" title="View 12-Month history before editing target">✎ Edit Target</button>
             <button onclick="openGroupModal(${grpIdx})" class="text-slate-600 hover:text-slate-900 font-semibold text-[11px]" title="Edit Group Properties">⚙ Props</button>`
      : `<button onclick="openDrillDown('Group', '${g.Group_ID}', '${parentDrillTitle}')" class="${isGoalSection ? 'text-emerald-700 hover:text-emerald-950' : 'text-indigo-600 hover:text-indigo-800'} font-bold text-xs mr-2" title="View 12-Month history before setting target">+ Set Group Target</button>
             <button onclick="openGroupModal(${grpIdx})" class="text-slate-600 hover:text-slate-900 font-semibold text-[11px]">⚙ Props</button>`;

    const parentHeaderHtml = `
          <tr class="${headerBgClass}">
            <td class="py-3 pl-4 pr-3 text-xs">
              <span>${parentIcon} ${g.Name}</span>${gInflowBadge}${getCustodialBadgeHtml(g)}
              <span class="text-[10px] font-mono-num text-slate-400 font-normal ml-1">(${g.Group_ID})</span>
            </td>
            <td class="py-3">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${gImpBadge}">${gImpact}</span>
              ${gPrio ? `<span class="ml-1 px-1.5 py-0.5 rounded bg-white/80 text-slate-800 border border-slate-300 text-[10px] font-bold">${gPrio}</span>` : ''}
            </td>
            <td class="py-3 text-slate-700 font-semibold">${gRule}${grpHistBadge}</td>
            <td class="py-3 text-right font-mono-num font-bold">${fmtCurrency(effectiveDisplayAmt)}${amtSubLabel}</td>
            <td class="py-3 text-center text-xs text-slate-600 font-mono-num font-normal">${gStartEnd}</td>
            <td class="py-3 text-slate-600 text-[11px] font-normal">${gAccBadge}${gNotes}</td>
            <td class="py-3 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell ${isGoalSection ? 'bg-emerald-100/95' : 'bg-slate-100'}">${parentActionsHtml}</td>
          </tr>
        `;

    return parentHeaderHtml + childRowsHtml;
  }).join('');
}

// --- GROUPS & CATEGORIES TAB SORTING ---
let structureSortState = {
    stdGroupDir: 'asc',
    goalGroupDir: 'asc',
    catPrimary: 'Name', // 'Name' or 'Group'
    catDir: 'asc'
};

function toggleStructureSort(target) {
    if (target === 'group') {
        structureSortState.stdGroupDir = structureSortState.stdGroupDir === 'asc' ? 'desc' : 'asc';
    } else if (target === 'goalGroup') {
        structureSortState.goalGroupDir = structureSortState.goalGroupDir === 'asc' ? 'desc' : 'asc';
    } else if (target === 'catName') {
        if (structureSortState.catPrimary === 'Name') {
            structureSortState.catDir = structureSortState.catDir === 'asc' ? 'desc' : 'asc';
        } else {
            structureSortState.catPrimary = 'Name';
            structureSortState.catDir = 'asc';
        }
    } else if (target === 'catGroup') {
        if (structureSortState.catPrimary === 'Group') {
            structureSortState.catDir = structureSortState.catDir === 'asc' ? 'desc' : 'asc';
        } else {
            structureSortState.catPrimary = 'Group';
            structureSortState.catDir = 'asc';
        }
    }
    renderStructure();
}

function renderStructure() {
    const allGroupsWithIdx = db.groups.map((g, origIdx) => ({ ...g, origIdx }));

    // 1. Standard Budget Groups (Goal !== 'Yes')
    const stdGroups = allGroupsWithIdx
        .filter(g => g.Goal !== 'Yes')
        .sort((a, b) => {
            const cmp = (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
            return structureSortState.stdGroupDir === 'asc' ? cmp : -cmp;
        });

    const stdCountEl = document.getElementById('count-struct-std-groups');
    if (stdCountEl) stdCountEl.textContent = `(${stdGroups.length})`;

    const stdIcon = document.getElementById('structSort-group');
    if (stdIcon) stdIcon.textContent = structureSortState.stdGroupDir === 'asc' ? '▲' : '▼';

    const stdBody = document.getElementById('stdGroupsTableBody');
    if (stdBody) {
        stdBody.innerHTML = stdGroups.map(g => {
            const imp = g.Impact || 'personal';
            const impBadge = imp === 'business' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600';
            const grpClass = getGroupClass(g);
            return `
                <tr class="hover:bg-slate-50">
                    <td class="py-2.5 pl-3 font-semibold text-slate-800">${g.Name}${getCustodialBadgeHtml(g)}</td>
                    <td class="py-2.5">${getClassBadgeHtml(grpClass)}</td>
                    <td class="py-2.5 text-slate-500">${g.Type || '-'}</td>
                    <td class="py-2.5"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${impBadge}">${imp}</span></td>
                    <td class="py-2.5 text-slate-500">${g.Budget || 'Yes'}</td>
                    <td class="py-2.5 pr-3 text-right whitespace-nowrap">
                        <button onclick="openGroupModal(${g.origIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold" title="Edit">✎ Edit</button>
                    </td>
                </tr>`;
        }).join('') || `<tr><td colspan="6" class="py-4 text-center text-slate-400 italic">No standard groups found.</td></tr>`;
    }

    // 2. Goal Groups (Goal === 'Yes')
    const goalGroups = allGroupsWithIdx
        .filter(g => g.Goal === 'Yes')
        .sort((a, b) => {
            const cmp = (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
            return structureSortState.goalGroupDir === 'asc' ? cmp : -cmp;
        });

    const goalCountEl = document.getElementById('count-struct-goal-groups');
    if (goalCountEl) goalCountEl.textContent = `(${goalGroups.length})`;

    const goalIcon = document.getElementById('structSort-goalGroup');
    if (goalIcon) goalIcon.textContent = structureSortState.goalGroupDir === 'asc' ? '▲' : '▼';

    const goalBody = document.getElementById('goalGroupsTableBody');
    if (goalBody) {
        goalBody.innerHTML = goalGroups.map(g => {
            const imp = g.Impact || 'personal';
            const impBadge = imp === 'business' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600';
            const gMode = getGroupGoalMode(g);
            const gModeBadgeClass = gMode === 'save_up'
                ? 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                : (gMode === 'repayment' ? 'bg-indigo-100 text-indigo-800 border border-indigo-200' : 'bg-slate-100 text-slate-600');
            return `
                <tr class="hover:bg-emerald-50/50 bg-emerald-50/20">
                    <td class="py-2.5 pl-3 font-semibold text-emerald-950">🎯 ${g.Name}${getCustodialBadgeHtml(g)}</td>
                    <td class="py-2.5"><span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${gModeBadgeClass}">${formatGoalModeLabel(gMode)}</span></td>
                    <td class="py-2.5 text-slate-500">${g.Type || '-'}</td>
                    <td class="py-2.5"><span class="px-2 py-0.5 rounded text-[10px] font-bold ${impBadge}">${imp}</span></td>
                    <td class="py-2.5 text-slate-500">${g.Budget || 'Yes'}</td>
                    <td class="py-2.5 pr-3 text-right whitespace-nowrap">
                        <button onclick="openGroupModal(${g.origIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold" title="Edit">✎ Edit</button>
                    </td>
                </tr>`;
        }).join('') || `<tr><td colspan="6" class="py-4 text-center text-slate-400 italic">No goal groups found.</td></tr>`;
    }

    // 3. Categories & Mapping (Sort by Category Name OR by Parent Group -> Category Name alphabetical)
    const catNameIcon = document.getElementById('structSort-catName');
    const catGrpIcon = document.getElementById('structSort-catGroup');
    if (catNameIcon && catGrpIcon) {
        if (structureSortState.catPrimary === 'Name') {
            catNameIcon.textContent = structureSortState.catDir === 'asc' ? '▲' : '▼';
            catNameIcon.classList.add('sort-active');
            catGrpIcon.textContent = '⇕';
            catGrpIcon.classList.remove('sort-active');
        } else {
            catGrpIcon.textContent = structureSortState.catDir === 'asc' ? '▲' : '▼';
            catGrpIcon.classList.add('sort-active');
            catNameIcon.textContent = '⇕';
            catNameIcon.classList.remove('sort-active');
        }
    }

    const catCountEl = document.getElementById('count-struct-categories');
    if (catCountEl) catCountEl.textContent = `(${db.categories.length})`;

    const enrichedCategories = db.categories.map((c, origIdx) => {
        const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
        const grp = gc ? db.groups.find(x => x.Group_ID === gc.Group_ID) : null;
        return {
            ...c,
            origIdx,
            grpNameClean: grp ? (grp.Name || '').toLowerCase() : 'zzzz_unlinked',
            isGoalGrp: Boolean(grp && grp.Goal === 'Yes'),
            grpDisplay: grp ? `${grp.Goal === 'Yes' ? '🎯 ' : ''}${grp.Name}` : '<span class="text-rose-500 text-[10px] font-bold">⚠ UNLINKED</span>'
        };
    });

    enrichedCategories.sort((a, b) => {
        const dir = structureSortState.catDir === 'asc' ? 1 : -1;
        if (structureSortState.catPrimary === 'Group') {
            // Primary sort: Parent Group (asc or desc), Secondary sort: Category Name (always alphabetical A-Z)
            const grpCmp = a.grpNameClean.localeCompare(b.grpNameClean);
            if (grpCmp !== 0) return grpCmp * dir;
            return (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
        } else {
            // Primary sort: Category Name (asc or desc)
            return (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()) * dir;
        }
    });

    document.getElementById('categoriesTableBody').innerHTML = enrichedCategories.map((c) => {
        const imp = c.Impact || 'personal';
        const impBadge = imp === 'business' ? 'bg-amber-100 text-amber-800' : 'bg-slate-100 text-slate-600';
        return `
            <tr class="hover:bg-slate-50">
                <td class="py-2.5 pl-3 font-semibold text-slate-800">${c.Name}</td>
                <td class="py-2.5 text-slate-600 font-medium">${c.grpDisplay}</td>
                <td class="py-2.5">
                  <span class="text-slate-500 text-[11px] mr-1">${c.Type || 'Flexible'}</span>
                  <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${impBadge}">${imp}</span>
                </td>
                <td class="py-2.5 pr-3 text-right whitespace-nowrap">
                    <button onclick="openCategoryModal(${c.origIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold" title="Edit">✎ Edit</button>
                </td>
            </tr>`;
    }).join('');
}

function openClassGuideModal(focusSection = '') {
    const m = document.getElementById('classGuideModal');
    if (!m) return;
    m.classList.remove('hidden');
    m.classList.add('flex');
    if (focusSection === 'goals') {
        const gSec = document.getElementById('classGuideGoalsSection');
        if (gSec) setTimeout(() => gSec.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
}
function closeClassGuideModal() {
    document.getElementById('classGuideModal').classList.add('hidden');
    document.getElementById('classGuideModal').classList.remove('flex');
}

// --- STRUCTURE CRUD LOGIC ---
let editingGroupIdx = -1;
function updateGroupGoalModeHelp() {
    const mode = document.getElementById('newGrpGoalMode')?.value || 'cap';
    const helpEl = document.getElementById('grpGoalModeHelp');
    if (!helpEl) return;
    if (mode === 'save_up') {
        helpEl.textContent = 'Tracks positive savings contributions without distorting Income or Taxes. Meeting or exceeding target shows green.';
    } else if (mode === 'repayment') {
        helpEl.textContent = 'Treats negative/inflow transactions (such as loan pay-backs or collected rent) as positive forward progress toward your target.';
    } else {
        helpEl.textContent = 'Tracks positive project outlays against a budget cap; staying under budget shows green.';
    }
}

function toggleGroupGoalOptions() {
    const cls = document.getElementById('newGrpClass')?.value || 'Expense';
    const goalSel = document.getElementById('newGrpGoal');
    const hintEl = document.getElementById('grpClassHint');
    const wrap = document.getElementById('grpGoalModeWrapper');

    if (cls !== 'Expense') {
        if (goalSel) {
            goalSel.value = 'No';
            goalSel.disabled = true;
            goalSel.classList.add('opacity-50', 'cursor-not-allowed');
        }
        if (hintEl) {
            hintEl.textContent = cls === 'Income'
                ? 'Income groups reverse variance (Actual − Target), unlock optional Tax Withheld ($), and can track revenue targets directly without Goal = Yes.'
                : 'Transfer groups stay neutral (— variance) and are excluded from Operating expenses and Income.';
        }
    } else {
        if (goalSel) {
            goalSel.disabled = false;
            goalSel.classList.remove('opacity-50', 'cursor-not-allowed');
        }
        if (hintEl) {
            hintEl.textContent = 'Expense groups feed Operating KPIs (or Goals Summary when Goal = Yes). For savings goals, pick Goal = Yes → Save-Up.';
        }
    }

    const isGoal = cls === 'Expense' && goalSel && goalSel.value === 'Yes';
    if (wrap) wrap.classList.toggle('hidden', !isGoal);
    updateGroupGoalModeHelp();
}

function openGroupModal(idx, defaultGoalFlag = 'No') {
    editingGroupIdx = idx;
    document.getElementById('groupModalTitle').textContent = idx >= 0 ? 'Edit Group / Goal Container' : (defaultGoalFlag === 'Yes' ? 'Add New Goal Group' : 'Add New Budget Group');
    if(idx >= 0) {
        const g = db.groups[idx];
        document.getElementById('newGrpName').value = g.Name;
        document.getElementById('newGrpClass').value = getGroupClass(g);
        document.getElementById('newGrpType').value = g.Type || 'Flexible';
        document.getElementById('newGrpImpact').value = g.Impact || 'personal';
        document.getElementById('newGrpBudget').value = g.Budget || 'Yes';
        document.getElementById('newGrpGoal').value = g.Goal === 'Yes' ? 'Yes' : 'No';
        document.getElementById('newGrpGoalMode').value = getGroupGoalMode(g) || 'cap';
        const custEl = document.getElementById('newGrpCustodial');
        if (custEl) custEl.checked = Boolean(g.isCustodial);
    } else {
        document.getElementById('newGrpName').value = '';
        document.getElementById('newGrpClass').value = 'Expense';
        document.getElementById('newGrpType').value = 'Flexible';
        document.getElementById('newGrpImpact').value = 'personal';
        document.getElementById('newGrpBudget').value = 'Yes';
        document.getElementById('newGrpGoal').value = defaultGoalFlag === 'Yes' ? 'Yes' : 'No';
        document.getElementById('newGrpGoalMode').value = 'cap';
        const custEl = document.getElementById('newGrpCustodial');
        if (custEl) custEl.checked = false;
    }
    const delBtn = document.getElementById('deleteGroupModalBtn');
    if (delBtn) delBtn.classList.toggle('hidden', idx < 0);
    toggleGroupGoalOptions();
    document.getElementById('groupModal').classList.remove('hidden'); document.getElementById('groupModal').classList.add('flex');
}
function closeGroupModal() { document.getElementById('groupModal').classList.add('hidden'); document.getElementById('groupModal').classList.remove('flex'); }
function saveGroup() {
    const name = document.getElementById('newGrpName').value.trim();
    const grpClass = document.getElementById('newGrpClass').value || 'Expense';
    const type = document.getElementById('newGrpType').value;
    const impact = document.getElementById('newGrpImpact').value;
    const budget = document.getElementById('newGrpBudget').value;
    const isGoal = grpClass === 'Expense' ? document.getElementById('newGrpGoal').value : 'No';
    const goalMode = isGoal === 'Yes' ? (document.getElementById('newGrpGoalMode').value || 'cap') : '';
    const isInflow = goalMode === 'repayment';
    const isCustodial = Boolean(document.getElementById('newGrpCustodial')?.checked);
    if(!name) return alert('Enter a group name');
    pushUndoSnapshot(editingGroupIdx >= 0 ? `Updated group "${name}"` : `Added group "${name}"`);
    
    if(editingGroupIdx >= 0) {
        db.groups[editingGroupIdx].Name = name;
        db.groups[editingGroupIdx].Class = grpClass;
        db.groups[editingGroupIdx].Type = type;
        db.groups[editingGroupIdx].Impact = impact;
        db.groups[editingGroupIdx].Budget = budget;
        db.groups[editingGroupIdx].Goal = isGoal;
        db.groups[editingGroupIdx].Goal_Mode = goalMode;
        db.groups[editingGroupIdx].isInflow = isInflow;
        db.groups[editingGroupIdx].isCustodial = isCustodial;
        const gId = db.groups[editingGroupIdx].Group_ID;
        db.group_category.forEach(gc => {
            if(gc.Group_ID === gId) {
                const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
                if(c) gc.Display_Label = `${name}::${c.Name}`;
            }
        });
    } else {
        db.groups.push({ Group_ID: 'G_' + Math.random().toString(36).substr(2,6).toUpperCase(), Name: name, Class: grpClass, Type: type, Impact: impact, Budget: budget, Goal: isGoal, Goal_Mode: goalMode, isInflow: isInflow, isCustodial: isCustodial });
    }
    saveDataToLocal(); populateDropdowns(); renderAll(); closeGroupModal();
}
function deleteGroup(idx, fromModal = false) {
    const grp = db.groups[idx];
    if (!grp) return;
    const gId = grp.Group_ID;
    const linkedLinks = db.group_category.filter(gc => gc.Group_ID === gId);
    const linkedBudgets = db.budgets.filter(b => b.Target_Ref_ID === gId);
    const linkedTxnCount = db.transactions.filter(t => t.Group_ID === gId).length;

    if (linkedLinks.length > 0 || linkedTxnCount > 0) {
        const parts = [];
        if (linkedLinks.length > 0) parts.push(`${linkedLinks.length} linked categor${linkedLinks.length === 1 ? 'y' : 'ies'}`);
        if (linkedTxnCount > 0) parts.push(`${linkedTxnCount} transaction${linkedTxnCount === 1 ? '' : 's'}`);
        const ok = confirm(
            `Delete group "${grp.Name}"?

` +
            `This group currently has ${parts.join(' and ')}. Any linked categories will become unlinked.

` +
            `(You can still undo or restore the full group bundle from Admin & Backup → Recently Deleted.)`
        );
        if (!ok) return;
    }

    pushUndoSnapshot(`Deleted group "${grp.Name}"`);
    pushRecentlyDeleted(
        'group',
        `${grp.Goal === 'Yes' ? '🎯 ' : ''}${grp.Name}`,
        `ID: ${gId} • ${grp.Impact || 'personal'} • ${linkedLinks.length} link(s), ${linkedBudgets.length} budget rule(s)`,
        { group: grp, group_category: linkedLinks, budgets: linkedBudgets }
    );
    db.groups.splice(idx, 1);
    db.group_category = db.group_category.filter(gc => gc.Group_ID !== gId);
    db.budgets = db.budgets.filter(b => b.Target_Ref_ID !== gId);
    if (fromModal) closeGroupModal();
    saveDataToLocal(); populateDropdowns(); renderAll();
}

let editingCatIdx = -1;
function openCategoryModal(idx) {
    editingCatIdx = idx;
    document.getElementById('categoryModalTitle').textContent = idx >= 0 ? 'Edit Category' : 'Add Category';
    
   const sortedModalGroups = [...db.groups].sort((a, b) => {
        const aGoal = a.Goal === 'Yes' ? 1 : 0;
        const bGoal = b.Goal === 'Yes' ? 1 : 0;
        if (aGoal !== bGoal) return aGoal - bGoal;
        return (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
    });
    const catModalEl = document.getElementById('categoryModal');
    catModalEl.classList.remove('hidden'); catModalEl.classList.add('flex');

    let grpOpts = '<option value="" disabled>Select Parent Group or Goal...</option>';
    sortedModalGroups.forEach(g => grpOpts += `<option value="${g.Group_ID}">${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name} (${g.Impact || 'personal'})</option>`);
    document.getElementById('newCatGroup').innerHTML = grpOpts;

    if(idx >= 0) {
        const c = db.categories[idx];
        document.getElementById('newCatName').value = c.Name;
        const gc = db.group_category.find(x => x.Category_ID === c.Category_ID);
        setSelectValueSafe('newCatGroup', gc ? gc.Group_ID : '');
        document.getElementById('newCatType').value = c.Type || 'Flexible';
        document.getElementById('newCatImpact').value = c.Impact || 'personal';
        document.getElementById('newCatBudget').value = c.Budget || 'Yes';
    } else {
        document.getElementById('newCatName').value = '';
        document.getElementById('newCatGroup').value = '';
        document.getElementById('newCatType').value = 'Flexible';
        document.getElementById('newCatImpact').value = 'personal';
        document.getElementById('newCatBudget').value = 'Yes';
    }
    const modeSel = document.getElementById('newCatDefaultWithholdingMode');
    const valIn = document.getElementById('newCatDefaultWithholdingValue');
    const bfMo = document.getElementById('catWithholdingBackfillMonth');
    const taxExemptChk = document.getElementById('newCatTaxExempt');
    if (idx >= 0) {
        const c = db.categories[idx];
        const m = (c.defaultWithholdingMode === 'fixed' || c.defaultWithholdingMode === 'percent') ? c.defaultWithholdingMode : 'none';
        if (modeSel) modeSel.value = m;
        if (valIn) valIn.value = (m !== 'none' && Number(c.defaultWithholdingValue) > 0) ? c.defaultWithholdingValue : '';
        if (taxExemptChk) taxExemptChk.checked = Boolean(c.taxExempt);
    } else {
        if (modeSel) modeSel.value = 'none';
        if (valIn) valIn.value = '';
        if (taxExemptChk) taxExemptChk.checked = false;
    }
    if (bfMo) bfMo.value = appState.selectedMonth;
    toggleCategoryDefaultWithholdingUI();

    const delBtn = document.getElementById('deleteCatModalBtn');
    if (delBtn) delBtn.classList.toggle('hidden', idx < 0);
    document.getElementById('categoryModal').classList.remove('hidden'); document.getElementById('categoryModal').classList.add('flex');
}

function toggleCategoryDefaultWithholdingUI() {
    const grpId = document.getElementById('newCatGroup')?.value || '';
    const isInc = isIncomeGroupId(grpId);
    const box = document.getElementById('catDefaultWithholdingBox');
    if (box) box.classList.toggle('hidden', !isInc);
    updateCategoryDefaultWithholdingInputs();
}

function updateCategoryDefaultWithholdingInputs() {
    const grpId = document.getElementById('newCatGroup')?.value || '';
    const isInc = isIncomeGroupId(grpId);
    const mode = document.getElementById('newCatDefaultWithholdingMode')?.value || 'none';
    const valIn = document.getElementById('newCatDefaultWithholdingValue');
    const hintEl = document.getElementById('catDefaultWithholdingHint');
    const bfRow = document.getElementById('catWithholdingBackfillRow');

    if (valIn) {
        const isDisabled = mode === 'none';
        valIn.disabled = isDisabled;
        valIn.classList.toggle('bg-slate-100', isDisabled);
        valIn.classList.toggle('opacity-60', isDisabled);
        valIn.classList.toggle('cursor-not-allowed', isDisabled);
        valIn.classList.toggle('bg-white', !isDisabled);
        if (mode === 'fixed') {
            valIn.placeholder = 'Amount ($)...';
            valIn.max = '';
        } else if (mode === 'percent') {
            valIn.placeholder = 'Rate (0-100%)...';
            valIn.max = '100';
        } else {
            valIn.value = '';
            valIn.placeholder = '0.00';
            valIn.max = '';
        }
    }
    if (hintEl) {
        if (mode === 'fixed') {
            hintEl.textContent = 'Pre-fills this fixed dollar amount into Tax Withheld ($) on new transactions & imports.';
        } else if (mode === 'percent') {
            hintEl.textContent = 'Pre-fills round(Amount × Rate%, 2) into Tax Withheld ($) on new transactions & imports.';
        } else {
            hintEl.textContent = 'Use Path B when the payer does not withhold taxes — set up a % of Income (Estimated Tax Reserve) rule in Budget Canvas & Goals instead.';
        }
    }
    if (bfRow) {
        bfRow.classList.toggle('hidden', !(isInc && editingCatIdx >= 0 && mode !== 'none'));
    }
}

function applyCategoryWithholdingBackfill() {
    if (editingCatIdx < 0 || !db.categories[editingCatIdx]) return;
    const cat = db.categories[editingCatIdx];
    const mode = document.getElementById('newCatDefaultWithholdingMode')?.value || 'none';
    const rawVal = parseFloat(document.getElementById('newCatDefaultWithholdingValue')?.value);
    const fromMonth = (document.getElementById('catWithholdingBackfillMonth')?.value || '').trim();

    if (mode === 'none') return alert('Select Path A - Fixed $ or Path A - Estimated % before running backfill.');
    if (isNaN(rawVal) || rawVal < 0) return alert('Enter a valid non-negative default withholding value.');
    if (mode === 'percent' && rawVal > 100) return alert('Estimated % must be between 0 and 100.');
    if (!/^\d{4}-\d{2}$/.test(fromMonth)) return alert('Please select a valid starting month (YYYY-MM).');

    const cutoffDate = `${fromMonth}-01`;
    const matching = db.transactions.filter(t => {
        if (t.Category_ID !== cat.Category_ID) return false;
        const tDate = t.Date || (t.Month ? `${t.Month}-01` : '');
        return tDate >= cutoffDate;
    });

    if (matching.length === 0) {
        return alert(`No existing transactions found for "${cat.Name}" on or after ${cutoffDate}.`);
    }

    const ok = confirm(
        `Update Tax Withheld on ${matching.length} transaction${matching.length === 1 ? '' : 's'} for ${cat.Name} from ${fromMonth} onward?`
    );
    if (!ok) return;

    pushUndoSnapshot(`Backfilled Tax Withheld on ${matching.length} "${cat.Name}" txn${matching.length === 1 ? '' : 's'} (${fromMonth}+)`);

    // Also persist the updated default settings on the category
    cat.defaultWithholdingMode = mode;
    cat.defaultWithholdingValue = Number(rawVal.toFixed(2));

    matching.forEach(t => {
        const computed = calculateWithholdingAmount(mode, rawVal, t.Amount);
        if (computed > 0) t.Tax_Withheld = computed;
        else delete t.Tax_Withheld;
    });

    saveDataToLocal();
    renderAll();
    alert(`✓ Updated Tax Withheld on ${matching.length} transaction${matching.length === 1 ? '' : 's'} for "${cat.Name}" from ${fromMonth} onward.`);
}
function closeCategoryModal() { document.getElementById('categoryModal').classList.add('hidden'); document.getElementById('categoryModal').classList.remove('flex'); }
function saveCategory() {
    const name = document.getElementById('newCatName').value.trim();
    const grpId = document.getElementById('newCatGroup').value;
    const type = document.getElementById('newCatType').value;
    const impact = document.getElementById('newCatImpact').value;
    const budget = document.getElementById('newCatBudget').value;
    if(!name || !grpId) return alert('Enter a name and select a parent group');

    let defMode = 'none';
    let defVal = 0;
    if (isIncomeGroupId(grpId)) {
        const rawMode = document.getElementById('newCatDefaultWithholdingMode')?.value || 'none';
        if (rawMode === 'fixed' || rawMode === 'percent') {
            const parsedVal = parseFloat(document.getElementById('newCatDefaultWithholdingValue')?.value);
            if (isNaN(parsedVal) || parsedVal < 0) return alert('Default Tax Withheld must be 0 or a positive number.');
            if (rawMode === 'percent' && parsedVal > 100) return alert('Default Tax Withheld percentage must be between 0 and 100.');
            defMode = rawMode;
            defVal = Number(parsedVal.toFixed(2));
        }
    }

    pushUndoSnapshot(editingCatIdx >= 0 ? `Updated category "${name}"` : `Added category "${name}"`);
    
    const isTaxExempt = isIncomeGroupId(grpId) && Boolean(document.getElementById('newCatTaxExempt')?.checked);
    let catId;
    if(editingCatIdx >= 0) {
        catId = db.categories[editingCatIdx].Category_ID;
        db.categories[editingCatIdx].Name = name;
        db.categories[editingCatIdx].Type = type;
        db.categories[editingCatIdx].Impact = impact;
        db.categories[editingCatIdx].Budget = budget;
        db.categories[editingCatIdx].defaultWithholdingMode = defMode;
        db.categories[editingCatIdx].defaultWithholdingValue = defVal;
        if (getGroupClass(grpId) !== 'Expense') db.categories[editingCatIdx].countsAsTaxPayment = false;
        db.categories[editingCatIdx].taxExempt = isTaxExempt;
    } else {
        catId = 'C_' + Math.random().toString(36).substr(2,6).toUpperCase();
        db.categories.push({ Category_ID: catId, Name: name, Type: type, Impact: impact, Budget: budget, defaultWithholdingMode: defMode, defaultWithholdingValue: defVal, countsAsTaxPayment: false, taxExempt: isTaxExempt });
    }

    const grp = db.groups.find(g => g.Group_ID === grpId);
    const gcIdx = db.group_category.findIndex(x => x.Category_ID === catId);
    const dispLabel = `${grp.Name}::${name}`;
    
    if(gcIdx >= 0) {
        db.group_category[gcIdx].Group_ID = grpId;
        db.group_category[gcIdx].Display_Label = dispLabel;
    } else {
        db.group_category.push({ GC_ID: 'GC_' + Math.random().toString(36).substr(2,6).toUpperCase(), Group_ID: grpId, Category_ID: catId, Display_Label: dispLabel });
    }
    
    saveDataToLocal(); populateDropdowns(); renderAll(); closeCategoryModal();
}
function deleteCategory(idx, fromModal = false) {
    const cat = db.categories[idx];
    if (!cat) return;
    const catId = cat.Category_ID;
    const linkedLinks = db.group_category.filter(x => x.Category_ID === catId);
    const linkedBudgets = db.budgets.filter(b => b.Target_Ref_ID === catId);
    const parentGrp = linkedLinks[0] ? db.groups.find(g => g.Group_ID === linkedLinks[0].Group_ID) : null;

    pushUndoSnapshot(`Deleted category "${cat.Name}"`);
    pushRecentlyDeleted(
        'category',
        cat.Name,
        `ID: ${catId}${parentGrp ? ` • Parent: ${parentGrp.Name}` : ''} • ${linkedBudgets.length} budget rule(s)`,
        { category: cat, group_category: linkedLinks, budgets: linkedBudgets }
    );
    db.categories.splice(idx, 1);
    db.group_category = db.group_category.filter(x => x.Category_ID !== catId);
    db.budgets = db.budgets.filter(b => b.Target_Ref_ID !== catId);
    if (fromModal) closeCategoryModal();
    saveDataToLocal(); populateDropdowns(); renderAll();
}


let editingAccIdx = -1;
function openAccountModal(idx) {
    editingAccIdx = idx;
    document.getElementById('accountModalTitle').textContent = idx >= 0 ? 'Edit Account' : 'Add Account';
    if(idx >= 0) {
        document.getElementById('newAccName').value = db.accounts[idx].Name;
        document.getElementById('newAccType').value = db.accounts[idx].Type;
        document.getElementById('newAccBalance').value = db.accounts[idx].Balance;
    } else {
        document.getElementById('newAccName').value = '';
        document.getElementById('newAccType').value = '';
        document.getElementById('newAccBalance').value = '';
    }
    const delBtn = document.getElementById('deleteAccModalBtn');
    if (delBtn) delBtn.classList.toggle('hidden', idx < 0);
    document.getElementById('walletAccountHelperCard')?.classList.add('hidden');
    document.getElementById('accountModal').classList.remove('hidden'); document.getElementById('accountModal').classList.add('flex');
}
function closeAccountModal() { document.getElementById('accountModal').classList.add('hidden'); document.getElementById('accountModal').classList.remove('flex'); }
function saveAccount() {
    const name = document.getElementById('newAccName').value.trim();
    const type = document.getElementById('newAccType').value;
    const bal = parseFloat(document.getElementById('newAccBalance').value);
    if(!name || !type || isNaN(bal)) return alert('Fill all account fields.');
    pushUndoSnapshot(editingAccIdx >= 0 ? `Updated account "${name}"` : `Added account "${name}"`);
    
    if(editingAccIdx >= 0) {
        db.accounts[editingAccIdx].Name = name; db.accounts[editingAccIdx].Type = type; db.accounts[editingAccIdx].Balance = bal;
    } else {
        db.accounts.push({ Account_ID: 'A_' + Math.random().toString(36).substr(2,6).toUpperCase(), Name: name, Type: type, Balance: bal });
    }
    saveDataToLocal(); populateDropdowns(); renderAll(); closeAccountModal();
}
function deleteAccount(idx, fromModal = false) {
    const acc = db.accounts[idx];
    if (!acc) return;
    pushUndoSnapshot(`Deleted account "${acc.Name}"`);
    pushRecentlyDeleted(
        'account',
        `${acc.Name} (${acc.Type || 'Account'})`,
        `ID: ${acc.Account_ID} • Balance: ${fmtCurrency(acc.Balance)}`,
        { account: acc }
    );
    db.accounts.splice(idx, 1);
    if (fromModal) closeAccountModal();
    saveDataToLocal(); populateDropdowns(); renderAll();
}

// TODOS CRUD
let editingTodoIdx = -1;
function openTodoModal(idx) {
    editingTodoIdx = idx;
    document.getElementById('todoModalTitle').textContent = idx >= 0 ? 'Edit Todo Item' : 'Add Todo Item';
    if(idx >= 0) {
        const td = db.todos[idx];
        document.getElementById('newTodoTask').value = td.Task || '';
        document.getElementById('newTodoType').value = td.Type || '';
        document.getElementById('newTodoPriority').value = td.Priority || 'Medium';
        document.getElementById('newTodoDueDate').value = td.Due_Date || '';
    } else {
        document.getElementById('newTodoTask').value = '';
        document.getElementById('newTodoType').value = 'Budgeting';
        document.getElementById('newTodoPriority').value = 'Medium';
        document.getElementById('newTodoDueDate').value = '';
    }
    const delBtn = document.getElementById('deleteTodoModalBtn');
    if (delBtn) delBtn.classList.toggle('hidden', idx < 0);
    document.getElementById('todoModal').classList.remove('hidden'); document.getElementById('todoModal').classList.add('flex');
}
function closeTodoModal() { document.getElementById('todoModal').classList.add('hidden'); document.getElementById('todoModal').classList.remove('flex'); }
function saveTodo() {
    const task = document.getElementById('newTodoTask').value.trim();
    const type = document.getElementById('newTodoType').value.trim() || 'General';
    const prio = document.getElementById('newTodoPriority').value;
    const due = document.getElementById('newTodoDueDate').value;
    if(!task) return alert('Please enter a task description.');
    pushUndoSnapshot(editingTodoIdx >= 0 ? `Updated todo "${task}"` : `Added todo "${task}"`);

    if(editingTodoIdx >= 0) {
        db.todos[editingTodoIdx] = { ...db.todos[editingTodoIdx], Task: task, Type: type, Priority: prio, Due_Date: due };
    } else {
        db.todos.push({ Todo_ID: 'TD_' + Math.floor(Math.random()*10000), Task: task, Type: type, Priority: prio, Due_Date: due, Completed: '0' });
    }
    saveDataToLocal(); renderAll(); closeTodoModal();
}
function toggleTodoComplete(idx, isChecked) {
    if (db.todos[idx]) {
        pushUndoSnapshot(`${isChecked ? 'Completed' : 'Reopened'} todo "${db.todos[idx].Task || 'Item'}"`);
        db.todos[idx].Completed = isChecked ? '1' : '0';
        saveDataToLocal(); renderAll();
    }
}
function deleteTodo(idx, fromModal = false) {
    const td = db.todos[idx];
    if (!td) return;
    pushUndoSnapshot(`Deleted todo "${td.Task || 'Item'}"`);
    pushRecentlyDeleted(
        'todo',
        td.Task || 'Todo Item',
        `${td.Type || 'General'} • Priority: ${td.Priority || 'Medium'}${td.Due_Date ? ` • Due ${td.Due_Date}` : ''}`,
        { todo: td }
    );
    db.todos.splice(idx, 1);
    if (fromModal) closeTodoModal();
    saveDataToLocal(); renderAll();
}

// UNIFIED BUDGET & GOAL TARGETS CRUD
let editingBudgIdx = -1;
function isTargetScopeInIncomeGroup(scopeVal) {
    if (!scopeVal) return false;
    const [scopeLevel, targetRef] = scopeVal.split('|');
    if (!targetRef) return false;
    if (scopeLevel === 'Group') return isIncomeGroupId(targetRef);
    const gc = db.group_category.find(x => x.Category_ID === targetRef);
    return Boolean(gc && isIncomeGroupId(gc.Group_ID));
}

function updateBudgetPctWarning() {
    const warnBox = document.getElementById('budgPctWarningBox');
    const warnText = document.getElementById('budgPctWarningText');
    if (!warnBox || !warnText) return;

    const bType = document.getElementById('newBudgType')?.value || '';
    if (bType !== 'pct_income') {
        warnBox.classList.add('hidden');
        return;
    }
    const scopeVal = document.getElementById('newBudgCategory')?.value || '';
    const srcVal = document.getElementById('newBudgSourceScope')?.value || '';
    const isSelfRef = Boolean(scopeVal && srcVal && scopeVal === srcVal);
    const isTargetInc = isTargetScopeInIncomeGroup(scopeVal);

    if (isSelfRef || isTargetInc) {
        warnText.textContent = isSelfRef
            ? 'Target Scope and Source Income point to the exact same item. Apply an "Estimated Tax Reserve" rule to an Operating expense category (such as Saved Estimated Tax for Income), then pick your untaxed Income source above.'
            : 'This Target Scope belongs to an Income group. Apply an "Estimated Tax Reserve" rule to an Operating expense category (such as Saved Estimated Tax for Income) so it accrues in your Operating budget and tracks Tax Reserve Due.';
        warnBox.classList.remove('hidden');
    } else {
        warnBox.classList.add('hidden');
    }
}

function handleBudgetScopeChange() {
    const scopeVal = document.getElementById('newBudgCategory').value || '';
    const [scopeLevel, targetRef] = scopeVal.split('|');
    const modeBox = document.getElementById('budgGoalModeBox');
    const modeSel = document.getElementById('newBudgGoalMode');
    if (scopeLevel === 'Group' && targetRef) {
        const grp = db.groups.find(g => g.Group_ID === targetRef);
        const isGoalGrp = Boolean(grp && grp.Goal === 'Yes');
        if (modeBox) modeBox.classList.toggle('hidden', !isGoalGrp);
        if (modeSel) modeSel.value = isGoalGrp ? (getGroupGoalMode(grp) || 'cap') : 'cap';
    } else {
        if (modeBox) modeBox.classList.add('hidden');
        if (modeSel) modeSel.value = 'cap';
    }
    updateBudgetPctWarning();
}

function buildIncomeSourceDropdown(selectedVal = '') {
    const sel = document.getElementById('newBudgSourceScope');
    if (!sel) return;
    const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    const incomeGroups = sortedGroups.filter(g => getGroupClass(g) === 'Income');
    const otherGroups = sortedGroups.filter(g => getGroupClass(g) !== 'Income');

    const renderGroupOpts = (grps) => {
        let out = '';
        grps.forEach(g => {
            out += `<option value="Group|${g.Group_ID}" class="font-bold">📁 GROUP: ${g.Name}</option>`;
            const cats = db.group_category
                .filter(gc => gc.Group_ID === g.Group_ID)
                .map(gc => db.categories.find(c => c.Category_ID === gc.Category_ID))
                .filter(Boolean)
                .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
            cats.forEach(c => {
                out += `<option value="Category|${c.Category_ID}">&nbsp;&nbsp;&nbsp;↳ ${c.Name} (${g.Name})</option>`;
            });
        });
        return out;
    };

    let html = '<option value="" disabled selected>Select Income Group or Category...</option>';
    if (incomeGroups.length) html += `<optgroup label="💰 Income Groups & Categories">${renderGroupOpts(incomeGroups)}</optgroup>`;
    if (otherGroups.length) html += `<optgroup label="📁 Other Groups & Categories">${renderGroupOpts(otherGroups)}</optgroup>`;
    sel.innerHTML = html;
    if (selectedVal) sel.value = selectedVal;
}

function updateAddIncomeSourceButtonUI() {
    const addBtn = document.getElementById('addBudgIncomeSourceBtn');
    const pill = document.getElementById('budgSourceStatusPill');
    const bType = document.getElementById('newBudgType')?.value || '';
    const scopeVal = document.getElementById('newBudgCategory')?.value || '';
    const targetRef = scopeVal ? scopeVal.split('|')[1] : '';
    const hasExistingPct = Boolean(targetRef && db.budgets.some(b => b.Target_Ref_ID === targetRef && isPctIncomeRule(b)));

    if (addBtn) {
        addBtn.classList.toggle('hidden', !(bType === 'pct_income' && hasExistingPct && editingBudgIdx >= 0));
    }
    if (pill && bType !== 'pct_income') {
        pill.classList.add('hidden');
    }
}

function handleBudgetSourceScopeChange() {
    updateBudgetPctWarning();
    const pill = document.getElementById('budgSourceStatusPill');
    if (!pill) return;
    const bType = document.getElementById('newBudgType')?.value || '';
    const scopeVal = document.getElementById('newBudgCategory')?.value || '';
    const srcVal = document.getElementById('newBudgSourceScope')?.value || '';
    if (bType !== 'pct_income' || !scopeVal || !srcVal) {
        pill.classList.add('hidden');
        return;
    }
    const targetRef = scopeVal.split('|')[1];
    const [srcScope, srcRef] = srcVal.split('|');
    const sMo = document.getElementById('newBudgStartMonth')?.value || '';
    const existing = db.budgets.find((b, i) =>
        i !== editingBudgIdx &&
        b.Target_Ref_ID === targetRef &&
        isPctIncomeRule(b) &&
        b.Source_Scope === srcScope &&
        b.Source_Ref_ID === srcRef &&
        (b.Start_Month || '') === sMo
    );
    if (existing) {
        pill.textContent = `Existing rule for this source (${existing.Amount}%) — saving will update it.`;
        pill.className = 'text-[10px] font-semibold px-2 py-1 rounded bg-amber-100 text-amber-900 border border-amber-300';
    } else if (editingBudgIdx < 0) {
        pill.textContent = '✓ New income source — saving will add a separate reserve rule.';
        pill.className = 'text-[10px] font-semibold px-2 py-1 rounded bg-emerald-100 text-emerald-900 border border-emerald-300';
    } else {
        pill.classList.add('hidden');
    }
}

function startAddBudgetIncomeSource() {
    const scopeVal = document.getElementById('newBudgCategory')?.value || '';
    if (!scopeVal) return;
    editingBudgIdx = -1;
    document.getElementById('budgetModalTitle').textContent = 'Add Income Source Reserve Rule';
    setSelectValueSafe('newBudgType', 'pct_income');
    buildIncomeSourceDropdown('');
    setSelectValueSafe('newBudgSourceScope', '');
    document.getElementById('newBudgAmount').value = '';
    const saveModeBox = document.getElementById('budgetSaveModeBox');
    if (saveModeBox) saveModeBox.classList.add('hidden');
    const delBtn = document.getElementById('deleteBudgetModalBtn');
    if (delBtn) delBtn.classList.add('hidden');
    updateAddIncomeSourceButtonUI();
    const pill = document.getElementById('budgSourceStatusPill');
    if (pill) {
        pill.textContent = 'Select a Source Income category/group above to add a new reserve rule.';
        pill.className = 'text-[10px] font-semibold px-2 py-1 rounded bg-indigo-100 text-indigo-900 border border-indigo-200';
    }
    const targetRef = scopeVal.split('|')[1];
    renderBudgetModalHistory(targetRef, -1, false);
}

function toggleBudgetTargetDate() {
    const type = document.getElementById('newBudgType').value;
    const isTotal = type === 'total_target';
    const isPct = type === 'pct_income';
    const startInput = document.getElementById('newBudgStartMonth');
    const endInput = document.getElementById('newBudgDate');
    const startLabel = document.getElementById('newBudgStartLabel');
    const endLabel = document.getElementById('newBudgEndLabel');
    const helpEl = document.getElementById('newBudgDateHelp');
    const amtLabel = document.getElementById('newBudgAmountLabel');
    const amtInput = document.getElementById('newBudgAmount');
    const srcBox = document.getElementById('budgIncomeSourceBox');

    if (srcBox) srcBox.classList.toggle('hidden', !isPct);
    if (amtLabel) amtLabel.textContent = isPct ? 'Reserve Rate (%)' : 'Target Value ($)';
    if (amtInput) amtInput.placeholder = isPct ? 'e.g. 22 for 22%...' : 'Amount ($)...';

    if (isTotal) {
        endInput.value = '';
        endInput.disabled = true;
        endInput.classList.add('bg-slate-100', 'cursor-not-allowed', 'opacity-60');
        startInput.required = false;
        if (editingBudgIdx < 0 && startInput.value === appState.selectedMonth) {
            startInput.value = '';
        }
        if (startLabel) startLabel.textContent = 'Start Month (Optional)';
        if (endLabel) endLabel.textContent = 'End Month (Not Used)';
        if (helpEl) helpEl.textContent = 'Total Target stores a cumulative goal balance with $0.00/mo schedule. End Month is disabled; leave Start Month blank to track all-time activity.';
    } else if (isPct) {
        endInput.disabled = false;
        endInput.classList.remove('bg-slate-100', 'cursor-not-allowed', 'opacity-60');
        startInput.required = true;
        if (!startInput.value) startInput.value = appState.selectedMonth;
        if (startLabel) startLabel.textContent = 'Start Month';
        if (endLabel) endLabel.textContent = 'End Month (Optional)';
        if (helpEl) helpEl.textContent = 'Set Start Month to Jan (e.g. 2026-01) for full-year YTD tax accrual. Log quarterly IRS/State payments to this category; keep savings moves as Transfers.';
    } else {
        endInput.disabled = false;
        endInput.classList.remove('bg-slate-100', 'cursor-not-allowed', 'opacity-60');
        startInput.required = true;
        if (!startInput.value) startInput.value = appState.selectedMonth;
        if (startLabel) startLabel.textContent = 'Start Month';
        if (endLabel) endLabel.textContent = type === 'Target Month' ? 'End Month (Required)' : 'End Month (Optional)';
        if (helpEl) helpEl.textContent = 'Leave End Month blank for continuous monthly/annual budgets. Required when spreading a Target Month goal across a date range.';
    }
    updateBudgetPctWarning();
    updateAddIncomeSourceButtonUI();
    handleBudgetSourceScopeChange();
}

function buildScopedBudgetDropdown(onlyGoals = null) {
    const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    let scopeOptions = '';
    sortedGroups.forEach(g => {
        const isGoal = g.Goal === 'Yes';
        if (onlyGoals === true && !isGoal) return;
        if (onlyGoals === false && isGoal) return;

        const icon = isGoal ? '🎯 GOAL (Parent):' : '📁 GROUP (Parent):';
        scopeOptions += `<option value="Group|${g.Group_ID}" class="font-bold text-slate-900 bg-slate-100">${icon} ${g.Name}</option>`;
        const catsInGroup = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        const sortedCats = [...catsInGroup].sort((x, y) => {
            const cx = db.categories.find(c => c.Category_ID === x.Category_ID)?.Name || '';
            const cy = db.categories.find(c => c.Category_ID === y.Category_ID)?.Name || '';
            return cx.toLowerCase().localeCompare(cy.toLowerCase());
        });
        sortedCats.forEach(gc => {
            const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
            if (c) scopeOptions += `<option value="Category|${c.Category_ID}">&nbsp;&nbsp;&nbsp;↳ Category (Child): ${c.Name}</option>`;
        });
    });
    document.getElementById('newBudgCategory').innerHTML = '<option value="" disabled>Select Parent Group/Goal or Child Category...</option>' + scopeOptions;
}

function openBudgetModal(idx = -1, isGoalContext = null, preselectScopeVal = '') {
    editingBudgIdx = idx;
    const modalEl = document.getElementById('budgetModal');
    // Unhide before setting <select> values so mobile browsers (Android Chrome / iOS Safari) render the selected option reliably
    modalEl.classList.remove('hidden');
    modalEl.classList.add('flex');

    buildScopedBudgetDropdown(isGoalContext);

    const sortedAccs = [...db.accounts].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    const accs = sortedAccs.map(a => `<option value="${a.Account_ID}">${a.Name} (${a.Type})</option>`).join('');
    document.getElementById('newBudgAccount').innerHTML = '<option value="">None / Multiple Accounts</option>' + accs;

    document.getElementById('budgetModalTitle').textContent = idx >= 0
        ? (isGoalContext ? 'Edit Goal Target Rule' : 'Edit Budget Target Rule')
        : (isGoalContext ? 'Add Goal Target Rule' : 'Add Budget Target Rule');

    const ensureScopeOptionAndSelect = (rawScopeVal) => {
        const sel = document.getElementById('newBudgCategory');
        if (!sel) return;
        if (!rawScopeVal) {
            setSelectValueSafe(sel, '');
            return;
        }
        const [rawLvl, rawRef] = String(rawScopeVal).split('|');
        const normLvl = (rawLvl || '').trim().toLowerCase() === 'group' ? 'Group' : 'Category';
        const scopeVal = `${normLvl}|${(rawRef || '').trim()}`;

        if (!Array.from(sel.options).some(o => o.value === scopeVal)) {
            buildScopedBudgetDropdown(null);
        }
        if (!Array.from(sel.options).some(o => o.value === scopeVal)) {
            const fallbackCat = normLvl === 'Category' ? db.categories.find(c => c.Category_ID === rawRef) : null;
            const fallbackGrp = normLvl === 'Group' ? db.groups.find(g => g.Group_ID === rawRef) : null;
            const fallbackName = fallbackCat ? fallbackCat.Name : (fallbackGrp ? fallbackGrp.Name : rawRef);
            const opt = document.createElement('option');
            opt.value = scopeVal;
            opt.textContent = `⚠ ${normLvl}: ${fallbackName} (Unlinked)`;
            sel.appendChild(opt);
        }
        setSelectValueSafe(sel, scopeVal);
    };

    buildIncomeSourceDropdown('');
    let chosenSrcScopeVal = '';
    let chosenAccVal = '';
    if (idx >= 0 && db.budgets[idx]) {
        const b = db.budgets[idx];
        ensureScopeOptionAndSelect(`${b.Scope_Level}|${b.Target_Ref_ID}`);
        setSelectValueSafe('newBudgPriority', b.Priority_Type || 'Want');
        setSelectValueSafe('newBudgType', isTotalTargetRule(b) ? 'total_target' : (isPctIncomeRule(b) ? 'pct_income' : (b.Rule_Type || b.Type || 'Each Month')));
        document.getElementById('newBudgAmount').value = b.Amount;
        document.getElementById('newBudgStartMonth').value = isTotalTargetRule(b) ? (b.Start_Month || '') : (b.Start_Month || appState.selectedMonth);
        document.getElementById('newBudgDate').value = isTotalTargetRule(b) ? '' : (b.Target_Month || '');
        if (isPctIncomeRule(b) && b.Source_Scope && b.Source_Ref_ID) {
            chosenSrcScopeVal = `${b.Source_Scope}|${b.Source_Ref_ID}`;
            buildIncomeSourceDropdown(chosenSrcScopeVal);
            setSelectValueSafe('newBudgSourceScope', chosenSrcScopeVal);
        }

        const grp = b.Scope_Level === 'Group' ? db.groups.find(g => g.Group_ID === b.Target_Ref_ID) : null;
        chosenAccVal = b.Linked_Account || (grp && grp.Linked_Account ? grp.Linked_Account : '');
        setSelectValueSafe('newBudgAccount', chosenAccVal);
        document.getElementById('newBudgNotes').value = b.Notes || (grp && grp.Description ? grp.Description : '');
    } else {
        ensureScopeOptionAndSelect(preselectScopeVal);
        setSelectValueSafe('newBudgPriority', isGoalContext ? 'Want' : 'Necessity');
        setSelectValueSafe('newBudgType', 'Each Month');
        document.getElementById('newBudgAmount').value = '';
        document.getElementById('newBudgStartMonth').value = appState.selectedMonth;
        document.getElementById('newBudgDate').value = '';
        setSelectValueSafe('newBudgAccount', '');
        document.getElementById('newBudgNotes').value = '';
    }
    const saveModeBox = document.getElementById('budgetSaveModeBox');
    const overwriteRadio = document.querySelector('input[name="budgetSaveMode"][value="overwrite"]');
    if (overwriteRadio) overwriteRadio.checked = true;
    if (saveModeBox) saveModeBox.classList.toggle('hidden', idx < 0);

    const activeRefId = idx >= 0 && db.budgets[idx]
        ? db.budgets[idx].Target_Ref_ID
        : (preselectScopeVal ? preselectScopeVal.split('|')[1] : '');
    renderBudgetModalHistory(activeRefId, idx, isGoalContext);

    const delBtn = document.getElementById('deleteBudgetModalBtn');
    if (delBtn) delBtn.classList.toggle('hidden', !(idx >= 0 && db.budgets[idx]));
    handleBudgetScopeChange();
    toggleBudgetTargetDate();
}

function renderBudgetModalHistory(refId, currentIdx, isGoalContext) {
    const box = document.getElementById('budgetHistoryListBox');
    const list = document.getElementById('budgetHistoryList');
    if (!box || !list) return;

    const hist = refId ? getBudgetRuleHistory(refId) : [];
    if (hist.length <= 1) {
        box.classList.add('hidden');
        list.innerHTML = '';
        return;
    }

    const titleEl = document.getElementById('budgetHistoryListTitle');
    if (titleEl) {
        const hasPct = hist.some(isPctIncomeRule);
        titleEl.textContent = hasPct
            ? `Configured Income Sources & Rules (${hist.length})`
            : `Effective-Dated Target History (${hist.length})`;
    }
    box.classList.remove('hidden');
    list.innerHTML = hist.map(h => {
        const isCurrent = h.origIdx === currentIdx;
        const range = `${h.Start_Month || '?'} → ${h.Target_Month || 'Continuous'}`;
        return `
              <div class="flex items-center justify-between gap-2 px-2 py-1 rounded ${isCurrent ? 'bg-indigo-100/80 font-bold text-indigo-950' : 'bg-white border border-slate-200 text-slate-700'}">
                <span class="font-mono-num text-[11px]">${range}: <strong>${isPctIncomeRule(h) ? `${h.Amount}%` : fmtCurrency(h.Amount)}</strong> (${isPctIncomeRule(h) ? `% of ${getPctIncomeSourceLabel(h)}` : formatRuleTypeLabel(h.Rule_Type || 'Each Month')})</span>
                <span class="shrink-0 flex items-center gap-2">
                  ${isCurrent ? '<span class="text-[9px] uppercase text-indigo-700">Editing</span>' : `<button type="button" onclick="openBudgetModal(${h.origIdx}, ${Boolean(isGoalContext)})" class="text-indigo-600 hover:underline font-bold text-[10px]">Edit</button>`}
                  <button type="button" onclick="deleteBudgetFromModal(${h.origIdx}, '${refId}', ${Boolean(isGoalContext)})" class="text-slate-400 hover:text-rose-600 font-bold text-sm leading-none">&times;</button>
                </span>
              </div>
            `;
    }).join('');
}

function deleteBudgetFromModal(idx, refId, isGoalContext) {
    const b = db.budgets[idx];
    if (!b) return;
    const desc = describeBudgetForBundle(b, db);
    pushUndoSnapshot(`Deleted budget rule: ${desc}`);
    pushRecentlyDeleted(
        'budget',
        desc,
        `ID: ${b.Budget_ID || ''} • ${b.Start_Month || 'All-time'} → ${b.Target_Month || 'Continuous'}`,
        { budget: b }
    );
    db.budgets.splice(idx, 1);
    saveDataToLocal();
    renderAll();
    const nextRule = getBudgetRuleHistory(refId)[0];
    if (nextRule) openBudgetModal(nextRule.origIdx, isGoalContext);
    else closeBudgetModal();
}

function closeBudgetModal() {
    document.getElementById('budgetModal').classList.add('hidden');
    document.getElementById('budgetModal').classList.remove('flex');
}

function saveBudget() {
    const scopeVal = document.getElementById('newBudgCategory').value;
    const prio = document.getElementById('newBudgPriority').value;
    const bType = document.getElementById('newBudgType').value;
    const amt = parseFloat(document.getElementById('newBudgAmount').value);
    const sMo = document.getElementById('newBudgStartMonth').value;
    const tMo = document.getElementById('newBudgDate').value;
    const acc = document.getElementById('newBudgAccount').value || '';
    const notes = document.getElementById('newBudgNotes').value.trim();
    
    const isTotal = bType === 'total_target';
    const isPct = bType === 'pct_income';
    const srcVal = isPct ? (document.getElementById('newBudgSourceScope')?.value || '') : '';
    if (!scopeVal || !prio || !bType || isNaN(amt) || (!isTotal && !sMo)) return alert('Fill all required target fields.');
    if (bType === 'Target Month' && !tMo) return alert('Please select an End/Target Month when using the "Target Month (Spread)" rule.');
    if (isPct) {
        if (amt <= 0 || amt > 100) return alert('Enter a reserve rate percentage between 0.01 and 100.');
        if (!srcVal) return alert('Please select the Source Income Group or Category for this Estimated Tax Reserve rule.');
        if (scopeVal === srcVal || isTargetScopeInIncomeGroup(scopeVal)) {
            const ok = confirm(
                '⚠ This "Estimated Tax Reserve" rule is attached to an Income target instead of an Operating expense category (such as Saved Estimated Tax for Income).\n\n' +
                'It will NOT appear in your Operating Budget or YTD Tax Summary while placed on an Income item.\n\n' +
                'Click Cancel to switch Target Scope to an Operating expense category, or OK to save here anyway.'
            );
            if (!ok) return;
        }
    }

    const [scopeLevel, targetRef] = scopeVal.split('|');
    const [srcScope, srcRef] = srcVal ? srcVal.split('|') : ['', ''];

    const modeEl = document.querySelector('input[name="budgetSaveMode"]:checked');
    const saveMode = modeEl ? modeEl.value : 'overwrite';

    // Duplicate Start_Month guard: for pct_income, key by (Target_Ref_ID, Source_Scope, Source_Ref_ID, Start_Month)
    const dupIdx = db.budgets.findIndex((b, idx) => {
        if (idx === editingBudgIdx && saveMode !== 'version') return false;
        if (b.Target_Ref_ID !== targetRef) return false;
        if (isPct && isPctIncomeRule(b)) {
            if ((b.Source_Scope || '') !== srcScope || (b.Source_Ref_ID || '') !== srcRef) return false;
        }
        return (b.Start_Month || '') === (isTotal ? (sMo || '') : sMo);
    });

    if (dupIdx >= 0) {
        const dupRule = db.budgets[dupIdx];
        const dupAmtStr = isPctIncomeRule(dupRule) ? `${dupRule.Amount}%` : fmtCurrency(dupRule.Amount);
        const dupDesc = `${dupRule.Start_Month || 'All-time'}: ${dupAmtStr} (${formatRuleTypeLabel(dupRule.Rule_Type || 'Each Month')})`;
        const replaceDup = confirm(
            `A budget rule already exists for this target with the same Start Month (${dupDesc}).

` +
            `Click OK to replace that existing rule (preventing a shadowed duplicate), or Cancel to change the Start Month.`
        );
        if (!replaceDup) return;
    } else if (editingBudgIdx >= 0 && saveMode === 'version') {
        const prevRule = db.budgets[editingBudgIdx];
        if (!sMo) {
            return alert('To save a new versioned rule, please specify a Start Month (or choose "Overwrite existing rule").');
        }
        if (prevRule.Start_Month && sMo <= prevRule.Start_Month) {
            return alert(`To preserve history, set Start Month later than the existing rule's Start Month (${prevRule.Start_Month}).`);
        }
    }

    pushUndoSnapshot(editingBudgIdx >= 0 ? 'Updated budget target rule' : 'Added budget target rule');

    if (scopeLevel === 'Group') {
        const grp = db.groups.find(g => g.Group_ID === targetRef);
        if (grp) {
            if (acc) grp.Linked_Account = acc;
            if (notes) grp.Description = notes;
            if (grp.Goal === 'Yes') {
                const modeSel = document.getElementById('newBudgGoalMode');
                if (modeSel) {
                    grp.Goal_Mode = modeSel.value || 'cap';
                    grp.isInflow = grp.Goal_Mode === 'repayment';
                }
            }
        }
    }

    const payload = {
        Scope_Level: scopeLevel,
        Target_Ref_ID: targetRef,
        Priority_Type: prio,
        Rule_Type: bType,
        Amount: amt,
        Start_Month: isTotal ? (sMo || '') : sMo,
        Target_Month: isTotal ? '' : tMo,
        Source_Scope: isPct ? srcScope : '',
        Source_Ref_ID: isPct ? srcRef : '',
        Linked_Account: acc,
        Notes: notes
    };

    if (dupIdx >= 0) {
        db.budgets[dupIdx] = { ...db.budgets[dupIdx], ...payload };
        if (editingBudgIdx >= 0 && saveMode !== 'version' && editingBudgIdx !== dupIdx) {
            db.budgets.splice(editingBudgIdx, 1);
        }
    } else if (editingBudgIdx >= 0 && saveMode === 'version') {
        const prevRule = db.budgets[editingBudgIdx];
        prevRule.Target_Month = getPriorMonth(sMo);
        db.budgets.push({ Budget_ID: 'B_' + Math.floor(Math.random()*10000), ...payload });
    } else if (editingBudgIdx >= 0) {
        db.budgets[editingBudgIdx] = { ...db.budgets[editingBudgIdx], ...payload };
    } else {
        // New rule: if an open-ended rule starts earlier, auto-close it before inserting (for pct_income, only same source)
        const openEarlier = db.budgets.find(b => {
            if (b.Target_Ref_ID !== targetRef || b.Target_Month || !b.Start_Month || b.Start_Month >= sMo) return false;
            if (isPct && isPctIncomeRule(b)) {
                return (b.Source_Scope || '') === srcScope && (b.Source_Ref_ID || '') === srcRef;
            }
            return true;
        });
        if (openEarlier) openEarlier.Target_Month = getPriorMonth(sMo);
        db.budgets.push({ Budget_ID: 'B_' + Math.floor(Math.random()*10000), ...payload });
    }

    saveDataToLocal(); renderAll(); closeBudgetModal();
}

function deleteBudget(idx, fromModal = false) {
    const b = db.budgets[idx];
    if (!b) return;
    const desc = describeBudgetForBundle(b, db);
    pushUndoSnapshot(`Deleted budget rule: ${desc}`);
    pushRecentlyDeleted(
        'budget',
        desc,
        `ID: ${b.Budget_ID || ''} • ${b.Start_Month || 'All-time'} → ${b.Target_Month || 'Continuous'}`,
        { budget: b }
    );
    db.budgets.splice(idx, 1);
    if (fromModal) closeBudgetModal();
    saveDataToLocal();
    renderAll();
}

function deleteGoal(groupId) {
    const idx = db.groups.findIndex(g => g.Group_ID === groupId);
    if (idx >= 0) deleteGroup(idx, false);
}
