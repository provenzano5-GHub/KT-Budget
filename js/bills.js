// KTBudget — v6.2.7 Bill Pay Engine, Multi-Payment Stamp Fix, Year-Long Paused Bill Visibility, Orphan Indicators & Alpha DB Sort

const UI_PREFS_STORAGE_KEY = 'ktbudget_ui_prefs_v1';
let billPayState = {
    scope: 'all',          // 'all' | 'personal' | 'business' (independent, defaults to All)
    lens: 'schedule',      // 'schedule' (default compact 12-mo) | 'current' | 'runway'
    sortMode: 'dueDay',    // 'dueDay' | 'alpha' (interleaves paused bills alphabetically)
    tier3Collapsed: false,
    showAll12Months: false
};
let scanIncludeTransfers = true;
let scanRecencyMonths = 3; // 3 | 6 | 0 (All History)
let scanFixedOnly = false;
let billBudgetAssistCtx = null;

function isTxnExcludedFromBill(t, billId) {
    return Boolean(t && billId && Array.isArray(t.excludedBillIds) && t.excludedBillIds.includes(billId));
}

function addTxnExcludedBillId(t, billId) {
    if (!t || !billId) return;
    if (!Array.isArray(t.excludedBillIds)) t.excludedBillIds = [];
    if (!t.excludedBillIds.includes(billId)) t.excludedBillIds.push(billId);
}

function removeTxnExcludedBillId(t, billId) {
    if (!t || !billId || !Array.isArray(t.excludedBillIds)) return;
    t.excludedBillIds = t.excludedBillIds.filter(id => id !== billId);
    if (t.excludedBillIds.length === 0) delete t.excludedBillIds;
}

function ciSortStr(a, b) {
    return String(a || '').toLowerCase().localeCompare(String(b || '').toLowerCase());
}
let pendingTxnBillMeta = null; // { billId, billPeriod } when + Log opens Transaction modal
let editingBillIdx = -1;
let billEditOrigSnapshot = null;
let scannedBillCandidates = [];

// --- MEMOIZED BILL MATCHING CACHE & LAZY RENDER TRACKING (v6.2.3) ---
let _billCacheGeneration = 0;
let _billPayLastRenderKey = '';
const _ymdUtcMsCache = new Map();
let _billEngineCache = {
    versionKey: '',
    txnsByMonth: new Map(),
    txnsByBillPeriod: new Map(),
    maxDateByMonth: new Map(),
    txnsByAccount: new Map(),
    latestAccDateCache: new Map(),
    accountMap: new Map(),
    categoryMap: new Map(),
    groupMap: new Map(),
    catToGroupMap: new Map(),
    billMap: new Map(),
    billIdxMap: new Map(),
    hasAnyModeABundle: false,
    earliestTxnMonthByYear: new Map(),
    explicitCountByBillId: new Map(),
    explicitMonthsByBillId: new Map(),
    monthResults: new Map(),
    unsplitTxnMapByMonth: new Map(),
    matchedTxnToBillMapByMonth: new Map(),
    yearStatusByMonth: new Map(),
    yearActivityByYear: new Map(),
    linkedCountsCache: new Map()
};

function invalidateBillMatchCache() {
    _billCacheGeneration++;
    _billEngineCache.versionKey = '';
    _billEngineCache.monthResults.clear();
    _billEngineCache.unsplitTxnMapByMonth.clear();
    _billEngineCache.matchedTxnToBillMapByMonth.clear();
    _billEngineCache.yearStatusByMonth.clear();
    _billEngineCache.yearActivityByYear.clear();
    _billEngineCache.linkedCountsCache.clear();
    _billEngineCache.latestAccDateCache.clear();
    _billPayLastRenderKey = '';
}

function getTodayYmdLocal() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

function getAdjacentYearMonth(yyyy_mm, deltaMonths) {
    const [y, m] = String(yyyy_mm || '').split('-').map(Number);
    if (!y || !m) return yyyy_mm;
    const d = new Date(Date.UTC(y, m - 1 + deltaMonths, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

function ensureBillEngineIndex() {
    const todayTag = getTodayYmdLocal();
    const versionKey = [
        _billCacheGeneration,
        todayTag,
        (typeof isDemoSandbox !== 'undefined' && isDemoSandbox) ? 1 : 0,
        (db && db.lastModified) || 0,
        (db && db.transactions ? db.transactions.length : 0),
        (db && db.bills ? db.bills.length : 0),
        (db && db.accounts ? db.accounts.length : 0),
        (db && db.categories ? db.categories.length : 0),
        (db && db.groups ? db.groups.length : 0),
        (db && db.group_category ? db.group_category.length : 0)
    ].join('|');

    if (_billEngineCache.versionKey === versionKey) return _billEngineCache;

    const txnsByMonth = new Map();
    const txnsByBillPeriod = new Map();
    const maxDateByMonth = new Map();
    const earliestTxnMonthByYear = new Map();
    const explicitCountByBillId = new Map();
    const explicitMonthsByBillId = new Map();
    const txnsByAccount = new Map();
    const accountMap = new Map();
    const categoryMap = new Map();
    const groupMap = new Map();
    const catToGroupMap = new Map();
    const billMap = new Map();
    const billIdxMap = new Map();

    (db.accounts || []).forEach(a => { if (a && a.Account_ID) accountMap.set(a.Account_ID, a); });
    (db.categories || []).forEach(c => { if (c && c.Category_ID) categoryMap.set(c.Category_ID, c); });
    (db.groups || []).forEach(g => { if (g && g.Group_ID) groupMap.set(g.Group_ID, g); });
    (db.group_category || []).forEach(gc => { if (gc && gc.Category_ID && !catToGroupMap.has(gc.Category_ID)) catToGroupMap.set(gc.Category_ID, gc.Group_ID); });
    (db.bills || []).forEach((b, i) => { if (b && b.id) { billMap.set(b.id, b); billIdxMap.set(b.id, i); } });

    const pushToBucket = (map, key, item) => {
        if (!key) return;
        let arr = map.get(key);
        if (!arr) { arr = []; map.set(key, arr); }
        arr.push(item);
    };

    (db.transactions || []).forEach(t => {
        if (!t || t.Include !== '1') return;
        const mo = t.Month || (t.Date ? String(t.Date).slice(0, 7) : '');
        if (mo) {
            pushToBucket(txnsByMonth, mo, t);
            const yrKey = mo.slice(0, 4);
            const prevEarliest = earliestTxnMonthByYear.get(yrKey);
            if (!prevEarliest || mo < prevEarliest) earliestTxnMonthByYear.set(yrKey, mo);
            if (t.Date) {
                const prevMax = maxDateByMonth.get(mo);
                if (!prevMax || t.Date > prevMax) maxDateByMonth.set(mo, t.Date);
            }
        }
        if (t.Date) {
            const dateMo = String(t.Date).slice(0, 7);
            if (dateMo && dateMo !== mo) pushToBucket(txnsByMonth, dateMo, t);
        }
        if (t.billPeriod) pushToBucket(txnsByBillPeriod, t.billPeriod, t);
        if (t.billId) {
            explicitCountByBillId.set(t.billId, (explicitCountByBillId.get(t.billId) || 0) + 1);
            const effMo = t.billPeriod || mo;
            if (effMo) {
                let mSet = explicitMonthsByBillId.get(t.billId);
                if (!mSet) { mSet = new Set(); explicitMonthsByBillId.set(t.billId, mSet); }
                mSet.add(effMo);
            }
        }
        if (t.Account_ID && t.Date) pushToBucket(txnsByAccount, t.Account_ID, t);
    });

    const hasAnyModeABundle = (db.bills || []).some(b =>
        b && b.isActive !== false &&
        b.paymentRail && b.paymentRail.type === 'bundled' &&
        (!b.bundleConfig || b.bundleConfig.mode !== 'included_perk')
    );

    _billEngineCache = {
        versionKey,
        txnsByMonth,
        txnsByBillPeriod,
        maxDateByMonth,
        txnsByAccount,
        latestAccDateCache: new Map(),
        accountMap,
        categoryMap,
        groupMap,
        catToGroupMap,
        billMap,
        billIdxMap,
        earliestTxnMonthByYear,
        explicitCountByBillId,
        explicitMonthsByBillId,
        hasAnyModeABundle,
        monthResults: new Map(),
        unsplitTxnMapByMonth: new Map(),
        matchedTxnToBillMapByMonth: new Map(),
        yearStatusByMonth: new Map(),
        yearActivityByYear: new Map(),
        linkedCountsCache: new Map()
    };
    return _billEngineCache;
}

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
    if (!ymd) return NaN;
    const key = String(ymd);
    if (_ymdUtcMsCache.has(key)) return _ymdUtcMsCache.get(key);
    const parts = key.split('-').map(Number);
    if (parts.length !== 3 || parts.some(isNaN)) return NaN;
    const ms = Date.UTC(parts[0], parts[1] - 1, parts[2]);
    if (_ymdUtcMsCache.size > 4000) _ymdUtcMsCache.clear();
    _ymdUtcMsCache.set(key, ms);
    return ms;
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

const BILL_MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function getBillYearStatus(bill, currMo) {
    if (!bill || !currMo) {
        return { dueMonths: [], paidMonths: [], unpaidPastMonths: [], unpaidPastLabels: [], futureMonths: [], lastPaidYm: '', lastPaidLabel: '', lastPaidAmt: null, nextDueLabel: '', cadenceShort: '' };
    }
    const idx = ensureBillEngineIndex();
    let moCache = idx.yearStatusByMonth.get(currMo);
    if (!moCache) {
        moCache = new Map();
        idx.yearStatusByMonth.set(currMo, moCache);
    }
    if (moCache.has(bill.id)) return moCache.get(bill.id);

    const [yearNum, currM] = String(currMo).split('-').map(Number);
    const yearStr = String(yearNum || new Date().getFullYear());
    const dueMonths = [...new Set(getBillDueMonths(bill))].sort((a, b) => a - b);
    const earliestInYear = idx.earliestTxnMonthByYear.get(yearStr) || `${yearStr}-01`;
    const earliestMoNum = parseInt(String(earliestInYear).split('-')[1], 10) || 1;

    const paidMonths = [];
    const unpaidPastMonths = [];
    const futureMonths = [];
    let lastPaidYm = '';
    let lastPaidAmt = null;

    const findBillResultInMonth = (ym) => {
        const list = matchBillsForMonth(ym);
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r.bill && r.bill.id === bill.id) return r;
            if (r.children && r.children.length > 0) {
                for (let j = 0; j < r.children.length; j++) {
                    if (r.children[j].bill && r.children[j].bill.id === bill.id) return r.children[j];
                }
            }
        }
        return null;
    };

    dueMonths.forEach(m => {
        if (m <= currM) {
            const ym = `${yearStr}-${String(m).padStart(2, '0')}`;
            const res = findBillResultInMonth(ym);
            const isPaid = Boolean(res && (res.status === 'paid' || res.status === 'covered_bundle'));
            if (isPaid) {
                paidMonths.push(m);
                lastPaidYm = ym;
                lastPaidAmt = res.actualAmt;
            } else if (m < currM && m >= earliestMoNum) {
                unpaidPastMonths.push(m);
            }
        } else {
            futureMonths.push(m);
        }
    });

    const unpaidPastLabels = unpaidPastMonths.map(m => BILL_MONTH_SHORT[m - 1] || String(m));
    const lastPaidLabel = lastPaidYm
        ? `${BILL_MONTH_SHORT[(parseInt(lastPaidYm.slice(5, 7), 10) || 1) - 1]} ${lastPaidYm.slice(0, 4)}`
        : '';

    let nextDueLabel = '';
    if (futureMonths.length > 0) {
        nextDueLabel = BILL_MONTH_SHORT[futureMonths[0] - 1];
    } else if (dueMonths.length > 0) {
        nextDueLabel = `${BILL_MONTH_SHORT[dueMonths[0] - 1]} ${yearNum + 1}`;
    }

    const cad = (bill.schedule && bill.schedule.cadence) || 'monthly';
    const cadMap = { monthly: '/mo', quarterly: '/qtr', semi_annual: '/6mo', annual: '/yr' };
    const statusObj = {
        dueMonths,
        paidMonths,
        unpaidPastMonths,
        unpaidPastLabels,
        futureMonths,
        lastPaidYm,
        lastPaidLabel,
        lastPaidAmt,
        nextDueLabel,
        cadenceShort: cadMap[cad] || ''
    };
    moCache.set(bill.id, statusObj);
    return statusObj;
}

function getBillYearActivitySummary(bill, yearStr) {
    const empty = { hasActivity: false, paidMonths: [], lastPaidYm: '', lastPaidLabel: '', lastPaidAmt: null };
    if (!bill || !yearStr) return empty;
    const idx = ensureBillEngineIndex();
    let yrMap = idx.yearActivityByYear.get(yearStr);
    if (!yrMap) {
        yrMap = new Map();
        idx.yearActivityByYear.set(yearStr, yrMap);
    }
    if (yrMap.has(bill.id)) return yrMap.get(bill.id);

    const paidMonths = [];
    let lastPaidYm = '';
    let lastPaidAmt = null;

    for (let m = 1; m <= 12; m++) {
        const ym = `${yearStr}-${String(m).padStart(2, '0')}`;
        // Skip months that have zero transactions and zero explicit billPeriod stamps
        if (!idx.txnsByMonth.has(ym) && !idx.txnsByBillPeriod.has(ym)) continue;
        const list = matchBillsForMonth(ym);
        let hit = null;
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r.bill && r.bill.id === bill.id) { hit = r; break; }
            if (r.children && r.children.length > 0) {
                for (let j = 0; j < r.children.length; j++) {
                    if (r.children[j].bill && r.children[j].bill.id === bill.id) { hit = r.children[j]; break; }
                }
                if (hit) break;
            }
        }
        if (hit && hit.actualAmt !== null && hit.actualAmt !== undefined && (hit.matchedTxns && hit.matchedTxns.length > 0)) {
            paidMonths.push(m);
            lastPaidYm = ym;
            lastPaidAmt = hit.actualAmt;
        }
    }

    const lastPaidLabel = lastPaidYm
        ? `${BILL_MONTH_SHORT[(parseInt(lastPaidYm.slice(5, 7), 10) || 1) - 1]} ${lastPaidYm.slice(0, 4)}`
        : '';

    const summary = {
        hasActivity: paidMonths.length > 0,
        paidMonths,
        lastPaidYm,
        lastPaidLabel,
        lastPaidAmt
    };
    yrMap.set(bill.id, summary);
    return summary;
}

function getBillLinkedTxnCounts(bill) {
    if (!bill || !bill.id) return { explicit: 0, heuristic: 0, total: 0 };
    const idx = ensureBillEngineIndex();
    if (idx.linkedCountsCache.has(bill.id)) return idx.linkedCountsCache.get(bill.id);

    const explicit = idx.explicitCountByBillId.get(bill.id) || 0;
    const patterns = (bill.merchantMatch || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
    let heuristic = 0;

    if (patterns.length > 0) {
        const txns = db.transactions || [];
        for (let i = 0; i < txns.length; i++) {
            const t = txns[i];
            if (!t || t.Include !== '1') continue;
            if (t.billId) continue; // already counted if bill.id, or claimed by another bill
            if (isTxnExcludedFromBill(t, bill.id)) continue;
            if (bill.categoryId && t.Category_ID !== bill.categoryId) continue;
            const merchLow = String(t.Merchant || '').toLowerCase();
            if (patterns.some(p => merchLow.includes(p))) heuristic++;
        }
    }

    const res = { explicit, heuristic, total: explicit + heuristic };
    idx.linkedCountsCache.set(bill.id, res);
    return res;
}

function getBillImpact(bill) {
    if (!bill) return 'personal';
    const idx = ensureBillEngineIndex();
    if (bill.categoryId) {
        const cat = idx.categoryMap.get(bill.categoryId);
        if (cat && cat.Impact) return cat.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
        const grpId = idx.catToGroupMap.get(bill.categoryId);
        if (grpId) {
            const grp = idx.groupMap.get(grpId);
            if (grp && grp.Impact) return grp.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
        }
    }
    if (bill.goalGroupId) {
        const gg = idx.groupMap.get(bill.goalGroupId);
        if (gg && gg.Impact) return gg.Impact.toLowerCase() === 'business' ? 'business' : 'personal';
    }
    return 'personal';
}

function getBillCategoryMeta(bill) {
    const idx = ensureBillEngineIndex();
    const cat = bill && bill.categoryId ? (idx.categoryMap.get(bill.categoryId) || null) : null;
    const grpId = cat ? idx.catToGroupMap.get(cat.Category_ID) : null;
    const grp = grpId ? (idx.groupMap.get(grpId) || null) : null;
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
    const idx = ensureBillEngineIndex();
    const cacheKey = `${accountId}|${upToMonth || ''}`;
    if (idx.latestAccDateCache.has(cacheKey)) return idx.latestAccDateCache.get(cacheKey);
    const accTxns = idx.txnsByAccount.get(accountId) || [];
    let latest = '';
    for (let i = 0; i < accTxns.length; i++) {
        const t = accTxns[i];
        if (upToMonth && t.Month && t.Month > upToMonth) continue;
        if (!latest || t.Date > latest) latest = t.Date;
    }
    idx.latestAccDateCache.set(cacheKey, latest);
    return latest;
}

function getBillReferenceDate(yyyy_mm) {
    const todayYmd = getTodayYmdLocal();
    const currentCalMo = todayYmd.slice(0, 7);
    if (yyyy_mm === currentCalMo) return todayYmd;
    if (yyyy_mm > currentCalMo) return `${yyyy_mm}-01`;
    const idx = ensureBillEngineIndex();
    const maxInMo = idx.maxDateByMonth.get(yyyy_mm);
    if (maxInMo) return maxInMo;
    return getClampedDueDate(yyyy_mm, 31);
}

// --- MEMOIZED ACCOUNT-FLEXIBLE MATCHING ENGINE (EXPLICIT MULTI-SUM + PAUSED HISTORY + CROSS-MONTH ±4 DAYS) ---
function matchBillsForMonth(yyyy_mm) {
    const idx = ensureBillEngineIndex();
    if (idx.monthResults.has(yyyy_mm)) return idx.monthResults.get(yyyy_mm);

    const activeBills = (db.bills || []).filter(b => isBillDueInMonth(b, yyyy_mm));
    const pausedBills = (db.bills || []).filter(b => b && b.isActive === false);
    const refDate = getBillReferenceDate(yyyy_mm);
    const currentCalMo = getTodayYmdLocal().slice(0, 7);
    const isHistoricalMonth = yyyy_mm < currentCalMo;
    const mNum = parseInt(String(yyyy_mm || '').split('-')[1], 10) || 1;
    const claimedTxnIds = new Set();
    const resultsMap = new Map();

    // Separate standalone/parent bills from bundled child bills
    const primaryBills = activeBills.filter(b => !(b.paymentRail && b.paymentRail.type === 'bundled'));
    const bundledBills = activeBills.filter(b => b.paymentRail && b.paymentRail.type === 'bundled');
    const pausedPrimaryBills = pausedBills.filter(b => !(b.paymentRail && b.paymentRail.type === 'bundled'));
    const pausedBundledBills = pausedBills.filter(b => b.paymentRail && b.paymentRail.type === 'bundled');

    // Gather only relevant candidate transactions: [prevMonth, yyyy_mm, nextMonth] + explicit billPeriod === yyyy_mm
    const prevMo = getAdjacentYearMonth(yyyy_mm, -1);
    const nextMo = getAdjacentYearMonth(yyyy_mm, 1);
    const seenTxnIds = new Set();
    const windowTxns = [];
    const addBucket = (arr) => {
        if (!arr) return;
        for (let i = 0; i < arr.length; i++) {
            const t = arr[i];
            if (!t || !t.Txn_ID || seenTxnIds.has(t.Txn_ID)) continue;
            seenTxnIds.add(t.Txn_ID);
            windowTxns.push(t);
        }
    };
    addBucket(idx.txnsByMonth.get(yyyy_mm));
    addBucket(idx.txnsByMonth.get(prevMo));
    addBucket(idx.txnsByMonth.get(nextMo));
    addBucket(idx.txnsByBillPeriod.get(yyyy_mm));

    const sortCandidates = (candidates, expAcc, dueYmd) => {
        candidates.sort((a, b) => {
            const aAcc = a.Account_ID === expAcc ? 0 : 1;
            const bAcc = b.Account_ID === expAcc ? 0 : 1;
            if (aAcc !== bAcc) return aAcc - bAcc;
            const aDist = Math.abs(daysBetweenYmd(dueYmd, a.Date || `${a.Month}-01`));
            const bDist = Math.abs(daysBetweenYmd(dueYmd, b.Date || `${b.Month}-01`));
            return aDist - bDist;
        });
    };

    // Unified matcher: Pass 1 ALWAYS collects ALL explicitly stamped transactions for bill+period.
    // Pass 2 heuristic runs if allowHeuristic is true AND (allowMultiHeuristic || Pass 1 found none).
    const findMatchesForBill = (bill, dueYmd, allowMultiHeuristic = false, allowHeuristic = true) => {
        const matched = [];
        const localSeen = new Set();

        // Pass 1: Collect ALL unclaimed explicitly stamped transactions for this bill & period
        windowTxns.forEach(t => {
            if (claimedTxnIds.has(t.Txn_ID) || localSeen.has(t.Txn_ID)) return;
            if (t.billId === bill.id && ((t.billPeriod && t.billPeriod === yyyy_mm) || (!t.billPeriod && t.Month === yyyy_mm))) {
                localSeen.add(t.Txn_ID);
                matched.push(t);
            }
        });

        // Pass 2: Heuristic merchantMatch + categoryId
        if (allowHeuristic && (allowMultiHeuristic || matched.length === 0)) {
            const patterns = (bill.merchantMatch || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
            if (patterns.length > 0) {
                const sameMonthHits = [];
                const boundaryHits = [];
                windowTxns.forEach(t => {
                    if (claimedTxnIds.has(t.Txn_ID) || localSeen.has(t.Txn_ID)) return;
                    if (t.billId && t.billId !== bill.id) return;
                    if (isTxnExcludedFromBill(t, bill.id)) return;
                    if (bill.categoryId && t.Category_ID !== bill.categoryId) return;
                    const merchLow = String(t.Merchant || '').toLowerCase();
                    if (!patterns.some(p => merchLow.includes(p))) return;
                    if (t.Month === yyyy_mm) {
                        sameMonthHits.push(t);
                    } else {
                        const diffDays = Math.abs(daysBetweenYmd(dueYmd, t.Date || `${t.Month}-01`));
                        if (diffDays <= 4) boundaryHits.push(t);
                    }
                });

                const expAcc = bill.paymentRail ? bill.paymentRail.accountId : null;
                if (allowMultiHeuristic) {
                    const chosenHeuristic = sameMonthHits.length > 0 ? sameMonthHits : (matched.length === 0 ? boundaryHits : []);
                    chosenHeuristic.forEach(t => {
                        if (!localSeen.has(t.Txn_ID)) {
                            localSeen.add(t.Txn_ID);
                            matched.push(t);
                        }
                    });
                } else {
                    const pool = sameMonthHits.length > 0 ? sameMonthHits : boundaryHits;
                    if (pool.length > 0) {
                        sortCandidates(pool, expAcc, dueYmd);
                        localSeen.add(pool[0].Txn_ID);
                        matched.push(pool[0]);
                    }
                }
            }
        }

        const expAcc = bill.paymentRail ? bill.paymentRail.accountId : null;
        sortCandidates(matched, expAcc, dueYmd);
        return matched;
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

    // Match Active Primary Bills first
    primaryBills.forEach(bill => {
        const dueDay = Number(bill.schedule && bill.schedule.dueDay) || 1;
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const isMulti = Boolean(bill.allowMultiplePayments);

        const matchedTxns = findMatchesForBill(bill, dueYmd, isMulti, true);
        matchedTxns.forEach(t => claimedTxnIds.add(t.Txn_ID));

        const matchedTxn = matchedTxns[0] || null;
        const expAccId = bill.paymentRail ? bill.paymentRail.accountId : null;
        const expectedAmt = Number(bill.amount && bill.amount.expected) || 0;
        const actualAmt = matchedTxns.length > 0
            ? Number(matchedTxns.reduce((s, t) => s + (Number(t.Amount) || 0), 0).toFixed(2))
            : null;
        const isFixed = (bill.amount && bill.amount.type) === 'fixed';

        let statusInfo;
        if (matchedTxns.length === 0) {
            statusInfo = evaluateUnmatchedStatus(bill, dueYmd);
        } else if (!isHistoricalMonth && isMulti && expectedAmt > 0 && actualAmt < expectedAmt - 0.01) {
            statusInfo = {
                status: 'partial',
                label: `Partial (${fmtCurrency(actualAmt)} / ${fmtCurrency(expectedAmt)})`,
                tone: 'amber'
            };
        } else {
            statusInfo = {
                status: 'paid',
                label: matchedTxns.length > 1 ? `Paid ✓ (${matchedTxns.length} pmts)` : 'Paid ✓',
                tone: 'emerald'
            };
        }

        const amountVariance = (!isHistoricalMonth && statusInfo.status === 'paid' && matchedTxn && isFixed && Math.abs(actualAmt - expectedAmt) > 0.01)
            ? Number((actualAmt - expectedAmt).toFixed(2))
            : 0;

        let settledViaDifferentAccount = false;
        let actualAccountName = '';
        let expectedAccountName = '';
        if (matchedTxns.length > 0 && expAccId) {
            const diffAccTxn = matchedTxns.find(t => t.Account_ID !== expAccId);
            if (diffAccTxn) {
                settledViaDifferentAccount = true;
                const aObj = idx.accountMap.get(diffAccTxn.Account_ID);
                const eObj = idx.accountMap.get(expAccId);
                actualAccountName = aObj ? aObj.Name : diffAccTxn.Account_ID;
                expectedAccountName = eObj ? eObj.Name : expAccId;
            }
        }

        resultsMap.set(bill.id, {
            bill,
            isPaused: false,
            dueDay,
            dueYmd,
            matchedTxn,
            matchedTxns,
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

    // Match Paused Primary Bills (historical / explicitly stamped payments only — never emit unpaid rows)
    pausedPrimaryBills.forEach(bill => {
        const dueDay = Number(bill.schedule && bill.schedule.dueDay) || 1;
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const isMulti = Boolean(bill.allowMultiplePayments);
        const withinPausedWindow = bill.pausedMonth
            ? (yyyy_mm <= bill.pausedMonth)
            : (yyyy_mm < currentCalMo);
        const allowHeuristic = withinPausedWindow && getBillDueMonths(bill).includes(mNum);

        const matchedTxns = findMatchesForBill(bill, dueYmd, isMulti, allowHeuristic);
        if (matchedTxns.length === 0) return;

        matchedTxns.forEach(t => claimedTxnIds.add(t.Txn_ID));
        const matchedTxn = matchedTxns[0];
        const actualAmt = Number(matchedTxns.reduce((s, t) => s + (Number(t.Amount) || 0), 0).toFixed(2));

        resultsMap.set(bill.id, {
            bill,
            isPaused: true,
            dueDay,
            dueYmd,
            matchedTxn,
            matchedTxns,
            expectedAmt: 0,
            actualAmt,
            amountVariance: 0,
            settledViaDifferentAccount: false,
            actualAccountName: '',
            expectedAccountName: '',
            status: 'paid',
            label: matchedTxns.length > 1 ? `Paid ✓ (${matchedTxns.length} pmts · Paused)` : 'Paid ✓ (Paused)',
            tone: 'emerald',
            children: [],
            needsSplitBlueprint: false,
            modeAChildren: []
        });
    });

    // Match Active Bundled Child Bills and attach under their Parent
    bundledBills.forEach(child => {
        const parentId = child.paymentRail ? child.paymentRail.parentBillId : null;
        const parentRes = parentId ? resultsMap.get(parentId) : null;
        const dueDay = Number(child.schedule && child.schedule.dueDay) || (parentRes ? parentRes.dueDay : 1);
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const mode = (child.bundleConfig && child.bundleConfig.mode) || 'split_allocation';
        const allocAmt = Number(child.bundleConfig && child.bundleConfig.allocatedAmount !== undefined ? child.bundleConfig.allocatedAmount : (child.amount && child.amount.expected)) || 0;
        const standaloneVal = Number(child.bundleConfig && child.bundleConfig.standaloneValue !== undefined ? child.bundleConfig.standaloneValue : allocAmt) || 0;

        let matchedTxns = [];
        let matchedTxn = null;
        let statusInfo = { status: 'upcoming', label: 'Upcoming', tone: 'slate' };

        if (mode === 'included_perk') {
            if (parentRes && parentRes.matchedTxn) {
                statusInfo = { status: 'covered_bundle', label: 'Covered via Bundle', tone: 'emerald' };
            } else if (parentRes) {
                statusInfo = { status: parentRes.status, label: parentRes.label, tone: parentRes.tone };
            }
        } else {
            if (parentRes && parentRes.matchedTxn && parentRes.matchedTxn.Split_Group_ID) {
                const sgId = parentRes.matchedTxn.Split_Group_ID;
                const sgHit = windowTxns.find(t =>
                    !claimedTxnIds.has(t.Txn_ID) &&
                    t.Split_Group_ID === sgId &&
                    (t.billId === child.id || (child.categoryId && t.Category_ID === child.categoryId))
                ) || null;
                if (sgHit) matchedTxns = [sgHit];
            }
            if (matchedTxns.length === 0) {
                matchedTxns = findMatchesForBill(child, dueYmd, Boolean(child.allowMultiplePayments), true);
            }
            matchedTxn = matchedTxns[0] || null;
            if (matchedTxns.length > 0) {
                matchedTxns.forEach(t => claimedTxnIds.add(t.Txn_ID));
                statusInfo = { status: 'paid', label: 'Split Applied ✓', tone: 'emerald' };
            } else if (parentRes && parentRes.matchedTxn && !parentRes.matchedTxn.Split_Group_ID) {
                statusInfo = { status: 'needs_split', label: 'Awaiting Split ✂', tone: 'amber' };
            } else if (parentRes) {
                statusInfo = { status: parentRes.status, label: parentRes.label, tone: parentRes.tone };
            }
        }

        const actualAmt = matchedTxns.length > 0
            ? Number(matchedTxns.reduce((s, t) => s + (Number(t.Amount) || 0), 0).toFixed(2))
            : null;

        const childRes = {
            bill: child,
            isPaused: false,
            dueDay,
            dueYmd,
            matchedTxn,
            matchedTxns,
            mode,
            expectedAmt: mode === 'included_perk' ? 0 : allocAmt,
            actualAmt,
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

    // Match Paused Bundled Child Bills (historical / stamped only)
    pausedBundledBills.forEach(child => {
        const parentId = child.paymentRail ? child.paymentRail.parentBillId : null;
        const parentRes = parentId ? resultsMap.get(parentId) : null;
        const dueDay = Number(child.schedule && child.schedule.dueDay) || (parentRes ? parentRes.dueDay : 1);
        const dueYmd = getClampedDueDate(yyyy_mm, dueDay);
        const withinPausedWindow = child.pausedMonth ? (yyyy_mm <= child.pausedMonth) : (yyyy_mm < currentCalMo);
        const matchedTxns = findMatchesForBill(child, dueYmd, Boolean(child.allowMultiplePayments), withinPausedWindow && getBillDueMonths(child).includes(mNum));
        if (matchedTxns.length === 0) return;

        matchedTxns.forEach(t => claimedTxnIds.add(t.Txn_ID));
        const actualAmt = Number(matchedTxns.reduce((s, t) => s + (Number(t.Amount) || 0), 0).toFixed(2));
        const childRes = {
            bill: child,
            isPaused: true,
            dueDay,
            dueYmd,
            matchedTxn: matchedTxns[0],
            matchedTxns,
            mode: (child.bundleConfig && child.bundleConfig.mode) || 'split_allocation',
            expectedAmt: 0,
            actualAmt,
            standaloneVal: 0,
            amountVariance: 0,
            settledViaDifferentAccount: false,
            status: 'paid',
            label: 'Paid ✓ (Paused)',
            tone: 'emerald'
        };
        if (parentRes) parentRes.children.push(childRes);
        else resultsMap.set(child.id, { ...childRes, children: [], needsSplitBlueprint: false, modeAChildren: [] });
    });

    const sortedResults = Array.from(resultsMap.values()).sort((a, b) => a.dueDay - b.dueDay || ciSortStr(a.bill.name, b.bill.name));
    idx.monthResults.set(yyyy_mm, sortedResults);

    // Pre-build O(1) lookup maps for unsplit parent bills & all matched txns in this month
    const unsplitMap = new Map();
    const matchedMap = new Map();
    sortedResults.forEach(r => {
        if (r.needsSplitBlueprint && r.matchedTxn && r.matchedTxn.Txn_ID) {
            unsplitMap.set(r.matchedTxn.Txn_ID, r.bill);
        }
        (r.matchedTxns || []).forEach(t => {
            if (t && t.Txn_ID) matchedMap.set(t.Txn_ID, r.bill);
        });
        (r.children || []).forEach(c => {
            (c.matchedTxns || []).forEach(t => {
                if (t && t.Txn_ID) matchedMap.set(t.Txn_ID, c.bill);
            });
        });
    });
    idx.unsplitTxnMapByMonth.set(yyyy_mm, unsplitMap);
    idx.matchedTxnToBillMapByMonth.set(yyyy_mm, matchedMap);

    return sortedResults;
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
    invalidateBillMatchCache();
    saveDataToLocal();
    renderAll();
}

// Helper for Ledger rows to detect if a transaction is an unsplit parent bill awaiting Split Blueprint (O(1) cached)
function getUnsplitParentBillForTxn(txn) {
    if (!txn || txn.Split_Group_ID || txn.Include !== '1') return null;
    const idx = ensureBillEngineIndex();
    if (!idx.hasAnyModeABundle) return null;
    const mo = txn.Month || appState.selectedMonth;
    if (!idx.unsplitTxnMapByMonth.has(mo)) {
        matchBillsForMonth(mo);
    }
    const unsplitMap = idx.unsplitTxnMapByMonth.get(mo);
    return unsplitMap ? (unsplitMap.get(txn.Txn_ID) || null) : null;
}

// O(1) cached helper for Ledger row Bill Pay badge (explicit stamp or auto-matched)
function getLedgerBillBadgeInfo(txn) {
    if (!txn || !Array.isArray(db.bills) || db.bills.length === 0) return null;
    const idx = ensureBillEngineIndex();
    if (txn.billId && idx.billMap.has(txn.billId)) {
        return { bill: idx.billMap.get(txn.billId), explicit: true };
    }
    if (txn.Include !== '1') return null;
    const mo = txn.Month || (txn.Date ? String(txn.Date).slice(0, 7) : '');
    if (!mo) return null;
    if (!idx.matchedTxnToBillMapByMonth.has(mo)) {
        matchBillsForMonth(mo);
    }
    const matchedMap = idx.matchedTxnToBillMapByMonth.get(mo);
    const hit = matchedMap ? matchedMap.get(txn.Txn_ID) : null;
    return hit ? { bill: hit, explicit: false } : null;
}

function openBillModalById(billId) {
    if (!billId || !Array.isArray(db.bills)) return;
    const idx = db.bills.findIndex(b => b && b.id === billId);
    if (idx >= 0) openBillModal(idx);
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
    if (lens === 'runway' || lens === 'schedule' || lens === 'current') {
        billPayState.lens = lens;
    } else {
        billPayState.lens = 'schedule';
    }
    renderBillPayView();
}

function setBillPaySortMode(mode) {
    billPayState.sortMode = mode === 'alpha' ? 'alpha' : 'dueDay';
    renderBillPayView();
}

function toggleBillPay12MoGrid() {
    billPayState.showAll12Months = !billPayState.showAll12Months;
    renderBillPayView();
}

function toggleBillPayTier3() {
    billPayState.tier3Collapsed = !billPayState.tier3Collapsed;
    renderBillPayView();
}

function openHeaderLogTransaction() {
    pendingTxnBillMeta = null;
    openTransactionModal(-1);
    const mo = appState.selectedMonth || getCurrentYearMonth();
    const moEl = document.getElementById('newTxnMonth');
    if (moEl) moEl.value = mo;
    const dtEl = document.getElementById('newTxnDate');
    if (dtEl && (!dtEl.value || dtEl.value.slice(0, 7) !== mo)) {
        const today = getTodayYmdLocal();
        dtEl.value = today.slice(0, 7) === mo ? today : `${mo}-01`;
    }
}

function jumpFromBillToLedger(billId, focusMonth = '', filterMode = 'category') {
    const idx = ensureBillEngineIndex();
    const bill = idx.billMap.get(billId) || (db.bills || []).find(b => b && b.id === billId);
    if (!bill) return;
    const catMeta = getBillCategoryMeta(bill);
    const targetMo = focusMonth || appState.selectedMonth || '';

    const monthSelect = document.getElementById('filterMonth');
    if (targetMo && monthSelect && !Array.from(monthSelect.options).some(opt => opt.value === targetMo)) {
        monthSelect.innerHTML += `<option value="${targetMo}">${targetMo}</option>`;
    }

    const merchEl = document.getElementById('filterMerchant');
    const accEl = document.getElementById('filterAccount');
    const grpEl = document.getElementById('filterGroup');
    const catEl = document.getElementById('filterCategory');
    if (merchEl) merchEl.value = '';
    if (accEl) accEl.value = '';
    if (monthSelect) monthSelect.value = '';

    // 'category' (📋 Bulk): pre-filter to Group :: Category for bulk assignment; 'bill': isolate only this bill's transactions
    const targetFilterVal = filterMode === 'bill' ? `BILL::${bill.id}` : (bill.categoryId || '');
    if (grpEl) grpEl.value = catMeta.groupId || (bill.goalGroupId || '');
    if (typeof syncLedgerFilterCategoryOptions === 'function') syncLedgerFilterCategoryOptions(targetFilterVal);
    if (catEl) catEl.value = targetFilterVal;

    ledgerState.highlightMonth = targetMo;
    ledgerState.taxCoveredOnly = false;
    ledgerState.sortCol = 'Date';
    ledgerState.sortDir = 'desc';
    document.querySelectorAll('[id^="sort-"]').forEach(el => { el.innerHTML = '⇕'; el.classList.remove('sort-active'); });
    const dateIcon = document.getElementById('sort-Date');
    if (dateIcon) {
        dateIcon.innerHTML = '▼';
        dateIcon.classList.add('sort-active');
    }

    updateLedgerFilters(true);
    switchTab('ledger');
    if (typeof flashLedgerFilterBar === 'function') flashLedgerFilterBar();
    if (targetMo && typeof scrollToHighlightedMonthRow === 'function') scrollToHighlightedMonthRow();
}

function openLogBillTransaction(billId, periodYm, suggestedAmt = null) {
    const bill = (db.bills || []).find(b => b.id === billId);
    if (!bill) return;
    const catMeta = getBillCategoryMeta(bill);
    const dueYmd = getClampedDueDate(periodYm || appState.selectedMonth, bill.schedule && bill.schedule.dueDay);
    const expAmt = (suggestedAmt !== null && !isNaN(Number(suggestedAmt)) && Number(suggestedAmt) > 0)
        ? Number(suggestedAmt)
        : (Number(bill.amount && bill.amount.expected) || 0);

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

function renderBillPayView(force = false) {
    const container = document.getElementById('bvaBillPayViewContainer');
    if (!container) return;

    // Lazy-render guard: skip building hidden DOM when Bill Pay or BvA tab is not visible
    const bvaTab = document.getElementById('tab-bva');
    const isHidden = container.classList.contains('hidden') || (bvaTab && bvaTab.classList.contains('hidden'));
    if (isHidden && !force) {
        _billPayLastRenderKey = '';
        return;
    }

    const idx = ensureBillEngineIndex();
    const currMoCheck = appState.selectedMonth;
    const renderKey = `${idx.versionKey}|${currMoCheck}|${billPayState.scope}|${billPayState.lens}|${billPayState.sortMode}|${billPayState.tier3Collapsed}|${billPayState.showAll12Months}`;
    if (!force && _billPayLastRenderKey === renderKey && container.innerHTML.length > 0) {
        return;
    }

    const allBills = db.bills || [];
    const hasPersonal = (db.groups || []).some(g => (g.Impact || 'personal').toLowerCase() !== 'business');
    const hasBusiness = (db.groups || []).some(g => (g.Impact || 'personal').toLowerCase() === 'business');
    const showScopeFilter = hasPersonal && hasBusiness;

    if (!showScopeFilter) billPayState.scope = 'all';

    // Empty state onboarding
    if (allBills.length === 0) {
        const hasHistory = (db.transactions || []).length > 0;
        container.innerHTML = `
          <div class="bg-white rounded-xl border border-teal-300 border-l-4 border-l-teal-600 p-8 text-center shadow-sm space-y-4">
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
        _billPayLastRenderKey = renderKey;
        return;
    }

    const currMo = appState.selectedMonth;
    const currYearStr = String(currMo || getCurrentYearMonth()).slice(0, 4);
    const allMonthMatches = matchBillsForMonth(currMo);
    const filteredMatches = allMonthMatches.filter(r => {
        if (billPayState.scope === 'all') return true;
        return getBillImpact(r.bill) === billPayState.scope;
    });

    // Collect non-bundled active off-cycle periodic bills AND paused bills that have activity in currYearStr
    const dueBillIds = new Set();
    allMonthMatches.forEach(r => {
        if (r && r.bill) dueBillIds.add(r.bill.id);
        (r.children || []).forEach(c => { if (c && c.bill) dueBillIds.add(c.bill.id); });
    });

    const offCycleRows = [];
    let pausedCurrentCount = 0;
    (db.bills || []).forEach(b => {
        if (!b || dueBillIds.has(b.id)) return;
        if (b.paymentRail && b.paymentRail.type === 'bundled') return;
        if (billPayState.scope !== 'all' && getBillImpact(b) !== billPayState.scope) return;

        const isPaused = b.isActive === false;
        const dueDay = Number(b.schedule && b.schedule.dueDay) || 1;
        const configExpectedAmt = Number(b.amount && b.amount.expected) || 0;

        if (isPaused) {
            const act = getBillYearActivitySummary(b, currYearStr);
            if (!act.hasActivity) return; // Drops off automatically once calendar year has zero payments
            pausedCurrentCount++;
            offCycleRows.push({
                isOffCycle: true,
                isPaused: true,
                bill: b,
                dueDay,
                dueYmd: '',
                matchedTxn: null,
                matchedTxns: [],
                expectedAmt: 0,
                configExpectedAmt,
                actualAmt: null,
                amountVariance: 0,
                settledViaDifferentAccount: false,
                actualAccountName: '',
                expectedAccountName: '',
                yearStatus: {
                    dueMonths: getBillDueMonths(b),
                    lastPaidLabel: act.lastPaidLabel,
                    lastPaidAmt: act.lastPaidAmt,
                    nextDueLabel: '',
                    cadenceShort: ''
                },
                status: 'paused_inactive',
                label: 'Paused · Ended',
                tone: 'slate',
                children: [],
                needsSplitBlueprint: false,
                modeAChildren: []
            });
            return;
        }

        const ys = getBillYearStatus(b, currMo);
        let statusInfo;
        if (ys.futureMonths.length === 0 && ys.paidMonths.length > 0 && ys.unpaidPastMonths.length === 0) {
            statusInfo = { status: 'off_cycle_paid', label: `Paid for ${currYearStr} ✓`, tone: 'emerald' };
        } else if (ys.unpaidPastMonths.length > 0) {
            statusInfo = { status: 'off_cycle_missed', label: `Missed ${ys.unpaidPastLabels.join('/')} ⚠`, tone: 'amber' };
        } else if (ys.paidMonths.length > 0 && ys.futureMonths.length > 0) {
            statusInfo = { status: 'off_cycle_on_track', label: `Nothing Due · Next ${ys.nextDueLabel}`, tone: 'sky' };
        } else {
            statusInfo = { status: 'off_cycle', label: ys.nextDueLabel ? `Nothing Due · Next ${ys.nextDueLabel}` : 'Nothing Due', tone: 'slate' };
        }
        offCycleRows.push({
            isOffCycle: true,
            isPaused: false,
            bill: b,
            dueDay,
            dueYmd: '',
            matchedTxn: null,
            matchedTxns: [],
            expectedAmt: 0,
            configExpectedAmt,
            actualAmt: null,
            amountVariance: 0,
            settledViaDifferentAccount: false,
            actualAccountName: '',
            expectedAccountName: '',
            yearStatus: ys,
            ...statusInfo,
            children: [],
            needsSplitBlueprint: false,
            modeAChildren: []
        });
    });

    // Compute 3 Summary Pills (strictly active due-this-month bills so off-cycle & paused rows never distort monthly totals)
    let bankCashRemaining = 0;
    let cardRecurringFloor = 0;
    let settledCount = 0;
    let totalCount = 0;

    filteredMatches.forEach(r => {
        if (r.isPaused || (r.bill && r.bill.isActive === false)) return;
        const acc = r.bill.paymentRail && r.bill.paymentRail.accountId
            ? idx.accountMap.get(r.bill.paymentRail.accountId)
            : null;
        const tier = getAccountTier(acc);
        totalCount++;
        if (r.status === 'paid' || r.status === 'covered_bundle') settledCount++;
        if (tier === 'ccard') {
            cardRecurringFloor += r.expectedAmt;
        } else if (r.status === 'partial') {
            bankCashRemaining += Math.max(0, r.expectedAmt - (r.actualAmt || 0));
        } else if (r.status !== 'paid') {
            bankCashRemaining += r.expectedAmt;
        }
    });
    const activeOffCycleCount = offCycleRows.length - pausedCurrentCount;
    const metaParts = [];
    if (activeOffCycleCount > 0) metaParts.push(`${activeOffCycleCount} off-cycle`);
    if (pausedCurrentCount > 0) metaParts.push(`${pausedCurrentCount} paused`);
    const offCycleSuffix = metaParts.length > 0 ? ` · ${metaParts.join(' · ')}` : '';

    const scopePillHtml = showScopeFilter ? `
      <div class="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-100 shadow-sm">
        ${['all', 'personal', 'business'].map(sc => {
            const lbl = sc === 'all' ? 'All' : (sc === 'personal' ? 'Personal' : 'Business');
            const active = billPayState.scope === sc;
            return `<button type="button" onclick="setBillPayScope('${sc}')" class="px-2.5 py-1 rounded-md text-[11px] font-bold transition active:scale-[0.98] ${active ? 'bg-white text-indigo-700 shadow-sm' : 'text-slate-600 hover:text-slate-900'}">${lbl}</button>`;
        }).join('')}
      </div>` : '';

    const headerHtml = `
      <div class="bg-white rounded-xl border border-teal-300 border-l-4 border-l-teal-600 shadow-sm p-4 space-y-3.5">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div class="flex items-center gap-2.5 flex-wrap">
            <span class="text-xs font-extrabold uppercase tracking-wider text-teal-900">📅 Bill Pay (${currMo})</span>
            ${scopePillHtml}
            ${billPayState.lens !== 'runway' ? `<div class="inline-flex items-center rounded-lg border border-teal-200 p-0.5 bg-teal-50/70" title="Sort bill tier lists by Due Day or Alphabetical (interleaves paused bills)">
              <span class="px-1.5 text-[10px] font-bold uppercase text-teal-800/75 select-none">Sort:</span>
              <button type="button" onclick="setBillPaySortMode('dueDay')" class="px-2 py-0.5 rounded text-[10px] font-bold transition active:scale-[0.98] ${billPayState.sortMode === 'dueDay' ? 'bg-white text-teal-900 shadow-sm' : 'text-slate-600 hover:text-teal-900'}">Day</button>
              <button type="button" onclick="setBillPaySortMode('alpha')" class="px-2 py-0.5 rounded text-[10px] font-bold transition active:scale-[0.98] ${billPayState.sortMode === 'alpha' ? 'bg-white text-teal-900 shadow-sm' : 'text-slate-600 hover:text-teal-900'}">A–Z</button>
            </div>` : ''}
            <button type="button" onclick="openBillPayGuideModal()" class="px-2.5 py-1 rounded-full bg-teal-50 hover:bg-teal-100 text-teal-800 border border-teal-200 text-[10px] font-bold transition">? Bill Pay &amp; Wallet Guide</button>
          </div>
          <div class="flex items-center gap-2 flex-wrap">
            <div class="inline-flex rounded-lg border border-teal-200 p-0.5 bg-teal-50/70">
              <button type="button" onclick="setBillPayLens('schedule')" class="px-2.5 py-1 rounded-md text-[11px] font-bold transition active:scale-[0.98] ${billPayState.lens === 'schedule' ? 'bg-white text-teal-800 shadow-sm ring-1 ring-teal-200' : 'text-slate-600 hover:text-teal-900'}">📊 12-Mo Schedule</button>
              <button type="button" onclick="setBillPayLens('current')" class="px-2.5 py-1 rounded-md text-[11px] font-bold transition active:scale-[0.98] ${billPayState.lens === 'current' ? 'bg-white text-teal-800 shadow-sm ring-1 ring-teal-200' : 'text-slate-600 hover:text-teal-900'}">Current Month</button>
              <button type="button" onclick="setBillPayLens('runway')" class="px-2.5 py-1 rounded-md text-[11px] font-bold transition active:scale-[0.98] ${billPayState.lens === 'runway' ? 'bg-white text-teal-800 shadow-sm ring-1 ring-teal-200' : 'text-slate-600 hover:text-teal-900'}">🔭 Forward Runway</button>
            </div>
            <button type="button" onclick="openHeaderLogTransaction()" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold transition active:scale-[0.98]" title="Log a bill or manual transaction for the current month">+ Log</button>
            <button type="button" onclick="openBillModal(-1)" class="px-3 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg text-xs font-semibold transition active:scale-[0.98]">+ Add Bill</button>
          </div>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div class="rounded-lg border border-teal-300/80 bg-teal-50/40 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-teal-900/80">Bank Cash Remaining</div>
            <div class="text-xl font-extrabold font-mono-num text-slate-900 mt-0.5">${fmtCurrency(bankCashRemaining)}</div>
            <div class="text-[10px] text-slate-500 mt-0.5">Unpaid direct ACH &amp; CC payoff transfers</div>
          </div>
          <div class="rounded-lg border border-teal-200/90 bg-slate-50/80 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-slate-600">Card Recurring Floor</div>
            <div class="text-xl font-extrabold font-mono-num text-slate-800 mt-0.5">${fmtCurrency(cardRecurringFloor)}</div>
            <div class="text-[10px] text-slate-500 mt-0.5">On Cards — Not Double-Counted</div>
          </div>
          <div class="rounded-lg border border-teal-300/80 bg-emerald-50/45 p-3">
            <div class="text-[10px] font-bold uppercase tracking-wider text-emerald-900/80">Month Progress</div>
            <div class="text-xl font-extrabold font-mono-num text-emerald-800 mt-0.5">${settledCount} / ${totalCount} Settled</div>
            <div class="text-[10px] text-slate-500 mt-0.5">${totalCount - settledCount === 0 ? '✓ All due bills settled for ' + currMo : (totalCount - settledCount) + ' due remaining in ' + currMo}${offCycleSuffix}</div>
          </div>
        </div>
      </div>`;

    const bodyHtml = billPayState.lens === 'runway'
        ? renderBillPayRunwayLens(currMo)
        : (billPayState.lens === 'schedule'
            ? renderBillPayScheduleLens(currMo)
            : renderBillPayCurrentLens(filteredMatches, offCycleRows, currMo));

    container.innerHTML = headerHtml + bodyHtml;
    _billPayLastRenderKey = renderKey;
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

function renderBillPayCurrentLens(matches, offCycleRows = [], currMo = appState.selectedMonth) {
    const allRows = [...matches, ...(offCycleRows || [])];
    if (allRows.length === 0) {
        return `<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No active recurring bills in this scope.</div>`;
    }

    const idx = ensureBillEngineIndex();
    const billIdxMap = idx.billIdxMap;

    const tiers = { bank: new Map(), ccard: new Map(), wallet: new Map() };
    allRows.forEach(r => {
        const accId = (r.bill.paymentRail && r.bill.paymentRail.accountId) || 'UNASSIGNED';
        const acc = idx.accountMap.get(accId) || { Account_ID: accId, Name: 'Unassigned Account', Type: 'Payment' };
        const tierKey = getAccountTier(acc);
        if (!tiers[tierKey].has(acc.Account_ID)) {
            tiers[tierKey].set(acc.Account_ID, { acc, rows: [] });
        }
        tiers[tierKey].get(acc.Account_ID).rows.push(r);
    });

    const hasWalletAccount = getTrackedWalletAccounts().length > 0;

    const renderBillRow = (r) => {
        const billIdx = billIdxMap.has(r.bill.id) ? billIdxMap.get(r.bill.id) : -1;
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
        if (r.matchedTxns && r.matchedTxns.length > 0 && (r.bill.allowMultiplePayments || r.matchedTxns.length > 1)) {
            const pmtSummaryTitle = r.matchedTxns.map(t => `${t.Date || t.Month}: ${t.Merchant || ''} (${fmtCurrency(t.Amount)})`).join(' | ');
            if (r.status === 'partial') {
                const remAmt = Math.max(0, r.expectedAmt - (r.actualAmt || 0));
                extras.push(`<span class="inline-block px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200 text-[10px] font-semibold cursor-help" title="${escapeHtmlAttr(pmtSummaryTitle)}">${r.matchedTxns.length} pmt matched · ${fmtCurrency(remAmt)} remaining</span>`);
            } else if (r.matchedTxns.length > 1) {
                extras.push(`<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-semibold cursor-help" title="${escapeHtmlAttr(pmtSummaryTitle)}">${r.matchedTxns.length} payments summed</span>`);
            }
        }
        if (r.status === 'check_missing' && !hasWalletAccount) {
            extras.push(`<button type="button" onclick="logUntrackedWalletFallback('${escapeHtmlAttr(r.bill.id)}', '${currMo}')" class="px-2 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 text-[10px] font-semibold transition">Paid from untracked wallet</button>`);
        }

        const safeRowBillId = escapeHtmlAttr(r.bill.id);
        const catPathLabel = catMeta.grpName ? `${catMeta.grpName} :: ${catMeta.catName}` : catMeta.catName;
        const bulkLedgerBtn = `<button type="button" onclick="jumpFromBillToLedger('${safeRowBillId}', '${currMo}')" class="px-2 py-1 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold transition" title="Open Ledger filtered to ${escapeHtmlAttr(catPathLabel)} for bulk edit / bill assignment">📋 Bulk</button>`;

        if (r.isOffCycle) {
            const ys = r.yearStatus || {};
            const cadRaw = ((r.bill.schedule && r.bill.schedule.cadence) || 'annual').replace('_', '-');
            const dueMonthsTxt = (ys.dueMonths || []).map(m => BILL_MONTH_SHORT[m - 1]).join('/');
            const dueColLabel = r.isPaused
                ? `Day ${r.dueDay}`
                : ((ys.dueMonths && ys.dueMonths.length <= 2) ? `${dueMonthsTxt} · D${r.dueDay}` : `Day ${r.dueDay}`);
            const paidInfoNote = ys.lastPaidLabel
                ? `<span class="inline-block px-1.5 py-0.5 rounded bg-emerald-50/70 text-emerald-800 border border-emerald-200/80 text-[10px] font-semibold">Last paid ${escapeHtmlAttr(ys.lastPaidLabel)}${ys.lastPaidAmt !== null && ys.lastPaidAmt !== undefined ? ` (${fmtCurrency(ys.lastPaidAmt)})` : ''}</span>`
                : '';
            const statusTip = r.isPaused
                ? 'Paused bill retained for this calendar year because it has prior-month activity; $0 future obligation.'
                : (ys.nextDueLabel ? `Off-cycle this month · Next scheduled: ${ys.nextDueLabel}` : 'Off-cycle this month');
            const tagBadge = r.isPaused
                ? `<span class="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Paused</span>`
                : `<span class="px-1.5 py-0.2 rounded bg-slate-200/70 text-slate-600 text-[9px] font-bold capitalize">${escapeHtmlAttr(cadRaw)}</span>`;
            const expSub = (!r.isPaused && r.configExpectedAmt > 0)
                ? `<div class="text-[9px] text-slate-400">(${fmtCurrency(r.configExpectedAmt)}${escapeHtmlAttr(ys.cadenceShort || '')})</div>`
                : '';
            return `
              <tr class="bg-slate-50/45 hover:bg-slate-100/70 ${r.isPaused ? 'opacity-75' : ''}">
                <td class="py-2.5 pl-4 pr-2 font-mono-num text-[11px] font-semibold text-slate-400 whitespace-nowrap" title="${r.isPaused ? 'Paused bill' : 'Scheduled months: ' + escapeHtmlAttr(dueMonthsTxt)}">${escapeHtmlAttr(dueColLabel)}</td>
                <td class="py-2.5 px-2">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <span class="font-semibold text-slate-600">${escapeHtmlAttr(r.bill.name)}</span>
                    ${tagBadge}
                    ${impTag}
                  </div>
                  ${paidInfoNote ? `<div class="mt-1">${paidInfoNote}</div>` : ''}
                </td>
                <td class="py-2.5 px-2"><span class="px-2 py-0.5 rounded bg-white border border-slate-200 text-slate-500 text-[10px] font-medium">${escapeHtmlAttr(catMeta.catName)}</span></td>
                <td class="py-2.5 px-2 opacity-75">${methodBadge}</td>
                <td class="py-2.5 px-2 text-right font-mono-num text-slate-400 whitespace-nowrap" title="${r.isPaused ? 'Paused — $0.00 expected forward' : `Nothing due this month; configured amount is ${fmtCurrency(r.configExpectedAmt)}${escapeHtmlAttr(ys.cadenceShort || '')}`}">
                  <div>$0.00</div>
                  ${expSub}
                </td>
                <td class="py-2.5 px-2 text-right font-mono-num text-slate-300">—</td>
                <td class="py-2.5 px-2 text-center" title="${escapeHtmlAttr(statusTip)}">${getStatusPillHtml(r.tone, r.label)}</td>
                <td class="py-2.5 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell bg-slate-50">
                  <div class="inline-flex items-center gap-1.5">
                    ${bulkLedgerBtn}
                    <button type="button" onclick="openBillModal(${billIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs px-1" title="Edit Bill">✎</button>
                  </div>
                </td>
              </tr>`;
        }

        let html = `
          <tr class="hover:bg-slate-50/80">
            <td class="py-2.5 pl-4 pr-2 font-mono-num font-bold text-slate-500 whitespace-nowrap">Day ${r.dueDay}</td>
            <td class="py-2.5 px-2">
              <div class="font-bold ${r.isPaused ? 'text-slate-600' : 'text-slate-900'}">${escapeHtmlAttr(r.bill.name)}${r.isPaused ? ' <span class="ml-1 px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Paused</span>' : ''}${impTag}</div>
              ${extras.length ? `<div class="flex flex-wrap items-center gap-1.5 mt-1">${extras.join('')}</div>` : ''}
            </td>
            <td class="py-2.5 px-2"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">${escapeHtmlAttr(catMeta.catName)}</span></td>
            <td class="py-2.5 px-2">${methodBadge}</td>
            <td class="py-2.5 px-2 text-right font-mono-num text-slate-600">${fmtCurrency(r.expectedAmt)}</td>
            <td class="py-2.5 px-2 text-right font-mono-num font-bold ${r.matchedTxn ? 'text-slate-900' : 'text-slate-300'}">${r.matchedTxn ? fmtCurrency(r.actualAmt) : '—'}</td>
            <td class="py-2.5 px-2 text-center">${getStatusPillHtml(r.tone, r.label)}</td>
            <td class="py-2.5 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell bg-white">
              <div class="inline-flex items-center gap-1.5">
                ${bulkLedgerBtn}
                <button type="button" onclick="openBillModal(${billIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs px-1" title="Edit Bill">✎</button>
              </div>
            </td>
          </tr>`;

        // Indented bundled child rows
        (r.children || []).forEach(c => {
            const cIdx = billIdxMap.has(c.bill.id) ? billIdxMap.get(c.bill.id) : -1;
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
                <td class="py-2 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell bg-slate-50">
                  <div class="inline-flex items-center gap-1.5">
                    <button type="button" onclick="jumpFromBillToLedger('${escapeHtmlAttr(c.bill.id)}', '${currMo}')" class="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold transition" title="Open Ledger filtered to ${escapeHtmlAttr(cCatMeta.grpName ? `${cCatMeta.grpName} :: ${cCatMeta.catName}` : cCatMeta.catName)}">📋</button>
                    <button type="button" onclick="openBillModal(${cIdx})" class="text-indigo-600 hover:text-indigo-800 font-bold text-xs px-1" title="Edit Bundled Bill">✎</button>
                  </div>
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
                const sortedAccRows = [...rows].sort((a, b) => {
                    if (billPayState.sortMode === 'alpha') {
                        return ciSortStr(a.bill.name, b.bill.name) || (a.dueDay - b.dueDay);
                    }
                    const aRank = a.isPaused ? 2 : (a.isOffCycle ? 1 : 0);
                    const bRank = b.isPaused ? 2 : (b.isOffCycle ? 1 : 0);
                    if (aRank !== bRank) return aRank - bRank;
                    return (a.dueDay - b.dueDay) || ciSortStr(a.bill.name, b.bill.name);
                });
                const subTotal = isCardTier
                    ? sortedAccRows.reduce((s, r) => s + ((r.isOffCycle || r.isPaused) ? 0 : r.expectedAmt), 0)
                    : sortedAccRows.reduce((s, r) => {
                        if (r.isOffCycle || r.isPaused || r.status === 'paid') return s;
                        if (r.status === 'partial') return s + Math.max(0, r.expectedAmt - (r.actualAmt || 0));
                        return s + r.expectedAmt;
                    }, 0);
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
                            <th class="py-2 pl-2 pr-4 text-right w-24 sticky-actions-cell bg-white">Actions</th>
                          </tr>
                        </thead>
                        <tbody class="divide-y divide-slate-100">${sortedAccRows.map(renderBillRow).join('')}</tbody>
                      </table>
                    </div>
                  </div>`;
            }).join('');

        return `
          <div class="bg-white rounded-xl border ${tierBorder} border-l-4 border-l-teal-500 shadow-sm overflow-hidden">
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
        ${renderTierBlock('Tier 1 — Bank & Liquidity Accounts', 'Direct ACH bills and scheduled Credit Card payoff transfers (true cash outflows).', 'border-teal-300/80', 'bg-teal-50/40', tiers.bank, false, false)}
        ${renderTierBlock('Tier 2 — Credit Card Accounts', 'Point-earning recurring charges & bundled services (informational floor — never double-counted).', 'border-slate-200', 'bg-slate-50', tiers.ccard, true, false)}
        ${renderTierBlock('Tier 3 — Digital Wallet & Cash Accounts', 'PayPal, Venmo, Cash, or digital wallet commitments.', 'border-emerald-200', 'bg-emerald-50/35', tiers.wallet, false, true)}
      </div>`;
}

function renderBillPayScheduleLens(currMo) {
    const idx = ensureBillEngineIndex();
    const [yearNum, currM] = String(currMo || getCurrentYearMonth()).split('-').map(Number);
    const yearStr = String(yearNum || new Date().getFullYear());
    const prevMo = getAdjacentYearMonth(currMo, -1);
    const showAll12 = Boolean(billPayState.showAll12Months);

    const activeBills = (db.bills || []).filter(b => {
        if (!b) return false;
        if (billPayState.scope !== 'all' && getBillImpact(b) !== billPayState.scope) return false;
        if (b.isActive === false) {
            return getBillYearActivitySummary(b, yearStr).hasActivity;
        }
        return true;
    });

    if (activeBills.length === 0) {
        return `<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No recurring bills with activity in ${yearStr} for this scope.</div>`;
    }

    const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const monthsOfYear = Array.from({ length: 12 }, (_, i) => `${yearStr}-${String(i + 1).padStart(2, '0')}`);

    // Helper: index matchBillsForMonth(ym) by bill.id (including bundled child rows)
    const getBillResultMapForMonth = (ym) => {
        const list = matchBillsForMonth(ym);
        const map = new Map();
        list.forEach(r => {
            if (r && r.bill) map.set(r.bill.id, r);
            (r.children || []).forEach(c => {
                if (c && c.bill) map.set(c.bill.id, c);
            });
        });
        return map;
    };

    const prevMap = getBillResultMapForMonth(prevMo);
    const currMap = getBillResultMapForMonth(currMo);
    const yearMonthMaps = new Map();
    if (showAll12) {
        monthsOfYear.forEach(ym => {
            if (ym <= currMo) {
                yearMonthMaps.set(ym, ym === currMo ? currMap : (ym === prevMo ? prevMap : getBillResultMapForMonth(ym)));
            }
        });
    }

    const getEffectiveTierForBill = (b) => {
        let accId = b.paymentRail && b.paymentRail.accountId ? b.paymentRail.accountId : null;
        if (!accId && b.paymentRail && b.paymentRail.type === 'bundled' && b.paymentRail.parentBillId) {
            const p = idx.billMap.get(b.paymentRail.parentBillId);
            if (p && p.paymentRail) accId = p.paymentRail.accountId;
        }
        const acc = accId ? idx.accountMap.get(accId) : null;
        return {
            tierKey: getAccountTier(acc),
            accName: acc ? acc.Name : 'Unassigned'
        };
    };

    // Build schedule rows grouped by tier
    const tiers = { bank: [], ccard: [], wallet: [] };

    activeBills.forEach(b => {
        const isPaused = b.isActive === false;
        const isPerk = Boolean(b.paymentRail && b.paymentRail.type === 'bundled' && b.bundleConfig && b.bundleConfig.mode === 'included_perk');
        const expectedAmt = (isPerk || isPaused) ? 0 : (Number(b.amount && b.amount.expected) || 0);
        const { tierKey, accName } = getEffectiveTierForBill(b);
        const catMeta = getBillCategoryMeta(b);
        const billIdx = idx.billIdxMap.has(b.id) ? idx.billIdxMap.get(b.id) : -1;

        const prevRes = prevMap.get(b.id) || null;
        const currRes = currMap.get(b.id) || null;
        const lastMoActual = (prevRes && prevRes.actualAmt !== null && prevRes.actualAmt !== undefined) ? prevRes.actualAmt : null;
        const thisMoActual = (currRes && currRes.actualAmt !== null && currRes.actualAmt !== undefined) ? currRes.actualAmt : null;

        // Option A: Thru Year-End = unpaid remainder of This Month + scheduled Future Months (M+1 .. Dec)
        let thruYearEnd = 0;
        if (!isPerk && !isPaused) {
            if (isBillDueInMonth(b, currMo)) {
                if (!currRes || (currRes.status !== 'paid' && currRes.status !== 'covered_bundle')) {
                    if (currRes && currRes.status === 'partial') {
                        thruYearEnd += Math.max(0, expectedAmt - (currRes.actualAmt || 0));
                    } else {
                        thruYearEnd += expectedAmt;
                    }
                }
            }
            for (let m = currM + 1; m <= 12; m++) {
                const futureYm = `${yearStr}-${String(m).padStart(2, '0')}`;
                if (isBillDueInMonth(b, futureYm)) {
                    thruYearEnd += expectedAmt;
                }
            }
        }
        thruYearEnd = Number(thruYearEnd.toFixed(2));

        // 12-month cells (only populated if showAll12)
        const cells12 = [];
        if (showAll12) {
            monthsOfYear.forEach(ym => {
                if (isPaused) {
                    if (ym <= currMo) {
                        const mMap = yearMonthMaps.get(ym);
                        const res = mMap ? mMap.get(b.id) : null;
                        if (res && res.actualAmt !== null && res.actualAmt !== undefined) {
                            cells12.push({ ym, kind: 'actual', val: res.actualAmt });
                        } else {
                            cells12.push({ ym, kind: 'not_due', val: 0 });
                        }
                    } else {
                        cells12.push({ ym, kind: 'not_due', val: 0 });
                    }
                    return;
                }
                const due = isBillDueInMonth(b, ym);
                if (!due) {
                    cells12.push({ ym, kind: 'not_due', val: 0 });
                } else if (isPerk) {
                    cells12.push({ ym, kind: 'perk', val: 0 });
                } else if (ym <= currMo) {
                    const mMap = yearMonthMaps.get(ym);
                    const res = mMap ? mMap.get(b.id) : null;
                    if (res && res.actualAmt !== null && res.actualAmt !== undefined) {
                        cells12.push({ ym, kind: res.status === 'partial' ? 'partial' : 'actual', val: res.actualAmt });
                    } else {
                        cells12.push({ ym, kind: ym === currMo ? 'unpaid_curr' : 'unpaid_past', val: 0 });
                    }
                } else {
                    cells12.push({ ym, kind: 'projected', val: expectedAmt });
                }
            });
        }

        const isPeriodic = ((b.schedule && b.schedule.cadence) || 'monthly') !== 'monthly';
        const yearStatus = isPaused ? getBillYearActivitySummary(b, yearStr) : ((isPeriodic || thruYearEnd === 0) ? getBillYearStatus(b, currMo) : null);

        tiers[tierKey].push({
            bill: b,
            billIdx,
            accName,
            catMeta,
            isPerk,
            isPaused,
            isPeriodic,
            yearStatus,
            expectedAmt,
            prevDue: !isPaused && isBillDueInMonth(b, prevMo),
            currDue: !isPaused && isBillDueInMonth(b, currMo),
            lastMoActual,
            thisMoActual,
            currStatus: currRes ? currRes.status : 'not_due',
            thruYearEnd,
            cells12
        });
    });

    const sortRows = (arr) => arr.sort((a, b) => {
        if (billPayState.sortMode === 'alpha') {
            return ciSortStr(a.bill.name, b.bill.name) ||
                (((a.bill.schedule && a.bill.schedule.dueDay) || 1) - ((b.bill.schedule && b.bill.schedule.dueDay) || 1));
        }
        const aP = a.isPaused ? 1 : 0;
        const bP = b.isPaused ? 1 : 0;
        if (aP !== bP) return aP - bP;
        return ((a.bill.schedule && a.bill.schedule.dueDay) || 1) - ((b.bill.schedule && b.bill.schedule.dueDay) || 1) ||
            ciSortStr(a.bill.name, b.bill.name);
    });
    sortRows(tiers.bank);
    sortRows(tiers.ccard);
    sortRows(tiers.wallet);

    const bankWalletThruYE = [...tiers.bank, ...tiers.wallet].reduce((s, r) => s + r.thruYearEnd, 0);
    const cardThruYE = tiers.ccard.reduce((s, r) => s + r.thruYearEnd, 0);

    const toolbarHtml = `
      <div class="bg-white rounded-xl border border-teal-300/80 border-l-4 border-l-teal-500 shadow-sm px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div class="space-y-0.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-extrabold uppercase tracking-wider text-slate-800">📊 ${yearStr} Bill Pay Schedule</span>
            <span class="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200 text-[10px] font-bold font-mono-num">Bank &amp; Wallet Thru Dec: ${fmtCurrency(bankWalletThruYE)}</span>
            ${cardThruYE > 0 ? `<span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-bold font-mono-num" title="Credit card obligations are tracked separately so they are not double-counted against your bank payoff transfers.">Card Floor Thru Dec: ${fmtCurrency(cardThruYE)}</span>` : ''}
          </div>
          <p class="text-[11px] text-slate-500"><strong>Thru Year-End</strong> = unpaid remainder of ${currMo} + scheduled future months through ${yearStr}-12. Click any actual amount to inspect in Ledger.</p>
        </div>
        <button type="button" onclick="toggleBillPay12MoGrid()" class="px-3 py-1.5 rounded-lg border text-xs font-bold transition active:scale-[0.98] shrink-0 ${showAll12 ? 'bg-slate-800 hover:bg-slate-700 text-white border-slate-800' : 'bg-sky-50 hover:bg-sky-100 text-sky-800 border-sky-200'}">
          ${showAll12 ? '↩ Compact View (Last / This / Year-End)' : '📅 Show All 12 Months (' + yearStr + ')'}
        </button>
      </div>`;

    const renderTierSchedule = (title, subtitle, borderCls, headerBgCls, rows, isCardTier) => {
        if (rows.length === 0) return '';

        const hasMixedCadence = rows.some(r => r.isPeriodic);
        const sumExpected = hasMixedCadence ? null : rows.reduce((s, r) => s + r.expectedAmt, 0);
        const sumLastMo = rows.reduce((s, r) => s + (r.lastMoActual || 0), 0);
        const sumThisMo = rows.reduce((s, r) => s + (r.thisMoActual || 0), 0);
        const sumThruYE = rows.reduce((s, r) => s + r.thruYearEnd, 0);
        const monthColTotals = showAll12 ? Array(12).fill(0) : [];

        const rowsHtml = rows.map(r => {
            const safeBid = escapeHtmlAttr(r.bill.id);
            const cad = ((r.bill.schedule && r.bill.schedule.cadence) || 'monthly').replace('_', '-');
            const dueDay = (r.bill.schedule && r.bill.schedule.dueDay) || 1;
            const catPath = r.catMeta.grpName ? `${r.catMeta.grpName} :: ${r.catMeta.catName}` : r.catMeta.catName;
            const badges = [];
            if (r.isPaused) badges.push(`<span class="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[9px] font-bold uppercase">Paused</span>`);
            if (r.bill.allowMultiplePayments) badges.push(`<span class="px-1 py-0.2 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[9px] font-bold">Multi</span>`);
            if (r.bill.paymentRail && r.bill.paymentRail.type === 'bundled') badges.push(`<span class="px-1 py-0.2 rounded bg-slate-100 text-slate-600 border border-slate-200 text-[9px] font-bold">${r.isPerk ? 'Perk' : 'Split'}</span>`);

            const rowStickyBg = r.isPaused ? 'bg-slate-50' : 'bg-white';
            const inlineActions = `
                <span class="inline-flex items-center gap-1 ml-auto pl-2 shrink-0">
                  <button type="button" onclick="jumpFromBillToLedger('${safeBid}', '${currMo}', 'category')" class="px-1.5 py-0.5 rounded bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-[10px] font-bold leading-none transition" title="Open Ledger filtered to ${escapeHtmlAttr(catPath)} for bulk edit / assignment" aria-label="Bulk edit ${escapeHtmlAttr(r.bill.name)} in Ledger">📋</button>
                  <button type="button" onclick="openBillModal(${r.billIdx})" class="px-1 py-0.5 rounded text-indigo-600 hover:bg-indigo-50 hover:text-indigo-800 font-bold text-xs leading-none transition" title="Edit Bill" aria-label="Edit ${escapeHtmlAttr(r.bill.name)}">✎</button>
                </span>`;
            const nameCell = `
              <td class="py-2.5 pl-4 pr-2 ${showAll12 ? rowStickyBg + ' whitespace-nowrap' : ''}">
                <div class="flex items-center justify-between gap-1.5">
                  <div class="font-bold ${r.isPaused ? 'text-slate-500' : 'text-slate-900'} flex items-center gap-1.5 flex-wrap min-w-0">
                    <span class="truncate">${escapeHtmlAttr(r.bill.name)}</span>
                    ${badges.join('')}
                  </div>
                  ${inlineActions}
                </div>
                <div class="text-[10px] text-slate-400">Day ${dueDay} · <span class="capitalize">${cad}</span> · ${escapeHtmlAttr(r.accName)}</div>
              </td>`;

            const expCell = r.isPaused
                ? `<td class="py-2.5 px-2 text-right font-mono-num text-slate-400 whitespace-nowrap" title="Paused bill — $0.00 future expected">$0.00</td>`
                : `<td class="py-2.5 px-2 text-right font-mono-num text-slate-600 whitespace-nowrap">${r.isPerk ? '$0.00' : fmtCurrency(r.expectedAmt)}</td>`;

            let midCells = '';
            if (showAll12) {
                midCells = r.cells12.map((c, mIdx) => {
                    const isCurrCol = c.ym === currMo;
                    const colBg = isCurrCol ? 'bg-indigo-50/50' : '';
                    if (c.kind === 'not_due') {
                        return `<td class="py-2.5 px-1.5 text-right font-mono-num text-slate-300 ${colBg}">—</td>`;
                    }
                    if (c.kind === 'perk') {
                        return `<td class="py-2.5 px-1.5 text-right font-mono-num text-emerald-600/70 ${colBg}">$0</td>`;
                    }
                    if (c.kind === 'actual' || c.kind === 'partial') {
                        monthColTotals[mIdx] += c.val;
                        const txtCls = c.kind === 'partial' ? 'text-amber-800 font-bold' : 'text-emerald-700 font-bold';
                        return `<td class="py-2.5 px-1.5 text-right font-mono-num whitespace-nowrap ${colBg}"><button type="button" onclick="jumpFromBillToLedger('${safeBid}', '${c.ym}', 'bill')" class="hover:underline ${txtCls}" title="Actual paid in ${c.ym} — click to inspect this bill in Ledger">${fmtCurrency(c.val)}</button></td>`;
                    }
                    if (c.kind === 'projected') {
                        monthColTotals[mIdx] += c.val;
                        return `<td class="py-2.5 px-1.5 text-right font-mono-num text-slate-500 italic whitespace-nowrap ${colBg}" title="Scheduled future obligation (${c.ym})">${fmtCurrency(c.val)}</td>`;
                    }
                    // unpaid_curr or unpaid_past
                    const unpaidCls = c.kind === 'unpaid_curr' ? 'text-amber-600 font-semibold' : 'text-slate-300';
                    return `<td class="py-2.5 px-1.5 text-right font-mono-num ${unpaidCls} ${colBg}" title="Scheduled in ${c.ym} — no payment matched yet">$0</td>`;
                }).join('');
            } else {
                const lastMoCell = r.lastMoActual !== null
                    ? `<td class="py-2.5 px-2 text-right font-mono-num whitespace-nowrap"><button type="button" onclick="jumpFromBillToLedger('${safeBid}', '${prevMo}', 'bill')" class="font-semibold text-slate-700 hover:text-indigo-700 hover:underline" title="Actual in ${prevMo} — click to inspect this bill in Ledger">${fmtCurrency(r.lastMoActual)}</button></td>`
                    : `<td class="py-2.5 px-2 text-right font-mono-num ${r.prevDue ? 'text-slate-500' : 'text-slate-400'}" title="${r.isPaused ? 'Paused' : (r.prevDue ? `No payment matched in ${prevMo}` : `Nothing scheduled in ${prevMo}`)}">$0.00</td>`;

                let thisMoCell;
                if (r.thisMoActual !== null) {
                    const cls = r.currStatus === 'partial' ? 'text-amber-800' : 'text-emerald-700';
                    const mark = r.currStatus === 'partial' ? ' ◐' : ' ✓';
                    thisMoCell = `<td class="py-2.5 px-2 text-right font-mono-num whitespace-nowrap bg-indigo-50/40"><button type="button" onclick="jumpFromBillToLedger('${safeBid}', '${currMo}', 'bill')" class="font-bold ${cls} hover:underline" title="Actual in ${currMo} — click to inspect this bill in Ledger">${fmtCurrency(r.thisMoActual)}${mark}</button></td>`;
                } else if (r.isPaused) {
                    thisMoCell = `<td class="py-2.5 px-2 text-right text-[11px] font-medium text-slate-400 bg-indigo-50/40 whitespace-nowrap" title="Paused bill — $0 due">Paused</td>`;
                } else if (!r.currDue) {
                    thisMoCell = `<td class="py-2.5 px-2 text-right text-[11px] font-medium text-slate-400 bg-indigo-50/40 whitespace-nowrap" title="Off-cycle — nothing scheduled in ${currMo}">Nothing Due</td>`;
                } else {
                    thisMoCell = `<td class="py-2.5 px-2 text-right font-mono-num text-amber-700/80 bg-indigo-50/40" title="Not paid yet in ${currMo}">Unpaid</td>`;
                }
                midCells = lastMoCell + thisMoCell;
            }

            const ys = r.yearStatus;
            const missedPast = Boolean(!r.isPaused && r.isPeriodic && ys && ys.unpaidPastMonths && ys.unpaidPastMonths.length > 0);
            let yeCell;
            if (r.isPaused) {
                const pausedTip = (ys && ys.lastPaidLabel)
                    ? `Paused — retained for ${yearStr} history (last paid ${ys.lastPaidLabel}); $0.00 remaining`
                    : `Paused — $0.00 remaining in ${yearStr}`;
                yeCell = `<td class="py-2.5 px-2 text-right whitespace-nowrap"><span class="px-2 py-0.5 rounded-full bg-slate-100 text-slate-600 border border-slate-200 text-[10px] font-bold" title="${escapeHtmlAttr(pausedTip)}">Ended (Paused)</span></td>`;
            } else if (r.thruYearEnd > 0) {
                const missedSub = missedPast
                    ? `<div class="text-[9px] font-sans font-bold text-amber-700">⚠ Missed ${escapeHtmlAttr(ys.unpaidPastLabels.join('/'))}</div>`
                    : '';
                yeCell = `<td class="py-2.5 px-2 text-right font-mono-num font-extrabold whitespace-nowrap ${isCardTier ? 'text-slate-800' : 'text-indigo-900'}">${fmtCurrency(r.thruYearEnd)}${missedSub}</td>`;
            } else if (r.isPerk) {
                yeCell = `<td class="py-2.5 px-2 text-right font-mono-num font-bold text-emerald-700 whitespace-nowrap">$0.00</td>`;
            } else if (missedPast) {
                yeCell = `<td class="py-2.5 px-2 text-right whitespace-nowrap"><span class="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-300 text-[10px] font-bold" title="Scheduled month(s) earlier in ${yearStr} have no matched payment">Missed ${escapeHtmlAttr(ys.unpaidPastLabels.join('/'))} ⚠</span></td>`;
            } else if (ys && ys.paidMonths && ys.paidMonths.length > 0) {
                const paidTip = ys.lastPaidLabel ? `Paid in ${ys.lastPaidLabel}${ys.lastPaidAmt !== null ? ' (' + fmtCurrency(ys.lastPaidAmt) + ')' : ''} · $0.00 left in ${yearStr}` : `Paid for ${yearStr}`;
                yeCell = `<td class="py-2.5 px-2 text-right whitespace-nowrap"><span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 border border-emerald-200 text-[10px] font-bold" title="${escapeHtmlAttr(paidTip)}">Paid for Year ✓</span></td>`;
            } else {
                yeCell = `<td class="py-2.5 px-2 text-right font-mono-num font-extrabold whitespace-nowrap text-emerald-700">$0.00 ✓</td>`;
            }
            return `<tr class="${r.isPaused ? 'bg-slate-50/50 opacity-75 hover:bg-slate-100/70' : 'hover:bg-slate-50/80'}">${nameCell}${expCell}${midCells}${yeCell}</tr>`;
        }).join('');

        const headMidCols = showAll12
            ? monthsOfYear.map((ym, i) => `<th class="py-2 px-1.5 text-right whitespace-nowrap ${ym === currMo ? 'text-indigo-700 bg-indigo-50/60' : ''}">${monthShort[i]}</th>`).join('')
            : `<th class="py-2 px-2 text-right whitespace-nowrap">Last Mo (${prevMo})</th><th class="py-2 px-2 text-right whitespace-nowrap text-indigo-700 bg-indigo-50/60">This Mo (${currMo})</th>`;

        const footMidCols = showAll12
            ? monthColTotals.map((tot, i) => `<td class="py-2.5 px-1.5 text-right font-mono-num whitespace-nowrap ${monthsOfYear[i] === currMo ? 'bg-indigo-100/50 text-indigo-900' : 'text-slate-700'}">${fmtCurrency(tot)}</td>`).join('')
            : `<td class="py-2.5 px-2 text-right font-mono-num text-slate-700 whitespace-nowrap">${fmtCurrency(sumLastMo)}</td><td class="py-2.5 px-2 text-right font-mono-num text-indigo-900 bg-indigo-100/50 whitespace-nowrap">${fmtCurrency(sumThisMo)}</td>`;

        const wrapCls = showAll12 ? 'sticky-table-wrap' : 'overflow-x-auto';
        const tblCls = showAll12
            ? 'sticky-table ytd-sticky-table w-full text-left border-collapse text-xs min-w-[1180px]'
            : 'w-full text-left border-collapse text-xs min-w-[640px]';

        return `
          <div class="bg-white rounded-xl border ${borderCls} border-l-4 border-l-teal-500 shadow-sm overflow-hidden">
            <div class="px-5 py-3 ${headerBgCls} border-b border-teal-200/70 flex items-center justify-between gap-2 flex-wrap">
              <div>
                <h3 class="text-xs font-extrabold uppercase tracking-wider text-slate-900">${title}</h3>
                <p class="text-[11px] text-slate-500 mt-0.5">${subtitle}</p>
              </div>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-mono-num font-bold ${isCardTier ? 'bg-slate-200 text-slate-800' : 'bg-indigo-100 text-indigo-900'}">Thru ${yearStr}-12: ${fmtCurrency(sumThruYE)}</span>
            </div>
            <div class="${wrapCls}">
              <table class="${tblCls}">
                <thead>
                  <tr class="border-b border-slate-200 bg-slate-50 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <th class="py-2 pl-4 pr-2 ${showAll12 ? 'bg-slate-50' : ''}">Bill</th>
                    <th class="py-2 px-2 text-right whitespace-nowrap">Expected</th>
                    ${headMidCols}
                    <th class="py-2 pl-2 pr-4 text-right whitespace-nowrap text-indigo-900">Thru Year-End</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-slate-100">${rowsHtml}</tbody>
                <tfoot class="bg-slate-100/90 font-bold border-t-2 border-slate-200">
                  <tr>
                    <td class="py-2.5 pl-4 pr-2 text-slate-800 uppercase text-[10px] tracking-wider ${showAll12 ? 'bg-slate-100' : ''}">Tier Total (${rows.length})</td>
                    <td class="py-2.5 px-2 text-right font-mono-num text-slate-500 whitespace-nowrap" title="${hasMixedCadence ? 'Mixed cadences (monthly/quarterly/annual) are not summed in Expected' : 'Sum of monthly expected amounts'}">${sumExpected !== null ? fmtCurrency(sumExpected) : '—'}</td>
                    ${footMidCols}
                    <td class="py-2.5 pl-2 pr-4 text-right font-mono-num font-extrabold ${isCardTier ? 'text-slate-900' : 'text-indigo-950'} whitespace-nowrap">${fmtCurrency(sumThruYE)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>`;
    };

    return `
      <div class="space-y-4">
        ${toolbarHtml}
        ${renderTierSchedule('Tier 1 — Bank & Liquidity Accounts', 'Direct ACH bills and scheduled Credit Card payoff transfers (true cash outflows).', 'border-teal-300/80', 'bg-teal-50/40', tiers.bank, false)}
        ${renderTierSchedule('Tier 2 — Credit Card Accounts', 'Recurring card obligations (tracked separately so they are never double-counted against bank payoff transfers).', 'border-slate-200', 'bg-slate-50', tiers.ccard, true)}
        ${renderTierSchedule('Tier 3 — Digital Wallet & Cash Accounts', 'PayPal, Venmo, Cash, or digital wallet commitments.', 'border-emerald-200', 'bg-emerald-50/35', tiers.wallet, false)}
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
        return `
          <div class="bg-white rounded-xl border border-slate-200 p-7 text-center space-y-3">
            <div class="text-2xl">🔭</div>
            <div class="space-y-1 max-w-md mx-auto">
              <h4 class="text-sm font-bold text-slate-800">No Non-Monthly Bills Configured Yet</h4>
              <p class="text-xs text-slate-500 leading-relaxed">Forward Runway highlights upcoming <strong>Quarterly, Semi-Annual, and Annual</strong> lump-sum obligations (such as Estimated Taxes, Insurance, or Property Taxes). To see your forward year-end totals across <strong>all</strong> bills (including Monthly bills), use the <strong>12-Mo Schedule</strong> view.</p>
            </div>
            <div class="flex items-center justify-center gap-2 flex-wrap pt-1">
              <button type="button" onclick="setBillPayLens('schedule')" class="px-3.5 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg text-xs font-bold transition">📊 Open 12-Mo Schedule</button>
              <button type="button" onclick="openBillModal(-1)" class="px-3.5 py-2 border border-slate-300 hover:bg-slate-50 text-slate-700 rounded-lg text-xs font-semibold transition">+ Add Non-Monthly Bill</button>
            </div>
          </div>`;
    }

    const occurrences = [];
    for (let offset = 0; offset <= 12; offset++) {
        const d = new Date(Date.UTC(baseY, baseM - 1 + offset, 1));
        const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
        const mNum = d.getUTCMonth() + 1;
        nonMonthlyBills.forEach(b => {
            if (!getBillDueMonths(b).includes(mNum)) return;
            const dueYmd = getClampedDueDate(ym, b.schedule && b.schedule.dueDay);
            const daysOut = daysBetweenYmd(baseDueRef, dueYmd);
            if (daysOut < -5 || daysOut > 365) return;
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
            const ys = getBillYearStatus(o.bill, currMo);
            const cadLbl = ((o.bill.schedule && o.bill.schedule.cadence) || 'annual').replace('_', '-');
            let ytdNoteHtml = '';
            if (ys.lastPaidLabel) {
                ytdNoteHtml = `<div class="text-[10px] text-emerald-700 font-semibold mt-0.5">Last paid ${escapeHtmlAttr(ys.lastPaidLabel)}${ys.lastPaidAmt !== null && ys.lastPaidAmt !== undefined ? ` (${fmtCurrency(ys.lastPaidAmt)})` : ''} ✓</div>`;
            } else if (ys.unpaidPastMonths && ys.unpaidPastMonths.length > 0) {
                ytdNoteHtml = `<div class="text-[10px] text-amber-700 font-semibold mt-0.5">⚠ Missed ${escapeHtmlAttr(ys.unpaidPastLabels.join('/'))} in ${baseY}</div>`;
            }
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
                <td class="py-2.5 px-2"><div class="font-bold text-slate-900">${escapeHtmlAttr(o.bill.name)} <span class="ml-1 px-1.5 py-0.2 rounded bg-slate-100 text-slate-500 text-[9px] font-bold capitalize">${escapeHtmlAttr(cadLbl)}</span></div>${ytdNoteHtml}</td>
                <td class="py-2.5 px-2 text-slate-600">${escapeHtmlAttr(o.accName)}</td>
                <td class="py-2.5 px-2"><span class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-semibold">${escapeHtmlAttr(catMeta.catName)}</span></td>
                <td class="py-2.5 px-2 text-right font-mono-num font-bold text-slate-900">${fmtCurrency(o.expectedAmt)}</td>
                <td class="py-2.5 pl-2 pr-4 text-right">${goalBadgeHtml}</td>
              </tr>`;
        }).join('');

        return `
          <div class="bg-white rounded-xl border border-teal-300/80 border-l-4 border-l-teal-500 shadow-sm overflow-hidden">
            <div class="px-5 py-3 bg-teal-50/35 border-b border-teal-200/70 flex items-center justify-between gap-2">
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

    const runwayHeader = `
      <div class="bg-white rounded-xl border border-teal-300/80 border-l-4 border-l-teal-500 shadow-sm px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div class="text-xs text-slate-700">
          <span class="font-extrabold uppercase tracking-wider text-slate-900">🔭 Forward Runway</span>
          <span class="ml-1.5 text-slate-500">Showing all <strong>${nonMonthlyBills.length}</strong> quarterly / semi-annual / annual bill${nonMonthlyBills.length === 1 ? '' : 's'} over the next 12 months.</span>
        </div>
        <button type="button" onclick="setBillPayLens('schedule')" class="px-3 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 border border-sky-200 text-xs font-bold transition shrink-0">📊 View All Bills in 12-Mo Schedule</button>
      </div>`;

    return `<div class="space-y-4">${runwayHeader}${html || '<div class="bg-white rounded-xl border border-slate-200 p-6 text-center text-xs text-slate-400 italic">No upcoming non-monthly obligations in the next 12 months.</div>'}</div>`;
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
        .sort((x, y) => ciSortStr(x.b.name || x.b.id, y.b.name || y.b.id));

    tbody.innerHTML = sorted.map(({ b, origIdx }) => {
        const catMeta = getBillCategoryMeta(b);
        const linked = getBillLinkedTxnCounts(b);
        const orphanPill = linked.total === 0
            ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 text-[9px] font-bold no-underline" title="No ledger transactions currently link or match this bill">0 txns</span>'
            : '';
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
        const activeCls = b.isActive === false ? 'opacity-60' : '';

        return `
          <tr class="hover:bg-slate-50 ${activeCls}">
            <td class="py-2.5 pl-3 font-semibold text-slate-800">${escapeHtmlAttr(b.name)}${b.allowMultiplePayments ? ' <span class="ml-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-700 border border-indigo-200 text-[9px] font-bold no-underline">Multi-Pmt</span>' : ''}${orphanPill}${b.isActive === false ? ' <span class="ml-1 text-[9px] font-bold text-slate-500 no-underline">(Paused)</span>' : ''}</td>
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

    const idx = ensureBillEngineIndex();
    if (catSel) {
        const sortedGroups = [...(db.groups || [])].sort((a, b) => ciSortStr(a.Name, b.Name));
        let opts = '<option value="" disabled selected>Select Category...</option>';
        sortedGroups.forEach(g => {
            const catsInGrp = (db.group_category || [])
                .filter(gc => gc.Group_ID === g.Group_ID)
                .map(gc => idx.categoryMap.get(gc.Category_ID))
                .filter(Boolean)
                .sort((a, b) => ciSortStr(a.Name, b.Name));
            catsInGrp.forEach(c => {
                opts += `<option value="${escapeHtmlAttr(c.Category_ID)}">[${escapeHtmlAttr(g.Name)}] ${escapeHtmlAttr(c.Name)}</option>`;
            });
        });
        catSel.innerHTML = opts;
    }

    if (accSel) {
        const sortedAccs = [...(db.accounts || [])].sort((a, b) => ciSortStr(a.Name, b.Name));
        accSel.innerHTML = '<option value="" disabled selected>Select Expected Account...</option>' +
            sortedAccs.map(a => `<option value="${escapeHtmlAttr(a.Account_ID)}">${escapeHtmlAttr(a.Name)} (${escapeHtmlAttr(a.Type)})</option>`).join('');
    }

    if (parSel) {
        const parents = (db.bills || [])
            .filter(b => b && b.id !== excludeBillId && (!b.paymentRail || b.paymentRail.type !== 'bundled'))
            .sort((a, b) => ciSortStr(a.name, b.name));
        parSel.innerHTML = '<option value="" disabled selected>Select Parent Bill...</option>' +
            parents.map(b => `<option value="${escapeHtmlAttr(b.id)}">${escapeHtmlAttr(b.name)}</option>`).join('');
    }

    if (goalSel) {
        const goals = (db.groups || []).filter(g => g.Goal === 'Yes').sort((a, b) => ciSortStr(a.Name, b.Name));
        goalSel.innerHTML = '<option value="">None (No Goal Reserve Link)</option>' +
            goals.map(g => `<option value="${escapeHtmlAttr(g.Group_ID)}">🎯 ${escapeHtmlAttr(g.Name)}</option>`).join('');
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

function populateBillMergeTargetDropdown() {
    const row = document.getElementById('billMergeExistingRow');
    const sel = document.getElementById('billMergeTargetSelect');
    if (!row || !sel) return;
    const billsArr = Array.isArray(db.bills) ? db.bills : [];
    // Show merge tool only when directly editing an existing bill (not during Add/Promote attach switch) and >= 2 bills exist
    const isDirectEdit = editingBillIdx >= 0 && billModalPrefillBackup === null && billsArr.length > 1;
    if (!isDirectEdit) {
        row.classList.add('hidden');
        sel.innerHTML = '';
        return;
    }
    const srcBill = billsArr[editingBillIdx];
    const idx = ensureBillEngineIndex();
    const opts = [`<option value="">Select another bill to merge into...</option>`];
    const sortedTargets = billsArr
        .filter((b, i) => i !== editingBillIdx && Boolean(b))
        .sort((a, b) => ciSortStr(a.name || a.id, b.name || b.id));
    sortedTargets.forEach(b => {
        const cat = b.categoryId ? idx.categoryMap.get(b.categoryId) : null;
        const catSuffix = cat ? ` (${cat.Name})` : '';
        opts.push(`<option value="${escapeHtmlAttr(b.id)}">${escapeHtmlAttr(b.name || b.id)}${escapeHtmlAttr(catSuffix)}</option>`);
    });
    sel.innerHTML = opts.join('');
    sel.value = '';
    row.classList.remove('hidden');
}

function mergeEditingBillIntoTarget() {
    if (editingBillIdx < 0 || !Array.isArray(db.bills) || !db.bills[editingBillIdx]) return;
    const sel = document.getElementById('billMergeTargetSelect');
    const targetId = sel ? sel.value : '';
    if (!targetId) return alert('Please select an existing bill to merge into.');

    const srcBill = db.bills[editingBillIdx];
    const targetIdx = db.bills.findIndex(b => b.id === targetId);
    if (targetIdx < 0 || targetIdx === editingBillIdx) return alert('Target bill not found.');
    const targetBill = db.bills[targetIdx];

    // Collect keywords currently in the form input + srcBill aliases + srcBill name
    const formMatchRaw = (document.getElementById('billMerchantMatch')?.value || '').trim();
    const formKeywords = formMatchRaw ? formMatchRaw.split(',').map(s => s.trim()).filter(Boolean) : [];
    const srcAliases = [
        ...formKeywords,
        ...(Array.isArray(srcBill.merchantMatch) ? srcBill.merchantMatch : []),
        srcBill.name || ''
    ].map(s => String(s || '').trim()).filter(Boolean);

    const uniqueSrcPreview = Array.from(new Set(srcAliases));
    const ok = confirm(
        `Merge "${srcBill.name}" into "${targetBill.name}"?\n\n` +
        `• Adds vendor match keyword(s) [${uniqueSrcPreview.join(', ')}] to "${targetBill.name}"\n` +
        `• Re-links any stamped ledger transactions & bundled child bills to "${targetBill.name}"\n` +
        `• Moves "${srcBill.name}" to Recently Deleted (Undo supported)\n\n` +
        `Proceed with merge?`
    );
    if (!ok) return;

    pushUndoSnapshot(`Merged bill "${srcBill.name}" into "${targetBill.name}"`);

    // 1. Merge merchantMatch aliases (case-insensitive dedupe)
    if (!Array.isArray(targetBill.merchantMatch)) targetBill.merchantMatch = [];
    const seen = new Set(targetBill.merchantMatch.map(s => String(s || '').toLowerCase().trim()).filter(Boolean));
    srcAliases.forEach(alias => {
        const key = alias.toLowerCase();
        if (!seen.has(key)) {
            targetBill.merchantMatch.push(alias);
            seen.add(key);
        }
    });

    // 2. Re-point any stamped transactions from srcBill.id -> targetBill.id
    (db.transactions || []).forEach(t => {
        if (t && t.billId === srcBill.id) t.billId = targetBill.id;
    });

    // 3. Re-point any bundled child bills whose parentBillId was srcBill.id
    db.bills.forEach(b => {
        if (b && b.paymentRail && b.paymentRail.parentBillId === srcBill.id) {
            b.paymentRail.parentBillId = targetBill.id;
        }
    });

    // 4. Move srcBill to Recently Deleted and remove from db.bills
    pushRecentlyDeleted(
        'bill',
        srcBill.name || srcBill.id,
        `Merged into ${targetBill.name} • Day ${(srcBill.schedule && srcBill.schedule.dueDay) || 1}`,
        { bill: srcBill }
    );
    db.bills.splice(editingBillIdx, 1);

    invalidateBillMatchCache();
    saveDataToLocal();
    closeBillModal();
    renderAll();
}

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
    const idx = ensureBillEngineIndex();
    const opts = [`<option value="">+ Create as New Recurring Bill</option>`];
    const sortedBills = db.bills
        .map((b, i) => ({ b, i }))
        .filter(x => Boolean(x.b))
        .sort((x, y) => ciSortStr(x.b.name || x.b.id, y.b.name || y.b.id));
    sortedBills.forEach(({ b, i }) => {
        const cat = b.categoryId ? idx.categoryMap.get(b.categoryId) : null;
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
    const multiEl = document.getElementById('billAllowMultiple');
    if (multiEl) multiEl.checked = Boolean(b.allowMultiplePayments);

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
    populateBillMergeTargetDropdown();
    const b = existing || prefill || {};
    applyBillFormValues(b);

    const linkedMetaEl = document.getElementById('billLinkedTxnMeta');
    if (linkedMetaEl) {
        if (existing) {
            const counts = getBillLinkedTxnCounts(existing);
            const safeBid = escapeHtmlAttr(existing.id);
            if (counts.total === 0) {
                linkedMetaEl.className = 'px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px] flex items-center justify-between gap-2 flex-wrap';
                linkedMetaEl.innerHTML = `<span>⚠ <strong>0 linked ledger transactions</strong> currently match this bill. You can delete it below or assign rows from the Ledger.</span>`;
            } else {
                const detailParts = [];
                if (counts.explicit > 0) detailParts.push(`${counts.explicit} stamped`);
                if (counts.heuristic > 0) detailParts.push(`${counts.heuristic} auto-matched`);
                linkedMetaEl.className = 'px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-slate-600 text-[11px] flex items-center justify-between gap-2 flex-wrap';
                linkedMetaEl.innerHTML = `<span>Linked ledger activity: <strong class="text-slate-800">${counts.total} transaction${counts.total === 1 ? '' : 's'}</strong> (${detailParts.join(', ')})</span><button type="button" onclick="closeBillModal(); jumpFromBillToLedger('${safeBid}', '', 'bill')" class="text-sky-700 hover:text-sky-900 font-bold underline">View in Ledger &rarr;</button>`;
            }
            linkedMetaEl.classList.remove('hidden');
        } else {
            linkedMetaEl.classList.add('hidden');
            linkedMetaEl.innerHTML = '';
        }
    }

    renderBillModalHeaderAvgAndBudget(existing);
}

function getBillAnnualAvgSpend(bill) {
    const now = new Date();
    const currentCalYear = now.getFullYear();
    const currentCalMonth = now.getMonth() + 1; // 1..12 (current calendar month, not budget month)
    const selectedYear = parseInt(String(appState.selectedMonth || '').slice(0, 4), 10) || currentCalYear;
    const yearStr = String(selectedYear);

    // Divisor: current calendar month for current year; 12 for completed prior years; selected month for future years
    const divisorMonths = selectedYear === currentCalYear
        ? Math.max(1, currentCalMonth)
        : (selectedYear < currentCalYear ? 12 : Math.max(1, parseInt(String(appState.selectedMonth || '').slice(5, 7), 10) || 1));

    const idx = ensureBillEngineIndex();
    let ytdTotal = 0;
    let paidMonthsCount = 0;
    for (let m = 1; m <= 12; m++) {
        const ym = `${yearStr}-${String(m).padStart(2, '0')}`;
        if (!idx.txnsByMonth.has(ym) && !idx.txnsByBillPeriod.has(ym)) continue;
        const list = matchBillsForMonth(ym);
        let hit = null;
        for (let i = 0; i < list.length; i++) {
            const r = list[i];
            if (r.bill && r.bill.id === bill.id) { hit = r; break; }
            if (r.children && r.children.length > 0) {
                for (let j = 0; j < r.children.length; j++) {
                    if (r.children[j].bill && r.children[j].bill.id === bill.id) { hit = r.children[j]; break; }
                }
                if (hit) break;
            }
        }
        if (hit && hit.actualAmt !== null && hit.actualAmt !== undefined && hit.matchedTxns && hit.matchedTxns.length > 0) {
            ytdTotal += Number(hit.actualAmt) || 0;
            paidMonthsCount++;
        }
    }
    ytdTotal = Number(ytdTotal.toFixed(2));
    const avgMonthly = Number((ytdTotal / divisorMonths).toFixed(2));
    return { yearStr, ytdTotal, divisorMonths, avgMonthly, paidMonthsCount };
}

function renderBillModalHeaderAvgAndBudget(bill) {
    const bar = document.getElementById('billHeaderAvgBar');
    const txt = document.getElementById('billHeaderAvgText');
    const panel = document.getElementById('billBudgetAssistPanel');
    billBudgetAssistCtx = null;
    if (panel) {
        panel.classList.add('hidden');
        panel.innerHTML = '';
    }
    if (!bar || !txt) return;
    if (!bill) {
        bar.classList.add('hidden');
        return;
    }
    const stats = getBillAnnualAvgSpend(bill);
    txt.innerHTML = `<strong class="text-teal-950">${stats.yearStr} Avg: ${fmtCurrency(stats.avgMonthly)}/mo</strong> <span class="text-slate-500 font-mono-num">(${fmtCurrency(stats.ytdTotal)} &divide; ${stats.divisorMonths} mo${stats.divisorMonths === 1 ? '' : 's'})</span>`;
    bar.classList.remove('hidden');
}

function getAllMatchedTxnsForBill(bill) {
    const matched = [];
    if (!bill || !bill.id) return matched;
    const patterns = (bill.merchantMatch || []).map(s => String(s || '').trim().toLowerCase()).filter(Boolean);
    (db.transactions || []).forEach(t => {
        if (!t) return;
        if (t.billId === bill.id) {
            matched.push(t);
            return;
        }
        if (t.Include !== '1' || t.billId || isTxnExcludedFromBill(t, bill.id)) return;
        if (bill.categoryId && t.Category_ID !== bill.categoryId) return;
        const merchLow = String(t.Merchant || '').toLowerCase();
        if (patterns.length > 0 && patterns.some(p => merchLow.includes(p))) {
            matched.push(t);
        }
    });
    return matched;
}

function openBillBudgetAssistant() {
    if (editingBillIdx < 0 || !db.bills || !db.bills[editingBillIdx]) return;
    const bill = db.bills[editingBillIdx];
    const catMeta = getBillCategoryMeta(bill);
    const stats = getBillAnnualAvgSpend(bill);
    const suggestedAmt = stats.avgMonthly > 0
        ? stats.avgMonthly
        : (Number(bill.amount && bill.amount.expected) || 0);

    if (!bill.categoryId || !catMeta.cat || !catMeta.grp) {
        alert('Please assign a Category to this bill and save it before creating a budget entry.');
        return;
    }
    if (catMeta.isTransfer) {
        alert('Transfer categories are excluded from Operating Budgets.');
        return;
    }

    const isGoal = catMeta.grp.Goal === 'Yes';
    const currMo = appState.selectedMonth || getCurrentYearMonth();
    const existingRule = (typeof getEffectiveBudgetRule === 'function')
        ? getEffectiveBudgetRule(bill.categoryId, currMo)
        : (db.budgets || []).find(b => b.Target_Ref_ID === bill.categoryId);
    const existingRuleIdx = existingRule ? db.budgets.indexOf(existingRule) : -1;

    // Count how many included transactions in this category belong to OTHER items (not this bill)
    const billMatchedTxns = getAllMatchedTxnsForBill(bill);
    const billTxnIds = new Set(billMatchedTxns.map(t => t.Txn_ID));
    const otherCatTxnCount = (db.transactions || []).filter(t =>
        t && t.Include === '1' && t.Category_ID === bill.categoryId && !billTxnIds.has(t.Txn_ID)
    ).length;

    // Clean 1:1 case: no existing budget rule AND no other transactions sharing this category -> open Budget modal pre-filled
    if (!existingRule && otherCatTxnCount === 0) {
        closeBillModal();
        if (typeof openBudgetModal === 'function') {
            openBudgetModal(-1, isGoal, `Category|${bill.categoryId}`);
            const amtEl = document.getElementById('newBudgAmount');
            if (amtEl && suggestedAmt > 0) amtEl.value = suggestedAmt.toFixed(2);
            const notesEl = document.getElementById('newBudgNotes');
            if (notesEl) notesEl.value = `Recurring bill: ${bill.name} (${stats.yearStr} avg)`;
            if (bill.paymentRail && bill.paymentRail.accountId) {
                setSelectValueSafe('newBudgAccount', bill.paymentRail.accountId);
            }
        }
        return;
    }

    // Shared category or existing budget rule -> render guided inline assistant inside #billModal
    const panel = document.getElementById('billBudgetAssistPanel');
    if (!panel) return;

    const existingRuleType = existingRule ? (existingRule.Rule_Type || existingRule.Type || 'Each Month') : '';
    const existingRuleAmt = existingRule ? (Number(existingRule.Amount) || 0) : 0;
    const canAutoReduce = Boolean(existingRule && (existingRuleType === 'Each Month' || existingRuleType === 'Annual'));
    const existingMonthlyEq = existingRuleType === 'Annual' ? Number((existingRuleAmt / 12).toFixed(2)) : existingRuleAmt;
    const newCatNameDefault = (bill.name || '').trim() || 'New Bill Category';

    billBudgetAssistCtx = {
        billIdx: editingBillIdx,
        billId: bill.id,
        oldCatId: bill.categoryId,
        oldCatName: catMeta.cat.Name,
        grpId: catMeta.grp.Group_ID,
        grpName: catMeta.grp.Name,
        isGoal,
        existingRuleIdx,
        existingRuleType,
        existingRuleAmt,
        canAutoReduce,
        suggestedAmt,
        stats
    };

    const situationBits = [];
    if (existingRule) {
        situationBits.push(`already has a <strong>${fmtCurrency(existingRuleAmt)}</strong> (${escapeHtmlAttr(existingRuleType)}) budget rule`);
    }
    if (otherCatTxnCount > 0) {
        situationBits.push(`contains <strong>${otherCatTxnCount} other transaction${otherCatTxnCount === 1 ? '' : 's'}</strong> besides this bill`);
    }

    const reduceBoxHtml = canAutoReduce ? `
      <label class="flex items-start gap-2 text-[11px] text-slate-700 cursor-pointer select-none pt-1">
        <input id="billSplitReduceOldChk" type="checkbox" checked class="mt-0.5 rounded border-slate-300 text-teal-600 cursor-pointer" />
        <span>Also reduce <strong>${escapeHtmlAttr(catMeta.cat.Name)}</strong>'s budget rule (${fmtCurrency(existingMonthlyEq)}/mo) by this amount so your total budget isn't double-counted.</span>
      </label>` : '';

    panel.innerHTML = `
      <div class="flex items-start justify-between gap-2">
        <div class="font-bold text-indigo-950 text-xs">💡 Create Budget Entry for "${escapeHtmlAttr(bill.name)}"</div>
        <button type="button" onclick="document.getElementById('billBudgetAssistPanel').classList.add('hidden')" class="text-slate-400 hover:text-slate-700 font-bold text-sm leading-none">&times;</button>
      </div>
      <p class="text-[11px] text-slate-700 leading-relaxed">
        Category <strong>${escapeHtmlAttr(catMeta.grp.Name)} :: ${escapeHtmlAttr(catMeta.cat.Name)}</strong> ${situationBits.join(' and ')}.
        Choose whether to adjust the existing category's budget or split this bill into its own dedicated category:
      </p>
      <div class="flex flex-wrap gap-2">
        <button type="button" onclick="openExistingCategoryBudgetFromBill()" class="px-3 py-1.5 bg-white hover:bg-slate-50 text-indigo-800 border border-indigo-300 rounded-lg font-bold text-[11px] transition">
          ✎ ${existingRule ? `Edit "${escapeHtmlAttr(catMeta.cat.Name)}" Budget` : `Add Budget for "${escapeHtmlAttr(catMeta.cat.Name)}"`}
        </button>
      </div>
      <div class="border-t border-indigo-200/80 pt-2.5 space-y-2">
        <div class="text-[10px] font-bold uppercase tracking-wider text-indigo-900">Or Split Into Dedicated Category &amp; Budget (Undo Supported)</div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <div class="space-y-0.5">
            <label class="text-[10px] font-bold text-slate-500 uppercase">New Category Name (in ${escapeHtmlAttr(catMeta.grp.Name)})</label>
            <input id="billSplitNewCatName" type="text" value="${escapeHtmlAttr(newCatNameDefault)}" class="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs" />
          </div>
          <div class="space-y-0.5">
            <label class="text-[10px] font-bold text-slate-500 uppercase">Monthly Budget Target ($)</label>
            <input id="billSplitNewBudgAmt" type="number" step="0.01" min="0" value="${suggestedAmt > 0 ? suggestedAmt.toFixed(2) : ''}" class="w-full border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs font-mono-num" />
          </div>
        </div>
        ${reduceBoxHtml}
        <p class="text-[10px] text-slate-500 leading-snug">Creates the category, moves <strong>${billMatchedTxns.length}</strong> linked transaction${billMatchedTxns.length === 1 ? '' : 's'} into it, updates this bill's category, and creates its monthly budget rule. Afterward, you'll be asked if you want to open <strong>${escapeHtmlAttr(catMeta.cat.Name)}</strong>'s budget modal to review/adjust.</p>
        <div class="flex justify-end">
          <button type="button" onclick="executeBillCategoryBudgetSplit()" class="px-3.5 py-1.5 bg-teal-700 hover:bg-teal-800 text-white rounded-lg font-bold text-[11px] transition active:scale-[0.98]">✂ Split Out Category &amp; Create Budget</button>
        </div>
      </div>
    `;
    panel.classList.remove('hidden');
}

function openExistingCategoryBudgetFromBill() {
    if (!billBudgetAssistCtx) return;
    const ctx = billBudgetAssistCtx;
    closeBillModal();
    if (typeof openBudgetModal === 'function') {
        openBudgetModal(ctx.existingRuleIdx >= 0 ? ctx.existingRuleIdx : -1, ctx.isGoal, `Category|${ctx.oldCatId}`);
    }
}

function executeBillCategoryBudgetSplit() {
    if (!billBudgetAssistCtx) return;
    const ctx = billBudgetAssistCtx;
    const bill = db.bills && db.bills[ctx.billIdx];
    if (!bill || bill.id !== ctx.billId) return;

    const newCatName = (document.getElementById('billSplitNewCatName')?.value || '').trim();
    const newAmt = parseFloat(document.getElementById('billSplitNewBudgAmt')?.value);
    const reduceOld = Boolean(document.getElementById('billSplitReduceOldChk')?.checked);

    if (!newCatName) return alert('Please enter a name for the new category.');
    if (isNaN(newAmt) || newAmt < 0) return alert('Please enter a valid monthly budget amount ($0 or greater).');
    if (newCatName.toLowerCase() === ctx.oldCatName.toLowerCase()) {
        return alert(`"${newCatName}" is already the current category name. Choose a distinct name or click "Edit ${ctx.oldCatName} Budget" above.`);
    }

    const oldCat = (db.categories || []).find(c => c.Category_ID === ctx.oldCatId);
    const matchedTxns = getAllMatchedTxnsForBill(bill);

    pushUndoSnapshot(`Split bill "${bill.name}" into category "${newCatName}" + budget`);

    // 1. Reuse existing category with same name inside same group if present, else create new
    let targetCat = null;
    const existingGcsInGrp = (db.group_category || []).filter(gc => gc.Group_ID === ctx.grpId);
    for (let i = 0; i < existingGcsInGrp.length; i++) {
        const c = (db.categories || []).find(x => x.Category_ID === existingGcsInGrp[i].Category_ID);
        if (c && (c.Name || '').toLowerCase() === newCatName.toLowerCase()) {
            targetCat = c;
            break;
        }
    }
    if (!targetCat) {
        const newCatId = 'C_' + Math.random().toString(36).substr(2, 6).toUpperCase();
        targetCat = {
            Category_ID: newCatId,
            Name: newCatName,
            Type: (oldCat && oldCat.Type) || 'Fixed',
            Impact: (oldCat && oldCat.Impact) || 'personal',
            Budget: 'Yes',
            defaultWithholdingMode: 'none',
            defaultWithholdingValue: 0,
            countsAsTaxPayment: false,
            taxExempt: false
        };
        db.categories.push(targetCat);
        db.group_category.push({
            GC_ID: 'GC_' + Math.random().toString(36).substr(2, 6).toUpperCase(),
            Group_ID: ctx.grpId,
            Category_ID: newCatId,
            Display_Label: `${ctx.grpName}::${newCatName}`
        });
    }

    // 2. Move matched transactions to the new category & ensure explicit stamp
    matchedTxns.forEach(t => {
        t.Group_ID = ctx.grpId;
        t.Category_ID = targetCat.Category_ID;
        t.billId = bill.id;
        t.billPeriod = t.Month || (t.Date ? String(t.Date).slice(0, 7) : appState.selectedMonth);
        removeTxnExcludedBillId(t, bill.id);
    });

    // 3. Point bill to new category
    bill.categoryId = targetCat.Category_ID;

    // 4. Create monthly budget rule for new category
    const oldRule = ctx.existingRuleIdx >= 0 ? db.budgets[ctx.existingRuleIdx] : null;
    const startMo = `${ctx.stats.yearStr}-01`;
    db.budgets.push({
        Budget_ID: 'B_' + Math.random().toString(36).substr(2, 6).toUpperCase(),
        Scope_Level: 'Category',
        Target_Ref_ID: targetCat.Category_ID,
        Priority_Type: (oldRule && oldRule.Priority_Type) || (ctx.isGoal ? 'Want' : 'Necessity'),
        Rule_Type: 'Each Month',
        Amount: Number(newAmt.toFixed(2)),
        Start_Month: startMo,
        Target_Month: '',
        Linked_Account: (bill.paymentRail && bill.paymentRail.accountId) || '',
        Notes: `Split from ${ctx.oldCatName} via Bill Pay (${ctx.stats.yearStr} avg)`
    });

    // 5. Optionally reduce old category's budget rule
    let oldRuleReducedMsg = '';
    if (reduceOld && oldRule && ctx.canAutoReduce) {
        if (ctx.existingRuleType === 'Annual') {
            const nextVal = Math.max(0, Number((ctx.existingRuleAmt - newAmt * 12).toFixed(2)));
            oldRule.Amount = nextVal;
            oldRuleReducedMsg = `\n• Reduced "${ctx.oldCatName}" Annual budget from ${fmtCurrency(ctx.existingRuleAmt)} to ${fmtCurrency(nextVal)}`;
        } else {
            const nextVal = Math.max(0, Number((ctx.existingRuleAmt - newAmt).toFixed(2)));
            oldRule.Amount = nextVal;
            oldRuleReducedMsg = `\n• Reduced "${ctx.oldCatName}" Monthly budget from ${fmtCurrency(ctx.existingRuleAmt)} to ${fmtCurrency(nextVal)}`;
        }
    }

    const oldCatIdSaved = ctx.oldCatId;
    const oldCatNameSaved = ctx.oldCatName;
    const oldRuleIdxSaved = ctx.existingRuleIdx;
    const isGoalSaved = ctx.isGoal;

    invalidateBillMatchCache();
    saveDataToLocal();
    populateDropdowns();
    closeBillModal();
    renderAll();

    // Ask whether to open the budget modal for the bill's existing/previous category to review/adjust
    const openOld = confirm(
        `✓ Created "${newCatName}" (${fmtCurrency(newAmt)}/mo) and moved ${matchedTxns.length} transaction${matchedTxns.length === 1 ? '' : 's'}.${oldRuleReducedMsg}\n\n` +
        `Would you like to open the Budget modal for "${oldCatNameSaved}" now to review or adjust it?`
    );
    if (openOld && typeof openBudgetModal === 'function') {
        openBudgetModal(oldRuleIdxSaved >= 0 ? oldRuleIdxSaved : -1, isGoalSaved, `Category|${oldCatIdSaved}`);
    }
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
    const allowMultiplePayments = Boolean(document.getElementById('billAllowMultiple')?.checked);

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
    const existingBillObj = (editingBillIdx >= 0 && db.bills[editingBillIdx]) ? db.bills[editingBillIdx] : null;
    const pausedMonth = isActive
        ? null
        : ((existingBillObj && existingBillObj.isActive === false && existingBillObj.pausedMonth)
            ? existingBillObj.pausedMonth
            : (appState.selectedMonth || getCurrentYearMonth()));
    const payload = {
        id: existingBillObj ? existingBillObj.id : ('bill_' + Date.now().toString(36)),
        name,
        isActive,
        pausedMonth,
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
        allowMultiplePayments,
        notes
    };

    pushUndoSnapshot(editingBillIdx >= 0 ? `Updated bill "${name}"` : `Added bill "${name}"`);
    if (editingBillIdx >= 0) db.bills[editingBillIdx] = payload;
    else db.bills.push(payload);

    invalidateBillMatchCache();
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
    invalidateBillMatchCache();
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
    const idx = ensureBillEngineIndex();
    const byKey = new Map();
    (db.transactions || []).forEach(t => {
        if (!t || t.Include !== '1' || !t.Merchant || !t.Category_ID || !t.Month) return;
        if (t.billId) return; // Skip transactions already explicitly linked to a recurring bill
        const amt = Number(t.Amount) || 0;
        if (amt <= 0) return;
        if (isIncomeGroupId(t.Group_ID)) return;
        if (typeof isCustodialGroup === 'function' && isCustodialGroup(t.Group_ID)) return;
        const grpClass = typeof getGroupClass === 'function' ? getGroupClass(t.Group_ID) : 'Expense';
        const isTransfer = grpClass === 'Transfer';
        const key = `${t.Merchant.toLowerCase().trim()}||${t.Category_ID}`;
        if (!byKey.has(key)) {
            byKey.set(key, {
                merchant: t.Merchant.trim(),
                catId: t.Category_ID,
                accId: t.Account_ID,
                isTransfer,
                months: new Set(),
                amounts: [],
                days: [],
                txns: []
            });
        }
        const rec = byKey.get(key);
        rec.months.add(t.Month);
        rec.amounts.push(amt);
        if (t.Date) rec.days.push(parseInt(t.Date.split('-')[2], 10) || 1);
        rec.txns.push(t);
    });

    // Substring-aware deduplication matching matchBillsForMonth() Pass 2 rules
    const existingBills = (Array.isArray(db.bills) ? db.bills : []).filter(Boolean);
    const isCoveredByExistingBill = (merchantLower, catId) => {
        for (let i = 0; i < existingBills.length; i++) {
            const b = existingBills[i];
            if (b.categoryId && b.categoryId !== catId) continue;
            const tokens = [];
            if (b.name) tokens.push(String(b.name).toLowerCase().trim());
            if (Array.isArray(b.merchantMatch)) {
                b.merchantMatch.forEach(m => {
                    const tok = String(m || '').toLowerCase().trim();
                    if (tok) tokens.push(tok);
                });
            }
            if (tokens.some(tok => tok && (merchantLower === tok || merchantLower.includes(tok)))) {
                return true;
            }
        }
        return false;
    };

    scannedBillCandidates = [];
    byKey.forEach(rec => {
        if (rec.months.size < 2) return;
        if (isCoveredByExistingBill(rec.merchant.toLowerCase().trim(), rec.catId)) return;
        const avgAmt = rec.amounts.reduce((s, x) => s + x, 0) / rec.amounts.length;
        const isFixed = rec.amounts.every(a => Math.abs(a - avgAmt) < 0.05);
        const avgDay = Math.round(rec.days.reduce((s, d) => s + d, 0) / Math.max(1, rec.days.length));
        const sortedTxns = [...rec.txns].sort((a, b) => String(b.Date || b.Month || '').localeCompare(String(a.Date || a.Month || '')));
        const latestMonth = Array.from(rec.months).sort().pop() || '';
        scannedBillCandidates.push({
            selected: false,
            expanded: false,
            attachBillId: '',
            name: rec.merchant,
            categoryId: rec.catId,
            accountId: rec.accId,
            isTransfer: rec.isTransfer,
            expected: Number(avgAmt.toFixed(2)),
            amtType: isFixed ? 'fixed' : 'variable',
            dueDay: Math.max(1, Math.min(28, avgDay)),
            monthCount: rec.months.size,
            latestMonth,
            txns: sortedTxns
        });
    });

    const modal = document.getElementById('scanBillsModal');
    if (!modal) return;

    if (scannedBillCandidates.length === 0) {
        return alert('No new recurring bills detected (requires an untagged, unmatched merchant + category appearing in at least 2 different months).');
    }

    scannedBillCandidates.sort((a, b) => ciSortStr(a.name, b.name));

    const trfChk = document.getElementById('scanBillsIncludeTransfers');
    if (trfChk) trfChk.checked = scanIncludeTransfers;
    const recSel = document.getElementById('scanBillsRecencySelect');
    if (recSel) recSel.value = String(scanRecencyMonths);
    const fixChk = document.getElementById('scanBillsFixedOnly');
    if (fixChk) fixChk.checked = scanFixedOnly;

    renderScanBillsCandidateList();
    modal.classList.remove('hidden');
    modal.classList.add('flex');
}

function isScanCandidateVisible(c) {
    if (!c) return false;
    if (!scanIncludeTransfers && c.isTransfer) return false;
    if (scanFixedOnly && c.amtType !== 'fixed') return false;
    if (scanRecencyMonths > 0) {
        const anchorMo = appState.selectedMonth || getCurrentYearMonth();
        const cutoffMo = getAdjacentYearMonth(anchorMo, -(scanRecencyMonths - 1));
        if (!c.latestMonth || c.latestMonth < cutoffMo) return false;
    }
    return true;
}

function clearHiddenScanSelections() {
    scannedBillCandidates.forEach(c => {
        if (!isScanCandidateVisible(c)) c.selected = false;
    });
}

function toggleScanIncludeTransfers(checked) {
    scanIncludeTransfers = Boolean(checked);
    clearHiddenScanSelections();
    renderScanBillsCandidateList();
}

function toggleScanRecencyMonths(val) {
    const num = parseInt(val, 10);
    scanRecencyMonths = isNaN(num) ? 3 : num;
    clearHiddenScanSelections();
    renderScanBillsCandidateList();
}

function toggleScanFixedOnly(checked) {
    scanFixedOnly = Boolean(checked);
    clearHiddenScanSelections();
    renderScanBillsCandidateList();
}

function toggleScanCandidatePreview(idx) {
    if (!scannedBillCandidates[idx]) return;
    scannedBillCandidates[idx].expanded = !scannedBillCandidates[idx].expanded;
    renderScanBillsCandidateList();
}

function renderScanBillsCandidateList() {
    const bodyEl = document.getElementById('scanBillsListBody');
    if (!bodyEl) return;
    const prevScrollTop = bodyEl.scrollTop;
    const idx = ensureBillEngineIndex();

    const existingBills = (Array.isArray(db.bills) ? [...db.bills] : [])
        .filter(Boolean)
        .sort((a, b) => ciSortStr(a.name || a.id, b.name || b.id));

    const buildAttachOptions = (selectedBillId) => {
        const opts = [`<option value="" ${!selectedBillId ? 'selected' : ''}>+ New Bill</option>`];
        existingBills.forEach(b => {
            const sel = selectedBillId === b.id ? 'selected' : '';
            opts.push(`<option value="${escapeHtmlAttr(b.id)}" ${sel}>Attach → ${escapeHtmlAttr(b.name || b.id)}</option>`);
        });
        return opts.join('');
    };

    const visibleEntries = scannedBillCandidates
        .map((c, i) => ({ c, i }))
        .filter(({ c }) => isScanCandidateVisible(c));

    if (visibleEntries.length === 0) {
        const hiddenCount = scannedBillCandidates.length;
        bodyEl.innerHTML = `<div class="py-6 px-4 text-center text-slate-400 italic text-xs">No candidates match the current filters (${hiddenCount} older or filtered item${hiddenCount === 1 ? '' : 's'} hidden). Try switching the Recency dropdown to <strong>All History</strong> or unchecking <strong>Fixed Only</strong>.</div>`;
        updateScanBillsCountUI();
        return;
    }

    bodyEl.innerHTML = visibleEntries.map(({ c, i }) => {
        const cat = idx.categoryMap.get(c.categoryId);
        const acc = idx.accountMap.get(c.accountId);
        const trfBadge = c.isTransfer
            ? `<span class="px-1.5 py-0.2 rounded bg-slate-200 text-slate-700 text-[9px] font-bold uppercase">Transfer</span>`
            : '';
        const previewHtml = c.expanded ? `
          <div class="mt-2 ml-6 rounded-lg border border-slate-200 bg-slate-50/90 overflow-hidden">
            <div class="px-2.5 py-1 bg-slate-100 border-b border-slate-200 text-[10px] font-bold text-slate-600 flex items-center justify-between">
              <span>Flagged Ledger Transactions (${c.txns.length})</span>
              <span class="text-slate-400 font-normal">Newest first</span>
            </div>
            <div class="divide-y divide-slate-100 max-h-40 overflow-y-auto">
              ${c.txns.map(t => {
                  const tAcc = idx.accountMap.get(t.Account_ID);
                  return `<div class="px-2.5 py-1.5 flex items-center justify-between gap-2 text-[11px]">
                    <span class="font-mono-num text-slate-500 shrink-0">${escapeHtmlAttr(t.Date || t.Month || '')}</span>
                    <span class="text-slate-600 truncate flex-1">${escapeHtmlAttr(tAcc ? tAcc.Name : (t.Account_ID || ''))} · ${escapeHtmlAttr(t.Merchant || '')}</span>
                    <span class="font-mono-num font-bold text-slate-800 shrink-0">${fmtCurrency(t.Amount)}</span>
                  </div>`;
              }).join('')}
            </div>
          </div>` : '';

        return `
          <div class="px-3.5 py-2.5 bg-white hover:bg-slate-50/70">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div class="flex items-start gap-2.5 min-w-0 flex-1">
                <input id="scanBillChk_${i}" type="checkbox" ${c.selected ? 'checked' : ''} onchange="toggleScannedBillSelection(${i}, this.checked)" class="mt-0.5 accent-indigo-600 cursor-pointer shrink-0" />
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    <label for="scanBillChk_${i}" class="font-bold text-slate-900 truncate cursor-pointer">${escapeHtmlAttr(c.name)}</label>
                    ${trfBadge}
                    <button type="button" onclick="toggleScanCandidatePreview(${i})" class="px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[9px] font-bold transition">${c.expanded ? '▾ Hide' : '▸ Preview'} (${c.txns.length})</button>
                  </div>
                  <div class="text-[10px] text-slate-500 mt-0.5">${escapeHtmlAttr(acc ? acc.Name : c.accountId)} · ${escapeHtmlAttr(cat ? cat.Name : c.categoryId)} · Day ${c.dueDay} · Seen in ${c.monthCount} mos</div>
                </div>
              </div>
              <div class="flex items-center gap-2.5 shrink-0 pl-6 sm:pl-0">
                ${existingBills.length > 0 ? `<select onchange="setScannedBillAttachTarget(${i}, this.value)" class="border border-slate-200 rounded px-2 py-1 text-[11px] bg-white text-slate-700 max-w-[165px]" title="Create a new bill or attach this vendor alias to an existing bill">${buildAttachOptions(c.attachBillId)}</select>` : ''}
                <span class="font-mono-num font-bold text-slate-900 text-right min-w-[76px]">${fmtCurrency(c.expected)} <span class="text-[9px] text-slate-400 font-sans block sm:inline">(${c.amtType})</span></span>
              </div>
            </div>
            ${previewHtml}
          </div>`;
    }).join('');

    bodyEl.scrollTop = prevScrollTop;
    updateScanBillsCountUI();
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
        if (!isScanCandidateVisible(c)) {
            c.selected = false;
            return;
        }
        c.selected = Boolean(flag);
        const chk = document.getElementById(`scanBillChk_${i}`);
        if (chk) chk.checked = Boolean(flag);
    });
    updateScanBillsCountUI();
}

function updateScanBillsCountUI() {
    const countEl = document.getElementById('scanBillsSelectedCount');
    const visible = scannedBillCandidates.filter(isScanCandidateVisible);
    const selectedCount = visible.filter(c => c.selected).length;
    const totalCount = scannedBillCandidates.length;
    if (countEl) {
        const suffix = totalCount > visible.length ? ` (${totalCount} total)` : '';
        countEl.textContent = `${selectedCount} of ${visible.length} shown${suffix}`;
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
    invalidateBillMatchCache();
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


// =========================================================================
// LEDGER BULK ASSIGN TO BILL PAY ASSISTANT (v6.2.4)
// =========================================================================
let bulkAssignBillCtx = null;

function deriveCommonMerchantPrefix(merchants) {
    const clean = Array.from(new Set(
        (merchants || []).map(m => String(m || '').trim()).filter(Boolean)
    ));
    if (clean.length === 0) return '';
    if (clean.length === 1) return clean[0];

    let prefix = clean[0];
    for (let i = 1; i < clean.length; i++) {
        const cur = clean[i];
        const maxLen = Math.min(prefix.length, cur.length);
        let j = 0;
        while (j < maxLen && prefix[j].toLowerCase() === cur[j].toLowerCase()) j++;
        prefix = prefix.slice(0, j);
        if (!prefix) break;
    }
    const trimmed = prefix.replace(/[\s\-_#:\/.,|]+$/g, '').trim();
    if (trimmed.length >= 4) return trimmed;
    return clean.join(', ');
}

function detectCadenceFromMonths(sortedMonths) {
    if (!Array.isArray(sortedMonths) || sortedMonths.length <= 1) {
        return { cadence: 'monthly', dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], label: 'Monthly (default)' };
    }
    const toIndex = (ym) => {
        const [y, m] = String(ym).split('-').map(Number);
        return (y || 0) * 12 + ((m || 1) - 1);
    };
    const indices = sortedMonths.map(toIndex);
    const diffs = [];
    for (let i = 1; i < indices.length; i++) {
        const d = indices[i] - indices[i - 1];
        if (d > 0) diffs.push(d);
    }
    const obsMonthNums = Array.from(new Set(
        sortedMonths.map(ym => parseInt(String(ym).split('-')[1], 10)).filter(n => n >= 1 && n <= 12)
    )).sort((a, b) => a - b);

    if (diffs.length === 0) {
        return { cadence: 'monthly', dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], label: 'Monthly' };
    }
    const avgGap = diffs.reduce((s, x) => s + x, 0) / diffs.length;

    if (avgGap <= 1.8) {
        return { cadence: 'monthly', dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], label: 'Monthly' };
    }
    if (avgGap <= 4.2) {
        let qMonths = obsMonthNums;
        if (obsMonthNums.length < 4 && diffs.every(d => d === 3)) {
            const baseM = obsMonthNums[0];
            qMonths = [0, 1, 2, 3].map(k => ((baseM - 1 + k * 3) % 12) + 1).sort((a, b) => a - b);
        }
        return { cadence: 'quarterly', dueMonths: qMonths, label: `Quarterly (months ${qMonths.join(', ')})` };
    }
    if (avgGap <= 7.5) {
        let sMonths = obsMonthNums;
        if (obsMonthNums.length === 1) {
            const m1 = obsMonthNums[0];
            const m2 = ((m1 - 1 + 6) % 12) + 1;
            sMonths = [m1, m2].sort((a, b) => a - b);
        }
        return { cadence: 'semi_annual', dueMonths: sMonths, label: `Semi-Annual (months ${sMonths.join(', ')})` };
    }
    return { cadence: 'annual', dueMonths: obsMonthNums.length ? obsMonthNums : [1], label: `Annual (month ${obsMonthNums.join(', ')})` };
}

function analyzeSelectedTxnsForBulkBill(selectedTxns) {
    const excludedCount = selectedTxns.filter(t => t.Include !== '1').length;
    const negativeCount = selectedTxns.filter(t => t.Include === '1' && (Number(t.Amount) || 0) <= 0).length;
    const stampedCount = selectedTxns.filter(t => Boolean(t.billId)).length;
    let autoMatchedCount = 0;
    const linkedBillIdSet = new Set();
    selectedTxns.forEach(t => {
        if (t.billId) {
            linkedBillIdSet.add(t.billId);
        } else {
            const bInfo = getLedgerBillBadgeInfo(t);
            if (bInfo && bInfo.bill) {
                autoMatchedCount++;
                linkedBillIdSet.add(bInfo.bill.id);
            }
        }
    });
    const linkedCount = stampedCount + autoMatchedCount;

    let eligible = selectedTxns.filter(t => t.Include === '1' && (Number(t.Amount) || 0) > 0);
    if (eligible.length === 0) eligible = selectedTxns.filter(t => t.Include === '1');
    if (eligible.length === 0) eligible = selectedTxns;

    const byMonth = new Map();
    eligible.forEach(t => {
        const mo = t.Month || (t.Date ? String(t.Date).slice(0, 7) : appState.selectedMonth);
        if (!byMonth.has(mo)) byMonth.set(mo, []);
        byMonth.get(mo).push(t);
    });

    const sortedMonths = Array.from(byMonth.keys()).sort();
    const latestMonth = sortedMonths[sortedMonths.length - 1] || appState.selectedMonth;
    const latestTxns = (byMonth.get(latestMonth) || []).slice().sort((a, b) => String(b.Date || '').localeCompare(String(a.Date || '')));
    const latestPrimary = latestTxns[0] || eligible[0] || selectedTxns[0];

    const latestSum = Number(latestTxns.reduce((s, t) => s + Math.abs(Number(t.Amount) || 0), 0).toFixed(2));
    const latestCount = latestTxns.length;
    let maxMonthDrafts = latestCount;
    byMonth.forEach(arr => { if (arr.length > maxMonthDrafts) maxMonthDrafts = arr.length; });
    const allowMultiple = latestCount >= 2 || maxMonthDrafts >= 2;

    const monthTotals = sortedMonths.map(mo => {
        const arr = byMonth.get(mo) || [];
        return Number(arr.reduce((s, t) => s + Math.abs(Number(t.Amount) || 0), 0).toFixed(2));
    });
    const isFixed = monthTotals.length <= 1 || monthTotals.every(v => Math.abs(v - latestSum) < 0.05);

    const latestDays = latestTxns
        .map(t => t.Date ? parseInt(String(t.Date).split('-')[2], 10) : NaN)
        .filter(d => !isNaN(d) && d >= 1 && d <= 31);
    const dueDay = latestDays.length ? Math.max(...latestDays) : 1;

    const latestMerchants = latestTxns.map(t => t.Merchant).filter(Boolean);
    const suggestedKeyword = deriveCommonMerchantPrefix(latestMerchants) || (latestPrimary && latestPrimary.Merchant) || '';
    const cadenceInfo = detectCadenceFromMonths(sortedMonths);

    const idx = ensureBillEngineIndex();
    const catId = (latestPrimary && latestPrimary.Category_ID) || '';
    const catObj = catId ? idx.categoryMap.get(catId) : null;
    const accId = (latestPrimary && latestPrimary.Account_ID) || '';
    const accObj = accId ? idx.accountMap.get(accId) : null;

    const allUniqueMerchants = new Set(eligible.map(t => String(t.Merchant || '').toLowerCase().trim()).filter(Boolean));
    const suggestedName = (allUniqueMerchants.size > 1 && catObj && catObj.Name)
        ? catObj.Name
        : (suggestedKeyword || (catObj ? catObj.Name : 'Recurring Bill'));

    let matchedExistingBillId = '';
    const existingBills = Array.isArray(db.bills) ? db.bills : [];
    const stampedBill = selectedTxns.find(t => t.billId && idx.billMap.has(t.billId));
    if (stampedBill) {
        matchedExistingBillId = stampedBill.billId;
    } else if (catId) {
        const byCat = existingBills.find(b => b && b.categoryId === catId);
        if (byCat) matchedExistingBillId = byCat.id;
    }

    return {
        selectedIds: selectedTxns.map(t => t.Txn_ID),
        totalCount: selectedTxns.length,
        distinctMonthCount: sortedMonths.length,
        earliestMonth: sortedMonths[0] || latestMonth,
        latestMonth,
        latestCount,
        latestSum,
        allowMultiple,
        amtType: isFixed ? 'fixed' : 'variable',
        dueDay,
        suggestedName,
        suggestedKeyword,
        catId,
        catName: catObj ? catObj.Name : '',
        accId,
        accName: accObj ? accObj.Name : accId,
        cadence: cadenceInfo.cadence,
        dueMonths: cadenceInfo.dueMonths,
        cadenceLabel: cadenceInfo.label,
        excludedCount,
        negativeCount,
        stampedCount,
        autoMatchedCount,
        linkedCount,
        linkedBillIds: Array.from(linkedBillIdSet),
        matchedExistingBillId
    };
}

function populateBulkBillDropdowns() {
    const catSel = document.getElementById('bulkNewBillCat');
    const accSel = document.getElementById('bulkNewBillAccount');
    const attachSel = document.getElementById('bulkAttachBillSelect');
    const idx = ensureBillEngineIndex();

    if (catSel) {
        const opts = [`<option value="">-- Select Category --</option>`];
        const sortedGroups = [...(db.groups || [])]
            .filter(g => getGroupClass(g) !== 'Income' && g.Goal !== 'Yes')
            .sort((a, b) => ciSortStr(a.Name, b.Name));
        sortedGroups.forEach(g => {
            const catsInGrp = (db.group_category || [])
                .filter(gc => gc.Group_ID === g.Group_ID)
                .map(gc => idx.categoryMap.get(gc.Category_ID))
                .filter(Boolean)
                .sort((a, b) => ciSortStr(a.Name, b.Name));
            catsInGrp.forEach(c => {
                opts.push(`<option value="${escapeHtmlAttr(c.Category_ID)}">${escapeHtmlAttr(g.Name)} :: ${escapeHtmlAttr(c.Name)}</option>`);
            });
        });
        catSel.innerHTML = opts.join('');
    }

    if (accSel) {
        const opts = [`<option value="">-- Select Account --</option>`];
        [...(db.accounts || [])]
            .sort((a, b) => ciSortStr(a.Name, b.Name))
            .forEach(a => opts.push(`<option value="${escapeHtmlAttr(a.Account_ID)}">${escapeHtmlAttr(a.Name)} (${escapeHtmlAttr(a.Type || '')})</option>`));
        accSel.innerHTML = opts.join('');
    }

    if (attachSel) {
        const billsArr = Array.isArray(db.bills) ? db.bills : [];
        if (billsArr.length === 0) {
            attachSel.innerHTML = `<option value="">No existing bills configured yet</option>`;
        } else {
            const sorted = [...billsArr].filter(Boolean).sort((a, b) => ciSortStr(a.name || a.id, b.name || b.id));
            attachSel.innerHTML = `<option value="">-- Select Existing Recurring Bill --</option>` + sorted.map(b => {
                const cat = b.categoryId ? idx.categoryMap.get(b.categoryId) : null;
                return `<option value="${escapeHtmlAttr(b.id)}">${escapeHtmlAttr(b.name || b.id)}${cat ? ` (${escapeHtmlAttr(cat.Name)})` : ''} — ${fmtCurrency(b.amount && b.amount.expected)}</option>`;
            }).join('');
        }
    }
}

function toggleBulkBillCadenceMonths() {
    const cad = document.getElementById('bulkNewBillCadence')?.value || 'monthly';
    document.getElementById('bulkNewBillDueMonthsWrap')?.classList.toggle('hidden', cad === 'monthly');
}

function setBulkAssignBillMode(mode) {
    if (!bulkAssignBillCtx) return;
    bulkAssignBillCtx.mode = mode;

    const createPanel = document.getElementById('bulkBillCreatePanel');
    const attachPanel = document.getElementById('bulkBillAttachPanel');
    const unlinkPanel = document.getElementById('bulkBillUnlinkPanel');
    if (createPanel) createPanel.classList.toggle('hidden', mode !== 'create');
    if (attachPanel) attachPanel.classList.toggle('hidden', mode !== 'attach');
    if (unlinkPanel) unlinkPanel.classList.toggle('hidden', mode !== 'unlink');

    const activeCls = 'flex-1 px-2.5 py-1.5 rounded-md text-xs font-bold transition bg-white text-indigo-700 shadow-sm';
    const idleCls = 'flex-1 px-2.5 py-1.5 rounded-md text-xs font-bold transition text-slate-600 hover:text-slate-900';
    const btnCreate = document.getElementById('bulkBillModeCreateBtn');
    const btnAttach = document.getElementById('bulkBillModeAttachBtn');
    const btnUnlink = document.getElementById('bulkBillModeUnlinkBtn');
    if (btnCreate) btnCreate.className = mode === 'create' ? activeCls : idleCls;
    if (btnAttach) btnAttach.className = mode === 'attach' ? activeCls : idleCls;
    if (btnUnlink) btnUnlink.className = mode === 'unlink'
        ? 'flex-1 px-2.5 py-1.5 rounded-md text-xs font-bold transition bg-white text-rose-700 shadow-sm'
        : idleCls;

    const applyBtn = document.getElementById('bulkBillApplyBtn');
    const n = bulkAssignBillCtx.totalCount;
    if (applyBtn) {
        if (mode === 'create') {
            applyBtn.textContent = `✓ Create Bill & Stamp ${n} Row${n === 1 ? '' : 's'}`;
            applyBtn.className = 'px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-bold transition';
        } else if (mode === 'attach') {
            applyBtn.textContent = `✓ Attach & Stamp ${n} Row${n === 1 ? '' : 's'}`;
            applyBtn.className = 'px-4 py-2 bg-sky-600 hover:bg-sky-700 text-white rounded-lg font-bold transition';
        } else {
            applyBtn.textContent = `✕ Unlink Bill Pay from ${n} Row${n === 1 ? '' : 's'}`;
            applyBtn.className = 'px-4 py-2 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold transition';
        }
    }
}

function openBulkAssignBillModal() {
    if (!bulkSelectedIds || bulkSelectedIds.size === 0) return;
    const selectedTxns = (db.transactions || []).filter(t => bulkSelectedIds.has(t.Txn_ID));
    if (selectedTxns.length === 0) return;

    const ctx = analyzeSelectedTxnsForBulkBill(selectedTxns);
    bulkAssignBillCtx = { ...ctx, mode: 'create' };

    populateBulkBillDropdowns();

    const subEl = document.getElementById('bulkBillModalSubtitle');
    if (subEl) {
        const rangeTxt = ctx.earliestMonth === ctx.latestMonth
            ? ctx.latestMonth
            : `${ctx.earliestMonth} → ${ctx.latestMonth} (${ctx.distinctMonthCount} mos)`;
        subEl.textContent = `${ctx.totalCount} transaction${ctx.totalCount === 1 ? '' : 's'} selected across ${rangeTxt} • Latest month: ${ctx.latestMonth} (${ctx.latestCount} draft${ctx.latestCount === 1 ? '' : 's'}, ${fmtCurrency(ctx.latestSum)})`;
    }

    const warnEl = document.getElementById('bulkBillWarningBanner');
    if (warnEl) {
        const warns = [];
        if (ctx.excludedCount > 0) warns.push(`${ctx.excludedCount} ignored (unchecked) row${ctx.excludedCount === 1 ? '' : 's'} excluded from forward target calculation`);
        if (ctx.negativeCount > 0) warns.push(`${ctx.negativeCount} refund/non-positive row${ctx.negativeCount === 1 ? '' : 's'} excluded from forward target calculation`);
        if (warns.length > 0) {
            warnEl.textContent = `⚠ Note: ${warns.join(' • ')}.`;
            warnEl.classList.remove('hidden');
        } else {
            warnEl.classList.add('hidden');
        }
    }

    const hintEl = document.getElementById('bulkBillAutoDetectHint');
    if (hintEl) {
        const multiNote = ctx.allowMultiple ? ` • Multi-Payment enabled (${ctx.latestCount} drafts summed)` : '';
        hintEl.textContent = `Forward defaults pulled from latest month (${ctx.latestMonth}): ${fmtCurrency(ctx.latestSum)}, Day ${ctx.dueDay}, ${ctx.cadenceLabel}${multiNote}. Historical rows will be stamped cleanly without requiring old targets.`;
    }

    document.getElementById('bulkNewBillName').value = ctx.suggestedName;
    setSelectValueSafe('bulkNewBillCat', ctx.catId);
    document.getElementById('bulkNewBillAmt').value = ctx.latestSum > 0 ? ctx.latestSum.toFixed(2) : '';
    setSelectValueSafe('bulkNewBillAmtType', ctx.amtType);
    document.getElementById('bulkNewBillDueDay').value = ctx.dueDay;
    setSelectValueSafe('bulkNewBillPayMethod', 'autopay');
    setSelectValueSafe('bulkNewBillAccount', ctx.accId);
    setSelectValueSafe('bulkNewBillCadence', ctx.cadence);
    document.getElementById('bulkNewBillDueMonths').value = ctx.cadence !== 'monthly' ? ctx.dueMonths.join(', ') : '';
    document.getElementById('bulkNewBillMatch').value = ctx.suggestedKeyword;
    document.getElementById('bulkNewBillAllowMulti').checked = ctx.allowMultiple;
    toggleBulkBillCadenceMonths();

    setSelectValueSafe('bulkAttachBillSelect', ctx.matchedExistingBillId || '');
    const kwChk = document.getElementById('bulkAttachAddKeyword');
    const kwInput = document.getElementById('bulkAttachKeywordInput');
    const fwdChk = document.getElementById('bulkAttachUpdateForward');
    const fwdLabel = document.getElementById('bulkAttachUpdateForwardLabel');
    if (kwChk) kwChk.checked = false;
    if (kwInput) kwInput.value = ctx.suggestedKeyword;
    if (fwdChk) fwdChk.checked = false;
    if (fwdLabel) {
        const multiSuffix = ctx.allowMultiple ? ' + enable Multi-Payment' : '';
        fwdLabel.textContent = `Update forward-looking Expected (${fmtCurrency(ctx.latestSum)}), Due Day (Day ${ctx.dueDay}), and Account (${ctx.accName || 'current'})${multiSuffix} to match ${ctx.latestMonth}`;
    }

    const unlinkSumEl = document.getElementById('bulkUnlinkSummary');
    if (unlinkSumEl) {
        if (ctx.linkedCount > 0) {
            const parts = [];
            if (ctx.stampedCount > 0) parts.push(`${ctx.stampedCount} explicitly stamped`);
            if (ctx.autoMatchedCount > 0) parts.push(`${ctx.autoMatchedCount} auto-matched`);
            unlinkSumEl.textContent = `${ctx.linkedCount} of ${ctx.totalCount} selected transaction${ctx.totalCount === 1 ? '' : 's'} (${parts.join(', ')}) are linked to Bill Pay. Clicking Unlink will clear their stamps AND exclude them from being auto-matched back to those bills.`;
        } else {
            unlinkSumEl.textContent = `None of the ${ctx.totalCount} selected transactions are currently linked or auto-matched to a Recurring Bill.`;
        }
    }

    const hasBills = Array.isArray(db.bills) && db.bills.length > 0;
    const defaultMode = (hasBills && ctx.matchedExistingBillId) ? 'attach' : 'create';
    setBulkAssignBillMode(defaultMode);

    const modal = document.getElementById('bulkAssignBillModal');
    if (modal) {
        modal.classList.remove('hidden');
        modal.classList.add('flex');
    }
}

function closeBulkAssignBillModal() {
    bulkAssignBillCtx = null;
    const modal = document.getElementById('bulkAssignBillModal');
    if (modal) {
        modal.classList.add('hidden');
        modal.classList.remove('flex');
    }
}

function applyBulkAssignBill() {
    if (!bulkAssignBillCtx) return;
    const ctx = bulkAssignBillCtx;
    const mode = ctx.mode;
    const idSet = new Set(ctx.selectedIds);
    if (!Array.isArray(db.bills)) db.bills = [];

    if (mode === 'create') {
        const name = (document.getElementById('bulkNewBillName')?.value || '').trim();
        const categoryId = document.getElementById('bulkNewBillCat')?.value || '';
        const expected = parseFloat(document.getElementById('bulkNewBillAmt')?.value);
        const amtType = document.getElementById('bulkNewBillAmtType')?.value || 'fixed';
        const dueDay = Math.max(1, Math.min(31, parseInt(document.getElementById('bulkNewBillDueDay')?.value, 10) || 1));
        const payMethod = document.getElementById('bulkNewBillPayMethod')?.value || 'autopay';
        const accountId = document.getElementById('bulkNewBillAccount')?.value || '';
        const cadence = document.getElementById('bulkNewBillCadence')?.value || 'monthly';
        const matchRaw = (document.getElementById('bulkNewBillMatch')?.value || '').trim();
        const merchantMatch = matchRaw ? matchRaw.split(',').map(s => s.trim()).filter(Boolean) : [name];
        const allowMultiplePayments = Boolean(document.getElementById('bulkNewBillAllowMulti')?.checked);

        if (!name || !categoryId) return alert('Please enter a Bill Name and select a Category.');
        if (!accountId) return alert('Please select an Expected Account.');
        if (isNaN(expected) || expected < 0) return alert('Please enter a valid Expected Amount ($0 or greater).');

        let dueMonths = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
        if (cadence !== 'monthly') {
            const parsedMonths = (document.getElementById('bulkNewBillDueMonths')?.value || '')
                .split(',').map(s => parseInt(s.trim(), 10)).filter(n => n >= 1 && n <= 12);
            if (parsedMonths.length === 0) return alert('Please enter at least one active due month (1–12) for this non-monthly bill.');
            dueMonths = Array.from(new Set(parsedMonths)).sort((a, b) => a - b);
        }

        const newBill = {
            id: 'bill_' + Date.now().toString(36),
            name,
            isActive: true,
            categoryId,
            merchantMatch,
            paymentRail: { type: 'account', accountId, parentBillId: null, payMethod },
            bundleConfig: null,
            schedule: { cadence, dueDay, dueMonths, graceDays: 4 },
            amount: { expected: Number(expected.toFixed(2)), type: amtType },
            goalGroupId: null,
            allowMultiplePayments,
            notes: `Created via Bulk Assign (${ctx.totalCount} ledger row${ctx.totalCount === 1 ? '' : 's'})`
        };

        pushUndoSnapshot(`Created bill "${name}" & assigned ${ctx.totalCount} txn${ctx.totalCount === 1 ? '' : 's'}`);
        db.bills.push(newBill);
        (db.transactions || []).forEach(t => {
            if (idSet.has(t.Txn_ID)) {
                t.billId = newBill.id;
                t.billPeriod = t.Month || (t.Date ? String(t.Date).slice(0, 7) : appState.selectedMonth);
                removeTxnExcludedBillId(t, newBill.id);
            }
        });
    } else if (mode === 'attach') {
        const targetBillId = document.getElementById('bulkAttachBillSelect')?.value || '';
        if (!targetBillId) return alert('Please select an existing Recurring Bill to attach to.');
        const targetBill = db.bills.find(b => b && b.id === targetBillId);
        if (!targetBill) return alert('Selected Recurring Bill not found.');

        const addKw = Boolean(document.getElementById('bulkAttachAddKeyword')?.checked);
        const kwText = (document.getElementById('bulkAttachKeywordInput')?.value || '').trim();
        const updateForward = Boolean(document.getElementById('bulkAttachUpdateForward')?.checked);

        pushUndoSnapshot(`Assigned ${ctx.totalCount} txn${ctx.totalCount === 1 ? '' : 's'} → bill "${targetBill.name}"`);

        (db.transactions || []).forEach(t => {
            if (idSet.has(t.Txn_ID)) {
                t.billId = targetBill.id;
                t.billPeriod = t.Month || (t.Date ? String(t.Date).slice(0, 7) : appState.selectedMonth);
                removeTxnExcludedBillId(t, targetBill.id);
            }
        });

        // If 2+ transactions in any single month were attached, auto-enable multi-payment for future auto-matching
        if (ctx.allowMultiple) {
            targetBill.allowMultiplePayments = true;
        }

        if (addKw && kwText) {
            if (!Array.isArray(targetBill.merchantMatch)) targetBill.merchantMatch = [];
            const seen = new Set(targetBill.merchantMatch.map(s => String(s || '').toLowerCase().trim()).filter(Boolean));
            kwText.split(',').map(s => s.trim()).filter(Boolean).forEach(kw => {
                if (!seen.has(kw.toLowerCase())) {
                    targetBill.merchantMatch.push(kw);
                    seen.add(kw.toLowerCase());
                }
            });
        }

        if (updateForward) {
            if (!targetBill.amount || typeof targetBill.amount !== 'object') targetBill.amount = { expected: 0, type: 'fixed' };
            if (ctx.latestSum > 0) targetBill.amount.expected = Number(ctx.latestSum.toFixed(2));
            if (!targetBill.schedule || typeof targetBill.schedule !== 'object') {
                targetBill.schedule = { cadence: 'monthly', dueDay: ctx.dueDay, dueMonths: [1,2,3,4,5,6,7,8,9,10,11,12], graceDays: 4 };
            } else {
                targetBill.schedule.dueDay = ctx.dueDay;
            }
            if (ctx.accId && targetBill.paymentRail && targetBill.paymentRail.type !== 'bundled') {
                targetBill.paymentRail.accountId = ctx.accId;
            }
            if (ctx.allowMultiple) {
                targetBill.allowMultiplePayments = true;
            }
        }
    } else if (mode === 'unlink') {
        const unlinkTargets = [];
        const affectedBillIds = new Set();
        (db.transactions || []).forEach(t => {
            if (!idSet.has(t.Txn_ID)) return;
            const bIdsForTxn = new Set();
            if (t.billId) bIdsForTxn.add(t.billId);
            const bInfo = getLedgerBillBadgeInfo(t);
            if (bInfo && bInfo.bill && bInfo.bill.id) bIdsForTxn.add(bInfo.bill.id);
            if (bIdsForTxn.size > 0 || t.billPeriod) {
                unlinkTargets.push({ t, bIds: Array.from(bIdsForTxn) });
                bIdsForTxn.forEach(id => affectedBillIds.add(id));
            }
        });
        if (unlinkTargets.length === 0) {
            closeBulkAssignBillModal();
            return;
        }
        pushUndoSnapshot(`Unlinked Bill Pay from ${unlinkTargets.length} txn${unlinkTargets.length === 1 ? '' : 's'}`);
        unlinkTargets.forEach(({ t, bIds }) => {
            delete t.billId;
            delete t.billPeriod;
            bIds.forEach(bid => addTxnExcludedBillId(t, bid));
        });

        invalidateBillMatchCache();

        // Offer 1-click cleanup if any affected bill now has 0 linked/matched transactions
        const nowOrphanedBills = Array.from(affectedBillIds)
            .map(bid => (db.bills || []).find(b => b && b.id === bid))
            .filter(b => b && getBillLinkedTxnCounts(b).total === 0);

        if (nowOrphanedBills.length > 0) {
            const namesList = nowOrphanedBills.map(b => `"${b.name}"`).join(', ');
            const delOrphans = confirm(
                `Unlinked ${unlinkTargets.length} transaction${unlinkTargets.length === 1 ? '' : 's'}.\n\n` +
                `Recurring bill${nowOrphanedBills.length === 1 ? '' : 's'} ${namesList} now ha${nowOrphanedBills.length === 1 ? 's' : 've'} 0 linked transactions.\n\n` +
                `Would you like to remove ${nowOrphanedBills.length === 1 ? 'this unused bill' : 'these unused bills'}? (Moves to Recently Deleted; Undo supported)`
            );
            if (delOrphans) {
                nowOrphanedBills.forEach(b => {
                    const bIdx = db.bills.findIndex(x => x && x.id === b.id);
                    if (bIdx >= 0) {
                        pushRecentlyDeleted(
                            'bill',
                            b.name || b.id,
                            `Removed after unlinking all transactions • Day ${(b.schedule && b.schedule.dueDay) || 1}`,
                            { bill: b }
                        );
                        db.bills.splice(bIdx, 1);
                    }
                });
            }
        }
    }

    bulkSelectedIds.clear();
    invalidateBillMatchCache();
    saveDataToLocal();
    closeBulkAssignBillModal();
    renderAll();
}
