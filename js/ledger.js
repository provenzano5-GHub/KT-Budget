// KTBudget 4.0 — Transactions Ledger, Bulk Edit + Undo, Transaction CRUD & Split Modal

function updateLedgerFilters() {
    ledgerState.search = document.getElementById('filterMerchant').value.toLowerCase();
    ledgerState.month = document.getElementById('filterMonth').value;
    ledgerState.account = document.getElementById('filterAccount').value;
    ledgerState.group = document.getElementById('filterGroup').value;
    ledgerState.category = document.getElementById('filterCategory').value;
    bulkSelectedIds.clear();
    renderLedger();
}

function clearLedgerFilters(doRender = true) {
    document.getElementById('filterMerchant').value = '';
    document.getElementById('filterMonth').value = '';
    document.getElementById('filterAccount').value = '';
    document.getElementById('filterGroup').value = '';
    document.getElementById('filterCategory').value = '';
    ledgerState.search = '';
    ledgerState.month = '';
    ledgerState.account = '';
    ledgerState.group = '';
    ledgerState.category = '';
    bulkSelectedIds.clear();
    if (doRender) renderLedger();
}

function toggleBulkRowSelect(txnId, isChecked) {
    if (isChecked) bulkSelectedIds.add(txnId);
    else bulkSelectedIds.delete(txnId);
    renderLedger();
}

function toggleSelectAllVisible(isChecked) {
    if (isChecked) {
        lastVisibleTxnIds.forEach(id => bulkSelectedIds.add(id));
    } else {
        bulkSelectedIds.clear();
    }
    renderLedger();
}

function updateBulkEditButton() {
    const btn = document.getElementById('bulkApplyBtn');
    if (!btn) return;
    const count = bulkSelectedIds.size;
    btn.textContent = `Perform bulk edit on all selected rows (${count})`;
    btn.disabled = count === 0;
}

function renderBulkUndoBanner() {
    const banner = document.getElementById('bulkUndoBanner');
    const msg = document.getElementById('bulkUndoMessage');
    if (!banner || !msg) return;
    if (lastBulkEditUndo && lastBulkEditUndo.changes.length > 0) {
        msg.textContent = `✓ Updated ${lastBulkEditUndo.count} transaction${lastBulkEditUndo.count === 1 ? '' : 's'} to [${lastBulkEditUndo.targetLabel}].`;
        banner.classList.remove('hidden');
    } else {
        banner.classList.add('hidden');
    }
}

function clearBulkUndo() {
    lastBulkEditUndo = null;
    renderBulkUndoBanner();
}

function performBulkEdit() {
    if (bulkSelectedIds.size === 0) return;
    const grpId = document.getElementById('bulkEditGroup').value;
    const catId = document.getElementById('bulkEditCategory').value || '';

    const validGcs = db.group_category.filter(gc => gc.Group_ID === grpId);
    const grpObj = db.groups.find(g => g.Group_ID === grpId);
    const isGoalGrp = grpObj && grpObj.Goal === 'Yes';

    if (!grpId) return alert('Please select a destination Group or Goal.');
    if (!catId && validGcs.length > 0 && !isGoalGrp) return alert('Please select a Category for this Group.');

    const catObj = catId ? db.categories.find(c => c.Category_ID === catId) : null;
    const targetLabel = `${isGoalGrp ? '🎯 ' : ''}${grpObj ? grpObj.Name : grpId} :: ${catObj ? catObj.Name : (isGoalGrp ? 'Direct to Goal' : 'Direct')}`;

    if (!confirm(`Perform bulk edit on ${bulkSelectedIds.size} selected transaction(s) and move them to [${targetLabel}]?`)) return;

    const changes = [];
    db.transactions.forEach(t => {
        if (bulkSelectedIds.has(t.Txn_ID)) {
            changes.push({
                Txn_ID: t.Txn_ID,
                oldGroupId: t.Group_ID || '',
                oldCategoryId: t.Category_ID || ''
            });
            t.Group_ID = grpId;
            t.Category_ID = catId;
        }
    });

    lastBulkEditUndo = { count: changes.length, targetLabel, changes };
    bulkSelectedIds.clear();
    document.getElementById('bulkEditGroup').value = '';
    document.getElementById('bulkEditCategory').innerHTML = '<option value="" disabled selected>Select Category / Goal...</option>';

    saveDataToLocal();
    renderAll();
    renderBulkUndoBanner();
}

function undoLastBulkEdit() {
    if (!lastBulkEditUndo || !lastBulkEditUndo.changes.length) return;
    lastBulkEditUndo.changes.forEach(item => {
        const txn = db.transactions.find(t => t.Txn_ID === item.Txn_ID);
        if (txn) {
            txn.Group_ID = item.oldGroupId;
            txn.Category_ID = item.oldCategoryId;
        }
    });
    clearBulkUndo();
    saveDataToLocal();
    renderAll();
}

function sortLedger(col) {
    if(ledgerState.sortCol === col) {
        ledgerState.sortDir = ledgerState.sortDir === 'asc' ? 'desc' : 'asc';
    } else {
        ledgerState.sortCol = col;
        ledgerState.sortDir = col === 'Amount' ? 'desc' : 'asc'; 
    }
    
    document.querySelectorAll('[id^="sort-"]').forEach(el => { el.innerHTML = '⇕'; el.classList.remove('sort-active'); });
    const activeIcon = document.getElementById(`sort-${col}`);
    if(activeIcon) {
        activeIcon.innerHTML = ledgerState.sortDir === 'asc' ? '▲' : '▼';
        activeIcon.classList.add('sort-active');
    }
    
    renderLedger();
}

function renderLedger() {
  const totalCount = db.transactions.length;
  let enrichedTxns = db.transactions.map((t, originalIndex) => {
      const accObj = db.accounts.find(a => a.Account_ID === t.Account_ID);
      const catObj = db.categories.find(c => c.Category_ID === t.Category_ID);
      const grpObj = db.groups.find(g => g.Group_ID === t.Group_ID);
      
      const isGoalGroup = Boolean(grpObj && grpObj.Goal === 'Yes');
      const groupName = grpObj ? grpObj.Name : (t.Group_ID || 'Uncategorized');
      const targetName = catObj
          ? catObj.Name
          : (isGoalGroup ? `🎯 Direct to Goal` : (t.Category_ID || 'Direct / Uncategorized'));

      return {
          ...t,
          originalIndex,
          IsGoalGroup: isGoalGroup,
          AccountName: accObj ? accObj.Name : t.Account_ID,
          GroupName: groupName,
          GroupID: t.Group_ID || '',
          TargetName: targetName,
          CategoryID: t.Category_ID || ''
      };
  });

  const isFiltered = Boolean(ledgerState.search || ledgerState.month || ledgerState.account || ledgerState.group || ledgerState.category);
  document.getElementById('activeFilterNotice').classList.toggle('hidden', !isFiltered);

  if (ledgerState.search) {
      enrichedTxns = enrichedTxns.filter(t => t.Merchant.toLowerCase().includes(ledgerState.search));
  }
  if (ledgerState.month) {
      enrichedTxns = enrichedTxns.filter(t => t.Month === ledgerState.month);
  }
  if (ledgerState.account) {
      enrichedTxns = enrichedTxns.filter(t => t.Account_ID === ledgerState.account);
  }
  if (ledgerState.group) {
      enrichedTxns = enrichedTxns.filter(t => t.GroupID === ledgerState.group);
  }
  if (ledgerState.category) {
      enrichedTxns = enrichedTxns.filter(t => t.CategoryID === ledgerState.category);
  }

  enrichedTxns.sort((a, b) => {
      let valA = a[ledgerState.sortCol];
      let valB = b[ledgerState.sortCol];
      
      if (ledgerState.sortCol === 'Amount') {
          valA = parseFloat(valA) || 0;
          valB = parseFloat(valB) || 0;
      } else {
          valA = (valA || '').toString().toLowerCase();
          valB = (valB || '').toString().toLowerCase();
      }

      if (valA < valB) return ledgerState.sortDir === 'asc' ? -1 : 1;
      if (valA > valB) return ledgerState.sortDir === 'asc' ? 1 : -1;
      return 0;
  });

  lastVisibleTxnIds = enrichedTxns.map(t => t.Txn_ID);
  if (!isFiltered) {
      bulkSelectedIds.clear();
  } else {
      const visibleSet = new Set(lastVisibleTxnIds);
      bulkSelectedIds.forEach(id => { if (!visibleSet.has(id)) bulkSelectedIds.delete(id); });
  }

  const selectHeader = document.getElementById('ledgerSelectHeader');
  if (selectHeader) {
      if (isFiltered) {
          const allSelected = enrichedTxns.length > 0 && enrichedTxns.every(t => bulkSelectedIds.has(t.Txn_ID));
          selectHeader.innerHTML = `<label class="inline-flex items-center gap-1 cursor-pointer text-indigo-700" title="Select/Deselect all visible rows"><input type="checkbox" ${allSelected ? 'checked' : ''} onchange="toggleSelectAllVisible(this.checked)" class="cursor-pointer accent-indigo-600" /><span>Sel.</span></label>`;
      } else {
          selectHeader.innerHTML = 'Inc.';
      }
  }
  updateBulkEditButton();

  const tbody = document.getElementById('ledgerTableBody');
  document.getElementById('ledgerCountBadge').textContent = isFiltered ? `${enrichedTxns.length}/${totalCount}` : `${totalCount}`;
  document.getElementById('ledgerStatusText').textContent = isFiltered ? `(Showing ${enrichedTxns.length} of ${totalCount} total)` : `(${totalCount} total)`;

  tbody.innerHTML = enrichedTxns.map((t) => {
    let amountColor = 'text-rose-600';
    const targetLower = t.TargetName.toLowerCase();
    const grpLower = t.GroupName.toLowerCase();
    const rawAmt = parseFloat(t.Amount) || 0;
    
    if (targetLower.includes('transfer') || grpLower.includes('transfer')) {
        amountColor = 'text-slate-500';
    } else if (targetLower.includes('income') || grpLower.includes('income') || rawAmt < 0) {
        amountColor = 'text-emerald-600';
    }

    const groupBadge = t.IsGoalGroup
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-bold text-[11px] border border-emerald-300">🎯 ${t.GroupName}</span>`
        : `<span class="text-slate-600 font-medium">${t.GroupName}</span>`;

    const isSelected = isFiltered && bulkSelectedIds.has(t.Txn_ID);
    const safeTxnId = String(t.Txn_ID).replace(/'/g, "\\'");
    const checkboxCell = isFiltered
        ? `<td class="py-3 pl-4"><input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleBulkRowSelect('${safeTxnId}', this.checked)" class="cursor-pointer accent-indigo-600" title="Select for bulk edit" /></td>`
        : `<td class="py-3 pl-4"><input type="checkbox" ${t.Include === '1' ? 'checked' : ''} onchange="toggleTransactionInclude(${t.originalIndex}, this.checked)" class="cursor-pointer" title="Include in budget" /></td>`;

    return `
        <tr class="hover:bg-slate-50 ${isSelected ? 'bg-indigo-50/70' : ''} ${t.Include !== '1' ? 'opacity-50' : ''}">
          ${checkboxCell}
          <td class="py-3 font-mono-num text-[11px] text-slate-500 whitespace-nowrap">
            <span class="block text-slate-800 font-bold">${t.Date}</span>
            <span class="block text-[9px] text-slate-400 mt-0.5">ID: ${t.Txn_ID}</span>
          </td>
          <td class="py-3 font-semibold text-slate-700">${t.AccountName}</td>
          <td class="py-3 text-slate-800">${t.Merchant}</td>
          <td class="py-3">${groupBadge}</td>
          <td class="py-3 text-slate-600 font-medium">${t.TargetName}</td>
          <td class="py-3 text-right font-mono-num font-bold ${amountColor}">${fmtCurrency(t.Amount)}</td>
          <td class="py-3 pl-2 pr-4 text-right whitespace-nowrap">
             <button onclick="openTransactionModal(${t.originalIndex})" class="text-indigo-600 hover:text-indigo-800 font-bold text-sm mr-2" title="Edit">✎</button>
             <button onclick="openSplitModal(${t.originalIndex})" class="text-slate-500 hover:text-slate-700 font-bold text-sm mr-2" title="Split">✂</button>
             <button onclick="deleteTransaction(${t.originalIndex})" class="text-slate-400 hover:text-rose-600 font-bold text-lg leading-none align-middle" title="Delete">&times;</button>
          </td>
        </tr>
      `}).join('');
  
  if(enrichedTxns.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="py-8 text-center text-slate-500 italic">No transactions match your current filters.</td></tr>`;
  }
}

function toggleTransactionInclude(idx, isChecked) {
    if (db.transactions[idx]) {
        db.transactions[idx].Include = isChecked ? '1' : '0';
        saveDataToLocal();
        renderAll();
    }
}


// --- TRANSACTION CRUD & SPLIT LOGIC ---
let editingTxnIdx = -1;
function openTransactionModal(idx = -1) {
    editingTxnIdx = idx;
    document.getElementById('txnModalTitle').textContent = idx >= 0 ? 'Edit Transaction' : 'Add Transaction';
    document.getElementById('saveTxnBtn').textContent = idx >= 0 ? 'Update' : 'Save';
    
    const accSelect = document.getElementById('newTxnAccount');
    const dateInput = document.getElementById('newTxnDate');

    if (idx >= 0) {
        const t = db.transactions[idx];
        
        accSelect.disabled = true;
        accSelect.classList.add('bg-slate-100', 'cursor-not-allowed', 'opacity-70');
        dateInput.disabled = true;
        dateInput.classList.add('bg-slate-100', 'cursor-not-allowed', 'opacity-70');

        if (t.Account_ID && !db.accounts.some(a => a.Account_ID === t.Account_ID)) {
            if(!accSelect.querySelector(`option[value="${t.Account_ID}"]`)) {
                accSelect.innerHTML += `<option value="${t.Account_ID}" class="text-rose-600">⚠ ${t.Account_ID} (Unlinked)</option>`;
            }
        }
        
        dateInput.value = t.Date || `${t.Month}-01`;
        document.getElementById('newTxnMonth').value = t.Month || '';
        accSelect.value = t.Account_ID || '';
        
        document.getElementById('newTxnGroup').value = t.Group_ID || '';
        updateCategoryDropdown('newTxnCategory', t.Group_ID, t.Category_ID || '');
        
        document.getElementById('newTxnMerchant').value = t.Merchant || '';
        document.getElementById('newTxnAmount').value = t.Amount || '';
        document.getElementById('newTxnInclude').checked = t.Include === '1';
    } else {
        accSelect.disabled = false;
        accSelect.classList.remove('bg-slate-100', 'cursor-not-allowed', 'opacity-70');
        dateInput.disabled = false;
        dateInput.classList.remove('bg-slate-100', 'cursor-not-allowed', 'opacity-70');

        const today = new Date().toISOString().split('T')[0];
        dateInput.value = today;
        document.getElementById('newTxnMonth').value = appState.selectedMonth;
        accSelect.value = '';
        document.getElementById('newTxnGroup').value = '';
        document.getElementById('newTxnCategory').innerHTML = '<option value="" disabled selected>Select Category...</option>';
        document.getElementById('newTxnMerchant').value = '';
        document.getElementById('newTxnAmount').value = '';
        document.getElementById('newTxnInclude').checked = true;
    }
    document.getElementById('txnModal').classList.remove('hidden'); document.getElementById('txnModal').classList.add('flex');
}

function closeTransactionModal() { document.getElementById('txnModal').classList.add('hidden'); document.getElementById('txnModal').classList.remove('flex'); }

function saveNewTransaction() {
    const txnDate = document.getElementById('newTxnDate').value;
    const txnMonth = document.getElementById('newTxnMonth').value;
    const acc = document.getElementById('newTxnAccount').value;
    const grp = document.getElementById('newTxnGroup').value;
    const catId = document.getElementById('newTxnCategory').value || '';
    const merchant = document.getElementById('newTxnMerchant').value.trim() || 'New Expense';
    const amount = parseFloat(document.getElementById('newTxnAmount').value) || 0;
    const includeVal = document.getElementById('newTxnInclude').checked ? '1' : '0';
    
    const validGcs = db.group_category.filter(gc => gc.Group_ID === grp);
    const grpObj = db.groups.find(g => g.Group_ID === grp);
    const isGoalGrp = grpObj && grpObj.Goal === 'Yes';

    if (!txnDate || !txnMonth || !acc || !grp || amount === 0) return alert('Please complete all required fields.');
    if (!catId && validGcs.length > 0 && !isGoalGrp) return alert('Please select a Category for this Group.');

    if (editingTxnIdx >= 0) {
        db.transactions[editingTxnIdx].Date = txnDate;
        db.transactions[editingTxnIdx].Month = txnMonth;
        db.transactions[editingTxnIdx].Account_ID = acc;
        db.transactions[editingTxnIdx].Group_ID = grp;
        db.transactions[editingTxnIdx].Category_ID = catId;
        db.transactions[editingTxnIdx].Merchant = merchant;
        db.transactions[editingTxnIdx].Amount = amount;
        db.transactions[editingTxnIdx].Include = includeVal;
    } else {
        db.transactions.push({
            Txn_ID: 'T' + Math.floor(Math.random()*10000),
            Date: txnDate, Month: txnMonth, Account_ID: acc, Merchant: merchant, Amount: amount,
            Group_ID: grp, Category_ID: catId, Include: includeVal
        });
    }
    clearBulkUndo();
    saveDataToLocal(); closeTransactionModal(); renderAll(); switchTab('ledger');
}

function deleteTransaction(idx) {
    if(confirm('Delete transaction?')) {
        db.transactions.splice(idx, 1);
        bulkSelectedIds.clear();
        clearBulkUndo();
        saveDataToLocal(); renderAll();
    }
}

let splittingTxnIdx = -1;
function openSplitModal(idx) {
    splittingTxnIdx = idx;
    const t = db.transactions[idx];
    document.getElementById('splitOrigTitle').textContent = t.Merchant + ' (' + t.Date + ', ' + t.Account_ID + ')';
    document.getElementById('splitOrigTotal').textContent = parseFloat(t.Amount).toFixed(2);
    
    document.getElementById('splitGrpA').value = t.Group_ID || '';
    updateCategoryDropdown('splitCatA', t.Group_ID, t.Category_ID || '');
    document.getElementById('splitAmtA').value = '';
    
    document.getElementById('splitGrpB').value = t.Group_ID || '';
    updateCategoryDropdown('splitCatB', t.Group_ID, '');
    document.getElementById('splitAmtB').value = '';
    
    document.getElementById('splitModal').classList.remove('hidden'); document.getElementById('splitModal').classList.add('flex');
}

function calculateSplitRemainder() {
    if(splittingTxnIdx < 0) return;
    const origTotal = parseFloat(db.transactions[splittingTxnIdx].Amount) || 0;
    const partA = parseFloat(document.getElementById('splitAmtA').value) || 0;
    document.getElementById('splitAmtB').value = Math.max(0, origTotal - partA).toFixed(2);
}

function closeSplitModal() { document.getElementById('splitModal').classList.add('hidden'); document.getElementById('splitModal').classList.remove('flex'); }

function processSplitTransaction() {
    const orig = db.transactions[splittingTxnIdx];
    const grpA = document.getElementById('splitGrpA').value;
    const catA = document.getElementById('splitCatA').value || '';
    const amtA = parseFloat(document.getElementById('splitAmtA').value);
    
    const grpB = document.getElementById('splitGrpB').value;
    const catB = document.getElementById('splitCatB').value || '';
    const amtB = parseFloat(document.getElementById('splitAmtB').value);

    if (!grpA || !grpB || isNaN(amtA) || isNaN(amtB) || (amtA + amtB).toFixed(2) !== parseFloat(orig.Amount).toFixed(2)) {
        return alert('Please select a Group (or Goal Group) for both parts and ensure amounts equal the original total.');
    }

    const txnA = {
        ...orig, Txn_ID: orig.Txn_ID + '-A', Amount: amtA, Group_ID: grpA, Category_ID: catA
    };
    const txnB = {
        ...orig, Txn_ID: orig.Txn_ID + '-B', Amount: amtB, Group_ID: grpB, Category_ID: catB
    };
    
    db.transactions.splice(splittingTxnIdx, 1, txnA, txnB);
    bulkSelectedIds.clear();
    clearBulkUndo();
    saveDataToLocal(); closeSplitModal(); renderAll(); switchTab('ledger');
}

// --- ACCOUNT, TODO, BUDGET & GOAL CRUD ---
