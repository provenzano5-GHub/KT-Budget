// KTBudget — Shared Dropdowns, Formatting, Tabs, Budget Math & Master Render

// --- UNIVERSAL ALPHABETICAL DROPDOWN SORTING ---
function buildGroupOptionsHtml(selectedGroupId = '') {
    const sortedGroups = [...db.groups].sort((a, b) => {
        const aGoal = a.Goal === 'Yes' ? 1 : 0;
        const bGoal = b.Goal === 'Yes' ? 1 : 0;
        if (aGoal !== bGoal) return aGoal - bGoal;
        return (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
    });
    let stdGrpOpts = '';
    let goalGrpOpts = '';
    sortedGroups.forEach(g => {
        const label = `${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name} (${g.Impact || 'personal'})`;
        const sel = g.Group_ID === selectedGroupId ? ' selected' : '';
        if (g.Goal === 'Yes') goalGrpOpts += `<option value="${g.Group_ID}"${sel}>${label}</option>`;
        else stdGrpOpts += `<option value="${g.Group_ID}"${sel}>${label}</option>`;
    });
    let html = `<option value="" disabled${selectedGroupId ? '' : ' selected'}>Select Group or Goal...</option>`;
    if (stdGrpOpts) html += `<optgroup label="📁 Standard Budget Groups">${stdGrpOpts}</optgroup>`;
    if (goalGrpOpts) html += `<optgroup label="🎯 Goal Groups">${goalGrpOpts}</optgroup>`;
    return html;
}

function populateDropdowns() {
    const sortedGroups = [...db.groups].sort((a, b) => {
        const aGoal = a.Goal === 'Yes' ? 1 : 0;
        const bGoal = b.Goal === 'Yes' ? 1 : 0;
        if (aGoal !== bGoal) return aGoal - bGoal; // Standard Groups (0) first, Goal Groups (1) second
        return (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase());
    });

    let scopeOptions = '';
    sortedGroups.forEach(g => {
        const isGoal = g.Goal === 'Yes';
        const icon = isGoal ? '🎯 GOAL GROUP:' : '📁 GROUP:';
        scopeOptions += `<option value="Group|${g.Group_ID}" class="font-bold text-slate-900 bg-slate-100">${icon} ${g.Name}</option>`;
        const catsInGroup = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        const sortedCats = [...catsInGroup].sort((x, y) => {
            const cx = db.categories.find(c => c.Category_ID === x.Category_ID)?.Name || '';
            const cy = db.categories.find(c => c.Category_ID === y.Category_ID)?.Name || '';
            return cx.toLowerCase().localeCompare(cy.toLowerCase());
        });
        sortedCats.forEach(gc => {
            const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
            if (c) scopeOptions += `<option value="Category|${c.Category_ID}">&nbsp;&nbsp;&nbsp;↳ Category: ${c.Name}</option>`;
        });
    });
    document.getElementById('newBudgCategory').innerHTML = '<option value="" disabled selected>Select Scope (Group or Category)...</option>' + scopeOptions;

    const grpOptions = buildGroupOptionsHtml();
    document.getElementById('newTxnGroup').innerHTML = grpOptions;
    const bulkGrpEl = document.getElementById('bulkEditGroup');
    if (bulkGrpEl) {
        const prevBulkGrp = bulkGrpEl.value;
        bulkGrpEl.innerHTML = grpOptions;
        if (prevBulkGrp) bulkGrpEl.value = prevBulkGrp;
    }

    const sortedAccs = [...db.accounts].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    const accs = sortedAccs.map(a => `<option value="${a.Account_ID}">${a.Name} (${a.Type})</option>`).join('');
    const budgAccEl = document.getElementById('newBudgAccount');
    if (budgAccEl) budgAccEl.innerHTML = '<option value="">None / Multiple Accounts</option>' + accs;
    
    document.getElementById('newTxnAccount').innerHTML = '<option value="" disabled selected>Select Source Account...</option>' + accs;

    const sortedCatsAll = [...db.categories].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    const prevFilterMo = document.getElementById('filterMonth')?.value || '';
    document.getElementById('filterMonth').innerHTML =
        `<option value="">All Months</option>` +
        `<option value="__THRU_BUDGET__">Thru Budget Mo. (≤ ${appState.selectedMonth})</option>` +
        appState.customMonths.map(m => `<option value="${m}">${m}</option>`).join('');
    if (prevFilterMo) document.getElementById('filterMonth').value = prevFilterMo;
    document.getElementById('filterAccount').innerHTML = '<option value="">All Accounts</option>' + accs;
    const prevFilterGrp = document.getElementById('filterGroup')?.value || '';
    const prevFilterCat = document.getElementById('filterCategory')?.value || ledgerState.category || '';
    document.getElementById('filterGroup').innerHTML = '<option value="">All Groups &amp; Goals</option>' + sortedGroups.map(g => `<option value="${g.Group_ID}">${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name}</option>`).join('');
    if (prevFilterGrp) document.getElementById('filterGroup').value = prevFilterGrp;
    if (typeof syncLedgerFilterCategoryOptions === 'function') {
        syncLedgerFilterCategoryOptions(prevFilterCat);
    } else {
        document.getElementById('filterCategory').innerHTML = '<option value="">All Categories &amp; Bills</option>' + sortedCatsAll.map(c => `<option value="${c.Category_ID}">${c.Name}</option>`).join('');
        if (prevFilterCat) document.getElementById('filterCategory').value = prevFilterCat;
    }
}

function updateCategoryDropdown(targetId, groupId, selectedVal = '') {
    const target = document.getElementById(targetId);
    if (!groupId) {
        target.innerHTML = '<option value="" disabled selected>Select Category...</option>';
        return;
    }
    
    const grp = db.groups.find(g => g.Group_ID === groupId);
    const validGcs = db.group_category.filter(gc => gc.Group_ID === groupId);
    const sortedGcs = [...validGcs].sort((x, y) => {
        const cx = db.categories.find(c => c.Category_ID === x.Category_ID)?.Name || '';
        const cy = db.categories.find(c => c.Category_ID === y.Category_ID)?.Name || '';
        return cx.toLowerCase().localeCompare(cy.toLowerCase());
    });

    const catOpts = sortedGcs.map(gc => {
        const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
        return c ? `<option value="${c.Category_ID}">${c.Name}</option>` : '';
    }).join('');
    
    let html = '';
    if (sortedGcs.length === 0) {
        const directLabel = (grp && grp.Goal === 'Yes') ? `🎯 Direct to Goal (${grp.Name})` : `Direct to Group (${grp ? grp.Name : 'General'})`;
        html = `<option value="">${directLabel}</option>`;
    } else {
        html = '<option value="" disabled selected>Select Category...</option>' + catOpts;
        if (grp && grp.Goal === 'Yes') {
            html += `<option value="">🎯 Direct to Goal (No Sub-Category)</option>`;
        }
    }
    
    target.innerHTML = html;
    if (selectedVal !== undefined && selectedVal !== null) {
        if (selectedVal !== '' || sortedGcs.length === 0 || (grp && grp.Goal === 'Yes')) {
            target.value = selectedVal;
        }
    }
}

function setSelectValueSafe(selectElOrId, val) {
    const sel = typeof selectElOrId === 'string' ? document.getElementById(selectElOrId) : selectElOrId;
    if (!sel) return false;
    const target = val === undefined || val === null ? '' : String(val);
    let matchedIdx = -1;
    for (let i = 0; i < sel.options.length; i++) {
        const opt = sel.options[i];
        const isMatch = opt.value === target;
        if (isMatch && matchedIdx === -1) matchedIdx = i;
        opt.selected = isMatch;
        if (isMatch) opt.setAttribute('selected', 'selected');
        else opt.removeAttribute('selected');
    }
    if (matchedIdx >= 0) {
        sel.selectedIndex = matchedIdx;
        sel.value = target;
        return true;
    }
    sel.value = target;
    return false;
}

function openWithholdingHelpModal() {
    const m = document.getElementById('withholdingHelpModal');
    if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}

function closeWithholdingHelpModal() {
    const m = document.getElementById('withholdingHelpModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function openSignGuideModal() {
    const m = document.getElementById('signGuideModal');
    if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}

function closeSignGuideModal() {
    const m = document.getElementById('signGuideModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function openAccountsGuideModal() {
    const m = document.getElementById('accountsGuideModal');
    if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}

function closeAccountsGuideModal() {
    const m = document.getElementById('accountsGuideModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function openCategoryGuideModal() {
    const m = document.getElementById('categoryGuideModal');
    if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}

function closeCategoryGuideModal() {
    const m = document.getElementById('categoryGuideModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function calculateWithholdingAmount(mode, value, amount) {
    const normMode = (mode || 'none').toString().trim().toLowerCase();
    const val = parseFloat(value) || 0;
    if (val <= 0) return 0;
    if (normMode === 'fixed') {
        return Number(val.toFixed(2));
    }
    if (normMode === 'percent') {
        const amt = Math.max(0, parseFloat(amount) || 0);
        if (amt <= 0) return 0;
        return Math.round(amt * (val / 100) * 100) / 100;
    }
    return 0;
}

function computeCategoryDefaultWithholding(catId, amount) {
    if (!catId) return 0;
    const cat = db.categories.find(c => c.Category_ID === catId);
    if (!cat) return 0;
    return calculateWithholdingAmount(cat.defaultWithholdingMode, cat.defaultWithholdingValue, amount);
}

function fmtCurrency(val, showPlus = false) {
  const num = Number(val) || 0;
  const abs = '$' + Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (num < -0.004) return '-' + abs;
  if (num > 0.004 && showPlus) return '+' + abs;
  return abs;
}

function fmtWholeCurrency(val, showPlus = false) {
  const num = Math.round(Number(val) || 0);
  const abs = '$' + Math.abs(num).toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (num < 0) return '-' + abs;
  if (num > 0 && showPlus) return '+' + abs;
  return abs;
}

// --- SHARED COLLAPSIBLE SECTION ENGINE (In-Memory Session State; Resets to Defaults on Reload) ---
const COLLAPSIBLE_DEFAULTS = {
  'bva-kpis': true,
  'bva-tax': false,
  'bva-operating': false,
  'bva-goals': false,
  'canvas-std': true,
  'canvas-goals': false,
  'struct-accounts': false,
  'struct-std-groups': false,
  'struct-goal-groups': false,
  'struct-categories': false,
  'struct-bills': false,
  'todos-nudges': true,
  'todos-ai-tips': false,
  'admin-recently-deleted': false
};

const collapsibleState = { ...COLLAPSIBLE_DEFAULTS };

function applyCollapsibleSectionUI(sectionId) {
  const isOpen = Boolean(collapsibleState[sectionId]);
  const bodyEl = document.getElementById(`collapseBody-${sectionId}`);
  const headerEl = document.getElementById(`collapseHeader-${sectionId}`);
  const chevronEl = document.getElementById(`collapseChevron-${sectionId}`);

  if (bodyEl) bodyEl.classList.toggle('hidden', !isOpen);
  if (headerEl) headerEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  if (chevronEl) chevronEl.textContent = isOpen ? '▾' : '▸';

  if (sectionId === 'bva-operating' || sectionId === 'bva-goals') {
    const opBtn = document.getElementById('bvaQuickToggle-operating');
    const glBtn = document.getElementById('bvaQuickToggle-goals');
    const opCard = document.getElementById('bvaOperatingCard');
    const glCard = document.getElementById('bvaGoalsCard');
    const opOpen = Boolean(collapsibleState['bva-operating']);
    const glOpen = Boolean(collapsibleState['bva-goals']);
    if (opCard) opCard.classList.toggle('hidden', !opOpen);
    if (glCard) glCard.classList.toggle('hidden', !glOpen);
    if (opBtn) {
      opBtn.className = opOpen
        ? 'px-2.5 py-1 rounded-md text-xs font-bold transition bg-indigo-600 text-white shadow-sm'
        : 'px-2.5 py-1 rounded-md text-xs font-bold transition text-slate-600 hover:text-slate-900 hover:bg-white/70';
      opBtn.setAttribute('aria-pressed', opOpen ? 'true' : 'false');
    }
    if (glBtn) {
      glBtn.className = glOpen
        ? 'px-2.5 py-1 rounded-md text-xs font-bold transition bg-emerald-600 text-white shadow-sm'
        : 'px-2.5 py-1 rounded-md text-xs font-bold transition text-slate-600 hover:text-emerald-900 hover:bg-white/70';
      glBtn.setAttribute('aria-pressed', glOpen ? 'true' : 'false');
    }
  }

  if (sectionId === 'canvas-std' || sectionId === 'canvas-goals') {
    const stdBtn = document.getElementById('canvasQuickToggle-std');
    const glBtn = document.getElementById('canvasQuickToggle-goals');
    const stdCard = document.getElementById('canvasStdCard');
    const glCard = document.getElementById('canvasGoalsCard');
    const stdOpen = Boolean(collapsibleState['canvas-std']);
    const glOpen = Boolean(collapsibleState['canvas-goals']);
    if (stdCard) stdCard.classList.toggle('hidden', !stdOpen);
    if (glCard) glCard.classList.toggle('hidden', !glOpen);
    if (stdBtn) {
      stdBtn.className = stdOpen
        ? 'px-2.5 py-1 rounded-md text-xs font-bold transition bg-indigo-600 text-white shadow-sm'
        : 'px-2.5 py-1 rounded-md text-xs font-bold transition text-slate-600 hover:text-slate-900 hover:bg-white/70';
      stdBtn.setAttribute('aria-pressed', stdOpen ? 'true' : 'false');
    }
    if (glBtn) {
      glBtn.className = glOpen
        ? 'px-2.5 py-1 rounded-md text-xs font-bold transition bg-emerald-600 text-white shadow-sm'
        : 'px-2.5 py-1 rounded-md text-xs font-bold transition text-slate-600 hover:text-emerald-900 hover:bg-white/70';
      glBtn.setAttribute('aria-pressed', glOpen ? 'true' : 'false');
    }
  }
}

function applyAllCollapsibleSections() {
  Object.keys(COLLAPSIBLE_DEFAULTS).forEach(applyCollapsibleSectionUI);
}

const ACCORDION_GROUPS = [
  ['struct-accounts', 'struct-std-groups', 'struct-goal-groups', 'struct-categories', 'struct-bills'],
  ['bva-tax', 'bva-operating', 'bva-goals'],
  ['canvas-std', 'canvas-goals']
];

function collapseAccordionSiblings(sectionId) {
  ACCORDION_GROUPS.forEach(group => {
    if (!group.includes(sectionId)) return;
    group.forEach(sib => {
      if (sib !== sectionId && collapsibleState[sib]) {
        collapsibleState[sib] = false;
        applyCollapsibleSectionUI(sib);
      }
    });
  });
}

function toggleCollapsibleSection(sectionId) {
  if (!(sectionId in collapsibleState)) return;
  const nextOpen = !collapsibleState[sectionId];
  if (nextOpen) collapseAccordionSiblings(sectionId);
  collapsibleState[sectionId] = nextOpen;
  applyCollapsibleSectionUI(sectionId);
}

function expandCollapsibleSection(sectionId) {
  if (!(sectionId in collapsibleState)) return;
  collapseAccordionSiblings(sectionId);
  if (!collapsibleState[sectionId]) {
    collapsibleState[sectionId] = true;
    applyCollapsibleSectionUI(sectionId);
  }
}

function switchTab(tabId) {
  if (tabId === 'todos') tabId = 'accounts';
  if (tabId !== 'ledger' && typeof clearReceiptMatchAutoStatus === 'function') {
    clearReceiptMatchAutoStatus();
  }
  ['bva', 'ledger', 'canvas', 'accounts', 'importer', 'structure', 'admin'].forEach(id => {
    document.getElementById('tab-' + id).classList.toggle('hidden', id !== tabId);
    document.getElementById('tabBtn-' + id).className = id === tabId
      ? 'tab-btn px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition whitespace-nowrap bg-[#252d5c] text-indigo-200 border border-indigo-500/40'
      : 'tab-btn px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition whitespace-nowrap text-slate-300 hover:bg-[#1e2548]';
  });
  renderAll();
}

function handleMonthChange(val) { appState.selectedMonth = val; renderAll(); }

function promptAddMonth() {
  const m = prompt('Enter new Month (YYYY-MM):', '2026-11');
  if (m && /^\d{4}-\d{2}$/.test(m.trim())) {
    if (!appState.customMonths.includes(m.trim())) {
        appState.customMonths.push(m.trim());
        appState.customMonths.sort().reverse();
    }
    appState.selectedMonth = m.trim();
    populateDropdowns();
    renderAll();
  }
}

function getPriorMonth(yyyy_mm) {
    let [y, m] = yyyy_mm.split('-').map(Number);
    m -= 1;
    if (m === 0) { m = 12; y -= 1; }
    return `${y}-${m.toString().padStart(2, '0')}`;
}

function getEffectiveBudgetRules(refId, monthStr) {
    if (!refId) return [];
    const matches = db.budgets.filter(b => {
        if (b.Target_Ref_ID !== refId) return false;
        if (b.Start_Month && monthStr < b.Start_Month) return false;
        if (b.Target_Month && monthStr > b.Target_Month) return false;
        return true;
    });
    if (matches.length <= 1) return matches;

    // If all matching rules are pct_income, allow one active rule per unique Source_Scope|Source_Ref_ID
    const pctMatches = matches.filter(isPctIncomeRule);
    if (pctMatches.length === matches.length) {
        const bySource = new Map();
        pctMatches.forEach(b => {
            const key = `${b.Source_Scope || ''}|${b.Source_Ref_ID || ''}`;
            const existing = bySource.get(key);
            if (!existing || (b.Start_Month || '').localeCompare(existing.Start_Month || '') > 0) {
                bySource.set(key, b);
            }
        });
        return Array.from(bySource.values());
    }

    const latest = matches.sort((a, b) => (b.Start_Month || '').localeCompare(a.Start_Month || ''))[0];
    return latest ? [latest] : [];
}

function getEffectiveBudgetRule(refId, monthStr) {
    const rules = getEffectiveBudgetRules(refId, monthStr);
    return rules.length > 0 ? rules[0] : null;
}

function getEffectiveMonthlyTarget(refId, monthStr) {
    const rules = getEffectiveBudgetRules(refId, monthStr);
    return rules.reduce((sum, r) => sum + getMonthlyTargetCalculation(r, monthStr), 0);
}

function getEffectiveYtdTargetPace(refId, selectedMonthStr) {
    const rules = getEffectiveBudgetRules(refId, selectedMonthStr);
    return rules.reduce((sum, r) => sum + getRuleYtdTargetPace(r, selectedMonthStr), 0);
}

function getBudgetRuleHistory(refId) {
    return db.budgets
        .map((b, origIdx) => ({ ...b, origIdx }))
        .filter(b => b.Target_Ref_ID === refId)
        .sort((a, b) => (a.Start_Month || '').localeCompare(b.Start_Month || ''));
}

function isTotalTargetRule(item) {
    if (!item) return false;
    const rType = (item.Rule_Type || item.Type || '').toString().trim().toLowerCase();
    return rType === 'total_target' || rType === 'total target';
}

function isPctIncomeRule(item) {
    if (!item) return false;
    const rType = (item.Rule_Type || item.Type || '').toString().trim().toLowerCase();
    return rType === 'pct_income' || rType === '% of income';
}

function formatRuleTypeLabel(ruleType) {
    if (!ruleType) return 'Each Month';
    const norm = ruleType.toString().trim().toLowerCase();
    if (norm === 'total_target' || norm === 'total target') return 'Total Target';
    if (norm === 'pct_income' || norm === '% of income') return '% of Income';
    return ruleType;
}

function getPctIncomeSourceLabel(item) {
    if (!item || !item.Source_Ref_ID) return 'Unlinked Income';
    if (item.Source_Scope === 'Group') {
        const g = db.groups.find(x => x.Group_ID === item.Source_Ref_ID);
        return g ? g.Name : item.Source_Ref_ID;
    }
    const c = db.categories.find(x => x.Category_ID === item.Source_Ref_ID);
    return c ? c.Name : item.Source_Ref_ID;
}

function getGroupClass(grpOrId) {
    const g = (grpOrId && typeof grpOrId === 'object')
        ? grpOrId
        : (grpOrId ? db.groups.find(x => x.Group_ID === grpOrId) : null);
    if (!g) return 'Expense';
    const raw = (g.Class || '').toString().trim().toLowerCase();
    if (raw === 'income') return 'Income';
    if (raw === 'transfer') return 'Transfer';
    if (raw === 'expense') return 'Expense';
    return 'Expense';
}

function isIncomeGroupId(grpId) {
    return getGroupClass(grpId) === 'Income';
}

function isTransferGroupId(grpId) {
    return getGroupClass(grpId) === 'Transfer';
}

function isExpenseGroupId(grpId) {
    return getGroupClass(grpId) === 'Expense';
}

function isNonExpenseGroupId(grpId) {
    return getGroupClass(grpId) !== 'Expense';
}

function isCustodialGroup(grpOrId) {
    const g = (grpOrId && typeof grpOrId === 'object')
        ? grpOrId
        : (grpOrId ? (db.groups || []).find(x => x.Group_ID === grpOrId) : null);
    return Boolean(g && g.isCustodial);
}

function getCustodialBadgeHtml(grpOrId) {
    if (!isCustodialGroup(grpOrId)) return '';
    return `<span class="ml-1.5 inline-flex items-center px-1.5 py-0.5 rounded bg-slate-700 text-white text-[9px] font-bold tracking-wide align-middle" title="Custodial / Pass-Through: tracked in Goals &amp; 12-Mo views, excluded from KPIs, Taxes &amp; YTD Grand Totals">🏦 Custodial</span>`;
}

function getGroupGoalMode(grpOrId) {
    const g = (grpOrId && typeof grpOrId === 'object')
        ? grpOrId
        : (grpOrId ? db.groups.find(x => x.Group_ID === grpOrId) : null);
    if (!g || g.Goal !== 'Yes') return '';
    const raw = (g.Goal_Mode || '').toString().trim().toLowerCase();
    if (raw === 'save_up' || raw === 'repayment' || raw === 'cap') return raw;
    return g.isInflow ? 'repayment' : 'cap';
}

function getClassBadgeHtml(grpClass) {
    if (grpClass === 'Income') {
        return '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">Income</span>';
    }
    if (grpClass === 'Transfer') {
        return '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-200 text-slate-600 border border-slate-300">Transfer</span>';
    }
    return '<span class="px-1.5 py-0.5 rounded text-[9px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">Expense</span>';
}

function getGoalModeBadgeHtml(g) {
    const mode = getGroupGoalMode(g);
    if (mode === 'save_up') {
        return '<span class="ml-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-900 border border-emerald-300" title="Save-Up Goal: meeting or exceeding target shows green">💰 Save-Up</span>';
    }
    if (mode === 'repayment') {
        return '<span class="ml-1.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-800 border border-indigo-200" title="Repayment Goal: negative inflows count as positive progress">↺ Inflow</span>';
    }
    return '';
}

function formatGoalModeLabel(mode) {
    if (mode === 'save_up') return '💰 Save-Up';
    if (mode === 'repayment') return '↺ Repayment (Inflow)';
    return 'Spending Cap';
}

function getSourceIncomeBreakdown(item, calcMonthStr) {
    const res = { untaxedNet: 0, taxedNet: 0, withheldTotal: 0, totalNet: 0, totalGross: 0, taxedCount: 0, untaxedCount: 0 };
    if (!item || !item.Source_Ref_ID || !calcMonthStr) return res;

    let txns;
    if (item.Source_Scope === 'Group') {
        const grpCats = db.group_category.filter(gc => gc.Group_ID === item.Source_Ref_ID).map(gc => gc.Category_ID);
        txns = db.transactions.filter(t =>
            t.Include === '1' && t.Month === calcMonthStr &&
            (t.Group_ID === item.Source_Ref_ID || (t.Category_ID && grpCats.includes(t.Category_ID)))
        );
    } else {
        txns = db.transactions.filter(t =>
            t.Include === '1' && t.Month === calcMonthStr && t.Category_ID === item.Source_Ref_ID
        );
    }

    txns.forEach(t => {
        const amt = Number(t.Amount) || 0;
        const tw = Math.max(0, Number(t.Tax_Withheld) || 0);
        res.totalNet += amt;
        res.withheldTotal += tw;
        res.totalGross += (amt + tw);
        if (tw > 0) {
            res.taxedNet += amt;
            res.taxedCount += 1;
        } else {
            res.untaxedNet += amt;
            res.untaxedCount += 1;
        }
    });
    return res;
}

function getSourceIncomeActual(item, calcMonthStr) {
    const bd = getSourceIncomeBreakdown(item, calcMonthStr);
    // Category-level rules apply to totalNet (allowing top-up reserves on partially withheld income like 7.65% FICA + 14%);
    // Group-level rules use untaxedNet to automatically skip already-withheld pensions/IRA withdrawals.
    if (item && item.Source_Scope === 'Category') return bd.totalNet;
    return bd.untaxedNet;
}

function hasNegativeSourceIncomeYtd(item, selectedMonthStr) {
    if (!item || !isPctIncomeRule(item) || !selectedMonthStr) return false;
    const [yr, moStr] = selectedMonthStr.split('-');
    const M = parseInt(moStr, 10) || 1;
    let ytdNet = 0;
    for (let m = 1; m <= M; m++) {
        const mStr = `${yr}-${String(m).padStart(2, '0')}`;
        const val = getSourceIncomeActual(item, mStr);
        if (val < -0.004) return true;
        ytdNet += val;
    }
    return ytdNet < -0.004;
}

function getMonthlyTargetCalculation(item, calcMonthStr) {
    if (!item) return 0;
    if (isTotalTargetRule(item)) return 0;
    if (item.Start_Month && calcMonthStr < item.Start_Month) return 0;
    if (item.Target_Month && calcMonthStr > item.Target_Month) return 0;

    const baseAmt = Number(item.Amount !== undefined ? item.Amount : item.Target_Value) || 0;
    if (isPctIncomeRule(item)) {
        const srcIncome = Math.max(0, getSourceIncomeActual(item, calcMonthStr));
        return srcIncome * (baseAmt / 100);
    }

    const rType = item.Rule_Type || item.Type || 'Each Month';
    if (rType === 'Annual') return baseAmt / 12;
    if (rType === 'Target Month' && item.Start_Month && item.Target_Month) {
        const [sy, sm] = item.Start_Month.split('-').map(Number);
        const [ty, tm] = item.Target_Month.split('-').map(Number);
        const span = ((ty - sy) * 12) + (tm - sm) + 1;
        return span > 0 ? (baseAmt / span) : 0;
    }
    return baseAmt;
}

function getRuleYtdTargetPace(item, selectedMonthStr) {
    if (!item || isTotalTargetRule(item) || !selectedMonthStr) return 0;
    const [yr, moStr] = selectedMonthStr.split('-');
    const M = parseInt(moStr, 10) || 1;
    if (isPctIncomeRule(item)) {
        const srcKey = `${item.Source_Scope || ''}|${item.Source_Ref_ID || ''}`;
        let sum = 0;
        for (let m = 1; m <= M; m++) {
            const mStr = `${yr}-${String(m).padStart(2, '0')}`;
            const activeForMo = getEffectiveBudgetRules(item.Target_Ref_ID, mStr);
            const matched = activeForMo.find(r => isPctIncomeRule(r) && `${r.Source_Scope || ''}|${r.Source_Ref_ID || ''}` === srcKey);
            sum += getMonthlyTargetCalculation(matched || null, mStr);
        }
        return sum;
    }
    return getMonthlyTargetCalculation(item, selectedMonthStr) * M;
}

function renderAll() {
  const mSel = document.getElementById('monthSelect');
  mSel.innerHTML = appState.customMonths.map(m => `<option value="${m}">${m}</option>`).join('');
  mSel.value = appState.selectedMonth;
  const fmThruOpt = document.querySelector('#filterMonth option[value="__THRU_BUDGET__"]');
  if (fmThruOpt) fmThruOpt.textContent = `Thru Budget Mo. (≤ ${appState.selectedMonth})`;
  
  renderKpis();
  if (typeof renderTaxSummary === 'function') renderTaxSummary();
  renderBudgetTable();
  if (typeof renderBillPayView === 'function') renderBillPayView();
  if (typeof renderBillsDatabase === 'function') renderBillsDatabase();
  if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions();
  renderLedger();
  renderAccountsAndTodos();
  renderBudgetAndGoalSetup();
  renderStructure();
  updateSavedRulesBadge();
  applyAllCollapsibleSections();
  if (typeof renderRecentlyDeleted === 'function') renderRecentlyDeleted();
  if (typeof updateUndoUI === 'function') updateUndoUI();
  if (typeof renderSystemDiagnostics === 'function') renderSystemDiagnostics();
}
