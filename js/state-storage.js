// KTBudget — Global State, Storage, Backup/Restore, Migration & App Boot

const APP_VERSION = window.APP_VERSION || '0.0.0';
const STORAGE_KEY = 'ktbudget_data_v2';
const DEFAULT_BACKUP_THRESHOLDS = { low: 6, medium: 10, high: 25 };
let db = { groups: [], categories: [], group_category: [], accounts: [], budgets: [], goals: [], todos: [], transactions: [], split_groups: [], lastModified: 0, lastBackup: 0, backupThresholds: { ...DEFAULT_BACKUP_THRESHOLDS } };
let appState = { selectedMonth: '2026-10', customMonths: ['2026-10', '2026-09'], show12Mo: false };

let ledgerState = { search: '', month: '', account: '', group: '', category: '', sortCol: 'Date', sortDir: 'desc' };
let bulkSelectedIds = new Set();
let lastVisibleTxnIds = [];
let lastBulkEditUndo = null;
let pendingImports = [];

function checkInstallMode() {
    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
    if (!isStandalone && !localStorage.getItem('bypassedInstallShield')) {
        document.getElementById('installShieldOverlay').classList.remove('hidden');
        document.getElementById('installShieldOverlay').classList.add('flex');
    }
}
function bypassInstallShield() {
    localStorage.setItem('bypassedInstallShield', 'true');
    document.getElementById('installShieldOverlay').classList.add('hidden');
    document.getElementById('installShieldOverlay').classList.remove('flex');
}

let backupBannerDismissed = false;
let skipExitGuardThisSession = false;
let hasStaleMultiTabState = false;

function getLocalStorageUsageStats() {
    const raw = localStorage.getItem(STORAGE_KEY) || '';
    const bytes = raw.length * 2; // UTF-16 approximation
    const kb = (bytes / 1024).toFixed(1);
    const pct = Math.min(100, Math.round((bytes / (5 * 1024 * 1024)) * 100));
    return { kb, pct };
}

function dismissBackupBanner() {
    backupBannerDismissed = true;
    const banner = document.getElementById('backupNagBanner');
    if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
    }
}

function openExitBackupModal(changes) {
    const stats = getLocalStorageUsageStats();
    document.getElementById('exitBackupMessage').textContent =
        `You made ${changes} changes since your last backup; click Yes to generate a backup for the current session's changes.`;
    document.getElementById('exitBackupStorageNote').textContent =
        `Local storage used: ${stats.kb} KB (~${stats.pct}% of typical 5 MB browser limit).`;
    document.getElementById('exitBackupModal').classList.remove('hidden');
    document.getElementById('exitBackupModal').classList.add('flex');
}

function confirmExitBackup() {
    exportData();
    document.getElementById('exitBackupModal').classList.add('hidden');
    document.getElementById('exitBackupModal').classList.remove('flex');
    alert('✓ Backup downloaded! You can now safely close this tab.');
}

function skipExitBackup() {
    skipExitGuardThisSession = true;
    document.getElementById('exitBackupModal').classList.add('hidden');
    document.getElementById('exitBackupModal').classList.remove('flex');
}

function isValidBackupThresholds(th) {
    if (!th || typeof th !== 'object') return false;
    const low = Number(th.low);
    const medium = Number(th.medium);
    const high = Number(th.high);
    return Number.isInteger(low) && Number.isInteger(medium) && Number.isInteger(high)
        && low >= 1 && low < medium && medium < high;
}

function getBackupThresholds() {
    if (isValidBackupThresholds(db.backupThresholds)) {
        return {
            low: Number(db.backupThresholds.low),
            medium: Number(db.backupThresholds.medium),
            high: Number(db.backupThresholds.high)
        };
    }
    return { ...DEFAULT_BACKUP_THRESHOLDS };
}

function renderBackupThresholdControls(forceSyncInputs = false) {
    const th = getBackupThresholds();
    const lowEl = document.getElementById('backupThreshLow');
    const medEl = document.getElementById('backupThreshMed');
    const highEl = document.getElementById('backupThreshHigh');
    const errEl = document.getElementById('backupThreshError');
    const pillEl = document.getElementById('backupThreshLivePill');

    const activeEl = document.activeElement;
    const isEditingThreshold = (activeEl === lowEl || activeEl === medEl || activeEl === highEl);
    const hasErr = Boolean(errEl && !errEl.classList.contains('hidden'));

    if (forceSyncInputs || (!isEditingThreshold && !hasErr)) {
        if (lowEl) lowEl.value = th.low;
        if (medEl) medEl.value = th.medium;
        if (highEl) highEl.value = th.high;
        if (errEl) {
            errEl.textContent = '';
            errEl.classList.add('hidden');
        }
        [lowEl, medEl, highEl].forEach(el => {
            if (el) el.classList.remove('border-rose-500', 'bg-rose-50');
        });
    }

    if (pillEl) {
        const changes = db.changesSinceBackup || 0;
        const daysSinceBackup = db.lastBackup ? Math.floor((Date.now() - db.lastBackup) / 86400000) : 0;
        const stats = getLocalStorageUsageStats();

        let tierLabel = 'None';
        let pillClass = 'bg-slate-200 text-slate-700';
        if (changes >= th.high || daysSinceBackup >= 14 || stats.pct >= 70) {
            tierLabel = 'High';
            pillClass = 'bg-rose-100 text-rose-800 border border-rose-300';
        } else if (changes >= th.medium) {
            tierLabel = 'Med';
            pillClass = 'bg-amber-100 text-amber-900 border border-amber-300';
        } else if (changes >= th.low) {
            tierLabel = 'Low';
            pillClass = 'bg-indigo-100 text-indigo-800 border border-indigo-300';
        }
        pillEl.textContent = `Now: ${changes} change${changes === 1 ? '' : 's'} (${tierLabel})`;
        pillEl.className = `px-2.5 py-1 rounded-full text-[11px] font-bold font-mono-num ${pillClass}`;
    }
}

function handleBackupThresholdInput() {
    const lowEl = document.getElementById('backupThreshLow');
    const medEl = document.getElementById('backupThreshMed');
    const highEl = document.getElementById('backupThreshHigh');
    const errEl = document.getElementById('backupThreshError');
    if (!lowEl || !medEl || !highEl || !errEl) return;

    const rawLow = lowEl.value.trim();
    const rawMed = medEl.value.trim();
    const rawHigh = highEl.value.trim();

    const parsed = {
        low: rawLow === '' ? NaN : Number(rawLow),
        medium: rawMed === '' ? NaN : Number(rawMed),
        high: rawHigh === '' ? NaN : Number(rawHigh)
    };

    if (!isValidBackupThresholds(parsed)) {
        errEl.textContent = 'Invalid range: enter whole numbers where 1 ≤ Low < Medium < High (changes not saved yet).';
        errEl.classList.remove('hidden');
        [lowEl, medEl, highEl].forEach(el => el.classList.add('border-rose-500', 'bg-rose-50'));
        return;
    }

    errEl.textContent = '';
    errEl.classList.add('hidden');
    [lowEl, medEl, highEl].forEach(el => el.classList.remove('border-rose-500', 'bg-rose-50'));

    db.backupThresholds = { low: parsed.low, medium: parsed.medium, high: parsed.high };
    backupBannerDismissed = false;
    saveDataToLocal(false);
    renderBackupThresholdControls(false);
}

function resetBackupThresholds() {
    db.backupThresholds = { ...DEFAULT_BACKUP_THRESHOLDS };
    backupBannerDismissed = false;
    saveDataToLocal(false);
    renderBackupThresholdControls(true);
}

function checkBackupStatus() {
    const banner = document.getElementById('backupNagBanner');
    const textEl = document.getElementById('backupNagText');
    const th = getBackupThresholds();

    renderBackupThresholdControls(false);
    if (!banner || !textEl) return;

    const changes = db.changesSinceBackup || 0;
    const daysSinceBackup = db.lastBackup ? Math.floor((Date.now() - db.lastBackup) / 86400000) : 0;
    const stats = getLocalStorageUsageStats();

    const shouldShow = (changes >= th.low || stats.pct >= 70) && !backupBannerDismissed;
    if (!shouldShow) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
        return;
    }

    const isHighRisk = changes >= th.high || daysSinceBackup >= 14 || stats.pct >= 70;
    const isMediumRisk = changes >= th.medium;

    banner.className = 'flex px-4 py-2 text-xs font-semibold items-center justify-center gap-3 border-b flex-wrap ' + (
        isHighRisk
            ? 'bg-rose-600 text-white border-rose-700'
            : isMediumRisk
                ? 'bg-amber-100 text-amber-950 border-amber-300'
                : 'bg-indigo-50 text-indigo-950 border-indigo-200'
    );

    const storageSuffix = stats.pct >= 50 ? ` • Storage: ${stats.pct}% (${stats.kb} KB)` : '';
    if (isHighRisk) {
        textEl.textContent = `⚠ ${changes} changes since your last backup${storageSuffix}. Download a JSON backup to protect your work if browser data is cleared.`;
    } else if (isMediumRisk) {
        textEl.textContent = `💾 ${changes} changes made since your last backup${storageSuffix}. Consider downloading a JSON copy when finished.`;
    } else {
        textEl.textContent = `💾 ${changes} changes since your last backup${storageSuffix}.`;
    }
}

function saveDataToLocal(countChange = true) {
    if (countChange && hasStaleMultiTabState) {
        const proceed = confirm(
            '⚠ Another tab or window recently updated your KTBudget data.\n\n' +
            'Click OK to save this screen anyway (overwriting the other tab\'s changes), or Cancel to reload the latest data instead.'
        );
        if (!proceed) {
            reloadDataFromStorage();
            return false;
        }
        hasStaleMultiTabState = false;
        dismissMultiTabBanner();
    }
    db.lastModified = Date.now();
    if (countChange) {
        db.changesSinceBackup = (db.changesSinceBackup || 0) + 1;
        skipExitGuardThisSession = false;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    checkBackupStatus();
    renderSystemDiagnostics();
    return true;
}

function exportData() {
    db.lastBackup = Date.now();
    db.changesSinceBackup = 0;
    backupBannerDismissed = false;
    skipExitGuardThisSession = false;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(db));
    
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const localDate = `${y}-${m}-${d}`;

    let backupCount = parseInt(localStorage.getItem('ktbackup_count_' + localDate) || '0');
    let alpha = String.fromCharCode(97 + (backupCount % 26));
    localStorage.setItem('ktbackup_count_' + localDate, backupCount + 1);

    const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(db));
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", dataStr);
    downloadAnchorNode.setAttribute("download", `ktbudget_backup_${localDate}${alpha}.json`);
    
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
    checkBackupStatus();
}

function importData() {
    const file = document.getElementById('importFile').files[0];
    if (!file) return alert("Please select a JSON backup file first.");
    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const importedDb = JSON.parse(e.target.result);
            if(importedDb && importedDb.accounts && importedDb.transactions) {
                db = importedDb;
                db.lastBackup = Date.now();
                db.changesSinceBackup = 0; saveDataToLocal(false);
                alert("Data successfully restored! The app will now reload.");
                location.reload();
            } else {
                alert("Invalid backup file structure.");
            }
        } catch(err) {
            alert("Error parsing JSON file.");
        }
    };
    reader.readAsText(file);
}


function harvestMerchantRulesFromTransactions() {
    if (!Array.isArray(db.merchant_rules)) db.merchant_rules = [];
    const ruleMap = new Map();
    db.merchant_rules.forEach(r => {
        if (r && r.Merchant) ruleMap.set(r.Merchant.toLowerCase().trim(), r);
    });
    db.transactions.forEach(t => {
        if (!t.Merchant || (!t.Group_ID && !t.Category_ID)) return;
        const key = t.Merchant.toLowerCase().trim();
        ruleMap.set(key, {
            Merchant: t.Merchant.trim(),
            Account_ID: t.Account_ID || '',
            Group_ID: t.Group_ID || '',
            Category_ID: t.Category_ID || ''
        });
    });
    db.merchant_rules = Array.from(ruleMap.values());
}

function getEffectiveMerchantRules() {
    const useHints = db.useCategorizationHints !== false;
    const map = new Map();
    if (useHints && Array.isArray(db.merchant_rules)) {
        db.merchant_rules.forEach(r => {
            if (r && r.Merchant) map.set(r.Merchant.toLowerCase().trim(), r);
        });
    }
    for (let i = 0; i < db.transactions.length; i++) {
        const t = db.transactions[i];
        if (!t.Merchant) continue;
        map.set(t.Merchant.toLowerCase().trim(), {
            Merchant: t.Merchant.trim(),
            Account_ID: t.Account_ID || '',
            Group_ID: t.Group_ID || '',
            Category_ID: t.Category_ID || ''
        });
    }
    return Array.from(map.values());
}

function toggleUseAiHints(isChecked) {
    db.useCategorizationHints = Boolean(isChecked);
    saveDataToLocal();
    updateSavedRulesBadge();
}
function clearSavedMerchantHints() {
    if (confirm('Clear all saved Merchant Rules / AI categorization hints? (Your Accounts, Groups, Categories, Budgets, and Transactions will not be touched.)')) {
        db.merchant_rules = [];
        saveDataToLocal();
        updateSavedRulesBadge();
        alert('Saved merchant hints cleared.');
    }
}

function updateSavedRulesBadge() {
    const badge = document.getElementById('savedRulesCountBadge');
    const chk = document.getElementById('useAiHintsCheckbox');
    if (chk) chk.checked = db.useCategorizationHints !== false;
    if (badge) {
        const count = getEffectiveMerchantRules().length;
        badge.textContent = `${count} merchant hint${count === 1 ? '' : 's'}`;
    }
}

function wipeTransactionsOnly() {
    harvestMerchantRulesFromTransactions();
    const ruleCount = db.merchant_rules ? db.merchant_rules.length : 0;
    const txnCount = db.transactions.length;

    if (confirm(`🧹 SMART TRANSACTION WIPE:\n\nThis will remove all ${txnCount} transaction(s) from your ledger so you can load a fresh transaction set.\n\n✓ Preserves all Accounts, Groups, Goal Groups, Categories, Budgets, and Todos.\n✓ Preserves ${ruleCount} unique Merchant -> (Account, Group, Category) mapping hint(s) to assist AI Sync and CSV imports.\n\nProceed with wiping transactions only?`)) {
        db.transactions = [];
        db.split_groups = [];
        pendingImports = [];
        bulkSelectedIds.clear();
        clearBulkUndo();
        saveDataToLocal();
        populateDropdowns();
        renderAll();
        updateSavedRulesBadge();
        alert(`Transactions wiped! Your structure and ${ruleCount} merchant categorization hints remain intact.`);
    }
}

function wipeAllData() {
    if (confirm("⚠️ WARNING: This will permanently delete ALL local data (including Accounts, Groups, Categories, Budgets, and Transactions) and restore the initial demo state.\n\nPlease ensure you have downloaded a backup if you wish to keep your current data.\n\nProceed with Full Factory Reset?")) {
        localStorage.removeItem(STORAGE_KEY);
        alert("Data wiped successfully. The app will now reload into Demo mode.");
        location.reload();
    }
}

function getDemoData(table) {
    const demo = {
        groups: [
            { Group_ID: 'G_WANTS', Name: 'Wants', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_NEC', Name: 'Personal necessities', Class: 'Expense', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_GOAL_VET', Name: 'Vet Emergency Fund', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'Yes', Goal_Mode: 'save_up', isInflow: false, Description: 'Buffer for unexpected pet costs', Linked_Account: 'Savings_1' }
        ],
        categories: [
            { Category_ID: 'C_CLOTH', Name: 'Clothing & online shopping', Type: 'Flexible', Impact: 'personal', Budget: 'Yes' },
            { Category_ID: 'C_GROC', Name: 'Groceries & household', Type: 'Flexible', Impact: 'personal', Budget: 'Yes' }
        ],
        group_category: [
            { GC_ID: 'GC_1', Group_ID: 'G_WANTS', Category_ID: 'C_CLOTH', Display_Label: 'Wants::Clothing & online shopping' },
            { GC_ID: 'GC_2', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Display_Label: 'Personal necessities::Groceries & household' }
        ],
        accounts: [
            { Account_ID: 'Chase', Name: 'Chase Checking', Type: 'CCard', Balance: '5471.25' },
            { Account_ID: 'Savings_1', Name: 'Dog Emergency Fund', Type: 'Savings', Balance: '150.00' }
        ],
        budgets: [
            { Budget_ID: 'B_000', Scope_Level: 'Group', Target_Ref_ID: 'G_WANTS', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: '300.00', Start_Month: appState.selectedMonth, Target_Month: '', Is_Demo: '1', Notes: 'Overall Wants Group Budget' },
            { Budget_ID: 'B_001', Scope_Level: 'Category', Target_Ref_ID: 'C_CLOTH', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: '125.00', Start_Month: appState.selectedMonth, Target_Month: '', Is_Demo: '1', Notes: 'Standard allowance' },
            { Budget_ID: 'B_002', Scope_Level: 'Category', Target_Ref_ID: 'C_GROC', Priority_Type: 'Necessity', Rule_Type: 'Annual', Amount: '6000.00', Start_Month: appState.selectedMonth, Target_Month: '', Is_Demo: '1', Notes: 'Averages 500/mo' },
            { Budget_ID: 'B_003', Scope_Level: 'Group', Target_Ref_ID: 'G_GOAL_VET', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: '50.00', Start_Month: appState.selectedMonth, Target_Month: '', Is_Demo: '1', Notes: 'Buffer for unexpected pet costs' }
        ],
        goals: [],
        transactions: [
            { Txn_ID: 'T001', Date: `${appState.selectedMonth}-14`, Month: appState.selectedMonth, Account_ID: 'Chase', Merchant: 'Target Groceries', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Amount: '145.20', Include: '1' }
        ],
        todos: [
            { Todo_ID: 'TD_1', Task: 'Update Salon Allocations', Type: 'Budgeting', Due_Date: '2026-10-31', Priority: 'High', Completed: '0' }
        ]
    };
    return demo[table.replace('.csv', '')] || [];
}

async function loadCsv(filename) {
  if (window.location.protocol === 'file:') {
    return getDemoData(filename);
  }
  try {
    const res = await fetch('./' + filename + '?v=' + new Date().getTime());
    if (!res.ok) throw new Error('Not found');
    const text = await res.text();
    const data = parseCsv(text);
    if(data.length === 0) return getDemoData(filename);
    return data;
  } catch (e) { return getDemoData(filename); }
}

function parseCsv(text) {
  const lines = text.trim().split('\n');
  if (lines.length < 2) return [];
  const headers = lines[0].split(',').map(h => h.trim());
  return lines.slice(1).map(line => {
    const cols = line.split(',');
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (cols[idx] || '').trim().replace(/^"|"$/g, ''); });
    return obj;
  });
}

function normalizeAndMigrateDatabase() {
    db.groups.forEach(g => {
        // Explicit Group Class (Expense | Income | Transfer) with conservative one-time legacy name migration
        const rawClass = (g.Class || '').toString().trim().toLowerCase();
        if (rawClass === 'income') {
            g.Class = 'Income';
        } else if (rawClass === 'transfer') {
            g.Class = 'Transfer';
        } else if (rawClass === 'expense') {
            g.Class = 'Expense';
        } else {
            const nameLow = (g.Name || '').toLowerCase();
            if (nameLow.includes('income')) g.Class = 'Income';
            else if (nameLow.includes('transfer')) g.Class = 'Transfer';
            else g.Class = 'Expense';
        }

        if (!g.Goal) g.Goal = 'No';
        else if (String(g.Goal).toLowerCase() === 'yes' || g.Goal === '1' || g.Goal === true) g.Goal = 'Yes';
        else g.Goal = 'No';

        // Goals belong exclusively to Class = Expense (Income groups track revenue targets natively)
        if (g.Class !== 'Expense') g.Goal = 'No';

        if (!g.Impact) g.Impact = 'personal';
        if (!g.Type) g.Type = 'Flexible';
        if (!g.Budget) g.Budget = 'Yes';

        const legacyInflow = Boolean(g.isInflow === true || g.isInflow === 'true' || g.isInflow === 'Yes' || g.isInflow === '1');
        if (g.Goal === 'Yes') {
            const rawMode = (g.Goal_Mode || '').toString().trim().toLowerCase();
            if (rawMode === 'save_up' || rawMode === 'repayment' || rawMode === 'cap') {
                g.Goal_Mode = rawMode;
            } else {
                g.Goal_Mode = legacyInflow ? 'repayment' : 'cap';
            }
            g.isInflow = g.Goal_Mode === 'repayment';
        } else {
            g.Goal_Mode = '';
            g.isInflow = false;
        }
    });

    if (Array.isArray(db.goals) && db.goals.length > 0) {
        db.goals.forEach(legacyGoal => {
            if (!legacyGoal || !legacyGoal.Name) return;
            const newGrpId = legacyGoal.Goal_ID && legacyGoal.Goal_ID.startsWith('G_')
                ? legacyGoal.Goal_ID
                : ('G_GOAL_' + (legacyGoal.Goal_ID || Math.random().toString(36).substr(2,5).toUpperCase()));

            let existingGrp = db.groups.find(g => g.Group_ID === newGrpId || g.Name.toLowerCase() === legacyGoal.Name.toLowerCase());
            if (!existingGrp) {
                existingGrp = {
                    Group_ID: newGrpId,
                    Name: legacyGoal.Name,
                    Class: 'Expense',
                    Type: 'Flexible',
                    Impact: legacyGoal.Impact || 'personal',
                    Budget: 'Yes',
                    Goal: 'Yes',
                    Goal_Mode: 'cap',
                    isInflow: false,
                    Description: legacyGoal.Description || '',
                    Linked_Account: legacyGoal.Linked_Account || ''
                };
                db.groups.push(existingGrp);
            } else {
                existingGrp.Goal = 'Yes';
                if (legacyGoal.Description) existingGrp.Description = legacyGoal.Description;
                if (legacyGoal.Linked_Account) existingGrp.Linked_Account = legacyGoal.Linked_Account;
            }

            const targetGrpId = existingGrp.Group_ID;
            const amt = Number(legacyGoal.Amount !== undefined ? legacyGoal.Amount : legacyGoal.Target_Value) || 0;
            const existingBg = db.budgets.find(b => b.Target_Ref_ID === targetGrpId);
            if (!existingBg && amt > 0) {
                db.budgets.push({
                    Budget_ID: 'B_GL_' + Math.floor(Math.random()*10000),
                    Scope_Level: 'Group',
                    Target_Ref_ID: targetGrpId,
                    Priority_Type: legacyGoal.Priority_Type || 'Want',
                    Rule_Type: legacyGoal.Rule_Type || 'Each Month',
                    Amount: amt,
                    Start_Month: legacyGoal.Start_Month || appState.selectedMonth,
                    Target_Month: legacyGoal.Target_Month || '',
                    Notes: legacyGoal.Description || ''
                });
            }

            if (legacyGoal.Goal_ID) {
                db.transactions.forEach(t => {
                    if (t.Goal_ID === legacyGoal.Goal_ID) {
                        t.Group_ID = targetGrpId;
                        delete t.Goal_ID;
                    }
                });
            }
        });
        db.goals = [];
    }

    db.budgets.forEach(b => {
        if (!b.Scope_Level) {
            if (db.groups.some(g => g.Group_ID === b.Target_Ref_ID)) b.Scope_Level = 'Group';
            else b.Scope_Level = 'Category';
        }
        const rawRule = (b.Rule_Type || b.Type || '').trim().toLowerCase();
        if (rawRule === 'total target' || rawRule === 'total_target') {
            b.Rule_Type = 'total_target';
            b.Target_Month = '';
        } else if (rawRule === '% of income' || rawRule === 'pct_income') {
            b.Rule_Type = 'pct_income';
        }
        if (!b.Start_Month && b.Rule_Type !== 'total_target') b.Start_Month = appState.selectedMonth;
    });

    db.transactions.forEach(t => {
        if(!t.Date) t.Date = t.Month ? `${t.Month}-01` : '';
        if(t.GC_ID !== undefined) {
            const checkGc = db.group_category.find(gc => gc.GC_ID === t.GC_ID);
            if (checkGc) {
                t.Category_ID = checkGc.Category_ID;
                t.Group_ID = checkGc.Group_ID;
            } else {
                t.Category_ID = t.GC_ID;
                const findParentGc = db.group_category.find(gc => gc.Category_ID === t.Category_ID);
                t.Group_ID = findParentGc ? findParentGc.Group_ID : '';
            }
            delete t.GC_ID;
        }
        if (!t.Group_ID && t.Category_ID) {
            const findParentGc = db.group_category.find(gc => gc.Category_ID === t.Category_ID);
            if (findParentGc) t.Group_ID = findParentGc.Group_ID;
        }
        if (t.Category_ID === undefined) t.Category_ID = '';
        if (t.Tax_Withheld !== undefined && t.Tax_Withheld !== '' && t.Tax_Withheld !== null) {
            const tw = parseFloat(t.Tax_Withheld);
            if (!isNaN(tw) && tw > 0) t.Tax_Withheld = Number(tw.toFixed(2));
            else delete t.Tax_Withheld;
        } else {
            delete t.Tax_Withheld;
        }
        delete t.Goal_ID;
    });

    db.todos.forEach((td, i) => {
        if (!td.Todo_ID) td.Todo_ID = 'TD_' + (i + 1);
        if (td.Completed === undefined) td.Completed = '0';
    });

    if (!Array.isArray(db.split_groups)) db.split_groups = [];

    // Conservative one-time migration for legacy -A/-B split rows without Split_Group_ID
    const legacyClusters = new Map();
    db.transactions.forEach(t => {
        if (t.Split_Group_ID || !t.Txn_ID) return;
        const m = String(t.Txn_ID).match(/^(.+?)(?:-[A-Z])+$/);
        if (!m) return;
        const clusterKey = `${m[1]}||${t.Date || ''}||${t.Account_ID || ''}`;
        if (!legacyClusters.has(clusterKey)) legacyClusters.set(clusterKey, []);
        legacyClusters.get(clusterKey).push(t);
    });
    legacyClusters.forEach((rows) => {
        if (rows.length < 2) return;
        const sumCents = rows.reduce((s, r) => s + Math.round((parseFloat(r.Amount) || 0) * 100), 0);
        const sgId = 'SG_' + Math.random().toString(36).substr(2, 7).toUpperCase();
        db.split_groups.push({
            Split_Group_ID: sgId,
            Original_Total: Number((sumCents / 100).toFixed(2)),
            Date: rows[0].Date || '',
            Account_ID: rows[0].Account_ID || '',
            Merchant: rows[0].Merchant || ''
        });
        rows.forEach(r => { r.Split_Group_ID = sgId; });
    });

    // Clean up any orphaned split_groups with < 2 remaining child transactions
    const validSplitGroupIds = new Set();
    db.split_groups = db.split_groups.filter(sg => {
        if (!sg || !sg.Split_Group_ID) return false;
        const members = db.transactions.filter(t => t.Split_Group_ID === sg.Split_Group_ID);
        if (members.length < 2) {
            members.forEach(t => { delete t.Split_Group_ID; });
            return false;
        }
        validSplitGroupIds.add(sg.Split_Group_ID);
        return true;
    });
    db.transactions.forEach(t => {
        if (t.Split_Group_ID && !validSplitGroupIds.has(t.Split_Group_ID)) {
            delete t.Split_Group_ID;
        }
    });

    db.backupThresholds = getBackupThresholds();
}

async function seedDatabase() {
  db.groups = await loadCsv('groups.csv');
  db.categories = await loadCsv('categories.csv');
  db.group_category = await loadCsv('group_category.csv');
  db.accounts = await loadCsv('accounts.csv');
  db.budgets = await loadCsv('budgets.csv');
  db.goals = await loadCsv('goals.csv');
  db.todos = await loadCsv('todos.csv');
  db.transactions = await loadCsv('transactions.csv');
  
  normalizeAndMigrateDatabase();

  db.lastBackup = Date.now(); 
  db.changesSinceBackup = 0; saveDataToLocal(false); 
  document.getElementById('demoDataAlert').classList.remove('hidden');
}


// --- HARDENING SAFEGUARDS (Environment, Multi-Tab Sync, Diagnostics & Version Check) ---
function updateEnvironmentBadge() {
    const badge = document.getElementById('localSandboxBadge');
    const isFile = window.location.protocol === 'file:';
    const isLocalHost = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';
    if (badge) {
        if (isFile) {
            badge.textContent = '🧪 LOCAL SANDBOX (file://)';
            badge.classList.remove('hidden');
        } else if (isLocalHost) {
            badge.textContent = '🧪 LOCAL PREVIEW (localhost)';
            badge.classList.remove('hidden');
        } else {
            badge.classList.add('hidden');
        }
    }
}

function renderSystemDiagnostics() {
    const verEl = document.getElementById('diagAppVersion');
    const envEl = document.getElementById('diagEnvironment');
    const modEl = document.getElementById('diagModules');
    const stoEl = document.getElementById('diagStorage');

    if (verEl) verEl.textContent = `v${APP_VERSION}`;
    const headerVerEl = document.getElementById('appVersionBadge');
    if (headerVerEl) headerVerEl.textContent = `Unified Relational Engine • v${APP_VERSION}`;

    if (envEl) {
        if (window.location.protocol === 'file:') {
            envEl.textContent = 'Local Sandbox (file://)';
            envEl.className = 'text-sm font-extrabold text-amber-700 mt-1';
        } else if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
            envEl.textContent = 'Local Preview';
            envEl.className = 'text-sm font-extrabold text-amber-700 mt-1';
        } else {
            envEl.textContent = window.location.hostname || 'Hosted Web App';
            envEl.className = 'text-sm font-extrabold text-emerald-700 mt-1';
        }
    }

    if (modEl) {
        const status = window.__ktModuleStatus || { ok: true, loaded: 6, expected: 6 };
        modEl.textContent = status.ok
            ? `${status.loaded} / ${status.expected} Loaded ✓`
            : `${status.loaded} / ${status.expected} ⚠ Issue`;
        modEl.className = status.ok
            ? 'text-sm font-extrabold text-emerald-700 mt-1'
            : 'text-sm font-extrabold text-rose-600 mt-1';
    }

    if (stoEl) {
        const stats = getLocalStorageUsageStats();
        stoEl.textContent = `${stats.kb} KB (~${stats.pct}%)`;
    }

    renderBackupThresholdControls(false);
}

function showMultiTabSyncBanner() {
    const banner = document.getElementById('multiTabSyncBanner');
    if (banner) {
        banner.classList.remove('hidden');
        banner.classList.add('flex');
    }
}

function dismissMultiTabBanner() {
    const banner = document.getElementById('multiTabSyncBanner');
    if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
    }
}

function reloadDataFromStorage() {
    const localData = localStorage.getItem(STORAGE_KEY);
    if (!localData) {
        dismissMultiTabBanner();
        hasStaleMultiTabState = false;
        return;
    }
    try {
        const parsedDb = JSON.parse(localData);
        db = {
            groups: [], categories: [], group_category: [], accounts: [],
            budgets: [], goals: [], todos: [], transactions: [], split_groups: [],
            ...parsedDb
        };
        normalizeAndMigrateDatabase();
        const mSet = new Set(appState.customMonths);
        db.transactions.forEach(t => { if (t.Month) mSet.add(t.Month); });
        appState.customMonths = Array.from(mSet).sort().reverse();
        if (!appState.customMonths.includes(appState.selectedMonth)) {
            appState.selectedMonth = appState.customMonths[0];
        }
        hasStaleMultiTabState = false;
        bulkSelectedIds.clear();
        if (typeof clearBulkUndo === 'function') clearBulkUndo();
        dismissMultiTabBanner();
        populateDropdowns();
        renderAll();
        checkBackupStatus();
        renderSystemDiagnostics();
    } catch (err) {
        console.error('Failed to reload latest data from storage:', err);
        alert('Could not reload data from storage. Please refresh the page.');
    }
}

function dismissUpdateBanner() {
    const banner = document.getElementById('updateAvailableBanner');
    if (banner) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
    }
}

async function checkRemoteVersion(manual = false) {
    if (window.location.protocol === 'file:') {
        if (manual) alert(`Version check is disabled in Local Sandbox (file://) mode.\nCurrent local build: v${APP_VERSION}`);
        return;
    }
    try {
        const res = await fetch('./version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) {
            if (manual) alert(`Could not fetch version.json (HTTP ${res.status}). Running v${APP_VERSION}.`);
            return;
        }
        const data = await res.json();
        const remoteVer = data && data.version ? String(data.version).trim() : '';
        if (remoteVer && remoteVer !== APP_VERSION) {
            const banner = document.getElementById('updateAvailableBanner');
            const textEl = document.getElementById('updateAvailableText');
            if (banner && textEl) {
                textEl.textContent = `🚀 Version v${remoteVer} is live on GitHub Pages (this tab is running v${APP_VERSION}). Refresh to load the latest files.`;
                banner.classList.remove('hidden');
                banner.classList.add('flex');
            }
        } else if (manual) {
            alert(`✓ You are running the latest published version (v${APP_VERSION}).`);
        }
    } catch (err) {
        if (manual) alert(`Unable to check for updates (offline or blocked). Running v${APP_VERSION}.`);
    }
}

async function initApp() {
  checkInstallMode();
  setupDragAndDrop();
  
  const localData = localStorage.getItem(STORAGE_KEY);
  if (localData) {
      try { 
          const parsedDb = JSON.parse(localData); 
          db = { 
              groups: [], categories: [], group_category: [], accounts: [], 
              budgets: [], goals: [], todos: [], transactions: [], split_groups: [], 
              ...parsedDb 
          };
          normalizeAndMigrateDatabase();
      } catch (e) { 
          console.error("Migration failed, falling back to seed data:", e);
          await seedDatabase(); 
      }
  } else {
      await seedDatabase();
  }

  checkBackupStatus();
  const mSet = new Set(appState.customMonths);
  db.transactions.forEach(t => { if (t.Month) mSet.add(t.Month); });
  appState.customMonths = Array.from(mSet).sort().reverse();
  if (!appState.customMonths.includes(appState.selectedMonth)) appState.selectedMonth = appState.customMonths[0];

  updateEnvironmentBadge();
  populateDropdowns();
  clearLedgerFilters(false);
  renderAll();
  renderSystemDiagnostics();
  renderBackupThresholdControls(true);
  checkRemoteVersion(false);
}


window.addEventListener('beforeunload', (e) => {
    const changes = db.changesSinceBackup || 0;
    const th = getBackupThresholds();
    if (changes >= th.low && !skipExitGuardThisSession) {
        openExitBackupModal(changes);
        e.preventDefault();
        e.returnValue = '';
    }
});

window.addEventListener('storage', (e) => {
    if (e.key === STORAGE_KEY) {
        hasStaleMultiTabState = true;
        showMultiTabSyncBanner();
    }
});

window.addEventListener('DOMContentLoaded', initApp);
