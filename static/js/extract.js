"use strict";

/* ══════════════════════════════════════
   STATE
   ══════════════════════════════════════ */
var currentPage = 1, zoom = 1.0, imgNatW = 0, imgNatH = 0;
var pageDims = {}, pageRotation = {};
var selectedColIdx = null, columnValues = [];
var allExtractions = [], displayValues = [], rawFlatValues = [];
var isDrawing = false, drawSX = 0, drawSY = 0, currentRect = null;
var selectedRows = new Set();
var activeModal = null;
var dualMode = false;
var dualStep = 0;        // 0=off, 1=draw reference, 2=draw target
var dualRefData = null;   // reference column extraction result
var dualTargetData = null; // target column extraction result

/* ══════════════════════════════════════
   DOM REFS
   ══════════════════════════════════════ */
function g(id) { return document.getElementById(id); }

var $colSelect = g('columnSelect'), $colPreviewSec = g('columnPreviewSection');
var $colTitle = g('colPreviewTitle'), $colPreview = g('columnPreview'), $jsonCount = g('jsonCount');
var $extractedSec = g('extractedSection'), $extractedList = g('extractedList');
var $extractedCount = g('extractedCount'), $mergeToolbar = g('mergeToolbar');
var $autoMerge = g('autoMergeBtn'), $mergeNBtn = g('mergeNBtn');
var $mergeSelected = g('mergeSelectedBtn'), $splitSelected = g('splitSelectedBtn');
var $deleteSelected = g('deleteSelectedBtn'), $insertEmpty = g('insertEmptyBtn');
var $inheritBtn = g('inheritBtn'), $undoMerge = g('undoMergeBtn');
var $compareSec = g('compareSection'), $compareBtn = g('compareBtn');
var $pdfCanvas = g('pdfCanvas'), $drawCanvas = g('drawCanvas'), $pdfViewport = g('pdfViewport');
var $drawStatus = g('drawStatus'), $dualColBtn = g('dualColBtn');
var $extractBtn = g('extractBtn'), $clearBoxBtn = g('clearBoxBtn'), $clearAllBtn = g('clearAllBtn');
var $prevPage = g('prevPage'), $nextPage = g('nextPage'), $pageInd = g('pageIndicator');
var $zoomIn = g('zoomIn'), $zoomOut = g('zoomOut'), $zoomLabel = g('zoomLabel'), $fitBtn = g('fitBtn');
var $rotateCW = g('rotateCW'), $rotateCCW = g('rotateCCW'), $rotLabel = g('rotationLabel');

function updateAllButtons() {
    var c = selectedRows.size;
    if ($mergeSelected) $mergeSelected.disabled = c < 2;
    if ($mergeNBtn) $mergeNBtn.disabled = c < 2;
    if ($inheritBtn) $inheritBtn.disabled = c !== 1;
    if ($splitSelected) $splitSelected.disabled = c < 1;
    if ($deleteSelected) $deleteSelected.disabled = c < 1;
}

/* ══════════════════════════════════════
   INIT
   ══════════════════════════════════════ */
(async function() {
    await loadColumnHeaders();
    await loadPdfPage(1);

    // ★ Restore saved state (when coming back from compare)
    try {
        var r = await fetch('/api/load-state/' + SID);
        var state = await r.json();

        if (state.hasState && state.selectedColIdx !== null) {
            console.log('[STATE] Restoring: col=' + state.selectedColIdx + ', vals=' + (state.displayValues || []).length + ', page=' + state.currentPage);

            selectedColIdx = state.selectedColIdx;
            columnValues = state.columnValues || [];
            $colSelect.value = selectedColIdx;

            $colTitle.textContent = state.selectedColName || '';
            $jsonCount.textContent = columnValues.length + ' rows in JSON';
            $colPreviewSec.style.display = 'block';

            var h = '<table class="mini-table"><thead><tr><th>#</th><th>' +
                esc(state.selectedColName || '') + '</th></tr></thead><tbody>';
            for (var i = 0; i < columnValues.length; i++) {
                h += '<tr><td>' + (i + 1) + '</td><td>' + esc(columnValues[i]) + '</td></tr>';
            }
            $colPreview.innerHTML = h + '</tbody></table>';

            displayValues = state.displayValues || [];
            rawFlatValues = displayValues.map(function(v) { return Object.assign({}, v); });

            $extractedSec.style.display = 'block';
            renderExtracted();

            // ★ Restore page
            var savedPage = state.currentPage || 1;
            if (savedPage > 1 && savedPage <= PAGE_COUNT) {
                await loadPdfPage(savedPage);
            }

            status('✅ Restored — ' + displayValues.length + ' values, page ' + savedPage);
        }
    } catch (e) {
        console.log('[STATE] No saved state:', e.message);
    }
})();

/* ══════════════════════════════════════
   COLUMN SELECTION
   ══════════════════════════════════════ */
async function loadColumnHeaders() {
    try {
        var r = await fetch('/api/json-table/' + SID);
        var d = await r.json();
        if (d.error) throw new Error(d.error);
        d.headers.forEach(function(h, i) {
            var o = document.createElement('option');
            o.value = i; o.textContent = h;
            $colSelect.appendChild(o);
        });
    } catch (e) { status('❌ ' + e.message); }
}

async function saveState() {
    try {
        await fetch('/api/save-state/' + SID, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                displayValues: displayValues,
                selectedColIdx: selectedColIdx,
                selectedColName: $colTitle ? $colTitle.textContent : '',
                columnValues: columnValues,
                currentPage: currentPage,
            }),
        });
        console.log('[STATE] Saved: ' + displayValues.length + ' values, page ' + currentPage);
    } catch (e) { console.error('Save error:', e); }
}

$colSelect.addEventListener('change', async function() {
    var v = $colSelect.value;
    if (v === '') {
        selectedColIdx = null; columnValues = [];
        $colPreviewSec.style.display = 'none';
        $extractedSec.style.display = 'none';
        $compareSec.style.display = 'none';
        return;
    }
    
    var newIdx = parseInt(v);
    
    // ★ If same column selected, don't erase data
    if (newIdx === selectedColIdx && displayValues.length > 0) {
        status('Same column — data preserved.');
        return;
    }
    
    // ★ If changing column and data exists, confirm
    if (selectedColIdx !== null && displayValues.length > 0) {
        if (!confirm('Changing column will clear ' + displayValues.length + ' extracted values. Continue?')) {
            $colSelect.value = selectedColIdx;  // revert dropdown
            return;
        }
    }
    
    selectedColIdx = newIdx;
    try {
        var r = await fetch('/api/select-column/' + SID, {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({column_index: selectedColIdx}),
        });
        var d = await r.json();
        if (d.error) throw new Error(d.error);

        columnValues = d.column_values;
        allExtractions = [];
        displayValues = [];
        rawFlatValues = [];
        selectedRows.clear();

        $colTitle.textContent = d.column_name;
        $jsonCount.textContent = columnValues.length + ' rows in JSON';
        $colPreviewSec.style.display = 'block';

        var h = '<table class="mini-table"><thead><tr><th>#</th><th>' +
            esc(d.column_name) + '</th></tr></thead><tbody>';
        for (var i = 0; i < columnValues.length; i++) {
            h += '<tr><td>' + (i + 1) + '</td><td>' + esc(columnValues[i]) + '</td></tr>';
        }
        $colPreview.innerHTML = h + '</tbody></table>';

        $extractedSec.style.display = 'block';
        renderExtracted();
        status('✅ "' + d.column_name + '" selected — Draw a box on the PDF →');
    } catch (e) { status('❌ ' + e.message); }
});



/* ══════════════════════════════════════
   PDF RENDERING
   ══════════════════════════════════════ */
async function loadPdfPage(num) {
    currentPage = num; updateNav();
    var rot = getRotation(num);
    if ($rotLabel) $rotLabel.textContent = rot + '°';
    if (!pageDims[num]) {
        var r = await fetch('/api/pdf-dims/' + SID + '/' + num + '?rotation=' + rot);
        pageDims[num] = await r.json();
    }
    return new Promise(function(res) {
        var img = new Image();
        img.onload = function() {
            imgNatW = img.naturalWidth; imgNatH = img.naturalHeight;
            var w = Math.round(imgNatW * zoom), h = Math.round(imgNatH * zoom);
            $pdfCanvas.width = w; $pdfCanvas.height = h;
            $drawCanvas.width = w; $drawCanvas.height = h;
            $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
            currentRect = null; redrawOverlay(); res();
        };
        img.src = '/api/pdf-image/' + SID + '/' + num + '?rotation=' + rot + '&t=' + Date.now();
    });
}

/* Canvas coordinate helper — handles browser zoom */
function canvasCoords(e, canvas) {
    var rect = canvas.getBoundingClientRect();
    var scaleX = canvas.width / rect.width;
    var scaleY = canvas.height / rect.height;
    return {
        x: (e.clientX - rect.left) * scaleX,
        y: (e.clientY - rect.top) * scaleY
    };
}

function applyZoom() {
    var rot = getRotation(currentPage);
    var w = Math.round(imgNatW * zoom), h = Math.round(imgNatH * zoom);
    $pdfCanvas.width = w; $pdfCanvas.height = h;
    $drawCanvas.width = w; $drawCanvas.height = h;
    var img = new Image();
    img.onload = function() {
        $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
        currentRect = null; redrawOverlay();
    };
    img.src = '/api/pdf-image/' + SID + '/' + currentPage + '?rotation=' + rot;
}

function redrawOverlay() {
    var ctx = $drawCanvas.getContext('2d');
    ctx.clearRect(0, 0, $drawCanvas.width, $drawCanvas.height);
    var dims = pageDims[currentPage]; if (!dims) return;
    var s = dims.render_scale * zoom;
    allExtractions.forEach(function(ext) {
        if (ext.page_num !== currentPage) return;
        var b = ext.draw_bbox;
        ctx.save(); ctx.strokeStyle = 'rgba(34,197,94,0.8)'; ctx.lineWidth = 2; ctx.setLineDash([6,4]);
        ctx.strokeRect(b.x*s, b.y*s, b.width*s, b.height*s);
        ctx.fillStyle = 'rgba(34,197,94,0.9)'; ctx.font = '11px sans-serif';
        ctx.fillText(ext.values.length + ' vals', b.x*s+4, b.y*s-4);
        ctx.restore();
    });
    if (currentRect) {
        ctx.save();
        ctx.strokeStyle = dualMode ? 'rgba(168,85,247,0.9)' : 'rgba(59,130,246,0.9)';
        ctx.fillStyle = dualMode ? 'rgba(168,85,247,0.15)' : 'rgba(59,130,246,0.15)';
        ctx.lineWidth = 2; ctx.setLineDash([]);
        ctx.fillRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);
        ctx.strokeRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);
        ctx.restore();
    }
}

/* ══════════════════════════════════════
   DRAWING + EXTRACT
   ══════════════════════════════════════ */
$drawCanvas.addEventListener('mousedown', function(e) {
    if (selectedColIdx === null) { status('⚠️ Select a column first!'); return; }
    isDrawing = true;
    var pos = canvasCoords(e, $drawCanvas);
    drawSX = pos.x;
    drawSY = pos.y;
    currentRect = null;
});

$drawCanvas.addEventListener('mousemove', function(e) {
    if (!isDrawing) return;
    var pos = canvasCoords(e, $drawCanvas);
    currentRect = {
        x: Math.min(drawSX, pos.x),
        y: Math.min(drawSY, pos.y),
        w: Math.abs(pos.x - drawSX),
        h: Math.abs(pos.y - drawSY)
    };
    redrawOverlay();
});

$drawCanvas.addEventListener('mouseup', async function() {
    if (!isDrawing) return; isDrawing = false;
    if (!currentRect || currentRect.w < 15 || currentRect.h < 15) {
        currentRect = null; redrawOverlay(); return;
    }
    await doExtract();
});
$drawCanvas.addEventListener('contextmenu', function(e) { e.preventDefault(); });

async function doExtract() {
    if (!currentRect) return;
    var dims = pageDims[currentPage]; if (!dims) return;
    var s = dims.render_scale * zoom;
    var rot = getRotation(currentPage);
    var bbox = {
        x: currentRect.x / s,
        y: currentRect.y / s,
        width: currentRect.w / s,
        height: currentRect.h / s
    };

    if (dualStep > 0) {
        await doDualExtract(bbox, rot);
    } else {
        await doNormalExtract(bbox, rot);
    }
}

async function doNormalExtract(bbox, rot) {
    status('⏳ Extracting…');
    try {
        var res = await fetch('/api/ocr-region/' + SID + '/' + currentPage, {
            method: 'POST', headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ bbox: bbox, rotation: rot }),
        });
        var data = await res.json();
        if (data.error) throw new Error(data.error);
        allExtractions = data.all_extractions;
        rawFlatValues = [];
        allExtractions.forEach(function(ext) {
            ext.values.forEach(function(v) {
                rawFlatValues.push({ text: v.text, bbox: v.bbox, page_num: ext.page_num });
            });
        });
        var newVals = data.values.map(function(v) {
            return { text: v.text, bbox: v.bbox, original_bbox: v.original_bbox || v.bbox, page_num: currentPage };
        });
        displayValues = displayValues.concat(newVals);
        selectedRows.clear(); renderExtracted();
        status(data.values.length > 0 ? '✅ ' + data.values.length + ' values extracted.' : '⚠️ No text found.');
        currentRect = null; redrawOverlay();
    } catch (e) { status('❌ ' + e.message); }
}

async function doDualExtract(bbox, rot) {
    if (dualStep === 1) {
        status('⏳ Extracting reference column…');
        try {
            var res = await fetch('/api/ocr-region/' + SID + '/' + currentPage, {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ bbox: bbox, rotation: rot }),
            });
            var data = await res.json();
            if (data.error) throw new Error(data.error);
            if (!data.values || data.values.length === 0) {
                status('⚠️ No text found in reference area.');
                currentRect = null; redrawOverlay(); return;
            }
            var refValues = data.values.map(function(v) {
                var b = v.bbox || {};
                return {
                    text: v.text, bbox: v.bbox,
                    original_bbox: v.original_bbox || v.bbox,
                    y: v.y || (b.y ? b.y + (b.height || 0) / 2 : 0),  // ★ Use server's y if available
                };
            });
            dualRefData = { values: refValues, bbox: bbox, page: currentPage, rotation: rot };
            currentRect = null; redrawOverlay();
            var dims = pageDims[currentPage];
            if (dims) {
                var ctx = $drawCanvas.getContext('2d');
                var s = dims.render_scale * zoom;
                ctx.save(); ctx.strokeStyle = 'rgba(34,197,94,0.8)'; ctx.lineWidth = 2; ctx.setLineDash([6,4]);
                ctx.strokeRect(bbox.x*s, bbox.y*s, bbox.width*s, bbox.height*s);
                ctx.fillStyle = 'rgba(34,197,94,0.7)'; ctx.font = 'bold 12px sans-serif';
                ctx.fillText('REF ('+refValues.length+')', bbox.x*s+4, bbox.y*s-6);
                ctx.restore();
            }
            dualStep = 2;
            status('✅ Reference: '+refValues.length+' rows. STEP 2: Draw over TARGET column');
        } catch (e) { status('❌ '+e.message); currentRect = null; redrawOverlay(); }

    } else if (dualStep === 2) {
        status('⏳ Extracting target column…');
        try {
            var res = await fetch('/api/ocr-region/' + SID + '/' + currentPage, {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({ bbox: bbox, rotation: rot }),
            });
            var data = await res.json();
            if (data.error) throw new Error(data.error);
            var targetValues = (data.values || []).map(function(v) {
                var b = v.bbox || {};
                return {
                    text: v.text, bbox: v.bbox,
                    original_bbox: v.original_bbox || v.bbox,
                    y: v.y || (b.y ? b.y + (b.height || 0) / 2 : 0),  // ★ Use server's y if available
                };
            });
            dualTargetData = { values: targetValues, bbox: bbox, page: currentPage, rotation: rot };
            currentRect = null; redrawOverlay();
            showDualAlignModal();
        } catch (e) { status('❌ '+e.message); currentRect = null; redrawOverlay(); }
    }
}

/* ══════════════════════════════════════
   DUAL COLUMN MODAL
   ══════════════════════════════════════ */
function showDualAlignModal() {
    closeAllModals();

    var refRows = dualRefData.values;
    var tgtRows = dualTargetData.values;

    var currentMode = 'fill';  // ★ Default mode
    var editableRows = [];
    var selectedDualRows = new Set();

    function rebuildAlignment() {
        var aligned = alignColumns(refRows, tgtRows, currentMode);
        editableRows = [];
        for (var i = 0; i < aligned.length; i++) {
            editableRows.push({
                text: aligned[i].text,
                bbox: aligned[i].bbox,
                refText: aligned[i].refText
            });
        }
        selectedDualRows.clear();
        renderDualTable();
    }

    var modal = createModal('📐 Dual Column Alignment',
        '<div class="dual-instructions">' +
            '<strong>Reference:</strong> ' + refRows.length + ' rows | ' +
            '<strong>Target:</strong> ' + tgtRows.length + ' rows' +
        '</div>' +

        '<!-- ★ Mode selector -->' +
        '<div class="dual-mode-selector">' +
            '<button class="dual-mode-btn active" id="dualModeFill" title="Reference has ALL rows. Fill gaps in target with &lt;not found&gt;">' +
                '📋 Fill Mode <span class="mode-desc">Ref = all rows</span>' +
            '</button>' +
            '<button class="dual-mode-btn" id="dualModeFilter" title="Reference is sparse. Only extract target rows where reference has data">' +
                '🔍 Filter Mode <span class="mode-desc">Ref = sparse</span>' +
            '</button>' +
        '</div>' +

        '<div class="dual-toolbar">' +
            '<button class="btn-small btn-insert" id="dualFillAll">↓ Fill All Empty</button>' +
            '<button class="btn-small" id="dualAddRow">➕ Insert</button>' +
            '<button class="btn-small btn-split-sel" id="dualClearSel" disabled>🔄 Clear Contents</button>' +
            '<button class="btn-small btn-danger" id="dualDeleteSel" disabled>🗑️ Delete Rows</button>' +
            '<span class="dual-summary" id="dualSummary"></span>' +
        '</div>' +
        '<div class="dual-align-table" id="dualAlignTable"></div>' +
        '<div class="modal-actions">' +
            '<button class="btn-small" id="dualCancelBtn">Cancel</button>' +
            '<button class="btn-small btn-merge" id="dualApplyBtn">✅ Apply</button>' +
        '</div>'
    );

    // Make modal bigger
    var card = modal.querySelector('.modal-card');
    if (card) {
        card.style.maxWidth = '750px';
        card.style.width = '90vw';
        card.style.maxHeight = '85vh';
        card.style.display = 'flex';
        card.style.flexDirection = 'column';
    }
    var tableDiv = document.getElementById('dualAlignTable');
    if (tableDiv) { tableDiv.style.flex = '1'; tableDiv.style.overflow = 'auto'; tableDiv.style.maxHeight = '50vh'; }

    // ★ Mode toggle handlers
    var fillBtn = document.getElementById('dualModeFill');
    var filterBtn = document.getElementById('dualModeFilter');

    if (fillBtn) fillBtn.onclick = function(ev) {
        ev.stopPropagation();
        currentMode = 'fill';
        fillBtn.classList.add('active');
        filterBtn.classList.remove('active');
        rebuildAlignment();
    };
    if (filterBtn) filterBtn.onclick = function(ev) {
        ev.stopPropagation();
        currentMode = 'filter';
        filterBtn.classList.add('active');
        fillBtn.classList.remove('active');
        rebuildAlignment();
    };

    // Drag fill state
    var dragSource = -1, dragValue = '', isDragFilling = false, dragStart = -1, dragEnd = -1;

    function updateDualButtons() {
        var c = selectedDualRows.size;
        var cb = document.getElementById('dualClearSel');
        var db = document.getElementById('dualDeleteSel');
        if (cb) cb.disabled = c < 1;
        if (db) db.disabled = c < 1;
    }

    function renderDualTable() {
        var found = 0, missing = 0;
        for (var i = 0; i < editableRows.length; i++) {
            if (editableRows[i].text === '<not found>' || editableRows[i].text === '') missing++;
            else found++;
        }

        var allChecked = editableRows.length > 0 && selectedDualRows.size === editableRows.length;

        var html = '<table class="mini-table dual-fill-table"><thead><tr>' +
            '<th style="width:30px"><input type="checkbox" id="dualSelectAll" ' + (allChecked ? 'checked' : '') + ' /></th>' +
            '<th>#</th><th>Reference</th><th></th><th>Target</th><th></th>' +
            '</tr></thead><tbody>';

        for (var i = 0; i < editableRows.length; i++) {
            var r = editableRows[i];
            var empty = r.text === '<not found>' || r.text === '';
            var cls = empty ? 'dual-row-empty' : 'dual-row-filled';
            if (selectedDualRows.has(i)) cls += ' row-selected';

            html += '<tr class="' + cls + '" data-ridx="' + i + '">' +
                '<td style="text-align:center"><input type="checkbox" class="dual-row-cb" data-ri="' + i + '" ' + (selectedDualRows.has(i) ? 'checked' : '') + ' /></td>' +
                '<td>' + (i + 1) + '</td>' +
                '<td style="color:var(--text-muted);max-width:140px;overflow:hidden;text-overflow:ellipsis">' + esc(r.refText || '') + '</td>' +
                '<td>' + (empty ? '⚠️' : '✓') + '</td>' +
                '<td class="dual-target-cell" data-ridx="' + i + '">' +
                    '<span style="color:' + (empty ? 'var(--yellow)' : 'var(--green)') + '">' + esc(r.text) + '</span>' +
                '</td>' +
                '<td><button class="act-btn" data-dualidx="' + i + '">⋮</button></td>' +
                '</tr>';
        }
        html += '</tbody></table>';

        var tEl = document.getElementById('dualAlignTable');
        if (tEl) tEl.innerHTML = html;

        var sEl = document.getElementById('dualSummary');
        if (sEl) sEl.innerHTML =
            '<span style="color:var(--green)">' + found + ' found</span> · ' +
            '<span style="color:var(--yellow)">' + missing + ' empty</span> · ' +
            editableRows.length + ' total · ' +
            '<span style="color:var(--accent)">' + (currentMode === 'fill' ? '📋 Fill' : '🔍 Filter') + '</span>';

        wireTableEvents();
        updateDualButtons();
    }

    function wireTableEvents() {
        var selAll = document.getElementById('dualSelectAll');
        if (selAll) selAll.addEventListener('change', function() {
            var ch = this.checked;
            if (ch) { for (var i = 0; i < editableRows.length; i++) selectedDualRows.add(i); }
            else { selectedDualRows.clear(); }
            var cbs = modal.querySelectorAll('.dual-row-cb');
            for (var i = 0; i < cbs.length; i++) { cbs[i].checked = ch; cbs[i].closest('tr').classList.toggle('row-selected', ch); }
            updateDualButtons();
        });

        var cbs = modal.querySelectorAll('.dual-row-cb');
        for (var i = 0; i < cbs.length; i++) {
            (function(cb) { cb.addEventListener('change', function() {
                var ri = parseInt(cb.dataset.ri);
                if (cb.checked) selectedDualRows.add(ri); else selectedDualRows.delete(ri);
                cb.closest('tr').classList.toggle('row-selected', cb.checked);
                if (selAll) selAll.checked = selectedDualRows.size === editableRows.length;
                updateDualButtons();
            }); })(cbs[i]);
        }

        var cells = modal.querySelectorAll('.dual-target-cell');
        for (var i = 0; i < cells.length; i++) {
            (function(cell) {
                var idx = parseInt(cell.dataset.ridx);
                cell.addEventListener('dblclick', function(ev) {
                    ev.preventDefault(); ev.stopPropagation();
                    if (editableRows[idx].text === '<not found>' || editableRows[idx].text === '') return;
                    var v = editableRows[idx].text;
                    for (var j = idx + 1; j < editableRows.length; j++) {
                        if (editableRows[j].text !== '<not found>' && editableRows[j].text !== '') break;
                        editableRows[j].text = v;
                    }
                    renderDualTable();
                });
                cell.addEventListener('mousedown', function(ev) {
                    if (editableRows[idx].text === '<not found>' || editableRows[idx].text === '') return;
                    ev.preventDefault(); isDragFilling = true; dragSource = idx;
                    dragValue = editableRows[idx].text; dragStart = idx; dragEnd = idx;
                });
                cell.addEventListener('mouseenter', function() {
                    if (!isDragFilling) return;
                    var ri = parseInt(cell.dataset.ridx);
                    if (ri > dragSource) { dragEnd = ri; updateDragHL(); }
                });
            })(cells[i]);
        }
        document.addEventListener('mouseup', handleDragEnd);

        var btns = modal.querySelectorAll('[data-dualidx]');
        for (var i = 0; i < btns.length; i++) {
            (function(btn) { btn.addEventListener('click', function(ev) {
                ev.stopPropagation(); showDualRowAction(parseInt(btn.dataset.dualidx), btn);
            }); })(btns[i]);
        }
    }

    function handleDragEnd() {
        if (!isDragFilling) return; isDragFilling = false;
        if (dragEnd > dragSource) {
            for (var j = dragSource + 1; j <= dragEnd; j++) {
                if (editableRows[j].text === '<not found>' || editableRows[j].text === '') editableRows[j].text = dragValue;
            }
            renderDualTable();
        }
        dragSource = -1; dragValue = ''; dragStart = -1; dragEnd = -1;
    }

    function updateDragHL() {
        var rows = modal.querySelectorAll('.dual-fill-table tbody tr');
        for (var i = 0; i < rows.length; i++) {
            var ri = parseInt(rows[i].dataset.ridx);
            rows[i].classList.remove('dual-drag-preview', 'dual-drag-source');
            if (ri === dragSource) rows[i].classList.add('dual-drag-source');
            else if (ri > dragSource && ri <= dragEnd) rows[i].classList.add('dual-drag-preview');
        }
    }

    function showDualRowAction(idx, anchor) {
        var old = document.querySelectorAll('.dual-action-menu');
        for (var i = 0; i < old.length; i++) old[i].remove();
        var menu = document.createElement('div'); menu.className = 'row-action-menu dual-action-menu';
        [
            { l: '✏️ Edit', fn: function() { var v = prompt('Edit:', editableRows[idx].text); if (v !== null) { editableRows[idx].text = v; renderDualTable(); } }},
            { l: '↓ Fill Until Next', fn: function() { var v = editableRows[idx].text; if (!v || v === '<not found>') return; for (var j = idx+1; j < editableRows.length; j++) { if (editableRows[j].text !== '<not found>' && editableRows[j].text !== '') break; editableRows[j].text = v; } renderDualTable(); }},
            { l: '↓ Fill ALL Below', fn: function() { var v = editableRows[idx].text; if (!v || v === '<not found>') return; for (var j = idx+1; j < editableRows.length; j++) { if (editableRows[j].text === '<not found>' || editableRows[j].text === '') editableRows[j].text = v; } renderDualTable(); }},
            { l: '🔄 Clear', fn: function() { editableRows[idx].text = '<not found>'; renderDualTable(); }},
            { l: '⬆ Insert Above', fn: function() { editableRows.splice(idx, 0, {text:'<not found>',bbox:null,refText:''}); selectedDualRows.clear(); renderDualTable(); }},
            { l: '⬇ Insert Below', fn: function() { editableRows.splice(idx+1, 0, {text:'<not found>',bbox:null,refText:''}); selectedDualRows.clear(); renderDualTable(); }},
            { l: '🗑️ Delete Row', fn: function() { editableRows.splice(idx,1); selectedDualRows.clear(); renderDualTable(); }},
        ].forEach(function(a) { var b = document.createElement('button'); b.textContent = a.l; b.addEventListener('click', function(ev) { ev.stopPropagation(); menu.remove(); a.fn(); }); menu.appendChild(b); });
        var rect = anchor.getBoundingClientRect();
        menu.style.cssText = 'position:fixed;left:'+(rect.right+4)+'px;top:'+rect.top+'px;z-index:99999';
        document.body.appendChild(menu);
        var mr = menu.getBoundingClientRect();
        if (mr.right > window.innerWidth) menu.style.left = (rect.left-mr.width-4)+'px';
        if (mr.bottom > window.innerHeight) menu.style.top = (window.innerHeight-mr.height-8)+'px';
        setTimeout(function() { var h = function(e) { if (!menu.contains(e.target)) menu.remove(); document.removeEventListener('click',h); }; document.addEventListener('click',h); }, 100);
    }

    // Toolbar buttons
    var clrBtn = document.getElementById('dualClearSel');
    if (clrBtn) clrBtn.onclick = function(ev) { ev.stopPropagation(); selectedDualRows.forEach(function(i) { editableRows[i].text = '<not found>'; }); selectedDualRows.clear(); renderDualTable(); };
    var delBtn = document.getElementById('dualDeleteSel');
    if (delBtn) delBtn.onclick = function(ev) { ev.stopPropagation(); Array.from(selectedDualRows).sort(function(a,b){return b-a;}).forEach(function(i) { editableRows.splice(i,1); }); selectedDualRows.clear(); renderDualTable(); };
    var fillAllBtn = document.getElementById('dualFillAll');
    if (fillAllBtn) fillAllBtn.onclick = function(ev) { ev.stopPropagation(); var last=''; for (var i=0;i<editableRows.length;i++) { if (editableRows[i].text!=='<not found>'&&editableRows[i].text!=='') last=editableRows[i].text; else if (last) editableRows[i].text=last; } renderDualTable(); };
    var addBtn = document.getElementById('dualAddRow');
    if (addBtn) addBtn.onclick = function(ev) { ev.stopPropagation(); var p=prompt('Position (1-'+(editableRows.length+1)+'):','1'); if(p===null)return; editableRows.splice(Math.max(0,parseInt(p)-1),0,{text:'<not found>',bbox:null,refText:''}); selectedDualRows.clear(); renderDualTable(); };

    // Cancel
    var cancelBtn = document.getElementById('dualCancelBtn');
    if (cancelBtn) cancelBtn.onclick = function(ev) { ev.stopPropagation(); document.removeEventListener('mouseup',handleDragEnd); dualStep=0;dualMode=false;dualRefData=null;dualTargetData=null; if($dualColBtn)$dualColBtn.classList.remove('btn-dual-active'); closeAllModals(); };

    // Apply
    var applyBtn = document.getElementById('dualApplyBtn');
    if (applyBtn) applyBtn.onclick = function(ev) { ev.stopPropagation(); document.removeEventListener('mouseup',handleDragEnd);
        var nv=editableRows.map(function(r){return{text:r.text,bbox:r.bbox,original_bbox:r.bbox,page_num:currentPage};});
        displayValues=displayValues.concat(nv); rawFlatValues=rawFlatValues.concat(nv.map(function(v){return Object.assign({},v);}));
        selectedRows.clear();renderExtracted(); dualStep=0;dualMode=false;dualRefData=null;dualTargetData=null;
        if($dualColBtn)$dualColBtn.classList.remove('btn-dual-active'); closeAllModals(); status('📐 '+editableRows.length+' rows added');
    };

    // Initial build
    rebuildAlignment();
}
    // Delete Rows (remove selected rows entirely)
    /*var delBtn = document.getElementById('dualDeleteSel');
    if (delBtn) delBtn.onclick = function(ev) {
        ev.stopPropagation();
        if (selectedDualRows.size === 0) return;
        var indices = Array.from(selectedDualRows).sort(function(a,b) { return b-a; });
        indices.forEach(function(i) { editableRows.splice(i, 1); });
        selectedDualRows.clear();
        renderDualTable();
    };

    // Fill All Empty
    var fillBtn = document.getElementById('dualFillAll');
    if (fillBtn) fillBtn.onclick = function(ev) {
        ev.stopPropagation();
        var last = '';
        for (var i = 0; i < editableRows.length; i++) {
            if (editableRows[i].text !== '<not found>' && editableRows[i].text !== '') last = editableRows[i].text;
            else if (last) editableRows[i].text = last;
        }
        renderDualTable();
    };

    // Insert Empty
    var addBtn = document.getElementById('dualAddRow');
    if (addBtn) addBtn.onclick = function(ev) {
        ev.stopPropagation();
        var pos = prompt('Insert at position (1-'+(editableRows.length+1)+'):', '1');
        if (pos === null) return;
        editableRows.splice(Math.max(0,parseInt(pos)-1), 0, {text:'<not found>',bbox:null,refText:''});
        selectedDualRows.clear();
        renderDualTable();
    };

    // Cancel
    var cancelBtn = document.getElementById('dualCancelBtn');
    if (cancelBtn) cancelBtn.onclick = function(ev) {
        ev.stopPropagation();
        document.removeEventListener('mouseup', handleDragEnd);
        dualStep = 0; dualMode = false; dualRefData = null; dualTargetData = null;
        if ($dualColBtn) $dualColBtn.classList.remove('btn-dual-active');
        closeAllModals();
    };

    // Apply
    var applyBtn = document.getElementById('dualApplyBtn');
    if (applyBtn) applyBtn.onclick = function(ev) {
        ev.stopPropagation();
        document.removeEventListener('mouseup', handleDragEnd);
        var newVals = editableRows.map(function(r) {
            return { text: r.text, bbox: r.bbox, original_bbox: r.bbox, page_num: currentPage };
        });
        displayValues = displayValues.concat(newVals);
        rawFlatValues = rawFlatValues.concat(newVals.map(function(v) { return Object.assign({},v); }));
        selectedRows.clear(); renderExtracted();
        dualStep = 0; dualMode = false; dualRefData = null; dualTargetData = null;
        if ($dualColBtn) $dualColBtn.classList.remove('btn-dual-active');
        closeAllModals();
        status('📐 '+editableRows.length+' rows added');
    };

    renderDualTable();
} */

    


function alignColumns(refRows, targetRows, mode) {
    var THRESHOLD = 20;  // ★ Increased from 12
    var result = [];

    // ★ Sort both by Y position first
    var sortedRef = refRows.slice().sort(function(a, b) { return a.y - b.y; });
    var sortedTarget = targetRows.slice().sort(function(a, b) { return a.y - b.y; });

    if (mode === 'filter') {
        // ★ FILTER MODE: Only keep target rows where ref has data
        // Match each non-empty ref row to closest target row (maintaining order)
        var tIdx = 0;  // Track position in target to maintain order

        for (var ri = 0; ri < sortedRef.length; ri++) {
            var refText = sortedRef[ri].text || '';
            if (refText === '' || refText === '<not found>') continue;

            var refY = sortedRef[ri].y;
            var bestIdx = -1;
            var bestDist = Infinity;

            // ★ Search forward from last match position (maintains order)
            for (var ti = Math.max(0, tIdx - 2); ti < sortedTarget.length; ti++) {
                var dist = Math.abs(sortedTarget[ti].y - refY);
                if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = ti;
                }
                // Stop searching if we're going too far past
                if (sortedTarget[ti].y > refY + THRESHOLD * 2) break;
            }

            if (bestIdx >= 0 && bestDist <= THRESHOLD) {
                result.push({
                    text: sortedTarget[bestIdx].text,
                    bbox: sortedTarget[bestIdx].bbox || null,
                    refText: refText,
                    y: refY,
                });
                tIdx = bestIdx + 1;  // Next match must be after this one
            } else {
                result.push({
                    text: '<not found>',
                    bbox: null,
                    refText: refText,
                    y: refY,
                });
            }
        }

    } else {
        // ★ FILL MODE: Keep all ref rows, fill gaps in target
        var tIdx = 0;

        for (var ri = 0; ri < sortedRef.length; ri++) {
            var refY = sortedRef[ri].y;
            var refText = sortedRef[ri].text || '';
            var bestIdx = -1;
            var bestDist = Infinity;

            // Search forward from last match
            for (var ti = Math.max(0, tIdx - 2); ti < sortedTarget.length; ti++) {
                var dist = Math.abs(sortedTarget[ti].y - refY);
                if (dist < bestDist) {
                    bestDist = dist;
                    bestIdx = ti;
                }
                if (sortedTarget[ti].y > refY + THRESHOLD * 2) break;
            }

            if (bestIdx >= 0 && bestDist <= THRESHOLD) {
                result.push({
                    text: sortedTarget[bestIdx].text,
                    bbox: sortedTarget[bestIdx].bbox || null,
                    refText: refText,
                    y: refY,
                });
                tIdx = bestIdx + 1;
            } else {
                result.push({
                    text: '<not found>',
                    bbox: null,
                    refText: refText,
                    y: refY,
                });
            }
        }
    }

    return result;
}

function colPreviewHtml(rows) {
    if (!rows || !rows.length) return '<em style="color:var(--text-muted)">No data</em>';
    var h = '<table class="mini-table"><tbody>';
    var show = Math.min(8, rows.length);
    for (var i = 0; i < show; i++) {
        h += '<tr><td style="width:24px;color:var(--text-muted)">' + (i+1) + '</td><td>' + esc(rows[i].text) + '</td></tr>';
    }
    if (rows.length > 8) h += '<tr><td colspan="2" style="color:var(--text-muted)">… +' + (rows.length-8) + ' more</td></tr>';
    return h + '</tbody></table>';
}


/* ══════════════════════════════════════
   MERGE / SPLIT / DELETE / FILL / INSERT
   ══════════════════════════════════════ */
function mergeItems(items) {
    var text = items.map(function(v) { return v.text; }).join(' ');
    var bbs = items.filter(function(v) { return v.bbox; });
    var bbox = items[0] ? items[0].bbox : null;
    if (bbs.length > 1) {
        var mnx=Infinity,mny=Infinity,mxx=-Infinity,mxy=-Infinity;
        bbs.forEach(function(b){
            if(b.bbox.x<mnx)mnx=b.bbox.x; if(b.bbox.y<mny)mny=b.bbox.y;
            if(b.bbox.x+b.bbox.width>mxx)mxx=b.bbox.x+b.bbox.width;
            if(b.bbox.y+b.bbox.height>mxy)mxy=b.bbox.y+b.bbox.height;
        });
        bbox={x:mnx,y:mny,width:mxx-mnx,height:mxy-mny};
    }
    return { text: text, bbox: bbox, page_num: items[0] ? items[0].page_num : null };
}

//if($autoMerge)$autoMerge.addEventListener('click',function(){
   // var t=columnValues.length,s=displayValues;if(s.length<=t)return;
   // var m=[],gs=s.length/t,idx=0;
   // for(var g2=0;g2<t;g2++){var st=idx,en=Math.min(s.length,Math.round((g2+1)*gs));m.push(mergeItems(s.slice(st,en)));idx=en;}
   // displayValues=m;selectedRows.clear();renderExtracted();
//});
if($mergeSelected)$mergeSelected.addEventListener('click',function(){
    if(selectedRows.size<2)return;
    var idx=Array.from(selectedRows).sort(function(a,b){return a-b;});
    for(var i=1;i<idx.length;i++){if(idx[i]!==idx[i-1]+1)return;}
    var first=idx[0],items=idx.map(function(i){return displayValues[i];});
    var nl=[];for(var i=0;i<displayValues.length;i++){if(i===first)nl.push(mergeItems(items));else if(idx.indexOf(i)===-1)nl.push(displayValues[i]);}
    displayValues=nl;selectedRows.clear();renderExtracted();
});
if($undoMerge)$undoMerge.addEventListener('click',function(){
    displayValues=rawFlatValues.map(function(v){return Object.assign({},v);});
    selectedRows.clear();renderExtracted();
});
if($deleteSelected)$deleteSelected.addEventListener('click',function(){
    var c=selectedRows.size;if(c===0)return;
    if(!confirm('Delete '+c+' row'+(c>1?'s':'')+'?'))return;
    Array.from(selectedRows).sort(function(a,b){return b-a;}).forEach(function(i){displayValues.splice(i,1);});
    selectedRows.clear();renderExtracted();
});
if($splitSelected)$splitSelected.addEventListener('click',function(){
    if(selectedRows.size===0)return;
    showBulkSplitModal(Array.from(selectedRows).sort(function(a,b){return a-b;}));
});
if($mergeNBtn)$mergeNBtn.addEventListener('click',function(){
    if(selectedRows.size<2)return;
    showMergeNModal(Array.from(selectedRows).sort(function(a,b){return a-b;}));
});
if($insertEmpty)$insertEmpty.addEventListener('click',function(){
    showInsertModal(selectedRows.size===1?Array.from(selectedRows)[0]:0);
});
if($inheritBtn)$inheritBtn.addEventListener('click',function(){
    if(selectedRows.size!==1)return;
    var i=Array.from(selectedRows)[0];showFillDownModal(i,displayValues[i]);
});
if($clearAllBtn)$clearAllBtn.addEventListener('click',async function(){
    if(!confirm('Clear ALL?'))return;
    await fetch('/api/clear-extractions/'+SID,{method:'POST'});
    allExtractions=[];displayValues=[];rawFlatValues=[];selectedRows.clear();renderExtracted();redrawOverlay();
});
if ($compareBtn) $compareBtn.onclick = async function() {
    await saveState();
    try {
        await fetch('/api/merge-rows/' + SID, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({merged_values: displayValues}),
        });
    } catch(e) {}
    window.location.href = '/compare/' + SID;
};
if($extractBtn)$extractBtn.addEventListener('click',function(){if(currentRect)doExtract();});
if($clearBoxBtn)$clearBoxBtn.addEventListener('click',function(){currentRect=null;redrawOverlay();});

/* ══════════════════════════════════════
   MODALS: Bulk Split, Merge N, Insert, Fill, Edit, Row Actions
   ══════════════════════════════════════ */
function showBulkSplitModal(indices){closeAllModals();var count=indices.length;var selPart=null;
    var samples=indices.slice(0,3).map(function(i){return'<code>'+esc(displayValues[i].text)+'</code>';}).join(', ');
    if(count>3)samples+=' …+'+(count-3);
    var modal=createModal('✂️ Split '+count+' Rows','<div class="split-preview"><strong>'+count+' rows:</strong><br>'+samples+'</div><div class="split-form"><label>Delimiter:</label><input type="text" class="modal-input split-delim" id="bsD" value=" - " /></div><div class="split-form"><label>Keep which part:</label><div class="split-parts" id="bsP"></div></div><div class="split-form" id="bsPvS" style="display:none"><label>Preview:</label><div class="bulk-split-preview" id="bsPv"></div></div><div class="modal-actions"><button class="btn-small" id="bsC">Cancel</button><button class="btn-small btn-merge" id="bsA" disabled>✂️ Split</button></div>');
    var $d=modal.querySelector('#bsD'),$p=modal.querySelector('#bsP'),$pv=modal.querySelector('#bsPv'),$pvs=modal.querySelector('#bsPvS'),$a=modal.querySelector('#bsA');
    function upd(){var d=$d.value;if(!d){$p.innerHTML='';$pvs.style.display='none';$a.disabled=true;return;}
        var mx=0;for(var i=0;i<indices.length;i++){var pts=displayValues[indices[i]].text.split(d);if(pts.length>mx)mx=pts.length;}
        if(mx<=1){$p.innerHTML='<em style="color:var(--text-muted)">Not found</em>';$pvs.style.display='none';$a.disabled=true;return;}
        $p.innerHTML='';for(var pp=0;pp<mx;pp++){(function(pi){var b=document.createElement('button');b.className='split-part-btn'+(selPart===pi?' active':'');b.textContent='Part '+(pi+1);b.addEventListener('click',function(e){e.stopPropagation();selPart=pi;upd();});$p.appendChild(b);})(pp);if(pp<mx-1){var sp=document.createElement('span');sp.className='split-sep';sp.textContent=d;$p.appendChild(sp);}}
        if(selPart!==null){$pvs.style.display='block';var h='<table class="mini-table"><thead><tr><th>Before</th><th></th><th>After</th></tr></thead><tbody>';var sh=Math.min(5,indices.length);for(var i=0;i<sh;i++){var o=displayValues[indices[i]].text,pts=o.split(d),r2=selPart<pts.length?pts[selPart].trim():o,ch=r2!==o;h+='<tr><td>'+esc(o)+'</td><td>'+(ch?'→':'=')+'</td><td style="color:'+(ch?'var(--green)':'var(--text-muted)')+'">'+esc(r2)+'</td></tr>';}if(indices.length>5)h+='<tr><td colspan="3" style="color:var(--text-muted)">…+'+(indices.length-5)+' more</td></tr>';$pv.innerHTML=h+'</tbody></table>';$a.disabled=false;}else{$pvs.style.display='none';$a.disabled=true;}}
    $d.addEventListener('input',function(){selPart=null;upd();});upd();
    modal.querySelector('#bsC').addEventListener('click',function(e){e.stopPropagation();closeAllModals();});
    $a.addEventListener('click',function(e){e.stopPropagation();var d=$d.value;if(selPart===null)return;indices.forEach(function(i){var pts=displayValues[i].text.split(d);if(selPart<pts.length){displayValues[i]=Object.assign({},displayValues[i],{text:pts[selPart].trim()});}});selectedRows.clear();renderExtracted();closeAllModals();});
    setTimeout(function(){$d.focus();$d.select();},50);}

function showMergeNModal(indices){closeAllModals();var total=indices.length;
    var modal=createModal('🔢 Merge Every N','<div class="split-preview"><strong>'+total+' rows selected</strong></div><div class="split-form"><label>Merge every:</label><div class="merge-n-input-row"><input type="number" class="modal-input merge-n-input" id="mnV" value="2" min="2" max="'+total+'" /><span class="merge-n-label">rows into 1</span></div></div><div class="merge-n-preview" id="mnP"></div><div class="modal-actions"><button class="btn-small" id="mnC">Cancel</button><button class="btn-small btn-merge" id="mnA">Apply</button></div>');
    var $n=modal.querySelector('#mnV'),$pr=modal.querySelector('#mnP');
    function upd(){var n=parseInt($n.value)||2,gr=Math.ceil(total/n),lo=total%n;
        $pr.innerHTML='<div class="merge-n-stats">'+total+' ÷ '+n+' = <strong>'+gr+' rows</strong>'+(lo>0?'<br><span style="color:var(--yellow)">Last group: '+lo+'</span>':'')+'</div>';}
    $n.addEventListener('input',upd);upd();
    modal.querySelector('#mnC').addEventListener('click',function(e){e.stopPropagation();closeAllModals();});
    modal.querySelector('#mnA').addEventListener('click',function(e){e.stopPropagation();var n=parseInt($n.value)||2;
        var merged=[],idxSet=new Set(indices),first=indices[0],last=indices[indices.length-1];
        var before=[],after=[];
        for(var i=0;i<displayValues.length;i++){if(i<first&&!idxSet.has(i))before.push(displayValues[i]);else if(i>last&&!idxSet.has(i))after.push(displayValues[i]);}
        for(var g2=0;g2<indices.length;g2+=n){var end=Math.min(g2+n,indices.length);var items=[];for(var gi=g2;gi<end;gi++)items.push(displayValues[indices[gi]]);merged.push(mergeItems(items));}
        displayValues=before.concat(merged).concat(after);selectedRows.clear();renderExtracted();closeAllModals();});
    setTimeout(function(){$n.focus();$n.select();},50);}

function showInsertModal(pos){closeAllModals();var total=displayValues.length;var jt=columnValues.length;
    var modal=createModal('➕ Insert Empty Rows','<div class="split-preview">Current: '+total+' rows'+(jt?' · JSON: '+jt:'')+'</div><div class="split-form"><label>Insert at row:</label><input type="number" class="modal-input" id="insAt" value="'+(pos+1)+'" min="1" max="'+(total+50)+'" /></div><div class="split-form"><label>Count:</label><input type="number" class="modal-input" id="insCt" value="1" min="1" max="100" /></div><div class="modal-actions"><button class="btn-small" id="insC">Cancel</button><button class="btn-small btn-merge" id="insA">➕ Insert</button></div>');
    modal.querySelector('#insC').addEventListener('click',function(e){e.stopPropagation();closeAllModals();});
    modal.querySelector('#insA').addEventListener('click',function(e){e.stopPropagation();
        var at=Math.max(0,(parseInt(modal.querySelector('#insAt').value)||1)-1);
        var ct=parseInt(modal.querySelector('#insCt').value)||1;
        for(var i=0;i<ct;i++)displayValues.splice(at,0,{text:'',bbox:null,page_num:null});
        selectedRows.clear();renderExtracted();closeAllModals();});
    setTimeout(function(){modal.querySelector('#insAt').focus();},50);}

function showFillDownModal(fromIdx,val){closeAllModals();var mx=Math.max(displayValues.length,columnValues.length);
    var modal=createModal('↓ Fill Down','<div class="split-preview"><strong>Value:</strong> <code>'+esc(val.text)+'</code><br>From: row '+(fromIdx+1)+'</div><div class="split-form"><label>Fill to row:</label><input type="number" class="modal-input" id="fdTo" value="'+mx+'" min="'+(fromIdx+2)+'" /></div><div class="split-form"><label><input type="checkbox" id="fdOw" checked /> Overwrite</label></div><div class="modal-actions"><button class="btn-small" id="fdC">Cancel</button><button class="btn-small btn-merge" id="fdA">Apply</button></div>');
    modal.querySelector('#fdC').addEventListener('click',function(e){e.stopPropagation();closeAllModals();});
    modal.querySelector('#fdA').addEventListener('click',function(e){e.stopPropagation();
        var to=parseInt(modal.querySelector('#fdTo').value),ow=modal.querySelector('#fdOw').checked;
        while(displayValues.length<to)displayValues.push({text:'',bbox:null,page_num:null});
        for(var i=fromIdx+1;i<to;i++){if(ow||!displayValues[i].text)displayValues[i]=Object.assign({},displayValues[i],{text:val.text});}
        selectedRows.clear();renderExtracted();closeAllModals();});
    setTimeout(function(){modal.querySelector('#fdTo').focus();},50);}

function showEditModal(idx){var val=displayValues[idx];
    var modal=createModal('✏️ Edit','<input type="text" class="modal-input" id="edI" value="'+escAttr(val.text)+'" /><div class="modal-actions"><button class="btn-small" id="edC">Cancel</button><button class="btn-small btn-merge" id="edS">💾 Save</button></div>');
    modal.querySelector('#edC').addEventListener('click',function(e){e.stopPropagation();closeAllModals();});
    modal.querySelector('#edS').addEventListener('click',function(e){e.stopPropagation();var t=modal.querySelector('#edI').value.trim();if(t){displayValues[idx]=Object.assign({},displayValues[idx],{text:t});renderExtracted();}closeAllModals();});
    var inp=modal.querySelector('#edI');inp.addEventListener('keydown',function(e){if(e.key==='Enter')modal.querySelector('#edS').click();if(e.key==='Escape')closeAllModals();});
    setTimeout(function(){inp.focus();inp.select();},50);}

function showRowActions(idx,anchor){closeAllModals();
    var menu=document.createElement('div');menu.className='row-action-menu';
    [{l:'✏️ Edit',fn:function(){showEditModal(idx);}},{l:'✂️ Split',fn:function(){showBulkSplitModal([idx]);}},
     {l:'⬆ Insert Above',fn:function(){displayValues.splice(idx,0,{text:'',bbox:null,page_num:null});selectedRows.clear();renderExtracted();}},
     {l:'⬇ Insert Below',fn:function(){displayValues.splice(idx+1,0,{text:'',bbox:null,page_num:null});selectedRows.clear();renderExtracted();}},
     {l:'↓ Fill Down',fn:function(){showFillDownModal(idx,displayValues[idx]);}},
     {l:'🗑️ Delete',fn:function(){displayValues.splice(idx,1);selectedRows.clear();renderExtracted();}}
    ].forEach(function(a){var b=document.createElement('button');b.textContent=a.l;b.addEventListener('click',function(e){e.stopPropagation();closeAllModals();a.fn();});menu.appendChild(b);});
    var rect=anchor.getBoundingClientRect();menu.style.cssText='position:fixed;left:'+(rect.right+4)+'px;top:'+rect.top+'px;z-index:9999';
    document.body.appendChild(menu);activeModal=menu;
    var mr=menu.getBoundingClientRect();if(mr.right>window.innerWidth)menu.style.left=(rect.left-mr.width-4)+'px';if(mr.bottom>window.innerHeight)menu.style.top=(window.innerHeight-mr.height-8)+'px';
    setTimeout(function(){var h=function(e){if(activeModal&&!activeModal.contains(e.target))closeAllModals();document.removeEventListener('click',h);};document.addEventListener('click',h);},100);}

/* ══════════════════════════════════════
   MODALS
   ══════════════════════════════════════ */
function createModal(title,content){closeAllModals();var ov=document.createElement('div');ov.className='modal-overlay';ov.innerHTML='<div class="modal-card"><div class="modal-title">'+title+'</div>'+content+'</div>';ov.addEventListener('mousedown',function(e){if(e.target===ov)closeAllModals();});document.body.appendChild(ov);activeModal=ov;return ov;}
function closeAllModals(){if(activeModal){activeModal.remove();activeModal=null;}var m=document.querySelectorAll('.row-action-menu');for(var i=0;i<m.length;i++)m[i].remove();}
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&activeModal)closeAllModals();});

/* ══════════════════════════════════════
   RENDER EXTRACTED
   ══════════════════════════════════════ */
function renderExtracted(){
    var changed=displayValues.length!==rawFlatValues.length||displayValues.some(function(v,i){return rawFlatValues[i]&&v.text!==rawFlatValues[i].text;});
    $mergeToolbar.style.display=displayValues.length>0?'flex':'none';
    $undoMerge.style.display=changed?'inline-flex':'none';
    if(displayValues.length===0){$extractedList.innerHTML='<p class="empty-msg">Draw a box on the PDF.</p>';$extractedCount.textContent='';$compareSec.style.display='none';updateAllButtons();return;}
    var allSel=selectedRows.size===displayValues.length;
    var html='<table class="mini-table extracted-table"><thead><tr><th class="sel-th"><input type="checkbox" id="selAllCb" '+(allSel?'checked':'')+' /></th><th>#</th><th>Value</th><th>Pg</th><th class="act-th"></th></tr></thead><tbody>';
    for(var i=0;i<displayValues.length;i++){var v=displayValues[i];var jv=i<columnValues.length?columnValues[i]:null;var match=jv!==null?roughMatch(v.text,jv):false;
        var cls='';if(jv!==null)cls=match?'ext-match':'ext-mismatch';if(selectedRows.has(i))cls+=' row-selected';
        html+='<tr class="'+cls+'" data-idx="'+i+'"><td class="sel-cell"><input type="checkbox" class="rcb" '+(selectedRows.has(i)?'checked':'')+' /></td><td>'+(i+1)+'</td><td class="val-cell" title="'+escAttr(v.text)+'">'+esc(v.text)+'</td><td>'+(v.page_num||'')+'</td><td class="act-cell"><button class="act-btn">⋮</button></td></tr>';}
    html+='</tbody></table>';$extractedList.innerHTML=html;
    var diff=displayValues.length-columnValues.length;var ct=displayValues.length+' ext · JSON: '+columnValues.length;
    if(diff>0)ct+=' · <span class="count-mismatch">+'+diff+'</span>';else if(diff<0)ct+=' · <span class="count-mismatch">'+diff+'</span>';else ct+=' · <span class="count-match">✓</span>';
    $extractedCount.innerHTML=ct;
    var saCb=g('selAllCb');
    if(saCb)saCb.addEventListener('change',function(){var ch=this.checked;for(var i=0;i<displayValues.length;i++){if(ch)selectedRows.add(i);else selectedRows.delete(i);}
        var trs=$extractedList.querySelectorAll('tr[data-idx]');for(var i=0;i<trs.length;i++){var idx=parseInt(trs[i].dataset.idx);trs[i].querySelector('.rcb').checked=selectedRows.has(idx);trs[i].classList.toggle('row-selected',selectedRows.has(idx));}updateAllButtons();});
    var trs=$extractedList.querySelectorAll('tr[data-idx]');
    for(var i=0;i<trs.length;i++){(function(tr){var idx=parseInt(tr.dataset.idx);
        tr.querySelector('.rcb').addEventListener('change',function(){if(this.checked)selectedRows.add(idx);else selectedRows.delete(idx);tr.classList.toggle('row-selected',this.checked);if(saCb)saCb.checked=selectedRows.size===displayValues.length;updateAllButtons();});
        tr.querySelector('.act-btn').addEventListener('click',function(e){e.stopPropagation();showRowActions(idx,e.target);});
    })(trs[i]);}
    updateAllButtons();$compareSec.style.display='block';}

function roughMatch(a,b){var sa=String(a||'').trim(),sb=String(b||'').trim();if(sa===sb)return true;if(sa.toLowerCase()===sb.toLowerCase())return true;return false;}

/* ══════════════════════════════════════
   NAV + ZOOM
   ══════════════════════════════════════ */
function updateNav(){if($prevPage)$prevPage.disabled=currentPage<=1;if($nextPage)$nextPage.disabled=currentPage>=PAGE_COUNT;if($pageInd)$pageInd.textContent='Page '+currentPage+' / '+PAGE_COUNT;}
if($prevPage)$prevPage.addEventListener('click',function(){if(currentPage>1)loadPdfPage(currentPage-1);});
if($nextPage)$nextPage.addEventListener('click',function(){if(currentPage<PAGE_COUNT)loadPdfPage(currentPage+1);});
//function setZoom(z){zoom=Math.max(0.25,Math.min(z,3));$zoomLabel.textContent=Math.round(zoom*100)+'%';applyZoom();}
//if($zoomIn)$zoomIn.addEventListener('click',function(){setZoom(zoom+0.15);});
//if($zoomOut)$zoomOut.addEventListener('click',function(){setZoom(zoom-0.15);});
//if($fitBtn)$fitBtn.addEventListener('click',function(){if(imgNatW)setZoom(($pdfViewport.clientWidth-20)/imgNatW);});
//if($pdfViewport)$pdfViewport.addEventListener('wheel',function(e){if(e.ctrlKey||e.metaKey){e.preventDefault();setZoom(zoom+(e.deltaY>0?-0.1:0.1));}},{passive:false});
function getRotation(p){return pageRotation[p]||0;}
function status(msg){if($drawStatus)$drawStatus.textContent=msg;}
function esc(s){var d=document.createElement('div');d.textContent=s||'';return d.innerHTML;}
function escAttr(s){return String(s||'').replace(/"/g,'&quot;').replace(/</g,'&lt;');}

/* ══════════════════════════════════════
   NAVIGATION
   ══════════════════════════════════════ */
function updateNav() {
    if ($prevPage) $prevPage.disabled = currentPage <= 1;
    if ($nextPage) $nextPage.disabled = currentPage >= PAGE_COUNT;
    if ($pageInd) $pageInd.textContent = 'Page ' + currentPage + ' / ' + PAGE_COUNT;
}



/* ══════════════════════════════════════
   ZOOM
   ══════════════════════════════════════ */
function setZoom(z) {
    zoom = Math.max(0.25, Math.min(z, 3));
    if ($zoomLabel) $zoomLabel.textContent = Math.round(zoom * 100) + '%';
    applyZoom();
}

if ($zoomIn) $zoomIn.addEventListener('click', function() { setZoom(zoom + 0.15); });
if ($zoomOut) $zoomOut.addEventListener('click', function() { setZoom(zoom - 0.15); });
if ($fitBtn) $fitBtn.addEventListener('click', function() {
    if (imgNatW && $pdfViewport) setZoom(($pdfViewport.clientWidth - 20) / imgNatW);
});
if ($pdfViewport) $pdfViewport.addEventListener('wheel', function(e) {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(zoom + (e.deltaY > 0 ? -0.1 : 0.1)); }
}, { passive: false });

/* ══════════════════════════════════════
   ROTATION
   ══════════════════════════════════════ */
function getRotation(p) { return pageRotation[p] || 0; }

if ($rotateCW) $rotateCW.addEventListener('click', function() {
    pageRotation[currentPage] = (getRotation(currentPage) + 90) % 360;
    if ($rotLabel) $rotLabel.textContent = pageRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPdfPage(currentPage);
});
if ($rotateCCW) $rotateCCW.addEventListener('click', function() {
    pageRotation[currentPage] = (getRotation(currentPage) + 270) % 360;
    if ($rotLabel) $rotLabel.textContent = pageRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPdfPage(currentPage);
});

/* ══════════════════════════════════════
   DUAL COLUMN
   ══════════════════════════════════════ */
if ($dualColBtn) $dualColBtn.addEventListener('click', function() {
    if (dualStep > 0) {
        dualStep = 0; dualMode = false;
        dualRefData = null; dualTargetData = null;
        $dualColBtn.classList.remove('btn-dual-active');
        status('Dual mode cancelled.');
        return;
    }
    dualStep = 1; dualMode = true;
    dualRefData = null; dualTargetData = null;
    $dualColBtn.classList.add('btn-dual-active');
    status('📐 STEP 1: Draw box over REFERENCE column');
});

/* ══════════════════════════════════════
   UTILITY
   ══════════════════════════════════════ */
function status(msg) { if ($drawStatus) $drawStatus.textContent = msg; }
function esc(s) { var d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }
function escAttr(s) { return String(s || '').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
function canvasCoords(e, canvas) {
    var rect = canvas.getBoundingClientRect();
    var scaleX = canvas.width / rect.width;
    var scaleY = canvas.height / rect.height;
    return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
}

console.log('✅ extract.js fully loaded');

