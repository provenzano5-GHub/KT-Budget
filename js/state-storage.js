// KTBudget — Global State, Storage, Backup/Restore, Migration & App Boot

const APP_VERSION = window.APP_VERSION || '0.0.0';
const STORAGE_KEY = 'ktbudget_data_v2';
const DEFAULT_BACKUP_THRESHOLDS = { low: 6, medium: 10, high: 25 };
const DEFAULT_TAX_SETTINGS = { Personal: { targetRate: 0, directTaxCategoryId: null }, Business: { targetRate: 0, directTaxCategoryId: null } };
let db = { groups: [], categories: [], group_category: [], accounts: [], budgets: [], goals: [], todos: [], transactions: [], split_groups: [], recentlyDeleted: [], lastModified: 0, lastBackup: 0, backupThresholds: { ...DEFAULT_BACKUP_THRESHOLDS }, targetEffectiveTaxRate: 0, taxSettings: { Personal: { targetRate: 0, directTaxCategoryId: null }, Business: { targetRate: 0, directTaxCategoryId: null } } };
function getCurrentYearMonth() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `${y}-${m}`;
}

let appState = { selectedMonth: getCurrentYearMonth(), customMonths: [getCurrentYearMonth()], show12Mo: false };

let ledgerState = { search: '', month: '', account: '', group: '', category: '', highlightMonth: '', taxCoveredOnly: false, taxCoveredScope: 'all', sortCol: 'Date', sortDir: 'desc' };
let bulkSelectedIds = new Set();
let lastVisibleTxnIds = [];
let pendingImports = [];

// --- 15-STEP IN-MEMORY UNIVERSAL SNAPSHOT UNDO ---
const MAX_UNDO_STEPS = 15;
let undoStack = [];
let undoToastTimer = null;

function updateUndoUI() {
    const btn = document.getElementById('topBarUndoBtn');
    const countEl = document.getElementById('topBarUndoCount');
    const count = undoStack.length;
    if (countEl) countEl.textContent = `(${count})`;
    if (btn) {
        btn.disabled = count === 0;
        btn.title = count > 0
            ? `Undo: ${undoStack[count - 1].label} (Ctrl+Z)`
            : 'Nothing to undo (Ctrl+Z)';
    }
}

function showUndoToast(message, showUndoBtn = true) {
    const toast = document.getElementById('undoToast');
    const msgEl = document.getElementById('undoToastMessage');
    const btnEl = document.getElementById('undoToastBtn');
    if (!toast || !msgEl) return;
    msgEl.textContent = message || 'Change saved';
    if (btnEl) btnEl.classList.toggle('hidden', !(showUndoBtn && undoStack.length > 0));
    toast.classList.remove('hidden');
    toast.classList.add('flex');
    if (undoToastTimer) clearTimeout(undoToastTimer);
    undoToastTimer = setTimeout(hideUndoToast, 7000);
}

function hideUndoToast() {
    const toast = document.getElementById('undoToast');
    if (toast) {
        toast.classList.add('hidden');
        toast.classList.remove('flex');
    }
    if (undoToastTimer) {
        clearTimeout(undoToastTimer);
        undoToastTimer = null;
    }
}

function pushUndoSnapshot(label) {
    const desc = label || 'Change';
    try {
        undoStack.push({
            label: desc,
            snapshot: JSON.stringify(db),
            timestamp: Date.now()
        });
        while (undoStack.length > MAX_UNDO_STEPS) undoStack.shift();
        updateUndoUI();
        showUndoToast(desc, true);
    } catch (err) {
        console.error('Failed to capture undo snapshot:', err);
    }
}

function clearUndoStack() {
    undoStack = [];
    updateUndoUI();
    hideUndoToast();
}

function performUniversalUndo() {
    if (undoStack.length === 0) return;
    const entry = undoStack.pop();
    const preservedLastBackup = db.lastBackup || 0;
    const preservedChanges = db.changesSinceBackup || 0;
    try {
        const restored = JSON.parse(entry.snapshot);
        db = {
            groups: [], categories: [], group_category: [], accounts: [],
            budgets: [], goals: [], todos: [], transactions: [], split_groups: [],
            recentlyDeleted: [],
            ...restored
        };
        db.lastBackup = preservedLastBackup;
        db.changesSinceBackup = preservedChanges;
        normalizeAndMigrateDatabase();

        const mSet = new Set(appState.customMonths);
        db.transactions.forEach(t => { if (t.Month) mSet.add(t.Month); });
        appState.customMonths = Array.from(mSet).sort().reverse();
        if (!appState.customMonths.includes(appState.selectedMonth)) {
            appState.selectedMonth = appState.customMonths[0];
        }

        bulkSelectedIds.clear();
        saveDataToLocal(true);
        populateDropdowns();
        renderAll();
        updateUndoUI();
        showUndoToast(`↩ Undid: ${entry.label}`, undoStack.length > 0);
    } catch (err) {
        console.error('Universal Undo failed:', err);
        alert('Could not restore previous snapshot.');
    }
}

// --- PERSISTED RECENTLY DELETED (FIFO 25 ITEMS / 100 KB MAX) ---
const RECENTLY_DELETED_MAX_ITEMS = 25;
const RECENTLY_DELETED_MAX_BYTES = 100 * 1024;

function getUtf8ByteLength(str) {
    try {
        if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(str).length;
    } catch (e) {}
    return str.length * 2;
}

function enforceRecentlyDeletedCap() {
    if (!Array.isArray(db.recentlyDeleted)) db.recentlyDeleted = [];
    while (db.recentlyDeleted.length > RECENTLY_DELETED_MAX_ITEMS) {
        db.recentlyDeleted.pop();
    }
    while (db.recentlyDeleted.length > 0 && getUtf8ByteLength(JSON.stringify(db.recentlyDeleted)) > RECENTLY_DELETED_MAX_BYTES) {
        db.recentlyDeleted.pop();
    }
}

function pushRecentlyDeleted(entityType, label, subtitle, bundle) {
    if (!Array.isArray(db.recentlyDeleted)) db.recentlyDeleted = [];
    const clonedBundle = JSON.parse(JSON.stringify(bundle || {}));
    db.recentlyDeleted.unshift({
        id: 'RD_' + Date.now().toString(36) + '_' + Math.random().toString(36).substr(2, 5),
        entityType: entityType,
        label: label || 'Deleted Item',
        subtitle: subtitle || '',
        deletedAt: new Date().toISOString(),
        bundle: clonedBundle
    });
    enforceRecentlyDeletedCap();
}

function formatEntityTypeBadge(entityType) {
    const map = {
        group: ['Group', 'bg-slate-200 text-slate-800'],
        category: ['Category', 'bg-indigo-100 text-indigo-800'],
        budget: ['Budget Rule', 'bg-emerald-100 text-emerald-800'],
        account: ['Account', 'bg-sky-100 text-sky-800'],
        todo: ['Todo', 'bg-amber-100 text-amber-900'],
        transaction: ['Transaction', 'bg-rose-100 text-rose-800']
    };
    const [txt, cls] = map[entityType] || [entityType || 'Item', 'bg-slate-100 text-slate-700'];
    return `<span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider ${cls}">${txt}</span>`;
}

function escapeHtmlAttr(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function restoreEntityBundle(entityType, rawBundle) {
    if (!rawBundle || typeof rawBundle !== 'object') return false;
    const bundle = JSON.parse(JSON.stringify(rawBundle));
    let restoredAny = false;

    if (entityType === 'group' && bundle.group) {
        if (!db.groups.some(g => g.Group_ID === bundle.group.Group_ID)) {
            db.groups.push(bundle.group);
            restoredAny = true;
        }
        (bundle.group_category || []).forEach(gc => {
            if (!gc || !gc.Group_ID || !gc.Category_ID) return;
            const exists = db.group_category.some(x => x.Group_ID === gc.Group_ID && x.Category_ID === gc.Category_ID);
            if (!exists && db.categories.some(c => c.Category_ID === gc.Category_ID)) {
                db.group_category.push(gc);
                restoredAny = true;
            }
        });
        (bundle.budgets || []).forEach(b => {
            if (!b || !b.Budget_ID) return;
            if (!db.budgets.some(x => x.Budget_ID === b.Budget_ID)) {
                db.budgets.push(b);
                restoredAny = true;
            }
        });
    } else if (entityType === 'category' && bundle.category) {
        if (!db.categories.some(c => c.Category_ID === bundle.category.Category_ID)) {
            db.categories.push(bundle.category);
            restoredAny = true;
        }
        (bundle.group_category || []).forEach(gc => {
            if (!gc || !gc.Group_ID || !gc.Category_ID) return;
            const hasLink = db.group_category.some(x => x.Category_ID === gc.Category_ID);
            if (!hasLink && db.groups.some(g => g.Group_ID === gc.Group_ID)) {
                db.group_category.push(gc);
                restoredAny = true;
            }
        });
        (bundle.budgets || []).forEach(b => {
            if (!b || !b.Budget_ID) return;
            if (!db.budgets.some(x => x.Budget_ID === b.Budget_ID)) {
                db.budgets.push(b);
                restoredAny = true;
            }
        });
    } else if (entityType === 'budget' && bundle.budget) {
        if (!db.budgets.some(b => b.Budget_ID === bundle.budget.Budget_ID)) {
            db.budgets.push(bundle.budget);
            restoredAny = true;
        }
    } else if (entityType === 'account' && bundle.account) {
        if (!db.accounts.some(a => a.Account_ID === bundle.account.Account_ID)) {
            db.accounts.push(bundle.account);
            restoredAny = true;
        }
    } else if (entityType === 'todo' && bundle.todo) {
        if (!db.todos.some(td => td.Todo_ID === bundle.todo.Todo_ID)) {
            db.todos.push(bundle.todo);
            restoredAny = true;
        }
    } else if (entityType === 'transaction' && bundle.transaction) {
        const txn = bundle.transaction;
        if (!db.transactions.some(t => t.Txn_ID === txn.Txn_ID)) {
            if (bundle.split_group && bundle.split_group.Split_Group_ID) {
                if (!Array.isArray(db.split_groups)) db.split_groups = [];
                if (!db.split_groups.some(sg => sg.Split_Group_ID === bundle.split_group.Split_Group_ID)) {
                    db.split_groups.push(bundle.split_group);
                }
            }
            db.transactions.push(txn);
            if (txn.Month && !appState.customMonths.includes(txn.Month)) {
                appState.customMonths.push(txn.Month);
                appState.customMonths.sort().reverse();
            }
            restoredAny = true;
        }
    }

    normalizeAndMigrateDatabase();
    return restoredAny;
}

function renderRecentlyDeleted() {
    const listEl = document.getElementById('recentlyDeletedList');
    const countEl = document.getElementById('recentlyDeletedCountBadge');
    const sizeEl = document.getElementById('recentlyDeletedSizePill');
    const emptyBtn = document.getElementById('emptyTrashBtn');
    const items = Array.isArray(db.recentlyDeleted) ? db.recentlyDeleted : [];

    if (countEl) countEl.textContent = `(${items.length})`;
    if (sizeEl) {
        const bytes = items.length ? getUtf8ByteLength(JSON.stringify(items)) : 0;
        sizeEl.textContent = `${(bytes / 1024).toFixed(1)} KB / 100 KB`;
    }
    if (emptyBtn) emptyBtn.disabled = items.length === 0;
    if (!listEl) return;

    if (items.length === 0) {
        listEl.innerHTML = `<div class="py-5 px-4 text-center text-slate-400 italic text-xs">Trash is empty. Deleted items appear here for one-click recovery.</div>`;
        return;
    }

    listEl.innerHTML = items.map(item => {
        const dt = item.deletedAt ? new Date(item.deletedAt).toLocaleString() : '';
        const safeId = escapeHtmlAttr(item.id);
        return `
            <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white hover:bg-slate-50 transition">
                <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 flex-wrap">
                        ${formatEntityTypeBadge(item.entityType)}
                        <span class="font-bold text-slate-800 text-xs truncate">${escapeHtmlAttr(item.label)}</span>
                    </div>
                    <div class="text-[11px] text-slate-500 mt-0.5 truncate">${escapeHtmlAttr(item.subtitle)}${dt ? ` • Deleted ${escapeHtmlAttr(dt)}` : ''}</div>
                </div>
                <button type="button" onclick="restoreRecentlyDeletedItem('${safeId}')" class="px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 rounded-lg font-bold text-[11px] transition shrink-0">↩ Restore</button>
            </div>
        `;
    }).join('');
}

function restoreRecentlyDeletedItem(rdId) {
    if (!Array.isArray(db.recentlyDeleted)) return;
    const idx = db.recentlyDeleted.findIndex(x => x.id === rdId);
    if (idx < 0) return;
    const item = db.recentlyDeleted[idx];
    pushUndoSnapshot(`Restored ${item.label}`);
    restoreEntityBundle(item.entityType, item.bundle);
    db.recentlyDeleted.splice(idx, 1);
    saveDataToLocal();
    populateDropdowns();
    renderAll();
}

function emptyRecentlyDeleted() {
    const items = Array.isArray(db.recentlyDeleted) ? db.recentlyDeleted : [];
    if (items.length === 0) return;
    if (!confirm(`Permanently empty Trash (${items.length} item${items.length === 1 ? '' : 's'})? You can still undo immediately during this session.`)) return;
    pushUndoSnapshot(`Emptied Trash (${items.length} item${items.length === 1 ? '' : 's'})`);
    db.recentlyDeleted = [];
    saveDataToLocal();
    renderAll();
}

// --- NON-DESTRUCTIVE BACKUP SCANNER FOR RECOVERABLE ITEMS ---
let backupScanState = null;

function describeBudgetForBundle(b, refDb) {
    if (!b) return 'Budget Rule';
    const amtStr = isPctIncomeRule(b) ? `${b.Amount}%` : fmtCurrency(b.Amount);
    let targetName = b.Target_Ref_ID || '';
    if (b.Scope_Level === 'Group') {
        const g = (refDb.groups || []).find(x => x.Group_ID === b.Target_Ref_ID);
        if (g) targetName = g.Name;
    } else {
        const c = (refDb.categories || []).find(x => x.Category_ID === b.Target_Ref_ID);
        if (c) targetName = c.Name;
    }
    return `${targetName} (${amtStr}, ${formatRuleTypeLabel(b.Rule_Type || b.Type || 'Each Month')})`;
}

function scanBackupForRecoverableItems() {
    const fileInput = document.getElementById('importFile');
    const file = fileInput && fileInput.files ? fileInput.files[0] : null;
    if (!file) return alert('Please select a JSON backup file first using the file picker above.');

    const reader = new FileReader();
    reader.onload = function(e) {
        try {
            const parsed = JSON.parse(e.target.result);
            if (!parsed || !Array.isArray(parsed.accounts) || !Array.isArray(parsed.transactions)) {
                return alert('Invalid backup file structure.');
            }

            const liveGroupIds = new Set(db.groups.map(g => g.Group_ID));
            const liveCatIds = new Set(db.categories.map(c => c.Category_ID));
            const liveBudgIds = new Set(db.budgets.map(b => b.Budget_ID));
            const liveAccIds = new Set(db.accounts.map(a => a.Account_ID));
            const liveTodoIds = new Set(db.todos.map(td => td.Todo_ID));
            const liveTxnIds = new Set(db.transactions.map(t => t.Txn_ID));

            const fromTrash = [];
            (Array.isArray(parsed.recentlyDeleted) ? parsed.recentlyDeleted : []).forEach((rd, i) => {
                if (!rd || !rd.entityType || !rd.bundle) return;
                fromTrash.push({
                    scanId: `trash_${i}_${rd.id || i}`,
                    entityType: rd.entityType,
                    label: rd.label || 'Deleted Item',
                    subtitle: (rd.subtitle || '') + (rd.deletedAt ? ` • Deleted ${new Date(rd.deletedAt).toLocaleDateString()}` : ''),
                    bundle: rd.bundle,
                    restored: false
                });
            });

            const missingActive = [];
            (parsed.groups || []).forEach((g, i) => {
                if (!g || !g.Group_ID || liveGroupIds.has(g.Group_ID)) return;
                const links = (parsed.group_category || []).filter(gc => gc.Group_ID === g.Group_ID);
                const budgs = (parsed.budgets || []).filter(b => b.Target_Ref_ID === g.Group_ID);
                missingActive.push({
                    scanId: `grp_${i}_${g.Group_ID}`,
                    entityType: 'group',
                    label: `${g.Goal === 'Yes' ? '🎯 ' : ''}${g.Name || g.Group_ID}`,
                    subtitle: `ID: ${g.Group_ID} • ${g.Impact || 'personal'} • ${links.length} link(s), ${budgs.length} budget rule(s)`,
                    bundle: { group: g, group_category: links, budgets: budgs },
                    restored: false
                });
            });

            (parsed.categories || []).forEach((c, i) => {
                if (!c || !c.Category_ID || liveCatIds.has(c.Category_ID)) return;
                const links = (parsed.group_category || []).filter(gc => gc.Category_ID === c.Category_ID);
                const budgs = (parsed.budgets || []).filter(b => b.Target_Ref_ID === c.Category_ID);
                const parentGrp = links[0] ? (parsed.groups || []).find(g => g.Group_ID === links[0].Group_ID) : null;
                missingActive.push({
                    scanId: `cat_${i}_${c.Category_ID}`,
                    entityType: 'category',
                    label: c.Name || c.Category_ID,
                    subtitle: `ID: ${c.Category_ID}${parentGrp ? ` • Parent: ${parentGrp.Name}` : ''} • ${budgs.length} budget rule(s)`,
                    bundle: { category: c, group_category: links, budgets: budgs },
                    restored: false
                });
            });

            (parsed.budgets || []).forEach((b, i) => {
                if (!b || !b.Budget_ID || liveBudgIds.has(b.Budget_ID)) return;
                missingActive.push({
                    scanId: `budg_${i}_${b.Budget_ID}`,
                    entityType: 'budget',
                    label: describeBudgetForBundle(b, parsed),
                    subtitle: `ID: ${b.Budget_ID} • ${b.Start_Month || 'All-time'} → ${b.Target_Month || 'Continuous'}`,
                    bundle: { budget: b },
                    restored: false
                });
            });

            (parsed.accounts || []).forEach((a, i) => {
                if (!a || !a.Account_ID || liveAccIds.has(a.Account_ID)) return;
                missingActive.push({
                    scanId: `acc_${i}_${a.Account_ID}`,
                    entityType: 'account',
                    label: `${a.Name || a.Account_ID} (${a.Type || 'Account'})`,
                    subtitle: `ID: ${a.Account_ID} • Balance: ${fmtCurrency(a.Balance)}`,
                    bundle: { account: a },
                    restored: false
                });
            });

            (parsed.todos || []).forEach((td, i) => {
                if (!td || !td.Todo_ID || liveTodoIds.has(td.Todo_ID)) return;
                missingActive.push({
                    scanId: `todo_${i}_${td.Todo_ID}`,
                    entityType: 'todo',
                    label: td.Task || td.Todo_ID,
                    subtitle: `${td.Type || 'General'} • Priority: ${td.Priority || 'Medium'}${td.Due_Date ? ` • Due ${td.Due_Date}` : ''}`,
                    bundle: { todo: td },
                    restored: false
                });
            });

            (parsed.transactions || []).forEach((t, i) => {
                if (!t || !t.Txn_ID || liveTxnIds.has(t.Txn_ID)) return;
                const sg = t.Split_Group_ID ? ((parsed.split_groups || []).find(x => x.Split_Group_ID === t.Split_Group_ID) || null) : null;
                missingActive.push({
                    scanId: `txn_${i}_${t.Txn_ID}`,
                    entityType: 'transaction',
                    label: `${t.Merchant || 'Transaction'} (${fmtCurrency(t.Amount)})`,
                    subtitle: `${t.Date || t.Month || ''} • ${t.Account_ID || ''} • ID: ${t.Txn_ID}${t.Include !== '1' ? ' • Ignored' : ''}`,
                    bundle: { transaction: t, split_group: sg },
                    restored: false
                });
            });

            backupScanState = {
                filename: file.name,
                fromTrash,
                missingActive
            };

            const filterEl = document.getElementById('backupScanFilterInput');
            if (filterEl) filterEl.value = '';
            renderBackupScanResults();
            document.getElementById('backupScanModal').classList.remove('hidden');
            document.getElementById('backupScanModal').classList.add('flex');
        } catch (err) {
            console.error('Backup scan failed:', err);
            alert('Error parsing JSON backup file.');
        }
    };
    reader.readAsText(file);
}

function renderBackupScanResults() {
    if (!backupScanState) return;
    const container = document.getElementById('backupScanResultsContainer');
    const summaryEl = document.getElementById('backupScanSummary');
    const countPill = document.getElementById('backupScanCountPill');
    const q = (document.getElementById('backupScanFilterInput')?.value || '').toLowerCase().trim();

    const matches = (item) => !q ||
        (item.label || '').toLowerCase().includes(q) ||
        (item.subtitle || '').toLowerCase().includes(q) ||
        (item.entityType || '').toLowerCase().includes(q);

    const trashFiltered = backupScanState.fromTrash.filter(matches);
    const activeFiltered = backupScanState.missingActive.filter(matches);
    const totalPending = [...backupScanState.fromTrash, ...backupScanState.missingActive].filter(x => !x.restored).length;

    if (summaryEl) {
        summaryEl.textContent = `Scanned "${backupScanState.filename}" (non-destructive) — ${backupScanState.fromTrash.length} in backup Trash, ${backupScanState.missingActive.length} active item(s) missing from live DB.`;
    }
    if (countPill) countPill.textContent = `${totalPending} recoverable`;

    const renderList = (items, sourceKey, emptyText) => {
        if (items.length === 0) {
            return `<div class="py-4 px-3 text-center text-slate-400 italic text-xs">${emptyText}</div>`;
        }
        return items.map(item => {
            const safeId = escapeHtmlAttr(item.scanId);
            const btnHtml = item.restored
                ? `<span class="px-2.5 py-1 rounded-lg bg-emerald-100 text-emerald-800 font-bold text-[11px] shrink-0">✓ Restored</span>`
                : `<button type="button" onclick="restoreBackupScanItem('${sourceKey}', '${safeId}')" class="px-2.5 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 border border-indigo-200 rounded-lg font-bold text-[11px] transition shrink-0">↩ Restore</button>`;
            return `
                <div class="px-3.5 py-2.5 flex items-center justify-between gap-3 bg-white hover:bg-slate-50 transition ${item.restored ? 'opacity-60' : ''}">
                    <div class="min-w-0 flex-1">
                        <div class="flex items-center gap-2 flex-wrap">
                            ${formatEntityTypeBadge(item.entityType)}
                            <span class="font-bold text-slate-800 text-xs truncate">${escapeHtmlAttr(item.label)}</span>
                        </div>
                        <div class="text-[11px] text-slate-500 mt-0.5 truncate">${escapeHtmlAttr(item.subtitle)}</div>
                    </div>
                    ${btnHtml}
                </div>
            `;
        }).join('');
    };

    container.innerHTML = `
        <div class="border border-slate-200 rounded-xl overflow-hidden">
            <div class="px-3.5 py-2 bg-slate-100 border-b border-slate-200 flex items-center justify-between">
                <span class="font-bold text-slate-800 text-xs">1. Backup File's Recently Deleted (${trashFiltered.length})</span>
                <span class="text-[10px] text-slate-500">From backup's persisted Trash</span>
            </div>
            <div class="divide-y divide-slate-100">${renderList(trashFiltered, 'fromTrash', 'No Recently Deleted items in this backup file (older backups have none).')}</div>
        </div>
        <div class="border border-indigo-200 rounded-xl overflow-hidden">
            <div class="px-3.5 py-2 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between">
                <span class="font-bold text-indigo-950 text-xs">2. Active Items in Backup Missing from Live DB (${activeFiltered.length})</span>
                <span class="text-[10px] text-indigo-700">Cherry-pick restore without overwriting live data</span>
            </div>
            <div class="divide-y divide-slate-100">${renderList(activeFiltered, 'missingActive', 'No missing active items found — your live DB already contains all items from this backup.')}</div>
        </div>
    `;
}

function restoreBackupScanItem(sourceKey, scanId) {
    if (!backupScanState || !Array.isArray(backupScanState[sourceKey])) return;
    const item = backupScanState[sourceKey].find(x => x.scanId === scanId);
    if (!item || item.restored) return;
    pushUndoSnapshot(`Restored ${item.label} from backup`);
    restoreEntityBundle(item.entityType, item.bundle);
    item.restored = true;
    saveDataToLocal();
    populateDropdowns();
    renderAll();
    renderBackupScanResults();
}

function closeBackupScanModal() {
    backupScanState = null;
    document.getElementById('backupScanModal').classList.add('hidden');
    document.getElementById('backupScanModal').classList.remove('flex');
}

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
let isDemoSandbox = false;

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

function normalizeTaxRateDecimal(raw) {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return 0;
    const dec = num > 1 ? (num / 100) : num;
    return Math.min(0.6, Math.round(dec * 10000) / 10000);
}

function getScopeTaxSettings(scope) {
    const key = (scope || '').toString().toLowerCase() === 'business' ? 'Business' : 'Personal';
    const raw = (db.taxSettings && db.taxSettings[key]) ? db.taxSettings[key] : {};
    return {
        targetRate: normalizeTaxRateDecimal(raw.targetRate),
        directTaxCategoryId: raw.directTaxCategoryId || null
    };
}

function getTargetEffectiveTaxRate(scope) {
    const sc = scope || (typeof activeScope !== 'undefined' ? activeScope : 'personal');
    if (sc === 'all') {
        const p = getScopeTaxSettings('personal').targetRate;
        const b = getScopeTaxSettings('business').targetRate;
        return Math.round((p > 0 ? p : b) * 10000) / 100;
    }
    return Math.round(getScopeTaxSettings(sc).targetRate * 10000) / 100;
}

function isDirectTaxCategoryId(catId) {
    if (!catId) return false;
    const pId = getScopeTaxSettings('personal').directTaxCategoryId;
    const bId = getScopeTaxSettings('business').directTaxCategoryId;
    return catId === pId || catId === bId;
}

function jumpToAdminTaxRate() {
    if (typeof openTaxSettingsModal === 'function') openTaxSettingsModal();
}

function checkBackupStatus() {
    const banner = document.getElementById('backupNagBanner');
    const textEl = document.getElementById('backupNagText');
    const th = getBackupThresholds();

    renderBackupThresholdControls(false);
    if (!banner || !textEl) return;
    if (isDemoSandbox) {
        banner.classList.add('hidden');
        banner.classList.remove('flex');
        return;
    }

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
    if (isDemoSandbox) {
        db.lastModified = Date.now();
        return true;
    }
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

    const blob = new Blob([JSON.stringify(db)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute("href", url);
    downloadAnchorNode.setAttribute("download", `ktbudget_backup_${localDate}${alpha}.json`);
    
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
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
                clearUndoStack();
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
    pushUndoSnapshot(isChecked ? 'Enabled Merchant Hints' : 'Disabled Merchant Hints');
    db.useCategorizationHints = Boolean(isChecked);
    saveDataToLocal();
    updateSavedRulesBadge();
}
function clearSavedMerchantHints() {
    if (confirm('Clear all saved Merchant Rules / AI categorization hints? (Your Accounts, Groups, Categories, Budgets, and Transactions will not be touched.)')) {
        pushUndoSnapshot('Cleared Merchant Hints');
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
        pushUndoSnapshot(`Wiped ${txnCount} transaction(s)`);
        db.transactions = [];
        db.split_groups = [];
        pendingImports = [];
        bulkSelectedIds.clear();
        saveDataToLocal();
        populateDropdowns();
        renderAll();
        updateSavedRulesBadge();
        alert(`Transactions wiped! Your structure and ${ruleCount} merchant categorization hints remain intact.`);
    }
}

function wipeAllData() {
    if (confirm("⚠️ WARNING: This will permanently delete ALL local data (including Accounts, Groups, Categories, Budgets, and Transactions) and restore the initial demo state.\n\nPlease ensure you have downloaded a backup if you wish to keep your current data.\n\nProceed with Full Factory Reset?")) {
        clearUndoStack();
        localStorage.removeItem(STORAGE_KEY);
        alert("Data wiped successfully. The app will now reload into Demo mode.");
        location.reload();
    }
}

function buildDemoDatabase(yearStr) {
    const currYear = yearStr || String(new Date().getFullYear());
    const janMo = `${currYear}-01`;
    const febMo = `${currYear}-02`;

    return {
        groups: [
            { Group_ID: 'G_NEC', Name: '1. Necessities', Class: 'Expense', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_WANTS', Name: '2. Wants', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_INC', Name: '3. Personal Income', Class: 'Income', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_TRF', Name: '4. Transfers', Class: 'Transfer', Type: 'Flexible', Impact: 'personal', Budget: 'No', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_BIZ_INC', Name: '5. Side Business Income', Class: 'Income', Type: 'Flexible', Impact: 'business', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_BIZ_OP', Name: '6. Side Business Operating', Class: 'Expense', Type: 'Flexible', Impact: 'business', Budget: 'Yes', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_INV', Name: '7. Investigate', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'No', Goal: 'No', Goal_Mode: '', isInflow: false },
            { Group_ID: 'G_GOAL_HOME', Name: 'Home Projects', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'Yes', Goal_Mode: 'cap', isInflow: false, Description: 'Spending cap for annual home upgrades', Linked_Account: 'Checking_1' },
            { Group_ID: 'G_GOAL_EMERG', Name: 'Emergency & Travel Reserve', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'Yes', Goal_Mode: 'save_up', isInflow: false, Description: 'Monthly save-up transfer into High-Yield Savings', Linked_Account: 'Savings_1' },
            { Group_ID: 'G_GOAL_LOAN', Name: 'Family Loan Payback', Class: 'Expense', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', Goal: 'Yes', Goal_Mode: 'repayment', isInflow: true, Description: 'Tracks negative inflow repayments against family loan', Linked_Account: 'Checking_1' }
        ],
        categories: [
            { Category_ID: 'C_HOUSE', Name: 'Housing & Mortgage', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_GROC', Name: 'Groceries', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_UTIL', Name: 'Utilities & Internet', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_FUEL', Name: 'Fuel & Auto', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_INS', Name: 'Insurance & Health', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_PTAX', Name: 'Personal Estimated Tax', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_DIN', Name: 'Dining & Coffee', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_SHOP', Name: 'Shopping & Household', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_SUBS', Name: 'Subscriptions & Media', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_ENT', Name: 'Entertainment & Fun', Type: 'Flexible', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_W2_A', Name: 'Spouse A W-2 Payroll', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'fixed', defaultWithholdingValue: 1575 },
            { Category_ID: 'C_W2_B', Name: 'Spouse B W-2 Payroll', Type: 'Fixed', Impact: 'personal', Budget: 'Yes', defaultWithholdingMode: 'fixed', defaultWithholdingValue: 540 },
            { Category_ID: 'C_CCPAY', Name: 'Credit Card AutoPay', Type: 'Flexible', Impact: 'personal', Budget: 'No', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_SAVTRF', Name: 'Savings Transfer', Type: 'Flexible', Impact: 'personal', Budget: 'No', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_BIZ_REV', Name: 'Consulting / 1099 Revenue', Type: 'Flexible', Impact: 'business', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_BIZ_SUP', Name: 'Business Supplies & Software', Type: 'Flexible', Impact: 'business', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_BTAX', Name: 'Business Estimated Tax Reserve', Type: 'Flexible', Impact: 'business', Budget: 'Yes', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 },
            { Category_ID: 'C_UNCAT', Name: 'Uncategorized Review', Type: 'Flexible', Impact: 'personal', Budget: 'No', defaultWithholdingMode: 'none', defaultWithholdingValue: 0 }
        ],
        group_category: [
            { GC_ID: 'GC_1', Group_ID: 'G_NEC', Category_ID: 'C_HOUSE', Display_Label: '1. Necessities::Housing & Mortgage' },
            { GC_ID: 'GC_2', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Display_Label: '1. Necessities::Groceries' },
            { GC_ID: 'GC_3', Group_ID: 'G_NEC', Category_ID: 'C_UTIL', Display_Label: '1. Necessities::Utilities & Internet' },
            { GC_ID: 'GC_4', Group_ID: 'G_NEC', Category_ID: 'C_FUEL', Display_Label: '1. Necessities::Fuel & Auto' },
            { GC_ID: 'GC_5', Group_ID: 'G_NEC', Category_ID: 'C_INS', Display_Label: '1. Necessities::Insurance & Health' },
            { GC_ID: 'GC_6', Group_ID: 'G_NEC', Category_ID: 'C_PTAX', Display_Label: '1. Necessities::Personal Estimated Tax' },
            { GC_ID: 'GC_7', Group_ID: 'G_WANTS', Category_ID: 'C_DIN', Display_Label: '2. Wants::Dining & Coffee' },
            { GC_ID: 'GC_8', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Display_Label: '2. Wants::Shopping & Household' },
            { GC_ID: 'GC_9', Group_ID: 'G_WANTS', Category_ID: 'C_SUBS', Display_Label: '2. Wants::Subscriptions & Media' },
            { GC_ID: 'GC_10', Group_ID: 'G_WANTS', Category_ID: 'C_ENT', Display_Label: '2. Wants::Entertainment & Fun' },
            { GC_ID: 'GC_11', Group_ID: 'G_INC', Category_ID: 'C_W2_A', Display_Label: '3. Personal Income::Spouse A W-2 Payroll' },
            { GC_ID: 'GC_12', Group_ID: 'G_INC', Category_ID: 'C_W2_B', Display_Label: '3. Personal Income::Spouse B W-2 Payroll' },
            { GC_ID: 'GC_13', Group_ID: 'G_TRF', Category_ID: 'C_CCPAY', Display_Label: '4. Transfers::Credit Card AutoPay' },
            { GC_ID: 'GC_14', Group_ID: 'G_TRF', Category_ID: 'C_SAVTRF', Display_Label: '4. Transfers::Savings Transfer' },
            { GC_ID: 'GC_15', Group_ID: 'G_BIZ_INC', Category_ID: 'C_BIZ_REV', Display_Label: '5. Side Business Income::Consulting / 1099 Revenue' },
            { GC_ID: 'GC_16', Group_ID: 'G_BIZ_OP', Category_ID: 'C_BIZ_SUP', Display_Label: '6. Side Business Operating::Business Supplies & Software' },
            { GC_ID: 'GC_17', Group_ID: 'G_BIZ_OP', Category_ID: 'C_BTAX', Display_Label: '6. Side Business Operating::Business Estimated Tax Reserve' },
            { GC_ID: 'GC_18', Group_ID: 'G_INV', Category_ID: 'C_UNCAT', Display_Label: '7. Investigate::Uncategorized Review' }
        ],
        accounts: [
            { Account_ID: 'Checking_1', Name: 'Primary Checking', Type: 'Payment', Balance: '8450.00' },
            { Account_ID: 'Savings_1', Name: 'High-Yield Savings', Type: 'Savings', Balance: '18500.00' },
            { Account_ID: 'Visa_CC', Name: 'Everyday Rewards Visa', Type: 'CCard', Balance: '1420.50' },
            { Account_ID: 'Mastercard_CC', Name: 'Travel & Dining Mastercard', Type: 'CCard', Balance: '685.20' },
            { Account_ID: 'Store_CC', Name: 'Prime Store Card', Type: 'CCard', Balance: '312.40' },
            { Account_ID: 'PayPal_1', Name: 'PayPal', Type: 'Payment', Balance: '145.00' },
            { Account_ID: 'Biz_Checking', Name: 'Side Business Checking', Type: 'Income', Balance: '3240.00' }
        ],
        budgets: [
            { Budget_ID: 'B_001', Scope_Level: 'Category', Target_Ref_ID: 'C_HOUSE', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 2250, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Principal, interest, escrow' },
            { Budget_ID: 'B_002', Scope_Level: 'Category', Target_Ref_ID: 'C_GROC', Priority_Type: 'Necessity', Rule_Type: 'Annual', Amount: 10800, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Averages $900/mo' },
            { Budget_ID: 'B_003', Scope_Level: 'Category', Target_Ref_ID: 'C_UTIL', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 360, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Electric, gas, water, fiber' },
            { Budget_ID: 'B_004', Scope_Level: 'Category', Target_Ref_ID: 'C_FUEL', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 300, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Gas & routine maintenance' },
            { Budget_ID: 'B_005', Scope_Level: 'Category', Target_Ref_ID: 'C_INS', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 680, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Auto, home & dental/medical' },
            { Budget_ID: 'B_006', Scope_Level: 'Category', Target_Ref_ID: 'C_DIN', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: 480, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Restaurants, takeout & coffee' },
            { Budget_ID: 'B_007', Scope_Level: 'Category', Target_Ref_ID: 'C_SHOP', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: 620, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Household goods & online orders' },
            { Budget_ID: 'B_008', Scope_Level: 'Category', Target_Ref_ID: 'C_SUBS', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: 145, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Streaming, cloud & memberships' },
            { Budget_ID: 'B_009', Scope_Level: 'Category', Target_Ref_ID: 'C_ENT', Priority_Type: 'Want', Rule_Type: 'Each Month', Amount: 320, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Concerts, movies & weekend outings' },
            { Budget_ID: 'B_010', Scope_Level: 'Category', Target_Ref_ID: 'C_W2_A', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 5925, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: '$7,500 gross − $1,575 withheld (Path A)' },
            { Budget_ID: 'B_011', Scope_Level: 'Category', Target_Ref_ID: 'C_W2_B', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 2460, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: '$3,000 gross − $540 withheld (Path A)' },
            { Budget_ID: 'B_012', Scope_Level: 'Category', Target_Ref_ID: 'C_BIZ_REV', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 1167, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Untaxed 1099 / Side Business income (Path B)' },
            { Budget_ID: 'B_013', Scope_Level: 'Category', Target_Ref_ID: 'C_BIZ_SUP', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 180, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Software tools & client supplies' },
            { Budget_ID: 'B_014', Scope_Level: 'Category', Target_Ref_ID: 'C_BTAX', Priority_Type: 'Necessity', Rule_Type: 'pct_income', Amount: 25, Start_Month: janMo, Target_Month: '', Source_Scope: 'Category', Source_Ref_ID: 'C_BIZ_REV', Is_Demo: '1', Notes: '25% estimated tax reserve on 1099 Side Business' },
            { Budget_ID: 'B_015', Scope_Level: 'Group', Target_Ref_ID: 'G_GOAL_HOME', Priority_Type: 'Want', Rule_Type: 'total_target', Amount: 5000, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Total cap for home projects this year', Linked_Account: 'Checking_1' },
            { Budget_ID: 'B_016', Scope_Level: 'Group', Target_Ref_ID: 'G_GOAL_EMERG', Priority_Type: 'Necessity', Rule_Type: 'Each Month', Amount: 500, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Monthly Save-Up goal contribution', Linked_Account: 'Savings_1' },
            { Budget_ID: 'B_017', Scope_Level: 'Group', Target_Ref_ID: 'G_GOAL_LOAN', Priority_Type: 'Necessity', Rule_Type: 'total_target', Amount: 2000, Start_Month: janMo, Target_Month: '', Is_Demo: '1', Notes: 'Tracks repayments (negative inflows)', Linked_Account: 'Checking_1' }
        ],
        goals: [],
        split_groups: [
            { Split_Group_ID: 'SG_DEMO_1', Original_Total: 214.60, Date: `${febMo}-08`, Account_ID: 'Visa_CC', Merchant: 'Superstore Market' },
            { Split_Group_ID: 'SG_DEMO_2', Original_Total: 64.40, Date: `${febMo}-15`, Account_ID: 'Mastercard_CC', Merchant: 'Corner Fuel & Market' }
        ],
        transactions: [
            // === JANUARY ===
            { Txn_ID: 'T101', Date: `${janMo}-02`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Acme Corp Payroll (Spouse A)', Group_ID: 'G_INC', Category_ID: 'C_W2_A', Amount: 5925.00, Tax_Withheld: 1575.00, Include: '1' },
            { Txn_ID: 'T102', Date: `${janMo}-02`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Northstar Health Payroll (Spouse B)', Group_ID: 'G_INC', Category_ID: 'C_W2_B', Amount: 2460.00, Tax_Withheld: 540.00, Include: '1' },
            { Txn_ID: 'T103', Date: `${janMo}-05`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Lakeview Mortgage Servicing', Group_ID: 'G_NEC', Category_ID: 'C_HOUSE', Amount: 2250.00, Include: '1' },
            { Txn_ID: 'T104', Date: `${janMo}-08`, Month: janMo, Account_ID: 'Visa_CC', Merchant: 'Fresh Market Groceries', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Amount: 865.40, Include: '1' },
            { Txn_ID: 'T105', Date: `${janMo}-10`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Metro Electric, Gas & Fiber', Group_ID: 'G_NEC', Category_ID: 'C_UTIL', Amount: 352.80, Include: '1' },
            { Txn_ID: 'T106', Date: `${janMo}-12`, Month: janMo, Account_ID: 'Mastercard_CC', Merchant: 'Corner Fuel Station', Group_ID: 'G_NEC', Category_ID: 'C_FUEL', Amount: 274.50, Include: '1' },
            { Txn_ID: 'T107', Date: `${janMo}-14`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Harbor Mutual Insurance', Group_ID: 'G_NEC', Category_ID: 'C_INS', Amount: 680.00, Include: '1' },
            { Txn_ID: 'T108', Date: `${janMo}-15`, Month: janMo, Account_ID: 'Biz_Checking', Merchant: 'Client Retainer Invoice #104', Group_ID: 'G_BIZ_INC', Category_ID: 'C_BIZ_REV', Amount: 1167.00, Include: '1' },
            { Txn_ID: 'T109', Date: `${janMo}-16`, Month: janMo, Account_ID: 'Biz_Checking', Merchant: 'Cloud Design Suite & Supplies', Group_ID: 'G_BIZ_OP', Category_ID: 'C_BIZ_SUP', Amount: 158.00, Include: '1' },
            { Txn_ID: 'T110', Date: `${janMo}-18`, Month: janMo, Account_ID: 'Mastercard_CC', Merchant: 'Bistro & Local Coffee', Group_ID: 'G_WANTS', Category_ID: 'C_DIN', Amount: 462.30, Include: '1' },
            { Txn_ID: 'T111', Date: `${janMo}-19`, Month: janMo, Account_ID: 'Store_CC', Merchant: 'Online Marketplace (Household Goods)', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Amount: 585.00, Include: '1' },
            { Txn_ID: 'T112', Date: `${janMo}-20`, Month: janMo, Account_ID: 'PayPal_1', Merchant: 'Streaming & Cloud Bundle', Group_ID: 'G_WANTS', Category_ID: 'C_SUBS', Amount: 142.00, Include: '1' },
            { Txn_ID: 'T113', Date: `${janMo}-22`, Month: janMo, Account_ID: 'Mastercard_CC', Merchant: 'Downtown Theater & Tickets', Group_ID: 'G_WANTS', Category_ID: 'C_ENT', Amount: 295.00, Include: '1' },
            { Txn_ID: 'T114', Date: `${janMo}-24`, Month: janMo, Account_ID: 'Savings_1', Merchant: 'Monthly Emergency Reserve Contribution', Group_ID: 'G_GOAL_EMERG', Category_ID: '', Amount: 500.00, Include: '1' },
            { Txn_ID: 'T115', Date: `${janMo}-25`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Family Loan Repayment (Jan)', Group_ID: 'G_GOAL_LOAN', Category_ID: '', Amount: -250.00, Include: '1' },
            { Txn_ID: 'T116', Date: `${janMo}-28`, Month: janMo, Account_ID: 'Checking_1', Merchant: 'Everyday Rewards Visa AutoPay', Group_ID: 'G_TRF', Category_ID: 'C_CCPAY', Amount: 1350.00, Include: '1' },

            // === FEBRUARY (SELECTED DEMO MONTH) ===
            { Txn_ID: 'T201', Date: `${febMo}-02`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Acme Corp Payroll (Spouse A)', Group_ID: 'G_INC', Category_ID: 'C_W2_A', Amount: 5925.00, Tax_Withheld: 1575.00, Include: '1' },
            { Txn_ID: 'T202', Date: `${febMo}-02`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Northstar Health Payroll (Spouse B)', Group_ID: 'G_INC', Category_ID: 'C_W2_B', Amount: 2460.00, Tax_Withheld: 540.00, Include: '1' },
            { Txn_ID: 'T203', Date: `${febMo}-05`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Lakeview Mortgage Servicing', Group_ID: 'G_NEC', Category_ID: 'C_HOUSE', Amount: 2250.00, Include: '1' },
            { Txn_ID: 'T204', Date: `${febMo}-06`, Month: febMo, Account_ID: 'Visa_CC', Merchant: 'Fresh Market Groceries', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Amount: 732.10, Include: '1' },
            { Txn_ID: 'T205-A', Date: `${febMo}-08`, Month: febMo, Account_ID: 'Visa_CC', Merchant: 'Superstore Market (Groceries)', Group_ID: 'G_NEC', Category_ID: 'C_GROC', Amount: 148.20, Include: '1', Split_Group_ID: 'SG_DEMO_1' },
            { Txn_ID: 'T205-B', Date: `${febMo}-08`, Month: febMo, Account_ID: 'Visa_CC', Merchant: 'Superstore Market (Household)', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Amount: 66.40, Include: '1', Split_Group_ID: 'SG_DEMO_1' },
            { Txn_ID: 'T206', Date: `${febMo}-10`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Metro Electric, Gas & Fiber', Group_ID: 'G_NEC', Category_ID: 'C_UTIL', Amount: 368.40, Include: '1' },
            { Txn_ID: 'T207', Date: `${febMo}-12`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Harbor Mutual Insurance', Group_ID: 'G_NEC', Category_ID: 'C_INS', Amount: 680.00, Include: '1' },
            { Txn_ID: 'T208', Date: `${febMo}-13`, Month: febMo, Account_ID: 'Biz_Checking', Merchant: 'Client Retainer Invoice #105', Group_ID: 'G_BIZ_INC', Category_ID: 'C_BIZ_REV', Amount: 1167.00, Include: '1' },
            { Txn_ID: 'T209', Date: `${febMo}-14`, Month: febMo, Account_ID: 'Biz_Checking', Merchant: 'Office & Client Supplies', Group_ID: 'G_BIZ_OP', Category_ID: 'C_BIZ_SUP', Amount: 164.50, Include: '1' },
            { Txn_ID: 'T210-A', Date: `${febMo}-15`, Month: febMo, Account_ID: 'Mastercard_CC', Merchant: 'Corner Fuel & Market (Fuel)', Group_ID: 'G_NEC', Category_ID: 'C_FUEL', Amount: 52.10, Include: '1', Split_Group_ID: 'SG_DEMO_2' },
            { Txn_ID: 'T210-B', Date: `${febMo}-15`, Month: febMo, Account_ID: 'Mastercard_CC', Merchant: 'Corner Fuel & Market (Snacks)', Group_ID: 'G_WANTS', Category_ID: 'C_DIN', Amount: 12.30, Include: '1', Split_Group_ID: 'SG_DEMO_2' },
            { Txn_ID: 'T211', Date: `${febMo}-16`, Month: febMo, Account_ID: 'Mastercard_CC', Merchant: 'Mid-Month Fuel Fill-Up', Group_ID: 'G_NEC', Category_ID: 'C_FUEL', Amount: 228.00, Include: '1' },
            { Txn_ID: 'T212', Date: `${febMo}-17`, Month: febMo, Account_ID: 'Mastercard_CC', Merchant: 'Neighborhood Bistro & Takeout', Group_ID: 'G_WANTS', Category_ID: 'C_DIN', Amount: 472.50, Include: '1' },
            { Txn_ID: 'T213', Date: `${febMo}-18`, Month: febMo, Account_ID: 'Store_CC', Merchant: 'Online Marketplace (Home & Kitchen)', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Amount: 562.00, Include: '1' },
            { Txn_ID: 'T214', Date: `${febMo}-19`, Month: febMo, Account_ID: 'Store_CC', Merchant: 'Online Marketplace Return (Refund)', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Amount: -38.50, Include: '1' },
            { Txn_ID: 'T215', Date: `${febMo}-20`, Month: febMo, Account_ID: 'PayPal_1', Merchant: 'Streaming & Cloud Bundle', Group_ID: 'G_WANTS', Category_ID: 'C_SUBS', Amount: 145.00, Include: '1' },
            { Txn_ID: 'T216', Date: `${febMo}-21`, Month: febMo, Account_ID: 'PayPal_1', Merchant: 'Weekend Concert Tickets', Group_ID: 'G_WANTS', Category_ID: 'C_ENT', Amount: 318.00, Include: '1' },
            { Txn_ID: 'T217', Date: `${febMo}-22`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Hardware Supply (Deck Lighting)', Group_ID: 'G_GOAL_HOME', Category_ID: '', Amount: 640.00, Include: '1' },
            { Txn_ID: 'T218', Date: `${febMo}-23`, Month: febMo, Account_ID: 'Savings_1', Merchant: 'Monthly Emergency Reserve Contribution', Group_ID: 'G_GOAL_EMERG', Category_ID: '', Amount: 500.00, Include: '1' },
            { Txn_ID: 'T219', Date: `${febMo}-24`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Family Loan Repayment (Feb)', Group_ID: 'G_GOAL_LOAN', Category_ID: '', Amount: -250.00, Include: '1' },
            { Txn_ID: 'T220', Date: `${febMo}-25`, Month: febMo, Account_ID: 'Visa_CC', Merchant: 'Mystery Merchant Charge #8841', Group_ID: 'G_INV', Category_ID: 'C_UNCAT', Amount: 47.80, Include: '1' },
            { Txn_ID: 'T221', Date: `${febMo}-26`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Everyday Rewards Visa AutoPay', Group_ID: 'G_TRF', Category_ID: 'C_CCPAY', Amount: 1420.50, Include: '1' },
            { Txn_ID: 'T222', Date: `${febMo}-27`, Month: febMo, Account_ID: 'Checking_1', Merchant: 'Transfer to High-Yield Savings', Group_ID: 'G_TRF', Category_ID: 'C_SAVTRF', Amount: 1000.00, Include: '1' },
            { Txn_ID: 'T223', Date: `${febMo}-27`, Month: febMo, Account_ID: 'Store_CC', Merchant: 'Duplicate Pending Test (Ignored)', Group_ID: 'G_WANTS', Category_ID: 'C_SHOP', Amount: 24.99, Include: '0' }
        ],
        todos: [
            { Todo_ID: 'TD_1', Task: 'Verify Q1 Side Business estimated tax transfer ($583.50 accrued Jan–Feb)', Type: 'Tax', Due_Date: `${currYear}-04-15`, Priority: 'High', Completed: '0' },
            { Todo_ID: 'TD_2', Task: 'Match Prime Store Card orders using AI Receipt Match', Type: 'Budgeting', Due_Date: `${febMo}-28`, Priority: 'Medium', Completed: '0' },
            { Todo_ID: 'TD_3', Task: 'Review annual auto & home insurance renewal quotes', Type: 'Personal', Due_Date: `${currYear}-03-15`, Priority: 'Low', Completed: '0' }
        ],
        taxSettings: {
            Personal: { targetRate: 0.20, directTaxCategoryId: 'C_PTAX' },
            Business: { targetRate: 0.25, directTaxCategoryId: 'C_BTAX' }
        }
    };
}

function getDemoData(table) {
    const demo = buildDemoDatabase();
    return demo[table.replace('.csv', '')] || [];
}

function syncDemoSandboxUI() {
    const banner = document.getElementById('demoSandboxBanner');
    if (banner) {
        banner.classList.toggle('hidden', !isDemoSandbox);
        banner.classList.toggle('flex', isDemoSandbox);
    }
    const btn = document.getElementById('demoModeToggleBtn');
    if (btn) {
        if (isDemoSandbox) {
            btn.textContent = '↩ Exit Demo & Resume My Budget';
            btn.className = 'bg-slate-900 hover:bg-slate-800 text-white font-bold text-xs px-4 py-2.5 rounded-lg shadow-sm transition shrink-0 whitespace-nowrap';
        } else {
            btn.textContent = '🧪 Launch Demo Mode';
            btn.className = 'bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs px-4 py-2.5 rounded-lg shadow-sm transition shrink-0 whitespace-nowrap';
        }
    }
}

function enterDemoSandbox() {
    const currYear = String(new Date().getFullYear());
    const janMo = `${currYear}-01`;
    const febMo = `${currYear}-02`;

    isDemoSandbox = true;
    const demo = buildDemoDatabase(currYear);
    db = {
        groups: demo.groups,
        categories: demo.categories,
        group_category: demo.group_category,
        accounts: demo.accounts,
        budgets: demo.budgets,
        goals: [],
        todos: demo.todos,
        transactions: demo.transactions,
        split_groups: demo.split_groups,
        recentlyDeleted: [],
        lastModified: Date.now(),
        lastBackup: Date.now(),
        changesSinceBackup: 0,
        backupThresholds: { ...DEFAULT_BACKUP_THRESHOLDS },
        targetEffectiveTaxRate: 0,
        taxSettings: demo.taxSettings
    };
    normalizeAndMigrateDatabase();

    appState.customMonths = [febMo, janMo];
    appState.selectedMonth = febMo;
    bulkSelectedIds.clear();
    clearUndoStack();
    syncDemoSandboxUI();
    checkBackupStatus();
    populateDropdowns();
    clearLedgerFilters(false);
    renderAll();
    switchTab('bva');
}

function exitDemoSandbox() {
    if (!isDemoSandbox) return;
    isDemoSandbox = false;
    syncDemoSandboxUI();
    const localData = localStorage.getItem(STORAGE_KEY);
    if (localData) {
        reloadDataFromStorage();
    } else {
        seedDatabase().then(() => {
            populateDropdowns();
            clearLedgerFilters(false);
            renderAll();
        });
    }
}

function toggleDemoSandbox() {
    if (isDemoSandbox) exitDemoSandbox();
    else enterDemoSandbox();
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

    db.categories.forEach(c => {
        if (!c) return;
        const rawMode = (c.defaultWithholdingMode || 'none').toString().trim().toLowerCase();
        c.defaultWithholdingMode = (rawMode === 'fixed' || rawMode === 'percent') ? rawMode : 'none';
        const numVal = parseFloat(c.defaultWithholdingValue);
        if (c.defaultWithholdingMode === 'none' || isNaN(numVal) || numVal < 0) {
            c.defaultWithholdingValue = 0;
        } else if (c.defaultWithholdingMode === 'percent') {
            c.defaultWithholdingValue = Math.min(100, Number(numVal.toFixed(2)));
        } else {
            c.defaultWithholdingValue = Number(numVal.toFixed(2));
        }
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

    if (!Array.isArray(db.recentlyDeleted)) db.recentlyDeleted = [];
    enforceRecentlyDeletedCap();
    db.backupThresholds = getBackupThresholds();

    // Normalize per-scope taxSettings & migrate legacy v6.0.0 targetEffectiveTaxRate if present
    const validCatIds = new Set((db.categories || []).map(c => c.Category_ID));
    const prevTaxSettings = (db.taxSettings && typeof db.taxSettings === 'object') ? db.taxSettings : {};
    const prevPers = prevTaxSettings.Personal || {};
    const prevBiz = prevTaxSettings.Business || {};

    let persRate = normalizeTaxRateDecimal(prevPers.targetRate);
    let bizRate = normalizeTaxRateDecimal(prevBiz.targetRate);

    const legacyRatePct = Number(db.targetEffectiveTaxRate);
    if (Number.isFinite(legacyRatePct) && legacyRatePct > 0 && persRate === 0 && bizRate === 0) {
        const migratedDec = normalizeTaxRateDecimal(legacyRatePct);
        persRate = migratedDec;
        bizRate = migratedDec;
    }

    const persDirectId = (prevPers.directTaxCategoryId && validCatIds.has(prevPers.directTaxCategoryId)) ? prevPers.directTaxCategoryId : null;
    const bizDirectId = (prevBiz.directTaxCategoryId && validCatIds.has(prevBiz.directTaxCategoryId)) ? prevBiz.directTaxCategoryId : null;

    db.taxSettings = {
        Personal: { targetRate: persRate, directTaxCategoryId: persDirectId },
        Business: { targetRate: bizRate, directTaxCategoryId: bizDirectId }
    };

    if (Array.isArray(db.categories)) {
        db.categories.forEach(c => {
            c.countsAsTaxPayment = Boolean(c.countsAsTaxPayment);
            c.taxExempt = Boolean(c.taxExempt);
        });
    }
}

async function seedDatabase() {
  const demo = buildDemoDatabase();
  db.groups = await loadCsv('groups.csv');
  db.categories = await loadCsv('categories.csv');
  db.group_category = await loadCsv('group_category.csv');
  db.accounts = await loadCsv('accounts.csv');
  db.budgets = await loadCsv('budgets.csv');
  db.goals = await loadCsv('goals.csv');
  db.todos = await loadCsv('todos.csv');
  db.transactions = await loadCsv('transactions.csv');
  db.split_groups = demo.split_groups;
  db.taxSettings = demo.taxSettings;
  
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
        const status = window.__ktModuleStatus || { ok: true, loaded: 7, expected: 7 };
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
            recentlyDeleted: [],
            ...parsedDb
        };
        normalizeAndMigrateDatabase();
        const currentYm = getCurrentYearMonth();
        const mSet = new Set([currentYm]);
        db.transactions.forEach(t => { if (t.Month) mSet.add(t.Month); });
        appState.customMonths = Array.from(mSet).sort().reverse();
        appState.selectedMonth = currentYm;
        hasStaleMultiTabState = false;
        bulkSelectedIds.clear();
        clearUndoStack();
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
              recentlyDeleted: [],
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
  const currentYm = getCurrentYearMonth();
  const isFreshDemo = !localData;
  const mSet = new Set(isFreshDemo ? [] : [currentYm]);
  db.transactions.forEach(t => { if (t.Month) mSet.add(t.Month); });
  if (mSet.size === 0) mSet.add(currentYm);
  appState.customMonths = Array.from(mSet).sort().reverse();
  appState.selectedMonth = isFreshDemo ? appState.customMonths[0] : currentYm;

  updateEnvironmentBadge();
  populateDropdowns();
  clearLedgerFilters(false);
  renderAll();
  renderSystemDiagnostics();
  renderBackupThresholdControls(true);
  updateUndoUI();
  checkRemoteVersion(false);
}


window.addEventListener('beforeunload', (e) => {
    if (isDemoSandbox) return;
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

window.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key && e.key.toLowerCase() === 'z') {
        const el = document.activeElement;
        const tag = el ? el.tagName : '';
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (el && el.isContentEditable)) return;
        if (undoStack.length > 0) {
            e.preventDefault();
            performUniversalUndo();
        }
    }
});

window.addEventListener('DOMContentLoaded', initApp);
