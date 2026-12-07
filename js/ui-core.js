// KTBudget — Shared Dropdowns, Formatting, Tabs, Budget Math & Master Render

// --- UNIVERSAL ALPHABETICAL DROPDOWN SORTING ---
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

    let stdGrpOpts = '';
    let goalGrpOpts = '';
    sortedGroups.forEach(g => {
        const label = `${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name} (${g.Impact || 'personal'})`;
        if (g.Goal === 'Yes') goalGrpOpts += `<option value="${g.Group_ID}">${label}</option>`;
        else stdGrpOpts += `<option value="${g.Group_ID}">${label}</option>`;
    });

    let grpOptions = '<option value="" disabled selected>Select Group or Goal...</option>';
    if (stdGrpOpts) grpOptions += `<optgroup label="📁 Standard Budget Groups">${stdGrpOpts}</optgroup>`;
    if (goalGrpOpts) grpOptions += `<optgroup label="🎯 Goal Groups">${goalGrpOpts}</optgroup>`;
    
    document.getElementById('newTxnGroup').innerHTML = grpOptions;
    document.getElementById('splitGrpA').innerHTML = grpOptions;
    document.getElementById('splitGrpB').innerHTML = grpOptions;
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
    document.getElementById('filterMonth').innerHTML = '<option value="">All Months</option>' + appState.customMonths.map(m => `<option value="${m}">${m}</option>`).join('');
    document.getElementById('filterAccount').innerHTML = '<option value="">All Accounts</option>' + accs;
    document.getElementById('filterGroup').innerHTML = '<option value="">All Groups &amp; Goals</option>' + sortedGroups.map(g => `<option value="${g.Group_ID}">${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name}</option>`).join('');
    document.getElementById('filterCategory').innerHTML = '<option value="">All Categories</option>' + sortedCatsAll.map(c => `<option value="${c.Category_ID}">${c.Name}</option>`).join('');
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

function fmtCurrency(val, showPlus = false) {
  const num = Number(val) || 0;
  const abs = '$' + Math.abs(num).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (num < -0.004) return '-' + abs;
  if (num > 0.004 && showPlus) return '+' + abs;
  return abs;
}

// --- SHARED COLLAPSIBLE SECTION ENGINE (In-Memory Session State; Resets to Defaults on Reload) ---
const COLLAPSIBLE_DEFAULTS = {
  'bva-kpis': true,
  'bva-summary': false,
  'canvas-std': false,
  'canvas-goals': false,
  'struct-std-groups': false,
  'struct-goal-groups': false,
  'struct-categories': false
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
}

function applyAllCollapsibleSections() {
  Object.keys(COLLAPSIBLE_DEFAULTS).forEach(applyCollapsibleSectionUI);
}

function toggleCollapsibleSection(sectionId) {
  if (!(sectionId in collapsibleState)) return;
  collapsibleState[sectionId] = !collapsibleState[sectionId];
  applyCollapsibleSectionUI(sectionId);
}

function expandCollapsibleSection(sectionId) {
  if (!(sectionId in collapsibleState)) return;
  if (!collapsibleState[sectionId]) {
    collapsibleState[sectionId] = true;
    applyCollapsibleSectionUI(sectionId);
  }
}

function switchTab(tabId) {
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

function getEffectiveBudgetRule(refId, monthStr) {
    if (!refId) return null;
    const matches = db.budgets.filter(b => {
        if (b.Target_Ref_ID !== refId) return false;
        if (b.Start_Month && monthStr < b.Start_Month) return false;
        if (b.Target_Month && monthStr > b.Target_Month) return false;
        return true;
    });
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0];
    return matches.sort((a, b) => (b.Start_Month || '').localeCompare(a.Start_Month || ''))[0];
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

function formatRuleTypeLabel(ruleType) {
    if (!ruleType) return 'Each Month';
    const norm = ruleType.toString().trim().toLowerCase();
    if (norm === 'total_target' || norm === 'total target') return 'Total Target';
    return ruleType;
}

function getMonthlyTargetCalculation(item, calcMonthStr) {
    if (!item) return 0;
    if (isTotalTargetRule(item)) return 0;
    if (item.Start_Month && calcMonthStr < item.Start_Month) return 0;
    if (item.Target_Month && calcMonthStr > item.Target_Month) return 0;

    const baseAmt = Number(item.Amount !== undefined ? item.Amount : item.Target_Value) || 0;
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

function renderAll() {
  const mSel = document.getElementById('monthSelect');
  mSel.innerHTML = appState.customMonths.map(m => `<option value="${m}">${m}</option>`).join('');
  mSel.value = appState.selectedMonth;
  
  renderKpis();
  renderBudgetTable();
  renderLedger();
  renderAccountsAndTodos();
  renderBudgetAndGoalSetup();
  renderStructure();
  updateSavedRulesBadge();
  applyAllCollapsibleSections();
  if (typeof renderSystemDiagnostics === 'function') renderSystemDiagnostics();
}
