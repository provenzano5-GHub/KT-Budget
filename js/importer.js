// KTBudget — Weekly AI Sync, JSON Staging, Bank CSV Importer & Guides

function setupDragAndDrop() {
    const dropZone = document.getElementById('dropZone');
    if (!dropZone) return;
    dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
    dropZone.addEventListener('dragleave', (e) => { e.preventDefault(); dropZone.classList.remove('drag-over'); });
    dropZone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropZone.classList.remove('drag-over');
        if(e.dataTransfer.files && e.dataTransfer.files[0]) processBankCsv(e.dataTransfer.files[0]);
    });
}

function handleBankCsvUpload(event) {
    if(event.target.files && event.target.files[0]) processBankCsv(event.target.files[0]);
}

function parseCsvLine(line) {
    let result = []; let current = ''; let inQuotes = false;
    for(let i=0; i<line.length; i++){
        const char = line[i];
        if (char === '"') inQuotes = !inQuotes;
        else if (char === ',' && !inQuotes) { result.push(current.trim()); current = ''; }
        else current += char;
    }
    result.push(current.trim());
    return result;
}

function copyWeeklyAiSyncPacket() {
    const acctLines = db.accounts.map(a => `- Account_ID: "${a.Account_ID}" | Name: "${a.Name}" | Type: "${a.Type}"`).join('\n');

    const cutoffLines = db.accounts.map(a => {
        const acctTxns = db.transactions
            .filter(t => t.Account_ID === a.Account_ID)
            .sort((x, y) => (y.Date || '').localeCompare(x.Date || ''))
            .slice(0, 5);
        if (acctTxns.length === 0) return `- Account "${a.Account_ID}" (${a.Name}): (No prior transactions recorded)`;
        const rows = acctTxns.map(t => `  * ${t.Date} | $${Number(t.Amount).toFixed(2)} | ${t.Merchant} (ID: ${t.Txn_ID})`).join('\n');
        return `- Account "${a.Account_ID}" (${a.Name}):\n${rows}`;
    }).join('\n');

    const schemaLines = db.groups.map(g => {
        const isGoal = g.Goal === 'Yes';
        const gHeader = `- Group_ID: "${g.Group_ID}" ("${isGoal ? '🎯 GOAL: ' : ''}${g.Name}", Impact: ${g.Impact || 'personal'}, Goal: ${g.Goal || 'No'})`;
        const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        if (gcs.length === 0) {
            return `${gHeader}\n  * Category_ID: "" (Direct to ${isGoal ? 'Goal' : 'Group'} - 0 sub-categories)`;
        }
        const cRows = gcs.map(gc => {
            const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
            return c ? `  * Category_ID: "${c.Category_ID}" ("${c.Name}")` : '';
        }).filter(Boolean).join('\n');
        return `${gHeader}\n${cRows}`;
    }).join('\n');

    const merchLines = getEffectiveMerchantRules().slice(-50).reverse().map(r =>
        `- "${r.Merchant}" -> Group_ID: "${r.Group_ID || ''}", Category_ID: "${r.Category_ID || ''}", Account_ID: "${r.Account_ID || ''}"`
    );
  
    const packet = `=== KTBUDGET WEEKLY SYNC PACKET ===
You are extracting recent financial activity from the open browser tab(s), pasted text, or mobile screenshots for KTBudget 4.0.

STRICT EXTRACTION & DEDUPLICATION RULES:
1. IGNORE PENDING ITEMS: Strictly skip any transaction labeled "Pending", "Processing", or "Authorized" that lacks a finalized posted date.
2. IDENTIFY THE ACCOUNT: Match each shared tab/screenshot to the closest Account_ID in section [A].
3. STOP AT CUTOFF ANCHORS: For each account, compare the transactions against the "Last 5 Recorded Transactions" in section [B]. Extract ONLY transactions that occurred AFTER (or are missing from) those cutoff anchors.
4. SIGN & REFUND RULES (DO NOT TREAT REFUNDS AS INCOME):
   - Standard Expenses (Outflows): Output as POSITIVE numbers (e.g., 45.20).
   - Refunds, Returns & Friends/Family Reimbursements: Do NOT categorize retail returns (Amazon, Walmart, Menards, etc.) or peer reimbursements as Income. Output them as NEGATIVE numbers (e.g., -34.99) assigned to the SAME expense Group_ID and Category_ID as the original purchase so they offset category spending.
   - True Income (Deposits/Inflows): Output as POSITIVE numbers (e.g., 2500.00) assigned to an Income Group_ID. Keep Amount strictly equal to the actual NET bank deposit shown on the bank screen so balances and cutoff anchors stay exact. Only assign genuine income (W2 paycheck, salon business revenue, Social Security, pension, retirement distributions) to an Income Group_ID. If a paystub or retirement statement also shows tax withheld at the custodian, you may optionally include "Tax_Withheld": 625.00 (otherwise omit it).
   - Transfers: Credit card payments and transfers between tracked accounts must use a Transfer Group_ID/Category_ID.
5. GOAL VS. STANDARD GROUP AMBIGUITY: Goals are special Groups (Goal: Yes). Because general retailers (e.g., Menards, Target, Amazon) could be either a normal household expense or a Goal project, default ambiguous merchants to their standard Group_ID and Category_ID from section [D]. Only assign directly to a Goal Group when the merchant or memo is unmistakably for that Goal.
6. BIG-BOX RETAILERS & ATTACHED ITEM-DETAIL FILES (AMAZON, WALMART, TARGET, ETC.):
   - Check ALL Attached Files in This Session: Before categorizing any transaction from a big-box or multi-category retailer (e.g., Amazon, Walmart, Target, Costco, or similar), review EVERY item-detail, order-history, or receipt file currently loaded in this conversation—including files uploaded in earlier turns as well as any files newly attached in this turn.
   - Match & Categorize in Step 1: Match scraped card/bank transactions to those item-level files by merchant, total amount, and date (allowing a ±4-day posting window). Use the purchased item descriptions to assign the most accurate Group_ID and Category_ID (and add a concise item descriptor to Merchant, e.g., "Amazon (Dog Food)").
   - Multi-Pass Scope Control: Only extract and output transactions from the CURRENT account/screen/paste provided in this turn—do not re-output transactions already processed in earlier turns of this chat, even while referencing earlier uploaded item-detail files to enrich the current batch.

[A] TRACKED ACCOUNTS:
${acctLines}

[B] CUTOFF ANCHORS (LAST 5 RECORDED TRANSACTIONS PER ACCOUNT):
${cutoffLines}

[C] VALID GROUPS, GOAL GROUPS & CATEGORIES (Group_ID :: Category_ID):
${schemaLines}

[D] KNOWN MERCHANT MAPPINGS (RECENT HISTORY):
${merchLines.join('\n') || '(No merchant history yet)'}

OUTPUT FORMAT:
Return ONLY a valid JSON array (no markdown commentary outside the JSON block) matching this exact structure:
[
  {
    "Date": "YYYY-MM-DD",
    "Month": "YYYY-MM",
    "Account_ID": "Chase",
    "Merchant": "Cleaned Merchant Name",
    "Amount": 42.50,
    "Group_ID": "G_NEC",
    "Category_ID": "C_GROC"
  }
]`;

    navigator.clipboard.writeText(packet).then(() => {
        alert('✓ Weekly AI Sync Packet copied to clipboard!\n\nNext:\n• On Desktop: Open "Ask Gemini" on your bank tab(s) and paste.\n• On Phone: Open the Gemini app, attach your bank activity screenshot(s), and paste.');
    }).catch(() => {
        document.getElementById('aiStageJsonInput').value = packet;
        alert('Clipboard permission blocked by browser. The Sync Packet has been placed in the text box so you can copy it manually.');
    });
}

async function pasteClipboardIntoStageBox() {
    try {
        const text = await navigator.clipboard.readText();
        if (text) document.getElementById('aiStageJsonInput').value = text;
    } catch (e) {
        alert('Please tap inside the text box and use Paste (Ctrl+V or long-press Paste on mobile).');
    }
}

function stageAiJsonOutput() {
    const raw = document.getElementById('aiStageJsonInput').value.trim();
    if (!raw) return alert('Paste the JSON array output from Gemini into the box first.');

    let cleaned = raw.replace(/```json/gi, '').replace(/```/g, '').trim();

    const firstBracket = cleaned.indexOf('[');
    const lastBracket = cleaned.lastIndexOf(']');
    if (firstBracket === -1 || lastBracket === -1) {
        return alert('Could not find a valid JSON array [ ... ] in the pasted text.');
    }

    let sliced = cleaned.substring(firstBracket, lastBracket + 1);
    sliced = sliced.replace(/\]\s*,?\s*\[/g, ',');
    sliced = sliced.replace(/\[\s*,/g, '[').replace(/,\s*\]/g, ']').replace(/,\s*,/g, ',');

    let arr = [];
    try {
        arr = JSON.parse(sliced);
    } catch (primaryErr) {
        try {
            const objMatches = cleaned.match(/\{[\s\S]*?\}/g);
            if (objMatches && objMatches.length > 0) {
                arr = objMatches.map(m => JSON.parse(m));
            } else {
                throw primaryErr;
            }
        } catch (fallbackErr) {
            return alert('Error parsing JSON output: ' + primaryErr.message);
        }
    }

    if (!Array.isArray(arr) || arr.length === 0) return alert('The JSON array is empty.');

    arr = arr.flat(Infinity).filter(Boolean);

    let added = 0;
    arr.forEach(item => {
        const dateStr = (item.Date || `${appState.selectedMonth}-01`).trim();
        const monthStr = (item.Month || dateStr.substring(0, 7) || appState.selectedMonth).trim();
        const merch = (item.Merchant || 'New Item').trim();
        const amt = parseFloat(item.Amount);
        if (isNaN(amt)) return;

        let accId = item.Account_ID || '';
        let grpId = item.Group_ID || '';
        let catId = item.Category_ID || '';

        if (!grpId && catId) {
            const gc = db.group_category.find(x => x.Category_ID === catId);
            if (gc) grpId = gc.Group_ID;
        }
        if (!grpId && merch) {
            const hist = getEffectiveMerchantRules().find(t => t.Merchant.toLowerCase() === merch.toLowerCase());
            if (hist) {
                if (!accId) accId = hist.Account_ID;
                grpId = hist.Group_ID || '';
                catId = hist.Category_ID || '';
            }
        }

        const destVal = grpId ? `${grpId}|${catId || ''}` : '';
        const twRaw = parseFloat(item.Tax_Withheld);
        const taxWithheld = (!isNaN(twRaw) && twRaw > 0) ? Number(twRaw.toFixed(2)) : 0;
        pendingImports.push({
            id: 'P_' + Math.random().toString(36).substr(2, 9),
            Date: dateStr,
            Month: monthStr,
            Merchant: merch,
            Amount: amt,
            Tax_Withheld: taxWithheld,
            Account_ID: accId,
            Dest_Val: destVal
        });
        added++;
    });

    if (added > 0) {
        document.getElementById('aiStageJsonInput').value = '';
        document.getElementById('importRapidFireUI').classList.remove('hidden');
        renderPendingImports();
    } else {
        alert('No valid transaction rows found in the JSON array.');
    }
}

function clearPendingImports() {
    if (confirm('Clear all staged items from the review table?')) {
        pendingImports = [];
        renderPendingImports();
        document.getElementById('importRapidFireUI').classList.add('hidden');
    }
}

function processBankCsv(file) {
    const reader = new FileReader();
    reader.onload = function(e) {
        const text = e.target.result;
        const lines = text.trim().split(/\r?\n/);
        
        let headerIdx = -1;
        let headers = [];
        for(let i=0; i<Math.min(10, lines.length); i++){
            const cols = parseCsvLine(lines[i]);
            if(cols.some(c => c.toLowerCase().includes('amount'))) {
                headerIdx = i;
                headers = cols.map(c => c.toLowerCase());
                break;
            }
        }
        if(headerIdx === -1) return alert("Could not auto-detect an 'Amount' column in this file. Please ensure it is a valid bank CSV.");

        const dateIdx = headers.findIndex(h => h.includes('date'));
        const descIdx = headers.findIndex(h => h.includes('description') || h.includes('payee') || h.includes('name') || h.includes('merchant'));
        const amtIdx = headers.findIndex(h => h === 'amount' || h.includes('amount'));
        const taxIdx = headers.findIndex(h => h.includes('tax_withheld') || h.includes('tax withheld') || h.includes('withheld'));

        if(dateIdx===-1 || descIdx===-1 || amtIdx===-1) return alert("Missing required columns. The CSV must contain a Date, a Description/Merchant, and an Amount.");

        let addedCount = 0;
        for(let i = headerIdx + 1; i < lines.length; i++) {
            if(!lines[i].trim()) continue;
            const cols = parseCsvLine(lines[i]);
            if(cols.length <= Math.max(dateIdx, descIdx, amtIdx)) continue;

            let fullDateStr = '';
            let monthStr = appState.selectedMonth; 
            const dMatch = cols[dateIdx].match(/(\d{1,4})[\/\-](\d{1,2})[\/\-](\d{1,4})/);
            
            if(dMatch) {
               let y = dMatch[3].length === 4 ? dMatch[3] : (dMatch[1].length === 4 ? dMatch[1] : '20'+dMatch[3]);
               let m = dMatch[1].length === 4 ? dMatch[2] : dMatch[1]; 
               let d = dMatch[1].length === 4 ? dMatch[3] : dMatch[2]; 
               fullDateStr = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
               monthStr = `${y}-${m.padStart(2, '0')}`;
            }

            const rawAmt = parseFloat(cols[amtIdx].replace(/[^0-9.-]+/g,""));
            if(isNaN(rawAmt)) continue;
            const amt = Math.abs(rawAmt); 
            const merchant = cols[descIdx].replace(/^"|"$/g, '');

            let predAcc = '';
            let predDest = '';
            const historyMatch = getEffectiveMerchantRules().find(t => t.Merchant.toLowerCase() === merchant.toLowerCase());
            if(historyMatch) { 
                predAcc = historyMatch.Account_ID; 
                if (historyMatch.Group_ID) {
                    predDest = `${historyMatch.Group_ID}|${historyMatch.Category_ID || ''}`;
                } else if (historyMatch.Category_ID) {
                    const findGc = db.group_category.find(gc => gc.Category_ID === historyMatch.Category_ID);
                    predDest = `${findGc ? findGc.Group_ID : ''}|${historyMatch.Category_ID}`;
                }
            }

            let csvTaxWithheld = 0;
            if (taxIdx >= 0 && cols[taxIdx]) {
                const parsedTw = parseFloat(cols[taxIdx].replace(/[^0-9.-]+/g, ''));
                if (!isNaN(parsedTw) && parsedTw > 0) csvTaxWithheld = Number(parsedTw.toFixed(2));
            }
            pendingImports.push({
                id: 'P_' + Math.random().toString(36).substr(2,9),
                Date: fullDateStr, Month: monthStr, Merchant: merchant, Amount: amt, Tax_Withheld: csvTaxWithheld, Account_ID: predAcc, Dest_Val: predDest
            });
            addedCount++;
        }
        
        if(pendingImports.length > 0 && addedCount > 0) {
            document.getElementById('importRapidFireUI').classList.remove('hidden');
            renderPendingImports();
        } else {
            alert("No valid transactions found to import.");
        }
    };
    reader.readAsText(file);
}

function syncStagingRowState(id) {
    const item = pendingImports.find(p => p.id === id);
    if (!item) return;
    const dEl = document.getElementById(`impDate_${id}`);
    const mEl = document.getElementById(`impMonth_${id}`);
    const merchEl = document.getElementById(`impMerch_${id}`);
    const amtEl = document.getElementById(`impAmt_${id}`);
    const accEl = document.getElementById(`impAcc_${id}`);
    const destEl = document.getElementById(`impDest_${id}`);

    if (dEl) item.Date = dEl.value;
    if (mEl) item.Month = mEl.value;
    if (merchEl) item.Merchant = merchEl.value;
    if (amtEl) item.Amount = parseFloat(amtEl.value) || 0;
    if (accEl) item.Account_ID = accEl.value;
    if (destEl) item.Dest_Val = destEl.value;

    const hintEl = document.getElementById(`impTwHint_${id}`);
    if (hintEl) hintEl.innerHTML = getStagingWithholdingHintHtml(item);
}

const REWARDS_CREDIT_REGEX = /REDEMPTION|CASH\s*BACK|STATEMENT\s*CREDIT|POINTS?\s*CREDIT|REWARD/i;
const WALLET_FUNDING_REGEX = /PAYPAL\s*\*|VENMO/i;

function applyStagingRewardsSuggestion(id) {
    syncStagingRowState(id);
    const item = pendingImports.find(p => p.id === id);
    if (!item) return;
    const incGrp = db.groups.find(g => isIncomeGroupId(g.Group_ID));
    const rewardsCat = db.categories.find(c => /reward|cash\s*back/i.test(c.Name || ''));
    if (rewardsCat) {
        const gc = db.group_category.find(x => x.Category_ID === rewardsCat.Category_ID);
        item.Dest_Val = `${gc ? gc.Group_ID : (incGrp ? incGrp.Group_ID : '')}|${rewardsCat.Category_ID}`;
    } else if (incGrp) {
        item.Dest_Val = `${incGrp.Group_ID}|`;
    }
    if (Number(item.Amount) < 0) item.Amount = Math.abs(Number(item.Amount));
    renderPendingImports();
}

function applyStagingTransferSuggestion(id) {
    syncStagingRowState(id);
    const item = pendingImports.find(p => p.id === id);
    if (!item) return;
    const trfGrp = db.groups.find(g => isTransferGroupId(g.Group_ID));
    if (trfGrp) {
        const gc = db.group_category.find(x => x.Group_ID === trfGrp.Group_ID);
        item.Dest_Val = `${trfGrp.Group_ID}|${gc ? gc.Category_ID : ''}`;
    }
    renderPendingImports();
}

function getStagingImportNudgesHtml(p) {
    if (!p) return '';
    const notes = [];
    const acc = db.accounts.find(a => a.Account_ID === p.Account_ID);
    const destGrpId = p.Dest_Val ? String(p.Dest_Val).split('|')[0] : '';

    if (acc && acc.Type === 'CCard' && REWARDS_CREDIT_REGEX.test(p.Merchant || '') && !isIncomeGroupId(destGrpId)) {
        notes.push(`<div class="mt-1 flex items-center gap-1.5 flex-wrap text-[10px] text-emerald-900 bg-emerald-50 border border-emerald-200 rounded px-2 py-1"><span>💳 Statement credit detected — map to Rewards Income (+$) to keep spend categories accurate?</span><button type="button" onclick="applyStagingRewardsSuggestion('${p.id}')" class="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-bold">Apply</button></div>`);
    }

    if (typeof getTrackedWalletAccounts === 'function' && !isHelperDismissed('import_wallet_transfer_nudge')) {
        const wallets = getTrackedWalletAccounts();
        if (wallets.length > 0 && acc && !isWalletOrCashAccount(acc) && WALLET_FUNDING_REGEX.test(p.Merchant || '') && !isTransferGroupId(destGrpId)) {
            const wName = wallets[0].Name || 'Wallet';
            notes.push(`<div class="mt-1 flex items-center gap-1.5 flex-wrap text-[10px] text-indigo-950 bg-indigo-50 border border-indigo-200 rounded px-2 py-1"><span>💡 You track <strong>${escapeHtmlAttr(wName)}</strong> as an account — tag this funding pull under Transfers to avoid double-counting.</span><button type="button" onclick="applyStagingTransferSuggestion('${p.id}')" class="px-1.5 py-0.5 rounded bg-indigo-600 text-white font-bold">Use Transfer</button><button type="button" onclick="dismissHelper('import_wallet_transfer_nudge'); renderPendingImports();" class="underline text-slate-500">Dismiss</button></div>`);
        }
    }
    return notes.join('');
}

function getStagingWithholdingHintHtml(p) {
    if (!p || !p.Dest_Val) return '';
    const [groupId, catId] = String(p.Dest_Val).split('|');
    if (!isIncomeGroupId(groupId)) return '';
    if (Number(p.Tax_Withheld) > 0) {
        return `<span class="block text-[9px] font-semibold text-sky-700 mt-0.5">+${fmtCurrency(p.Tax_Withheld)} withheld</span>`;
    }
    if (catId) {
        const defTw = computeCategoryDefaultWithholding(catId, p.Amount);
        if (defTw > 0) {
            return `<span class="block text-[9px] font-semibold text-sky-700/90 mt-0.5" title="Will auto-fill from Income category default on save">+${fmtCurrency(defTw)} withheld (default)</span>`;
        }
    }
    return '';
}

function flipStagingAmountSign(id) {
    syncStagingRowState(id);
    const item = pendingImports.find(p => p.id === id);
    if (item) {
        item.Amount = -(Number(item.Amount) || 0);
        renderPendingImports();
    }
}

function renderPendingImports() {
    const tbody = document.getElementById('pendingImportsTableBody');
    const badge = document.getElementById('stagingCountBadge');
    if (badge) badge.textContent = `${pendingImports.length} item${pendingImports.length === 1 ? '' : 's'}`;
    
    const sortedGroups = [...db.groups].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    let destOptions = '<option value="" disabled>Select Group :: Category...</option>';
    sortedGroups.forEach(g => {
        const prefix = g.Goal === 'Yes' ? '🎯 GOAL: ' : '';
        const gcs = db.group_category.filter(gc => gc.Group_ID === g.Group_ID);
        if (gcs.length === 0) {
            destOptions += `<option value="${g.Group_ID}|">[${prefix}${g.Name}] (Direct / General)</option>`;
        } else {
            const sortedGcs = [...gcs].sort((x, y) => {
                const cx = db.categories.find(c => c.Category_ID === x.Category_ID)?.Name || '';
                const cy = db.categories.find(c => c.Category_ID === y.Category_ID)?.Name || '';
                return cx.toLowerCase().localeCompare(cy.toLowerCase());
            });
            sortedGcs.forEach(gc => {
                const c = db.categories.find(cat => cat.Category_ID === gc.Category_ID);
                if (c) destOptions += `<option value="${g.Group_ID}|${c.Category_ID}">[${prefix}${g.Name}] ${c.Name}</option>`;
            });
            if (g.Goal === 'Yes') {
                destOptions += `<option value="${g.Group_ID}|">[${prefix}${g.Name}] (Direct / Uncategorized)</option>`;
            }
        }
    });
    
    const sortedAccounts = [...db.accounts].sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));
    let accOptions = '<option value="" disabled>Select Source...</option>';
    sortedAccounts.forEach(a => {
        accOptions += `<option value="${a.Account_ID}">${a.Name} (${a.Type})</option>`;
    });

    tbody.innerHTML = pendingImports.map((p) => {
        const rowAccOptions = p.Account_ID
            ? accOptions.replace(`value="${p.Account_ID}"`, `value="${p.Account_ID}" selected`)
            : accOptions.replace('<option value="" disabled>', '<option value="" disabled selected>');
        const rowDestOptions = p.Dest_Val
            ? destOptions.replace(`value="${p.Dest_Val}"`, `value="${p.Dest_Val}" selected`)
            : destOptions.replace('<option value="" disabled>', '<option value="" disabled selected>');
        const isNegative = Number(p.Amount) < 0;
        const amtColor = isNegative ? 'text-emerald-700 bg-emerald-50 border-emerald-300' : 'text-slate-900 bg-white border-slate-300';
        
        return `
            <tr id="pendingRow_${p.id}" class="hover:bg-slate-50">
              <td class="py-2 px-3"><input type="date" id="impDate_${p.id}" value="${p.Date}" onchange="syncStagingRowState('${p.id}')" class="w-full border border-slate-200 rounded px-1.5 py-1 font-mono-num text-[11px]" /></td>
              <td class="py-2 px-2"><input type="text" id="impMonth_${p.id}" value="${p.Month}" onchange="syncStagingRowState('${p.id}')" class="w-full border border-slate-200 rounded px-1.5 py-1 font-mono-num text-[11px] text-indigo-700" /></td>
              <td class="py-2 px-3 font-semibold text-slate-800"><input type="text" id="impMerch_${p.id}" value="${(p.Merchant || '').replace(/"/g, '&quot;')}" onchange="syncStagingRowState('${p.id}')" class="w-full bg-transparent border-b border-dashed border-slate-300 focus:border-indigo-500 focus:outline-none py-1" />${getStagingImportNudgesHtml(p)}</td>
              <td class="py-2 px-3 text-right">
                <div class="flex items-center justify-end gap-1">
                  <button onclick="flipStagingAmountSign('${p.id}')" class="px-1.5 py-1 rounded bg-slate-200 hover:bg-slate-300 text-slate-700 font-bold text-[10px]" title="Toggle +Expense vs -Refund/Offset">±</button>
                  <input type="number" step="0.01" id="impAmt_${p.id}" value="${Number(p.Amount).toFixed(2)}" onchange="syncStagingRowState('${p.id}')" class="w-24 text-right font-mono-num font-bold border rounded px-2 py-1 text-[11px] ${amtColor}" />
                </div>
                <div id="impTwHint_${p.id}">${getStagingWithholdingHintHtml(p)}</div>
              </td>
              <td class="py-2 px-3"><select id="impAcc_${p.id}" onchange="syncStagingRowState('${p.id}')" class="w-full border rounded px-2 py-1 text-[11px] ${p.Account_ID ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}">${rowAccOptions}</select></td>
              <td class="py-2 px-3"><select id="impDest_${p.id}" onchange="syncStagingRowState('${p.id}')" class="w-full border rounded px-2 py-1 text-[11px] ${p.Dest_Val ? 'bg-emerald-50 border-emerald-200' : 'bg-rose-50 border-rose-200'}">${rowDestOptions}</select></td>
              <td class="py-2 px-2 text-center"><button onclick="removePendingImport('${p.id}')" class="text-slate-400 hover:text-rose-600 font-bold text-lg leading-none" title="Ignore/Remove">&times;</button></td>
            </tr>
            `;
    }).join('');
}

function removePendingImport(id) {
    pendingImports = pendingImports.filter(p => p.id !== id);
    renderPendingImports();
    if(pendingImports.length === 0) document.getElementById('importRapidFireUI').classList.add('hidden');
}

function saveAllPendingImports() {
    let savedCount = 0;
    let errorCount = 0;
    const remaining = [];
    const toInsert = [];
    
    pendingImports.forEach(p => {
        syncStagingRowState(p.id);
        if(p.Account_ID && p.Dest_Val && !isNaN(p.Amount) && p.Amount !== 0) {
            const [groupId, catId] = p.Dest_Val.split('|');
            if (p.Month && !appState.customMonths.includes(p.Month)) {
                appState.customMonths.push(p.Month);
                appState.customMonths.sort().reverse();
            }
            const newTxnObj = {
                Txn_ID: 'T' + Math.floor(Math.random()*100000),
                Date: p.Date || `${p.Month}-01`,
                Month: p.Month,
                Account_ID: p.Account_ID,
                Merchant: p.Merchant || 'Imported Item',
                Amount: p.Amount,
                Group_ID: groupId || '',
                Category_ID: catId || '',
                Include: '1'
            };
            if (isIncomeGroupId(groupId)) {
                if (Number(p.Tax_Withheld) > 0) {
                    newTxnObj.Tax_Withheld = Number(Number(p.Tax_Withheld).toFixed(2));
                } else if (catId) {
                    const defTw = computeCategoryDefaultWithholding(catId, p.Amount);
                    if (defTw > 0) newTxnObj.Tax_Withheld = defTw;
                }
            }
            toInsert.push(newTxnObj);
            savedCount++;
        } else {
            errorCount++;
            remaining.push(p);
        }
    });

    if(savedCount > 0) {
        pushUndoSnapshot(`Imported ${savedCount} transaction${savedCount === 1 ? '' : 's'}`);
        toInsert.forEach(row => db.transactions.push(row));
        bulkSelectedIds.clear();
        saveDataToLocal();
        pendingImports = remaining;
        if (pendingImports.length === 0) {
            document.getElementById('importRapidFireUI').classList.add('hidden');
        } else {
            renderPendingImports();
        }
        const csvIn = document.getElementById('bankCsvInput');
        if (csvIn) csvIn.value = '';
        
        populateDropdowns();
        renderAll();
        if (pendingImports.length === 0) switchTab('ledger');
        alert(`Successfully imported ${savedCount} transactions!${errorCount > 0 ? `\n\nKept ${errorCount} incomplete row(s) in the staging table so you can finish assigning them.` : ''}`);
    } else {
        alert("No rows saved. Please ensure Account and Group::Category are selected for rows you want to import.");
    }
}

function openImportGuideModal() { document.getElementById('importGuideModal').classList.remove('hidden'); document.getElementById('importGuideModal').classList.add('flex'); }
function closeImportGuideModal() { document.getElementById('importGuideModal').classList.add('hidden'); document.getElementById('importGuideModal').classList.remove('flex'); }

function generateAIPrompt() {
    const accs = db.accounts.map(a => a.Account_ID).join(', ');
    const cats = db.categories.map(c => c.Category_ID).join(', ');
    const prompt = `You are a financial data processor.\nHere is a list of my official Account IDs: [${accs}].\nHere is a list of my exact Category IDs: [${cats}].\n\nTake the following raw bank CSV data and return a newly mapped CSV. You must categorize every transaction as best as you can by matching the merchant to the most logical Category ID. If it is a credit card payment or transfer, use the most appropriate transfer category. Output ONLY the raw CSV text using exactly these headers: Txn_ID, Date, Month, Account_ID, Merchant, Group_ID, Category_ID, Amount, Include.\n\nNote: Output expenses as positive amounts, use '1' for Include, make up sequential Txn_IDs (e.g. T9001), format Date strictly as YYYY-MM-DD, and format Month strictly as YYYY-MM. Note: Use your best judgment to assign the logical Group_ID (e.g., G_NEC) that corresponds with the Category_ID.`;
    
    navigator.clipboard.writeText(prompt).then(() => alert('Prompt copied to clipboard! Paste this into Gemini/ChatGPT along with your raw bank CSV text.')).catch(err => alert('Failed to copy.'));
}

function openAiPrepGuideModal() { document.getElementById('aiPrepGuideModal').classList.remove('hidden'); document.getElementById('aiPrepGuideModal').classList.add('flex'); }
function closeAiPrepGuideModal() { document.getElementById('aiPrepGuideModal').classList.add('hidden'); document.getElementById('aiPrepGuideModal').classList.remove('flex'); }

function copyAiPrepPrompt() {
    const prompt = `Act as a financial data architect for KTBudget 4.0 (v4.2). I have attached or pasted raw bank/credit card transaction data. Analyze my spending, design a bespoke relational structure, and output a valid JSON database matching my app's unified schema.

Step 1: Analyze & Architect
- Identify distinct funding sources (Accounts) and create Account_IDs.
- Cluster merchants into logical Categories (e.g., Groceries, Utilities) with Category_IDs (e.g., C_GROC).
- Cluster Categories into high-level Groups (e.g., Necessities, Wants) with Group_IDs (e.g., G_NEC).
- Note on Goals (Model B): In KTBudget, Goals and Special Projects are simply Groups with the attribute "Goal": "Yes" (standard budget groups have "Goal": "No"). Both can have 0-to-many Categories mapped via group_category, and both store their target rules in the "budgets" table.
- Map Categories to Groups in the "group_category" table.

Step 2: Process Transactions & Sign Rules
- Format Date as YYYY-MM-DD and Month as YYYY-MM.
- Standard expenses/outflows must be POSITIVE numbers (e.g., 145.20).
- Retail refunds/returns (Amazon, Walmart, Menards, etc.) and peer reimbursements (Venmo/PayPal splits) are NOT income; output them as NEGATIVE numbers (e.g., -25.00) assigned to the SAME expense Group_ID and Category_ID as the original purchase so they offset category spending.
- True Income (W2 paychecks, business revenue, Social Security, pension, retirement distributions) must be output as POSITIVE numbers (e.g., 2500.00) equal to the actual NET bank deposit, assigned to an Income Group. Optional "Tax_Withheld" (positive number) can be included when custodian withholding is known. Credit card payments and internal account transfers belong in a Transfer Group.

Step 3: Populate Merchant Rules Memory
- Include a "merchant_rules" array containing the unique Merchant -> { Account_ID, Group_ID, Category_ID } mappings so future weekly AI syncs automatically recognize my merchants even if I wipe my transaction ledger.

Step 4: JSON Output
Output ONLY valid JSON matching this exact schema:
{
  "groups": [
    {"Group_ID": "G_NEC", "Name": "Personal necessities", "Type": "Fixed", "Impact": "personal", "Budget": "Yes", "Goal": "No"},
    {"Group_ID": "G_GOAL_1", "Name": "Emergency Reserve", "Type": "Flexible", "Impact": "personal", "Budget": "Yes", "Goal": "Yes", "Description": "Safety buffer", "Linked_Account": "Chase"}
  ],
  "categories": [
    {"Category_ID": "C_GROC", "Name": "Groceries & household", "Type": "Flexible", "Impact": "personal", "Budget": "Yes"}
  ],
  "group_category": [
    {"GC_ID": "GC_1", "Group_ID": "G_NEC", "Category_ID": "C_GROC", "Display_Label": "Personal necessities::Groceries & household"}
  ],
  "accounts": [
    {"Account_ID": "Chase", "Name": "Chase Checking", "Type": "Payment", "Balance": "0.00"}
  ],
  "budgets": [
    {"Budget_ID": "B_1", "Scope_Level": "Category", "Target_Ref_ID": "C_GROC", "Priority_Type": "Necessity", "Rule_Type": "Each Month", "Amount": "500.00", "Start_Month": "2026-10", "Target_Month": "", "Notes": ""},
    {"Budget_ID": "B_2", "Scope_Level": "Group", "Target_Ref_ID": "G_GOAL_1", "Priority_Type": "Necessity", "Rule_Type": "Each Month", "Amount": "100.00", "Start_Month": "2026-10", "Target_Month": "", "Notes": "Safety buffer"}
  ],
  "merchant_rules": [
    {"Merchant": "Target", "Account_ID": "Chase", "Group_ID": "G_NEC", "Category_ID": "C_GROC"}
  ],
  "todos": [],
  "transactions": [
    {"Txn_ID": "T1001", "Date": "2026-10-15", "Month": "2026-10", "Account_ID": "Chase", "Merchant": "Target", "Group_ID": "G_NEC", "Category_ID": "C_GROC", "Amount": 145.20, "Include": "1"}
  ]
}`;
    navigator.clipboard.writeText(prompt).then(() => alert('Updated v4.2 AI Architect Prompt copied to clipboard!')).catch(err => alert('Failed to copy.'));
}
