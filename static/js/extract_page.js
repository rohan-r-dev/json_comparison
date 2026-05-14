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

            fetch('/api/save-headers/' + SID, {
                method: 'POST', headers: {'Content-Type':'application/json'},
                body: JSON.stringify({
                    headers: capturedHeaders,
                    positions: colPositions,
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
                    headerList = capturedHeaders.slice();
                    renderHeaderPane();
                    break;
                }
            }
        }
    } catch(e) {}
    // Also try loading directly saved headers
    try {
        var r2 = await fetch('/api/load-state/' + SID);
        var s = await r2.json();
        if (s.columnMapping) columnMapping = s.columnMapping;
    } catch(e) {}
    loadHeaders();
}

// ── Preview ──
function updatePreview() {
    var pages = Object.keys(pageTables).sort(function(a,b){return a-b;});
    if (!pages.length) { $bottom.style.display = 'none'; return; }
    $bottom.style.display = 'block';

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
    document.getElementById('xDelR').onclick=function(){rd();sRows().reverse().forEach(function(i){ed.rows.splice(i,1);});sel.clear();render();};
    document.getElementById('xDelC').onclick=function(){rd();sCols().reverse().forEach(function(c){ed.headers.splice(c,1);ed.rows.forEach(function(r){if(c<r.length)r.splice(c,1);});});sel.clear();render();};
    document.getElementById('xClear').onclick=function(){rd();sel.forEach(function(k){var p=k.split('-');ed.rows[parseInt(p[0])][parseInt(p[1])]='<not found>';});render();};
    document.getElementById('peEdFillDown').onclick=function(){rd();var cols=sCols();if(!cols.length)return;var f=0;cols.forEach(function(ci){var lv='';for(var r=0;r<ed.rows.length;r++){var v=ed.rows[r][ci]||'';if(v&&v!=='<not found>'){lv=v;}else if(lv){ed.rows[r][ci]=lv;f++;}}});sel.clear();render();var i=document.getElementById('xInfo');if(i)i.textContent='Filled '+f;};
    document.getElementById('xMvL').onclick=function(){rd();sRows().forEach(function(ri){var cols=[];sel.forEach(function(k){var p=k.split('-');if(parseInt(p[0])===ri)cols.push(parseInt(p[1]));});cols.sort(function(a,b){return a-b;}).forEach(function(ci){if(ci>0){var v=ed.rows[ri][ci];ed.rows[ri][ci]='<not found>';ed.rows[ri][ci-1]=(!ed.rows[ri][ci-1]||ed.rows[ri][ci-1]==='<not found>')?v:ed.rows[ri][ci-1]+' '+v;}});});var ns=new Set();sel.forEach(function(k){var p=k.split('-'),r=parseInt(p[0]),c=parseInt(p[1]);if(c>0)ns.add(r+'-'+(c-1));});sel=ns;render();};
    document.getElementById('xMvR').onclick=function(){rd();var mx=ed.headers.length-1;sRows().forEach(function(ri){var cols=[];sel.forEach(function(k){var p=k.split('-');if(parseInt(p[0])===ri)cols.push(parseInt(p[1]));});cols.sort(function(a,b){return b-a;}).forEach(function(ci){if(ci<mx){var v=ed.rows[ri][ci];ed.rows[ri][ci]='<not found>';while(ed.rows[ri].length<=ci+1)ed.rows[ri].push('<not found>');ed.rows[ri][ci+1]=(!ed.rows[ri][ci+1]||ed.rows[ri][ci+1]==='<not found>')?v:v+' '+ed.rows[ri][ci+1];}});});var ns=new Set();sel.forEach(function(k){var p=k.split('-'),r=parseInt(p[0]),c=parseInt(p[1]);if(c<mx)ns.add(r+'-'+(c+1));});sel=ns;render();};

    // ★ Merge
    document.getElementById('xMerge').onclick=function(){rd();var rows=sRows();if(rows.length<2)return;for(var i=1;i<rows.length;i++)if(rows[i]!==rows[i-1]+1){alert('Consecutive only');return;}var f=rows[0];for(var c=0;c<ed.headers.length;c++){var p=[];for(var r=0;r<rows.length;r++){var v=ed.rows[rows[r]][c]||'';if(v&&v!=='<not found>')p.push(v);}ed.rows[f][c]=p.length?p.join(' '):'<not found>';}for(var i=rows.length-1;i>0;i--)ed.rows.splice(rows[i],1);sel.clear();render();};

    // ★ Merge N
    document.getElementById('xMergeN').onclick=function(){rd();var rows=sRows();if(rows.length<2)return;var n=prompt('Merge every N rows:','2');if(!n)return;n=parseInt(n);if(isNaN(n)||n<2)return;rows.sort(function(a,b){return a-b;});var nc=ed.headers.length,before=[],merged=[],after=[];for(var i=0;i<rows[0];i++)before.push(ed.rows[i]);for(var g=0;g<rows.length;g+=n){var end=Math.min(g+n,rows.length),mr=[];for(var c=0;c<nc;c++){var p=[];for(var gi=g;gi<end;gi++){var v=ed.rows[rows[gi]][c]||'';if(v&&v!=='<not found>')p.push(v);}mr.push(p.length?p.join(' '):'<not found>');}merged.push(mr);}for(var i=rows[rows.length-1]+1;i<ed.rows.length;i++)after.push(ed.rows[i]);ed.rows=before.concat(merged).concat(after);sel.clear();render();};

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

    render();
}

    // ★ SPLIT with options dialog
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



function esc(s) { var d=document.createElement('div'); d.textContent=s||''; return d.innerHTML; }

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