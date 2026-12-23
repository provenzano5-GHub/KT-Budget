// KTBudget — v6.2.0 Bill Pay Engine, Matching, Split Blueprints, Forward Runway & Onboarding

const UI_PREFS_STORAGE_KEY = 'ktbudget_ui_prefs_v1';
let billPayState = {
    scope: 'all',          // 'all' | 'personal' | 'business' (independent, defaults to All)
    lens: 'current',       // 'current' | 'runway'
    tier3Collapsed: false
};
let pendingTxnBillMeta = null; // { billId, billPeriod } when + Log opens Transaction modal
let editingBillIdx = -1;
let billEditOrigSnapshot = null;
let scannedBillCandidates = [];

// --- UI PREFS / DISMISSED HELPERS ---
function getUiPrefs() {
    let localPrefs = { dismissedHelpers: {} };
    try {
        const raw = localStorage.getItem(UI_PREFS_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                localPrefs.dismissedHelpers = { ...(parsed.dismissedHelpers || {}) };
            }
        }
    } catch (e) {}
    if (db && db.uiPrefs && db.uiPrefs.dismissedHelpers) {
        localPrefs.dismissedHelpers = { ...db.uiPrefs.dismissedHelpers, ...localPrefs.dismissedHelpers };
    }
    return localPrefs;
}

function isHelperDismissed(key) {
    if (!key) return false;
    return Boolean(getUiPrefs().dismissedHelpers[key]);
}

function dismissHelper(key) {
    if (!key) return;
    const prefs = getUiPrefs();
    prefs.dismissedHelpers[key] = true;
    try {
        localStorage.setItem(UI_PREFS_STORAGE_KEY, JSON.stringify(prefs));
    } catch (e) {}
    if (db) {
        if (!db.uiPrefs || typeof db.uiPrefs !== 'object') db.uiPrefs = { dismissedHelpers: {} };
        if (!db.uiPrefs.dismissedHelpers) db.uiPrefs.dismissedHelpers = {};
        db.uiPrefs.dismissedHelpers[key] = true;
        saveDataToLocal(false);
    }
}

function resetDismissedHelpers() {
    try { localStorage.removeItem(UI_PREFS_STORAGE_KEY); } catch (e) {}
    if (db) {
        db.uiPrefs = { dismissedHelpers: {} };
        saveDataToLocal(false);
    }
}

// --- ACCOUNT TIER & WALLET CLASSIFICATION ---
const WALLET_NAME_REGEX = /paypal|venmo|cash\s*app|apple\s*(pay|cash)|zelle|\bcash\b/i;

function isWalletOrCashAccount(acc) {
    if (!acc) return false;
    const t = String(acc.Type || '').trim().toLowerCase();
    if (t === 'wallet / cash' || t === 'wallet' || t === 'cash') return true;
    return WALLET_NAME_REGEX.test(String(acc.Name || ''));
}

function getAccountTier(acc) {
    if (!acc) return 'bank';
    if (String(acc.Type || '').trim().toLowerCase() === 'ccard') return 'ccard';
    if (isWalletOrCashAccount(acc)) return 'wallet';
    return 'bank';
}

function getTrackedWalletAccounts() {
    return (db.accounts || []).filter(isWalletOrCashAccount);
}

// --- SCHEDULE & DATE HELPERS ---
function getDaysInMonth(yyyy_mm) {
    const [y, m] = String(yyyy_mm || '').split('-').map(Number);
    if (!y || !m) return 30;
    return new Date(y, m, 0).getDate();
}

function getClampedDueDate(yyyy_mm, dueDay) {
    const [y, m] = String(yyyy_mm || '').split('-').map(Number);
    const maxDay = getDaysInMonth(yyyy_mm);
    const clamped = Math.max(1, Math.min(maxDay, parseInt(dueDay, 10) || 1));
    return `${y}-${String(m).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}

function parseYmdToUtcMs(ymd) {
    const parts = String(ymd || '').split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return NaN;
    return Date.UTC(parts[0], parts[1] - 1, parts[2]);
}

function daysBetweenYmd(ymdA, ymdB) {
    const a = parseYmdToUtcMs(ymdA);
    const b = parseYmdToUtcMs(ymdB);
    if (isNaN(a) || isNaN(b)) return 9999;
    return Math.round((b - a) / 86400000);
}

function addDaysYmd(ymd, deltaDays) {
    const ms = parseYmdToUtcMs(ymd);
    if (isNaN(ms)) return ymd;
    const d = new Date(ms + deltaDays * 86400000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}

function getBillDueMonths(bill) {
    if (bill && bill.schedule && Array.isArray(bill.schedule.dueMonths) && bill.schedule.dueMonths.length > 0) {
        return bill.schedule.dueMonths.map(Number).filter(n => n >= 1 && n <= 12);
    }
    const cad = (bill && bill.schedule && bill.schedule.cadence) || 'monthly';
    if (cad === 'quarterly') return [1, 4, 7, 10];
    if (cad === 'semi_annual') return [1, 7];
    if (cad === 'annual') return [1];
    return [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
}

function isBillDueInMonth(bill, yyyy_mm) {
    if (!bill || bill.isActive === false) return false;
    const mNum = parseInt(String(yyyy_mm || '').split('-')[1], 10);
    if (!mNum) return false;
    return getBillDueMonths(bill).includes(mNum);
}

function getBillImpact(bill) {
    if (!bill) return 'personal';
    if (bill.categoryId) {
        const cat = db.categories.find(c => c.Category_ID === bill.categoryId);
        if (cat && cat.Impact) return cat.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
        const gc = db.group_category.find(x => x.Category_ID === bill.categoryId);
        if (gc) {
            const grp = db.groups.find(g => g.Group_ID === gc.Group_ID);
            if (grp && grp.Impact) return grp.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
        }
    }
    if (bill.goalGroupId) {
        const gg = db.groups.find(g => g.Group_ID === bill.goalGroupId);
        if (gg && gg.Impact) return gg.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
    }
    return 'personal';
}

function getBillCategoryMeta(bill) {
    const cat = bill && bill.categoryId ? db.categories.find(c => c.Category_ID === bill.categoryId) : null;
    const gc = cat ? db.group_category.find(x => x.Category_ID === cat.Category_ID) : null;
    const grp = gc ? db.groups.find(g => g.Group_ID === gc.Group_ID) : null;
    return {
        cat,
        grp,
        catName: cat ? cat.Name : (grp ? `${grp.Name} (Direct)` : 'Uncategorized'),
        grpName: grp ? grp.Name : '',
        groupId: grp ? grp.Group_ID : '',
        isTransfer: grp ? getGroupClass(grp) === 'Transfer' : false
    };
}

function getLatestAccountTxDate(accountId, upToMonth = '') {
    if (!accountId) return '';
    let latest = '';
    (db.transactions || []).forEach(t => {
        if (t.Include !== '1' || t.Account_ID !== accountId || !t.Date) return;
        if (upToMonth && t.Month && t.Month > upToMonth) return;
        if (!latest || t.Date > latest) latest = t.Date;
    });
    return latest;
}

function getBillReferenceDate(yyyy_mm) {
    const now = new Date();
    const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentCalMo = todayYmd.slice(0, 7);
    if (yyyy_mm === currentCalMo) return todayYmd;
    if (yyyy_mm > currentCalMo) return `${yyyy_mm}-01`;
    // Historical month (or Demo Jan/Feb): use latest posted transaction date in that month (fallback to end of month)
    let maxInMo = '';
    (db.transactions || []).forEach(t => {
        if (t.Include === '1' && t.Month === yyyy_mm && t.Date && t.Date > maxInMo) maxInMo = t.Date;
    });
    if (maxInMo) return maxInMo;
    return getClampedDueDate(yyyy_mm, 31);
}

// --- ACCOUNT-FLEXIBLE MATCHING ENGINE (1-TO-1 CLAIM LOCK + CROSS-MONTH ±4 DAYS) ---
function matchBillsForMonth(yyyy_mm) {
    const activeBills = (db.bills || []).filter(b => isBillDueInMonth(b, yyyy_mm));
    const refDate = getBillReferenceDate(yyyy_mm);
    const claimedTxnIds = new Set();
    const resultsMap = new Map();

    // Separate standalone/parent bills from bundled child bills
    const primaryBills = activeBills.filter(b => !(b.paymentRail && b.paymentRail.type === 'bundled'));
    const bundledBills = activeBills.filter(b => b.paymentRail && b.paymentRail.type === 'bundled');

    const includedTxns = (db.transactions || []).filter(t => t.Include === '1');

    const findBestMatch = (bill, dueYmd) => {
        // Pass 1: Explicit billId + billPeriod stamp
        const exactStamped = includedTxns.find(t =>
            !claimedTxnIds.has(t.Txn_ID) &&
            t.billId === bill.id &&
            ((t.billPeriod && t.billPeriod === yyyy_mm) || (!t.billPeriod && t.Month === yyyy_mm))
        );
        if (exactStamped) return exactStamped;

        // Pass 2: Heuristic merchantMatch + categoryId within ±4 days (cross-month safe)
        const patterns = (bill.merchantMatch || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
        if (patterns.length === 0) return null;

        const candidates = includedTxns.filter(t => {
            if (claimedTxnIds.has(t.Txn_ID)) return false;
            if (t.billId && t.billId !== bill.id) return false;
            if (bill.categoryId && t.Category_ID !== bill.categoryId) return false;
            const merchLow = String(t.Merchant || '').toLowerCase();
            if (!patterns.some(p => merchLow.includes(p))) return false;
            const diffDays = Math.abs(daysBetweenYmd(dueYmd, t.Date || `${t.Month}-01`));
            return diffDays <= 4 || t.Month === yyyy_mm;
        });

        if (candidates.length === 0) return null;
        // Prefer expected account, then closest date to dueYmd
        const expAcc = bill.paymentRail ? bill.paymentRail.accountId : null;
        candidates.sort((a, b) => {
            const aAcc = a.Account_ID === expAcc ? 0 : 1;
            const bAcc = b.Account_ID === expAcc ? 0 : 1;
            if (aAcc !== bAcc) return aAcc - bAcc;
            const aDist = Math.abs(daysBetweenYmd(dueYmd, a.Date || `${a.Month}-01`));
            const bDist = Math.abs(daysBetweenYmd(dueYmd, b.Date || `${b.Month}-01`));
            return aDist - bDist;
        });
        return candidates[0];
    };

    const evaluateUnmatchedStatus = (bill, dueYmd) => {
        const payMethod = (bill.paymentRail && bill.paymentRail.payMethod) || 'autopay';
        const graceDays = Number(bill.schedule && bill.schedule.graceDays !== undefined ? bill.schedule.graceDays : 4);
        const daysUntilDue = daysBetweenYmd(refDate, dueYmd);

        if (daysUntilDue > 0) {
            if (payMethod === 'manual' && daysUntilDue <= 5) {
                return { status: 'due_soon', label: `Due Soon (${daysUntilDue}d)`, tone: 'amber' };
            }
            return { status: 'upcoming', label: 'Upcoming', tone: 'slate' };
        }

        if (payMethod === 'manual') {
            return { status: 'action_needed', label: 'Action Needed', tone: 'rose' };
        }

        // Autopay: compare dueDay + graceDays against latestAccountTxDate
        const graceCutoff = addDaysYmd(dueYmd, graceDays);
        const expAccId = bill.paymentRail ? bill.paymentRail.accountId : null;
        const latestAccDate = getLatestAccountTxDate(expAccId, yyyy_mm);

        if (!latestAccDate || latestAccDate < graceCutoff) {
            return { status: 'awaiting_sync', label: 'Likely Covered (Awaiting Sync)', tone: 'sky' };
        }
        return { status: 'check_missing', label: 'Check Missing Autopay', tone: 'rose' };
    };

    // Match Primary Bills first
    primaryBills.forEach(bill => {
        const dueDay = Number(bill.schedule && bill.schedule.dueDay) || 1;
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const matchedTxn = findBestMatch(bill, dueYmd);
        if (matchedTxn) claimedTxnIds.add(matchedTxn.Txn_ID);

        const expAccId = bill.paymentRail ? bill.paymentRail.accountId : null;
        const expectedAmt = Number(bill.amount && bill.amount.expected) || 0;
        const actualAmt = matchedTxn ? (Number(matchedTxn.Amount) || 0) : null;
        const isFixed = (bill.amount && bill.amount.type) === 'fixed';
        const amountVariance = (matchedTxn && isFixed && Math.abs(actualAmt - expectedAmt) > 0.01)
            ? Number((actualAmt - expectedAmt).toFixed(2))
            : 0;

        let settledViaDifferentAccount = false;
        let actualAccountName = '';
        let expectedAccountName = '';
        if (matchedTxn && expAccId && matchedTxn.Account_ID !== expAccId) {
            settledViaDifferentAccount = true;
            const aObj = db.accounts.find(a => a.Account_ID === matchedTxn.Account_ID);
            const eObj = db.accounts.find(a => a.Account_ID === expAccId);
            actualAccountName = aObj ? aObj.Name : matchedTxn.Account_ID;
            expectedAccountName = eObj ? eObj.Name : expAccId;
        }

        const statusInfo = matchedTxn
            ? { status: 'paid', label: 'Paid ✓', tone: 'emerald' }
            : evaluateUnmatchedStatus(bill, dueYmd);

        resultsMap.set(bill.id, {
            bill,
            dueDay,
            dueYmd,
            matchedTxn,
            expectedAmt,
            actualAmt,
            amountVariance,
            settledViaDifferentAccount,
            actualAccountName,
            expectedAccountName,
            ...statusInfo,
            children: [],
            needsSplitBlueprint: false,
            modeAChildren: []
        });
    });

    // Match Bundled Child Bills and attach under their Parent
    bundledBills.forEach(child => {
        const parentId = child.paymentRail ? child.paymentRail.parentBillId : null;
        const parentRes = parentId ? resultsMap.get(parentId) : null;
        const dueDay = Number(child.schedule && child.schedule.dueDay) || (parentRes ? parentRes.dueDay : 1);
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const mode = (child.bundleConfig && child.bundleConfig.mode) || 'split_allocation';
        const allocAmt = Number(child.bundleConfig && child.bundleConfig.allocatedAmount !== undefined ? child.bundleConfig.allocatedAmount : (child.amount && child.amount.expected)) || 0;
        const standaloneVal = Number(child.bundleConfig && child.bundleConfig.standaloneValue !== undefined ? child.bundleConfig.standaloneValue : allocAmt) || 0;

        let matchedTxn = null;
        let statusInfo = { status: 'upcoming', label: 'Upcoming', tone: 'slate' };

        if (mode === 'included_perk') {
            if (parentRes && parentRes.matchedTxn) {
                statusInfo = { status: 'covered_bundle', label: 'Covered via Bundle', tone: 'emerald' };
            } else if (parentRes) {
                statusInfo = { status: parentRes.status, label: parentRes.label, tone: parentRes.tone };
            }
        } else {
            // Mode A: split_allocation
            // Look for an explicit billId match OR a sibling inside parent's split_group matching categoryId
            if (parentRes && parentRes.matchedTxn && parentRes.matchedTxn.Split_Group_ID) {
                const sgId = parentRes.matchedTxn.Split_Group_ID;
                matchedTxn = includedTxns.find(t =>
                    !claimedTxnIds.has(t.Txn_ID) &&
                    t.Split_Group_ID === sgId &&
                    (t.billId === child.id || (child.categoryId && t.Category_ID === child.categoryId))
                ) || null;
            }
            if (!matchedTxn) {
                matchedTxn = findBestMatch(child, dueYmd);
            }
            if (matchedTxn) {
                claimedTxnIds.add(matchedTxn.Txn_ID);
                statusInfo = { status: 'paid', label: 'Split Applied ✓', tone: 'emerald' };
            } else if (parentRes && parentRes.matchedTxn && !parentRes.matchedTxn.Split_Group_ID) {
                statusInfo = { status: 'needs_split', label: 'Awaiting Split ✂', tone: 'amber' };
            } else if (parentRes) {
                statusInfo = { status: parentRes.status, label: parentRes.label, tone: parentRes.tone };
            }
        }

        const childRes = {
            bill: child,
            dueDay,
            dueYmd,
            matchedTxn,
            mode,
            expectedAmt: mode === 'included_perk' ? 0 : allocAmt,
            actualAmt: matchedTxn ? (Number(matchedTxn.Amount) || 0) : null,
            standaloneVal,
            amountVariance: 0,
            settledViaDifferentAccount: false,
            ...statusInfo
        };

        if (parentRes) {
            parentRes.children.push(childRes);
            if (mode === 'split_allocation') {
                parentRes.modeAChildren.push(childRes);
                if (parentRes.matchedTxn && !parentRes.matchedTxn.Split_Group_ID && !matchedTxn) {
                    parentRes.needsSplitBlueprint = true;
                }
            }
        } else {
            resultsMap.set(child.id, { ...childRes, children: [], needsSplitBlueprint: false, modeAChildren: [] });
        }
    });

    return Array.from(resultsMap.values()).sort((a, b) => a.dueDay - b.dueDay || (a.bill.name || '').localeCompare(b.bill.name || ''));
}

// --- SPLIT BLUEPRINT ENGINE (MODE A) ---
function applyBillSplitBlueprint(txnId, parentBillId) {
    const txnIdx = db.transactions.findIndex(t => t.Txn_ID === txnId);
    if (txnIdx < 0) return alert('Transaction not found in ledger.');
    const parentTxn = db.transactions[txnIdx];
    if (parentTxn.Split_Group_ID) return alert('This transaction is already split.');

    const parentBill = (db.bills || []).find(b => b.id === parentBillId);
    if (!parentBill) return alert('Parent bill not found.');

    const modeAChildren = (db.bills || []).filter(b =>
        b.isActive !== false &&
        b.paymentRail && b.paymentRail.type === 'bundled' &&
        b.paymentRail.parentBillId === parentBillId &&
        (!b.bundleConfig || b.bundleConfig.mode !== 'included_perk')
    );

    if (modeAChildren.length === 0) return alert('No active Mode A (split allocation) child bills linked to this parent.');

    const origCents = toCents(parentTxn.Amount);
    const childrenCentsSum = modeAChildren.reduce((s, c) => {
        const amt = Number(c.bundleConfig && c.bundleConfig.allocatedAmount !== undefined ? c.bundleConfig.allocatedAmount : (c.amount && c.amount.expected)) || 0;
        return s + toCents(amt);
    }, 0);
    const parentRemCents = origCents - childrenCentsSum;

    // Guardrail: if parent charge <= sum of child allocations, open standard Split Editor pre-filled
    if (parentRemCents <= 0) {
        alert(`Parent charge (${fmtCurrency(parentTxn.Amount)}) is less than or equal to the sum of bundled allocations (${fmtCurrency(fromCents(childrenCentsSum))}). Opening the Split Editor so you can adjust manually.`);
        const parentCatMeta = getBillCategoryMeta(parentBill);
        const lines = [
            {
                Txn_ID: '',
                Group_ID: parentCatMeta.groupId || parentTxn.Group_ID || '',
                Category_ID: parentBill.categoryId || parentTxn.Category_ID || '',
                Amount: '',
                Merchant: parentTxn.Merchant,
                Include: parentTxn.Include || '1'
            },
            ...modeAChildren.map(c => {
                const cMeta = getBillCategoryMeta(c);
                const cAmt = Number(c.bundleConfig && c.bundleConfig.allocatedAmount !== undefined ? c.bundleConfig.allocatedAmount : (c.amount && c.amount.expected)) || 0;
                return {
                    Txn_ID: '',
                    Group_ID: cMeta.groupId || '',
                    Category_ID: c.categoryId || '',
                    Amount: fromCents(toCents(cAmt)),
                    Merchant: `${parentTxn.Merchant} (${c.name})`,
                    Include: parentTxn.Include || '1'
                };
            })
        ];
        openSplitGroupEditor({
            mode: 'new',
            splitGroupId: null,
            sourceTxnIdx: txnIdx,
            baseTxn: { ...parentTxn },
            origTotalCents: origCents,
            lines
        });
        return;
    }

    pushUndoSnapshot(`Applied Split Blueprint on "${parentTxn.Merchant}" (${modeAChildren.length + 1} lines)`);
    if (!Array.isArray(db.split_groups)) db.split_groups = [];

    const sgId = 'SG_' + Math.random().toString(36).substr(2, 7).toUpperCase();
    db.split_groups.push({
        Split_Group_ID: sgId,
        Original_Total: fromCents(origCents),
        Date: parentTxn.Date || '',
        Account_ID: parentTxn.Account_ID || '',
        Merchant: parentTxn.Merchant || ''
    });

    const baseIdClean = String(parentTxn.Txn_ID || ('T' + Math.floor(Math.random() * 10000))).replace(/(?:-[A-Z])+$/, '');
    const parentCatMeta = getBillCategoryMeta(parentBill);
    const periodStr = parentTxn.Month || appState.selectedMonth;

    const newRows = [
        {
            ...parentTxn,
            Txn_ID: `${baseIdClean}-A`,
            Amount: fromCents(parentRemCents),
            Group_ID: parentCatMeta.groupId || parentTxn.Group_ID || '',
            Category_ID: parentBill.categoryId || parentTxn.Category_ID || '',
            Merchant: parentTxn.Merchant,
            Include: parentTxn.Include || '1',
            Split_Group_ID: sgId,
            billId: parentBill.id,
            billPeriod: periodStr
        },
        ...modeAChildren.map((c, idx) => {
            const cMeta = getBillCategoryMeta(c);
            const cAmt = Number(c.bundleConfig && c.bundleConfig.allocatedAmount !== undefined ? c.bundleConfig.allocatedAmount : (c.amount && c.amount.expected)) || 0;
            const letter = String.fromCharCode(66 + (idx % 25));
            return {
                ...parentTxn,
                Txn_ID: `${baseIdClean}-${letter}`,
                Amount: fromCents(toCents(cAmt)),
                Group_ID: cMeta.groupId || parentTxn.Group_ID || '',
                Category_ID: c.categoryId || '',
                Merchant: `${parentTxn.Merchant} (${c.name})`,
                Include: parentTxn.Include || '1',
                Split_Group_ID: sgId,
                billId: c.id,
                billPeriod: periodStr
            };
        })
    ];

    db.transactions.splice(txnIdx, 1, ...newRows);
    bulkSelectedIds.clear();
    saveDataToLocal();
    renderAll();
}

// Helper for Ledger rows to detect if a transaction is an unsplit parent bill awaiting Split Blueprint
function getUnsplitParentBillForTxn(txn) {
    if (!txn || txn.Split_Group_ID || txn.Include !== '1') return null;
    const monthMatches = matchBillsForMonth(txn.Month || appState.selectedMonth);
    const hit = monthMatches.find(r => r.needsSplitBlueprint && r.matchedTxn && r.matchedTxn.Txn_ID === txn.Txn_ID);
    return hit ? hit.bill : null;
}

// --- GOAL COVERAGE FORMULA FOR FORWARD RUNWAY ---
function getGoalCurrentBalance(goalGroupId) {
    if (!goalGroupId) return null;
    const g = db.groups.find(x => x.Group_ID === goalGroupId && x.Goal === 'Yes');
    if (!g) return null;
    const mode = getGroupGoalMode(g) || 'cap';
    const grpRule = getEffectiveBudgetRule(goalGroupId, appState.selectedMonth);
    const startMo = (grpRule && grpRule.Start_Month) ? grpRule.Start_Month : '';
    const catIds = db.group_category.filter(gc => gc.Group_ID === goalGroupId).map(gc => gc.Category_ID);

    const cumAmount = (db.transactions || []).filter(t => {
        if (t.Include !== '1') return false;
        const inGrp = t.Group_ID === goalGroupId || (t.Category_ID && catIds.includes(t.Category_ID));
        if (!inGrp) return false;
        if (startMo && t.Month && t.Month < startMo) return false;
        return !t.Month || t.Month <= appState.selectedMonth;
    }).reduce((s, t) => s + (Number(t.Amount) || 0), 0);

    if (mode === 'save_up') return { goalName: g.Name, balance: cumAmount, mode };
    if (mode === 'repayment') return { goalName: g.Name, balance: -cumAmount, mode };
    const totalCap = (grpRule && isTotalTargetRule(grpRule)) ? (Number(grpRule.Amount) || 0) : 0;
    return { goalName: g.Name, balance: Math.max(0, totalCap - cumAmount), mode };
}

// --- BVA BILL PAY VIEW RENDERER ---
function setBillPayScope(sc) {
    if (sc !== 'all' && sc !== 'personal' && sc !== 'business') return;
    billPayState.scope = sc;
    renderBillPayView();
}

function setBillPayLens(lens) {
    billPayState.lens = lens === 'runway' ? 'runway' : 'current';
    renderBillPayView();
}

function toggleBillPayTier3() {
    billPayState.tier3Collapsed = !billPayState.tier3Collapsed;
    renderBillPayView();
}

function openLogBillTransaction(billId, periodYm) {
    const bill = (db.bills || []).find(b => b.id === billId);
    if (!bill) return;
    const catMeta = getBillCategoryMeta(bill);
    const dueYmd = getClampedDueDate(periodYm || appState.selectedMonth, bill.schedule && bill.schedule.dueDay);
    const expAmt = Number(bill.amount && bill.amount.expected) || 0;

    pendingTxnBillMeta = { billId: bill.id, billPeriod: periodYm || appState.selectedMonth };
    openTransactionModal(-1);

    document.getElementById('newTxnDate').value = dueYmd;
    document.getElementById('newTxnMonth').value = periodYm || appState.selectedMonth;
    if (bill.paymentRail && bill.paymentRail.accountId) {
        setSelectValueSafe('newTxnAccount', bill.paymentRail.accountId);
    }
    if (catMeta.groupId) {
        setSelectValueSafe('newTxnGroup', catMeta.groupId);
        updateCategoryDropdown('newTxnCategory', catMeta.groupId, bill.categoryId || '');
        setSelectValueSafe('newTxnCategory', bill.categoryId || '');
    }
    document.getElementById('newTxnMerchant').value = bill.name || '';
    document.getElementById('newTxnAmount').value = expAmt > 0 ? expAmt.toFixed(2) : '';
    toggleTxnTaxWithheldField();
}

function logUntrackedWalletFallback(billId, periodYm) {
    const bill = (db.bills || []).find(b => b.id === billId);
    if (!bill) return;
    openLogBillTransaction(billId, periodYm);
    const mEl = document.getElementById('newTxnMerchant');
    if (mEl) mEl.value = `${bill.name} (Paid from Wallet Balance)`;
}

function renderBillPayView() {
    const container = document.getElementById('bvaBillPayViewContainer');
    if (!container) return;

    const allBills = db.bills || [];
    const hasPersonal = (db.groups || []).some(g => (g.Impact || 'personal').toLowerCase() !== 'business');
    const hasBusiness = (db.groups || []).some(g => (g.Impact || 'personal').toLowerCase() === 'business');
    const showScopeFilter = hasPersonal && hasBusiness;

    if (!showScopeFilter) billPayState.scope = 'all';

    // Empty state onboarding
    if (allBills.length === 0) {
        const hasHistory = (db.transactions || []).length > 0;
        container.innerHTML = `
          <div class="bg-white rounded-xl border border-slate-200 p-8 text-center shadow-sm space-y-4">
            <div class="text-3xl">📅</div>
            <div class="space-y-1 max-w-md mx-auto">
              <h3 class="text-base font-extrabold text-slate-900">No Recurring Bills Configured Yet</h3>
              <p class="text-xs text-slate-500 leading-relaxed">Track monthly ACH bills, credit card recurring charges, bundled streaming splits, and quarterly/annual obligations—without double-counting credit card payoffs.</p>
            </div>
            <div class="flex items-center justify-center gap-2.5 flex-wrap pt-1">
              ${hasHistory ? `<button type="button" onclick="scanLedgerForRecurringBills()" class="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg text-xs font-bold shadow-sm transition">🔍 Scan Ledger for Recurring Bills</button>` : ''}
              <button type="button" onclick="openBillModal(-1)" class="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold transition">+ Add Recurring Bill</button>
              <button type="button" onclick="openBillPayGuideModal()" class="px-3.5 py-2 border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg text-xs font-bold transition">? Bill Pay Guide</button>
            </div>
          </div>`;
        return;
    }

    const currMo = appState.selectedMonth;
    const allMonthMatches = matchBillsForMonth(currMo);
    const filteredMatches = allMonthMatches.filter(r => {
        if (billPayState.scope === 'all') return true;
        return getBillImpact(r.bill) === billPayState.scope;
    });

    // Compute 3 Summary Pills
    let bankCashRemaining = 0;
    let cardRecurringFloor = 0;
    let settledCount = 0;
    let totalCount = 0;

    filteredMatches.forEach(r => {
        const acc = r.bill.paymentRail && r.bill.paymentRail.accountId
            ? db.accounts.find(a => a.Account_ID === r.bill.paymentRail.accountId)
            : null;
        const tier = getAccountTier(acc);
        totalCount++;
        if (r.status === 'paid' || r.status === 'covered_bundle') settledCount++;
        if (tier === 'ccard') {
            cardRecurringFloor += r.expectedAmt;
        } else if (r.status !== 'paid') {
            bankCashRemaining += r.expectedAmt;
        }
    });

    const scopePillHtml = showScopeFilter ? `
      <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-100 shadow-sm">
        ${['all', 'personal', 'business'].map(sc => {
            const lbl = sc === 'all' ? 'All' : (sc === 'personal' ? 'Personal' : 'Business');
            const active = billPayState.scope === sc;
            return `<button type="button" onclick="setBillPayScope('${sc}')" class="px-2.5 py-1 rounded-md text-[11px] font-bold transition ${active ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">${lbl}</button>`;
        }).join('')}
      </div>` : '';

    const headerHtml = `
      <div class="bg-white rounded-xl border border-slate-200 shadow-sm p-4 space-y-3.5">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="flex items-center gap-2.5 flex-wrap">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-700">📅 Bill Pay (${currMo})</span>
            ${scopePillHtml}
            <button type="button" onclick="openBillPayGuideModal()" class="px-2.5 py-1 rounded-full bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-bold transition">? Bill Pay &amp; Wallet Guide</button>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-100">
              <button type="button" onclick="setBillPayLens('current')" class="px-3 py-1 rounded-md text-[11px] font-bold transition ${billPayState.lens === 'current' ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">Current Month</button>
              <button type="button" onclick="setBillPayLens('runway')" class="px-3 py-1 rounded-md text-[11px] font-bold transition ${billPayState.lens === 'runway' ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">🔭 Forward Runway</button>
            </div>
            <button type="button" onclick="openBillModal(-1)" class="px-3 py-1.5 bg-[#6c5ce7] hover:bg-[#5b4bc4] text-white rounded-lg text-xs font-semibold transition">+ Add Bill</button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-900/75">Bank Cash Remaining</div>
            <div class="text-xl font-extrabold font-mono-num text-slate-900 mt-0.5">${fmtCurrency(bankCashRemaining)}</div>
            <div class="text-[10px] text-slate-500 mt-0.5">Unpaid direct ACH &amp; CC payoff transfers</div>
          </div>
          <div class="rounded-lg border border-slate-200 bg-slate-50/70 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-500">Card Recurring Floor</div>
            <div class="text-xl font-extrabold font-mono-num text-slate-800 mt-0.5">${fmtCurrency(cardRecurringFloor)}</div>
            <div class="text-[10px] text-slate-500 mt-0.5">On Cards — Not Double-Counted</div>
          </div>
          <div class="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-emerald-900/75">Month Progress</div>
            <div class="text-xl font-extrabold font-mono-num text-emerald-800 mt-0.5">${settledCount} / ${totalCount} Settled</div>
            <div class="text-[10px] text-slate-500 mt-0.5">${totalCount - settledCount === 0 ? '✓ All bills settled for ' + currMo : (totalCount - settledCount) + ' remaining in ' + currMo}</div>
          </div>
        </div>
      </div>`;

    const bodyHtml = billPayState.lens === 'runway'
        ? renderBillPayRunwayLens(currMo)
        : renderBillPayCurrentLens(filteredMatches, currMo);

    container.innerHTML = headerHtml + bodyHtml;
}

function getStatusPillHtml(tone, label) {
    const map = {
        emerald: 'bg-emerald-100 text-emerald-800 border-emerald-200',
        amber: 'bg-amber-100 text-amber-900 border-amber-300',
        rose: 'bg-rose-100 text-rose-800 border-rose-300',
        sky: 'bg-sky-100 text-sky-900 border-sky-200',
        slate: 'bg-slate-100 text-slate-600 border-slate-200'
    };
    return `<span class="px-2 py-0.5 rounded-full border text-[10px] font-bold whitespace-nowrap ${map[tone] || map.slate}">${escapeHtmlAttr(label)}</span>`;
}

function renderBillPayCurrentLens(matches, currMo) {
    if (matches.length === 0) {
        return `<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No recurring bills scheduled for ${currMo} in this scope.</div>`;
    }

    const tiers = { bank: new Map(), ccard: new Map(), wallet: new Map() };
    matches.forEach(r => {
        const accId = (r.bill.paymentRail && r.bill.paymentRail.accountId) || 'UNASSIGNED';
        const acc = db.accounts.find(a => a.Account_ID === accId) || { Account_ID: accId, Name: 'Unassigned Account', Type: 'Payment' };
        const tierKey = getAccountTier(acc);
        if (!tiers[tierKey].has(acc.Account_ID)) {
            tiers[tierKey].set(acc.Account_ID, { acc, rows: [] });
        }
        tiers[tierKey].get(acc.Account_ID).rows.push(r);
    });

    const hasWalletAccount = getTrackedWalletAccounts().length > 0;

    const renderBillRow = (r) => {
        const billIdx = db.bills.findIndex(b => b.id === r.bill.id);
        const catMeta = getBillCategoryMeta(r.bill);
        const payMethod = (r.bill.paymentRail && r.bill.paymentRail.payMethod) || 'autopay';
        const methodBadge = payMethod === 'autopay'
            ? `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[9px] font-bold uppercase">Auto</span>`
            : `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9px] font-bold uppercase">Manual</span>`;
        const impTag = getBillImpact(r.bill) === 'business'
            ? `<span class="ml-1 px-1 py-0.2 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">biz</span>`
            : '';

        const extras = [];
        if (r.settledViaDifferentAccount) {
            extras.push(`<span class="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-semibold">Paid via ${escapeHtmlAttr(r.actualAccountName)} (expected ${escapeHtmlAttr(r.expectedAccountName)})</span>`);
        }
        if (r.amountVariance !== 0) {
            extras.push(`<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-mono-num font-semibold">${fmtCurrency(r.amountVariance, true)} vs expected <button type="button" onclick="openBillPayGuideModal('points')" class="underline text-indigo-700 font-sans font-bold" title="Why did a fixed bill vary? (e.g. Checkout Points)">?</button></span>`);
        }
        if (r.needsSplitBlueprint && r.matchedTxn) {
            const safeTxnId = escapeHtmlAttr(r.matchedTxn.Txn_ID);
            const safeBillId = escapeHtmlAttr(r.bill.id);
            extras.push(`<button type="button" onclick="applyBillSplitBlueprint('${safeTxnId}', '${safeBillId}')" class="px-2 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[10px] font-bold shadow-sm transition">✂ Apply Split Blueprint</button>`);
        }
        if (r.status === 'check_missing' && !hasWalletAccount) {
            extras.push(`<button type="button" onclick="logUntrackedWalletFallback('${escapeHtmlAttr(r.bill.id)}', '${currMo}')" class="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-[10px] font-semibold transition">Paid from untracked wallet</button>`);
        }

        const logBtn = !r.matchedTxn
            ? `<button type="button" onclick="openLogBillTransaction('${escapeHtmlAttr(r.bill.id)}', '${currMo}')" class="px-2 py-1 rounded bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold transition">+ Log</button>`
            : '';

        let html = `
          <tr class="hover:bg-slate-50/80">
            <td class="py-2.5 pl-4 pr-2 font-mono-num font-bold text-slate-500 whitespace-nowrap">Day ${r.dueDay}</td>
            <td class="py-2.5 px-2">
              <div class="font-bold text-slate-900">${escapeHtmlAttr(r.bill.name)}${impTag}</div>
              ${extras.length ? `<div class="flex flex-wrap items-center gap-1.5 mt-1">${extras.join('')}</div>` : ''}
            </td>
            <td class="py-2.5 px-2"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">${escapeHtmlAttr(catMeta.catName)}</span></td>
            <td class="py-2.5 px-2">${methodBadge}</td>
            <td class="py-2.5 px-2 text-right font-mono-num text-slate-600">${fmtCurrency(r.expectedAmt)}</td>
            <td class="py-2.5 px-2 text-right font-mono-num font-bold ${r.matchedTxn ? 'text-slate-900' : 'text-slate-300'}">${r.matchedTxn ? fmtCurrency(r.actualAmt) : '—'}</td>
            <td class="py-2.5 px-2 text-center">${getStatusPillHtml(r.tone, r.label)}</td>
            <td class="py-2.5 pl-2 pr-4 text-right whitespace-nowrap">
              <div class="inline-flex items-center gap-1.5">
                ${logBtn}
                <button type="button" onclick="openBillModal(${billIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs px-1" title="Edit Bill">✎</button>
              </div>
            </td>
          </tr>`;

        // Indented bundled child rows
        (r.children || []).forEach(c => {
            const cIdx = db.bills.findIndex(b => b.id === c.bill.id);
            const cCatMeta = getBillCategoryMeta(c.bill);
            const modeTag = c.mode === 'included_perk'
                ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[9px] font-bold">Included Perk • ${fmtCurrency(c.standaloneVal)} value</span>`
                : `<span class="px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-[9px] font-bold">Split: ${fmtCurrency(c.expectedAmt)}</span>`;

            html += `
              <tr class="bg-slate-50/50 hover:bg-indigo-50/30">
                <td class="py-2 pl-7 pr-2 text-slate-400 font-mono-num text-[10px]">↳</td>
                <td class="py-2 px-2">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-semibold text-slate-700">${escapeHtmlAttr(c.bill.name)}</span>
                    ${modeTag}
                  </div>
                </td>
                <td class="py-2 px-2"><span class="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-600 text-[10px]">${escapeHtmlAttr(cCatMeta.catName)}</span></td>
                <td class="py-2 px-2 text-[10px] text-slate-400">Bundled</td>
                <td class="py-2 px-2 text-right font-mono-num text-slate-500">${c.mode === 'included_perk' ? '$0.00' : fmtCurrency(c.expectedAmt)}</td>
                <td class="py-2 px-2 text-right font-mono-num text-slate-700">${c.matchedTxn ? fmtCurrency(c.actualAmt) : (c.mode === 'included_perk' ? '$0.00' : '—')}</td>
                <td class="py-2 px-2 text-center">${getStatusPillHtml(c.tone, c.label)}</td>
                <td class="py-2 pl-2 pr-4 text-right whitespace-nowrap">
                  <button type="button" onclick="openBillModal(${cIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs px-1" title="Edit Bundled Bill">✎</button>
                </td>
              </tr>`;
        });
        return html;
    };

    const renderTierBlock = (tierTitle, tierSub, tierBorder, tierHeaderBg, accMap, isCardTier, collapsible = false) => {
        if (accMap.size === 0) return '';
        const isCollapsed = collapsible && billPayState.tier3Collapsed;
        const groupsHtml = Array.from(accMap.values())
            .sort((a, b) => (a.acc.Name || '').localeCompare(b.acc.Name || ''))
            .map(({ acc, rows }) => {
                const subTotal = isCardTier
                    ? rows.reduce((s, r) => s + r.expectedAmt, 0)
                    : rows.filter(r => r.status !== 'paid').reduce((s, r) => s + r.expectedAmt, 0);
                const subLabel = isCardTier
                    ? `Fixed Recurring Floor: ${fmtCurrency(subTotal)}`
                    : `Remaining Cash Needed: ${fmtCurrency(subTotal)}`;
                return `
                  <div class="border-t border-slate-100">
                    <div class="px-4 py-2 bg-slate-50/90 flex items-center justify-between gap-2 flex-wrap">
                      <span class="text-xs font-extrabold text-slate-800">${escapeHtmlAttr(acc.Name)} <span class="text-[10px] font-semibold text-slate-400">(${escapeHtmlAttr(acc.Type || '')})</span></span>
                      <span class="text-[11px] font-mono-num font-bold ${isCardTier ? 'text-slate-600' : 'text-indigo-800'}">${subLabel}</span>
                    </div>
                    <div class="overflow-x-auto">
                      <table class="w-full text-left border-collapse text-xs min-w-[780px]">
                        <thead>
                          <tr class="border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                            <th class="py-2 pl-4 pr-2 w-20">Due</th>
                            <th class="py-2 px-2">Bill</th>
                            <th class="py-2 px-2">Category</th>
                            <th class="py-2 px-2 w-20">Method</th>
                            <th class="py-2 px-2 text-right w-24">Expected</th>
                            <th class="py-2 px-2 text-right w-24">Actual</th>
                            <th class="py-2 px-2 text-center w-44">Status</th>
                            <th class="py-2 pl-2 pr-4 text-right w-24">Actions</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">${rows.map(renderBillRow).join('')}</tbody>
                      </table>
                    </div>
                  </div>`;
            }).join('');

        return `
          <div class="bg-white rounded-xl border ${tierBorder} shadow-sm overflow-hidden">
            <div ${collapsible ? 'onclick="toggleBillPayTier3()"' : ''} class="px-5 py-3 ${tierHeaderBg} flex items-center justify-between gap-2 ${collapsible ? 'cursor-pointer select-none' : ''}">
              <div>
                <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-900">${tierTitle}</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">${tierSub}</p>
              </div>
              ${collapsible ? `<span class="text-sm font-bold text-slate-600">${isCollapsed ? '▸' : '▾'}</span>` : ''}
            </div>
            <div class="${isCollapsed ? 'hidden' : ''}">${groupsHtml}</div>
          </div>`;
    };

    return `
      <div class="space-y-4">
        ${renderTierBlock('Tier 1 — Bank & Liquidity Accounts', 'Direct ACH bills and scheduled Credit Card payoff transfers (true cash outflows).', 'border-indigo-200', 'bg-indigo-50/40', tiers.bank, false, false)}
        ${renderTierBlock('Tier 2 — Credit Card Accounts', 'Point-earning recurring charges & bundled services (informational floor — never double-counted).', 'border-slate-200', 'bg-slate-50', tiers.ccard, true, false)}
        ${renderTierBlock('Tier 3 — Digital Wallet & Cash Accounts', 'PayPal, Venmo, Cash, or digital wallet commitments.', 'border-emerald-200', 'bg-emerald-50/35', tiers.wallet, false, true)}
      </div>`;
}

function renderBillPayRunwayLens(currMo) {
    const [baseY, baseM] = currMo.split('-').map(Number);
    const baseDueRef = getBillReferenceDate(currMo);
    const nonMonthlyBills = (db.bills || []).filter(b => {
        if (b.isActive === false) return false;
        if (billPayState.scope !== 'all' && getBillImpact(b) !== billPayState.scope) return false;
        const cad = (b.schedule && b.schedule.cadence) || 'monthly';
        return cad !== 'monthly';
    });

    if (nonMonthlyBills.length === 0) {
        return `<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No quarterly, semi-annual, or annual bills configured yet. Add non-monthly bills (such as Estimated Taxes, Insurance, or HOA dues) to see your 30 / 90 / 12-Month Radar.</div>`;
    }

    const occurrences = [];
    for (let offset = 0; offset < 12; offset++) {
        const d = new Date(Date.UTC(baseY, baseM - 1 + offset, 1));
        const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        const mNum = d.getUTCMonth() + 1;
        nonMonthlyBills.forEach(b => {
            if (!getBillDueMonths(b).includes(mNum)) return;
            const dueYmd = getClampedDueDate(ym, b.schedule && b.schedule.dueDay);
            const daysOut = daysBetweenYmd(baseDueRef, dueYmd);
            if (daysOut < -5) return;
            const acc = b.paymentRail && b.paymentRail.accountId ? db.accounts.find(a => a.Account_ID === b.paymentRail.accountId) : null;
            occurrences.push({
                bill: b,
                ym,
                dueYmd,
                daysOut,
                expectedAmt: Number(b.amount && b.amount.expected) || 0,
                accName: acc ? acc.Name : 'Unassigned'
            });
        });
    }

    occurrences.sort((a, b) => a.dueYmd.localeCompare(b.dueYmd));
    const bucket30 = occurrences.filter(o => o.daysOut <= 30);
    const bucket90 = occurrences.filter(o => o.daysOut > 30 && o.daysOut <= 90);
    const bucketYear = occurrences.filter(o => o.daysOut > 90);

    const renderBucket = (title, badgeCls, items) => {
        if (items.length === 0) return '';
        const sum = items.reduce((s, x) => s + x.expectedAmt, 0);
        const rowsHtml = items.map(o => {
            const catMeta = getBillCategoryMeta(o.bill);
            let goalBadgeHtml = '<span class="text-slate-300">—</span>';
            if (o.bill.goalGroupId) {
                const gInfo = getGoalCurrentBalance(o.bill.goalGroupId);
                if (gInfo) {
                    if (gInfo.balance >= o.expectedAmt - 0.01) {
                        goalBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold" title="${escapeHtmlAttr(gInfo.goalName)} balance: ${fmtCurrency(gInfo.balance)}">🎯 Goal Ready ✓</span>`;
                    } else {
                        const shortAmt = o.expectedAmt - gInfo.balance;
                        goalBadgeHtml = `<span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold" title="${escapeHtmlAttr(gInfo.goalName)} balance: ${fmtCurrency(gInfo.balance)}">🎯 Short ${fmtCurrency(shortAmt)}</span>`;
                    }
                }
            }
            return `
              <tr class="hover:bg-slate-50">
                <td class="py-2.5 pl-4 pr-2 font-mono-num font-bold text-slate-700">${o.dueYmd}</td>
                <td class="py-2.5 px-2 font-bold text-slate-900">${escapeHtmlAttr(o.bill.name)}</td>
                <td class="py-2.5 px-2 text-slate-600">${escapeHtmlAttr(o.accName)}</td>
                <td class="py-2.5 px-2"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">${escapeHtmlAttr(catMeta.catName)}</span></td>
                <td class="py-2.5 px-2 text-right font-mono-num font-bold text-slate-900">${fmtCurrency(o.expectedAmt)}</td>
                <td class="py-2.5 pl-2 pr-4 text-right">${goalBadgeHtml}</td>
              </tr>`;
        }).join('');

        return `
          <div class="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div class="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <span class="text-xs font-extrabold uppercase tracking-wider text-slate-800">${title}</span>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono-num font-bold ${badgeCls}">${items.length} item${items.length === 1 ? '' : 's'} · ${fmtCurrency(sum)}</span>
            </div>
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-xs min-w-[680px]">
                <thead>
                  <tr class="border-b border-slate-100 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <th class="py-2 pl-4 pr-2">Due Date</th>
                    <th class="py-2 px-2">Obligation</th>
                    <th class="py-2 px-2">Target Account</th>
                    <th class="py-2 px-2">Category</th>
                    <th class="py-2 px-2 text-right">Expected</th>
                    <th class="py-2 pl-2 pr-4 text-right">Goal Coverage</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">${rowsHtml}</tbody>
              </table>
            </div>
          </div>`;
    };

    const html =
        renderBucket('Next 30 Days', 'bg-amber-100 text-amber-900', bucket30) +
        renderBucket('Next 90 Days (31–90 Days)', 'bg-indigo-100 text-indigo-800', bucket90) +
        renderBucket('Annual Radar (91–365 Days)', 'bg-slate-200 text-slate-700', bucketYear);

    return `<div class="space-y-4">${html || '<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No upcoming non-monthly obligations in the next 12 months.</div>'}</div>`;
}

// --- BUDGET DATABASE: RECURRING BILLS CARD ---
function renderBillsDatabase() {
    const tbody = document.getElementById('billsDbTableBody');
    const countEl = document.getElementById('count-struct-bills');
    const bills = db.bills || [];
    if (countEl) countEl.textContent = `(${bills.length})`;
    if (!tbody) return;

    if (bills.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" class="py-5 text-center text-slate-400 italic">No recurring bills configured yet. Click "+ Add Bill" or "🔍 Scan Ledger".</td></tr>`;
        return;
    }

    const sorted = bills.map((b, origIdx) => ({ b, origIdx }))
        .sort((x, y) => ((x.b.schedule && x.b.schedule.dueDay) || 1) - ((y.b.schedule && y.b.schedule.dueDay) || 1) || (x.b.name || '').localeCompare(y.b.name || ''));

    tbody.innerHTML = sorted.map(({ b, origIdx }) => {
        const catMeta = getBillCategoryMeta(b);
        let railLabel = 'Unassigned';
        if (b.paymentRail && b.paymentRail.type === 'bundled') {
            const pBill = bills.find(x => x.id === b.paymentRail.parentBillId);
            const modeTxt = (b.bundleConfig && b.bundleConfig.mode === 'included_perk') ? 'Perk' : 'Split';
            railLabel = `↳ Bundled (${modeTxt}) → ${pBill ? pBill.name : 'Parent'}`;
        } else if (b.paymentRail && b.paymentRail.accountId) {
            const acc = db.accounts.find(a => a.Account_ID === b.paymentRail.accountId);
            railLabel = acc ? acc.Name : b.paymentRail.accountId;
        }
        const cad = (b.schedule && b.schedule.cadence) || 'monthly';
        const cadLabel = cad.replace('_', '-');
        const activeCls = b.isActive === false ? 'opacity-50 line-through' : '';

        return `
          <tr class="hover:bg-slate-50 ${activeCls}">
            <td class="py-2.5 pl-3 font-semibold text-slate-800">${escapeHtmlAttr(b.name)}${b.isActive === false ? ' <span class="ml-1 text-[9px] font-bold text-slate-500 no-underline">(Paused)</span>' : ''}</td>
            <td class="py-2.5 text-slate-600">${escapeHtmlAttr(railLabel)}</td>
            <td class="py-2.5 text-slate-600">${escapeHtmlAttr(catMeta.catName)}</td>
            <td class="py-2.5 font-mono-num text-slate-600">Day ${(b.schedule && b.schedule.dueDay) || 1} · <span class="capitalize">${cadLabel}</span></td>
            <td class="py-2.5 text-right font-mono-num font-bold text-slate-900">${fmtCurrency(b.amount && b.amount.expected)}</td>
            <td class="py-2.5 pr-3 text-right whitespace-nowrap">
              <button type="button" onclick="openBillModal(${origIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold">✎ Edit</button>
            </td>
          </tr>`;
    }).join('');
}

// --- BILL CRUD MODAL ---
function populateBillModalDropdowns(excludeBillId = '') {
    const catSel = document.getElementById('billCatSelect');
    const accSel = document.getElementById('billAccountSelect');
    const parSel = document.getElementById('billParentSelect');
    const goalSel = document.getElementById('billGoalSelect');

    if (catSel) {
        const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
        let opts = '<option value="" disabled selected>Select Category...</option>';
        sortedGroups.forEach(g => {
            const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
            gcs.forEach(gc => {
                const c = db.categories.find(x => x.Category_ID === gc.Category_ID);
                if (c) opts += `<option value="${c.Category_ID}">[${g.Name}] ${c.Name}</option>`;
            });
        });
        catSel.innerHTML = opts;
    }

    if (accSel) {
        const sortedAccs = [...db.accounts].sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
        accSel.innerHTML = '<option value="" disabled selected>Select Expected Account...</option>' +
            sortedAccs.map(a => `<option value="${a.Account_ID}">${a.Name} (${a.Type})</option>`).join('');
    }

    if (parSel) {
        const parents = (db.bills || []).filter(b => b.id !== excludeBillId && (!b.paymentRail || b.paymentRail.type !== 'bundled'));
        parSel.innerHTML = '<option value="" disabled selected>Select Parent Bill...</option>' +
            parents.map(b => `<option value="${b.id}">${escapeHtmlAttr(b.name)}</option>`).join('');
    }

    if (goalSel) {
        const goals = (db.groups || []).filter(g => g.Goal === 'Yes').sort((a, b) => (a.Name || '').localeCompare(b.Name || ''));
        goalSel.innerHTML = '<option value="">None (No Goal Reserve Link)</option>' +
            goals.map(g => `<option value="${g.Group_ID}">🎯 ${escapeHtmlAttr(g.Name)}</option>`).join('');
    }
}

function toggleBillRailFields() {
    const railType = document.getElementById('billRailType')?.value || 'account';
    const isBundled = railType === 'bundled';
    document.getElementById('billAccountWrap')?.classList.toggle('hidden', isBundled);
    document.getElementById('billBundledWrap')?.classList.toggle('hidden', !isBundled);
}

function toggleBillCadenceMonths() {
    const cad = document.getElementById('billCadence')?.value || 'monthly';
    const wrap = document.getElementById('billDueMonthsWrap');
    if (wrap) wrap.classList.toggle('hidden', cad === 'monthly');
    const inp = document.getElementById('billDueMonths');
    if (inp && !inp.value.trim()) {
        if (cad === 'quarterly') inp.value = '1, 4, 6, 9';
        else if (cad === 'semi_annual') inp.value = '1, 7';
        else if (cad === 'annual') inp.value = '1';
    }
}

let billModalPrefillBackup = null;

function populateBillAttachTargetDropdown() {
    const row = document.getElementById('billAttachExistingRow');
    const sel = document.getElementById('billAttachTargetSelect');
    if (!row || !sel) return;
    const hasBills = Array.isArray(db.bills) && db.bills.length > 0;
    if (editingBillIdx >= 0 || !hasBills) {
        row.classList.add('hidden');
        sel.value = '';
        return;
    }
    const opts = [`<option value="">+ Create as New Recurring Bill</option>`];
    db.bills.forEach((b, i) => {
        const cat = (db.categories || []).find(c => c.Category_ID === b.categoryId);
        const catSuffix = cat ? ` (${cat.Name})` : '';
        opts.push(`<option value="${i}">Attach vendor to: ${escapeHtmlAttr(b.name || b.id)}${escapeHtmlAttr(catSuffix)}</option>`);
    });
    sel.innerHTML = opts.join('');
    sel.value = '';
    row.classList.remove('hidden');
}

function handleBillAttachTargetChange() {
    const sel = document.getElementById('billAttachTargetSelect');
    if (!sel) return;
    const rawVal = sel.value;
    if (rawVal === '') {
        // Revert back to creating a new bill with original prefill
        editingBillIdx = -1;
        billEditOrigSnapshot = null;
        document.getElementById('billModalTitle').textContent = 'Add Recurring Bill';
        document.getElementById('deleteBillModalBtn')?.classList.add('hidden');
        populateBillModalDropdowns('');
        applyBillFormValues(billModalPrefillBackup || {});
        return;
    }
    const targetIdx = parseInt(rawVal, 10);
    if (isNaN(targetIdx) || !db.bills || !db.bills[targetIdx]) return;
    const targetBill = db.bills[targetIdx];
    editingBillIdx = targetIdx;
    billEditOrigSnapshot = {
        railType: targetBill.paymentRail ? targetBill.paymentRail.type : 'account',
        accountId: targetBill.paymentRail ? targetBill.paymentRail.accountId : '',
        parentBillId: targetBill.paymentRail ? targetBill.paymentRail.parentBillId : '',
        isActive: targetBill.isActive !== false
    };
    populateBillModalDropdowns(targetBill.id);
    document.getElementById('billModalTitle').textContent = `Attach Vendor to "${targetBill.name || 'Existing Bill'}"`;
    document.getElementById('deleteBillModalBtn')?.classList.add('hidden');

    // Merge prefilled vendor alias(es) into existing bill's merchantMatch without duplicates
    const existingAliases = Array.isArray(targetBill.merchantMatch) ? [...targetBill.merchantMatch] : [];
    const seen = new Set(existingAliases.map(s => String(s || '').toLowerCase().trim()).filter(Boolean));
    const prefillAliases = billModalPrefillBackup && Array.isArray(billModalPrefillBackup.merchantMatch)
        ? billModalPrefillBackup.merchantMatch
        : (billModalPrefillBackup && billModalPrefillBackup.name ? [billModalPrefillBackup.name] : []);
    prefillAliases.forEach(alias => {
        const clean = String(alias || '').trim();
        if (clean && !seen.has(clean.toLowerCase())) {
            existingAliases.push(clean);
            seen.add(clean.toLowerCase());
        }
    });

    applyBillFormValues({
        ...targetBill,
        merchantMatch: existingAliases
    });
}

function applyBillFormValues(b) {
    document.getElementById('billName').value = b.name || '';
    setSelectValueSafe('billCatSelect', b.categoryId || '');
    document.getElementById('billMerchantMatch').value = Array.isArray(b.merchantMatch) ? b.merchantMatch.join(', ') : (b.merchantMatch || '');
    setSelectValueSafe('billRailType', (b.paymentRail && b.paymentRail.type) || 'account');
    setSelectValueSafe('billAccountSelect', (b.paymentRail && b.paymentRail.accountId) || '');
    setSelectValueSafe('billParentSelect', (b.paymentRail && b.paymentRail.parentBillId) || '');
    setSelectValueSafe('billPayMethod', (b.paymentRail && b.paymentRail.payMethod) || 'autopay');
    setSelectValueSafe('billBundleMode', (b.bundleConfig && b.bundleConfig.mode) || 'split_allocation');
    document.getElementById('billStandaloneValue').value = (b.bundleConfig && b.bundleConfig.standaloneValue !== undefined) ? b.bundleConfig.standaloneValue : '';
    setSelectValueSafe('billCadence', (b.schedule && b.schedule.cadence) || 'monthly');
    document.getElementById('billDueDay').value = (b.schedule && b.schedule.dueDay) || 1;
    document.getElementById('billGraceDays').value = (b.schedule && b.schedule.graceDays !== undefined) ? b.schedule.graceDays : 4;
    document.getElementById('billDueMonths').value = (b.schedule && Array.isArray(b.schedule.dueMonths) && b.schedule.cadence !== 'monthly') ? b.schedule.dueMonths.join(', ') : '';
    document.getElementById('billExpectedAmt').value = (b.amount && b.amount.expected !== undefined) ? b.amount.expected : '';
    setSelectValueSafe('billAmtType', (b.amount && b.amount.type) || 'fixed');
    setSelectValueSafe('billGoalSelect', b.goalGroupId || '');
    document.getElementById('billNotes').value = b.notes || '';
    document.getElementById('billIsActive').checked = b.isActive !== false;

    const advDetails = document.getElementById('billAdvancedDetails');
    if (advDetails) {
        advDetails.open = Boolean((b.paymentRail && b.paymentRail.type === 'bundled') || b.goalGroupId);
    }

    toggleBillRailFields();
    toggleBillCadenceMonths();
}

function openBillModal(idx = -1, prefill = null) {
    editingBillIdx = idx;
    billModalPrefillBackup = idx < 0 ? (prefill ? JSON.parse(JSON.stringify(prefill)) : {}) : null;
    const modal = document.getElementById('billModal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('flex');

    const existing = idx >= 0 && db.bills && db.bills[idx] ? db.bills[idx] : null;
    billEditOrigSnapshot = existing ? {
        railType: existing.paymentRail ? existing.paymentRail.type : 'account',
        accountId: existing.paymentRail ? existing.paymentRail.accountId : '',
        parentBillId: existing.paymentRail ? existing.paymentRail.parentBillId : '',
        isActive: existing.isActive !== false
    } : null;

    populateBillModalDropdowns(existing ? existing.id : '');
    document.getElementById('billModalTitle').textContent = existing ? 'Edit Recurring Bill' : 'Add Recurring Bill';
    document.getElementById('deleteBillModalBtn')?.classList.toggle('hidden', !existing);

    populateBillAttachTargetDropdown();
    const b = existing || prefill || {};
    applyBillFormValues(b);
}

function closeBillModal() {
    const m = document.getElementById('billModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function saveBill() {
    const name = document.getElementById('billName').value.trim();
    const categoryId = document.getElementById('billCatSelect').value;
    const matchRaw = document.getElementById('billMerchantMatch').value.trim();
    const merchantMatch = matchRaw ? matchRaw.split(',').map(s => s.trim()).filter(Boolean) : [name];
    const railType = document.getElementById('billRailType').value;
    const accountId = railType === 'account' ? document.getElementById('billAccountSelect').value : null;
    const parentBillId = railType === 'bundled' ? document.getElementById('billParentSelect').value : null;
    const payMethod = document.getElementById('billPayMethod').value;
    const bundleMode = document.getElementById('billBundleMode').value;
    const expected = parseFloat(document.getElementById('billExpectedAmt').value);
    const amtType = document.getElementById('billAmtType').value;
    const standaloneRaw = parseFloat(document.getElementById('billStandaloneValue').value);
    const cadence = document.getElementById('billCadence').value;
    const dueDay = Math.max(1, Math.min(31, parseInt(document.getElementById('billDueDay').value, 10) || 1));
    const graceDays = Math.max(0, Math.min(15, parseInt(document.getElementById('billGraceDays').value, 10) || 4));
    const goalGroupId = document.getElementById('billGoalSelect').value || null;
    const notes = document.getElementById('billNotes').value.trim();
    const isActive = document.getElementById('billIsActive').checked;

    if (!name || !categoryId) return alert('Please enter a Bill Name and select a Category.');
    if (railType === 'account' && !accountId) return alert('Please select an Expected Account.');
    if (railType === 'bundled' && !parentBillId) return alert('Please select a Parent Bill for this bundled service.');
    if (isNaN(expected) || expected < 0) return alert('Please enter a valid expected amount ($0 or greater).');

    let dueMonths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    if (cadence !== 'monthly') {
        const parsedMonths = (document.getElementById('billDueMonths').value || '')
            .split(',').map(s => parseInt(s.trim(), 10)).filter(n => n >= 1 && n <= 12);
        if (parsedMonths.length === 0) return alert('Please enter at least one active month number (1–12) for this non-monthly bill.');
        dueMonths = Array.from(new Set(parsedMonths)).sort((a, b) => a - b);
    }

    // Forward-only impact confirmation when editing Paid Via or pausing an existing bill
    if (editingBillIdx >= 0 && billEditOrigSnapshot) {
        const railChanged = billEditOrigSnapshot.railType !== railType ||
            billEditOrigSnapshot.accountId !== (accountId || '') ||
            billEditOrigSnapshot.parentBillId !== (parentBillId || '');
        const pausedNow = billEditOrigSnapshot.isActive && !isActive;
        if (railChanged || pausedNow) {
            const ok = confirm(
                `Forward-Only Change Notice:\n\nUpdating "${name}" (${pausedNow ? 'pausing bill' : 'changing payment rail'}) applies to current and future projections only.\nHistorical ledger transactions remain untouched.\n\nSave this update?`
            );
            if (!ok) return;
        }
    }

    if (!Array.isArray(db.bills)) db.bills = [];
    const payload = {
        id: (editingBillIdx >= 0 && db.bills[editingBillIdx]) ? db.bills[editingBillIdx].id : ('bill_' + Date.now().toString(36)),
        name,
        isActive,
        categoryId,
        merchantMatch,
        paymentRail: {
            type: railType,
            accountId: railType === 'account' ? accountId : null,
            parentBillId: railType === 'bundled' ? parentBillId : null,
            payMethod
        },
        bundleConfig: railType === 'bundled' ? {
            mode: bundleMode,
            allocatedAmount: bundleMode === 'included_perk' ? 0 : expected,
            standaloneValue: !isNaN(standaloneRaw) && standaloneRaw >= 0 ? standaloneRaw : expected
        } : null,
        schedule: {
            cadence,
            dueDay,
            dueMonths,
            graceDays
        },
        amount: {
            expected: (railType === 'bundled' && bundleMode === 'included_perk') ? 0 : expected,
            type: amtType
        },
        goalGroupId,
        notes
    };

    pushUndoSnapshot(editingBillIdx >= 0 ? `Updated bill "${name}"` : `Added bill "${name}"`);
    if (editingBillIdx >= 0) db.bills[editingBillIdx] = payload;
    else db.bills.push(payload);

    saveDataToLocal();
    closeBillModal();
    renderAll();
}

function deleteBill(idx, fromModal = false) {
    if (!db.bills || !db.bills[idx]) return;
    const b = db.bills[idx];
    pushUndoSnapshot(`Deleted bill "${b.name}"`);
    pushRecentlyDeleted(
        'bill',
        b.name || b.id,
        `Day ${(b.schedule && b.schedule.dueDay) || 1} • ${fmtCurrency(b.amount && b.amount.expected)}`,
        { bill: b }
    );
    db.bills.splice(idx, 1);
    if (fromModal) closeBillModal();
    saveDataToLocal();
    renderAll();
}

// --- LEDGER PROMOTE & SCAN LEDGER FOR RECURRING BILLS ---
function promoteTxnToBill(txnIdx) {
    const t = db.transactions[txnIdx];
    if (!t) return;
    const dayNum = t.Date ? (parseInt(t.Date.split('-')[2], 10) || 1) : 1;
    openBillModal(-1, {
        name: t.Merchant || 'Recurring Bill',
        categoryId: t.Category_ID || '',
        merchantMatch: [t.Merchant || ''],
        paymentRail: { type: 'account', accountId: t.Account_ID || '', parentBillId: null, payMethod: 'autopay' },
        schedule: { cadence: 'monthly', dueDay: dayNum, dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], graceDays: 4 },
        amount: { expected: Math.abs(Number(t.Amount) || 0), type: 'fixed' },
        isActive: true
    });
}

function scanLedgerForRecurringBills() {
    const byKey = new Map();
    (db.transactions || []).forEach(t => {
        if (t.Include !== '1' || !t.Merchant || !t.Category_ID || !t.Month) return;
        const amt = Number(t.Amount) || 0;
        if (amt <= 0) return;
        if (isIncomeGroupId(t.Group_ID)) return;
        const key = `${t.Merchant.toLowerCase().trim()}||${t.Category_ID}`;
        if (!byKey.has(key)) byKey.set(key, { merchant: t.Merchant.trim(), catId: t.Category_ID, accId: t.Account_ID, months: new Set(), amounts: [], days: [] });
        const rec = byKey.get(key);
        rec.months.add(t.Month);
        rec.amounts.push(amt);
        if (t.Date) rec.days.push(parseInt(t.Date.split('-')[2], 10) || 1);
    });

    const existingMatchTokens = new Set();
    (db.bills || []).forEach(b => {
        if (b.name) existingMatchTokens.add(String(b.name).toLowerCase().trim());
        if (Array.isArray(b.merchantMatch)) {
            b.merchantMatch.forEach(m => {
                const tok = String(m || '').toLowerCase().trim();
                if (tok) existingMatchTokens.add(tok);
            });
        }
    });

    scannedBillCandidates = [];
    byKey.forEach(rec => {
        if (rec.months.size < 2) return;
        if (existingMatchTokens.has(rec.merchant.toLowerCase().trim())) return;
        const avgAmt = rec.amounts.reduce((s, x) => s + x, 0) / rec.amounts.length;
        const isFixed = rec.amounts.every(a => Math.abs(a - avgAmt) < 0.05);
        const avgDay = Math.round(rec.days.reduce((s, d) => s + d, 0) / Math.max(1, rec.days.length));
        scannedBillCandidates.push({
            selected: false,
            attachBillId: '',
            name: rec.merchant,
            categoryId: rec.catId,
            accountId: rec.accId,
            expected: Number(avgAmt.toFixed(2)),
            amtType: isFixed ? 'fixed' : 'variable',
            dueDay: Math.max(1, Math.min(28, avgDay)),
            monthCount: rec.months.size
        });
    });

    const bodyEl = document.getElementById('scanBillsListBody');
    const modal = document.getElementById('scanBillsModal');
    if (!bodyEl || !modal) return;

    if (scannedBillCandidates.length === 0) {
        return alert('No new recurring bills detected (requires an unmatched merchant + category appearing in at least 2 different months).');
    }

    const existingBills = Array.isArray(db.bills) ? db.bills : [];
    const buildAttachOptions = () => {
        const opts = [`<option value="">+ New Bill</option>`];
        existingBills.forEach(b => {
            opts.push(`<option value="${escapeHtmlAttr(b.id)}">Attach → ${escapeHtmlAttr(b.name || b.id)}</option>`);
        });
        return opts.join('');
    };
    const attachOptsHtml = buildAttachOptions();

    bodyEl.innerHTML = scannedBillCandidates.map((c, i) => {
        const cat = db.categories.find(x => x.Category_ID === c.categoryId);
        const acc = db.accounts.find(x => x.Account_ID === c.accountId);
        return `
          <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3.5 py-2.5 bg-white hover:bg-slate-50">
            <label class="flex items-center gap-2.5 min-w-0 flex-1 cursor-pointer">
              <input id="scanBillChk_${i}" type="checkbox" onchange="toggleScannedBillSelection(${i}, this.checked)" class="accent-indigo-600 cursor-pointer shrink-0" />
              <div class="min-w-0">
                <div class="font-bold text-slate-900 truncate">${escapeHtmlAttr(c.name)}</div>
                <div class="text-[10px] text-slate-500">${escapeHtmlAttr(acc ? acc.Name : c.accountId)} · ${escapeHtmlAttr(cat ? cat.Name : c.categoryId)} · Day ${c.dueDay} · Seen in ${c.monthCount} mos</div>
              </div>
            </label>
            <div class="flex items-center gap-2.5 shrink-0 pl-6 sm:pl-0">
              ${existingBills.length > 0 ? `<select onchange="setScannedBillAttachTarget(${i}, this.value)" class="border border-slate-200 rounded px-2 py-1 text-[11px] bg-white text-slate-700 max-w-[165px]" title="Create a new bill or attach this vendor alias to an existing bill">${attachOptsHtml}</select>` : ''}
              <span class="font-mono-num font-bold text-slate-900 text-right min-w-[76px]">${fmtCurrency(c.expected)} <span class="text-[9px] text-slate-400 font-sans block sm:inline">(${c.amtType})</span></span>
            </div>
          </div>`;
    }).join('');

    updateScanBillsCountUI();
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function toggleScannedBillSelection(idx, isChecked) {
    if (!scannedBillCandidates[idx]) return;
    scannedBillCandidates[idx].selected = Boolean(isChecked);
    updateScanBillsCountUI();
}

function setScannedBillAttachTarget(idx, billId) {
    if (!scannedBillCandidates[idx]) return;
    scannedBillCandidates[idx].attachBillId = billId || '';
    if (billId) {
        scannedBillCandidates[idx].selected = true;
        const chk = document.getElementById(`scanBillChk_${idx}`);
        if (chk) chk.checked = true;
    }
    updateScanBillsCountUI();
}

function setAllScannedBillsSelected(flag) {
    scannedBillCandidates.forEach((c, i) => {
        c.selected = Boolean(flag);
        const chk = document.getElementById(`scanBillChk_${i}`);
        if (chk) chk.checked = Boolean(flag);
    });
    updateScanBillsCountUI();
}

function updateScanBillsCountUI() {
    const countEl = document.getElementById('scanBillsSelectedCount');
    const selectedCount = scannedBillCandidates.filter(c => c.selected).length;
    if (countEl) {
        countEl.textContent = `${selectedCount} of ${scannedBillCandidates.length} selected`;
    }
}

function closeScanBillsModal() {
    const m = document.getElementById('scanBillsModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function importSelectedScannedBills() {
    const chosen = scannedBillCandidates.filter(c => c.selected);
    if (chosen.length === 0) return closeScanBillsModal();
    if (!Array.isArray(db.bills)) db.bills = [];

    let createdCount = 0;
    let attachedCount = 0;
    chosen.forEach(c => {
        if (c.attachBillId && db.bills.some(b => b.id === c.attachBillId)) attachedCount++;
        else createdCount++;
    });

    const parts = [];
    if (createdCount > 0) parts.push(`added ${createdCount} bill${createdCount === 1 ? '' : 's'}`);
    if (attachedCount > 0) parts.push(`attached ${attachedCount} vendor alias${attachedCount === 1 ? '' : 'es'}`);
    pushUndoSnapshot(`Ledger Bill Scan: ${parts.join(' & ')}`);

    chosen.forEach((c, idx) => {
        if (c.attachBillId) {
            const target = db.bills.find(b => b.id === c.attachBillId);
            if (target) {
                if (!Array.isArray(target.merchantMatch)) target.merchantMatch = [];
                const exists = target.merchantMatch.some(m => String(m || '').toLowerCase().trim() === c.name.toLowerCase().trim());
                if (!exists) target.merchantMatch.push(c.name);
                return;
            }
        }
        db.bills.push({
            id: `bill_scan_${Date.now().toString(36)}_${idx}`,
            name: c.name,
            isActive: true,
            categoryId: c.categoryId,
            merchantMatch: [c.name],
            paymentRail: { type: 'account', accountId: c.accountId, parentBillId: null, payMethod: 'autopay' },
            bundleConfig: null,
            schedule: { cadence: 'monthly', dueDay: c.dueDay, dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], graceDays: 4 },
            amount: { expected: c.expected, type: c.amtType },
            goalGroupId: null,
            notes: 'Auto-detected from ledger history'
        });
    });
    saveDataToLocal();
    closeScanBillsModal();
    renderAll();
}

// --- BUDGET CANVAS HELPER: SCHEDULED BILLS EXCEED TARGET ---
function getScheduledBillsSumForCategory(categoryId, yyyy_mm) {
    if (!categoryId || !Array.isArray(db.bills)) return 0;
    return db.bills
        .filter(b => isBillDueInMonth(b, yyyy_mm) && b.categoryId === categoryId)
        .reduce((s, b) => {
            if (b.paymentRail && b.paymentRail.type === 'bundled' && b.bundleConfig && b.bundleConfig.mode === 'included_perk') return s;
            return s + (Number(b.amount && b.amount.expected) || 0);
        }, 0);
}

// --- BILL PAY & WALLET GUIDE MODAL ---
function openBillPayGuideModal(focusAnchor = '') {
    const m = document.getElementById('billPayGuideModal');
    if (!m) return;
    m.classList.remove('hidden');
    m.classList.add('flex');
    if (focusAnchor === 'points') {
        const el = document.getElementById('billGuidePointsSection');
        if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
}

function closeBillPayGuideModal() {
    const m = document.getElementById('billPayGuideModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

// --- NON-BLOCKING WALLET / CASH ACCOUNT HELPER ---
function handleAccountNameWalletHint(nameVal) {
    const card = document.getElementById('walletAccountHelperCard');
    if (!card) return;
    if (editingAccIdx >= 0 || isHelperDismissed('add_wallet_account_hint')) {
        card.classList.add('hidden');
        return;
    }
    const alreadyHasWallet = getTrackedWalletAccounts().length > 0;
    if (alreadyHasWallet) {
        card.classList.add('hidden');
        return;
    }
    const looksLikeWallet = WALLET_NAME_REGEX.test(String(nameVal || ''));
    card.classList.toggle('hidden', !looksLikeWallet);
}

function dismissWalletAccountHelper() {
    dismissHelper('add_wallet_account_hint');
    document.getElementById('walletAccountHelperCard')?.classList.add('hidden');
}
