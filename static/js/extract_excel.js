"use strict";

/* ══════════════════════════════════════
   STATE
   ══════════════════════════════════════ */
let jsonHeaders = [], jsonRows = [];
let excelHeaders = [], excelRows = [];
let jsonColIdx = null, jsonValues = [];
let displayValues = [], rawValues = [];
let selectedRows = new Set();
let activeModal = null;
let selectedCells = new Map();
let isDragging = false;
let dragStart = null, dragEnd = null;
let dragPreview = new Set();

/* ══════════════════════════════════════
   DOM REFS
   ══════════════════════════════════════ */
var $jsonSelect     = document.getElementById('jsonColSelect');
var $jsonPreviewSec = document.getElementById('jsonPreviewSection');
var $jsonColTitle   = document.getElementById('jsonColTitle');
var $jsonPreview    = document.getElementById('jsonPreview');
var $jsonCount      = document.getElementById('jsonCount');
var $extractedSec   = document.getElementById('extractedSection');
var $extractedList  = document.getElementById('extractedList');
var $extractedCount = document.getElementById('extractedCount');
var $mergeToolbar   = document.getElementById('mergeToolbar');
var $autoMerge      = document.getElementById('autoMergeBtn');
var $mergeSelected  = document.getElementById('mergeSelectedBtn');
var $splitSelected  = document.getElementById('splitSelectedBtn');
var $deleteSelected = document.getElementById('deleteSelectedBtn');
var $inheritBtn     = document.getElementById('inheritBtn');
var $undoMerge      = document.getElementById('undoMergeBtn');
var $compareSec     = document.getElementById('compareSection');
var $compareBtn     = document.getElementById('compareBtn');
var $clearAllBtn    = document.getElementById('clearAllBtn');
var $clearSelBtn    = document.getElementById('clearSelBtn');
var $excelTable     = document.getElementById('excelTable');
var $excelHead      = document.getElementById('excelHead');
var $excelBody      = document.getElementById('excelBody');
var $excelLoading   = document.getElementById('excelLoading');
var $excelInfo      = document.getElementById('excelInfo');
var $selectionInfo  = document.getElementById('selectionInfo');
var $mergeNBtn = document.getElementById('mergeNBtn');
var $insertEmpty = document.getElementById('insertEmptyBtn');

// Log what we found
console.log('splitSelectedBtn:', $splitSelected);
console.log('deleteSelectedBtn:', $deleteSelected);

/* ══════════════════════════════════════
   INIT
   ══════════════════════════════════════ */
(async function() {
    await loadJsonTable();
    await loadExcelTable();

    // ★ Restore saved state (when coming back from compare)
    var restored = await restoreExcelState();
    if (restored) {
        console.log('[INIT] State restored from previous session');
    }
})();

/* ══════════════════════════════════════
   JSON
   ══════════════════════════════════════ */
async function loadJsonTable() {
    try {
        var r = await fetch('/api/json-table/' + SID);
        var d = await r.json();
        if (d.error) throw new Error(d.error);
        jsonHeaders = d.headers;
        jsonRows = d.rows;
        for (var i = 0; i < jsonHeaders.length; i++) {
            var o = document.createElement('option');
            o.value = i;
            o.textContent = jsonHeaders[i];
            $jsonSelect.appendChild(o);
        }
    } catch (e) { console.error(e); }
}

$jsonSelect.addEventListener('change', async function() {
    var v = $jsonSelect.value;
    if (v === '') {
        jsonColIdx = null; jsonValues = [];
        $jsonPreviewSec.style.display = 'none';
        $extractedSec.style.display = 'none';
        $compareSec.style.display = 'none';
        return;
    }
    jsonColIdx = parseInt(v);
    try {
        var r = await fetch('/api/select-column/' + SID, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ column_index: jsonColIdx }),
        });
        var d = await r.json();
        if (d.error) throw new Error(d.error);
        jsonValues = d.column_values;
        displayValues = []; rawValues = [];
        selectedRows.clear();
        clearAllSelection();
        $jsonColTitle.textContent = d.column_name;
        $jsonCount.textContent = jsonValues.length + ' rows';
        $jsonPreviewSec.style.display = 'block';
        renderJsonPreview();
        $extractedSec.style.display = 'block';
        renderExtracted();
    } catch (e) { console.error(e); }
});

function renderJsonPreview() {
    var h = '<table class="mini-table"><thead><tr><th>#</th><th>' +
        esc($jsonColTitle.textContent) + '</th></tr></thead><tbody>';
    for (var i = 0; i < jsonValues.length; i++) {
        h += '<tr><td>' + (i + 1) + '</td><td>' + esc(jsonValues[i]) + '</td></tr>';
    }
    $jsonPreview.innerHTML = h + '</tbody></table>';
}

/* ══════════════════════════════════════
   EXCEL TABLE — SERVER-SIDE PAGINATION
   ══════════════════════════════════════ */
var totalExcelRows = 0;
var isPaginated = false;
var serverPage = 0;
var serverPageSize = 200;
var excelPageOffset = 0;

async function loadExcelTable() {
    try {
        $excelLoading.innerHTML = '<div class="spinner"></div><p>Loading…</p>';
        // ★ ALWAYS request page 0 — never fetch all rows at once
        var r = await fetch('/api/excel-table/' + SID + '?page=0&page_size=' + serverPageSize);
        var d = await r.json();
        if (d.error) throw new Error(d.error);
        excelHeaders = d.headers || [];
        excelRows = d.rows || [];
        totalExcelRows = d.total_rows || excelRows.length;
        isPaginated = totalExcelRows > serverPageSize;
        serverPage = 0;
        excelPageOffset = 0;

        renderExcelTable();
        $excelLoading.style.display = 'none';
        $excelTable.style.display = 'table';
        $excelInfo.textContent = totalExcelRows + ' rows × ' + excelHeaders.length + ' cols';
        if (isPaginated) $excelInfo.textContent += ' (showing ' + excelRows.length + ')';
    } catch (e) {
        if (serverPageSize > 50) {
            console.warn('Retrying with smaller page...');
            serverPageSize = 50;
            return loadExcelTable();
        }
        $excelLoading.innerHTML = '<p style="color:#f87171">Error: ' + e.message + '</p>';
    }
}

async function loadExcelPage(page) {
    try {
        var r = await fetch('/api/excel-table/' + SID + '?page=' + page + '&page_size=' + serverPageSize);
        var d = await r.json();
        if (d.error) throw new Error(d.error);
        excelRows = d.rows;
        serverPage = d.page;
        excelPageOffset = d.start_row || (page * serverPageSize);
        renderExcelPageBody();
        updateExcelPagination();
    } catch (e) {
        console.error('Load page error:', e);
    }
}

/* ══════════════════════════════════════
   EXCEL TABLE — PAGINATED RENDERING
   ══════════════════════════════════════ */
function renderExcelTable() {
    var head = '<tr><th class="ex-row-num-th">#</th>';
    for (var ci = 0; ci < excelHeaders.length; ci++) {
        head += '<th class="ex-col-header" data-col="' + ci + '">' + esc(excelHeaders[ci]) + '</th>';
    }
    $excelHead.innerHTML = head + '</tr>';

    renderExcelPageBody();

    // Column header click
    var headers = $excelHead.querySelectorAll('.ex-col-header');
    for (var i = 0; i < headers.length; i++) {
        headers[i].addEventListener('click', function(e) {
            if (jsonColIdx === null) { alert('Select a JSON column first'); return; }
            selectEntireColumn(parseInt(this.dataset.col), e.ctrlKey || e.metaKey);
        });
    }

    wireDragSelection();
    updateExcelPagination();
}

function renderExcelPageBody() {
    var body = '';
    for (var i = 0; i < excelRows.length; i++) {
        var ri = excelPageOffset + i;  // ★ absolute row index
        body += '<tr data-row="' + ri + '"><td class="ex-row-num">' + (ri + 1) + '</td>';
        var row = excelRows[i] || [];
        for (var ci = 0; ci < Math.max(row.length, excelHeaders.length); ci++) {
            var val = ci < row.length ? row[ci] : '';
            var key = ri + '-' + ci;
            var cls = 'ex-cell';
            if (selectedCells.has(key)) cls += ' ex-cell-selected';
            body += '<td class="' + cls + '" data-row="' + ri + '" data-col="' + ci + '">' +
                esc(val) + '</td>';
        }
        body += '</tr>';
    }
    $excelBody.innerHTML = body;
    updateCellHighlights();
}

function updateExcelPagination() {
    var bar = document.getElementById('excelPagination');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'excelPagination';
        bar.style.cssText = 'display:flex;align-items:center;gap:0.5rem;padding:0.4rem 0.6rem;' +
            'background:var(--bg-secondary);border-top:1px solid var(--border);font-size:0.82rem;flex-shrink:0;';
        var statusBar = document.getElementById('excelStatusBar');
        if (statusBar) statusBar.parentNode.insertBefore(bar, statusBar);
    }

    var totalPages = Math.max(1, Math.ceil(totalExcelRows / serverPageSize));
    var start = excelPageOffset + 1;
    var end = Math.min(excelPageOffset + excelRows.length, totalExcelRows);

    bar.innerHTML =
        '<button class="btn-small" id="exPgFirst" ' + (serverPage <= 0 ? 'disabled' : '') + '>⏮</button>' +
        '<button class="btn-small" id="exPgPrev" ' + (serverPage <= 0 ? 'disabled' : '') + '>←</button>' +
        '<span>Rows ' + start + '–' + end + ' of ' + totalExcelRows + '</span>' +
        '<button class="btn-small" id="exPgNext" ' + (serverPage >= totalPages - 1 ? 'disabled' : '') + '>→</button>' +
        '<button class="btn-small" id="exPgLast" ' + (serverPage >= totalPages - 1 ? 'disabled' : '') + '>⏭</button>' +
        '<span style="color:var(--text-muted)">(Page ' + (serverPage + 1) + '/' + totalPages + ')</span>' +
        '<span style="flex:1"></span>' +
        '<label style="font-size:0.78rem">Rows/page: <select id="exPgSize" style="background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;padding:1px 3px">' +
            '<option value="100"' + (serverPageSize === 100 ? ' selected' : '') + '>100</option>' +
            '<option value="200"' + (serverPageSize === 200 ? ' selected' : '') + '>200</option>' +
            '<option value="500"' + (serverPageSize === 500 ? ' selected' : '') + '>500</option>' +
            '<option value="1000"' + (serverPageSize === 1000 ? ' selected' : '') + '>1000</option>' +
        '</select></label>';

    document.getElementById('exPgFirst').onclick = function() { loadExcelPage(0); };
    document.getElementById('exPgPrev').onclick = function() { if (serverPage > 0) loadExcelPage(serverPage - 1); };
    document.getElementById('exPgNext').onclick = function() { if (serverPage < totalPages - 1) loadExcelPage(serverPage + 1); };
    document.getElementById('exPgLast').onclick = function() { loadExcelPage(totalPages - 1); };
    document.getElementById('exPgSize').onchange = function() {
        serverPageSize = parseInt(this.value);
        loadExcelPage(0);
    };
}

/* ══════════════════════════════════════
   DRAG TO SELECT
   ══════════════════════════════════════ */
var lastClickedCell = null;  // ★ Track last clicked cell for Shift+click range

function wireDragSelection() {
    $excelBody.style.userSelect = 'none';

    $excelBody.addEventListener('mousedown', function(e) {
        var cell = e.target.closest('.ex-cell');
        if (!cell) return;
        if (jsonColIdx === null) { alert('Select a JSON column first'); return; }
        e.preventDefault();

        var row = parseInt(cell.dataset.row);
        var col = parseInt(cell.dataset.col);
        var key = row + '-' + col;

        // ★ Ctrl/Cmd+click: toggle single cell
        if (e.ctrlKey || e.metaKey) {
            if (selectedCells.has(key)) {
                selectedCells.delete(key);
            } else {
                selectedCells.set(key, {
                    row: row, col: col,
                    value: (excelRows[row] && excelRows[row][col]) || '',
                    colName: excelHeaders[col] || '',
                });
            }
            lastClickedCell = { row: row, col: col };
            updateCellHighlights();
            syncSelectionToExtracted();
            return;
        }

        // ★ Shift+click: extend range from last click to here
        if (e.shiftKey && lastClickedCell) {
            var r1 = Math.min(lastClickedCell.row, row);
            var r2 = Math.max(lastClickedCell.row, row);
            var c1 = Math.min(lastClickedCell.col, col);
            var c2 = Math.max(lastClickedCell.col, col);
            for (var r = r1; r <= r2; r++) {
                for (var c = c1; c <= c2; c++) {
                    var k = r + '-' + c;
                    if (!selectedCells.has(k)) {
                        selectedCells.set(k, {
                            row: r, col: c,
                            value: (excelRows[r] && excelRows[r][c]) || '',
                            colName: excelHeaders[c] || '',
                        });
                    }
                }
            }
            updateCellHighlights();
            syncSelectionToExtracted();
            return;
        }

        // ★ Plain click: start drag — ACCUMULATE (don't clear previous)
        isDragging = true;
        dragStart = { row: row, col: col };
        dragEnd = { row: row, col: col };
        dragPreview.clear();
        lastClickedCell = { row: row, col: col };
        updateDragPreview();
    });

    document.addEventListener('mousemove', function(e) {
        if (!isDragging) return;
        var el = document.elementFromPoint(e.clientX, e.clientY);
        var cell = el ? el.closest('.ex-cell') : null;
        if (!cell) return;
        dragEnd = { row: parseInt(cell.dataset.row), col: parseInt(cell.dataset.col) };
        updateDragPreview();
    });

    document.addEventListener('mouseup', function() {
        if (!isDragging) return;
        isDragging = false;
        // ★ Add drag preview to existing selection (accumulate)
        dragPreview.forEach(function(key) {
            var parts = key.split('-');
            var r = parseInt(parts[0]), c = parseInt(parts[1]);
            selectedCells.set(key, {
                row: r, col: c,
                value: (excelRows[r] && excelRows[r][c]) || '',
                colName: excelHeaders[c] || '',
            });
        });
        dragPreview.clear();
        updateCellHighlights();
        syncSelectionToExtracted();
    });
}

function updateDragPreview() {
    if (!dragStart || !dragEnd) return;
    dragPreview.clear();
    var r1 = Math.min(dragStart.row, dragEnd.row);
    var r2 = Math.max(dragStart.row, dragEnd.row);
    var c1 = Math.min(dragStart.col, dragEnd.col);
    var c2 = Math.max(dragStart.col, dragEnd.col);
    for (var r = r1; r <= r2; r++) {
        for (var c = c1; c <= c2; c++) {
            dragPreview.add(r + '-' + c);
        }
    }
    updateCellHighlights();
    var count = (r2 - r1 + 1) * (c2 - c1 + 1);
    $selectionInfo.textContent = isDragging ?
        'Selecting ' + count + ' cells' :
        (selectedCells.size > 0 ? selectedCells.size + ' cells selected' : '');
}

async function selectEntireColumn(ci, additive) {
    // ★ Check if entire column is already selected
    var allSelected = true;
    for (var r = 0; r < totalExcelRows; r++) {
        if (!selectedCells.has(r + '-' + ci)) { allSelected = false; break; }
    }

    if (allSelected) {
        // Toggle off: deselect entire column
        for (var r = 0; r < totalExcelRows; r++) {
            selectedCells.delete(r + '-' + ci);
        }
        lastClickedCell = { row: 0, col: ci };
        updateCellHighlights();
        syncSelectionToExtracted();
        return;
    }

    if (!additive) {
        selectedCells.clear();
    }

    // ★ For large paginated files, fetch the full column from server
    var colValues = null;
    if (isPaginated || totalExcelRows > excelRows.length) {
        try {
            $selectionInfo.textContent = 'Loading column data...';
            var r = await fetch('/api/excel-column/' + SID + '/' + ci);
            var d = await r.json();
            if (!d.error) colValues = d.values;
        } catch (e) { console.error('Column fetch error:', e); }
    }

    for (var r = 0; r < totalExcelRows; r++) {
        var k = r + '-' + ci;
        var val = '';
        if (colValues) {
            val = colValues[r] || '';
        } else {
            var localIdx = r - excelPageOffset;
            if (localIdx >= 0 && localIdx < excelRows.length && excelRows[localIdx]) {
                val = excelRows[localIdx][ci] || '';
            }
        }
        selectedCells.set(k, {
            row: r, col: ci,
            value: val,
            colName: excelHeaders[ci] || '',
        });
    }

    lastClickedCell = { row: 0, col: ci };
    updateCellHighlights();
    syncSelectionToExtracted();
}

function updateCellHighlights() {
    var cells = $excelBody.querySelectorAll('.ex-cell');
    for (var i = 0; i < cells.length; i++) {
        var td = cells[i];
        var key = td.dataset.row + '-' + td.dataset.col;
        td.classList.toggle('ex-cell-selected', selectedCells.has(key));
        td.classList.toggle('ex-cell-dragging', dragPreview.has(key) && !selectedCells.has(key));
    }
    var ths = $excelHead.querySelectorAll('.ex-col-header');
    for (var i = 0; i < ths.length; i++) {
        var ci = parseInt(ths[i].dataset.col);
        var has = false;
        selectedCells.forEach(function(v) { if (v.col === ci) has = true; });
        if (!has) dragPreview.forEach(function(k) { if (k.endsWith('-' + ci)) has = true; });
        ths[i].classList.toggle('ex-col-active', has);
    }
    $selectionInfo.textContent = selectedCells.size > 0 ? selectedCells.size + ' cells selected' : '';
}

function clearAllSelection() {
    selectedCells.clear();
    dragPreview.clear();
    isDragging = false;
    updateCellHighlights();
}

$clearSelBtn.addEventListener('click', function() {
    clearAllSelection();
    displayValues = []; rawValues = [];
    selectedRows.clear();
    renderExtracted();
});

function syncSelectionToExtracted() {
    var sorted = Array.from(selectedCells.values()).sort(function(a, b) {
        return a.row !== b.row ? a.row - b.row : a.col - b.col;
    });
    displayValues = sorted.map(function(c) {
        return { text: c.value, excelRow: c.row + 1, excelCol: c.col, colName: c.colName, bbox: null, page_num: null };
    });
    rawValues = displayValues.map(function(v) { return Object.assign({}, v); });
    selectedRows.clear();
    renderExtracted();
}

/* ══════════════════════════════════════
   BUTTON STATE UPDATE
   ══════════════════════════════════════ */
function updateAllButtons() {
    var count = selectedRows.size;
    console.log('updateAllButtons called, selectedRows:', count);

    if ($mergeSelected) $mergeSelected.disabled = count < 2;
    if ($inheritBtn) $inheritBtn.disabled = count !== 1;
    if ($splitSelected) $splitSelected.disabled = count < 1;
    if ($deleteSelected) $deleteSelected.disabled = count < 1;
    if ($mergeNBtn) $mergeNBtn.disabled = count < 2;
}

/* ══════════════════════════════════════
   MERGE
   ══════════════════════════════════════ */
$autoMerge.addEventListener('click', function() {
    var t = jsonValues.length, s = displayValues;
    if (s.length <= t) return;
    var m = [], gs = s.length / t, idx = 0;
    for (var g = 0; g < t; g++) {
        var st = idx, en = Math.min(s.length, Math.round((g + 1) * gs));
        m.push(mergeItems(s.slice(st, en)));
        idx = en;
    }
    displayValues = m; selectedRows.clear(); renderExtracted();
});

$mergeSelected.addEventListener('click', function() {
    if (selectedRows.size < 2) return;
    var indices = Array.from(selectedRows).sort(function(a, b) { return a - b; });
    for (var i = 1; i < indices.length; i++) {
        if (indices[i] !== indices[i - 1] + 1) return;
    }
    var first = indices[0];
    var items = indices.map(function(i) { return displayValues[i]; });
    var nl = [];
    for (var i = 0; i < displayValues.length; i++) {
        if (i === first) nl.push(mergeItems(items));
        else if (indices.indexOf(i) === -1) nl.push(displayValues[i]);
    }
    displayValues = nl; selectedRows.clear(); renderExtracted();
});

$undoMerge.addEventListener('click', function() {
    displayValues = rawValues.map(function(v) { return Object.assign({}, v); });
    selectedRows.clear(); renderExtracted();
});

function mergeItems(items) {
    return {
        text: items.map(function(v) { return v.text; }).join(' '),
        excelRow: items.map(function(v) { return v.excelRow; }).join('+'),
        colName: items[0] ? items[0].colName : '', bbox: null, page_num: null,
    };
}

/* ══════════════════════════════════════
   BULK DELETE
   ══════════════════════════════════════ */
$deleteSelected.addEventListener('click', function() {
    var count = selectedRows.size;
    if (count === 0) return;
    if (!confirm('Delete ' + count + ' selected row' + (count > 1 ? 's' : '') + '?')) return;
    var indices = Array.from(selectedRows).sort(function(a, b) { return b - a; });
    for (var i = 0; i < indices.length; i++) {
        displayValues.splice(indices[i], 1);
    }
    selectedRows.clear();
    renderExtracted();
});

/* ══════════════════════════════════════
   BULK SPLIT
   ══════════════════════════════════════ */
$splitSelected.addEventListener('click', function() {
    var count = selectedRows.size;
    if (count === 0) return;
    var indices = Array.from(selectedRows).sort(function(a, b) { return a - b; });
    showBulkSplitModal(indices);
});

function showBulkSplitModal(indices) {
    closeAllModals();
    var count = indices.length;
    var samples = indices.slice(0, 3).map(function(i) { return displayValues[i].text; });
    var sampleHtml = samples.map(function(t) { return '<code>' + esc(t) + '</code>'; }).join(', ');
    if (count > 3) sampleHtml += ' … +' + (count - 3) + ' more';
    var selectedPart = null;

    var modal = createModal('✂️ Split ' + count + ' Row' + (count > 1 ? 's' : ''), '' +
        '<div class="split-preview"><strong>' + count + ' rows:</strong><br>' + sampleHtml + '</div>' +
        '<div class="split-form"><label>Delimiter:</label>' +
        '<input type="text" class="modal-input split-delim" id="bsDelim" value=" - " /></div>' +
        '<div class="split-form"><label>Keep which part:</label>' +
        '<div class="split-parts" id="bsParts"></div></div>' +
        '<div class="split-form" id="bsPreviewSec" style="display:none"><label>Preview:</label>' +
        '<div class="bulk-split-preview" id="bsPreview"></div></div>' +
        '<div class="modal-actions">' +
        '<button class="btn-small" id="bsCancel">Cancel</button>' +
        '<button class="btn-small btn-merge" id="bsApply" disabled>✂️ Split ' + count + ' Rows</button></div>'
    );

    var $d = modal.querySelector('#bsDelim');
    var $p = modal.querySelector('#bsParts');
    var $pv = modal.querySelector('#bsPreview');
    var $pvs = modal.querySelector('#bsPreviewSec');
    var $a = modal.querySelector('#bsApply');

    function upd() {
        var delim = $d.value;
        if (!delim) { $p.innerHTML = ''; $pvs.style.display = 'none'; $a.disabled = true; return; }

        var maxParts = 0;
        for (var i = 0; i < indices.length; i++) {
            var parts = displayValues[indices[i]].text.split(delim);
            if (parts.length > maxParts) maxParts = parts.length;
        }

        if (maxParts <= 1) {
            $p.innerHTML = '<em style="color:var(--text-muted)">Delimiter not found</em>';
            $pvs.style.display = 'none'; $a.disabled = true; return;
        }

        $p.innerHTML = '';
        for (var pp = 0; pp < maxParts; pp++) {
            (function(partIdx) {
                var btn = document.createElement('button');
                btn.className = 'split-part-btn' + (selectedPart === partIdx ? ' active' : '');
                btn.textContent = 'Part ' + (partIdx + 1);
                btn.addEventListener('click', function(e) {
                    e.stopPropagation();
                    selectedPart = partIdx;
                    upd();
                });
                $p.appendChild(btn);
            })(pp);

            if (pp < maxParts - 1) {
                var sep = document.createElement('span');
                sep.className = 'split-sep';
                sep.textContent = delim;
                $p.appendChild(sep);
            }
        }

        if (selectedPart !== null) {
            $pvs.style.display = 'block';
            var h = '<table class="mini-table"><thead><tr><th>Before</th><th></th><th>After</th></tr></thead><tbody>';
            var showCount = Math.min(5, indices.length);
            for (var i = 0; i < showCount; i++) {
                var orig = displayValues[indices[i]].text;
                var parts = orig.split(delim);
                var res = selectedPart < parts.length ? parts[selectedPart].trim() : orig;
                var changed = res !== orig;
                h += '<tr><td>' + esc(orig) + '</td><td>' + (changed ? '→' : '=') + '</td>' +
                    '<td style="color:' + (changed ? 'var(--green)' : 'var(--text-muted)') + '">' + esc(res) + '</td></tr>';
            }
            if (indices.length > 5) h += '<tr><td colspan="3" style="color:var(--text-muted)">… +' + (indices.length - 5) + ' more</td></tr>';
            $pv.innerHTML = h + '</tbody></table>';
            $a.disabled = false;
        } else {
            $pvs.style.display = 'none';
            $a.disabled = true;
        }
    }

    $d.addEventListener('input', function() { selectedPart = null; upd(); });
    upd();

    modal.querySelector('#bsCancel').addEventListener('click', function(e) { e.stopPropagation(); closeAllModals(); });
    $a.addEventListener('click', function(e) {
        e.stopPropagation();
        var delim = $d.value;
        if (selectedPart === null) return;
        var changed = 0;
        for (var i = 0; i < indices.length; i++) {
            var idx = indices[i];
            var parts = displayValues[idx].text.split(delim);
            if (selectedPart < parts.length) {
                var nt = parts[selectedPart].trim();
                if (nt !== displayValues[idx].text) {
                    displayValues[idx] = Object.assign({}, displayValues[idx], { text: nt });
                    changed++;
                }
            }
        }
        selectedRows.clear(); renderExtracted(); closeAllModals();
    });

    setTimeout(function() { $d.focus(); $d.select(); }, 50);
}


/* ══════════════════════════════════════
   MERGE EVERY N ROWS
   ══════════════════════════════════════ */
$mergeNBtn.addEventListener('click', function() {
    if (selectedRows.size < 2) return;
    var indices = Array.from(selectedRows).sort(function(a, b) { return a - b; });
    showMergeNModal(indices);
});

function showMergeNModal(indices) {
    closeAllModals();
    var total = indices.length;

    var modal = createModal('🔢 Merge Every N Rows',
        '<div class="split-preview">' +
            '<strong>' + total + ' rows selected</strong>' +
        '</div>' +
        '<div class="split-form">' +
            '<label>Merge every:</label>' +
            '<div class="merge-n-input-row">' +
                '<input type="number" class="modal-input merge-n-input" id="mergeNValue" value="2" min="2" max="' + total + '" />' +
                '<span class="merge-n-label">rows into 1</span>' +
            '</div>' +
        '</div>' +
        '<div class="merge-n-preview" id="mergeNPreview"></div>' +
        '<div class="modal-actions">' +
            '<button class="btn-small" id="mergeNCancel">Cancel</button>' +
            '<button class="btn-small btn-merge" id="mergeNApply">🔢 Apply Merge</button>' +
        '</div>'
    );

    var $nInput = modal.querySelector('#mergeNValue');
    var $preview = modal.querySelector('#mergeNPreview');

    function updatePreview() {
        var n = parseInt($nInput.value) || 2;
        if (n < 2) n = 2;
        var groups = Math.ceil(total / n);
        var leftover = total % n;

        var html = '<div class="merge-n-stats">' +
            '<span>📊 ' + total + ' rows ÷ ' + n + ' = <strong>' + groups + ' merged rows</strong></span>';
        if (leftover > 0) {
            html += '<br><span style="color:var(--yellow)">⚠️ Last group will have ' + leftover + ' row' + (leftover > 1 ? 's' : '') + '</span>';
        }
        html += '</div>';

        // Show first 3 groups as preview
        html += '<div class="merge-n-groups">';
        var previewGroups = Math.min(3, groups);
        for (var g = 0; g < previewGroups; g++) {
            var start = g * n;
            var end = Math.min(start + n, total);
            var groupIndices = indices.slice(start, end);
            var texts = groupIndices.map(function(i) { return displayValues[i].text; });
            var merged = texts.join(' ');

            html += '<div class="merge-n-group">' +
                '<div class="merge-n-from">';
            for (var t = 0; t < texts.length; t++) {
                html += '<span class="merge-n-chip">' + esc(texts[t]) + '</span>';
            }
            html += '</div>' +
                '<div class="merge-n-arrow">→</div>' +
                '<div class="merge-n-result"><code>' + esc(merged) + '</code></div>' +
            '</div>';
        }
        if (groups > 3) {
            html += '<div style="color:var(--text-muted);font-size:0.8rem;padding:0.3rem 0">… +' + (groups - 3) + ' more groups</div>';
        }
        html += '</div>';

        $preview.innerHTML = html;
    }

    $nInput.addEventListener('input', updatePreview);
    updatePreview();

    modal.querySelector('#mergeNCancel').addEventListener('click', function(e) {
        e.stopPropagation(); closeAllModals();
    });

    modal.querySelector('#mergeNApply').addEventListener('click', function(e) {
        e.stopPropagation();
        var n = parseInt($nInput.value) || 2;
        if (n < 2) return;

        // Build merged list
        var mergedItems = [];
        var untouchedBefore = [];
        var untouchedAfter = [];
        var indexSet = new Set(indices);

        // Separate: items before first selected, selected groups, items after last selected
        var firstIdx = indices[0];
        var lastIdx = indices[indices.length - 1];

        for (var i = 0; i < displayValues.length; i++) {
            if (i < firstIdx && !indexSet.has(i)) {
                untouchedBefore.push(displayValues[i]);
            } else if (i > lastIdx && !indexSet.has(i)) {
                untouchedAfter.push(displayValues[i]);
            }
        }

        // Merge selected in groups of N
        for (var g = 0; g < indices.length; g += n) {
            var groupEnd = Math.min(g + n, indices.length);
            var groupItems = [];
            for (var gi = g; gi < groupEnd; gi++) {
                groupItems.push(displayValues[indices[gi]]);
            }
            mergedItems.push(mergeItems(groupItems));
        }

        displayValues = untouchedBefore.concat(mergedItems).concat(untouchedAfter);
        selectedRows.clear();
        renderExtracted();
        closeAllModals();
    });

    setTimeout(function() { $nInput.focus(); $nInput.select(); }, 50);
}

/* ══════════════════════════════════════
   INHERIT / FILL DOWN
   ══════════════════════════════════════ */
$inheritBtn.addEventListener('click', function() {
    if (selectedRows.size !== 1) return;
    var idx = Array.from(selectedRows)[0];
    showFillDownModal(idx, displayValues[idx]);
});

function showFillDownModal(fromIdx, val) {
    closeAllModals();
    var maxRow = Math.max(displayValues.length, jsonValues.length);
    var modal = createModal('↓ Fill Down', '' +
        '<div class="split-preview"><strong>Value:</strong> <code>' + esc(val.text) + '</code><br><strong>From row:</strong> ' + (fromIdx + 1) + '</div>' +
        '<div class="split-form"><label>Fill to row:</label>' +
        '<input type="number" class="modal-input" id="fillToRow" value="' + maxRow + '" min="' + (fromIdx + 2) + '" max="999" /></div>' +
        '<div class="split-form"><label><input type="checkbox" id="fillOw" checked /> Overwrite existing</label></div>' +
        '<div class="fill-preview" id="fillPrev"></div>' +
        '<div class="modal-actions"><button class="btn-small" id="fillCancel">Cancel</button>' +
        '<button class="btn-small btn-merge" id="fillApply">Apply</button></div>'
    );
    var $to = modal.querySelector('#fillToRow');
    var $pr = modal.querySelector('#fillPrev');
    function upd() { $pr.innerHTML = 'Fill <strong>' + Math.max(0, parseInt($to.value || 0) - fromIdx - 1) + '</strong> rows'; }
    $to.addEventListener('input', upd); upd();
    modal.querySelector('#fillCancel').addEventListener('click', function(e) { e.stopPropagation(); closeAllModals(); });
    modal.querySelector('#fillApply').addEventListener('click', function(e) {
        e.stopPropagation();
        var to = parseInt($to.value), ow = modal.querySelector('#fillOw').checked;
        while (displayValues.length < to) displayValues.push({ text: '', excelRow: '—', bbox: null, page_num: null });
        for (var i = fromIdx + 1; i < to; i++) {
            if (ow || !displayValues[i].text) displayValues[i] = Object.assign({}, displayValues[i], { text: val.text });
        }
        selectedRows.clear(); renderExtracted(); closeAllModals();
    });
    setTimeout(function() { $to.focus(); $to.select(); }, 50);
}

/* ══════════════════════════════════════
   ROW ACTIONS MENU (single row)
   ══════════════════════════════════════ */
function showRowActions(idx, anchor) {
    closeAllModals();
    var menu = document.createElement('div');
    menu.className = 'row-action-menu';

    var actions = [
        { label: '✏️ Edit', fn: function() { showEditModal(idx); } },
        { label: '✂️ Split', fn: function() { showBulkSplitModal([idx]); } },
        { label: '↓ Fill Down', fn: function() { showFillDownModal(idx, displayValues[idx]); } },
        { label: '🗑️ Delete', fn: function() { displayValues.splice(idx, 1); selectedRows.clear(); renderExtracted(); } },
    ];

    for (var i = 0; i < actions.length; i++) {
        (function(action) {
            var btn = document.createElement('button');
            btn.textContent = action.label;
            btn.addEventListener('click', function(e) {
                e.stopPropagation();
                closeAllModals();
                action.fn();
            });
            menu.appendChild(btn);
        })(actions[i]);
    }

    var rect = anchor.getBoundingClientRect();
    menu.style.cssText = 'position:fixed;left:' + (rect.right + 4) + 'px;top:' + rect.top + 'px;z-index:9999';
    document.body.appendChild(menu);
    activeModal = menu;

    var mr = menu.getBoundingClientRect();
    if (mr.right > window.innerWidth) menu.style.left = (rect.left - mr.width - 4) + 'px';
    if (mr.bottom > window.innerHeight) menu.style.top = (window.innerHeight - mr.height - 8) + 'px';

    setTimeout(function() {
        var handler = function(e) {
            if (activeModal && !activeModal.contains(e.target)) closeAllModals();
            document.removeEventListener('click', handler);
        };
        document.addEventListener('click', handler);
    }, 100);
}

function showEditModal(idx) {
    var val = displayValues[idx];
    var modal = createModal('✏️ Edit', '' +
        '<input type="text" class="modal-input" id="editInput" value="' + escAttr(val.text) + '" />' +
        '<div class="modal-actions"><button class="btn-small" id="editCancel">Cancel</button>' +
        '<button class="btn-small btn-merge" id="editSave">💾 Save</button></div>'
    );
    modal.querySelector('#editCancel').addEventListener('click', function(e) { e.stopPropagation(); closeAllModals(); });
    modal.querySelector('#editSave').addEventListener('click', function(e) {
        e.stopPropagation();
        var t = modal.querySelector('#editInput').value.trim();
        if (t) { displayValues[idx] = Object.assign({}, displayValues[idx], { text: t }); renderExtracted(); }
        closeAllModals();
    });
    var inp = modal.querySelector('#editInput');
    inp.addEventListener('keydown', function(e) {
        if (e.key === 'Enter') modal.querySelector('#editSave').click();
        if (e.key === 'Escape') closeAllModals();
    });
    setTimeout(function() { inp.focus(); inp.select(); }, 50);
}

/* ══════════════════════════════════════
   MODALS
   ══════════════════════════════════════ */
function createModal(title, content) {
    closeAllModals();
    var ov = document.createElement('div');
    ov.className = 'modal-overlay';
    ov.innerHTML = '<div class="modal-card"><div class="modal-title">' + title + '</div>' + content + '</div>';
    ov.addEventListener('mousedown', function(e) { if (e.target === ov) closeAllModals(); });
    document.body.appendChild(ov);
    activeModal = ov;
    return ov;
}

function closeAllModals() {
    if (activeModal) { activeModal.remove(); activeModal = null; }
    var menus = document.querySelectorAll('.row-action-menu');
    for (var i = 0; i < menus.length; i++) menus[i].remove();
}

document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape' && activeModal) closeAllModals();
});

/* ══════════════════════════════════════
   RENDER EXTRACTED LIST
   ══════════════════════════════════════ */
function renderExtracted() {
    var changed = displayValues.length !== rawValues.length ||
        displayValues.some(function(v, i) { return rawValues[i] && v.text !== rawValues[i].text; });

    $mergeToolbar.style.display = displayValues.length > 0 ? 'flex' : 'none';
    $undoMerge.style.display = changed ? 'inline-flex' : 'none';

    if (displayValues.length === 0) {
        $extractedList.innerHTML = '<p class="empty-msg">Click or drag cells in Excel →</p>';
        $extractedCount.textContent = '';
        $compareSec.style.display = 'none';
        updateAllButtons();
        return;
    }

    var allChecked = displayValues.length > 0 && selectedRows.size === displayValues.length;

    var html = '<table class="mini-table extracted-table"><thead><tr>' +
        '<th class="sel-th"><input type="checkbox" id="selectAllCb" ' + (allChecked ? 'checked' : '') + ' title="Select all" /></th>' +
        '<th>#</th><th>Value</th><th>Row</th><th class="act-th"></th>' +
        '</tr></thead><tbody>';

    for (var i = 0; i < displayValues.length; i++) {
        var v = displayValues[i];
        var jv = i < jsonValues.length ? jsonValues[i] : null;
        var match = jv !== null ? roughMatch(v.text, jv) : false;
        var cls = '';
        if (jv !== null) cls = match ? 'ext-match' : 'ext-mismatch';
        if (selectedRows.has(i)) cls += ' row-selected';

        html += '<tr class="' + cls + '" data-idx="' + i + '">' +
            '<td class="sel-cell"><input type="checkbox" class="row-cb" ' + (selectedRows.has(i) ? 'checked' : '') + ' /></td>' +
            '<td>' + (i + 1) + '</td>' +
            '<td class="val-cell" title="' + escAttr(v.text) + '">' + esc(v.text) + '</td>' +
            '<td class="row-src">' + (v.excelRow || '—') + '</td>' +
            '<td class="act-cell"><button class="act-btn">⋮</button></td>' +
            '</tr>';
    }

    html += '</tbody></table>';
    $extractedList.innerHTML = html;

    // Count
    var diff = displayValues.length - jsonValues.length;
    var ct = displayValues.length + ' extracted · JSON: ' + jsonValues.length;
    if (diff > 0) ct += ' · <span class="count-mismatch">+' + diff + '</span>';
    else if (diff < 0) ct += ' · <span class="count-mismatch">' + diff + '</span>';
    else ct += ' · <span class="count-match">✓</span>';
    $extractedCount.innerHTML = ct;

    // ── Wire Select All ──
    var selectAllCb = document.getElementById('selectAllCb');
    selectAllCb.addEventListener('change', function() {
        var check = this.checked;
        for (var i = 0; i < displayValues.length; i++) {
            if (check) selectedRows.add(i);
            else selectedRows.delete(i);
        }
        // Update all row checkboxes
        var trs = $extractedList.querySelectorAll('tr[data-idx]');
        for (var i = 0; i < trs.length; i++) {
            var idx = parseInt(trs[i].dataset.idx);
            trs[i].querySelector('.row-cb').checked = selectedRows.has(idx);
            trs[i].classList.toggle('row-selected', selectedRows.has(idx));
        }
        updateAllButtons();
    });

    // ── Wire row checkboxes ──
    var trs = $extractedList.querySelectorAll('tr[data-idx]');
    for (var i = 0; i < trs.length; i++) {
        (function(tr) {
            var idx = parseInt(tr.dataset.idx);
            var cb = tr.querySelector('.row-cb');
            cb.addEventListener('change', function() {
                if (this.checked) selectedRows.add(idx);
                else selectedRows.delete(idx);
                tr.classList.toggle('row-selected', this.checked);
                selectAllCb.checked = selectedRows.size === displayValues.length;
                updateAllButtons();
            });
            tr.querySelector('.act-btn').addEventListener('click', function(e) {
                e.stopPropagation();
                showRowActions(idx, e.target);
            });
        })(trs[i]);
    }

    updateAllButtons();
    $compareSec.style.display = 'block';
}

function roughMatch(a, b) {
    var sa = String(a || '').trim();
    var sb = String(b || '').trim();
    if (sa === sb) return true;
    if (sa.toLowerCase() === sb.toLowerCase()) return true;
    return false;
}

/* ══════════════════════════════════════
   STATE SAVE / RESTORE
   ══════════════════════════════════════ */
async function saveExcelState() {
    try {
        // ★ Save selection state so we can restore when coming back from compare
        var cellEntries = [];
        selectedCells.forEach(function(val, key) {
            cellEntries.push({ key: key, row: val.row, col: val.col });
        });
        await fetch('/api/save-state/' + SID, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                excelDisplayValues: displayValues,
                excelJsonColIdx: jsonColIdx,
                excelJsonColName: $jsonColTitle ? $jsonColTitle.textContent : '',
                excelJsonValues: jsonValues,
                excelSelectedCells: cellEntries,
            }),
        });
        console.log('[STATE] Saved excel state: ' + displayValues.length + ' values');
    } catch (e) { console.error('Save state error:', e); }
}

async function restoreExcelState() {
    try {
        var r = await fetch('/api/load-state/' + SID);
        var state = await r.json();
        if (!state.hasState || state.excelJsonColIdx === undefined || state.excelJsonColIdx === null) return false;

        // ★ Restore JSON column selection
        jsonColIdx = state.excelJsonColIdx;
        jsonValues = state.excelJsonValues || [];
        $jsonSelect.value = jsonColIdx;
        $jsonColTitle.textContent = state.excelJsonColName || '';
        $jsonCount.textContent = jsonValues.length + ' rows';
        $jsonPreviewSec.style.display = 'block';
        renderJsonPreview();

        // ★ Restore extracted values
        displayValues = state.excelDisplayValues || [];
        rawValues = displayValues.map(function(v) { return Object.assign({}, v); });

        // ★ Restore cell highlights
        selectedCells.clear();
        var savedCells = state.excelSelectedCells || [];
        for (var i = 0; i < savedCells.length; i++) {
            var sc = savedCells[i];
            selectedCells.set(sc.key, {
                row: sc.row, col: sc.col,
                value: (excelRows[sc.row] && excelRows[sc.row][sc.col]) || '',
                colName: excelHeaders[sc.col] || '',
            });
        }
        updateCellHighlights();

        $extractedSec.style.display = 'block';
        selectedRows.clear();
        renderExtracted();

        console.log('[STATE] Restored: ' + displayValues.length + ' values, ' + selectedCells.size + ' cells');
        return true;
    } catch (e) {
        console.log('[STATE] No saved state:', e.message);
        return false;
    }
}

/* ══════════════════════════════════════
   CLEAR ALL
   ══════════════════════════════════════ */
$clearAllBtn.addEventListener('click', function() {
    if (!confirm('Clear all?')) return;
    clearAllSelection();
    displayValues = []; rawValues = [];
    selectedRows.clear();
    renderExtracted();
});

/* ══════════════════════════════════════
   COMPARE
   ══════════════════════════════════════ */
$compareBtn.addEventListener('click', async function() {
    // ★ Save state before navigating
    await saveExcelState();
    try {
        await fetch('/api/merge-rows/' + SID, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ merged_values: displayValues }),
        });
    } catch (e) { console.error(e); }
    window.location.href = '/compare/' + SID;
});

/* ══════════════════════════════════════
   UTILITY
   ══════════════════════════════════════ */
function esc(s) {
    var d = document.createElement('div');
    d.textContent = s || '';
    return d.innerHTML;
}

function escAttr(s) {
    return String(s || '').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

console.log('✅ extract_excel.js loaded — all buttons wired');