"use strict";

var cmpData = null;
var currentPage = 1, cmpZoom = 0.5;
var imgNatW = 0, imgNatH = 0, pageDims = {};
var cmpRotation = {};

var $loading  = document.getElementById('loadingScreen');
var $summary  = document.getElementById('summaryStrip');
var $layout   = document.getElementById('compareLayout');
var $cmpBody  = document.getElementById('cmpBody');
var $mismatch = document.getElementById('mismatchOnly');
var $ocrHdr   = document.getElementById('ocrColHeader');
var $exportBtn = document.getElementById('exportCsvBtn');

var $pdfCanvas = document.getElementById('cmpPdfCanvas');
var $hlCanvas  = document.getElementById('cmpHlCanvas');
var $viewport  = document.getElementById('cmpPdfViewport');
var $prevBtn   = document.getElementById('cmpPrev');
var $nextBtn   = document.getElementById('cmpNext');
var $pageInd   = document.getElementById('cmpPageInd');
var $resizer   = document.getElementById('resizer');
var $zoomIn    = document.getElementById('cmpZoomIn');
var $zoomOut   = document.getElementById('cmpZoomOut');
var $zoomLabel = document.getElementById('cmpZoomLabel');
var $fitBtn    = document.getElementById('cmpFit');
var $cmpRotCW  = document.getElementById('cmpRotateCW');
var $cmpRotCCW = document.getElementById('cmpRotateCCW');
var $cmpRotLabel = document.getElementById('cmpRotLabel');

var isPDF = (typeof DOC_TYPE !== 'undefined') && DOC_TYPE === 'pdf';

function getCmpRotation(pg) { return cmpRotation[pg] || 0; }

/* ═══════ INIT ═══════ */
(async function() {
    try {
        var r = await fetch('/api/compare/' + SID);
        if (!r.ok) throw new Error(await r.text());
        cmpData = await r.json();
        if (cmpData.error) throw new Error(cmpData.error);

        if ($ocrHdr) $ocrHdr.textContent = isPDF ? 'PDF (OCR)' : 'Excel Value';
        document.getElementById('sumCol').textContent = cmpData.column_name;
        document.getElementById('sumMatch').textContent = cmpData.match_count;
        document.getElementById('sumMis').textContent = cmpData.mismatch_count;
        document.getElementById('sumTotal').textContent = cmpData.total;

        renderTable();

        $loading.style.display = 'none';
        $summary.style.display = 'flex';
        $layout.style.display = 'flex';

        if (isPDF && PAGE_COUNT > 0) {
            setTimeout(function() { loadPage(1); }, 300);
        }
    } catch (e) {
        $loading.innerHTML = '<p style="color:#f87171">Error: ' + e.message + '</p>';
    }
})();

/* ═══════ TABLE ═══════ */
function renderTable() {
    var only = $mismatch.checked;
    var docType = cmpData.doc_type || DOC_TYPE;

    if ($ocrHdr) $ocrHdr.textContent = (docType === 'excel') ? 'Excel Value' : 'PDF (OCR)';
    var srcHdr = document.getElementById('srcRowHeader');
    if (srcHdr) srcHdr.textContent = (docType === 'excel') ? 'Excel Row' : 'JSON Pg';

    var html = '';
    for (var i = 0; i < cmpData.comparison.length; i++) {
        var row = cmpData.comparison[i];
        if (only && row.is_match && !row.page_mismatch) continue;
        var cls = row.is_match ? 'row-match' : 'row-mismatch';
        if (row.page_mismatch) cls = 'row-mismatch';

        // ★ Status: value match/mismatch + page mismatch indicator
        var status = row.is_match ? '✅' : '❌';
        if (row.page_mismatch) status += ' 📄';

        // ★ Page cell: highlight if page numbers differ
        var pgStyle = row.page_mismatch ? 'background:rgba(234,179,8,0.2);color:#eab308;font-weight:600' : '';

        html += '<tr class="' + cls + '" data-idx="' + row.index + '" data-page="' + (row.page_num || '') + '">' +
            '<td class="row-num">' + (row.index + 1) + '</td>' +
            '<td class="status-cell">' + status + '</td>' +
            '<td class="' + (row.is_match ? 'cell-match' : 'cell-mismatch') + '">' + esc(row.json_value) + '</td>' +
            '<td class="' + (row.is_match ? 'cell-match' : 'cell-mismatch') + '">' + esc(row.ocr_value) + '</td>' +
            '<td class="page-cell">' + (row.page_num || '—') + '</td>' +
            '<td class="page-cell" style="' + pgStyle + '">' + ((docType === 'excel') ? (row.excel_row || '—') : (row.json_page || '—')) + (row.page_mismatch ? ' ≠' + (row.page_num||'') : '') + '</td>' +
            '</tr>';
    }
    if (!html) html = '<tr><td colspan="6" class="no-rows">All values match! 🎉</td></tr>';
    $cmpBody.innerHTML = html;

    if (isPDF) {
        var trs = $cmpBody.querySelectorAll('tr[data-page]');
        for (var i = 0; i < trs.length; i++) {
            (function(tr) {
                tr.addEventListener('click', function() {
                    var pg = parseInt(tr.dataset.page);
                    var idx = parseInt(tr.dataset.idx);
                    var after = function() {
                        scrollToHighlight(idx);
                        var all = $cmpBody.querySelectorAll('tr');
                        for (var j = 0; j < all.length; j++) all[j].classList.remove('active-row');
                        tr.classList.add('active-row');
                    };
                    if (pg && pg !== currentPage) loadPage(pg).then(after);
                    else after();
                });
            })(trs[i]);
        }
    }
}

if ($mismatch) $mismatch.addEventListener('change', renderTable);

/* ═══════ PDF PAGE — uses /api/pdf-image/ (original, working) ═══════ */
function loadPage(num) {
    if (!isPDF || !$pdfCanvas) return Promise.resolve();
    currentPage = num;
    updateNav();
    var rot = getCmpRotation(num);
    if ($cmpRotLabel) $cmpRotLabel.textContent = rot + '°';

    return fetch('/api/pdf-dims/' + SID + '/' + num + '?rotation=' + rot)
        .then(function(r) { return r.json(); })
        .then(function(d) {
            pageDims[num] = d;
            return new Promise(function(resolve) {
                var img = new Image();
                img.onload = function() {
                    imgNatW = img.naturalWidth;
                    imgNatH = img.naturalHeight;

                    // Fit to width
                    if ($viewport) {
                        var vpW = $viewport.clientWidth - 16;
                        if (imgNatW > 0 && vpW > 50) cmpZoom = vpW / imgNatW;
                        else cmpZoom = 0.4;
                    }
                    if ($zoomLabel) $zoomLabel.textContent = Math.round(cmpZoom * 100) + '%';

                    var w = Math.round(imgNatW * cmpZoom);
                    var h = Math.round(imgNatH * cmpZoom);

                    $pdfCanvas.width = w;
                    $pdfCanvas.height = h;
                    $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);

                    if ($hlCanvas) {
                        $hlCanvas.width = w;
                        $hlCanvas.height = h;
                    }

                    drawHighlights();
                    resolve();
                };
                img.onerror = function() { resolve(); };
                // ★ Using original /api/pdf-image/ endpoint
                img.src = '/api/comparison-image/' + SID + '/' + num + '?rotation=' + rot + '&t=' + Date.now();
            });
        });
}

/* ═══════ HIGHLIGHTS — drawn on client canvas ═══════ */
function drawHighlights() {
    if (!$hlCanvas || !cmpData) return;
    var ctx = $hlCanvas.getContext('2d');
    ctx.clearRect(0, 0, $hlCanvas.width, $hlCanvas.height);

    var dims = pageDims[currentPage];
    if (!dims) return;

    var scale = dims.render_scale * cmpZoom;
    var drawn = 0;

    for (var i = 0; i < cmpData.comparison.length; i++) {
        var row = cmpData.comparison[i];

        // ★ Skip if wrong page (handle string/number)
        var pg = row.page_num;
        if (pg === null || pg === undefined || pg === '') continue;
        if (parseInt(pg) !== currentPage) continue;

        // ★ Use bbox directly (no rotation transform for now)
        var bbox = row.original_bbox || row.bbox;
        if (!bbox) continue;
        if (!bbox.width || !bbox.height) continue;

        var pad = 4;
        var x = bbox.x * scale - pad;
        var y = bbox.y * scale - pad;
        var w = bbox.width * scale + pad * 2;
        var h = bbox.height * scale + pad * 2;

        // Skip offscreen
        if (x > $hlCanvas.width || y > $hlCanvas.height) continue;
        if (x + w < 0 || y + h < 0) continue;

        if (!row.is_match) {
            ctx.save();
            ctx.fillStyle = 'rgba(255, 0, 0, 0.2)';
            ctx.fillRect(x, y, w, h);
            ctx.strokeStyle = 'rgba(255, 0, 0, 0.85)';
            ctx.lineWidth = 2.5;
            ctx.strokeRect(x, y, w, h);
            ctx.fillStyle = 'rgba(255, 0, 0, 0.8)';
            ctx.fillRect(x - 6, y, 5, h);
            ctx.restore();
        } else {
            ctx.fillStyle = 'rgba(34, 197, 94, 0.06)';
            ctx.fillRect(x, y, w, h);
        }
        drawn++;
    }
    console.log('[HL] Drew ' + drawn + ' highlights on page ' + currentPage);
}

/* ═══════ SCROLL TO HIGHLIGHT ═══════ */
function scrollToHighlight(idx) {
    if (!cmpData || !$viewport || !$hlCanvas) return;
    var row = cmpData.comparison[idx];
    if (!row) return;

    var bbox = row.original_bbox || row.bbox;
    if (!bbox) return;

    var dims = pageDims[currentPage];
    if (!dims) return;

    var scale = dims.render_scale * cmpZoom;
    $viewport.scrollTo({ top: bbox.y * scale - $viewport.clientHeight / 3, behavior: 'smooth' });

    var ctx = $hlCanvas.getContext('2d');
    var pad = 6;
    var fx = bbox.x * scale - pad;
    var fy = bbox.y * scale - pad;
    var fw = bbox.width * scale + pad * 2;
    var fh = bbox.height * scale + pad * 2;

    var on = true, count = 0;
    var iv = setInterval(function() {
        drawHighlights();
        if (on) {
            ctx.save();
            ctx.fillStyle = 'rgba(37, 99, 235, 0.4)';
            ctx.fillRect(fx, fy, fw, fh);
            ctx.strokeStyle = 'rgba(37, 99, 235, 1)';
            ctx.lineWidth = 3;
            ctx.strokeRect(fx, fy, fw, fh);
            ctx.restore();
        }
        on = !on; count++;
        if (count > 6) { clearInterval(iv); drawHighlights(); }
    }, 250);
}

/* ═══════ ZOOM ═══════ */
function applyCompareZoom() {
    if (!$pdfCanvas || imgNatW === 0) return;
    var w = Math.round(imgNatW * cmpZoom);
    var h = Math.round(imgNatH * cmpZoom);
    $pdfCanvas.width = w;
    $pdfCanvas.height = h;
    if ($hlCanvas) { $hlCanvas.width = w; $hlCanvas.height = h; }
    var rot = typeof getCmpRotation === 'function' ? getCmpRotation(currentPage) : 0;
    var img = new Image();
    img.onload = function() {
        $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
    };
    img.src = '/api/comparison-image/' + SID + '/' + currentPage + '?rotation=' + rot + '&t=' + Date.now();
}

function setCmpZoom(z) {
    cmpZoom = Math.max(0.15, Math.min(z, 3));
    if ($zoomLabel) $zoomLabel.textContent = Math.round(cmpZoom * 100) + '%';
    applyCompareZoom();
}

if ($zoomIn) $zoomIn.addEventListener('click', function() { setCmpZoom(cmpZoom + 0.15); });
if ($zoomOut) $zoomOut.addEventListener('click', function() { setCmpZoom(cmpZoom - 0.15); });
if ($fitBtn) $fitBtn.addEventListener('click', function() {
    if ($viewport && imgNatW > 0) {
        cmpZoom = ($viewport.clientWidth - 16) / imgNatW;
        if ($zoomLabel) $zoomLabel.textContent = Math.round(cmpZoom * 100) + '%';
        applyCompareZoom();
    }
});
if ($viewport) $viewport.addEventListener('wheel', function(e) {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); setCmpZoom(cmpZoom + (e.deltaY > 0 ? -0.1 : 0.1)); }
}, { passive: false });

/* ═══════ NAVIGATION ═══════ */
function updateNav() {
    if ($prevBtn) $prevBtn.disabled = currentPage <= 1;
    if ($nextBtn) $nextBtn.disabled = currentPage >= PAGE_COUNT;
    if ($pageInd) $pageInd.textContent = 'Page ' + currentPage + ' / ' + PAGE_COUNT;
}
if ($prevBtn) $prevBtn.addEventListener('click', function() { if (currentPage > 1) loadPage(currentPage - 1); });
if ($nextBtn) $nextBtn.addEventListener('click', function() { if (currentPage < PAGE_COUNT) loadPage(currentPage + 1); });
document.addEventListener('keydown', function(e) {
    if (e.key === 'ArrowLeft') { e.preventDefault(); if ($prevBtn) $prevBtn.click(); }
    if (e.key === 'ArrowRight') { e.preventDefault(); if ($nextBtn) $nextBtn.click(); }
});

/* ═══════ ROTATION ═══════ */
if ($cmpRotCW) $cmpRotCW.addEventListener('click', function() {
    cmpRotation[currentPage] = (getCmpRotation(currentPage) + 90) % 360;
    if ($cmpRotLabel) $cmpRotLabel.textContent = cmpRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPage(currentPage);
});
if ($cmpRotCCW) $cmpRotCCW.addEventListener('click', function() {
    cmpRotation[currentPage] = (getCmpRotation(currentPage) + 270) % 360;
    if ($cmpRotLabel) $cmpRotLabel.textContent = cmpRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPage(currentPage);
});

/* ═══════ RESIZER ═══════ */
if ($resizer) {
    var rA = false, rX = 0, rW = 0;
    var $pL = document.querySelector('.panel-table-cmp');
    var $pR = document.querySelector('.panel-pdf-cmp');
    if ($pL && $pR) {
        $resizer.addEventListener('mousedown', function(e) {
            rA = true; rX = e.clientX; rW = $pL.getBoundingClientRect().width;
            document.body.style.cursor = 'col-resize'; document.body.style.userSelect = 'none'; e.preventDefault();
        });
        document.addEventListener('mousemove', function(e) {
            if (!rA) return;
            var tot = document.getElementById('compareLayout').getBoundingClientRect().width;
            var nw = Math.max(250, Math.min(rW + e.clientX - rX, tot - 300));
            $pL.style.flex = '0 0 ' + (nw / tot * 100) + '%';
            $pR.style.flex = '0 0 ' + (100 - nw / tot * 100 - 1) + '%';
        });
        document.addEventListener('mouseup', function() {
            if (!rA) return; rA = false;
            document.body.style.cursor = ''; document.body.style.userSelect = '';
            if ($viewport && imgNatW > 0) {
                cmpZoom = ($viewport.clientWidth - 16) / imgNatW;
                applyCompareZoom();
            }
        });
    }
}

/* ═══════ EXPORT ═══════ */
if ($exportBtn) $exportBtn.onclick = function() {
    if (!cmpData) return;
    var docType = cmpData.doc_type || DOC_TYPE;
    var csv = 'Index,JSON_Row,Status,JSON_Value,' + (docType === 'excel' ? 'Excel_Value' : 'OCR_Value') + ',Ext_Page,' + (docType === 'excel' ? 'Excel_Row' : 'JSON_Page') + '\n';
    for (var i = 0; i < cmpData.comparison.length; i++) {
        var r = cmpData.comparison[i];
        if (r.is_match) continue;
        csv += (r.index+1) + ',' + (r.json_row||'') + ',MISMATCH,' + csvEsc(r.json_value) + ',' + csvEsc(r.ocr_value) + ',' + (r.page_num||'') + ',' + ((docType==='excel') ? (r.excel_row||'') : (r.json_page||'')) + '\n';
    }
    var blob = new Blob([csv], {type:'text/csv'});
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = 'mismatches.csv'; a.click();
    URL.revokeObjectURL(url);
};

function csvEsc(v) { v = String(v || ''); return /[,"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
function esc(s) { var d = document.createElement('div'); d.textContent = s || ''; return d.innerHTML; }

var backBtn = document.getElementById('backBtn');
if (backBtn) backBtn.onclick = function(e) {
    e.preventDefault();
    window.location.href = backBtn.dataset.url;
};

console.log('✅ compare.js loaded | isPDF=' + isPDF + ' pages=' + PAGE_COUNT);

var remapBtn = document.getElementById('remapBtn');
if (remapBtn) {
    remapBtn.style.display = 'inline-flex';
    remapBtn.onclick = function(e) {
        e.preventDefault();
        // ★ Go back to extract page (data is preserved) with remap flag
        var backUrl = document.getElementById('backBtn')?.dataset?.url || '/';
        window.location.href = backUrl + '?remap=1';
    };
}

// ★ REMAP — opens mapping dialog directly on comparison page
var remapBtn = document.getElementById('remapBtn');
if (remapBtn) {
    remapBtn.style.display = 'inline-flex';
    remapBtn.onclick = function(e) {
        e.preventDefault();
        openRemapDialog();
    };
}

function openRemapDialog() {
    var old = document.getElementById('remapOv');
    if (old) old.remove();

    var ov = document.createElement('div');
    ov.id = 'remapOv';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

    ov.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;width:95vw;max-height:90vh;display:flex;flex-direction:column;overflow:hidden">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:.75rem 1rem;border-bottom:1px solid var(--border)">' +
            '<h3 style="margin:0">Change Column Mapping</h3>' +
            '<button id="rmX" class="btn-small">✖</button></div>' +
        '<div style="flex:1;overflow:auto;padding:.75rem">' +
            '<div style="margin-bottom:1rem">' +
                '<div style="display:flex;align-items:center;gap:.75rem;margin-bottom:.5rem">' +
                    '<strong style="color:var(--accent)">🗂️ JSON</strong>' +
                    '<select id="rmJsonSel" class="column-select" style="min-width:250px"><option value="">— Select JSON Field —</option></select></div>' +
                '<div id="rmJsonArea" style="overflow-x:auto;max-height:30vh;border:1px solid var(--border);border-radius:6px"></div></div>' +
            '<div>' +
                '<div style="display:flex;align-items:center;gap:.75rem;margin-bottom:.5rem">' +
                    '<strong style="color:var(--green)">📄 Extracted</strong>' +
                    '<span id="rmExtLbl" style="color:var(--text-muted);font-size:.85rem">Double-click column header below</span></div>' +
                '<div id="rmExtArea" style="overflow-x:auto;max-height:30vh;border:1px solid var(--border);border-radius:6px">' +
                    '<p style="padding:1rem;color:var(--text-muted)">Loading...</p></div></div></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;padding:.75rem 1rem;border-top:1px solid var(--border);flex-shrink:0">' +
            '<span id="rmStatus" style="font-size:.82rem;color:var(--text-muted)">Select a field from each side</span>' +
            '<div style="display:flex;gap:.5rem">' +
                '<button class="btn-small" id="rmCancel">Cancel</button>' +
                '<button class="btn-primary" id="rmRun" disabled>⚡ Compare</button></div></div></div>';

    document.body.appendChild(ov);

    ov.querySelector('#rmX').onclick = function() { ov.remove(); };
    ov.querySelector('#rmCancel').onclick = function() { ov.remove(); };
    ov.addEventListener('mousedown', function(ev) { if (ev.target === ov) ov.remove(); });

    var pickedJson = null, pickedExt = null;
    var jsonHdrs = [], extHdrs = [];

    // ★ Load JSON
    fetch('/api/json-table/' + SID).then(function(r){return r.json();}).then(function(d) {
        jsonHdrs = d.headers || [];
        var sel = ov.querySelector('#rmJsonSel');
        jsonHdrs.forEach(function(h, i) { sel.innerHTML += '<option value="'+i+'">'+esc(h)+'</option>'; });

        // Pre-select current
        if (cmpData && cmpData.column_name) {
            for (var i = 0; i < jsonHdrs.length; i++) {
                if (jsonHdrs[i] === cmpData.column_name) { sel.value = i; pickedJson = i; break; }
            }
        }

        drawJsonTable(pickedJson);

        sel.onchange = function() {
            pickedJson = sel.value !== '' ? parseInt(sel.value) : null;
            drawJsonTable(pickedJson);
            checkOk();
        };

        function drawJsonTable(hlCol) {
            var h = '<table class="mini-table" style="font-size:.78rem"><thead><tr>';
            jsonHdrs.forEach(function(hdr, ci) {
                var s = ci === hlCol ? 'background:rgba(37,99,235,0.2);color:var(--accent);font-weight:700' : '';
                h += '<th style="white-space:nowrap;'+s+'">'+esc(hdr)+'</th>';
            });
            h += '</tr></thead><tbody>';
            (d.rows || []).slice(0, 10).forEach(function(row) {
                h += '<tr>'; row.forEach(function(c, ci) {
                    var s = ci === hlCol ? 'background:rgba(37,99,235,0.08)' : '';
                    h += '<td style="white-space:nowrap;'+s+'">'+esc(c)+'</td>';
                }); h += '</tr>';
            });
            ov.querySelector('#rmJsonArea').innerHTML = h + '</tbody></table>';
        }
    }).catch(function(e) { console.error('[REMAP] JSON load error:', e); });

    // ★ Load extracted data
    fetch('/api/get-page-tables/' + SID).then(function(r){return r.json();}).then(function(d) {
        var tables = d.tables || {};
        var pgs = Object.keys(tables).sort(function(a,b){return parseInt(a)-parseInt(b);});
        
        console.log('[REMAP] Pages:', pgs.length, 'tables:', Object.keys(tables));

        if (!pgs.length) {
            ov.querySelector('#rmExtArea').innerHTML = '<p style="padding:1rem;color:var(--red)">No extracted data found</p>';
            return;
        }

        extHdrs = tables[pgs[0]].headers || [];
        var allRows = [];
        pgs.forEach(function(p) { (tables[p].rows || []).forEach(function(r2) { allRows.push(r2); }); });

        console.log('[REMAP] Headers:', extHdrs.length, 'Rows:', allRows.length);

        drawExtTable(pickedExt);

        function drawExtTable(hlCol) {
            var h = '<table class="mini-table" style="font-size:.78rem"><thead><tr>';
            extHdrs.forEach(function(hdr, ci) {
                var s = ci === hlCol ? 'background:rgba(34,197,94,0.2);color:var(--green);font-weight:700' : '';
                h += '<th class="rmEH" data-ci="'+ci+'" style="white-space:nowrap;cursor:pointer;user-select:none;'+s+'" title="Double-click to select">'+esc(hdr)+'</th>';
            });
            h += '</tr></thead><tbody>';
            allRows.slice(0, 10).forEach(function(row) {
                h += '<tr>';
                for (var i = 0; i < extHdrs.length; i++) {
                    var s = i === hlCol ? 'background:rgba(34,197,94,0.08)' : '';
                    h += '<td style="white-space:nowrap;'+s+'">'+esc(i < row.length ? row[i] : '')+'</td>';
                }
                h += '</tr>';
            });
            if (allRows.length > 10) h += '<tr><td colspan="'+extHdrs.length+'" style="color:var(--text-muted)">+' + (allRows.length-10) + ' more</td></tr>';
            ov.querySelector('#rmExtArea').innerHTML = h + '</tbody></table>';

            // ★ Wire double-click on headers (after DOM update)
            setTimeout(function() {
                ov.querySelectorAll('.rmEH').forEach(function(th) {
                    th.ondblclick = function() {
                        pickedExt = parseInt(th.dataset.ci);
                        ov.querySelector('#rmExtLbl').textContent = '✅ ' + extHdrs[pickedExt];
                        ov.querySelector('#rmExtLbl').style.color = 'var(--green)';
                        drawExtTable(pickedExt);
                        checkOk();
                    };
                });
            }, 50);
        }
    }).catch(function(e) {
        console.error('[REMAP] Extract load error:', e);
        ov.querySelector('#rmExtArea').innerHTML = '<p style="padding:1rem;color:var(--red)">Error loading: '+e.message+'</p>';
    });

    function checkOk() {
        var s = ov.querySelector('#rmStatus');
        var r = ov.querySelector('#rmRun');
        if (pickedJson !== null && pickedExt !== null) {
            s.textContent = '✅ JSON "' + jsonHdrs[pickedJson] + '" ↔ Extracted "' + extHdrs[pickedExt] + '"';
            r.disabled = false;
        } else {
            s.textContent = 'Select a field from each side';
            r.disabled = true;
        }
    }

    checkOk();

    // ★ Compare
    ov.querySelector('#rmRun').onclick = async function() {
        if (pickedJson === null || pickedExt === null) { alert('Select both'); return; }
        this.disabled = true; this.textContent = '⏳…';

        try {
            var r = await fetch('/api/compare-page/' + SID, {
                method: 'POST', headers:{'Content-Type':'application/json'},
                body: JSON.stringify({json_col_idx: pickedJson, extracted_col_idx: pickedExt}),
            });
            var d = await r.json();
            if (d.error) throw new Error(d.error);

            // ★ Update comparison without page reload
            cmpData = d;
            document.getElementById('sumCol').textContent = d.column_name;
            document.getElementById('sumMatch').textContent = d.match_count;
            document.getElementById('sumMis').textContent = d.mismatch_count;
            document.getElementById('sumTotal').textContent = d.total;
            renderTable();
            if (isPDF && PAGE_COUNT > 0) loadPage(currentPage);

            ov.remove();
        } catch(e) {
            alert('Error: ' + e.message);
            this.disabled = false;
            this.textContent = '⚡ Compare';
        }
    };
}

// ★ Re-render PDF on window/panel resize
window.addEventListener('resize', function() {
    if (isPDF && imgNatW > 0) {
        fitToWidth();
        applyCompareZoom();
    }
});

// ★ Also handle resizer releasing
if ($resizer) {
    document.addEventListener('mouseup', function() {
        if (isPDF && imgNatW > 0) {
            setTimeout(function() {
                fitToWidth();
                applyCompareZoom();
            }, 100);
        }
    });
}