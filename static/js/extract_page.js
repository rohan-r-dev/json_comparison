"use strict";

var currentPage = 1, pageTables = {}, pageDims = {};
var isDrawing = false, drawSX = 0, drawSY = 0, currentRect = null;
var imgNatW = 0, imgNatH = 0, peZoom = 1.0;
var columnMapping = {};  // ★ JSON field idx → extracted col idx

var $pdfCanvas = document.getElementById('pePdfCanvas');
var $drawCanvas = document.getElementById('peDrawCanvas');
var $viewport = document.getElementById('pePdfViewport');
var $prev = document.getElementById('pePrev');
var $next = document.getElementById('peNext');
var $pageInd = document.getElementById('pePageInd');
var $editBtn = document.getElementById('peEditBtn');
var $compareBtn = document.getElementById('peCompareBtn');
var $bottom = document.getElementById('peBottom');
var $status = document.getElementById('peStatus');
var $tableScroll = document.getElementById('peTableScroll');
var $hint = document.getElementById('peHint');
var $zoomIn = document.getElementById('peZoomIn');
var $zoomOut = document.getElementById('peZoomOut');
var $zoomLabel = document.getElementById('peZoomLabel');
var peRotation = {};  // page_num → degrees
var $peRotCW = document.getElementById('peRotCW');
var $peRotCCW = document.getElementById('peRotCCW');
var $peRotLabel = document.getElementById('peRotLabel');
var $headerBtn = document.getElementById('peHeaderBtn');
var headerMode = false;
var capturedHeaders = null;
var $headerPanel = document.getElementById('peHeaderPanel');
var $headerList = document.getElementById('peHeaderList');
var $editHeaders = document.getElementById('peEditHeaders');
var $headerModal = document.getElementById('peHeaderModal');
var $editHeaders = document.getElementById('peEditHeaders');


// ★ Mark extract mode on page load
fetch('/api/save-state/' + SID, {
    method: 'POST',
    headers: {'Content-Type':'application/json'},
    body: JSON.stringify({extract_mode: 'page'}),
}).catch(function(){});

// ★ Bottom pane resizer
(function() {
    var resizer = document.getElementById('peResizer');
    var bottom = document.getElementById('peBottom');
    var layout = document.querySelector('.page-extract-layout');
    if (!resizer || !bottom) return;

    var startY = 0, startH = 0, dragging = false;

    resizer.addEventListener('mousedown', function(e) {
        e.preventDefault();
        dragging = true;
        startY = e.clientY;
        startH = bottom.offsetHeight;
        resizer.classList.add('dragging');
        document.body.style.cursor = 'ns-resize';
        document.body.style.userSelect = 'none';
    });

    document.addEventListener('mousemove', function(e) {
        if (!dragging) return;
        var delta = startY - e.clientY;  // drag up = larger
        var newH = Math.max(60, Math.min(startH + delta, window.innerHeight * 0.8));
        bottom.style.height = newH + 'px';
    });

    document.addEventListener('mouseup', function() {
        if (!dragging) return;
        dragging = false;
        resizer.classList.remove('dragging');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
    });
})();


(function(){
    var btn = document.getElementById('peCompareBtn');
    if (!btn) return;

    var lastJsonIdx = null, lastExtIdx = null;  // ★ Remember selections

    // ★ Load saved selections
    fetch('/api/load-state/' + SID).then(function(r){return r.json();}).then(function(s) {
        if (s.lastJsonIdx !== undefined) lastJsonIdx = s.lastJsonIdx;
        if (s.lastExtIdx !== undefined) lastExtIdx = s.lastExtIdx;
    }).catch(function(){});

    btn.onclick = function() { openCompareDialog(); };

    function openCompareDialog() {
        if (Object.keys(pageTables).length === 0) { alert('Extract data first'); return; }

        var old = document.getElementById('peCmpOv');
        if (old) old.remove();

        var ov = document.createElement('div');
        ov.id = 'peCmpOv';
        ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

        ov.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;width:95vw;max-height:90vh;display:flex;flex-direction:column;overflow:hidden">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;padding:.75rem 1rem;border-bottom:1px solid var(--border)">' +
                '<h3 style="margin:0">Map Extracted Column → JSON Field</h3>' +
                '<button class="btn-small" id="cmpX">✖</button></div>' +

            '<div style="flex:1;overflow:auto;padding:.75rem">' +

                '<!-- JSON Section -->' +
                '<div style="margin-bottom:1rem">' +
                    '<div style="display:flex;align-items:center;gap:.75rem;margin-bottom:.5rem">' +
                        '<strong style="color:var(--accent)">🗂️ JSON Data</strong>' +
                        '<select id="cmpJsonSel" class="column-select" style="min-width:250px"><option value="">— Select JSON Field —</option></select>' +
                    '</div>' +
                    '<div id="cmpJsonTbl" style="overflow-x:auto;max-height:35vh;border:1px solid var(--border);border-radius:6px"></div>' +
                '</div>' +

                '<!-- Extracted Section -->' +
                '<div>' +
                    '<div style="display:flex;align-items:center;gap:.75rem;margin-bottom:.5rem">' +
                        '<strong style="color:var(--green)">📄 Extracted Data</strong>' +
                        '<span id="cmpExtLbl" style="color:var(--text-muted);font-size:.85rem">Double-click a column header to select</span>' +
                    '</div>' +
                    '<div id="cmpExtTbl" style="overflow-x:auto;max-height:35vh;border:1px solid var(--border);border-radius:6px"></div>' +
                '</div>' +

            '</div>' +

            '<div style="display:flex;justify-content:space-between;align-items:center;padding:.75rem 1rem;border-top:1px solid var(--border);flex-shrink:0">' +
                '<span id="cmpStatus" style="font-size:.82rem;color:var(--text-muted)">Select a field from each side</span>' +
                '<div style="display:flex;gap:.5rem">' +
                    '<button class="btn-small" id="cmpCancel">Cancel</button>' +
                    '<button class="btn-primary" id="cmpRun" disabled>⚡ Compare</button></div></div></div>';
        document.body.appendChild(ov);

        document.getElementById('cmpX').onclick = function() { ov.remove(); };
        document.getElementById('cmpCancel').onclick = function() { ov.remove(); };
        ov.addEventListener('mousedown', function(ev) { if (ev.target === ov) ov.remove(); });

        var selectedJsonIdx = lastJsonIdx;
        var selectedExtIdx = lastExtIdx;
        var jsonData = null;

        // ★ Load JSON
        fetch('/api/json-table/' + SID).then(function(r){return r.json();}).then(function(d) {
            jsonData = d;
            var sel = document.getElementById('cmpJsonSel');
            d.headers.forEach(function(h, i) {
                var opt = '<option value="'+i+'"'+(selectedJsonIdx===i?' selected':'')+'>'+esc(h)+'</option>';
                sel.innerHTML += opt;
            });
            renderJsonTable(selectedJsonIdx);

            sel.onchange = function() {
                var runBtn = document.getElementById('cmpRun');
                if (runBtn) {
                    runBtn.disabled = !(sel.value !== '' && runBtn.dataset.extIdx);
                }
                renderJsonTable(sel.value !== '' ? parseInt(sel.value) : null);
            };

            if (selectedJsonIdx !== null) sel.value = selectedJsonIdx;
        });

        function renderJsonTable(highlightCol) {
            if (!jsonData) return;
            var h = '<table class="mini-table" style="font-size:.78rem"><thead><tr>';
            jsonData.headers.forEach(function(hdr, ci) {
                var hl = ci === highlightCol ? 'background:rgba(37,99,235,0.2);color:var(--accent);font-weight:700' : '';
                h += '<th style="white-space:nowrap;'+hl+'">'+esc(hdr)+'</th>';
            });
            h += '</tr></thead><tbody>';
            jsonData.rows.slice(0, 15).forEach(function(row) {
                h += '<tr>';
                row.forEach(function(c, ci) {
                    var hl = ci === highlightCol ? 'background:rgba(37,99,235,0.1);font-weight:600' : '';
                    h += '<td style="white-space:nowrap;'+hl+'">'+esc(c)+'</td>';
                });
                h += '</tr>';
            });
            if (jsonData.rows.length > 15) h += '<tr><td colspan="'+jsonData.headers.length+'" style="color:var(--text-muted)">+' + (jsonData.rows.length-15) + ' more</td></tr>';
            document.getElementById('cmpJsonTbl').innerHTML = h + '</tbody></table>';
        }

        // ★ Load extracted table
        var allH = [], allR = [];
        var pgs = Object.keys(pageTables).sort(function(a,b){return parseInt(a)-parseInt(b);});
        if (pgs.length) {
            allH = pageTables[pgs[0]].headers || [];
            pgs.forEach(function(p) { (pageTables[p].rows||[]).forEach(function(r) { allR.push(r); }); });
        }

        console.log('[CMP] Pages:', pgs, 'Headers:', allH.length, 'Rows:', allR.length, 'pageTables keys:', Object.keys(pageTables));

        function renderExtTable(highlightCol) {
            var h = '<table class="mini-table" style="font-size:.78rem"><thead><tr>';
            allH.forEach(function(hdr, ci) {
                var hl = ci === highlightCol ? 'background:rgba(34,197,94,0.2);color:var(--green);font-weight:700' : '';
                h += '<th class="cmpEH" data-ci="'+ci+'" style="white-space:nowrap;cursor:pointer;'+hl+'" title="Double-click to select">'+esc(hdr)+'</th>';
            });
            h += '</tr></thead><tbody>';
            allR.slice(0, 15).forEach(function(row) {
                h += '<tr>';
                for (var ci = 0; ci < allH.length; ci++) {
                    var hl = ci === highlightCol ? 'background:rgba(34,197,94,0.1);font-weight:600' : '';
                    h += '<td style="white-space:nowrap;'+hl+'">'+esc(ci < row.length ? row[ci] : '')+'</td>';
                }
                h += '</tr>';
            });
            if (allR.length > 15) h += '<tr><td colspan="'+allH.length+'" style="color:var(--text-muted)">+' + (allR.length-15) + ' more</td></tr>';
            document.getElementById('cmpExtTbl').innerHTML = h + '</tbody></table>';

            // Wire double-click on headers
            ov.querySelectorAll('.cmpEH').forEach(function(th) {
                th.addEventListener('dblclick', function() {
                    ov.querySelectorAll('.cmpEH').forEach(function(t) { t.style.background=''; t.style.color=''; });
                    th.style.background = 'var(--accent-soft)'; th.style.color = 'var(--green)';
                    
                    var ci = parseInt(th.dataset.ci);
                    // ★ Store on the button directly
                    var runBtn = document.getElementById('cmpRun');
                    if (runBtn) {
                        runBtn.dataset.extIdx = ci;
                        runBtn.disabled = !document.getElementById('cmpJsonSel').value;
                    }
                    
                    var lbl = document.getElementById('cmpExtLbl');
                    if (lbl) { lbl.textContent = '✅ ' + allH[ci]; lbl.style.color = 'var(--green)'; }
                    
                    var status = document.getElementById('cmpStatus');
                    if (status && document.getElementById('cmpJsonSel').value) {
                        status.textContent = '✅ Ready to compare';
                    }
                });
            });
        }

        renderExtTable(selectedExtIdx);

        function updateStatus() {
            var s = document.getElementById('cmpStatus');
            var r = document.getElementById('cmpRun');
            if (selectedJsonIdx !== null && selectedExtIdx !== null) {
                s.textContent = '✅ Ready: JSON "' + jsonData.headers[selectedJsonIdx] + '" ↔ Extracted "' + allH[selectedExtIdx] + '"';
                r.disabled = false;
            } else {
                s.textContent = 'Select a field from each side';
                r.disabled = true;
            }
        }

        updateStatus();

        // ★ Compare
        document.getElementById('cmpRun').onclick = async function() {
                var jIdx = parseInt(document.getElementById('cmpJsonSel').value);
                var eIdx = parseInt(this.dataset.extIdx);  // ★ Read from button's data attribute
                
                console.log('[CMP] JSON:', jIdx, 'EXT:', eIdx);
                
                if (isNaN(jIdx) || isNaN(eIdx)) { 
                    alert('Select both columns.\nJSON: ' + (isNaN(jIdx) ? 'NOT selected' : 'OK') + '\nExtracted: ' + (isNaN(eIdx) ? 'NOT selected' : 'OK')); 
                    return; 
                }

                this.disabled = true;
                this.textContent = '⏳…';

                try {
                    for (var pk in pageTables) {
                        await fetch('/api/save-page-table/' + SID + '/' + pk, {
                            method: 'POST', headers:{'Content-Type':'application/json'},
                            body: JSON.stringify({table: pageTables[pk]}),
                        });
                    }

                    var r = await fetch('/api/compare-page/' + SID, {
                        method: 'POST', headers:{'Content-Type':'application/json'},
                        body: JSON.stringify({json_col_idx: jIdx, extracted_col_idx: eIdx}),
                    });
                    var d = await r.json();
                    if (d.error) throw new Error(d.error);
                    
                    ov.remove();
                    window.location.href = '/compare/' + SID;
                } catch(e) {
                    alert('Error: ' + e.message);
                    this.disabled = false;
                    this.textContent = '⚡ Compare';
                }
            };
    }

    // ★ Expose for remap button on comparison page
    window.openPageCompareDialog = openCompareDialog;
})();


function getPeRotation(pg) { return peRotation[pg] || 0; }

if ($peRotCW) $peRotCW.onclick = function() {
    peRotation[currentPage] = (getPeRotation(currentPage) + 90) % 360;
    if ($peRotLabel) $peRotLabel.textContent = peRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPdfPage(currentPage);
};

if ($peRotCCW) $peRotCCW.onclick = function() {
    peRotation[currentPage] = (getPeRotation(currentPage) + 270) % 360;
    if ($peRotLabel) $peRotLabel.textContent = peRotation[currentPage] + '°';
    delete pageDims[currentPage];
    loadPdfPage(currentPage);
};



function updateHeaderPanel() {
    var list = document.getElementById('peHeaderList');
    if (!list) return;
    if (!capturedHeaders || capturedHeaders.length === 0) {
        list.innerHTML = '<p style="color:var(--text-muted);font-size:0.8rem;padding:0.5rem">Click "Set Headers"</p>';
        return;
    }
    var html = '';
    for (var i = 0; i < capturedHeaders.length; i++) {
        html += '<div class="pe-hp-item"><span class="pe-hp-num">' + (i+1) + '</span>' + esc(capturedHeaders[i]) + '</div>';
    }
    list.innerHTML = html;
}

// ★ Header capture mode
var headerList = [];  // [{text: 'Name', x0: 10, x1: 170}, ...]
var headerMode = false;

// ★ Load existing headers on init
function loadHeaders() {
    if (capturedHeaders && capturedHeaders.length > 0) {
        headerList = capturedHeaders.slice();
    }
    renderHeaderPane();
}

// ★ Header button: toggle header mode on/off
if ($headerBtn) $headerBtn.onclick = function() {
    headerMode = !headerMode;
    $headerBtn.classList.toggle('btn-dual-active', headerMode);

    if (headerMode) {
        $headerBtn.textContent = '✅ Done (' + headerList.length + ')';
        $hint.textContent = '📋 Draw a box around EACH header. Click Done when finished.';
    } else {
        $headerBtn.textContent = '📋 Set Headers';
        if (headerList.length > 0) {
            // ★ Save headers with positions
            capturedHeaders = headerList.map(function(h) {
                return typeof h === 'string' ? h : h.text;
            });

            var colPositions = headerList.map(function(h) {
                return typeof h === 'object' ? {x0: h.x0, x1: h.x1} : null;
            }).filter(function(p) { return p; });

            console.log('[HEADERS] Saving ' + capturedHeaders.length + ' headers, ' + colPositions.length + ' positions');

            // ★ Save to headers endpoint
            fetch('/api/save-headers/' + SID, {
                method: 'POST', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({
                    headers: capturedHeaders,
                    positions: colPositions,
                }),
            });

            // ★ Also save positions to state (so they survive page reload)
            fetch('/api/save-state/' + SID, {
                method: 'POST', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({
                    headerPositions: colPositions,
                }),
            });

            for (var p in pageTables) {
                if (pageTables[p]) {
                    pageTables[p].headers = capturedHeaders.slice();
                    pageTables[p].col_count = capturedHeaders.length;
                }
            }
            $hint.textContent = '✅ ' + capturedHeaders.length + ' headers saved. Draw box to extract data.';
            updatePreview();
        }
    }
    renderHeaderPane();
};

// ★ Capture single header (called when drawing in header mode)
async function captureHeaders(bbox) {
    try {
        var rot = typeof getPeRotation === 'function' ? getPeRotation(currentPage) : 0;
        var r = await fetch('/api/capture-single-header/' + SID + '/' + currentPage, {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({bbox: bbox, rotation: rot}),
        });
        var d = await r.json();
        if (d.error) throw new Error(d.error);

        var dims = pageDims[currentPage];
        var s = dims ? dims.render_scale * peZoom : 2.0;
        headerList.push({
            text: d.text,
            x0: currentRect.x / s,
            x1: (currentRect.x + currentRect.w) / s,
        });

        if ($headerBtn) $headerBtn.textContent = '✅ Done (' + headerList.length + ')';
        $hint.textContent = '📋 Header ' + headerList.length + ': "' + d.text + '"';
        renderHeaderPane();
        currentRect = null;
        $drawCanvas.getContext('2d').clearRect(0, 0, $drawCanvas.width, $drawCanvas.height);
    } catch(e) { $hint.textContent = '❌ ' + e.message; }
}

// ★ Right pane: editable header list (NO popup)
function renderHeaderPane() {
    var list = document.getElementById('peHeaderList');
    if (!list) return;
    if (headerList.length === 0) {
        list.innerHTML = '<p style="color:var(--text-muted);font-size:0.8rem;padding:0.5rem">Click "Set Headers" then draw boxes</p>';
        return;
    }
    var html = '';
    for (var i = 0; i < headerList.length; i++) {
        var h = typeof headerList[i] === 'string' ? headerList[i] : headerList[i].text;
        html += '<div class="pe-hp-item" style="gap:0.2rem">' +
            '<span class="pe-hp-num">' + (i+1) + '</span>' +
            '<input type="text" class="pe-hp-input" data-i="' + i + '" value="' + h.replace(/"/g,'&quot;') + '" ' +
                'style="flex:1;background:transparent;border:1px solid transparent;color:var(--text-primary);font-size:0.75rem;padding:0.15rem 0.3rem;border-radius:3px;outline:none;min-width:0" />' +
            '<button class="pe-hp-del" data-i="' + i + '" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:0.75rem;padding:0 3px">✕</button>' +
        '</div>';
    }
    html += '<button id="peHpAdd" style="width:100%;padding:0.3rem;margin-top:0.3rem;background:var(--bg-primary);border:1px dashed var(--border);border-radius:4px;color:var(--text-muted);cursor:pointer;font-size:0.75rem">+ Add</button>';
    list.innerHTML = html;

    list.querySelectorAll('.pe-hp-input').forEach(function(inp) {
        inp.onfocus = function() { inp.style.borderColor='var(--accent)'; inp.style.background='var(--bg-hover)'; };
        inp.onblur = function() {
            inp.style.borderColor='transparent'; inp.style.background='transparent';
            var idx = parseInt(inp.dataset.i);
            if (typeof headerList[idx] === 'object') headerList[idx].text = inp.value.trim() || 'Col';
            else headerList[idx] = inp.value.trim() || 'Col';
        };
    });

    list.querySelectorAll('.pe-hp-del').forEach(function(btn) {
        btn.onclick = function(ev) {
            ev.stopPropagation();
            headerList.splice(parseInt(btn.dataset.i), 1);
            if ($headerBtn && headerMode) $headerBtn.textContent = '✅ Done (' + headerList.length + ')';
            renderHeaderPane();
        };
    });

    var addBtn = document.getElementById('peHpAdd');
    if (addBtn) addBtn.onclick = function() {
        headerList.push({text: 'New Column', x0: 0, x1: 0});
        renderHeaderPane();
    };
}

    // ★ Wire add button
    var addBtn = document.getElementById('peHpAdd');
    if (addBtn) addBtn.onclick = function() {
        headerList.push('New Column');
        renderHeaderPane();
        // Focus the new input
        var inputs = list.querySelectorAll('.pe-hp-input');
        if (inputs.length) { inputs[inputs.length-1].focus(); inputs[inputs.length-1].select(); }
    };


// ★ Edit headers button in right panel title
var $editHeaders = document.getElementById('peEditHeaders');
if ($editHeaders) $editHeaders.onclick = function() {
    // Toggle edit mode — just focus the first input
    var inputs = document.querySelectorAll('.pe-hp-input');
    if (inputs.length) inputs[0].focus();
};



function updateHeaderPanelLive() {
    var list = document.getElementById('peHeaderList');
    if (!list) return;
    if (headerList.length === 0) {
        list.innerHTML = '<p style="color:var(--text-muted);font-size:0.8rem;padding:0.5rem">Draw boxes on headers</p>';
        return;
    }
    var html = '';
    for (var i = 0; i < headerList.length; i++) {
        html += '<div class="pe-hp-item" style="cursor:pointer" data-hi="' + i + '">' +
            '<span class="pe-hp-num">' + (i+1) + '</span>' +
            '<span style="flex:1;overflow:hidden;text-overflow:ellipsis">' + esc(headerList[i]) + '</span>' +
            '<button class="pe-hp-del" data-hi="' + i + '" style="background:none;border:none;color:var(--red);cursor:pointer;font-size:0.8rem;padding:0 4px">✕</button>' +
        '</div>';
    }
    list.innerHTML = html;

    // Wire delete buttons
    list.querySelectorAll('.pe-hp-del').forEach(function(btn) {
        btn.onclick = function(ev) {
            ev.stopPropagation();
            headerList.splice(parseInt(btn.dataset.hi), 1);
            $headerBtn.textContent = '✅ Done (' + headerList.length + ')';
            updateHeaderPanelLive();
        };
    });
}


(async function() { await loadPdfPage(1); await loadSaved(); })();

// ── PDF ──
async function loadPdfPage(num) {
    currentPage = num;
    $prev.disabled = num <= 1;
    $next.disabled = num >= PAGE_COUNT;
    $pageInd.textContent = 'Page ' + num + ' / ' + PAGE_COUNT;
    
    var rot = getPeRotation(num);
    if ($peRotLabel) $peRotLabel.textContent = rot + '°';

    if (!pageDims[num]) {
        var r = await fetch('/api/pdf-dims/' + SID + '/' + num + '?rotation=' + rot);
        pageDims[num] = await r.json();
    }

    return new Promise(function(res) {
        var img = new Image();
        img.onload = function() {
            imgNatW = img.naturalWidth;
            imgNatH = img.naturalHeight;
            if (peZoom === 1.0) peZoom = 1.0;
            var w = Math.round(imgNatW * peZoom);
            var h = Math.round(imgNatH * peZoom);
            $pdfCanvas.width = w; $pdfCanvas.height = h;
            $drawCanvas.width = w; $drawCanvas.height = h;
            $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
            currentRect = null;
            $drawCanvas.getContext('2d').clearRect(0, 0, w, h);
            if ($zoomLabel) $zoomLabel.textContent = Math.round(peZoom * 100) + '%';
            $editBtn.disabled = !pageTables[num];
            updatePreview();
            res();
        };
        img.onerror = function() { res(); };
        // ★ Pass rotation
        img.src = '/api/pdf-image/' + SID + '/' + num + '?rotation=' + rot + '&t=' + Date.now();
    });
}

function applyZoom() {
    var rot = getPeRotation(currentPage);
    var w = Math.round(imgNatW * peZoom);
    var h = Math.round(imgNatH * peZoom);
    $pdfCanvas.width = w; $pdfCanvas.height = h;
    $drawCanvas.width = w; $drawCanvas.height = h;
    if ($zoomLabel) $zoomLabel.textContent = Math.round(peZoom * 100) + '%';
    var img = new Image();
    img.onload = function() {
        $pdfCanvas.getContext('2d').drawImage(img, 0, 0, w, h);
        $drawCanvas.getContext('2d').clearRect(0, 0, w, h);
        currentRect = null;
    };
    img.src = '/api/pdf-image/' + SID + '/' + currentPage + '?rotation=' + rot;
}
// ★ Navigation (onclick to prevent duplicates)
$prev.onclick = function() { if (currentPage > 1) loadPdfPage(currentPage - 1); };
$next.onclick = function() { if (currentPage < PAGE_COUNT) loadPdfPage(currentPage + 1); };

// ★ Zoom
if ($zoomIn) $zoomIn.onclick = function() { peZoom = Math.min(peZoom + 0.15, 3); applyZoom(); };
if ($zoomOut) $zoomOut.onclick = function() { peZoom = Math.max(peZoom - 0.15, 0.2); applyZoom(); };
if ($viewport) $viewport.addEventListener('wheel', function(e) {
    if (e.ctrlKey || e.metaKey) { e.preventDefault(); peZoom = Math.max(0.2, Math.min(peZoom + (e.deltaY > 0 ? -0.1 : 0.1), 3)); applyZoom(); }
}, {passive:false});

// ── Drawing ──
function canvasCoords(e) {
    var r = $drawCanvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * ($drawCanvas.width / r.width), y: (e.clientY - r.top) * ($drawCanvas.height / r.height) };
}

$drawCanvas.onmousedown = function(e) {
    isDrawing = true;
    var p = canvasCoords(e);
    drawSX = p.x; drawSY = p.y; currentRect = null;
};

$drawCanvas.onmousemove = function(e) {
    if (!isDrawing) return;
    var p = canvasCoords(e);
    currentRect = { x: Math.min(drawSX,p.x), y: Math.min(drawSY,p.y), w: Math.abs(p.x-drawSX), h: Math.abs(p.y-drawSY) };
    var ctx = $drawCanvas.getContext('2d');
    ctx.clearRect(0, 0, $drawCanvas.width, $drawCanvas.height);
    ctx.save();
    ctx.strokeStyle = 'rgba(168,85,247,0.9)'; ctx.fillStyle = 'rgba(168,85,247,0.1)';
    ctx.lineWidth = 2;
    ctx.fillRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);
    ctx.strokeRect(currentRect.x, currentRect.y, currentRect.w, currentRect.h);
    ctx.restore();
};

$drawCanvas.onmouseup = async function() {
    if (!isDrawing) return; isDrawing = false;
    if (!currentRect || currentRect.w < 20 || currentRect.h < 20) { currentRect = null; return; }
    await doExtract();
};

$drawCanvas.oncontextmenu = function(e) { e.preventDefault(); };

// ── Extract ──
async function doExtract() {
    var dims = pageDims[currentPage]; if (!dims) return;
    var s = dims.render_scale * peZoom;
    var rot = getPeRotation(currentPage);
    var bbox = { x: currentRect.x/s, y: currentRect.y/s, width: currentRect.w/s, height: currentRect.h/s };

    if (headerMode) {
        await captureHeaders(bbox);
    } else {
        await extractData(bbox);
    }
}


function openSplitDialog(text, onApply) {
    var existing = document.getElementById('peSplitDlg');
    if (existing) existing.remove();

    var dlg = document.createElement('div');
    dlg.id = 'peSplitDlg';
    dlg.style.cssText = 'position:fixed;inset:0;z-index:10001;background:rgba(0,0,0,0.7);display:flex;align-items:center;justify-content:center';

    dlg.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.5rem;width:550px;max-width:90vw">' +
        '<div style="font-size:1rem;font-weight:700;margin-bottom:0.75rem">✂️ Split Column</div>' +
        '<div style="margin-bottom:0.75rem;font-size:0.85rem;color:var(--text-secondary)">Click on the text below to place the split point, or enter a character position:</div>' +

        '<div style="margin-bottom:0.75rem">' +
            '<label style="font-size:0.78rem;color:var(--text-muted)">Position:</label>' +
            '<input type="number" id="splitPos" value="' + Math.floor(text.length/2) + '" min="1" max="' + (text.length-1) + '" ' +
                'style="width:60px;margin:0 0.5rem;padding:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;text-align:center" />' +
        '</div>' +

        '<!-- ★ Visual text with clickable positions -->' +
        '<div style="background:var(--bg-primary);border-radius:6px;padding:0.75rem;margin-bottom:0.75rem;overflow-x:auto">' +
            '<div id="splitVisual" style="font-family:monospace;font-size:1.1rem;white-space:pre;cursor:text;position:relative;display:inline-block"></div>' +
        '</div>' +

        '<div style="margin-bottom:0.75rem">' +
            '<div style="display:flex;gap:1rem;font-size:0.85rem">' +
                '<div><strong style="color:var(--accent)">Left:</strong> <span id="splitLeft"></span></div>' +
                '<div><strong style="color:var(--green)">Right:</strong> <span id="splitRight"></span></div>' +
            '</div>' +
        '</div>' +

        '<div style="display:flex;justify-content:flex-end;gap:0.5rem">' +
            '<button class="btn-small" id="splitCancel">Cancel</button>' +
            '<button class="btn-primary" id="splitApply">✂️ Split</button>' +
        '</div>' +
    '</div>';

    document.body.appendChild(dlg);

    var pos = Math.floor(text.length / 2);

    function updateVisual() {
        var html = '';
        for (var i = 0; i < text.length; i++) {
            var ch = text[i] === ' ' ? '·' : esc(text[i]);
            var style = 'cursor:pointer;padding:1px 0;';
            if (i < pos) style += 'color:var(--accent);';
            else style += 'color:var(--green);';
            if (i === pos) style += 'border-left:3px solid var(--red);padding-left:2px;';
            html += '<span class="split-ch" data-i="' + i + '" style="' + style + '">' + ch + '</span>';
        }
        document.getElementById('splitVisual').innerHTML = html;
        document.getElementById('splitLeft').textContent = '"' + text.substring(0, pos).trim() + '"';
        document.getElementById('splitRight').textContent = '"' + text.substring(pos).trim() + '"';
        document.getElementById('splitPos').value = pos;

        // Wire character clicks
        dlg.querySelectorAll('.split-ch').forEach(function(sp) {
            sp.onclick = function() {
                pos = parseInt(sp.dataset.i);
                updateVisual();
            };
        });
    }

    updateVisual();

    document.getElementById('splitPos').oninput = function() {
        pos = Math.max(1, Math.min(parseInt(this.value) || 1, text.length - 1));
        updateVisual();
    };

    document.getElementById('splitCancel').onclick = function() { dlg.remove(); };
    document.getElementById('splitApply').onclick = function() { dlg.remove(); onApply(pos); };
    dlg.addEventListener('mousedown', function(ev) { if (ev.target === dlg) dlg.remove(); });
}




async function extractData(bbox) {
    $hint.textContent = '⏳ Extracting…';
    try {
        var r = await fetch('/api/extract-full-page/' + SID + '/' + currentPage, {
            method: 'POST', headers: {'Content-Type':'application/json'},
            body: JSON.stringify({bbox: bbox, append: true}),
        });
        var d = await r.json();
        if (d.error) throw new Error(d.error);

        // ★ Server handles appending — just store result
        if (capturedHeaders && capturedHeaders.length > 0) {
            d.table.headers = capturedHeaders.slice();
        }
        pageTables[currentPage] = d.table;

        $editBtn.disabled = false;
        $compareBtn.disabled = false;
        $hint.textContent = '✅ ' + d.table.row_count + ' total rows × ' + d.table.col_count + ' cols';
        currentRect = null;
        $drawCanvas.getContext('2d').clearRect(0, 0, $drawCanvas.width, $drawCanvas.height);
        updatePreview();
    } catch(e) { $hint.textContent = '❌ ' + e.message; }
}

async function loadSaved() {
    var savedPositions = null;
    try {
        var r = await fetch('/api/get-page-tables/' + SID);
        var d = await r.json();
        if (d.tables) {
            for (var k in d.tables) pageTables[parseInt(k)] = d.tables[k];
            if (Object.keys(pageTables).length > 0) { updatePreview(); $editBtn.disabled = false; $compareBtn.disabled = false; }
            // ★ Load headers from first table
            for (var k2 in d.tables) {
                var t = d.tables[k2];
                if (t.headers && t.headers.length > 0 && t.headers[0] !== 'Extracted Text' && !t.headers[0].startsWith('Col ')) {
                    capturedHeaders = t.headers;
                    break;
                }
            }
        }
    } catch(e) {}
    // ★ Also load saved header positions from state
    try {
        var r2 = await fetch('/api/load-state/' + SID);
        var s = await r2.json();
        if (s.columnMapping) columnMapping = s.columnMapping;
        if (s.headerPositions) savedPositions = s.headerPositions;
    } catch(e) {}

    // ★ Rebuild headerList with positions if we have both names and positions
    if (capturedHeaders && capturedHeaders.length > 0) {
        if (savedPositions && savedPositions.length >= capturedHeaders.length) {
            // Restore as objects with x0/x1
            headerList = capturedHeaders.map(function(name, i) {
                var pos = savedPositions[i] || {};
                return { text: name, x0: pos.x0 || 0, x1: pos.x1 || 0 };
            });
            console.log('[LOAD] Restored ' + headerList.length + ' headers WITH positions');
        } else {
            headerList = capturedHeaders.slice();
            console.log('[LOAD] Restored ' + headerList.length + ' headers (no positions)');
        }
        renderHeaderPane();
    }
    loadHeaders();
}

// ── Preview ──
function updatePreview() {
    var pages = Object.keys(pageTables).sort(function(a,b){return a-b;});
    var resizer = document.getElementById('peResizer');
    if (!pages.length) {
        $bottom.style.display = 'none';
        if (resizer) resizer.style.display = 'none';
        return;
    }
    $bottom.style.display = 'block';
    if (resizer) resizer.style.display = 'flex';

    var total = 0; pages.forEach(function(p) { total += (pageTables[p].rows||[]).length; });
    $status.innerHTML = pages.length + ' pages · ' + total + ' rows';

    var table = pageTables[currentPage];
    if (!table) { $tableScroll.innerHTML = '<p style="padding:1rem;color:var(--text-muted)">Not extracted</p>'; return; }

    var html = '<table class="mini-table"><thead><tr><th>#</th>';
    (table.headers||[]).forEach(function(h) { html += '<th>' + esc(h) + '</th>'; });
    html += '</tr></thead><tbody>';
    (table.rows||[]).forEach(function(row, ri) {
        html += '<tr><td>' + (ri+1) + '</td>';
        row.forEach(function(c) {
            var s = (!c || c === '<not found>') ? 'color:var(--yellow)' : '';
            html += '<td style="'+s+'">' + esc(c) + '</td>';
        });
        html += '</tr>';
    });
    $tableScroll.innerHTML = html + '</tbody></table>';
}

// ── Editor (reuse from previous) ──
$editBtn.onclick = function() { openEditor(currentPage); };

function openEditor(pageNum) {
    var table = pageTables[pageNum];
    if (!table) { alert('No data for page ' + pageNum); return; }

    var old = document.getElementById('peEditorOverlay');
    if (old) old.remove();

    var ov = document.createElement('div');
    ov.id = 'peEditorOverlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:10000;background:rgba(0,0,0,0.95);display:flex;flex-direction:column';

    // ★ Controls bar
    var bar = document.createElement('div');
    bar.style.cssText = 'display:flex;gap:4px;align-items:center;padding:6px 10px;background:var(--bg-secondary);border-bottom:1px solid var(--border);flex-wrap:wrap;flex-shrink:0';
    bar.innerHTML = '<strong style="margin-right:8px">Page ' + pageNum + '</strong>' +
        '<button class="btn-small" id="xAddA" disabled>⬆Row</button>' +
        '<button class="btn-small" id="xAddB" disabled>⬇Row</button>' +
        '<button class="btn-small btn-merge" id="xMerge" disabled>↕Merge</button>' +
        '<button class="btn-small btn-merge-n" id="xMergeN" disabled>🔢N</button>' +
        '<button class="btn-small" id="xAnchorMerge" style="background:rgba(168,85,247,0.15);color:#a855f7;border:1px solid rgba(168,85,247,0.3)">🎯 Anchor</button>' +
        '<button class="btn-small btn-danger" id="xDelR" disabled>🗑Row</button>' +
        '<button class="btn-small btn-danger" id="xDelC" disabled>🗑Col</button>' +
        '<button class="btn-small" id="peEdFillDown" disabled style="background:rgba(234,179,8,0.12);color:#eab308;border-color:rgba(234,179,8,0.3)">↓ Fill</button>' +
        '<button class="btn-small btn-split-sel" id="xClear" disabled>🔄Clear</button>' +
        '<span style="color:var(--border)">|</span>' +
        '<button class="btn-small btn-insert" id="xAddCol">➕Col</button>' +
        '<button class="btn-small" id="xMvL" disabled>⬅Left</button>' +
        '<button class="btn-small" id="xMvR" disabled>➡Right</button>' +
        '<span style="color:var(--border)">|</span>' +
        '<button class="btn-small btn-split-sel" id="xSplit" disabled>✂Split</button>' +
        '<button class="btn-small" id="xTransform" style="background:rgba(234,179,8,0.12);color:#eab308;border-color:rgba(234,179,8,0.3)">✏️Trim/Fix</button>' +
        '<button class="btn-small" id="xRedistribute" style="background:rgba(16,185,129,0.12);color:#10b981;border-color:rgba(16,185,129,0.3)">🔀 Redist</button>' +
        '<span style="flex:1"></span>' +
        '<span id="xInfo" style="font-size:0.75rem;color:var(--text-muted)"></span>' +
        '<button class="btn-primary" id="xSave" style="padding:4px 16px">💾Save</button>' +
        '<button class="btn-small" id="xClose">✖</button>';
    ov.appendChild(bar);

    // ★ Table area
    var area = document.createElement('div');
    area.id = 'xTableArea';
    area.style.cssText = 'flex:1;overflow:auto';
    ov.appendChild(area);

    document.body.appendChild(ov);

    // Data
    var ed = {headers: (table.headers||[]).slice(), rows: (table.rows||[]).map(function(r){return(r||[]).slice();})};
    var maxC = ed.headers.length;
    ed.rows.forEach(function(r){if(r.length>maxC)maxC=r.length;});
    if(maxC<1)maxC=1;
    while(ed.headers.length<maxC)ed.headers.push('Col '+(ed.headers.length+1));
    ed.rows.forEach(function(r){while(r.length<maxC)r.push('<not found>');});
    if(ed.rows.length===0)ed.rows.push(ed.headers.map(function(){return '<not found>';}));

    var sel = new Set(), drag = false, dR = -1, dC = -1;

    function sRows(){var s=new Set();sel.forEach(function(k){s.add(parseInt(k.split('-')[0]));});return Array.from(s).sort(function(a,b){return a-b;});}
    function sCols(){var s=new Set();sel.forEach(function(k){s.add(parseInt(k.split('-')[1]));});return Array.from(s).sort(function(a,b){return a-b;});}

    function upd(){
        var rows=sRows(),n=sel.size;
        var i=document.getElementById('xInfo');
        if(i)i.textContent=n>0?n+' cells ('+rows.length+' rows)':ed.rows.length+'r × '+ed.headers.length+'c';
        ['xAddA','xAddB'].forEach(function(id){var b=document.getElementById(id);if(b)b.disabled=rows.length!==1;});
        ['xDelR','xClear','xMvL','xMvR'].forEach(function(id){var b=document.getElementById(id);if(b)b.disabled=n<1;});
        var mb=document.getElementById('xMerge');if(mb)mb.disabled=rows.length<2;
        var mn=document.getElementById('xMergeN');if(mn)mn.disabled=rows.length<2;
        var dc=document.getElementById('xDelC');if(dc)dc.disabled=sCols().length<1;
        var sp=document.getElementById('xSplit');if(sp){sp.disabled=sCols().length!==1||n<1;}
        var tf=document.getElementById('xTransform');if(tf){tf.disabled=false;} // ★ Always enabled
        var fb = document.getElementById('peEdFillDown');
        if (fb) fb.disabled = sCols().length < 1;
        var fb=document.getElementById('peEdFillDown');if(fb)fb.disabled=sCols().length<1;
    }

    function render(){
        var nc=ed.headers.length;
        var h='<table style="border-collapse:collapse;font-size:0.8rem;width:max-content;min-width:100%">';
        // Col checkboxes
        h+='<tr><td style="border:1px solid var(--border);padding:2px;background:var(--bg-secondary)"></td><td style="border:1px solid var(--border);padding:2px;background:var(--bg-secondary)"></td>';
        for(var c=0;c<nc;c++)h+='<td style="text-align:center;border:1px solid var(--border);padding:2px;background:var(--bg-secondary)"><input type="checkbox" class="xCCB" data-c="'+c+'"/></td>';
        h+='</tr>';
        // Headers
        h+='<tr><th style="width:28px;position:sticky;top:0;z-index:3;background:var(--bg-secondary);border:1px solid var(--border);padding:3px"><input type="checkbox" id="xSelAll"/></th>';
        h+='<th style="position:sticky;top:0;z-index:3;background:var(--bg-secondary);border:1px solid var(--border);padding:3px">#</th>';
        for(var c=0;c<nc;c++)h+='<th class="xCH" data-c="'+c+'" style="position:sticky;top:0;z-index:3;background:var(--bg-secondary);border:1px solid var(--border);padding:3px 6px;cursor:pointer;white-space:nowrap">'+esc(ed.headers[c])+'</th>';
        h+='</tr>';
        // Rows
        for(var r=0;r<ed.rows.length;r++){
            h+='<tr><td style="text-align:center;border:1px solid var(--border);padding:2px"><input type="checkbox" class="xRCB" data-r="'+r+'"/></td>';
            h+='<td style="color:var(--text-muted);border:1px solid var(--border);padding:2px;text-align:center">'+(r+1)+'</td>';
            for(var c=0;c<nc;c++){
                var v=ed.rows[r][c]||'<not found>';
                var k=r+'-'+c;
                var st='border:1px solid var(--border);padding:3px 5px;min-width:70px;max-width:220px;white-space:nowrap;cursor:cell;';
                if(sel.has(k))st+='background:rgba(37,99,235,0.2);outline:1px solid var(--accent);';
                if(!v||v==='<not found>')st+='color:var(--yellow);font-style:italic;';
                h+='<td class="xC" data-r="'+r+'" data-c="'+c+'" contenteditable="true" style="'+st+'">'+esc(v)+'</td>';
            }
            h+='</tr>';
        }
        area.innerHTML=h+'</table>';
        wire();upd();
    }

    function hl(){
        ov.querySelectorAll('.xC').forEach(function(c){
            var k=c.dataset.r+'-'+c.dataset.c,s=sel.has(k);
            c.style.background=s?'rgba(37,99,235,0.2)':'';
            c.style.outline=s?'1px solid var(--accent)':'';
        });
    }

    function wire(){
        var sa=document.getElementById('xSelAll');
        if(sa)sa.onchange=function(){sel.clear();if(this.checked)for(var r=0;r<ed.rows.length;r++)for(var c=0;c<ed.headers.length;c++)sel.add(r+'-'+c);hl();upd();};
        ov.querySelectorAll('.xCCB').forEach(function(cb){cb.onchange=function(){var c=parseInt(cb.dataset.c);for(var r=0;r<ed.rows.length;r++){var k=r+'-'+c;if(cb.checked)sel.add(k);else sel.delete(k);}hl();upd();};});
        ov.querySelectorAll('.xRCB').forEach(function(cb){cb.onchange=function(){var r=parseInt(cb.dataset.r);for(var c=0;c<ed.headers.length;c++){var k=r+'-'+c;if(cb.checked)sel.add(k);else sel.delete(k);}hl();upd();};});
        ov.querySelectorAll('.xCH').forEach(function(th){th.onclick=function(){var c=parseInt(th.dataset.c),all=true;for(var r=0;r<ed.rows.length;r++)if(!sel.has(r+'-'+c)){all=false;break;}for(var r=0;r<ed.rows.length;r++){var k=r+'-'+c;if(all)sel.delete(k);else sel.add(k);}hl();upd();};});
        ov.querySelectorAll('.xC').forEach(function(cell){
            cell.onmousedown=function(ev){if(document.activeElement===cell)return;var r=parseInt(cell.dataset.r),c=parseInt(cell.dataset.c);if(!ev.ctrlKey&&!ev.metaKey)sel.clear();sel.add(r+'-'+c);drag=true;dR=r;dC=c;hl();upd();};
            cell.onmouseenter=function(){if(!drag)return;var r=parseInt(cell.dataset.r),c=parseInt(cell.dataset.c);sel.clear();for(var ri=Math.min(dR,r);ri<=Math.max(dR,r);ri++)for(var ci=Math.min(dC,c);ci<=Math.max(dC,c);ci++)sel.add(ri+'-'+ci);hl();upd();};
        });
        document.onmouseup=function(){drag=false;};
    }

    function rd(){ov.querySelectorAll('.xC').forEach(function(c){var r=parseInt(c.dataset.r),ci=parseInt(c.dataset.c);if(r<ed.rows.length){while(ed.rows[r].length<=ci)ed.rows[r].push('<not found>');ed.rows[r][ci]=c.textContent.trim()||'<not found>';}});}

    // Buttons
    document.getElementById('xAddA').onclick=function(){rd();var s=sRows();if(s.length!==1)return;ed.rows.splice(s[0],0,ed.headers.map(function(){return '<not found>';}));sel.clear();render();};
    document.getElementById('xAddB').onclick=function(){rd();var s=sRows();if(s.length!==1)return;ed.rows.splice(s[0]+1,0,ed.headers.map(function(){return '<not found>';}));sel.clear();render();};

    // ★ DELETE ROW — completely rewritten
    document.getElementById('xDelR').onclick=function(){
        rd();
        // Get selected row indices
        var rowSet = new Set();
        sel.forEach(function(k) { rowSet.add(parseInt(k.split('-')[0])); });
        var rows = Array.from(rowSet).sort(function(a,b){return a-b;});

        console.log('[DEL] sel.size=' + sel.size + ', unique rows=' + JSON.stringify(rows) + ', ed.rows.length=' + ed.rows.length);

        if (rows.length === 0) return;
        if (rows.length >= ed.rows.length) {
            alert('Cannot delete all rows');
            return;
        }
        if (rows.length > 3 && !confirm('Delete ' + rows.length + ' rows?')) return;

        // Build new rows array excluding selected indices
        var newRows = [];
        for (var i = 0; i < ed.rows.length; i++) {
            if (!rowSet.has(i)) {
                newRows.push(ed.rows[i]);
            }
        }
        console.log('[DEL] Before: ' + ed.rows.length + ' rows, After: ' + newRows.length + ' rows');
        ed.rows = newRows;
        sel.clear();
        render();
    };

    document.getElementById('xDelC').onclick=function(){rd();sCols().reverse().forEach(function(c){ed.headers.splice(c,1);ed.rows.forEach(function(r){if(c<r.length)r.splice(c,1);});});sel.clear();render();};
    document.getElementById('xClear').onclick=function(){rd();sel.forEach(function(k){var p=k.split('-');ed.rows[parseInt(p[0])][parseInt(p[1])]='<not found>';});render();};
    document.getElementById('peEdFillDown').onclick=function(){rd();var cols=sCols();if(!cols.length)return;var f=0;cols.forEach(function(ci){var lv='';for(var r=0;r<ed.rows.length;r++){var v=ed.rows[r][ci]||'';if(v&&v!=='<not found>'){lv=v;}else if(lv){ed.rows[r][ci]=lv;f++;}}});sel.clear();render();var i=document.getElementById('xInfo');if(i)i.textContent='Filled '+f;};
    document.getElementById('xMvL').onclick=function(){rd();sRows().forEach(function(ri){var cols=[];sel.forEach(function(k){var p=k.split('-');if(parseInt(p[0])===ri)cols.push(parseInt(p[1]));});cols.sort(function(a,b){return a-b;}).forEach(function(ci){if(ci>0){var v=ed.rows[ri][ci];ed.rows[ri][ci]='<not found>';ed.rows[ri][ci-1]=(!ed.rows[ri][ci-1]||ed.rows[ri][ci-1]==='<not found>')?v:ed.rows[ri][ci-1]+' '+v;}});});var ns=new Set();sel.forEach(function(k){var p=k.split('-'),r=parseInt(p[0]),c=parseInt(p[1]);if(c>0)ns.add(r+'-'+(c-1));});sel=ns;render();};
    document.getElementById('xMvR').onclick=function(){rd();var mx=ed.headers.length-1;sRows().forEach(function(ri){var cols=[];sel.forEach(function(k){var p=k.split('-');if(parseInt(p[0])===ri)cols.push(parseInt(p[1]));});cols.sort(function(a,b){return b-a;}).forEach(function(ci){if(ci<mx){var v=ed.rows[ri][ci];ed.rows[ri][ci]='<not found>';while(ed.rows[ri].length<=ci+1)ed.rows[ri].push('<not found>');ed.rows[ri][ci+1]=(!ed.rows[ri][ci+1]||ed.rows[ri][ci+1]==='<not found>')?v:v+' '+ed.rows[ri][ci+1];}});});var ns=new Set();sel.forEach(function(k){var p=k.split('-'),r=parseInt(p[0]),c=parseInt(p[1]);if(c<mx)ns.add(r+'-'+(c+1));});sel=ns;render();};

    // ★ Merge
    document.getElementById('xMerge').onclick=function(){rd();var rows=sRows();if(rows.length<2)return;for(var i=1;i<rows.length;i++)if(rows[i]!==rows[i-1]+1){alert('Consecutive only');return;}var f=rows[0];for(var c=0;c<ed.headers.length;c++){var p=[];for(var r=0;r<rows.length;r++){var v=ed.rows[rows[r]][c]||'';if(v&&v!=='<not found>')p.push(v);}ed.rows[f][c]=p.length?p.join(' '):'<not found>';}for(var i=rows.length-1;i>0;i--)ed.rows.splice(rows[i],1);sel.clear();render();};

    // ★ TRIM/FIX — completely rewritten to be simple and always work
    document.getElementById('xTransform').onclick = function() {
        rd();

        // ★ Always show the column picker — never rely on sel
        var nc = ed.headers.length;
        var pickDlg = document.createElement('div');
        pickDlg.style.cssText = 'position:fixed;inset:0;z-index:10003;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

        var ph = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:500px;max-width:95vw;max-height:85vh;overflow:auto">' +
            '<div style="font-size:1.1rem;font-weight:700;margin-bottom:0.5rem">✏️ Trim / Fix Column</div>' +
            '<p style="font-size:0.85rem;color:var(--text-secondary);margin:0 0 1rem">Select which column(s) to transform:</p>';

        for (var ci = 0; ci < nc; ci++) {
            // Show sample value
            var sample = '';
            for (var ri = 0; ri < Math.min(ed.rows.length, 30); ri++) {
                var v = ed.rows[ri][ci] || '';
                if (v && v !== '<not found>') { sample = v; break; }
            }
            ph += '<label style="display:flex;align-items:center;gap:0.5rem;padding:0.35rem 0.5rem;cursor:pointer;border-radius:4px;margin-bottom:2px;border:1px solid transparent" ' +
                'onmouseover="this.style.borderColor=\'var(--accent)\'" onmouseout="this.style.borderColor=\'transparent\'">' +
                '<input type="checkbox" class="tfPick" value="' + ci + '"/>' +
                '<strong style="font-size:0.85rem;min-width:120px">' + esc(ed.headers[ci]) + '</strong>' +
                '<span style="font-size:0.78rem;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(sample) + '</span>' +
                '</label>';
        }

        ph += '<div style="display:flex;gap:1rem;margin-top:1rem;border-top:1px solid var(--border);padding-top:1rem">' +
            '<div style="flex:1">' +
                '<div style="font-size:0.85rem;font-weight:600;margin-bottom:0.4rem">Operation:</div>' +
                '<select id="tfOp" style="width:100%;padding:0.35rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px">' +
                    '<option value="prefix">Remove prefix/suffix</option>' +
                    '<option value="replace">Find & replace</option>' +
                    '<option value="trim">Trim whitespace</option>' +
                '</select>' +
            '</div>' +
            '<div style="flex:1" id="tfParamArea">' +
                '<div style="font-size:0.85rem;font-weight:600;margin-bottom:0.4rem">Parameters:</div>' +
                '<div id="tfParams"></div>' +
            '</div>' +
        '</div>' +

        '<div id="tfPreviewArea" style="margin-top:0.75rem;max-height:200px;overflow:auto"></div>' +

        '<div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:1rem">' +
            '<button class="btn-small" id="tfCancel">Cancel</button>' +
            '<button class="btn-primary" id="tfApply">✏️ Apply</button>' +
        '</div></div>';

        pickDlg.innerHTML = ph;
        document.body.appendChild(pickDlg);

        function getSelectedCols() {
            var cols = [];
            pickDlg.querySelectorAll('.tfPick:checked').forEach(function(cb) { cols.push(parseInt(cb.value)); });
            return cols;
        }

        function updateParams() {
            var op = pickDlg.querySelector('#tfOp').value;
            var p = pickDlg.querySelector('#tfParams');
            if (op === 'prefix') {
                p.innerHTML = '<input id="tfA" placeholder="Remove from start" style="width:100%;padding:0.3rem;margin-bottom:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace"/>' +
                    '<input id="tfB" placeholder="Remove from end" style="width:100%;padding:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace"/>';
            } else if (op === 'replace') {
                p.innerHTML = '<input id="tfA" placeholder="Find" style="width:100%;padding:0.3rem;margin-bottom:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace"/>' +
                    '<input id="tfB" placeholder="Replace with" style="width:100%;padding:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace"/>';
            } else {
                p.innerHTML = '<label style="font-size:0.85rem"><input type="checkbox" id="tfA" checked/> Trim whitespace</label><br>' +
                    '<label style="font-size:0.85rem"><input type="checkbox" id="tfB"/> Collapse spaces</label>';
            }
            // Wire live preview
            p.querySelectorAll('input').forEach(function(inp) {
                inp.oninput = updatePreview;
                inp.onchange = updatePreview;
            });
            updatePreview();
        }

        function transformValue(val, op) {
            if (!val || val === '<not found>') return val;
            var a = pickDlg.querySelector('#tfA');
            var b = pickDlg.querySelector('#tfB');
            if (op === 'prefix') {
                var pref = a ? a.value : '';
                var suf = b ? b.value : '';
                if (pref && val.startsWith(pref)) val = val.substring(pref.length);
                if (suf && val.endsWith(suf)) val = val.substring(0, val.length - suf.length);
                return val.trim();
            } else if (op === 'replace') {
                var find = a ? a.value : '';
                var repl = b ? b.value : '';
                if (find) { while (val.indexOf(find) !== -1) val = val.replace(find, repl); }
                return val;
            } else {
                if (a && a.checked) val = val.trim();
                if (b && b.checked) val = val.replace(/\s+/g, ' ');
                return val;
            }
        }

        function updatePreview() {
            var cols = getSelectedCols();
            var op = pickDlg.querySelector('#tfOp').value;
            if (cols.length === 0) {
                pickDlg.querySelector('#tfPreviewArea').innerHTML = '<p style="color:var(--text-muted);font-size:0.8rem">Select a column to see preview</p>';
                return;
            }
            var h = '<table style="border-collapse:collapse;width:100%;font-size:0.78rem">' +
                '<tr><th style="border:1px solid var(--border);padding:2px 4px;background:var(--bg-secondary)">Before</th>' +
                '<th style="border:1px solid var(--border);padding:2px 4px;background:var(--bg-secondary)">After</th></tr>';
            var changed = 0, shown = 0;
            for (var ri = 0; ri < ed.rows.length && shown < 8; ri++) {
                for (var ci2 = 0; ci2 < cols.length; ci2++) {
                    var v = ed.rows[ri][cols[ci2]] || '';
                    if (!v || v === '<not found>') continue;
                    var nv = transformValue(v, op);
                    var diff = v !== nv;
                    if (diff) changed++;
                    h += '<tr><td style="border:1px solid var(--border);padding:2px 4px;font-family:monospace;' + (diff ? 'background:rgba(239,68,68,0.1)' : '') + '">' + esc(v) + '</td>' +
                        '<td style="border:1px solid var(--border);padding:2px 4px;font-family:monospace;font-weight:' + (diff ? '600' : 'normal') + ';' + (diff ? 'background:rgba(34,197,94,0.1)' : '') + '">' + esc(nv) + '</td></tr>';
                    shown++;
                }
            }
            h += '</table>';
            pickDlg.querySelector('#tfPreviewArea').innerHTML = (changed > 0 ? '<div style="font-size:0.8rem;margin-bottom:0.3rem;font-weight:600">' + changed + ' changes in preview</div>' : '') + h;
        }

        pickDlg.querySelector('#tfOp').onchange = updateParams;
        pickDlg.querySelector('#tfCancel').onclick = function() { pickDlg.remove(); };
        pickDlg.addEventListener('mousedown', function(ev) { if (ev.target === pickDlg) pickDlg.remove(); });

        pickDlg.querySelector('#tfApply').onclick = function() {
            var cols = getSelectedCols();
            var op = pickDlg.querySelector('#tfOp').value;
            if (cols.length === 0) { alert('Select at least one column'); return; }
            var applied = 0;
            cols.forEach(function(ci) {
                for (var r = 0; r < ed.rows.length; r++) {
                    var v = ed.rows[r][ci] || '';
                    var nv = transformValue(v, op);
                    if (nv !== v) { ed.rows[r][ci] = nv; applied++; }
                }
            });
            pickDlg.remove();
            sel.clear();
            render();
            var info = document.getElementById('xInfo');
            if (info) info.textContent = '✏️ Transformed ' + applied + ' cells';
        };

        // Wire column checkbox changes to update preview
        pickDlg.querySelectorAll('.tfPick').forEach(function(cb) { cb.onchange = updatePreview; });
        updateParams();
    };

    // ★ Merge N
    document.getElementById('xMergeN').onclick=function(){rd();var rows=sRows();if(rows.length<2)return;var n=prompt('Merge every N rows:','2');if(!n)return;n=parseInt(n);if(isNaN(n)||n<2)return;rows.sort(function(a,b){return a-b;});var nc=ed.headers.length,before=[],merged=[],after=[];for(var i=0;i<rows[0];i++)before.push(ed.rows[i]);for(var g=0;g<rows.length;g+=n){var end=Math.min(g+n,rows.length),mr=[];for(var c=0;c<nc;c++){var p=[];for(var gi=g;gi<end;gi++){var v=ed.rows[rows[gi]][c]||'';if(v&&v!=='<not found>')p.push(v);}mr.push(p.length?p.join(' '):'<not found>');}merged.push(mr);}for(var i=rows[rows.length-1]+1;i<ed.rows.length;i++)after.push(ed.rows[i]);ed.rows=before.concat(merged).concat(after);sel.clear();render();};

    // ★ Anchor Merge — smart merge using an anchor column with unique values per logical row
    document.getElementById('xAnchorMerge').onclick = function() {
        rd();
        var nc = ed.headers.length;
        var nr = ed.rows.length;
        if (nr < 2) { alert('Need at least 2 rows'); return; }

        // Build dialog
        var d = document.createElement('div');
        d.style.cssText = 'position:fixed;inset:0;z-index:10002;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

        // Analyze each column: count non-empty cells to help user pick anchor
        var colStats = [];
        for (var ci = 0; ci < nc; ci++) {
            var filled = 0, empty = 0, unique = new Set();
            for (var ri = 0; ri < nr; ri++) {
                var v = (ed.rows[ri][ci] || '').trim();
                if (v && v !== '<not found>') { filled++; unique.add(v); } else { empty++; }
            }
            colStats.push({ col: ci, name: ed.headers[ci], filled: filled, empty: empty, unique: unique.size });
        }

        var optHtml = '';
        for (var ci = 0; ci < nc; ci++) {
            var cs = colStats[ci];
            var hint = cs.filled + ' filled, ' + cs.unique + ' unique';
            optHtml += '<option value="' + ci + '">' + esc(cs.name) + ' (' + hint + ')</option>';
        }

        d.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:700px;max-width:95vw;max-height:90vh;display:flex;flex-direction:column;overflow:hidden">' +
            '<h3 style="margin:0 0 .5rem">🎯 Anchor Column Merge</h3>' +
            '<p style="font-size:0.82rem;color:var(--text-secondary);margin:0 0 .75rem">Pick a column where each logical row has a value (like a date, policy number, or name). ' +
                'Rows without a value in this column will be merged UP into the previous row.</p>' +

            '<div style="display:flex;gap:1rem;align-items:center;margin-bottom:.75rem">' +
                '<label style="font-size:0.85rem;white-space:nowrap"><strong>Anchor Column:</strong></label>' +
                '<select id="amCol" class="column-select" style="flex:1">' + optHtml + '</select>' +
            '</div>' +

            '<div style="display:flex;gap:.5rem;margin-bottom:.75rem;align-items:center">' +
                '<label style="font-size:0.82rem"><input type="checkbox" id="amTrim" checked /> Trim whitespace</label>' +
                '<label style="font-size:0.82rem;margin-left:1rem"><input type="checkbox" id="amSep" /> Use separator</label>' +
                '<input id="amSepChar" value=" " style="width:40px;padding:2px 4px;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;text-align:center" />' +
            '</div>' +

            '<div style="font-size:0.82rem;font-weight:600;margin-bottom:.3rem" id="amStats"></div>' +
            '<div style="flex:1;overflow:auto;margin-bottom:.75rem">' +
                '<div id="amPreview" style="font-size:0.8rem"></div>' +
            '</div>' +

            '<div style="display:flex;justify-content:flex-end;gap:0.5rem">' +
                '<button class="btn-small" id="amCancel">Cancel</button>' +
                '<button class="btn-primary" id="amApply">🎯 Merge</button>' +
            '</div>' +
        '</div>';

        document.body.appendChild(d);

        function computeMerge() {
            var ci = parseInt(d.querySelector('#amCol').value);
            var useSep = d.querySelector('#amSep').checked;
            var sep = d.querySelector('#amSepChar').value || ' ';
            var doTrim = d.querySelector('#amTrim').checked;

            // Find "anchor" rows — rows where the anchor column has a value
            var groups = [];  // each group = [startRow, endRow] inclusive
            var currentGroup = null;

            for (var ri = 0; ri < nr; ri++) {
                var v = (ed.rows[ri][ci] || '').trim();
                var hasValue = v && v !== '<not found>';

                if (hasValue) {
                    // Start a new group
                    if (currentGroup) groups.push(currentGroup);
                    currentGroup = { start: ri, end: ri };
                } else {
                    // Continuation row — merge into current group
                    if (currentGroup) {
                        currentGroup.end = ri;
                    } else {
                        // Orphan row before first anchor — create a group for it
                        currentGroup = { start: ri, end: ri };
                    }
                }
            }
            if (currentGroup) groups.push(currentGroup);

            // Build merged rows
            var merged = [];
            for (var gi = 0; gi < groups.length; gi++) {
                var g = groups[gi];
                var newRow = [];
                for (var c = 0; c < nc; c++) {
                    var parts = [];
                    for (var ri = g.start; ri <= g.end; ri++) {
                        var v = ed.rows[ri][c] || '';
                        if (doTrim) v = v.trim();
                        if (v && v !== '<not found>') parts.push(v);
                    }
                    newRow.push(parts.length ? parts.join(useSep ? sep : ' ') : '<not found>');
                }
                merged.push(newRow);
            }

            return { groups: groups, merged: merged, anchorCol: ci };
        }

        function updatePreview() {
            var result = computeMerge();
            var stats = d.querySelector('#amStats');
            stats.textContent = nr + ' rows → ' + result.merged.length + ' logical rows (' + result.groups.length + ' groups)';

            var h = '<table style="border-collapse:collapse;width:100%">';
            h += '<thead><tr>';
            for (var c = 0; c < nc; c++) {
                var isAnchor = c === result.anchorCol;
                h += '<th style="border:1px solid var(--border);padding:3px 5px;background:' +
                    (isAnchor ? 'rgba(168,85,247,0.2)' : 'var(--bg-secondary)') +
                    ';font-size:0.75rem;white-space:nowrap">' +
                    (isAnchor ? '🎯 ' : '') + esc(ed.headers[c]) + '</th>';
            }
            h += '</tr></thead><tbody>';

            // Show first 15 merged rows
            var showMax = Math.min(result.merged.length, 15);
            for (var ri = 0; ri < showMax; ri++) {
                var g = result.groups[ri];
                var spanCount = g.end - g.start + 1;
                h += '<tr>';
                for (var c = 0; c < nc; c++) {
                    var v = result.merged[ri][c];
                    var st = 'border:1px solid var(--border);padding:2px 4px;font-size:0.75rem;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
                    if (c === result.anchorCol) st += 'background:rgba(168,85,247,0.08);font-weight:600;';
                    if (spanCount > 1) st += 'background:rgba(34,197,94,0.08);';
                    if (!v || v === '<not found>') st += 'color:var(--yellow);font-style:italic;';
                    h += '<td style="' + st + '" title="' + escAttr(v) + '">' + esc(v) + '</td>';
                }
                h += '</tr>';
                // Show merge indicator
                if (spanCount > 1) {
                    h += '<tr><td colspan="' + nc + '" style="border:1px solid var(--border);padding:1px 4px;font-size:0.65rem;color:var(--text-muted);background:rgba(34,197,94,0.05);text-align:center">' +
                        '↑ merged ' + spanCount + ' physical rows</td></tr>';
                }
            }
            if (result.merged.length > showMax) {
                h += '<tr><td colspan="' + nc + '" style="padding:4px;text-align:center;color:var(--text-muted);font-size:0.75rem">… and ' + (result.merged.length - showMax) + ' more</td></tr>';
            }

            d.querySelector('#amPreview').innerHTML = h + '</tbody></table>';
        }

        // Wire events
        d.querySelector('#amCol').onchange = updatePreview;
        d.querySelector('#amTrim').onchange = updatePreview;
        d.querySelector('#amSep').onchange = updatePreview;
        d.querySelector('#amSepChar').oninput = updatePreview;
        d.querySelector('#amCancel').onclick = function() { d.remove(); };
        d.addEventListener('mousedown', function(ev) { if (ev.target === d) d.remove(); });

        d.querySelector('#amApply').onclick = function() {
            var result = computeMerge();
            ed.rows = result.merged;
            // Ensure all rows match header count
            ed.rows.forEach(function(r) { while (r.length < nc) r.push('<not found>'); });
            d.remove();
            sel.clear();
            render();
            var info = document.getElementById('xInfo');
            if (info) info.textContent = '🎯 Merged ' + nr + ' → ' + result.merged.length + ' rows';
        };

        updatePreview();
    };

    // Save
    document.getElementById('xSave').onclick=function(){rd();pageTables[pageNum]={headers:ed.headers,rows:ed.rows,row_count:ed.rows.length,col_count:ed.headers.length};fetch('/api/save-page-table/'+SID+'/'+pageNum,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({table:pageTables[pageNum]})});ov.remove();updatePreview();};
    document.getElementById('xClose').onclick=function(){ov.remove();};

    // ═══ SPLIT (delete any old xSplit handler above) ═══
    (function(){
        var b = document.getElementById('xSplit');
        if (!b) { console.error('xSplit not found'); return; }
        b.onclick = null; // clear old
        b.onclick = function() {
            rd();
            var cols = sCols();
            if (cols.length !== 1) { alert('Select 1 column'); return; }
            var ci = cols[0];
            var samples = [];
            for (var r = 0; r < ed.rows.length && samples.length < 10; r++) {
                var v = ed.rows[r][ci] || '';
                if (v && v !== '<not found>') samples.push(v);
            }
            if (!samples.length) { alert('No data'); return; }
            var longest = samples.reduce(function(a, b) { return a.length > b.length ? a : b; }, '');

            var d = document.createElement('div');
            d.style.cssText = 'position:fixed;inset:0;z-index:10002;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';
            d.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:700px;max-width:95vw;max-height:85vh;overflow:auto">' +
                '<h3 style="margin:0 0 .75rem">✂️ Split: ' + esc(ed.headers[ci]) + '</h3>' +
                '<div style="display:flex;gap:0;margin-bottom:.75rem;border:1px solid var(--border);border-radius:6px;overflow:hidden">' +
                    '<button id="st1" style="flex:1;padding:.5rem;background:var(--accent-soft);color:var(--accent);border:none;cursor:pointer;font-weight:600">📏 Fixed</button>' +
                    '<button id="st2" style="flex:1;padding:.5rem;background:var(--bg-primary);color:var(--text-muted);border:none;border-left:1px solid var(--border);cursor:pointer;font-weight:600">✂️ Delimiter</button>' +
                '</div>' +
                '<div id="sf1"><div style="font-size:.82rem;color:var(--text-secondary);margin-bottom:.4rem">Click text to place split line:</div>' +
                    '<div style="background:var(--bg-primary);border-radius:6px;padding:.75rem;overflow-x:auto;margin-bottom:.5rem"><div id="sRuler" style="font-family:monospace;font-size:1rem;white-space:pre;cursor:crosshair;user-select:none;line-height:2"></div></div></div>' +
                '<div id="sf2" style="display:none"><div style="display:flex;gap:.5rem;align-items:center;margin-bottom:.5rem">' +
                    '<label>Delimiter:</label><input id="sDlm" type="text" value=" " style="width:100px;padding:.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace"/></div></div>' +
                '<div style="font-size:.82rem;font-weight:600;margin:.5rem 0 .3rem">Preview:</div>' +
                '<div id="sPrv" style="overflow:auto;max-height:35vh;margin-bottom:.75rem"></div>' +
                '<div style="display:flex;justify-content:flex-end;gap:.5rem">' +
                    '<button class="btn-small" id="sCan">Cancel</button>' +
                    '<button class="btn-primary" id="sApp">✅ Split → New Column</button></div></div>';
            document.body.appendChild(d);

            var mode = 'fixed', sPos = Math.floor(longest.length / 2);

            d.querySelector('#st1').onclick = function() { mode='fixed'; this.style.background='var(--accent-soft)';this.style.color='var(--accent)';d.querySelector('#st2').style.background='var(--bg-primary)';d.querySelector('#st2').style.color='var(--text-muted)';d.querySelector('#sf1').style.display='block';d.querySelector('#sf2').style.display='none';drawRuler();preview(); };
            d.querySelector('#st2').onclick = function() { mode='delim'; this.style.background='var(--accent-soft)';this.style.color='var(--accent)';d.querySelector('#st1').style.background='var(--bg-primary)';d.querySelector('#st1').style.color='var(--text-muted)';d.querySelector('#sf1').style.display='none';d.querySelector('#sf2').style.display='block';preview(); };

            function drawRuler() {
                var h = '';
                for (var i = 0; i < longest.length; i++) {
                    var ch = longest[i] === ' ' ? '·' : esc(longest[i]);
                    var col = i < sPos ? '#60a5fa' : '#34d399';
                    var bdr = i === sPos ? 'border-left:3px solid red;padding-left:2px;' : '';
                    h += '<span class="sCh" data-i="'+i+'" style="color:'+col+';cursor:crosshair;'+bdr+'">'+ch+'</span>';
                }
                d.querySelector('#sRuler').innerHTML = h;
                d.querySelectorAll('.sCh').forEach(function(s) {
                    s.onclick = function() { sPos = Math.max(1, parseInt(s.dataset.i)); drawRuler(); preview(); };
                });
            }

            function splitOne(v) {
                if (mode === 'fixed') {
                    var p = Math.min(sPos, v.length);
                    return [v.substring(0, p).trim(), v.substring(p).trim()];
                } else {
                    var dlm = d.querySelector('#sDlm').value;
                    if (!dlm) return [v, ''];
                    var idx = v.indexOf(dlm);
                    return idx >= 0 ? [v.substring(0, idx).trim(), v.substring(idx + dlm.length).trim()] : [v, ''];
                }
            }

            function preview() {
                var h = '<table style="border-collapse:collapse;font-size:.8rem;width:100%"><thead><tr><th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">Original</th><th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">Left (stays)</th><th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">Right (new col)</th></tr></thead><tbody>';
                samples.forEach(function(s) {
                    var p = splitOne(s);
                    h += '<tr><td style="border:1px solid var(--border);padding:.2rem .4rem">'+esc(s)+'</td><td style="border:1px solid var(--border);padding:.2rem .4rem;color:#60a5fa">'+esc(p[0]||'<empty>')+'</td><td style="border:1px solid var(--border);padding:.2rem .4rem;color:#34d399">'+esc(p[1]||'<empty>')+'</td></tr>';
                });
                d.querySelector('#sPrv').innerHTML = h + '</tbody></table>';
            }

            d.querySelector('#sDlm').oninput = preview;
            drawRuler(); preview();

            d.querySelector('#sCan').onclick = function() { d.remove(); };
            d.addEventListener('mousedown', function(ev) { if (ev.target === d) d.remove(); });

            d.querySelector('#sApp').onclick = function() {
                rd();
                ed.headers.splice(ci + 1, 0, ed.headers[ci] + ' (R)');
                for (var r = 0; r < ed.rows.length; r++) {
                    var v = ed.rows[r][ci] || '';
                    if (!v || v === '<not found>') {
                        ed.rows[r].splice(ci + 1, 0, '<not found>');
                    } else {
                        var p = splitOne(v);
                        ed.rows[r][ci] = p[0] || '<not found>';
                        ed.rows[r].splice(ci + 1, 0, p[1] || '<not found>');
                    }
                }
                d.remove(); sel.clear(); render();
            };
        };
    })();


    // ★ Add new column
    (function(){
        var btn = document.getElementById('xAddCol');
        if (!btn) return;
        btn.onclick = function() {
            rd();
            var name = prompt('New column name:', 'New Column');
            if (!name) return;
            ed.headers.push(name);
            ed.rows.forEach(function(row) {
                row.push('<not found>');
            });
            sel.clear();
            render();
        };
    })();

    // ═══ FILL DOWN with editable value ═══
    setTimeout(function(){
        var b = document.getElementById('peEdFillDown');
        if (!b) return;
        b.onclick = function() {
            rd();
            var cols = sCols();
            var rows = sRows();
            if (cols.length === 0) { alert('Select a column'); return; }

            // ★ Use the SELECTED cell's value (not first cell)
            var srcVal = '', srcRow = 0;
            // Try to find value from selected cells first
            if (rows.length > 0) {
                for (var ri = 0; ri < rows.length; ri++) {
                    var v = ed.rows[rows[ri]][cols[0]] || '';
                    if (v && v !== '<not found>') { srcVal = v; srcRow = rows[ri]; break; }
                }
            }
            // Fallback: first non-empty in column
            if (!srcVal) {
                for (var r = 0; r < ed.rows.length; r++) {
                    var v = ed.rows[r][cols[0]] || '';
                    if (v && v !== '<not found>') { srcVal = v; srcRow = r; break; }
                }
            }

            var totalRows = ed.rows.length;

            var d = document.createElement('div');
            d.style.cssText = 'position:fixed;inset:0;z-index:10002;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

            d.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:550px;max-width:95vw;max-height:85vh;overflow:auto">' +
                '<h3 style="margin:0 0 .75rem">↓ Fill Down</h3>' +

                '<div style="background:var(--bg-primary);padding:.5rem .75rem;border-radius:6px;margin-bottom:.75rem">' +
                    '<label style="font-size:.82rem;color:var(--text-muted)">Value to fill (editable):</label><br>' +
                    '<input type="text" id="fdValue" value="' + (srcVal || '').replace(/"/g, '&quot;') + '" ' +
                        'style="width:100%;padding:.4rem .5rem;background:var(--bg-input);color:var(--accent);border:1px solid var(--border);border-radius:4px;font-size:.95rem;font-weight:600;margin-top:.3rem" />' +
                    '<div style="font-size:.75rem;color:var(--text-muted);margin-top:.3rem">Column: ' + cols.map(function(c){return ed.headers[c];}).join(', ') + '</div>' +
                '</div>' +

                '<div style="display:flex;gap:1rem;margin-bottom:.75rem;flex-wrap:wrap">' +
                    '<div><label style="font-size:.82rem">From row:</label><br>' +
                        '<input type="number" id="fdFrom" value="' + (srcRow + 2) + '" min="1" max="' + totalRows + '" style="width:70px;padding:.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;text-align:center" /></div>' +
                    '<div><label style="font-size:.82rem">To row:</label><br>' +
                        '<input type="number" id="fdTo" value="' + totalRows + '" min="1" max="' + totalRows + '" style="width:70px;padding:.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;text-align:center" /></div>' +
                    '<div style="display:flex;align-items:end"><label style="font-size:.82rem;cursor:pointer"><input type="checkbox" id="fdOw" checked style="margin-right:.3rem"/>Overwrite existing</label></div>' +
                '</div>' +

                '<div style="font-size:.82rem;font-weight:600;margin-bottom:.3rem">Preview:</div>' +
                '<div id="fdPrev" style="overflow:auto;max-height:35vh;margin-bottom:.75rem"></div>' +

                '<div style="display:flex;justify-content:flex-end;gap:.5rem">' +
                    '<button class="btn-small" id="fdX">Cancel</button>' +
                    '<button class="btn-primary" id="fdGo">↓ Apply Fill</button></div></div>';

            document.body.appendChild(d);

            function prev() {
                var val = d.querySelector('#fdValue').value;
                var from = parseInt(d.querySelector('#fdFrom').value) - 1;
                var to = parseInt(d.querySelector('#fdTo').value);
                var ow = d.querySelector('#fdOw').checked;

                var h = '<table style="border-collapse:collapse;font-size:.8rem;width:100%"><thead><tr>' +
                    '<th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">#</th>' +
                    '<th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">Current</th>' +
                    '<th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">After</th>' +
                    '<th style="border:1px solid var(--border);padding:.3rem;background:var(--bg-secondary)">Action</th></tr></thead><tbody>';

                var count = 0;
                for (var r = Math.max(0, from); r < Math.min(to, ed.rows.length); r++) {
                    var cur = ed.rows[r][cols[0]] || '<not found>';
                    var empty = !cur || cur === '<not found>';
                    var willChange = (ow || empty) && cur !== val;
                    var after = willChange ? val : cur;
                    var action = willChange ? '<span style="color:var(--green)">✓ fill</span>' :
                                 (cur === val ? '<span style="color:var(--text-muted)">same</span>' :
                                 '<span style="color:var(--text-muted)">skip</span>');
                    if (willChange) count++;

                    var style = willChange ? 'color:var(--green);font-weight:600' : '';
                    h += '<tr><td style="border:1px solid var(--border);padding:.2rem;text-align:center">' + (r+1) + '</td>' +
                        '<td style="border:1px solid var(--border);padding:.2rem .4rem">' + esc(cur) + '</td>' +
                        '<td style="border:1px solid var(--border);padding:.2rem .4rem;' + style + '">' + esc(after) + '</td>' +
                        '<td style="border:1px solid var(--border);padding:.2rem .4rem">' + action + '</td></tr>';
                }

                h += '</tbody></table><div style="margin-top:.3rem;font-size:.78rem;color:var(--text-secondary)">' + count + ' cells will change</div>';
                d.querySelector('#fdPrev').innerHTML = h;
            }

            d.querySelector('#fdValue').oninput = prev;
            d.querySelector('#fdFrom').oninput = prev;
            d.querySelector('#fdTo').oninput = prev;
            d.querySelector('#fdOw').onchange = prev;
            prev();

            // Focus the value input so user can edit immediately
            setTimeout(function() { d.querySelector('#fdValue').focus(); d.querySelector('#fdValue').select(); }, 50);

            d.querySelector('#fdX').onclick = function() { d.remove(); };
            d.addEventListener('mousedown', function(ev) { if (ev.target === d) d.remove(); });

            d.querySelector('#fdGo').onclick = function() {
                rd();
                var val = d.querySelector('#fdValue').value;
                var from = parseInt(d.querySelector('#fdFrom').value) - 1;
                var to = parseInt(d.querySelector('#fdTo').value);
                var ow = d.querySelector('#fdOw').checked;
                var filled = 0;

                for (var r = Math.max(0, from); r < Math.min(to, ed.rows.length); r++) {
                    cols.forEach(function(ci) {
                        var cur = ed.rows[r][ci] || '';
                        var empty = !cur || cur === '<not found>';
                        if (ow || empty) {
                            ed.rows[r][ci] = val;
                            filled++;
                        }
                    });
                }

                d.remove(); sel.clear(); render();
                var i = document.getElementById('xInfo');
                if (i) i.textContent = 'Filled ' + filled + ' cells';
            };
        };
    }, 100);


    document.getElementById('xSplit').onclick = function() {
        rd();
        var cols = sCols();
        if (cols.length !== 1) { alert('Select 1 column'); return; }
        var ci = cols[0];

        // Get sample values from this column
        var samples = [];
        for (var r = 0; r < ed.rows.length; r++) {
            var v = ed.rows[r][ci] || '';
            if (v && v !== '<not found>') samples.push(v);
        }
        if (samples.length === 0) { alert('No data in column'); return; }

        // ★ Create split dialog
        var dlg = document.createElement('div');
        dlg.style.cssText = 'position:fixed;inset:0;z-index:10002;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

        var longest = samples.reduce(function(a, b) { return a.length > b.length ? a : b; }, '');

        dlg.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:700px;max-width:95vw;max-height:85vh;overflow:auto">' +
            '<div style="font-size:1rem;font-weight:700;margin-bottom:0.75rem">✂️ Split Column: ' + esc(ed.headers[ci]) + '</div>' +

            '<div style="display:flex;gap:0;margin-bottom:1rem;border:1px solid var(--border);border-radius:6px;overflow:hidden">' +
                '<button id="sdTabFixed" style="flex:1;padding:0.5rem;background:var(--accent-soft);color:var(--accent);border:none;cursor:pointer;font-weight:600">📏 Fixed Position</button>' +
                '<button id="sdTabDelim" style="flex:1;padding:0.5rem;background:var(--bg-primary);color:var(--text-muted);border:none;border-left:1px solid var(--border);cursor:pointer;font-weight:600">✂️ Delimiter</button>' +
            '</div>' +

            '<div id="sdFixedArea">' +
                '<div style="font-size:0.82rem;color:var(--text-secondary);margin-bottom:0.5rem">Click on text to place split line:</div>' +
                '<div style="background:var(--bg-primary);border-radius:6px;padding:0.75rem;overflow-x:auto;margin-bottom:0.5rem">' +
                    '<div id="sdRuler" style="font-family:monospace;font-size:1rem;white-space:pre;cursor:crosshair;user-select:none;line-height:2"></div>' +
                '</div>' +
            '</div>' +

            '<div id="sdDelimArea" style="display:none">' +
                '<div style="display:flex;gap:0.5rem;align-items:center;margin-bottom:0.75rem">' +
                    '<label style="font-size:0.85rem">Delimiter:</label>' +
                    '<input type="text" id="sdDelimVal" value=" " style="width:100px;padding:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-family:monospace" />' +
                '</div>' +
            '</div>' +

            '<div style="font-size:0.82rem;font-weight:600;margin-bottom:0.3rem">Preview (up to 10 rows):</div>' +
            '<div id="sdPreview" style="overflow:auto;max-height:35vh;margin-bottom:0.75rem"></div>' +

            '<div style="display:flex;justify-content:flex-end;gap:0.5rem">' +
                '<button class="btn-small" id="sdCancel">Cancel</button>' +
                '<button class="btn-primary" id="sdApply">✅ Split → New Column</button>' +
            '</div>' +
        '</div>';

        document.body.appendChild(dlg);

        var mode = 'fixed';
        var splitPos = Math.floor(longest.length / 2);

        // Tab switching
        document.getElementById('sdTabFixed').onclick = function() {
            mode = 'fixed';
            this.style.background = 'var(--accent-soft)'; this.style.color = 'var(--accent)';
            document.getElementById('sdTabDelim').style.background = 'var(--bg-primary)';
            document.getElementById('sdTabDelim').style.color = 'var(--text-muted)';
            document.getElementById('sdFixedArea').style.display = 'block';
            document.getElementById('sdDelimArea').style.display = 'none';
            renderRuler();
            updatePreview();
        };
        document.getElementById('sdTabDelim').onclick = function() {
            mode = 'delim';
            this.style.background = 'var(--accent-soft)'; this.style.color = 'var(--accent)';
            document.getElementById('sdTabFixed').style.background = 'var(--bg-primary)';
            document.getElementById('sdTabFixed').style.color = 'var(--text-muted)';
            document.getElementById('sdFixedArea').style.display = 'none';
            document.getElementById('sdDelimArea').style.display = 'block';
            updatePreview();
        };

        // Fixed: clickable ruler
        function renderRuler() {
            var html = '';
            for (var i = 0; i < longest.length; i++) {
                var ch = longest[i] === ' ' ? '·' : esc(longest[i]);
                var isLeft = i < splitPos;
                var color = isLeft ? '#60a5fa' : '#34d399';
                var border = (i === splitPos) ? 'border-left:3px solid red;padding-left:2px;' : '';
                html += '<span class="sd-ch" data-i="' + i + '" style="color:' + color + ';cursor:crosshair;' + border + '">' + ch + '</span>';
            }
            html += '<br><span style="font-size:0.7rem;color:var(--text-muted)">Position: ' + splitPos + ' / ' + longest.length + '</span>';
            document.getElementById('sdRuler').innerHTML = html;

            dlg.querySelectorAll('.sd-ch').forEach(function(sp) {
                sp.onclick = function() {
                    splitPos = parseInt(sp.dataset.i);
                    if (splitPos < 1) splitPos = 1;
                    renderRuler();
                    updatePreview();
                };
            });
        }

        // Preview
        function updatePreview() {
            var previewSamples = samples.slice(0, 10);
            var html = '<table style="border-collapse:collapse;font-size:0.8rem;width:100%"><thead><tr>' +
                '<th style="border:1px solid var(--border);padding:0.3rem;background:var(--bg-secondary)">Left (stays)</th>' +
                '<th style="border:1px solid var(--border);padding:0.3rem;background:var(--bg-secondary)">Right (new col)</th></tr></thead><tbody>';

            previewSamples.forEach(function(s) {
                var left, right;
                if (mode === 'fixed') {
                    var p = Math.min(splitPos, s.length);
                    left = s.substring(0, p).trim();
                    right = s.substring(p).trim();
                } else {
                    var delim = document.getElementById('sdDelimVal').value;
                    if (delim) {
                        var idx = s.indexOf(delim);
                        if (idx >= 0) {
                            left = s.substring(0, idx).trim();
                            right = s.substring(idx + delim.length).trim();
                        } else {
                            left = s;
                            right = '';
                        }
                    } else {
                        left = s; right = '';
                    }
                }
                html += '<tr>' +
                    '<td style="border:1px solid var(--border);padding:0.2rem 0.4rem;color:#60a5fa">' + esc(left || '<empty>') + '</td>' +
                    '<td style="border:1px solid var(--border);padding:0.2rem 0.4rem;color:#34d399">' + esc(right || '<empty>') + '</td></tr>';
            });

            document.getElementById('sdPreview').innerHTML = html + '</tbody></table>';
        }

        document.getElementById('sdDelimVal').oninput = updatePreview;

        renderRuler();
        updatePreview();

        // Cancel
        document.getElementById('sdCancel').onclick = function() { dlg.remove(); };
        dlg.addEventListener('mousedown', function(ev) { if (ev.target === dlg) dlg.remove(); });

        // ★ Apply — creates NEW column to the right
        document.getElementById('sdApply').onclick = function() {
            rd();

            // Insert new header after current column
            ed.headers.splice(ci + 1, 0, ed.headers[ci] + ' (split)');

            // Split each row
            for (var r = 0; r < ed.rows.length; r++) {
                var v = ed.rows[r][ci] || '';

                if (!v || v === '<not found>') {
                    ed.rows[r].splice(ci + 1, 0, '<not found>');
                    continue;
                }

                var left, right;
                if (mode === 'fixed') {
                    var p = Math.min(splitPos, v.length);
                    left = v.substring(0, p).trim();
                    right = v.substring(p).trim();
                } else {
                    var delim = document.getElementById('sdDelimVal').value;
                    var idx = delim ? v.indexOf(delim) : -1;
                    if (idx >= 0) {
                        left = v.substring(0, idx).trim();
                        right = v.substring(idx + delim.length).trim();
                    } else {
                        left = v;
                        right = '';
                    }
                }

                ed.rows[r][ci] = left || '<not found>';
                ed.rows[r].splice(ci + 1, 0, right || '<not found>');
            }

            dlg.remove();
            sel.clear();
            render();
        };
    };

    // ★ REDISTRIBUTE — move spanning row data into correct columns
    document.getElementById('xRedistribute').onclick = function() {
        rd();
        var nc = ed.headers.length;
        var nr = ed.rows.length;

        // Find rows that look like "spanning" rows
        var spanRows = [];
        for (var ri = 0; ri < nr; ri++) {
            var filled = 0, filledCols = [];
            for (var ci = 0; ci < nc; ci++) {
                var v = (ed.rows[ri][ci] || '').trim();
                if (v && v !== '<not found>') { filled++; filledCols.push(ci); }
            }
            if (filled >= 1 && filled <= 2) {
                spanRows.push({ row: ri, filledCols: filledCols, text: ed.rows[ri][filledCols[0]] || '' });
            }
        }

        var hdrOpts = '';
        for (var ci = 0; ci < nc; ci++) {
            hdrOpts += '<option value="' + ci + '">' + esc(ed.headers[ci]) + '</option>';
        }

        var dlg = document.createElement('div');
        dlg.style.cssText = 'position:fixed;inset:0;z-index:10003;background:rgba(0,0,0,0.85);display:flex;align-items:center;justify-content:center';

        dlg.innerHTML = '<div style="background:var(--bg-card);border-radius:12px;padding:1.25rem;width:720px;max-width:95vw;max-height:90vh;display:flex;flex-direction:column;overflow:hidden">' +
            '<h3 style="margin:0 0 0.3rem">🔀 Redistribute Spanning Rows</h3>' +
            '<p style="font-size:0.8rem;color:var(--text-secondary);margin:0 0 0.75rem">' +
                'Extract parts from a cell like <code style="background:var(--bg-primary);padding:1px 4px;border-radius:3px">Company Name (CODE123)</code> and place them into separate columns.</p>' +

            // Template buttons
            '<div style="display:flex;gap:0.5rem;margin-bottom:0.75rem;flex-wrap:wrap">' +
                '<span style="font-size:0.82rem;color:var(--text-muted);align-self:center">Templates:</span>' +
                '<button class="btn-small rdTpl" data-tpl="name_code" style="font-size:0.78rem">Name (Code)</button>' +
                '<button class="btn-small rdTpl" data-tpl="code_name" style="font-size:0.78rem">Code - Name</button>' +
                '<button class="btn-small rdTpl" data-tpl="custom" style="font-size:0.78rem">Custom</button>' +
            '</div>' +

            // Source column
            '<div style="display:flex;gap:1rem;margin-bottom:0.75rem;align-items:center">' +
                '<label style="font-size:0.85rem;white-space:nowrap"><strong>Source column:</strong></label>' +
                '<select id="rdSrc" class="column-select" style="flex:1">' + hdrOpts + '</select>' +
                '<label style="font-size:0.85rem;white-space:nowrap"><strong>Apply to:</strong></label>' +
                '<select id="rdFilter" style="flex:1;padding:0.3rem;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:4px;font-size:0.82rem">' +
                    '<option value="span">Spanning rows (' + spanRows.length + ')</option>' +
                    '<option value="all">All rows</option>' +
                    '<option value="selected">Selected (' + sRows().length + ')</option>' +
                '</select>' +
            '</div>' +

            // Extraction mappings
            '<div style="font-size:0.85rem;font-weight:600;margin-bottom:0.3rem">Extraction Mappings:</div>' +
            '<div id="rdMappings" style="margin-bottom:0.5rem"></div>' +
            '<button class="btn-small btn-insert" id="rdAddMap">➕ Add Mapping</button>' +

            // Options
            '<div style="display:flex;gap:1rem;margin:0.5rem 0">' +
                '<label style="font-size:0.82rem"><input type="checkbox" id="rdFillDown" checked /> Fill values down</label>' +
                '<label style="font-size:0.82rem"><input type="checkbox" id="rdCleanSrc" checked /> Clean source cell (keep only name part)</label>' +
            '</div>' +

            // Preview
            '<div style="font-size:0.82rem;font-weight:600;margin:0.5rem 0 0.3rem" id="rdStats"></div>' +
            '<div style="flex:1;overflow:auto;max-height:25vh" id="rdPreview"></div>' +

            '<div style="display:flex;justify-content:flex-end;gap:0.5rem;margin-top:0.75rem">' +
                '<button class="btn-small" id="rdCancel">Cancel</button>' +
                '<button class="btn-primary" id="rdApply">🔀 Apply</button>' +
            '</div>' +
        '</div>';

        document.body.appendChild(dlg);

        // Mappings: each has {extract:'between|before|after', delim1, delim2, targetCol}
        var mappings = [];

        function addMapping(extract, d1, d2, tgt) {
            mappings.push({
                extract: extract || 'between',
                delim1: d1 || '(',
                delim2: d2 || ')',
                targetCol: tgt || (nc > 1 ? 1 : 0),
            });
            renderMappings();
        }

        function renderMappings() {
            var div = dlg.querySelector('#rdMappings');
            var h = '';
            for (var i = 0; i < mappings.length; i++) {
                var m = mappings[i];
                h += '<div style="display:flex;gap:0.4rem;align-items:center;margin-bottom:0.3rem;padding:0.3rem 0.5rem;background:var(--bg-primary);border:1px solid var(--border);border-radius:6px">' +
                    '<span style="font-size:0.82rem;font-weight:600;min-width:18px">' + (i+1) + '.</span>' +
                    '<label style="font-size:0.8rem">Extract:</label>' +
                    '<select class="rdExt" data-i="' + i + '" style="padding:2px 4px;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;font-size:0.8rem">' +
                        '<option value="between"' + (m.extract==='between'?' selected':'') + '>text between X and Y</option>' +
                        '<option value="before"' + (m.extract==='before'?' selected':'') + '>text before X</option>' +
                        '<option value="after"' + (m.extract==='after'?' selected':'') + '>text after X</option>' +
                    '</select>' +
                    '<input class="rdD1" data-i="' + i + '" value="' + escAttr(m.delim1) + '" style="width:50px;padding:2px 4px;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;font-family:monospace;font-size:0.82rem;text-align:center" />' +
                    '<span class="rdD2Lbl" data-i="' + i + '" style="font-size:0.8rem;' + (m.extract !== 'between' ? 'display:none' : '') + '">and</span>' +
                    '<input class="rdD2" data-i="' + i + '" value="' + escAttr(m.delim2) + '" style="width:50px;padding:2px 4px;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;font-family:monospace;font-size:0.82rem;text-align:center;' + (m.extract !== 'between' ? 'display:none' : '') + '" />' +
                    '<span style="font-size:0.8rem">→</span>' +
                    '<select class="rdTgt" data-i="' + i + '" style="flex:1;padding:2px 4px;background:var(--bg-input);color:var(--text-primary);border:1px solid var(--border);border-radius:3px;font-size:0.82rem">' + hdrOpts + '</select>' +
                    '<button class="btn-small btn-danger rdDel" data-i="' + i + '" style="padding:1px 6px;font-size:0.7rem">✕</button>' +
                '</div>';
            }
            div.innerHTML = h || '<p style="color:var(--text-muted);font-size:0.82rem">No mappings yet. Click ➕ or use a template.</p>';

            // Set target values
            div.querySelectorAll('.rdTgt').forEach(function(s) { s.value = mappings[parseInt(s.dataset.i)].targetCol; });

            // Wire events
            div.querySelectorAll('.rdExt,.rdD1,.rdD2,.rdTgt').forEach(function(el) {
                el.oninput = el.onchange = function() {
                    var idx = parseInt(el.dataset.i);
                    if (el.classList.contains('rdExt')) {
                        mappings[idx].extract = el.value;
                        // Show/hide delim2
                        var lbl = div.querySelector('.rdD2Lbl[data-i="'+idx+'"]');
                        var d2 = div.querySelector('.rdD2[data-i="'+idx+'"]');
                        if (lbl) lbl.style.display = el.value === 'between' ? '' : 'none';
                        if (d2) d2.style.display = el.value === 'between' ? '' : 'none';
                    }
                    if (el.classList.contains('rdD1')) mappings[idx].delim1 = el.value;
                    if (el.classList.contains('rdD2')) mappings[idx].delim2 = el.value;
                    if (el.classList.contains('rdTgt')) mappings[idx].targetCol = parseInt(el.value);
                    updateRdPreview();
                };
            });
            div.querySelectorAll('.rdDel').forEach(function(b) {
                b.onclick = function() { mappings.splice(parseInt(b.dataset.i), 1); renderMappings(); updateRdPreview(); };
            });
            updateRdPreview();
        }

        function doExtract(text, m) {
            if (!text) return '';
            if (m.extract === 'between') {
                var s = text.indexOf(m.delim1);
                if (s === -1) return '';
                var e = text.indexOf(m.delim2, s + m.delim1.length);
                if (e === -1) return '';
                return text.substring(s + m.delim1.length, e).trim();
            } else if (m.extract === 'before') {
                var idx = text.indexOf(m.delim1);
                return idx > 0 ? text.substring(0, idx).trim() : text.trim();
            } else if (m.extract === 'after') {
                var idx = text.indexOf(m.delim1);
                return idx >= 0 ? text.substring(idx + m.delim1.length).trim() : '';
            }
            return '';
        }

        function getCleanedSource(text) {
            // Remove all extracted parts + their delimiters from the source
            var result = text;
            for (var mi = 0; mi < mappings.length; mi++) {
                var m = mappings[mi];
                if (m.extract === 'between') {
                    var s = result.indexOf(m.delim1);
                    if (s >= 0) {
                        var e = result.indexOf(m.delim2, s + m.delim1.length);
                        if (e >= 0) result = result.substring(0, s) + result.substring(e + m.delim2.length);
                    }
                }
            }
            return result.trim();
        }

        function getTargetRows() {
            var filter = dlg.querySelector('#rdFilter').value;
            if (filter === 'span') return spanRows.map(function(s) { return s.row; });
            if (filter === 'selected') return sRows();
            return Array.from({ length: nr }, function(_, i) { return i; });
        }

        function updateRdPreview() {
            var srcCol = parseInt(dlg.querySelector('#rdSrc').value);
            var targetRows = getTargetRows();
            var cleanSrc = dlg.querySelector('#rdCleanSrc').checked;

            var h = '<table style="border-collapse:collapse;width:100%;font-size:0.78rem">';
            h += '<tr><th style="border:1px solid var(--border);padding:2px 4px;background:var(--bg-secondary)">#</th>' +
                '<th style="border:1px solid var(--border);padding:2px 4px;background:var(--bg-secondary)">Source (before)</th>';
            if (cleanSrc) h += '<th style="border:1px solid var(--border);padding:2px 4px;background:var(--bg-secondary)">Source (after)</th>';
            for (var mi = 0; mi < mappings.length; mi++) {
                h += '<th style="border:1px solid var(--border);padding:2px 4px;background:rgba(16,185,129,0.15)">→ ' + esc(ed.headers[mappings[mi].targetCol]) + '</th>';
            }
            h += '</tr>';

            var shown = 0;
            for (var ti = 0; ti < targetRows.length && shown < 8; ti++) {
                var ri = targetRows[ti];
                var src = (ed.rows[ri] && ed.rows[ri][srcCol]) || '';
                if (!src || src === '<not found>') continue;
                h += '<tr><td style="border:1px solid var(--border);padding:2px 4px">' + (ri + 1) + '</td>';
                h += '<td style="border:1px solid var(--border);padding:2px 4px;font-family:monospace;max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(src) + '</td>';
                if (cleanSrc) {
                    var cleaned = getCleanedSource(src);
                    h += '<td style="border:1px solid var(--border);padding:2px 4px;font-family:monospace;font-weight:600;color:var(--accent)">' + esc(cleaned) + '</td>';
                }
                for (var mi2 = 0; mi2 < mappings.length; mi2++) {
                    var val = doExtract(src, mappings[mi2]);
                    h += '<td style="border:1px solid var(--border);padding:2px 4px;font-family:monospace;' +
                        (val ? 'background:rgba(16,185,129,0.1);font-weight:600' : 'color:var(--text-muted)') + '">' +
                        (val ? esc(val) : '—') + '</td>';
                }
                h += '</tr>';
                shown++;
            }
            dlg.querySelector('#rdPreview').innerHTML = h + '</table>';
            dlg.querySelector('#rdStats').textContent = targetRows.length + ' rows, ' + mappings.length + ' mapping(s)';
        }

        // Templates
        dlg.querySelectorAll('.rdTpl').forEach(function(btn) {
            btn.onclick = function() {
                mappings = [];
                var tpl = btn.dataset.tpl;
                if (tpl === 'name_code') {
                    // "Company Name (CODE123)" → name to col 0, code to col 1
                    addMapping('between', '(', ')', nc > 1 ? 1 : 0);
                } else if (tpl === 'code_name') {
                    // "CODE123 - Company Name" → code before -, name after -
                    addMapping('before', ' - ', '', 0);
                    addMapping('after', ' - ', '', nc > 1 ? 1 : 0);
                } else {
                    addMapping('between', '(', ')', nc > 1 ? 1 : 0);
                }
            };
        });

        dlg.querySelector('#rdAddMap').onclick = function() { addMapping(); };
        dlg.querySelector('#rdSrc').onchange = updateRdPreview;
        dlg.querySelector('#rdFilter').onchange = updateRdPreview;
        dlg.querySelector('#rdCleanSrc').onchange = updateRdPreview;
        dlg.querySelector('#rdFillDown').onchange = updateRdPreview;
        dlg.querySelector('#rdCancel').onclick = function() { dlg.remove(); };
        dlg.addEventListener('mousedown', function(ev) { if (ev.target === dlg) dlg.remove(); });

        dlg.querySelector('#rdApply').onclick = function() {
            rd();
            var srcCol = parseInt(dlg.querySelector('#rdSrc').value);
            var doFill = dlg.querySelector('#rdFillDown').checked;
            var cleanSrc = dlg.querySelector('#rdCleanSrc').checked;
            var targetRows = getTargetRows();
            var applied = 0;

            targetRows.forEach(function(ri) {
                var src = (ed.rows[ri] && ed.rows[ri][srcCol]) || '';
                if (!src || src === '<not found>') return;

                // Extract each mapping
                mappings.forEach(function(m) {
                    var val = doExtract(src, m);
                    if (val) {
                        ed.rows[ri][m.targetCol] = val;
                        applied++;
                    }
                });

                // Clean the source cell — remove extracted parts
                if (cleanSrc) {
                    ed.rows[ri][srcCol] = getCleanedSource(src) || '<not found>';
                }
            });

            // Fill down
            if (doFill) {
                var fillCols = {};
                mappings.forEach(function(m) { fillCols[m.targetCol] = true; });
                if (cleanSrc) fillCols[srcCol] = true;
                Object.keys(fillCols).forEach(function(ci) {
                    ci = parseInt(ci);
                    var lastVal = '';
                    for (var r = 0; r < ed.rows.length; r++) {
                        var v = (ed.rows[r][ci] || '').trim();
                        if (v && v !== '<not found>') { lastVal = v; }
                        else if (lastVal) { ed.rows[r][ci] = lastVal; applied++; }
                    }
                });
            }

            dlg.remove();
            sel.clear();
            render();
            var info = document.getElementById('xInfo');
            if (info) info.textContent = '🔀 Redistributed ' + applied + ' cells';
        };

        // Start with the "Name (Code)" template
        mappings = [];
        addMapping('between', '(', ')', nc > 1 ? 1 : 0);
    };

    // ★ FILL DOWN (inherit)
    document.getElementById('peEdFillDown').onclick = function() {
        rd();
        var cols = sCols();
        if (cols.length === 0) { alert('Select a column first'); return; }

        var filled = 0;
        cols.forEach(function(ci) {
            var lastVal = '';
            for (var r = 0; r < ed.rows.length; r++) {
                var v = ed.rows[r][ci] || '';
                if (v && v !== '<not found>') {
                    lastVal = v;
                } else if (lastVal) {
                    ed.rows[r][ci] = lastVal;
                    filled++;
                }
            }
        });

        sel.clear();
        render();
        var info = document.getElementById('xInfo');
        if (info) info.textContent = 'Filled ' + filled + ' cells';
    };

    render();
} // ★ END of openEditor function


function esc(s) { var d=document.createElement('div'); d.textContent=s||''; return d.innerHTML; }
function escAttr(s) { return String(s||'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;'); }

// ★ Auto-open compare dialog if returning for remap
if (window.location.search.includes('remap=1')) {
    setTimeout(function() {
        var btn = document.getElementById('peCompareBtn');
        if (btn) btn.click();
    }, 500);
}

// ★ Auto-open compare dialog if returning for remap
(function(){
    if (window.location.search.indexOf('remap=1') >= 0) {
        // Wait for data to load, then open dialog
        var checkInterval = setInterval(function() {
            if (Object.keys(pageTables).length > 0) {
                clearInterval(checkInterval);
                var btn = document.getElementById('peCompareBtn');
                if (btn) btn.click();
                // Clean URL
                history.replaceState(null, '', window.location.pathname);
            }
        }, 300);
        // Timeout after 5 seconds
        setTimeout(function() { clearInterval(checkInterval); }, 5000);
    }
})();