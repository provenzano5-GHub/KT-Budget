// KTBudget — AI Receipt & Order Matcher (Post-Sync Enrichment & Penny-Balanced Splits)

// --- AI RECEIPT & ORDER MATCHER (FULL-WIDTH RAPID-FIRE REVIEW & AUTO-DESCRIPTORS) ---
let receiptMatchProposals = [];
const RECEIPT_MATCH_PACKET_CAP = 100;

function getVisibleUnsplitLedgerTxns() {
    const visibleSet = new Set(lastVisibleTxnIds || []);
    return db.transactions.filter(t =>
        visibleSet.has(t.Txn_ID) &&
        t.Include === '1' &&
        !t.Split_Group_ID
    );
}

function updateReceiptMatchEligibleSummary() {
    const countEl = document.getElementById('receiptMatchEligibleSummary');
    if (!countEl) return;
    const eligible = getVisibleUnsplitLedgerTxns();
    countEl.textContent = `${eligible.length} visible unsplit transaction${eligible.length === 1 ? '' : 's'} ready to export (all included in JSON file).`;
}

function openReceiptMatchPanel(fromOtherTab = false) {
    if (fromOtherTab) switchTab('ledger');
    const panel = document.getElementById('receiptMatchPanel');
    if (!panel) return;
    panel.classList.remove('hidden');
    updateReceiptMatchEligibleSummary();
    setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
}

function toggleReceiptMatchPanel() {
    const panel = document.getElementById('receiptMatchPanel');
    if (!panel) return;
    const willOpen = panel.classList.contains('hidden');
    panel.classList.toggle('hidden', !willOpen);
    if (willOpen) {
        updateReceiptMatchEligibleSummary();
        setTimeout(() => panel.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
    }
}

function clearReceiptMatchAutoStatus() {
    const statusBox = document.getElementById('receiptMatchAutoStatus');
    if (statusBox) {
        statusBox.classList.add('hidden');
        statusBox.innerHTML = '';
    }
}

function openReceiptMatchGuideModal() {
    const m = document.getElementById('receiptMatchGuideModal');
    if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}

function closeReceiptMatchGuideModal() {
    const m = document.getElementById('receiptMatchGuideModal');
    if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
}

function closeReceiptMatchPanel() {
    const panel = document.getElementById('receiptMatchPanel');
    if (panel) panel.classList.add('hidden');
    clearReceiptMatchAutoStatus();
}

function clearReceiptMatchStaging() {
    receiptMatchProposals = [];
    clearReceiptMatchAutoStatus();
    renderReceiptMatchPreview();
}

function buildReceiptDestOptionsHtml(selectedVal = '') {
    const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    let html = `<option value="" disabled${selectedVal ? '' : ' selected'}>Select Group :: Category...</option>`;
    sortedGroups.forEach(g => {
        const prefix = g.Goal === 'Yes' ? '🎯 GOAL: ' : '';
        const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        if (gcs.length === 0) {
            const val = `${g.Group_ID}|`;
            html += `<option value="${val}"${val === selectedVal ? ' selected' : ''}>[${prefix}${g.Name}] (Direct)</option>`;
        } else {
            const sortedGcs = [...gcs].sort((x, y) => {
                const cx = db.categories.find(c => c.Category_ID === x.Category_ID)?.Name || '';
                const cy = db.categories.find(c => c.Category_ID === y.Category_ID)?.Name || '';
                return cx.toLowerCase().localeCompare(cy.toLowerCase());
            });
            sortedGcs.forEach(gc => {
                const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
                if (c) {
                    const val = `${g.Group_ID}|${c.Category_ID}`;
                    html += `<option value="${val}"${val === selectedVal ? ' selected' : ''}>[${prefix}${g.Name}] ${c.Name}</option>`;
                }
            });
            if (g.Goal === 'Yes') {
                const val = `${g.Group_ID}|`;
                html += `<option value="${val}"${val === selectedVal ? ' selected' : ''}>[${prefix}${g.Name}] (Direct to Goal)</option>`;
            }
        }
    });
    return html;
}

function exportReceiptContextAndCopyPrompt() {
    clearReceiptMatchAutoStatus();
    const eligible = getVisibleUnsplitLedgerTxns();
    if (eligible.length === 0) {
        return alert('No visible unsplit transactions to export. Clear or adjust your Ledger filters so the target transactions (e.g., Amazon, Walmart, Kwik Trip) are visible.');
    }

    const txnsPayload = eligible.map(t => {
        const acc = db.accounts.find(a => a.Account_ID === t.Account_ID);
        const grp = db.groups.find(g => g.Group_ID === t.Group_ID);
        const cat = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
        return {
            Txn_ID: t.Txn_ID,
            Date: t.Date,
            Month: t.Month,
            Amount: Number(Number(t.Amount).toFixed(2)),
            Merchant: t.Merchant,
            Account: acc ? acc.Name : t.Account_ID,
            Current_Group_ID: t.Group_ID || '',
            Current_Category_ID: t.Category_ID || '',
            Current_Label: `${grp ? grp.Name : (t.Group_ID || 'Uncategorized')}::${cat ? cat.Name : 'Direct'}`
        };
    });

    const schemaPayload = [...db.groups]
        .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()))
        .map(g => {
            const isGoal = g.Goal === 'Yes';
            const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
            const cats = gcs.map(gc => db.categories.find(cat => cat.Category_ID === gc.Category_ID))
                .filter(Boolean)
                .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()))
                .map(c => ({ Category_ID: c.Category_ID, Name: c.Name }));
            return {
                Group_ID: g.Group_ID,
                Name: `${isGoal ? '🎯 GOAL: ' : ''}${g.Name}`,
                Impact: g.Impact || 'personal',
                Categories: cats
            };
        });

    const now = new Date();
    const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const filename = `ktbudget_receipt_context_${localDate}.json`;

    const exportObj = {
        app: 'KTBudget Receipt & Order Match Context',
        generated_at: now.toISOString(),
        transaction_count: txnsPayload.length,
        transactions: txnsPayload,
        schema: schemaPayload
    };

    const blob = new Blob([JSON.stringify(exportObj, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.setAttribute('href', url);
    a.setAttribute('download', filename);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);

    const promptText = `=== KTBUDGET RECEIPT & ORDER MATCH INSTRUCTIONS ===
Use the attached JSON file (${filename}) containing candidate KTBudget ledger "transactions" and valid "schema" (Group_ID :: Category_ID) to match against my attached receipt photos or the open Order History page (Amazon, Walmart, Kwik Trip, Menards, etc.).

STRICT MATCHING & PENNY-BALANCE RULES:
1. MATCH BY TOTAL & DATE: Match each receipt or order to its exact Txn_ID in "transactions" using the exact total Amount and Date (allow ±4 days for shipping or bank posting lag). Omit any Txn_ID that has no matching receipt/order.
2. SINGLE CATEGORY VS. MIXED BASKET SPLIT:
   - If all items on a receipt/order belong to ONE category, output a single-category object with Txn_ID, Group_ID, Category_ID, and a concise descriptive Merchant label (e.g., "Amazon (Dog Food)").
   - If a receipt/order spans MULTIPLE categories (e.g., Kwik Trip fuel + snacks, or Amazon household + pet supplies), output a "Splits" array with 2 or more lines.
3. SALES TAX & EXACT CENT BALANCE (CRITICAL):
   - For every split transaction, the sum of all Splits[].Amount MUST equal the transaction's exact Amount to the penny ($0.00 difference).
   - Assign sales tax (or shipping/tips) to the taxable item line(s) — e.g., keep non-taxed fuel exact and fold food tax into the Food/Snacks line — so the sum matches the bank charge exactly.
   - Preserve sign: standard expenses are POSITIVE; refunds/returns are NEGATIVE.

OUTPUT FORMAT:
Return ONLY a valid JSON array (no commentary outside the JSON block). Use either format per matched Txn_ID:
[
  {
    "Txn_ID": "T1042",
    "Group_ID": "G_NEC",
    "Category_ID": "C_GROC",
    "Merchant": "Amazon (Dog Food)"
  },
  {
    "Txn_ID": "T1043",
    "Splits": [
      { "Group_ID": "G_NEC", "Category_ID": "C_FUEL", "Amount": 42.10, "Merchant": "Kwik Trip (Fuel)" },
      { "Group_ID": "G_WANTS", "Category_ID": "C_DIN", "Amount": 8.45, "Merchant": "Kwik Trip (Snacks)" }
    ]
  }
]`;

    navigator.clipboard.writeText(promptText).then(() => {
        alert(`✓ Downloaded ${filename} (${txnsPayload.length} transaction${txnsPayload.length === 1 ? '' : 's'}) & copied instructions to clipboard!\n\nNext:\n1. In Ask Gemini (or Gemini mobile app), tap Add files → attach ${filename} from Downloads (plus any receipt photos).\n2. Paste the instructions from your clipboard and send.\n3. Copy Gemini's JSON response into Step 2 below.`);
    }).catch(() => {
        const inp = document.getElementById('receiptMatchJsonInput');
        if (inp) inp.value = promptText;
        alert(`✓ Downloaded ${filename} (${txnsPayload.length} txns). Clipboard was blocked, so the instructions were placed in the Step 2 text box for manual copy.`);
    });
}

function copyReceiptMatchPacket() {
    const eligible = getVisibleUnsplitLedgerTxns().slice(0, RECEIPT_MATCH_PACKET_CAP);
    if (eligible.length === 0) {
        return alert('No visible unsplit transactions to match. Clear or adjust your Ledger filters so the target transactions (e.g., Amazon, Walmart, Kwik Trip) are visible.');
    }

    const txnLines = eligible.map(t => {
        const acc = db.accounts.find(a => a.Account_ID === t.Account_ID);
        const grp = db.groups.find(g => g.Group_ID === t.Group_ID);
        const cat = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
        return `- Txn_ID: "${t.Txn_ID}" | Date: ${t.Date} | Amount: ${Number(t.Amount).toFixed(2)} | Merchant: "${t.Merchant}" | Account: "${acc ? acc.Name : t.Account_ID}" | Current: ${grp ? grp.Name : t.Group_ID}::${cat ? cat.Name : 'Direct'}`;
    }).join('\n');

    const schemaLines = [...db.groups]
        .sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()))
        .map(g => {
            const isGoal = g.Goal === 'Yes';
            const gHeader = `- Group_ID: "${g.Group_ID}" ("${isGoal ? '🎯 GOAL: ' : ''}${g.Name}", Impact: ${g.Impact || 'personal'})`;
            const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
            if (gcs.length === 0) return `${gHeader}\n  * Category_ID: "" (Direct)`;
            const cRows = gcs.map(gc => {
                const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
                return c ? `  * Category_ID: "${c.Category_ID}" ("${c.Name}")` : '';
            }).filter(Boolean).sort().join('\n');
            return `${gHeader}\n${cRows}`;
        }).join('\n');

    const packet = `=== KTBUDGET RECEIPT & ORDER MATCH PACKET ===
You are matching paper receipt photos or online order history (e.g., Amazon, Walmart, Kwik Trip, Menards) to existing KTBudget ledger transactions below.

STRICT MATCHING & PENNY-BALANCE RULES:
1. MATCH BY TOTAL & DATE: Match each receipt or order to its exact Txn_ID in section [A] using the exact total Amount and Date (allow ±4 days for shipping or bank posting lag). Omit any Txn_ID that has no matching receipt/order.
2. SINGLE CATEGORY VS. MIXED BASKET SPLIT:
   - If all items on a receipt/order belong to ONE category, output a single-category object with Group_ID, Category_ID, and a concise descriptive Merchant label (e.g., "Amazon (Dog Food)").
   - If a receipt/order spans MULTIPLE categories (e.g., Kwik Trip fuel + snacks, or Amazon household + pet supplies), output a "Splits" array with 2 or more lines.
3. SALES TAX & EXACT CENT BALANCE (CRITICAL):
   - For every split transaction, the sum of all Splits[].Amount MUST equal the transaction's exact Amount in [A] to the penny ($0.00 difference).
   - Assign sales tax (or shipping/tips) to the taxable item line(s) — e.g., keep non-taxed fuel exact and fold food tax into the Food/Snacks line — so the sum matches the bank charge exactly.
   - Preserve sign: standard expenses are POSITIVE; refunds/returns are NEGATIVE.

[A] CANDIDATE LEDGER TRANSACTIONS TO MATCH:
${txnLines}

[B] VALID GROUPS & CATEGORIES (Group_ID :: Category_ID):
${schemaLines}

OUTPUT FORMAT:
Return ONLY a valid JSON array (no commentary outside the JSON block). Use either format per matched Txn_ID:
[
  {
    "Txn_ID": "T1042",
    "Group_ID": "G_NEC",
    "Category_ID": "C_GROC",
    "Merchant": "Amazon (Dog Food)"
  },
  {
    "Txn_ID": "T1043",
    "Splits": [
      { "Group_ID": "G_NEC", "Category_ID": "C_FUEL", "Amount": 42.10, "Merchant": "Kwik Trip (Fuel)" },
      { "Group_ID": "G_WANTS", "Category_ID": "C_DIN", "Amount": 8.45, "Merchant": "Kwik Trip (Snacks)" }
    ]
  }
]`;

    navigator.clipboard.writeText(packet).then(() => {
        alert(`✓ Copied Receipt Match Packet (${eligible.length} transaction${eligible.length === 1 ? '' : 's'})!\n\nNext:\n• Paper receipts: Open the Gemini app, attach receipt photos, and paste.\n• Online orders (Amazon/Walmart): Open your Orders page in a browser tab, open Ask Gemini, and paste.`);
    }).catch(() => {
        const inp = document.getElementById('receiptMatchJsonInput');
        if (inp) inp.value = packet;
        alert('Clipboard blocked. The packet has been placed in the text box so you can copy it manually.');
    });
}

async function pasteClipboardIntoReceiptMatchBox() {
    try {
        const text = await navigator.clipboard.readText();
        if (text) document.getElementById('receiptMatchJsonInput').value = text;
    } catch (e) {
        alert('Please tap inside the text box and use Paste (Ctrl+V or long-press Paste).');
    }
}

function previewReceiptMatchJson() {
    const raw = (document.getElementById('receiptMatchJsonInput')?.value || '').trim();
    if (!raw) return alert('Paste the JSON array returned by Gemini first.');

    let cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();
    const firstB = cleaned.indexOf('[');
    const lastB = cleaned.lastIndexOf(']');
    if (firstB === -1 || lastB === -1) {
        return alert('Could not find a valid JSON array [ ... ] in the pasted text.');
    }

    let sliced = cleaned.substring(firstB, lastB + 1);
    sliced = sliced.replace(/\]\s*,?\s*\[/g, ',');
    sliced = sliced.replace(/,\s*([\]\}])/g, '$1');

    let arr;
    try {
        arr = JSON.parse(sliced);
    } catch (err) {
        return alert('Error parsing JSON: ' + err.message);
    }
    if (!Array.isArray(arr) || arr.length === 0) {
        return alert('The JSON array is empty.');
    }
    arr = arr.flat(Infinity).filter(Boolean);

    const seenTxnIds = new Set();
    const autoDescriptorUpdates = [];
    let unchangedSkippedCount = 0;
    const nextProposals = [];

    arr.forEach((item, idx) => {
        const txnId = String(item.Txn_ID || '').trim();
        const origIdx = db.transactions.findIndex(t => t.Txn_ID === txnId);
        const orig = origIdx >= 0 ? db.transactions[origIdx] : null;
        const errors = [];

        if (!txnId || !orig) errors.push('Txn_ID not found in ledger');
        else if (orig.Split_Group_ID) errors.push('Transaction is already split');
        else if (seenTxnIds.has(txnId)) errors.push('Duplicate Txn_ID in JSON');
        if (txnId) seenTxnIds.add(txnId);

        const isSplit = Array.isArray(item.Splits) && item.Splits.length > 0;

        if (!isSplit && orig && errors.length === 0) {
            let gId = String(item.Group_ID || '').trim();
            const cId = String(item.Category_ID || '').trim();
            if (!gId && cId) {
                const gc = db.group_category.find(x => x.Category_ID === cId);
                if (gc) gId = gc.Group_ID;
            }
            const newMerch = String(item.Merchant || orig.Merchant || '').trim();
            const sameGroup = (gId === (orig.Group_ID || ''));
            const sameCat = (cId === (orig.Category_ID || ''));
            const sameMerch = (newMerch.toLowerCase() === String(orig.Merchant || '').trim().toLowerCase());

            if (sameGroup && sameCat) {
                if (!sameMerch && newMerch) {
                    autoDescriptorUpdates.push({ txnIdx: origIdx, newMerchant: newMerch });
                } else {
                    unchangedSkippedCount++;
                }
                return;
            }

            const grpObj = db.groups.find(g => g.Group_ID === gId);
            if (!grpObj) errors.push(`Unknown Group_ID "${gId}"`);

            nextProposals.push({
                pid: `RM_${idx}_${Date.now()}`,
                approved: errors.length === 0,
                Txn_ID: txnId,
                orig,
                isSplit: false,
                singleTarget: {
                    Group_ID: gId,
                    Category_ID: cId,
                    Merchant: newMerch
                },
                splits: [],
                errors
            });
            return;
        }

        if (isSplit) {
            const normalizedSplits = item.Splits.map(s => {
                let gId = String(s.Group_ID || '').trim();
                const cId = String(s.Category_ID || '').trim();
                if (!gId && cId) {
                    const gc = db.group_category.find(x => x.Category_ID === cId);
                    if (gc) gId = gc.Group_ID;
                }
                const amt = parseFloat(s.Amount);
                return {
                    Group_ID: gId,
                    Category_ID: cId,
                    Amount: isNaN(amt) ? 0 : fromCents(toCents(amt)),
                    Merchant: String(s.Merchant || (orig ? orig.Merchant : '')).trim()
                };
            });

            const prop = {
                pid: `RM_${idx}_${Date.now()}`,
                approved: true,
                Txn_ID: txnId,
                orig,
                isSplit: true,
                singleTarget: null,
                splits: normalizedSplits,
                errors
            };
            revalidateReceiptProposal(prop);
            prop.approved = prop.errors.length === 0;
            nextProposals.push(prop);
            return;
        }

        // Error-only single item
        nextProposals.push({
            pid: `RM_${idx}_${Date.now()}`,
            approved: false,
            Txn_ID: txnId,
            orig,
            isSplit: false,
            singleTarget: {
                Group_ID: String(item.Group_ID || '').trim(),
                Category_ID: String(item.Category_ID || '').trim(),
                Merchant: String(item.Merchant || '').trim()
            },
            splits: [],
            errors
        });
    });

    // Auto-apply improved merchant descriptors on same-category matches immediately (with Universal Undo)
    if (autoDescriptorUpdates.length > 0) {
        pushUndoSnapshot(`Improved ${autoDescriptorUpdates.length} merchant label${autoDescriptorUpdates.length === 1 ? '' : 's'} with product descriptors`);
        autoDescriptorUpdates.forEach(u => {
            if (db.transactions[u.txnIdx]) db.transactions[u.txnIdx].Merchant = u.newMerchant;
        });
        saveDataToLocal();
        renderAll();
    }

    receiptMatchProposals = nextProposals;
    document.getElementById('receiptMatchJsonInput').value = '';

    const statusBox = document.getElementById('receiptMatchAutoStatus');
    if (statusBox) {
        const parts = [];
        if (autoDescriptorUpdates.length > 0) {
            parts.push(`✓ <strong>${autoDescriptorUpdates.length} merchant label${autoDescriptorUpdates.length === 1 ? '' : 's'}</strong> automatically updated with product descriptors (same category — click <strong>↩ Undo</strong> if needed).`);
        }
        if (unchangedSkippedCount > 0) {
            parts.push(`${unchangedSkippedCount} unchanged row${unchangedSkippedCount === 1 ? '' : 's'} auto-removed.`);
        }
        if (nextProposals.length === 0 && parts.length > 0) {
            parts.push(`No category changes or splits remaining to review.`);
        }
        if (parts.length > 0) {
            statusBox.innerHTML = `<div class="flex items-start justify-between gap-2"><div>${parts.join(' &nbsp;•&nbsp; ')}</div><button type="button" onclick="clearReceiptMatchAutoStatus()" class="text-emerald-800 hover:text-emerald-950 font-bold text-base leading-none shrink-0" title="Dismiss">&times;</button></div>`;
            statusBox.classList.remove('hidden');
        } else {
            clearReceiptMatchAutoStatus();
        }
    }

    renderReceiptMatchPreview();
}

function revalidateReceiptProposal(p) {
    const errs = [];
    if (!p.Txn_ID || !p.orig) errs.push('Txn_ID not found');
    else if (p.orig.Split_Group_ID) errs.push('Already split');

    if (p.isSplit) {
        if (!Array.isArray(p.splits) || p.splits.length < 2) errs.push('Needs ≥ 2 split lines');
        let sumCents = 0;
        (p.splits || []).forEach((s, si) => {
            const cents = toCents(s.Amount);
            sumCents += cents;
            if (!db.groups.some(g => g.Group_ID === s.Group_ID)) errs.push(`Line ${si + 1}: pick Group`);
            if (cents === 0) errs.push(`Line ${si + 1}: $0 amount`);
        });
        if (p.orig) {
            const origCents = toCents(p.orig.Amount);
            if (sumCents !== origCents) {
                errs.push(`Off by ${fmtCurrency(fromCents(origCents - sumCents), true)}`);
            }
        }
    } else if (p.singleTarget) {
        if (!db.groups.some(g => g.Group_ID === p.singleTarget.Group_ID)) errs.push('Select valid Group :: Category');
    }
    p.errors = errs;
}

function toggleReceiptProposalApprove(pid, checked) {
    const p = receiptMatchProposals.find(x => x.pid === pid);
    if (!p) return;
    p.approved = Boolean(checked);
    updateReceiptApplyButton();
}

function updateReceiptSingleField(pid, field, value) {
    const p = receiptMatchProposals.find(x => x.pid === pid);
    if (!p || !p.singleTarget) return;
    if (field === 'Merchant') p.singleTarget.Merchant = value;
    else if (field === 'Dest') {
        const [gId, cId] = String(value || '').split('|');
        p.singleTarget.Group_ID = gId || '';
        p.singleTarget.Category_ID = cId || '';
    }
    revalidateReceiptProposal(p);
    updateReceiptApplyButton();
}

function updateReceiptSplitLine(pid, lineIdx, field, value) {
    const p = receiptMatchProposals.find(x => x.pid === pid);
    if (!p || !p.splits || !p.splits[lineIdx]) return;
    const line = p.splits[lineIdx];
    if (field === 'Merchant') line.Merchant = value;
    else if (field === 'Dest') {
        const [gId, cId] = String(value || '').split('|');
        line.Group_ID = gId || '';
        line.Category_ID = cId || '';
    } else if (field === 'Amount') {
        const num = parseFloat(value);
        line.Amount = isNaN(num) ? 0 : fromCents(toCents(num));
    }
    revalidateReceiptProposal(p);
    const badgeEl = document.getElementById(`rmSplitBal_${pid}`);
    if (badgeEl && p.orig) {
        const sumCents = p.splits.reduce((s, l) => s + toCents(l.Amount), 0);
        const diffCents = toCents(p.orig.Amount) - sumCents;
        if (diffCents === 0 && p.errors.length === 0) {
            badgeEl.textContent = '✓ Balanced ($0.00)';
            badgeEl.className = 'px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-[10px] font-mono-num';
        } else {
            badgeEl.textContent = diffCents !== 0 ? `⚠ Off by ${fmtCurrency(fromCents(diffCents), true)}` : `⚠ ${p.errors[0]}`;
            badgeEl.className = 'px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300 font-bold text-[10px] font-mono-num';
        }
    }
    updateReceiptApplyButton();
}

function addReceiptSplitLine(pid) {
    const p = receiptMatchProposals.find(x => x.pid === pid);
    if (!p || !p.isSplit) return;
    const sumCents = p.splits.reduce((s, l) => s + toCents(l.Amount), 0);
    const rem = p.orig ? fromCents(toCents(p.orig.Amount) - sumCents) : 0;
    const lastGrp = p.splits.length ? p.splits[p.splits.length - 1].Group_ID : (p.orig ? p.orig.Group_ID : '');
    p.splits.push({
        Group_ID: lastGrp,
        Category_ID: '',
        Amount: rem,
        Merchant: p.orig ? p.orig.Merchant : ''
    });
    revalidateReceiptProposal(p);
    renderReceiptMatchPreview();
}

function removeReceiptSplitLine(pid, lineIdx) {
    const p = receiptMatchProposals.find(x => x.pid === pid);
    if (!p || !p.isSplit || p.splits.length <= 2) return;
    p.splits.splice(lineIdx, 1);
    revalidateReceiptProposal(p);
    renderReceiptMatchPreview();
}

function removeReceiptMatchProposal(pid) {
    receiptMatchProposals = receiptMatchProposals.filter(p => p.pid !== pid);
    renderReceiptMatchPreview();
}

function updateReceiptApplyButton() {
    const applyBtn = document.getElementById('applyReceiptMatchesBtn');
    const summaryEl = document.getElementById('receiptMatchPreviewSummary');
    const approvedValid = receiptMatchProposals.filter(p => p.approved && p.errors.length === 0).length;
    const errCount = receiptMatchProposals.filter(p => p.errors.length > 0).length;
    if (summaryEl) {
        summaryEl.textContent = `${receiptMatchProposals.length} staged · ${approvedValid} approved & ready${errCount > 0 ? ` · ${errCount} need attention` : ''}`;
    }
    if (applyBtn) {
        applyBtn.disabled = approvedValid === 0;
        applyBtn.textContent = `✓ Apply Approved Matches (${approvedValid})`;
    }
}

function renderReceiptMatchPreview() {
    const wrap = document.getElementById('receiptMatchPreviewWrap');
    const tbody = document.getElementById('receiptMatchPreviewBody');
    if (!wrap || !tbody) return;

    if (receiptMatchProposals.length === 0) {
        wrap.classList.add('hidden');
        updateReceiptApplyButton();
        return;
    }

    wrap.classList.remove('hidden');
    const labelFor = (gId, cId) => {
        const g = db.groups.find(x => x.Group_ID === gId);
        const c = cId ? db.categories.find(x => x.Category_ID === cId) : null;
        return `${g ? g.Name : (gId || 'Uncategorized')} :: ${c ? c.Name : 'Direct'}`;
    };

    let rowsHtml = '';
    receiptMatchProposals.forEach(p => {
        revalidateReceiptProposal(p);
        const hasErr = p.errors.length > 0;
        const origDesc = p.orig
            ? `${p.orig.Date} · ${fmtCurrency(p.orig.Amount)} · ${labelFor(p.orig.Group_ID, p.orig.Category_ID)}`
            : 'Txn_ID not found';

        if (!p.isSplit) {
            const destVal = p.singleTarget && p.singleTarget.Group_ID ? `${p.singleTarget.Group_ID}|${p.singleTarget.Category_ID || ''}` : '';
            const destOpts = buildReceiptDestOptionsHtml(destVal);
            rowsHtml += `
              <tr class="${hasErr ? 'bg-rose-50/60' : 'hover:bg-slate-50'}">
                <td class="py-2.5 pl-3 pr-2 text-center align-middle">
                  <input type="checkbox" ${p.approved ? 'checked' : ''} onchange="toggleReceiptProposalApprove('${p.pid}', this.checked)" class="cursor-pointer accent-emerald-600" title="Approve this update" />
                </td>
                <td class="py-2.5 px-2 align-middle">
                  <div class="font-bold text-slate-800">${escapeHtmlAttr(p.orig ? p.orig.Merchant : p.Txn_ID)}</div>
                  <div class="text-[10px] font-mono-num text-slate-500">${escapeHtmlAttr(origDesc)}</div>
                </td>
                <td class="py-2.5 px-2 align-middle">
                  <input type="text" value="${escapeHtmlAttr(p.singleTarget ? p.singleTarget.Merchant : '')}" oninput="updateReceiptSingleField('${p.pid}', 'Merchant', this.value)" class="w-full border border-slate-300 rounded px-2 py-1 text-xs bg-white" />
                </td>
                <td class="py-2.5 px-2 align-middle">
                  <select onchange="updateReceiptSingleField('${p.pid}', 'Dest', this.value)" class="w-full border rounded px-2 py-1 text-[11px] ${destVal ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}">${destOpts}</select>
                </td>
                <td class="py-2.5 px-2 text-right font-mono-num font-bold text-slate-900 align-middle whitespace-nowrap">
                  ${p.orig ? fmtCurrency(p.orig.Amount) : '—'}
                  ${hasErr ? `<span class="block text-[9px] text-rose-700 font-sans">⚠ ${escapeHtmlAttr(p.errors[0])}</span>` : ''}
                </td>
                <td class="py-2.5 px-2 text-center align-middle">
                  <button type="button" onclick="removeReceiptMatchProposal('${p.pid}')" class="text-slate-400 hover:text-rose-600 font-bold text-base leading-none" title="Remove">&times;</button>
                </td>
              </tr>`;
        } else {
            // Shaded "As-Is" parent row directly above the editable Split Suggestion lines
            const sumCents = p.splits.reduce((s, l) => s + toCents(l.Amount), 0);
            const diffCents = p.orig ? (toCents(p.orig.Amount) - sumCents) : 0;
            const balBadge = (diffCents === 0 && !hasErr)
                ? `<span id="rmSplitBal_${p.pid}" class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-200 font-bold text-[10px] font-mono-num">✓ Balanced ($0.00)</span>`
                : `<span id="rmSplitBal_${p.pid}" class="px-2 py-0.5 rounded bg-rose-100 text-rose-800 border border-rose-300 font-bold text-[10px] font-mono-num">⚠ ${diffCents !== 0 ? `Off by ${fmtCurrency(fromCents(diffCents), true)}` : escapeHtmlAttr(p.errors[0])}</span>`;

            rowsHtml += `
              <tr class="bg-indigo-50/70 border-t-2 border-indigo-200">
                <td class="py-2.5 pl-3 pr-2 text-center align-middle">
                  <input type="checkbox" ${p.approved ? 'checked' : ''} onchange="toggleReceiptProposalApprove('${p.pid}', this.checked)" class="cursor-pointer accent-indigo-600" title="Approve this split (uncheck to keep As-Is)" />
                </td>
                <td colspan="3" class="py-2.5 px-2 align-middle">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="px-1.5 py-0.5 rounded bg-slate-800 text-white text-[9px] font-extrabold uppercase tracking-wider">As-Is DB Row</span>
                    <span class="font-bold text-slate-900">${escapeHtmlAttr(p.orig ? p.orig.Merchant : p.Txn_ID)}</span>
                    <span class="text-[11px] font-mono-num text-slate-600">${escapeHtmlAttr(origDesc)}</span>
                    ${balBadge}
                    <button type="button" onclick="addReceiptSplitLine('${p.pid}')" class="px-2 py-0.5 rounded bg-white hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[10px] font-bold transition">+ Add Line</button>
                  </div>
                </td>
                <td class="py-2.5 px-2 text-right font-mono-num font-extrabold text-indigo-950 align-middle whitespace-nowrap">${p.orig ? fmtCurrency(p.orig.Amount) : '—'}</td>
                <td class="py-2.5 px-2 text-center align-middle">
                  <button type="button" onclick="removeReceiptMatchProposal('${p.pid}')" class="text-slate-400 hover:text-rose-600 font-bold text-base leading-none" title="Remove split">&times;</button>
                </td>
              </tr>`;

            p.splits.forEach((s, si) => {
                const destVal = s.Group_ID ? `${s.Group_ID}|${s.Category_ID || ''}` : '';
                const destOpts = buildReceiptDestOptionsHtml(destVal);
                rowsHtml += `
                  <tr class="bg-white hover:bg-indigo-50/30">
                    <td class="py-2 pl-3 pr-2 text-center text-indigo-400 font-bold text-xs">✂</td>
                    <td class="py-2 px-2 text-[11px] text-indigo-800 font-semibold pl-4">↳ Split Line ${si + 1}</td>
                    <td class="py-2 px-2">
                      <input type="text" value="${escapeHtmlAttr(s.Merchant)}" oninput="updateReceiptSplitLine('${p.pid}', ${si}, 'Merchant', this.value)" class="w-full border border-slate-300 rounded px-2 py-1 text-xs bg-white" />
                    </td>
                    <td class="py-2 px-2">
                      <select onchange="updateReceiptSplitLine('${p.pid}', ${si}, 'Dest', this.value)" class="w-full border rounded px-2 py-1 text-[11px] ${destVal ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}">${destOpts}</select>
                    </td>
                    <td class="py-2 px-2 text-right">
                      <input type="number" step="0.01" value="${Number(s.Amount).toFixed(2)}" oninput="updateReceiptSplitLine('${p.pid}', ${si}, 'Amount', this.value)" class="w-24 text-right font-mono-num font-bold border border-slate-300 rounded px-2 py-1 text-xs bg-white" />
                    </td>
                    <td class="py-2 px-2 text-center">
                      ${p.splits.length > 2 ? `<button type="button" onclick="removeReceiptSplitLine('${p.pid}', ${si})" class="text-slate-400 hover:text-rose-600 font-bold text-sm leading-none" title="Remove line">&times;</button>` : ''}
                    </td>
                  </tr>`;
            });
        }
    });

    tbody.innerHTML = rowsHtml;
    updateReceiptApplyButton();
}

function applyReceiptMatches() {
    receiptMatchProposals.forEach(revalidateReceiptProposal);
    const valid = receiptMatchProposals.filter(p => p.approved && p.errors.length === 0 && p.orig);
    if (valid.length === 0) return;

    pushUndoSnapshot(`Applied ${valid.length} AI receipt/order match${valid.length === 1 ? '' : 'es'}`);
    if (!Array.isArray(db.split_groups)) db.split_groups = [];

    let recatCount = 0;
    let splitCount = 0;

    valid.forEach(p => {
        const idx = db.transactions.findIndex(t => t.Txn_ID === p.Txn_ID);
        if (idx < 0) return;
        const base = db.transactions[idx];

        if (!p.isSplit && p.singleTarget) {
            base.Group_ID = p.singleTarget.Group_ID;
            base.Category_ID = p.singleTarget.Category_ID || '';
            if (p.singleTarget.Merchant) base.Merchant = p.singleTarget.Merchant;
            recatCount++;
        } else if (p.isSplit && p.splits.length >= 2) {
            const sgId = 'SG_' + Math.random().toString(36).substr(2, 7).toUpperCase();
            db.split_groups.push({
                Split_Group_ID: sgId,
                Original_Total: fromCents(toCents(base.Amount)),
                Date: base.Date || '',
                Account_ID: base.Account_ID || '',
                Merchant: base.Merchant || ''
            });
            const baseIdClean = String(base.Txn_ID || ('T' + Math.floor(Math.random() * 10000))).replace(/(?:-[A-Z])+$/, '');
            const newRows = p.splits.map((s, i) => {
                const suffix = String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
                return {
                    ...base,
                    Txn_ID: `${baseIdClean}-${suffix}`,
                    Amount: s.Amount,
                    Group_ID: s.Group_ID,
                    Category_ID: s.Category_ID || '',
                    Merchant: s.Merchant || base.Merchant,
                    Include: base.Include || '1',
                    Split_Group_ID: sgId
                };
            });
            db.transactions.splice(idx, 1, ...newRows);
            splitCount++;
        }
    });

    receiptMatchProposals = [];
    clearReceiptMatchAutoStatus();
    bulkSelectedIds.clear();
    saveDataToLocal();
    renderReceiptMatchPreview();
    renderAll();
    alert(`✓ Applied ${valid.length} match${valid.length === 1 ? '' : 'es'} (${recatCount} recategorized, ${splitCount} split). Click ↩ Undo anytime to revert.`);
}
