// KTBudget — Transactions Ledger, Bulk Edit + Undo, Transaction CRUD & Split Modal

function syncLedgerFilterHighlights() {
    const activeCls = ['border-indigo-500', 'bg-indigo-50/80', 'text-indigo-950', 'font-semibold', 'ring-1', 'ring-indigo-300'];
    const idleCls = ['border-slate-300', 'bg-white'];
    ['filterMerchant', 'filterMonth', 'filterAccount', 'filterGroup', 'filterCategory'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const isActive = Boolean((el.value || '').trim());
        activeCls.forEach(c => el.classList.toggle(c, isActive));
        idleCls.forEach(c => el.classList.toggle(c, !isActive));
    });
}

function flashLedgerFilterBar() {
    const bar = document.getElementById('ledgerFilterBar');
    if (!bar) return;
    bar.classList.remove('ledger-filter-flash');
    void bar.offsetWidth;
    bar.classList.add('ledger-filter-flash');
}

function stepLedgerMonth(dir) {
    const sel = document.getElementById('filterMonth');
    if (!sel) return;
    // Options are sorted descending (newest first); collect non-empty months ascending (oldest -> newest)
    const monthsAsc = Array.from(sel.options)
        .map(o => o.value)
        .filter(v => Boolean(v) && v !== '__THRU_BUDGET__')
        .sort();
    if (monthsAsc.length === 0) return;

    const cur = sel.value;
    let nextMonth = '';
    if (!cur) {
        const anchor = ledgerState.highlightMonth || appState.selectedMonth;
        const anchorIdx = monthsAsc.indexOf(anchor);
        if (anchorIdx >= 0) {
            const targetIdx = Math.max(0, Math.min(monthsAsc.length - 1, anchorIdx + dir));
            nextMonth = monthsAsc[targetIdx];
        } else {
            nextMonth = dir < 0 ? monthsAsc[0] : monthsAsc[monthsAsc.length - 1];
        }
    } else {
        const curIdx = monthsAsc.indexOf(cur);
        if (curIdx < 0) {
            nextMonth = monthsAsc[monthsAsc.length - 1];
        } else {
            const targetIdx = curIdx + dir;
            if (targetIdx < 0 || targetIdx >= monthsAsc.length) return;
            nextMonth = monthsAsc[targetIdx];
        }
    }

    if (nextMonth) {
        sel.value = nextMonth;
        updateLedgerFilters();
    }
}

function filterToHighlightedMonth() {
    if (!ledgerState.highlightMonth) return;
    const sel = document.getElementById('filterMonth');
    if (!sel) return;
    const mo = ledgerState.highlightMonth;
    if (!Array.from(sel.options).some(opt => opt.value === mo)) {
        sel.innerHTML += `<option value="${mo}">${mo}</option>`;
    }
    sel.value = mo;
    updateLedgerFilters();
}

function scrollToHighlightedMonthRow() {
    if (!ledgerState.highlightMonth || ledgerState.month) return;
    requestAnimationFrame(() => {
        const wrap = document.getElementById('ledgerTableWrap');
        if (!wrap) return;
        const firstRow = wrap.querySelector('tbody tr[data-highlight-month="1"]');
        if (!firstRow) return;
        const thead = wrap.querySelector('thead');
        const headH = thead ? thead.offsetHeight : 38;
        const targetTop = Math.max(0, firstRow.offsetTop - headH - 2);
        wrap.scrollTo({ top: targetTop, behavior: 'smooth' });
    });
}

function syncLedgerFilterCategoryOptions(preferredVal = null) {
    const grpEl = document.getElementById('filterGroup');
    const catEl = document.getElementById('filterCategory');
    if (!catEl) return;

    const selectedGrpId = grpEl ? grpEl.value : '';
    const prevVal = preferredVal !== null ? preferredVal : (catEl.value || ledgerState.category || '');

    let catsToShow = [];
    let linkedCatIds = null;
    if (selectedGrpId) {
        linkedCatIds = new Set(
            (db.group_category || [])
                .filter(gc => gc.Group_ID === selectedGrpId)
                .map(gc => gc.Category_ID)
        );
        catsToShow = (db.categories || []).filter(c => linkedCatIds.has(c.Category_ID));
    } else {
        catsToShow = [...(db.categories || [])];
    }
    catsToShow.sort((a, b) => (a.Name || '').toLowerCase().localeCompare((b.Name || '').toLowerCase()));

    let billsToShow = (Array.isArray(db.bills) ? db.bills : []).filter(Boolean);
    if (selectedGrpId) {
        billsToShow = billsToShow.filter(b =>
            (b.categoryId && linkedCatIds && linkedCatIds.has(b.categoryId)) ||
            (b.goalGroupId && b.goalGroupId === selectedGrpId)
        );
    }
    billsToShow.sort((a, b) => (a.name || '').toLowerCase().localeCompare((b.name || '').toLowerCase()));

    const hasBills = billsToShow.length > 0;
    const defaultLabel = selectedGrpId
        ? (hasBills ? 'All Categories & Bills in Group' : 'All Categories in Group')
        : (hasBills ? 'All Categories & Bills' : 'All Categories');

    let optionsHtml = `<option value="">${defaultLabel}</option>`;
    if (hasBills) {
        if (catsToShow.length > 0) {
            optionsHtml += `<optgroup label="Categories">` +
                catsToShow.map(c => `<option value="${escapeHtmlAttr(c.Category_ID)}">${escapeHtmlAttr(c.Name)}</option>`).join('') +
                `</optgroup>`;
        }
        optionsHtml += `<optgroup label="📅 Recurring Bills">` +
            billsToShow.map(b => `<option value="BILL::${escapeHtmlAttr(b.id)}">📅 ${escapeHtmlAttr(b.name || b.id)}${b.isActive === false ? ' (Paused)' : ''}</option>`).join('') +
            `</optgroup>`;
    } else {
        optionsHtml += catsToShow.map(c => `<option value="${escapeHtmlAttr(c.Category_ID)}">${escapeHtmlAttr(c.Name)}</option>`).join('');
    }

    catEl.innerHTML = optionsHtml;

    const validValues = new Set([
        ...catsToShow.map(c => c.Category_ID),
        ...billsToShow.map(b => `BILL::${b.id}`)
    ]);
    if (prevVal && validValues.has(prevVal)) {
        catEl.value = prevVal;
    } else {
        catEl.value = '';
        if (ledgerState.category && !validValues.has(ledgerState.category)) {
            ledgerState.category = '';
        }
    }
}

function handleLedgerGroupFilterChange() {
    syncLedgerFilterCategoryOptions();
    updateLedgerFilters();
}

function updateLedgerFilters(preserveHighlight = false, preserveTaxCovered = false) {
    ledgerState.search = document.getElementById('filterMerchant').value.toLowerCase();
    ledgerState.month = document.getElementById('filterMonth').value;
    ledgerState.account = document.getElementById('filterAccount').value;
    ledgerState.group = document.getElementById('filterGroup').value;
    ledgerState.category = document.getElementById('filterCategory').value;
    if (!preserveHighlight && ledgerState.month) {
        ledgerState.highlightMonth = '';
    }
    if (!preserveTaxCovered && (ledgerState.group || ledgerState.category || ledgerState.search || ledgerState.account)) {
        ledgerState.taxCoveredOnly = false;
    }
    bulkSelectedIds.clear();
    renderLedger();
}

function clearLedgerFilters(doRender = true) {
    document.getElementById('filterMerchant').value = '';
    document.getElementById('filterMonth').value = '';
    document.getElementById('filterAccount').value = '';
    document.getElementById('filterGroup').value = '';
    syncLedgerFilterCategoryOptions();
    document.getElementById('filterCategory').value = '';
    ledgerState.search = '';
    ledgerState.month = '';
    ledgerState.account = '';
    ledgerState.group = '';
    ledgerState.category = '';
    ledgerState.highlightMonth = '';
    ledgerState.taxCoveredOnly = false;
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

function toCents(val) {
    return Math.round((parseFloat(val) || 0) * 100);
}

function fromCents(cents) {
    return Number((cents / 100).toFixed(2));
}

function getSplitGroup(splitGroupId) {
    if (!splitGroupId || !Array.isArray(db.split_groups)) return null;
    return db.split_groups.find(sg => sg.Split_Group_ID === splitGroupId) || null;
}

function getSplitSiblings(splitGroupId) {
    if (!splitGroupId) return [];
    return db.transactions
        .map((t, idx) => ({ txn: t, idx }))
        .filter(item => item.txn.Split_Group_ID === splitGroupId);
}

function cleanupSplitGroupIfSingleton(splitGroupId) {
    if (!splitGroupId) return false;
    const members = getSplitSiblings(splitGroupId);
    if (members.length <= 1) {
        members.forEach(m => { delete m.txn.Split_Group_ID; });
        db.split_groups = (db.split_groups || []).filter(sg => sg.Split_Group_ID !== splitGroupId);
        return true;
    }
    return false;
}

function updateBulkEditButton() {
    const count = bulkSelectedIds.size;
    const btn = document.getElementById('bulkApplyBtn');
    if (btn) {
        btn.textContent = `Perform bulk edit on all selected rows (${count})`;
        btn.disabled = count === 0;
    }
    const flipBtn = document.getElementById('bulkFlipSignBtn');
    if (flipBtn) {
        flipBtn.textContent = `± Flip Sign (${count})`;
        flipBtn.disabled = count === 0;
    }
    const billBtn = document.getElementById('bulkAssignBillBtn');
    if (billBtn) {
        billBtn.textContent = `📅 Assign to Bill Pay (${count})`;
        billBtn.disabled = count === 0;
    }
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

    const count = bulkSelectedIds.size;
    pushUndoSnapshot(`Bulk edited ${count} txn${count === 1 ? '' : 's'} → ${targetLabel}`);

    db.transactions.forEach(t => {
        if (bulkSelectedIds.has(t.Txn_ID)) {
            t.Group_ID = grpId;
            t.Category_ID = catId;
        }
    });

    bulkSelectedIds.clear();
    document.getElementById('bulkEditGroup').value = '';
    document.getElementById('bulkEditCategory').innerHTML = '<option value="" disabled selected>Select Category / Goal...</option>';

    saveDataToLocal();
    renderAll();
}

function performBulkSignFlip() {
    if (bulkSelectedIds.size === 0) return;

    // Cross-feature safety guard: prevent flipping only a partial subset of a split group
    const selectedBySplitGroup = new Map();
    db.transactions.forEach(t => {
        if (bulkSelectedIds.has(t.Txn_ID) && t.Split_Group_ID) {
            if (!selectedBySplitGroup.has(t.Split_Group_ID)) selectedBySplitGroup.set(t.Split_Group_ID, []);
            selectedBySplitGroup.get(t.Split_Group_ID).push(t);
        }
    });

    const partialSplitAlerts = [];
    selectedBySplitGroup.forEach((selectedRows, sgId) => {
        const allMembers = getSplitSiblings(sgId);
        if (selectedRows.length !== allMembers.length) {
            const sg = getSplitGroup(sgId);
            partialSplitAlerts.push(`${sg ? sg.Merchant : sgId} (${selectedRows.length} of ${allMembers.length} splits selected)`);
        }
    });

    if (partialSplitAlerts.length > 0) {
        return alert(
            '⚠ Cannot flip sign on partial split transactions without breaking their Original Total anchor:\n\n• ' +
            partialSplitAlerts.join('\n• ') +
            '\n\nSelect all siblings in those split group(s) together, or uncheck them before flipping signs.'
        );
    }

    if (!confirm(`Flip the sign (+ / -) on ${bulkSelectedIds.size} selected transaction(s)?\n\nRows will remain checked afterward so you can immediately recategorize them.`)) return;

    const count = bulkSelectedIds.size;
    pushUndoSnapshot(`Flipped sign (±) on ${count} transaction${count === 1 ? '' : 's'}`);

    db.transactions.forEach(t => {
        if (bulkSelectedIds.has(t.Txn_ID)) {
            const oldAmt = parseFloat(t.Amount) || 0;
            t.Amount = fromCents(-toCents(oldAmt));
        }
    });

    selectedBySplitGroup.forEach((_, sgId) => {
        const sg = getSplitGroup(sgId);
        if (sg) {
            const oldOrig = parseFloat(sg.Original_Total) || 0;
            sg.Original_Total = fromCents(-toCents(oldOrig));
        }
    });

    // Intentionally keep bulkSelectedIds intact for immediate follow-up recategorization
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
          CategoryID: t.Category_ID || '',
          SplitBadgeHtml: (() => {
              if (!t.Split_Group_ID) return '';
              const siblings = getSplitSiblings(t.Split_Group_ID);
              const sg = getSplitGroup(t.Split_Group_ID);
              const pos = siblings.findIndex(s => s.idx === originalIndex) + 1;
              const origTip = sg ? `Original Total: ${fmtCurrency(sg.Original_Total)} — click to open Split Editor` : 'Click to open Split Editor';
              return ` <button type="button" onclick="openSplitModal(${originalIndex})" class="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 text-[9px] font-bold font-mono-num align-middle transition" title="${origTip}">✂ ${pos}/${siblings.length}</button>`;
          })()
      };
  });

  const isFiltered = Boolean(ledgerState.search || ledgerState.month || ledgerState.account || ledgerState.group || ledgerState.category || ledgerState.taxCoveredOnly);
  document.getElementById('activeFilterNotice').classList.toggle('hidden', !isFiltered);

  if (ledgerState.taxCoveredOnly) {
      const taxScope = ledgerState.taxCoveredScope || 'all';
      const taxCatIds = (typeof getTaxCoveredCategoryIds === 'function') ? getTaxCoveredCategoryIds(taxScope) : new Set();
      enrichedTxns = enrichedTxns.filter(t => {
          if (t.Include !== '1') return false;
          const gObj = t.Group_ID ? db.groups.find(g => g.Group_ID === t.Group_ID) : null;
          const cObj = t.Category_ID ? db.categories.find(c => c.Category_ID === t.Category_ID) : null;
          const imp = ((cObj && cObj.Impact) || (gObj && gObj.Impact) || 'personal').toLowerCase();
          if (taxScope !== 'all' && imp !== taxScope) return false;
          if (isIncomeGroupId(t.Group_ID) && Number(t.Tax_Withheld) > 0.004) return true;
          if (t.Category_ID && taxCatIds.has(t.Category_ID)) return true;
          return false;
      });
  }

  if (ledgerState.search) {
      enrichedTxns = enrichedTxns.filter(t => t.Merchant.toLowerCase().includes(ledgerState.search));
  }
  if (ledgerState.month === '__THRU_BUDGET__') {
      enrichedTxns = enrichedTxns.filter(t => t.Month && t.Month <= appState.selectedMonth);
  } else if (ledgerState.month) {
      enrichedTxns = enrichedTxns.filter(t => t.Month === ledgerState.month);
  }
  if (ledgerState.account) {
      enrichedTxns = enrichedTxns.filter(t => t.Account_ID === ledgerState.account);
  }
  if (ledgerState.group) {
      enrichedTxns = enrichedTxns.filter(t => t.GroupID === ledgerState.group);
  }
  if (ledgerState.category) {
      if (ledgerState.category.startsWith('BILL::')) {
          const targetBillId = ledgerState.category.slice(6);
          enrichedTxns = enrichedTxns.filter(t => {
              if (t.billId === targetBillId) return true;
              if (typeof getLedgerBillBadgeInfo === 'function') {
                  const bInfo = getLedgerBillBadgeInfo(t);
                  if (bInfo && bInfo.bill && bInfo.bill.id === targetBillId) return true;
              }
              return false;
          });
      } else {
          enrichedTxns = enrichedTxns.filter(t => t.CategoryID === ledgerState.category);
      }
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

  syncLedgerFilterHighlights();

  const activeHighlightMo = (!ledgerState.month && ledgerState.highlightMonth) ? ledgerState.highlightMonth : '';
  const highlightMatchCount = activeHighlightMo ? enrichedTxns.filter(t => t.Month === activeHighlightMo).length : 0;
  const thruNotice = document.getElementById('ledgerThruBudgetNotice');
  const thruText = document.getElementById('ledgerThruBudgetText');
  if (thruNotice) {
      const isThru = ledgerState.month === '__THRU_BUDGET__';
      thruNotice.classList.toggle('hidden', !isThru);
      thruNotice.classList.toggle('inline-flex', isThru);
      if (thruText && isThru) thruText.textContent = `📅 Thru Budget Mo. (≤ ${appState.selectedMonth})`;
  }
  const tcNotice = document.getElementById('ledgerTaxCoveredNotice');
  if (tcNotice) {
      tcNotice.classList.toggle('hidden', !ledgerState.taxCoveredOnly);
      tcNotice.classList.toggle('inline-flex', Boolean(ledgerState.taxCoveredOnly));
  }
  const hlNotice = document.getElementById('ledgerHighlightNotice');
  const hlText = document.getElementById('ledgerHighlightText');
  const hlBtn = document.getElementById('ledgerNarrowMonthBtn');
  if (hlNotice && hlText && hlBtn) {
      if (activeHighlightMo && isFiltered) {
          hlNotice.classList.remove('hidden');
          hlNotice.classList.add('inline-flex');
          if (highlightMatchCount > 0) {
              hlText.textContent = `Highlighting ${activeHighlightMo} (${highlightMatchCount} row${highlightMatchCount === 1 ? '' : 's'})`;
              hlBtn.textContent = `Filter to ${activeHighlightMo} only`;
              hlBtn.classList.remove('hidden');
          } else {
              hlText.textContent = `No rows in ${activeHighlightMo} — showing all months`;
              hlBtn.classList.add('hidden');
          }
      } else {
          hlNotice.classList.add('hidden');
          hlNotice.classList.remove('inline-flex');
      }
  }

  const tbody = document.getElementById('ledgerTableBody');
  document.getElementById('ledgerCountBadge').textContent = isFiltered ? `${enrichedTxns.length}/${totalCount}` : `${totalCount}`;
  document.getElementById('ledgerStatusText').textContent = isFiltered ? `(Showing ${enrichedTxns.length} of ${totalCount} total)` : `(${totalCount} total)`;

  tbody.innerHTML = enrichedTxns.map((t) => {
    let amountColor = 'text-rose-600';
    const grpClass = getGroupClass(t.Group_ID);
    const rawAmt = parseFloat(t.Amount) || 0;
    
    if (grpClass === 'Transfer') {
        amountColor = 'text-slate-500';
    } else if (grpClass === 'Income' || rawAmt < 0) {
        amountColor = 'text-emerald-600';
    }

    const isCustRow = typeof isCustodialGroup === 'function' && isCustodialGroup(t.GroupID);
    const custTag = isCustRow ? `<span class="ml-1 text-[10px]" title="Custodial / Pass-Through (excluded from KPIs &amp; Grand Totals)">🏦</span>` : '';
    const groupBadge = t.IsGoalGroup
        ? `<span class="inline-flex items-center px-2 py-0.5 rounded ${isCustRow ? 'bg-slate-100 text-slate-800 border-slate-300' : 'bg-emerald-100 text-emerald-900 border-emerald-300'} font-bold text-[11px] border">🎯 ${t.GroupName}${custTag}</span>`
        : `<span class="text-slate-600 font-medium">${t.GroupName}${custTag}</span>`;

    const isSelected = isFiltered && bulkSelectedIds.has(t.Txn_ID);
    const isHighlightedMo = Boolean(activeHighlightMo && t.Month === activeHighlightMo);
    const rowHighlightCls = isSelected
        ? 'bg-indigo-100/70'
        : (isHighlightedMo ? 'bg-indigo-50/55 border-l-4 border-l-indigo-500' : '');
    const safeTxnId = String(t.Txn_ID).replace(/'/g, "\\'");
    const checkboxCell = isFiltered
        ? `<td class="py-3 pl-4"><input type="checkbox" ${isSelected ? 'checked' : ''} onchange="toggleBulkRowSelect('${safeTxnId}', this.checked)" class="cursor-pointer accent-indigo-600" title="Select for bulk edit" /></td>`
        : `<td class="py-3 pl-4"><input type="checkbox" ${t.Include === '1' ? 'checked' : ''} onchange="toggleTransactionInclude(${t.originalIndex}, this.checked)" class="cursor-pointer" title="Include in budget" /></td>`;

    return `
        <tr ${isHighlightedMo ? 'data-highlight-month="1"' : ''} class="hover:bg-slate-50 ${rowHighlightCls} ${t.Include !== '1' ? 'opacity-50' : ''}">
          ${checkboxCell}
          <td class="py-3 font-mono-num text-[11px] text-slate-500 whitespace-nowrap">
            <span class="block ${isHighlightedMo ? 'text-indigo-900' : 'text-slate-800'} font-bold">${t.Date}${isHighlightedMo ? ' <span class="ml-1 px-1 py-0.2 rounded bg-indigo-100 text-indigo-700 text-[8px] uppercase font-sans font-extrabold align-middle">Focus</span>' : ''}</span>
            <span class="block text-[9px] text-slate-400 mt-0.5">ID: ${t.Txn_ID}</span>
          </td>
          <td class="py-3 font-semibold text-slate-700">${t.AccountName}</td>
          <td class="py-3 text-slate-800">
            ${t.Merchant}${t.SplitBadgeHtml || ''}${(() => {
                if (typeof getLedgerBillBadgeInfo !== 'function') return '';
                const bInfo = getLedgerBillBadgeInfo(t);
                if (!bInfo || !bInfo.bill) return '';
                const safeBid = String(bInfo.bill.id).replace(/'/g, "\\'");
                const bNameEsc = escapeHtmlAttr(bInfo.bill.name || bInfo.bill.id);
                const cls = bInfo.explicit
                    ? 'bg-sky-50 hover:bg-sky-100 text-sky-700 border-sky-200'
                    : 'bg-slate-100 hover:bg-sky-50 text-slate-500 hover:text-sky-700 border-slate-200';
                const tip = bInfo.explicit
                    ? `Linked to Bill: ${bNameEsc} (Click/tap to inspect or edit)`
                    : `Auto-matched to Bill: ${bNameEsc} (Click/tap to inspect or edit)`;
                return ` <button type="button" onclick="openBillModalById('${safeBid}')" class="ml-1 inline-flex items-center px-1.5 py-0.5 rounded border text-[10px] leading-none align-middle transition ${cls}" title="${tip}" aria-label="${tip}">📅</button>`;
            })()}${(() => {
                if (t.Split_Group_ID || typeof getUnsplitParentBillForTxn !== 'function') return '';
                const pBill = getUnsplitParentBillForTxn(t);
                if (!pBill) return '';
                return ` <button type="button" onclick="applyBillSplitBlueprint('${String(t.Txn_ID).replace(/'/g, "\\'")}', '${String(pBill.id).replace(/'/g, "\\'")}')" class="ml-1.5 px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-700 text-white text-[9px] font-bold align-middle shadow-sm transition" title="Apply bundled Split Blueprint for ${escapeHtmlAttr(pBill.name)}">✂ Apply Split</button>`;
            })()}
          </td>
          <td class="py-3">${groupBadge}</td>
          <td class="py-3 text-slate-600 font-medium">${t.TargetName}</td>
          <td class="py-3 text-right font-mono-num font-bold ${amountColor}" title="${Number(t.Tax_Withheld) > 0 ? `Net Deposit: ${fmtCurrency(t.Amount)} | Tax Withheld: ${fmtCurrency(t.Tax_Withheld)} | Gross: ${fmtCurrency((Number(t.Amount) || 0) + Number(t.Tax_Withheld))}` : `Amount: ${fmtCurrency(t.Amount)}`}">${fmtCurrency(t.Amount)}${Number(t.Tax_Withheld) > 0 ? `<span class="block text-[9px] font-semibold text-sky-700 mt-0.5">Withheld: ${fmtCurrency(t.Tax_Withheld)}</span>` : ''}</td>
          <td class="py-3 pl-2 pr-4 text-right whitespace-nowrap sticky-actions-cell ${isSelected ? 'bg-indigo-100' : (isHighlightedMo ? 'bg-indigo-50' : 'bg-white')}">
             <button onclick="openTransactionModal(${t.originalIndex})" class="text-indigo-600 hover:text-indigo-800 font-bold text-sm mr-2" title="Edit">✎</button>
             <button onclick="openSplitModal(${t.originalIndex})" class="text-slate-500 hover:text-indigo-700 font-bold text-sm mr-2" title="${t.Split_Group_ID ? 'Edit Full Split Group' : 'Split Transaction'}">✂</button>
             ${!t.Split_Group_ID ? `<button onclick="promoteTxnToBill(${t.originalIndex})" class="text-slate-400 hover:text-indigo-700 text-xs" title="Promote to Recurring Bill">📅</button>` : ''}
          </td>
        </tr>
      `}).join('');
  
  if(enrichedTxns.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="py-8 text-center text-slate-500 italic">No transactions match your current filters.</td></tr>`;
  }
  if (typeof updateReceiptMatchEligibleSummary === 'function') updateReceiptMatchEligibleSummary();
}

function toggleTransactionInclude(idx, isChecked) {
    if (db.transactions[idx]) {
        pushUndoSnapshot(`${isChecked ? 'Included' : 'Ignored'} "${db.transactions[idx].Merchant || 'Transaction'}"`);
        db.transactions[idx].Include = isChecked ? '1' : '0';
        saveDataToLocal();
        renderAll();
    }
}

function updateTxnDeleteGateUI() {
    const hintEl = document.getElementById('txnDeleteGateHint');
    const delBtn = document.getElementById('deleteTxnModalBtn');
    const splitDelBtn = document.getElementById('deleteSplitLineModalBtn');
    const incChk = document.getElementById('newTxnInclude');

    if (editingTxnIdx < 0 || !db.transactions[editingTxnIdx]) {
        if (hintEl) hintEl.classList.add('hidden');
        if (delBtn) delBtn.classList.add('hidden');
        if (splitDelBtn) splitDelBtn.classList.add('hidden');
        return;
    }

    const t = db.transactions[editingTxnIdx];
    if (t.Split_Group_ID) {
        if (hintEl) hintEl.classList.add('hidden');
        if (delBtn) delBtn.classList.add('hidden');
        if (splitDelBtn) splitDelBtn.classList.remove('hidden');
        return;
    }

    if (splitDelBtn) splitDelBtn.classList.add('hidden');
    const isIncluded = Boolean(incChk && incChk.checked);
    if (isIncluded) {
        if (hintEl) hintEl.classList.remove('hidden');
        if (delBtn) delBtn.classList.add('hidden');
    } else {
        if (hintEl) hintEl.classList.add('hidden');
        if (delBtn) delBtn.classList.remove('hidden');
    }
}

function deleteTransactionFromModal() {
    if (editingTxnIdx < 0 || !db.transactions[editingTxnIdx]) return;
    const idx = editingTxnIdx;
    const t = db.transactions[idx];
    if (!t.Split_Group_ID && document.getElementById('newTxnInclude')?.checked) return;
    closeTransactionModal();
    deleteTransaction(idx);
}


// --- TRANSACTION CRUD & SPLIT LOGIC ---
let editingTxnIdx = -1;
let txnTaxWithheldTouched = false;
let txnTaxWithheldAutoFilled = false;

function maybeApplyTxnDefaultWithholding(fromAmountEdit = false) {
    const grpId = document.getElementById('newTxnGroup')?.value || '';
    const catId = document.getElementById('newTxnCategory')?.value || '';
    const twIn = document.getElementById('newTxnTaxWithheld');
    if (!twIn || !isIncomeGroupId(grpId) || !catId) return;
    if (txnTaxWithheldTouched) return;

    const cat = db.categories.find(c => c.Category_ID === catId);
    if (!cat) return;
    const mode = (cat.defaultWithholdingMode || 'none').toLowerCase();
    if (mode === 'none') return;
    if (fromAmountEdit && mode !== 'percent') return;

    const curRaw = twIn.value.trim();
    const curNum = parseFloat(curRaw) || 0;
    const canOverwrite = (curRaw === '' || curNum === 0 || txnTaxWithheldAutoFilled);
    if (!canOverwrite) return;

    const amt = parseFloat(document.getElementById('newTxnAmount')?.value) || 0;
    const computed = computeCategoryDefaultWithholding(catId, amt);
    if (computed > 0) {
        twIn.value = computed.toFixed(2);
        txnTaxWithheldAutoFilled = true;
    } else if (fromAmountEdit && txnTaxWithheldAutoFilled) {
        twIn.value = '';
    }
}

function updateTxnCustodialNotice() {
    const custNotice = document.getElementById('txnCustodialNotice');
    if (!custNotice) return;
    let grpId = document.getElementById('newTxnGroup')?.value || '';
    if (!grpId) {
        const catId = document.getElementById('newTxnCategory')?.value || '';
        if (catId && Array.isArray(db.group_category)) {
            const gc = db.group_category.find(x => x.Category_ID === catId);
            if (gc) grpId = gc.Group_ID;
        }
    }
    const isCust = Boolean(grpId) && typeof isCustodialGroup === 'function' && isCustodialGroup(grpId);
    custNotice.classList.toggle('hidden', !isCust);
}

function handleTxnCategoryChange() {
    maybeApplyTxnDefaultWithholding(false);
    updateTxnCustodialNotice();
    updateTxnGrossPreview();
}

function handleTxnAmountInput() {
    maybeApplyTxnDefaultWithholding(true);
    updateTxnGrossPreview();
}

function handleTxnTaxWithheldManualInput() {
    txnTaxWithheldTouched = true;
    txnTaxWithheldAutoFilled = false;
    updateTxnGrossPreview();
}

function toggleTxnTaxWithheldField() {
    const grpId = document.getElementById('newTxnGroup')?.value || '';
    const isInc = isIncomeGroupId(grpId);
    const box = document.getElementById('txnTaxWithheldBox');
    const amtLbl = document.getElementById('newTxnAmountLabel');
    if (box) box.classList.toggle('hidden', !isInc);
    if (amtLbl) amtLbl.textContent = isInc ? 'Net Deposit Amount ($)' : 'Amount ($)';
    if (!isInc) {
        const twIn = document.getElementById('newTxnTaxWithheld');
        if (twIn) twIn.value = '';
        txnTaxWithheldAutoFilled = false;
    } else {
        maybeApplyTxnDefaultWithholding(false);
    }
    updateTxnCustodialNotice();
    updateTxnGrossPreview();
}

function updateTxnGrossPreview() {
    const el = document.getElementById('newTxnGrossPreview');
    if (!el) return;
    const net = parseFloat(document.getElementById('newTxnAmount')?.value) || 0;
    const tw = Math.max(0, parseFloat(document.getElementById('newTxnTaxWithheld')?.value) || 0);
    el.textContent = `Gross: ${fmtCurrency(net + tw)}`;
}

function openTransactionModal(idx = -1) {
    editingTxnIdx = idx;
    // Never overwrite an existing transaction's saved Tax_Withheld (including $0) on open
    txnTaxWithheldTouched = (idx >= 0);
    txnTaxWithheldAutoFilled = false;
    document.getElementById('txnModalTitle').textContent = idx >= 0 ? 'Edit Transaction' : 'Add Transaction';
    document.getElementById('saveTxnBtn').textContent = idx >= 0 ? 'Update' : 'Save';
    
    const txnModalEl = document.getElementById('txnModal');
    txnModalEl.classList.remove('hidden'); txnModalEl.classList.add('flex');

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
        setSelectValueSafe(accSelect, t.Account_ID || '');
        
        setSelectValueSafe('newTxnGroup', t.Group_ID || '');
        updateCategoryDropdown('newTxnCategory', t.Group_ID, t.Category_ID || '');
        setSelectValueSafe('newTxnCategory', t.Category_ID || '');
        
        document.getElementById('newTxnMerchant').value = t.Merchant || '';
        document.getElementById('newTxnAmount').value = t.Amount || '';
        document.getElementById('newTxnTaxWithheld').value = Number(t.Tax_Withheld) > 0 ? t.Tax_Withheld : '';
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
        document.getElementById('newTxnTaxWithheld').value = '';
        document.getElementById('newTxnInclude').checked = true;
    }
    toggleTxnTaxWithheldField();
    updateTxnDeleteGateUI();
    document.getElementById('txnModal').classList.remove('hidden'); document.getElementById('txnModal').classList.add('flex');
}

function closeTransactionModal() { if (typeof pendingTxnBillMeta !== 'undefined') pendingTxnBillMeta = null; document.getElementById('txnModal').classList.add('hidden'); document.getElementById('txnModal').classList.remove('flex'); }

function saveNewTransaction() {
    const txnDate = document.getElementById('newTxnDate').value;
    const txnMonth = document.getElementById('newTxnMonth').value;
    const acc = document.getElementById('newTxnAccount').value;
    const grp = document.getElementById('newTxnGroup').value;
    const catId = document.getElementById('newTxnCategory').value || '';
    const merchant = document.getElementById('newTxnMerchant').value.trim() || 'New Expense';
    const amount = parseFloat(document.getElementById('newTxnAmount').value) || 0;
    const rawTaxWithheld = document.getElementById('newTxnTaxWithheld')?.value?.trim() || '';
    const taxWithheld = (isIncomeGroupId(grp) && rawTaxWithheld !== '') ? parseFloat(rawTaxWithheld) : 0;
    const includeVal = document.getElementById('newTxnInclude').checked ? '1' : '0';
    
    const validGcs = db.group_category.filter(gc => gc.Group_ID === grp);
    const grpObj = db.groups.find(g => g.Group_ID === grp);
    const isGoalGrp = grpObj && grpObj.Goal === 'Yes';

    if (!txnDate || !txnMonth || !acc || !grp || amount === 0) return alert('Please complete all required fields.');
    if (!catId && validGcs.length > 0 && !isGoalGrp) return alert('Please select a Category for this Group.');
    if (isNaN(taxWithheld) || taxWithheld < 0) return alert('Tax Withheld must be $0.00 or a positive dollar amount.');

    if (editingTxnIdx >= 0) {
        const existing = db.transactions[editingTxnIdx];
        const amountChanged = toCents(existing.Amount) !== toCents(amount);

        // Intercept amount edits on linked split transactions when delta != 0
        if (existing.Split_Group_ID && amountChanged) {
            const sg = getSplitGroup(existing.Split_Group_ID);
            const siblings = getSplitSiblings(existing.Split_Group_ID);
            if (sg && siblings.length >= 2) {
                const origCents = toCents(sg.Original_Total);
                const newSumCents = siblings.reduce((s, item) => s + (item.idx === editingTxnIdx ? toCents(amount) : toCents(item.txn.Amount)), 0);
                const deltaCents = origCents - newSumCents;
                if (deltaCents !== 0) {
                    const pendingEdit = { Date: txnDate, Month: txnMonth, Account_ID: acc, Group_ID: grp, Category_ID: catId, Merchant: merchant, Amount: amount, Include: includeVal };
                    if (taxWithheld > 0) pendingEdit.Tax_Withheld = Number(taxWithheld.toFixed(2));
                    closeTransactionModal();
                    openSplitRemediationModal({
                        mode: 'edit',
                        splitGroupId: existing.Split_Group_ID,
                        targetTxnIdx: editingTxnIdx,
                        pendingEdit,
                        origCents,
                        newSumCents,
                        deltaCents
                    });
                    return;
                }
            }
        }

        pushUndoSnapshot(`Updated "${merchant}" (${fmtCurrency(amount)})`);
        existing.Date = txnDate;
        existing.Month = txnMonth;
        existing.Account_ID = acc;
        existing.Group_ID = grp;
        existing.Category_ID = catId;
        existing.Merchant = merchant;
        existing.Amount = amount;
        existing.Include = includeVal;
        if (taxWithheld > 0) existing.Tax_Withheld = Number(taxWithheld.toFixed(2));
        else delete existing.Tax_Withheld;
    } else {
        pushUndoSnapshot(`Added "${merchant}" (${fmtCurrency(amount)})`);
        const newRow = {
            Txn_ID: 'T' + Math.floor(Math.random()*10000),
            Date: txnDate, Month: txnMonth, Account_ID: acc, Merchant: merchant, Amount: amount,
            Group_ID: grp, Category_ID: catId, Include: includeVal
        };
        if (typeof pendingTxnBillMeta !== 'undefined' && pendingTxnBillMeta && pendingTxnBillMeta.billId) {
            newRow.billId = pendingTxnBillMeta.billId;
            newRow.billPeriod = pendingTxnBillMeta.billPeriod || txnMonth;
            pendingTxnBillMeta = null;
        }
        if (taxWithheld > 0) newRow.Tax_Withheld = Number(taxWithheld.toFixed(2));
        db.transactions.push(newRow);
    }
    saveDataToLocal(); closeTransactionModal(); renderAll(); switchTab('ledger');
}

function deleteTransaction(idx) {
    const t = db.transactions[idx];
    if (!t) return;

    // Intercept deleting a split child that has remaining siblings
    if (t.Split_Group_ID) {
        const sg = getSplitGroup(t.Split_Group_ID);
        const siblings = getSplitSiblings(t.Split_Group_ID);
        if (sg && siblings.length >= 2) {
            const origCents = toCents(sg.Original_Total);
            const remainingCents = siblings
                .filter(s => s.idx !== idx)
                .reduce((sum, s) => sum + toCents(s.txn.Amount), 0);
            const deltaCents = origCents - remainingCents;
            if (deltaCents !== 0) {
                openSplitRemediationModal({
                    mode: 'delete',
                    splitGroupId: t.Split_Group_ID,
                    targetTxnIdx: idx,
                    pendingEdit: null,
                    origCents,
                    newSumCents: remainingCents,
                    deltaCents
                });
                return;
            }
            pushUndoSnapshot(`Deleted split line "${t.Merchant}" (${fmtCurrency(t.Amount)})`);
            pushRecentlyDeleted(
                'transaction',
                `${t.Merchant || 'Split Line'} (${fmtCurrency(t.Amount)})`,
                `${t.Date || t.Month || ''} • ${t.Account_ID || ''} • ID: ${t.Txn_ID}`,
                { transaction: t, split_group: sg || null }
            );
            db.transactions.splice(idx, 1);
            cleanupSplitGroupIfSingleton(t.Split_Group_ID);
            bulkSelectedIds.clear();
            saveDataToLocal(); renderAll();
            return;
        }
    }

    pushUndoSnapshot(`Deleted "${t.Merchant || 'Transaction'}" (${fmtCurrency(t.Amount)})`);
    pushRecentlyDeleted(
        'transaction',
        `${t.Merchant || 'Transaction'} (${fmtCurrency(t.Amount)})`,
        `${t.Date || t.Month || ''} • ${t.Account_ID || ''} • ID: ${t.Txn_ID}${t.Include !== '1' ? ' • Ignored' : ''}`,
        { transaction: t, split_group: null }
    );
    db.transactions.splice(idx, 1);
    bulkSelectedIds.clear();
    saveDataToLocal(); renderAll();
}

// --- SPLIT REMEDIATION MODAL (3-PATH INTERCEPT FLOW) ---
let pendingRemediation = null;

function describeSplitTarget(txn) {
    const grp = db.groups.find(g => g.Group_ID === txn.Group_ID);
    const cat = txn.Category_ID ? db.categories.find(c => c.Category_ID === txn.Category_ID) : null;
    const gName = grp ? grp.Name : (txn.Group_ID || 'Uncategorized');
    const cName = cat ? cat.Name : (grp && grp.Goal === 'Yes' ? 'Direct to Goal' : 'Direct');
    return `${gName} :: ${cName}`;
}

function openSplitRemediationModal(ctx) {
    pendingRemediation = ctx;
    const sg = getSplitGroup(ctx.splitGroupId);
    const targetTxn = db.transactions[ctx.targetTxnIdx];
    const siblings = getSplitSiblings(ctx.splitGroupId);
    const otherSiblings = siblings.filter(s => s.idx !== ctx.targetTxnIdx);

    const isDelete = ctx.mode === 'delete';
    document.getElementById('remedTitle').textContent = isDelete
        ? '⚠ Split Deletion Requires Remediation'
        : '⚠ Split Amount Change Requires Remediation';

    const targetDesc = describeSplitTarget(targetTxn);
    document.getElementById('remedSummary').textContent = isDelete
        ? `Deleting "${targetDesc}" (${fmtCurrency(targetTxn.Amount)}) from ${sg.Merchant} leaves ${fmtCurrency(fromCents(ctx.deltaCents), true)} unallocated against the original ${fmtCurrency(fromCents(ctx.origCents))} charge.`
        : `Changing "${targetDesc}" from ${fmtCurrency(targetTxn.Amount)} to ${fmtCurrency(ctx.pendingEdit.Amount)} leaves ${fmtCurrency(fromCents(ctx.deltaCents), true)} unallocated against the original ${fmtCurrency(fromCents(ctx.origCents))} charge.`;

    document.getElementById('remedOrigTotal').textContent = fmtCurrency(fromCents(ctx.origCents));
    document.getElementById('remedNewSum').textContent = fmtCurrency(fromCents(ctx.newSumCents));
    document.getElementById('remedDeltaPill').textContent = `Unallocated: ${fmtCurrency(fromCents(ctx.deltaCents), true)}`;

    const absorbSel = document.getElementById('remedAbsorbSelect');
    const actionWord = ctx.deltaCents >= 0 ? 'Add' : 'Subtract';
    const absDeltaStr = fmtCurrency(Math.abs(fromCents(ctx.deltaCents)));
    absorbSel.innerHTML = otherSiblings.map(s => {
        const curCents = toCents(s.txn.Amount);
        const nextCents = curCents + ctx.deltaCents;
        const label = describeSplitTarget(s.txn);
        return `<option value="${s.txn.Txn_ID}">${actionWord} ${absDeltaStr} to ${label} (${fmtCurrency(fromCents(curCents))} → ${fmtCurrency(fromCents(nextCents))})</option>`;
    }).join('');

    const willCollapse = isDelete && otherSiblings.length === 1;
    document.getElementById('remedCollapseHint').classList.toggle('hidden', !willCollapse);

    document.getElementById('remedUpdateOrigDesc').textContent =
        `Update original transaction total from ${fmtCurrency(fromCents(ctx.origCents))} to ${fmtCurrency(fromCents(ctx.newSumCents))}${willCollapse ? ' (reverts remaining item to a standard single transaction).' : '.'}`;
    document.getElementById('remedUpdateOrigBtn').textContent = `Set Total to ${fmtCurrency(fromCents(ctx.newSumCents))}`;

    document.getElementById('splitRemediationModal').classList.remove('hidden');
    document.getElementById('splitRemediationModal').classList.add('flex');
}

function closeRemediationModal() {
    pendingRemediation = null;
    document.getElementById('splitRemediationModal').classList.add('hidden');
    document.getElementById('splitRemediationModal').classList.remove('flex');
}

function remediateAbsorbIntoSibling() {
    if (!pendingRemediation) return;
    const ctx = pendingRemediation;
    const absorbTxnId = document.getElementById('remedAbsorbSelect').value;
    const absorbTxn = db.transactions.find(t => t.Txn_ID === absorbTxnId);
    if (!absorbTxn) return alert('Select a remaining split to absorb the delta.');

    const targetTxn = db.transactions[ctx.targetTxnIdx];
    const sg = getSplitGroup(ctx.splitGroupId);
    pushUndoSnapshot(ctx.mode === 'delete'
        ? `Deleted split line & absorbed delta (${targetTxn ? targetTxn.Merchant : ''})`
        : `Edited split & absorbed delta (${targetTxn ? targetTxn.Merchant : ''})`);

    absorbTxn.Amount = fromCents(toCents(absorbTxn.Amount) + ctx.deltaCents);

    if (ctx.mode === 'delete') {
        if (targetTxn) {
            pushRecentlyDeleted(
                'transaction',
                `${targetTxn.Merchant || 'Split Line'} (${fmtCurrency(targetTxn.Amount)})`,
                `${targetTxn.Date || targetTxn.Month || ''} • ${targetTxn.Account_ID || ''} • ID: ${targetTxn.Txn_ID}`,
                { transaction: targetTxn, split_group: sg || null }
            );
        }
        db.transactions.splice(ctx.targetTxnIdx, 1);
        cleanupSplitGroupIfSingleton(ctx.splitGroupId);
    } else if (ctx.mode === 'edit' && ctx.pendingEdit) {
        Object.assign(targetTxn, ctx.pendingEdit);
    }

    bulkSelectedIds.clear();
    closeRemediationModal();
    saveDataToLocal();
    renderAll();
}

function remediateOpenSplitEditor() {
    if (!pendingRemediation) return;
    const ctx = pendingRemediation;
    const sg = getSplitGroup(ctx.splitGroupId);
    const siblings = getSplitSiblings(ctx.splitGroupId);
    if (!sg) return closeRemediationModal();

    const proposedLines = [];
    siblings.forEach(s => {
        if (ctx.mode === 'delete' && s.idx === ctx.targetTxnIdx) return;
        if (ctx.mode === 'edit' && s.idx === ctx.targetTxnIdx && ctx.pendingEdit) {
            proposedLines.push({
                Txn_ID: s.txn.Txn_ID,
                Group_ID: ctx.pendingEdit.Group_ID,
                Category_ID: ctx.pendingEdit.Category_ID,
                Amount: ctx.pendingEdit.Amount,
                Merchant: ctx.pendingEdit.Merchant,
                Include: ctx.pendingEdit.Include
            });
        } else {
            proposedLines.push({
                Txn_ID: s.txn.Txn_ID,
                Group_ID: s.txn.Group_ID || '',
                Category_ID: s.txn.Category_ID || '',
                Amount: parseFloat(s.txn.Amount) || 0,
                Merchant: s.txn.Merchant || sg.Merchant,
                Include: s.txn.Include || '1'
            });
        }
    });

    closeRemediationModal();
    openSplitGroupEditor({
        mode: 'group',
        splitGroupId: ctx.splitGroupId,
        sourceTxnIdx: -1,
        baseTxn: siblings[0].txn,
        origTotalCents: ctx.origCents,
        lines: proposedLines
    });
}

function remediateUpdateOriginalTotal() {
    if (!pendingRemediation) return;
    const ctx = pendingRemediation;
    const sg = getSplitGroup(ctx.splitGroupId);
    if (!sg) return closeRemediationModal();

    const targetTxn = db.transactions[ctx.targetTxnIdx];
    pushUndoSnapshot(ctx.mode === 'delete'
        ? `Deleted split line & updated original total (${sg.Merchant || ''})`
        : `Edited split & updated original total (${sg.Merchant || ''})`);

    sg.Original_Total = fromCents(ctx.newSumCents);

    if (ctx.mode === 'delete') {
        if (targetTxn) {
            pushRecentlyDeleted(
                'transaction',
                `${targetTxn.Merchant || 'Split Line'} (${fmtCurrency(targetTxn.Amount)})`,
                `${targetTxn.Date || targetTxn.Month || ''} • ${targetTxn.Account_ID || ''} • ID: ${targetTxn.Txn_ID}`,
                { transaction: targetTxn, split_group: sg || null }
            );
        }
        db.transactions.splice(ctx.targetTxnIdx, 1);
        cleanupSplitGroupIfSingleton(ctx.splitGroupId);
    } else if (ctx.mode === 'edit' && ctx.pendingEdit) {
        Object.assign(targetTxn, ctx.pendingEdit);
    }

    bulkSelectedIds.clear();
    closeRemediationModal();
    saveDataToLocal();
    renderAll();
}

// --- DYNAMIC N-ROW SPLIT EDITOR ---
let splitEditorState = null;

function openSplitModal(idx) {
    const t = db.transactions[idx];
    if (!t) return;

    if (t.Split_Group_ID) {
        const sg = getSplitGroup(t.Split_Group_ID);
        const siblings = getSplitSiblings(t.Split_Group_ID);
        if (sg && siblings.length >= 2) {
            openSplitGroupEditor({
                mode: 'group',
                splitGroupId: t.Split_Group_ID,
                sourceTxnIdx: -1,
                baseTxn: siblings[0].txn,
                origTotalCents: toCents(sg.Original_Total),
                lines: siblings.map(s => ({
                    Txn_ID: s.txn.Txn_ID,
                    Group_ID: s.txn.Group_ID || '',
                    Category_ID: s.txn.Category_ID || '',
                    Amount: parseFloat(s.txn.Amount) || 0,
                    Merchant: s.txn.Merchant || sg.Merchant,
                    Include: s.txn.Include || '1'
                }))
            });
            return;
        }
    }

    const origCents = toCents(t.Amount);
    openSplitGroupEditor({
        mode: 'new',
        splitGroupId: null,
        sourceTxnIdx: idx,
        baseTxn: { ...t },
        origTotalCents: origCents,
        lines: [
            { Txn_ID: '', Group_ID: t.Group_ID || '', Category_ID: t.Category_ID || '', Amount: '', Merchant: t.Merchant, Include: t.Include || '1' },
            { Txn_ID: '', Group_ID: t.Group_ID || '', Category_ID: '', Amount: '', Merchant: t.Merchant, Include: t.Include || '1' }
        ]
    });
}

function openSplitGroupEditor(stateObj) {
    splitEditorState = stateObj;
    const base = stateObj.baseTxn;
    document.getElementById('splitModalTitle').textContent = stateObj.mode === 'group'
        ? `✂ Edit Split Group (${stateObj.lines.length} lines)`
        : '✂ Split Transaction (2 or More Lines)';
    document.getElementById('splitOrigTitle').textContent = `${base.Merchant} (${base.Date}, ${base.Account_ID})`;
    document.getElementById('splitOrigTotal').textContent = fmtCurrency(fromCents(stateObj.origTotalCents));

    renderSplitEditorRows();
    document.getElementById('splitModal').classList.remove('hidden');
    document.getElementById('splitModal').classList.add('flex');
}

function closeSplitModal() {
    splitEditorState = null;
    document.getElementById('splitModal').classList.add('hidden');
    document.getElementById('splitModal').classList.remove('flex');
}

function renderSplitEditorRows() {
    if (!splitEditorState) return;
    const container = document.getElementById('splitLinesContainer');
    const lines = splitEditorState.lines;

    container.innerHTML = lines.map((line, i) => {
        const letter = String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
        const grpOpts = buildGroupOptionsHtml(line.Group_ID);
        const amtVal = (line.Amount === '' || line.Amount === null || line.Amount === undefined) ? '' : Number(line.Amount).toFixed(2);
        const canRemove = lines.length > 1;
        return `
          <div class="border border-slate-200 rounded-xl p-3 bg-slate-50/70 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-slate-700 text-[11px]">Split Line ${letter} ${line.Txn_ID ? `<span class="font-mono-num text-[9px] text-slate-400 font-normal">(${line.Txn_ID})</span>` : ''}</span>
              <div class="flex items-center gap-2">
                <button type="button" onclick="fillSplitRowRemainder(${i})" class="px-2 py-0.5 rounded bg-indigo-100 hover:bg-indigo-200 text-indigo-800 font-bold text-[10px] transition" title="Fill remaining unallocated balance into this line">Fill Rem</button>
                ${canRemove ? `<button type="button" onclick="removeSplitEditorRow(${i})" class="text-slate-400 hover:text-rose-600 font-bold text-base leading-none" title="Remove this line">&times;</button>` : ''}
              </div>
            </div>
            <div class="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <select id="splitLineGrp_${i}" class="sm:col-span-4 border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs" onchange="handleSplitLineGroupChange(${i}, this.value)">${grpOpts}</select>
              <select id="splitLineCat_${i}" class="sm:col-span-4 border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs" onchange="handleSplitLineCatChange(${i}, this.value)"></select>
              <input id="splitLineAmt_${i}" type="number" step="0.01" value="${amtVal}" placeholder="Amount..." class="sm:col-span-4 border border-slate-300 bg-white rounded px-2.5 py-1.5 text-xs font-mono-num text-right font-bold" oninput="handleSplitLineAmtInput(${i}, this.value)" />
            </div>
          </div>
        `;
    }).join('');

    lines.forEach((line, i) => {
        updateCategoryDropdown(`splitLineCat_${i}`, line.Group_ID, line.Category_ID || '');
        const catSel = document.getElementById(`splitLineCat_${i}`);
        if (catSel && !line.Category_ID && catSel.value) {
            line.Category_ID = catSel.value;
        }
    });

    updateSplitEditorSummary();
}

function handleSplitLineGroupChange(i, grpId) {
    if (!splitEditorState || !splitEditorState.lines[i]) return;
    splitEditorState.lines[i].Group_ID = grpId;
    splitEditorState.lines[i].Category_ID = '';
    updateCategoryDropdown(`splitLineCat_${i}`, grpId, '');
    const catSel = document.getElementById(`splitLineCat_${i}`);
    if (catSel && catSel.value) splitEditorState.lines[i].Category_ID = catSel.value;
    updateSplitEditorSummary();
}

function handleSplitLineCatChange(i, catId) {
    if (!splitEditorState || !splitEditorState.lines[i]) return;
    splitEditorState.lines[i].Category_ID = catId || '';
    updateSplitEditorSummary();
}

function handleSplitLineAmtInput(i, rawVal) {
    if (!splitEditorState || !splitEditorState.lines[i]) return;
    splitEditorState.lines[i].Amount = rawVal === '' ? '' : parseFloat(rawVal);
    if (splitEditorState.mode === 'new' && splitEditorState.lines.length === 2 && i === 0 && rawVal !== '' && !isNaN(parseFloat(rawVal))) {
        const remCents = splitEditorState.origTotalCents - toCents(rawVal);
        splitEditorState.lines[1].Amount = fromCents(remCents);
        const el2 = document.getElementById(`splitLineAmt_${1}`);
        if (el2) el2.value = fromCents(remCents).toFixed(2);
    }
    updateSplitEditorSummary();
}

function fillSplitRowRemainder(i) {
    if (!splitEditorState || !splitEditorState.lines[i]) return;
    const otherCents = splitEditorState.lines.reduce((sum, l, idx) => idx === i ? sum : sum + toCents(l.Amount), 0);
    const remCents = splitEditorState.origTotalCents - otherCents;
    splitEditorState.lines[i].Amount = fromCents(remCents);
    const el = document.getElementById(`splitLineAmt_${i}`);
    if (el) el.value = fromCents(remCents).toFixed(2);
    updateSplitEditorSummary();
}

function addSplitEditorRow() {
    if (!splitEditorState) return;
    const base = splitEditorState.baseTxn;
    const lastGrp = splitEditorState.lines.length ? splitEditorState.lines[splitEditorState.lines.length - 1].Group_ID : (base.Group_ID || '');
    splitEditorState.lines.push({
        Txn_ID: '',
        Group_ID: lastGrp,
        Category_ID: '',
        Amount: '',
        Merchant: base.Merchant,
        Include: base.Include || '1'
    });
    renderSplitEditorRows();
}

function removeSplitEditorRow(i) {
    if (!splitEditorState || splitEditorState.lines.length <= 1) return;
    splitEditorState.lines.splice(i, 1);
    renderSplitEditorRows();
}

function updateSplitEditorSummary() {
    if (!splitEditorState) return;
    const lines = splitEditorState.lines;
    const allocatedCents = lines.reduce((sum, l) => sum + toCents(l.Amount), 0);
    const unallocCents = splitEditorState.origTotalCents - allocatedCents;

    document.getElementById('splitAllocatedTotal').textContent = fmtCurrency(fromCents(allocatedCents));
    const badge = document.getElementById('splitUnallocatedBadge');
    const isBalanced = unallocCents === 0;
    badge.textContent = isBalanced ? 'Unallocated: $0.00 ✓' : `Unallocated: ${fmtCurrency(fromCents(unallocCents), true)}`;
    badge.className = isBalanced
        ? 'px-3 py-1.5 rounded-lg font-mono-num font-extrabold text-xs bg-emerald-100 text-emerald-900 border border-emerald-300 shrink-0'
        : 'px-3 py-1.5 rounded-lg font-mono-num font-extrabold text-xs bg-rose-100 text-rose-800 border border-rose-300 shrink-0';

    const minLinesOk = splitEditorState.mode === 'group' ? lines.length >= 1 : lines.length >= 2;
    const allLinesValid = minLinesOk && lines.every(l => {
        if (!l.Group_ID) return false;
        const cents = toCents(l.Amount);
        if (cents === 0) return false;
        const grp = db.groups.find(g => g.Group_ID === l.Group_ID);
        const validGcs = db.group_category.filter(gc => gc.Group_ID === l.Group_ID);
        if (!l.Category_ID && validGcs.length > 0 && !(grp && grp.Goal === 'Yes')) return false;
        return true;
    });

    const saveBtn = document.getElementById('saveSplitBtn');
    if (saveBtn) {
        saveBtn.disabled = !(isBalanced && allLinesValid);
        saveBtn.textContent = (splitEditorState.mode === 'group' && lines.length === 1)
            ? 'Save & Collapse to Single Transaction'
            : `Save Split (${lines.length} Lines)`;
    }
}

function processSplitTransaction() {
    if (!splitEditorState) return;
    const state = splitEditorState;
    const lines = state.lines;

    const allocatedCents = lines.reduce((sum, l) => sum + toCents(l.Amount), 0);
    if (allocatedCents !== state.origTotalCents) {
        return alert('Split lines must add up to the exact Original Anchor Total (Unallocated must be $0.00).');
    }

    const base = state.baseTxn;
    const baseIdClean = String(base.Txn_ID || ('T' + Math.floor(Math.random() * 10000))).replace(/(?:-[A-Z])+$/, '');

    // Case 1: Editing an existing split group and reduced cleanly to 1 balanced line -> collapse to standard single transaction
    if (state.mode === 'group' && lines.length === 1) {
        pushUndoSnapshot(`Collapsed split "${base.Merchant || 'Transaction'}" to single line`);
        const firstIdx = db.transactions.findIndex(t => t.Split_Group_ID === state.splitGroupId);
        const single = lines[0];
        const collapsedTxn = {
            ...base,
            Txn_ID: baseIdClean,
            Amount: fromCents(toCents(single.Amount)),
            Group_ID: single.Group_ID,
            Category_ID: single.Category_ID || '',
            Merchant: single.Merchant || base.Merchant,
            Include: single.Include || '1'
        };
        delete collapsedTxn.Split_Group_ID;

        db.transactions = db.transactions.filter(t => t.Split_Group_ID !== state.splitGroupId);
        const insertAt = firstIdx >= 0 ? Math.min(firstIdx, db.transactions.length) : db.transactions.length;
        db.transactions.splice(insertAt, 0, collapsedTxn);
        db.split_groups = (db.split_groups || []).filter(sg => sg.Split_Group_ID !== state.splitGroupId);

        bulkSelectedIds.clear();
        saveDataToLocal(); closeSplitModal(); renderAll(); switchTab('ledger');
        return;
    }

    if (lines.length < 2) {
        return alert('A split transaction requires at least 2 lines.');
    }

    pushUndoSnapshot(`${state.mode === 'new' ? 'Split' : 'Updated split'} "${base.Merchant || 'Transaction'}" (${lines.length} lines)`);

    let sgId = state.splitGroupId;
    if (!sgId) {
        sgId = 'SG_' + Math.random().toString(36).substr(2, 7).toUpperCase();
        if (!Array.isArray(db.split_groups)) db.split_groups = [];
        db.split_groups.push({
            Split_Group_ID: sgId,
            Original_Total: fromCents(state.origTotalCents),
            Date: base.Date || '',
            Account_ID: base.Account_ID || '',
            Merchant: base.Merchant || ''
        });
    } else {
        const sg = getSplitGroup(sgId);
        if (sg) sg.Original_Total = fromCents(state.origTotalCents);
    }

    const usedIds = new Set();
    const newTxns = lines.map((line, i) => {
        const suffix = String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : '');
        let txnId = line.Txn_ID && !usedIds.has(line.Txn_ID) ? line.Txn_ID : `${baseIdClean}-${suffix}`;
        while (usedIds.has(txnId)) txnId += 'X';
        usedIds.add(txnId);
        return {
            ...base,
            Txn_ID: txnId,
            Amount: fromCents(toCents(line.Amount)),
            Group_ID: line.Group_ID,
            Category_ID: line.Category_ID || '',
            Merchant: line.Merchant || base.Merchant,
            Include: line.Include || '1',
            Split_Group_ID: sgId
        };
    });

    if (state.mode === 'new') {
        db.transactions.splice(state.sourceTxnIdx, 1, ...newTxns);
    } else {
        const firstIdx = db.transactions.findIndex(t => t.Split_Group_ID === sgId);
        db.transactions = db.transactions.filter(t => t.Split_Group_ID !== sgId);
        const insertAt = firstIdx >= 0 ? Math.min(firstIdx, db.transactions.length) : db.transactions.length;
        db.transactions.splice(insertAt, 0, ...newTxns);
    }

    bulkSelectedIds.clear();
    saveDataToLocal(); closeSplitModal(); renderAll(); switchTab('ledger');
}

// --- ACCOUNT, TODO, BUDGET & GOAL CRUD ---
