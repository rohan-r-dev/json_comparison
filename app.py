import os
import io
import json
import re
import uuid
import traceback
import pandas as pd
from flask import Flask, render_template, request, jsonify, send_file
from werkzeug.utils import secure_filename
from io import BytesIO
import fitz
from PIL import Image as PILImage

from json_processor import load_json, process_json
from ocr_processor import OCRProcessor

app = Flask(__name__)
app.config['UPLOAD_FOLDER'] = 'uploads'
app.config['MAX_CONTENT_LENGTH'] = 100 * 1024 * 1024
# ★ Force template reload — no caching ★
app.config['TEMPLATES_AUTO_RELOAD'] = True
app.jinja_env.auto_reload = True
os.makedirs(app.config['UPLOAD_FOLDER'], exist_ok=True)

sessions = {}
ocr = OCRProcessor()


@app.errorhandler(404)
def not_found(e):
    if request.path.startswith('/api/'):
        return jsonify({'error': 'Endpoint not found'}), 404
    return "Page not found", 404

@app.errorhandler(500)
def server_error(e):
    if request.path.startswith('/api/'):
        return jsonify({'error': 'Internal server error'}), 500
    return "Server error", 500


# ══════════════════════════════════════
# PAGE ROUTES
# ══════════════════════════════════════

@app.route('/')
def index():
    return render_template('index.html')


@app.route('/upload', methods=['POST'])
def upload():
    try:
        doc_file = request.files.get('doc_file')
        jsn = request.files.get('json_file')
        doc_type = request.form.get('doc_type', 'pdf')
        bill_type = request.form.get('bill_type', 'direct')
        extract_mode = request.form.get('extract_mode', 'column')

        if not doc_file or not jsn:
            return jsonify({'error': 'Both files required'}), 400

        sid = str(uuid.uuid4())[:12]
        doc_filename = secure_filename(doc_file.filename)
        jsn_filename = secure_filename(jsn.filename)

        # ★ Save files FIRST
        doc_path = os.path.join(app.config['UPLOAD_FOLDER'], f"{sid}_{doc_filename}")
        jsn_path = os.path.join(app.config['UPLOAD_FOLDER'], f"{sid}_{jsn_filename}")
        doc_file.save(doc_path)
        jsn.save(jsn_path)

        # Process JSON
        raw = load_json(jsn_path)
        field_names, rows = process_json(raw, bill_type)

        # ★ Build session AFTER files are saved
        session = {
            'doc_path': doc_path,
            'json_path': jsn_path,
            'doc_type': doc_type,
            'bill_type': bill_type,
            'field_names': field_names,
            'rows': rows,
            'doc_filename': doc_file.filename,
            'json_filename': jsn.filename,
            'extractions': [],
            'selected_column': None,
            'selected_col_idx': None,
            'merged_extractions': None,
            'extract_mode': extract_mode,
            'page_tables': {},
            'column_mappings': {},
        }

        if doc_type == 'pdf':
            session['page_count'] = ocr.get_page_count(doc_path)
            redirect_url = f'/extract/{sid}'     # ★ Always go to column mode first
        else:
            # ★ DON'T read Excel during upload — lazy load on first API access
            # This makes upload instant even for huge files
            session['excel_headers'] = None  # sentinel: not loaded yet
            session['excel_rows'] = None
            session['excel_path'] = doc_path
            redirect_url = f'/extract-excel/{sid}'

        sessions[sid] = session
        return jsonify({'success': True, 'session_id': sid, 'redirect': redirect_url})

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500
    

@app.route('/choose-mode/<sid>')
def choose_mode(sid):
    if sid not in sessions:
        return "Session not found", 404
    s = sessions[sid]
    return render_template('choose_mode.html',
                           session_id=sid,
                           page_count=s.get('page_count', 1),
                           doc_filename=s['doc_filename'])


@app.route('/extract-page/<sid>')
def extract_page_mode(sid):
    if sid not in sessions:
        return "Session not found", 404
    s = sessions[sid]
    s['extract_mode'] = 'page'
    return render_template('extract_page.html',
                           session_id=sid,
                           bill_type=s['bill_type'],
                           page_count=s.get('page_count', 1),
                           doc_filename=s['doc_filename'],
                           json_filename=s['json_filename'])


@app.route('/api/extract-full-page/<sid>/<int:page_num>', methods=['POST'])
def api_extract_full_page(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404

        data = request.get_json(force=True) if request.is_json else {}
        bbox = data.get('bbox')
        append = data.get('append', True)  # ★ Default: append

        num_headers = len(s.get('captured_headers', []))
        col_positions = s.get('header_positions', [])

        print(f"[EXTRACT-API] num_headers={num_headers}, col_positions={len(col_positions)}")
        if col_positions:
            for i, cp in enumerate(col_positions[:3]):
                print(f"  pos[{i}]: x0={cp.get('x0','?')}, x1={cp.get('x1','?')}")

        result = _extract_page_table(s['doc_path'], page_num, bbox, num_headers, col_positions)

        # Apply captured headers
        captured = s.get('captured_headers', [])
        if captured:
            while len(result['headers']) < len(captured):
                result['headers'].append('Col ' + str(len(result['headers']) + 1))
            result['headers'] = captured[:max(len(captured), result['col_count'])]
            result['col_count'] = len(result['headers'])
            # Pad rows to match
            for row in result.get('rows', []):
                while len(row) < result['col_count']:
                    row.append('<not found>')

        # ★ Append to existing
        existing = s.get('page_tables', {}).get(str(page_num))
        if append and existing and existing.get('rows'):
            new_rows = result.get('rows', [])
            new_pos = result.get('row_positions', [])

            # Pad existing rows if new extraction has more columns
            max_cols = max(len(existing.get('headers', [])), result['col_count'])
            for row in existing['rows']:
                while len(row) < max_cols:
                    row.append('<not found>')
            for row in new_rows:
                while len(row) < max_cols:
                    row.append('<not found>')

            combined_rows = existing['rows'] + new_rows
            combined_pos = existing.get('row_positions', []) + new_pos

            result = {
                'headers': result['headers'][:max_cols],
                'rows': combined_rows,
                'row_count': len(combined_rows),
                'col_count': max_cols,
                'row_positions': combined_pos,
            }
            print(f"[PAGE] Appended: {len(new_rows)} new → {len(combined_rows)} total rows")

        s.setdefault('page_tables', {})[str(page_num)] = result
        return jsonify({'success': True, 'table': result})
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500




def _extract_page_ocr(pdf_path, page_num, bbox=None, num_headers=0, col_positions=None):
    """Extract table from scanned PDF using Tesseract."""
    import re as _re
    import fitz
    import cv2
    import numpy as np
    import pytesseract
    from PIL import Image as PILImage
    import io
    import platform

    if platform.system() == 'Windows':
        pytesseract.pytesseract.tesseract_cmd = r'C:\Users\Rohan.R\AppData\Local\Programs\Tesseract-OCR\tesseract.exe'

    try:
        # Render page at high DPI
        doc = fitz.open(pdf_path)
        page = doc[page_num - 1]
        dpi_scale = 3.0
        mat = fitz.Matrix(dpi_scale, dpi_scale)
        pix = page.get_pixmap(matrix=mat)
        page_w, page_h = page.rect.width, page.rect.height
        doc.close()

        img = PILImage.open(io.BytesIO(pix.tobytes("png")))
        img_cv = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)
        img_h, img_w = img_cv.shape[:2]

        # Crop to bbox if provided
        if bbox:
            sx = img_w / page_w
            sy = img_h / page_h
            cx1 = max(0, int(bbox['x'] * sx))
            cy1 = max(0, int(bbox['y'] * sy))
            cx2 = min(img_w, int((bbox['x'] + bbox['width']) * sx))
            cy2 = min(img_h, int((bbox['y'] + bbox['height']) * sy))
            if cx2 <= cx1 or cy2 <= cy1:
                return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}
            img_cv = img_cv[cy1:cy2, cx1:cx2]
            crop_offset_x = bbox['x']
            crop_offset_y = bbox['y']
            crop_w = bbox['width']
            crop_h = bbox['height']
        else:
            crop_offset_x = 0
            crop_offset_y = 0
            crop_w = page_w
            crop_h = page_h

        crop_h_px, crop_w_px = img_cv.shape[:2]

        # Preprocess for OCR
        gray = cv2.cvtColor(img_cv, cv2.COLOR_BGR2GRAY)
        clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
        enhanced = clahe.apply(gray)

        # Run Tesseract with TSV output
        tsv = pytesseract.image_to_data(enhanced, output_type=pytesseract.Output.DICT, config='--psm 6 --oem 3')

        # Collect words with positions
        words = []
        for i in range(len(tsv['text'])):
            text = str(tsv['text'][i]).strip()
            conf = int(tsv['conf'][i])
            if not text or conf < 20:
                continue
            # Clean garbage
            text = _re.sub(r'[¡¦§]+', '', text).strip()
            if not text or not any(c.isalnum() or c in '&%$/' for c in text):
                continue

            # Convert pixel coords to PDF coords
            px_x = tsv['left'][i]
            px_y = tsv['top'][i]
            px_w = tsv['width'][i]
            px_h = tsv['height'][i]

            pdf_x = crop_offset_x + (px_x / crop_w_px) * crop_w
            pdf_y = crop_offset_y + (px_y / crop_h_px) * crop_h
            pdf_w = (px_w / crop_w_px) * crop_w
            pdf_h = (px_h / crop_h_px) * crop_h

            words.append({
                'text': text,
                'x0': pdf_x,
                'x1': pdf_x + pdf_w,
                'top': pdf_y,
                'bottom': pdf_y + pdf_h,
            })

        if not words:
            return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

        print(f"[OCR-PAGE] {len(words)} words found")

        # Group into lines
        words.sort(key=lambda w: (w['top'], w['x0']))
        lines = [[words[0]]]
        for w in words[1:]:
            avg_y = sum(ww['top'] for ww in lines[-1]) / len(lines[-1])
            if abs(w['top'] - avg_y) < 5:
                lines[-1].append(w)
            else:
                lines.append([w])

        # Column detection
        all_gaps = []
        for line in lines:
            line.sort(key=lambda w: w['x0'])
            for i in range(1, len(line)):
                gap = line[i]['x0'] - line[i-1]['x1']
                if gap > 1:
                    all_gaps.append({'size': gap, 'pos': (line[i-1]['x1'] + line[i]['x0']) / 2})

        col_breaks = []
        if col_positions and len(col_positions) >= 2:
            # ★ Use header x0 positions to define column ranges
            col_positions_sorted = sorted(col_positions, key=lambda p: p.get('x0', 0))
            col_ranges = []
            for i in range(len(col_positions_sorted)):
                x_start = col_positions_sorted[i].get('x0', 0)
                if i + 1 < len(col_positions_sorted):
                    x_end = col_positions_sorted[i + 1].get('x0', 0)
                else:
                    x_end = 9999
                col_ranges.append({'start': x_start, 'end': x_end})
            num_cols = len(col_ranges)
            print(f"[OCR-PAGE] Using {num_cols} header positions")

            def get_col(wx):
                for i in range(len(col_ranges) - 1, -1, -1):
                    if wx >= col_ranges[i]['start'] - 5:
                        return i
                return 0
        elif num_headers > 1 and all_gaps:
            unique_pos = {}
            for g in all_gaps:
                bucket = round(g['pos'] / 3) * 3
                if bucket not in unique_pos or g['size'] > unique_pos[bucket]['size']:
                    unique_pos[bucket] = g
            sorted_gaps = sorted(unique_pos.values(), key=lambda g: -g['size'])
            top_gaps = sorted_gaps[:num_headers - 1]
            col_breaks = sorted([g['pos'] for g in top_gaps])
        elif all_gaps:
            gap_sizes = sorted([g['size'] for g in all_gaps])
            best_jump, threshold = 0, gap_sizes[-1] / 2
            for i in range(1, len(gap_sizes)):
                j = gap_sizes[i] - gap_sizes[i-1]
                if j > best_jump:
                    best_jump, threshold = j, (gap_sizes[i-1] + gap_sizes[i]) / 2
            threshold = max(threshold, 5)
            bx = sorted(set(round(g['pos']) for g in all_gaps if g['size'] >= threshold))
            for x in bx:
                if not col_breaks or x - col_breaks[-1] > 15:
                    col_breaks.append(x)

        # Define get_col for non-header-position paths
        if not (col_positions and len(col_positions) >= 2):
            num_cols = max(len(col_breaks) + 1, 1)
            def get_col(wx):
                for i, bp in enumerate(col_breaks):
                    if wx < bp: return i
                return num_cols - 1

        # Build rows
        rows = []
        row_positions = []

        for line in lines:
            line.sort(key=lambda w: w['x0'])
            cells = ['' for _ in range(num_cols)]
            for w in line:
                ci = get_col(w['x0'])
                if ci < num_cols:
                    cells[ci] = (cells[ci] + ' ' + w['text']).strip() if cells[ci] else w['text']

            cleaned = [_re.sub(r'\s+', ' ', c).strip() or '<not found>' for c in cells]
            real = sum(1 for c in cleaned if c != '<not found>')
            if real > 0:
                rows.append(cleaned)
                row_positions.append({
                    'top': min(w['top'] for w in line),
                    'bottom': max(w['bottom'] for w in line),
                })

        headers = ['Col ' + str(i+1) for i in range(num_cols)]
        print(f"[OCR-PAGE] {len(rows)} rows × {num_cols} cols")

        return {
            'headers': headers,
            'rows': rows,
            'row_count': len(rows),
            'col_count': num_cols,
            'row_positions': row_positions,
        }

    except Exception as e:
        import traceback
        traceback.print_exc()
        return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}


def _extract_page_table(pdf_path, page_num, bbox=None, num_headers=0, col_positions=None):
    import pdfplumber

    with pdfplumber.open(pdf_path) as pdf:
        if page_num < 1 or page_num > len(pdf.pages):
            return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

        page = pdf.pages[page_num - 1]

        # ★ Track crop offset
        crop_y_offset = 0

        if bbox:
            x0 = max(0, bbox['x'])
            y0 = max(0, bbox['y'])
            x1 = min(float(page.width), bbox['x'] + bbox['width'])
            y1 = min(float(page.height), bbox['y'] + bbox['height'])
            if x1 <= x0 or y1 <= y0:
                return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}
            crop_y_offset = y0  # ★ Remember offset
            page = page.crop((x0, y0, x1, y1))

        result = _extract_text_based(page, num_headers, col_positions)

        if not result:
            print(f"[PAGE] pdfplumber empty, trying OCR")
            result = _extract_page_ocr(pdf_path, page_num, bbox, num_headers, col_positions)

        if not result:
            return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

        # ★ Add crop offset to row positions (convert from crop-relative to page-absolute)
        if crop_y_offset > 0 and result.get('row_positions'):
            for rp in result['row_positions']:
                rp['top'] = rp.get('top', 0) + crop_y_offset
                rp['bottom'] = rp.get('bottom', 0) + crop_y_offset
            print(f"[PAGE] Added Y offset {crop_y_offset:.1f} to {len(result['row_positions'])} positions")

        return result


def _extract_text_based(page, num_headers=0, col_positions=None):
    import re as _re

    words = page.extract_words(x_tolerance=3, y_tolerance=3, keep_blank_chars=False)
    if not words:
        return None

    clean = []
    for w in words:
        txt = _re.sub(r'[¡¦§]+', '', w['text']).strip()
        if txt and any(c.isalnum() or c in '&%$/' for c in txt):
            clean.append({'text': txt, 'x0': float(w['x0']), 'x1': float(w['x1']), 
                          'top': float(w['top']), 'bottom': float(w.get('bottom', float(w['top']) + 10))})

    if not clean:
        return None

    # Group into lines by Y proximity
    clean.sort(key=lambda w: (w['top'], w['x0']))
    lines = [[clean[0]]]
    for w in clean[1:]:
        if abs(w['top'] - lines[-1][-1]['top']) < 8:
            lines[-1].append(w)
        else:
            lines.append([w])

    print(f"[TEXT] {len(clean)} words → {len(lines)} lines, num_headers={num_headers}, col_positions={len(col_positions) if col_positions else 0}")

    # ★ STRATEGY 1: Use header positions (works even for 1 row)
    if col_positions and len(col_positions) >= 2:
        # ★ Use header x0 positions to define column ranges, not just midpoints
        # Each column owns the space from its x0 to the next column's x0
        col_positions_sorted = sorted(col_positions, key=lambda p: p.get('x0', 0))
        col_ranges = []
        for i in range(len(col_positions_sorted)):
            x_start = col_positions_sorted[i].get('x0', 0)
            if i + 1 < len(col_positions_sorted):
                x_end = col_positions_sorted[i + 1].get('x0', 0)
            else:
                x_end = 9999  # last column extends to infinity
            col_ranges.append({'start': x_start, 'end': x_end})

        num_cols = len(col_ranges)
        print(f"[TEXT] Using {num_cols} header positions: {[(round(r['start'],1), round(r['end'],1)) for r in col_ranges[:5]]}...")

        def get_col(wx):
            # Find which column range this x-position falls into
            for i in range(len(col_ranges) - 1, -1, -1):
                if wx >= col_ranges[i]['start'] - 5:  # 5pt tolerance
                    return i
            return 0

    # ★ STRATEGY 2: Use header count to find top N-1 gaps
    elif num_headers > 1:
        all_gaps = []
        for line in lines:
            line.sort(key=lambda w: w['x0'])
            for i in range(1, len(line)):
                gap_size = line[i]['x0'] - line[i-1]['x1']
                gap_pos = (line[i-1]['x1'] + line[i]['x0']) / 2
                if gap_size > 1:
                    all_gaps.append({'size': gap_size, 'pos': gap_pos})

        if all_gaps:
            unique_pos = {}
            for g in all_gaps:
                bucket = round(g['pos'] / 3) * 3
                if bucket not in unique_pos or g['size'] > unique_pos[bucket]['size']:
                    unique_pos[bucket] = g
            sorted_by_size = sorted(unique_pos.values(), key=lambda g: -g['size'])
            top_gaps = sorted_by_size[:num_headers - 1]
            col_breaks = sorted([g['pos'] for g in top_gaps])
            num_cols = len(col_breaks) + 1
            print(f"[TEXT] Strategy 2: {num_cols} cols from {num_headers} headers, breaks at {[round(b,1) for b in col_breaks[:5]]}...")
        else:
            col_breaks = []
            num_cols = 1

        def get_col(wx):
            for i, bp in enumerate(col_breaks):
                if wx < bp: return i
            return num_cols - 1

    # ★ STRATEGY 3: Auto-detect
    else:
        all_gaps = []
        for line in lines:
            line.sort(key=lambda w: w['x0'])
            for i in range(1, len(line)):
                g = line[i]['x0'] - line[i-1]['x1']
                if g > 1:
                    all_gaps.append(g)

        if not all_gaps:
            rows = [[' '.join(w['text'] for w in line)] for line in lines if line]
            return {'headers': ['Col 1'], 'rows': rows, 'row_count': len(rows), 'col_count': 1}

        sg = sorted(all_gaps)
        bj, th = 0, sg[-1]/2
        for i in range(1, len(sg)):
            j = sg[i]-sg[i-1]
            if j > bj: bj, th = j, (sg[i-1]+sg[i])/2
        th = max(th, 5)

        bx = sorted(set(round((lines[li][i-1]['x1']+lines[li][i]['x0'])/2)
            for li in range(len(lines)) for i in range(1, len(lines[li]))
            if lines[li][i]['x0']-lines[li][i-1]['x1'] >= th))
        col_breaks = []
        for x in bx:
            if not col_breaks or x - col_breaks[-1] > 15: col_breaks.append(x)
        num_cols = len(col_breaks) + 1
        print(f"[TEXT] Strategy 3: auto-detected {num_cols} cols, threshold={th:.1f}")

        def get_col(wx):
            for i, bp in enumerate(col_breaks):
                if wx < bp: return i
            return num_cols - 1

    # Build rows — each physical line is one row
    rows = []
    row_positions = []

    for line in lines:
        line.sort(key=lambda w: w['x0'])
        cells = ['' for _ in range(num_cols)]
        for w in line:
            # ★ Use the START of the word (x0) for column assignment, not center
            # This is more reliable for tightly-packed tables
            ci = get_col(w['x0'])
            if ci < num_cols:
                cells[ci] = (cells[ci] + ' ' + w['text']).strip() if cells[ci] else w['text']

        cleaned = [_re.sub(r'\s+', ' ', c).strip() or '<not found>' for c in cells]
        real = sum(1 for c in cleaned if c != '<not found>')
        if real > 0:
            rows.append(cleaned)
            row_positions.append({
                'top': min(w['top'] for w in line),
                'bottom': max(w.get('bottom', w['top'] + 10) for w in line),
            })

    # Debug first row
    if rows:
        print(f"[TEXT] First row ({len(rows[0])} cols): {[c[:20] for c in rows[0]]}")

    headers = ['Col ' + str(i+1) for i in range(num_cols)]
    return {
        'headers': headers,
        'rows': rows,
        'row_count': len(rows),
        'col_count': num_cols,
        'row_positions': row_positions,
    }


def _extract_ocr_table(pdf_path, page_num, bbox):
    """Extract table from scanned PDF using Tesseract OCR."""
    import re as _re

    # Use the existing OCR processor
    results = ocr.extract_region_with_positions(pdf_path, page_num, bbox)

    if not results:
        return None

    # Results are line-by-line text with positions
    # Try to detect columns from word positions within each line
    lines = []
    for r in results:
        text = r.get('text', '').strip()
        if text:
            lines.append(text)

    if not lines:
        return None

    # ★ Try to split lines into columns using consistent spacing
    # First check if lines have multiple space-separated fields
    max_fields = 0
    for line in lines:
        fields = _re.split(r'\s{2,}', line)  # Split on 2+ spaces
        if len(fields) > max_fields:
            max_fields = len(fields)

    if max_fields > 1:
        # Multi-column data detected
        rows = []
        for line in lines:
            fields = _re.split(r'\s{2,}', line)
            cleaned = []
            for f in fields:
                v = f.strip()
                v = _re.sub(r'[¡¦§]+', '', v).strip()
                cleaned.append(v if v else '<not found>')
            # Pad to max columns
            while len(cleaned) < max_fields:
                cleaned.append('<not found>')
            rows.append(cleaned)

        headers = ['Col ' + str(i+1) for i in range(max_fields)]
        return {'headers': headers, 'rows': rows, 'row_count': len(rows), 'col_count': max_fields}
    else:
        # Single column
        rows = [[line] for line in lines]
        return {'headers': ['Extracted Text'], 'rows': rows, 'row_count': len(rows), 'col_count': 1}


def _table_quality(table_data):
    """Score table quality: higher = better."""
    if not table_data or not table_data.get('rows'):
        return 0
    rows = table_data['rows']
    total_cells = 0
    good_cells = 0
    for row in rows:
        for cell in row:
            total_cells += 1
            if cell and cell != '<not found>' and len(cell) > 2:
                good_cells += 1
    return good_cells / max(total_cells, 1)


def _extract_page_text_fallback(page):
    """Fallback: split text by multi-space gaps."""
    import re as _re

    text = page.extract_text(x_tolerance=15, y_tolerance=3)
    if not text:
        return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

    lines = [l for l in text.split('\n') if l.strip()]
    if not lines:
        return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

    # Split each line by 2+ spaces
    table_rows = []
    max_cols = 0
    for line in lines:
        cells = _re.split(r'\s{2,}', line.strip())
        cells = [c.strip() for c in cells if c.strip()]
        if cells:
            table_rows.append(cells)
            max_cols = max(max_cols, len(cells))

    if not table_rows:
        return {'headers': [], 'rows': [], 'row_count': 0, 'col_count': 0}

    # Pad rows to same column count
    for i in range(len(table_rows)):
        while len(table_rows[i]) < max_cols:
            table_rows[i].append('<not found>')

    # ★ NO auto-header detection — user sets headers separately
    headers = ['Col ' + str(i+1) for i in range(max_cols)]
    data_rows = table_rows

    return {
        'headers': headers,
        'rows': data_rows,
        'row_count': len(data_rows),
        'col_count': max_cols,
    }


@app.route('/api/save-page-table/<sid>/<int:page_num>', methods=['POST'])
def api_save_page_table(sid, page_num):
    """Save edited table data for a page."""
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        data = request.get_json(force=True)
        s['page_tables'][str(page_num)] = data.get('table', {})
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/get-page-tables/<sid>')
def api_get_page_tables(sid):
    """Get all extracted page tables."""
    s = sessions.get(sid)
    if not s:
        return jsonify({'error': 'Not found'}), 404
    return jsonify({'tables': s.get('page_tables', {}), 'page_count': s.get('page_count', 0)})


@app.route('/api/save-mappings/<sid>', methods=['POST'])
def api_save_mappings(sid):
    """Save column mappings."""
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        data = request.get_json(force=True)
        s['column_mappings'] = data.get('mappings', {})
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


@app.route('/api/compare-page/<sid>', methods=['POST'])
def api_compare_page(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404

        data = request.get_json(force=True)
        json_col_idx = data.get('json_col_idx')
        extracted_col_idx = data.get('extracted_col_idx')

        if json_col_idx is None or extracted_col_idx is None:
            return jsonify({'error': 'Both columns required'}), 400

        json_values = [row[json_col_idx] for row in s['rows']]

        # Find JSON page column
        json_page_col = None
        for fi, fn in enumerate(s['field_names'][1:]):
            if 'pagenumber' in fn.lower().replace(' ', '').replace('.', ''):
                json_page_col = fi
                break

        json_pages = []
        if json_page_col is not None:
            json_pages = [row[json_page_col] if json_page_col < len(row) else '' for row in s['rows']]

        # Header positions for bbox
        header_positions = s.get('header_positions', [])
        col_x0, col_x1 = 0, 100
        if header_positions and extracted_col_idx < len(header_positions):
            hp = header_positions[extracted_col_idx]
            col_x0 = hp.get('x0', 0)
            col_x1 = hp.get('x1', col_x0 + 100)

        # Build ext_values first without bboxes
        ext_items = []
        for pg_num in sorted(s.get('page_tables', {}).keys(), key=lambda x: int(x)):
            table = s['page_tables'][pg_num]
            rows = table.get('rows', [])

            # Skip header row
            captured = s.get('captured_headers', [])
            skip = 0
            if captured and rows:
                first = ' '.join(rows[0]).lower().replace('<not found>', '').strip()
                hdrs = ' '.join(captured).lower().strip()
                from difflib import SequenceMatcher
                if SequenceMatcher(None, first[:40], hdrs[:40]).ratio() > 0.5:
                    skip = 1

            for ri in range(skip, len(rows)):
                row = rows[ri]
                val = row[extracted_col_idx] if extracted_col_idx < len(row) else '<not found>'
                ext_items.append({'text': val, 'page_num': int(pg_num)})

        # ★ Find actual positions for ALL values at once (handles duplicates)
        import pdfplumber
        page_words_map = {}
        try:
            with pdfplumber.open(s['doc_path']) as pdf:
                for pg_str in s.get('page_tables', {}).keys():
                    pi = int(pg_str) - 1
                    if 0 <= pi < len(pdf.pages):
                        page_words_map[pg_str] = pdf.pages[pi].extract_words(x_tolerance=5, y_tolerance=3)
        except Exception as e:
            print(f"[CMP] Word extraction error: {e}")

        bboxes = _find_text_bboxes(ext_items, page_words_map, col_x0, col_x1)

        ext_values = []
        for i, item in enumerate(ext_items):
            ext_values.append({
                'text': item['text'],
                'page_num': item['page_num'],
                'bbox': bboxes[i],
                'original_bbox': bboxes[i],
            })

        with_bbox = sum(1 for v in ext_values if v.get('bbox'))
        print(f"[CMP] {len(ext_values)} values, {with_bbox} with bboxes")
        
        # Store
        s['selected_col_idx'] = json_col_idx
        s['selected_column'] = s['field_names'][json_col_idx + 1]
        s['merged_extractions'] = ext_values
        s['extract_mode'] = 'page'

        # Build comparison
        max_len = max(len(json_values), len(ext_values)) if (json_values or ext_values) else 0
        comparison = []
        for i in range(max_len):
            jv = json_values[i] if i < len(json_values) else ''
            ov = ext_values[i] if i < len(ext_values) else None
            ocr_text = ov['text'] if ov else ''
            json_pg = json_pages[i] if i < len(json_pages) else ''
            ext_pg = ov.get('page_num') if ov else None

            page_mismatch = False
            if json_pg and ext_pg is not None:
                try:
                    if str(json_pg).strip() and int(float(str(json_pg))) != int(ext_pg):
                        page_mismatch = True
                except (ValueError, TypeError):
                    pass

            comparison.append({
                'index': i,
                'json_value': str(jv),
                'ocr_value': str(ocr_text),
                'is_match': _fuzzy_match(str(jv), str(ocr_text)),
                'page_num': ext_pg,
                'bbox': ov.get('bbox') if ov else None,
                'original_bbox': ov.get('original_bbox') if ov else None,
                'json_page': json_pg,
                'excel_row': '',
                'page_mismatch': page_mismatch,
            })

        mc = sum(1 for c in comparison if c['is_match'] and not c.get('page_mismatch'))
        pmc = sum(1 for c in comparison if c.get('page_mismatch'))
        s['comparison_data'] = comparison

        print(f"[CMP] {len(comparison)} rows, {sum(1 for c in comparison if c.get('original_bbox'))} with bboxes, {mc} matches, {pmc} page mismatches")

        return jsonify({
            'column_name': s['selected_column'],
            'comparison': comparison,
            'match_count': mc,
            'mismatch_count': len(comparison) - mc,
            'page_mismatch_count': pmc,
            'total': len(comparison),
            'doc_type': 'pdf',
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500
    
    
def _find_text_bboxes(values_with_pages, page_words_map, col_x0, col_x1):
    """Find actual positions for a list of values, handling duplicates correctly.
    Searches in order, tracking used positions so duplicates get unique matches."""
    
    # Group values by page
    by_page = {}
    for idx, item in enumerate(values_with_pages):
        pg = str(item['page_num'])
        if pg not in by_page:
            by_page[pg] = []
        by_page[pg].append((idx, item['text']))

    results = [None] * len(values_with_pages)

    for pg, items in by_page.items():
        words = page_words_map.get(pg, [])
        if not words:
            continue

        # ★ Filter words to column range only
        col_words = []
        for w in words:
            wx = float(w.get('x0', 0))
            if wx >= col_x0 - 20 and wx <= col_x1 + 20:
                col_words.append(w)

        # Sort column words by Y position (top to bottom)
        col_words.sort(key=lambda w: float(w.get('top', 0)))

        used_positions = set()  # ★ Track which word indices are used

        for idx, text in items:
            if not text or text == '<not found>':
                continue

            text_lower = text.lower().strip()
            if not text_lower:
                continue

            # ★ Find best matching word that hasn't been used
            best_wi = None
            best_score = 0

            for wi, w in enumerate(col_words):
                if wi in used_positions:
                    continue

                word_text = w.get('text', '').lower().strip()
                if not word_text:
                    continue

                # Score: how well does this word match?
                score = 0
                if text_lower == word_text:
                    score = 100  # Exact match
                elif text_lower.startswith(word_text):
                    score = len(word_text) + 50
                elif word_text.startswith(text_lower[:min(len(text_lower), 8)]):
                    score = len(text_lower[:8]) + 30
                elif text_lower[:5] in word_text or word_text[:5] in text_lower:
                    score = 10

                if score > best_score:
                    best_score = score
                    best_wi = wi

            if best_wi is not None:
                w = col_words[best_wi]
                used_positions.add(best_wi)
                results[idx] = {
                    'x': round(col_x0, 2),
                    'y': round(float(w.get('top', 0)), 2),
                    'width': round(col_x1 - col_x0, 2),
                    'height': round(float(w.get('bottom', 0)) - float(w.get('top', 0)) + 4, 2),
                }

    return results


@app.route('/api/capture-single-header/<sid>/<int:page_num>', methods=['POST'])
def api_capture_single_header(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404

        data = request.get_json(force=True)
        bbox = data.get('bbox')
        rotation = data.get('rotation', 0)
        if not bbox:
            return jsonify({'error': 'No bbox'}), 400

        print(f"[HEADER] Page {page_num}, bbox={bbox}, rotation={rotation}")

        text = None

        # ★ Strategy 1: pdfplumber
        try:
            import pdfplumber
            with pdfplumber.open(s['doc_path']) as pdf:
                page = pdf.pages[page_num - 1]
                x0 = max(0, bbox['x'])
                y0 = max(0, bbox['y'])
                x1 = min(float(page.width), bbox['x'] + bbox['width'])
                y1 = min(float(page.height), bbox['y'] + bbox['height'])
                print(f"[HEADER] pdfplumber crop: ({x0:.1f},{y0:.1f})-({x1:.1f},{y1:.1f}) page:{page.width}x{page.height}")
                if x1 > x0 and y1 > y0:
                    cropped = page.crop((x0, y0, x1, y1))
                    text = cropped.extract_text(x_tolerance=15, y_tolerance=5)
                    print(f"[HEADER] pdfplumber result: '{text[:50] if text else 'None'}'")
        except Exception as e:
            print(f"[HEADER] pdfplumber error: {e}")

        # ★ Strategy 2: Tesseract OCR
        if not text or not text.strip():
            print(f"[HEADER] Trying Tesseract...")
            try:
                text = _ocr_region_text(s['doc_path'], page_num, bbox, rotation)
                print(f"[HEADER] Tesseract result: '{text[:50] if text else 'None'}'")
            except Exception as e:
                print(f"[HEADER] Tesseract error: {e}")
                import traceback; traceback.print_exc()

        if not text or not text.strip():
            return jsonify({'error': 'No text found. Try drawing a larger box.'}), 400

        text = re.sub(r'[¡¦§_#<>|\\]+', ' ', text)
        text = re.sub(r'\n', ' ', text)
        text = re.sub(r'\s+', ' ', text).strip()

        if not text:
            return jsonify({'error': 'No valid text after cleaning'}), 400

        print(f"[HEADER] Final: '{text}'")
        return jsonify({'success': True, 'text': text})

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


def _ocr_region_text(pdf_path, page_num, bbox, rotation=0):
    """OCR a region, handling page rotation."""
    import fitz
    import cv2
    import numpy as np
    import pytesseract
    from PIL import Image as PILImage
    import io

    doc = fitz.open(pdf_path)
    page = doc[page_num - 1]
    dpi = 3.0
    mat = fitz.Matrix(dpi, dpi)
    pix = page.get_pixmap(matrix=mat)
    page_w, page_h = page.rect.width, page.rect.height
    doc.close()

    img = PILImage.open(io.BytesIO(pix.tobytes("png")))

    # ★ Rotate image if page was rotated by user
    if rotation and rotation != 0:
        img = img.rotate(-rotation, expand=True)
        print(f"[OCR-HDR] Rotated image by {rotation}°: {img.size}")

    img_cv = cv2.cvtColor(np.array(img), cv2.COLOR_RGB2BGR)
    img_h, img_w = img_cv.shape[:2]

    # Use rotated page dimensions
    if rotation in (90, 270):
        rot_pw, rot_ph = page_h, page_w
    else:
        rot_pw, rot_ph = page_w, page_h

    # Crop using display coordinates
    sx = img_w / rot_pw
    sy = img_h / rot_ph
    x1 = max(0, int(bbox['x'] * sx))
    y1 = max(0, int(bbox['y'] * sy))
    x2 = min(img_w, int((bbox['x'] + bbox['width']) * sx))
    y2 = min(img_h, int((bbox['y'] + bbox['height']) * sy))

    print(f"[OCR-HDR] Image: {img_w}x{img_h}, crop: ({x1},{y1})-({x2},{y2})")

    if x2 <= x1 or y2 <= y1:
        print(f"[OCR-HDR] Invalid crop area")
        return ''

    cropped = img_cv[y1:y2, x1:x2]
    print(f"[OCR-HDR] Crop size: {cropped.shape}")

    # Preprocess
    gray = cv2.cvtColor(cropped, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    enhanced = clahe.apply(gray)

    # Try multiple approaches
    configs = [
        ('raw_psm6', cropped, '--psm 6 --oem 3'),
        ('enhanced_psm6', enhanced, '--psm 6 --oem 3'),
        ('raw_psm4', cropped, '--psm 4 --oem 3'),
        ('enhanced_psm3', enhanced, '--psm 3 --oem 3'),
        ('raw_psm7', cropped, '--psm 7 --oem 3'),  # single line
    ]

    for name, img_input, config in configs:
        try:
            text = pytesseract.image_to_string(img_input, config=config).strip()
            if text and len(text) > 1 and any(c.isalnum() or c in '&%$/' for c in text):
                print(f"[OCR-HDR] '{name}' found: '{text[:50]}'")
                return text
        except Exception as e:
            print(f"[OCR-HDR] '{name}' failed: {e}")

    print(f"[OCR-HDR] All strategies failed")
    return ''
    

@app.route('/api/capture-headers/<sid>/<int:page_num>', methods=['POST'])
def api_capture_headers(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404

        data = request.get_json(force=True)
        bbox = data.get('bbox')
        if not bbox:
            return jsonify({'error': 'No bbox'}), 400

        import pdfplumber

        with pdfplumber.open(s['doc_path']) as pdf:
            page = pdf.pages[page_num - 1]
            x0 = max(0, bbox['x'])
            y0 = max(0, bbox['y'])
            x1 = min(float(page.width), bbox['x'] + bbox['width'])
            y1 = min(float(page.height), bbox['y'] + bbox['height'])
            cropped = page.crop((x0, y0, x1, y1))

            # ★ Get words with tight tolerance
            words = cropped.extract_words(x_tolerance=3, y_tolerance=3)
            if not words:
                return jsonify({'error': 'No text'}), 400

            clean = []
            for w in words:
                txt = re.sub(r'[¡¦§_#<>|\\]+', '', w['text']).strip()
                if txt and any(c.isalnum() or c in '&%$/' for c in txt):
                    clean.append({'text': txt, 'x0': float(w['x0']), 'x1': float(w['x1']), 'top': float(w['top'])})

            if not clean:
                return jsonify({'error': 'No valid words'}), 400

            # ★ Group into lines
            clean.sort(key=lambda w: (w['top'], w['x0']))
            lines = [[clean[0]]]
            for w in clean[1:]:
                if abs(w['top'] - lines[-1][-1]['top']) < 8:
                    lines[-1].append(w)
                else:
                    lines.append([w])

            # ★ Collect ALL gaps between consecutive words on same line
            all_gaps = []
            for line in lines:
                line.sort(key=lambda w: w['x0'])
                for i in range(1, len(line)):
                    gap = line[i]['x0'] - line[i-1]['x1']
                    if gap > 1:  # Only positive gaps
                        all_gaps.append(gap)

            if not all_gaps:
                text = ' '.join(w['text'] for w in clean)
                s['captured_headers'] = [text]
                return jsonify({'success': True, 'headers': [text]})

            # ★ Find natural threshold using biggest jump in sorted gaps
            sorted_gaps = sorted(all_gaps)
            
            best_jump = 0
            best_threshold = sorted_gaps[-1] / 2  # default: half of max gap
            
            for i in range(1, len(sorted_gaps)):
                jump = sorted_gaps[i] - sorted_gaps[i-1]
                if jump > best_jump:
                    best_jump = jump
                    best_threshold = (sorted_gaps[i-1] + sorted_gaps[i]) / 2

            # ★ Minimum threshold = 5pt (don't split within obvious words)
            threshold = max(best_threshold, 5)

            print(f"[HEADERS] Gaps: {sorted_gaps}")
            print(f"[HEADERS] Best jump: {best_jump:.1f} → threshold: {threshold:.1f}")

            # ★ Find column break X-positions
            break_xs = []
            for line in lines:
                line.sort(key=lambda w: w['x0'])
                for i in range(1, len(line)):
                    gap = line[i]['x0'] - line[i-1]['x1']
                    if gap >= threshold:
                        mid = (line[i-1]['x1'] + line[i]['x0']) / 2
                        break_xs.append(mid)

            # Cluster break positions (merge within 10pt)
            break_xs.sort()
            merged_breaks = []
            for bx in break_xs:
                if not merged_breaks or bx - merged_breaks[-1] > 10:
                    merged_breaks.append(bx)
                else:
                    merged_breaks[-1] = (merged_breaks[-1] + bx) / 2

            print(f"[HEADERS] {len(merged_breaks)} column breaks")

            # ★ Assign words to columns
            num_cols = len(merged_breaks) + 1
            
            def get_col(wx):
                for i, bp in enumerate(merged_breaks):
                    if wx < bp:
                        return i
                return num_cols - 1

            col_words = [[] for _ in range(num_cols)]
            for w in clean:
                center = (w['x0'] + w['x1']) / 2
                ci = get_col(center)
                col_words[ci].append(w)

            # ★ Build headers
            headers = []
            for cw in col_words:
                cw.sort(key=lambda w: (w['top'], w['x0']))
                text = ' '.join(w['text'] for w in cw).strip()
                text = re.sub(r'\s+', ' ', text)
                if text:
                    headers.append(text)
                else:
                    headers.append('Col')

            s['captured_headers'] = headers
            print(f"[HEADERS] Final ({len(headers)}): {headers}")
            return jsonify({'success': True, 'headers': headers})

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/save-headers/<sid>', methods=['POST'])
def api_save_headers(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        data = request.get_json(force=True)
        s['captured_headers'] = data.get('headers', [])
        s['header_positions'] = data.get('positions', [])
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500


def _read_excel(path):
    """Read Excel/CSV preserving EXACT cell values — no formatting, no conversion."""
    ext = os.path.splitext(path)[1].lower()
    print(f"[READ] File: {path}, Extension: {ext}")

    # ═══════════════════════════════════════
    # CSV / TSV — read as raw text, zero parsing
    # ═══════════════════════════════════════
    if ext in ('.csv', '.tsv'):
        delimiter = '\t' if ext == '.tsv' else ','

        # ★ Read raw lines — no pandas, no csv module type coercion
        rows_raw = []
        try:
            with open(path, 'r', encoding='utf-8-sig', errors='replace') as f:
                raw_text = f.read()
        except:
            with open(path, 'r', encoding='latin-1', errors='replace') as f:
                raw_text = f.read()

        # ★ Use csv.reader for proper quote handling, but force all values as-is
        import csv
        reader = csv.reader(raw_text.splitlines(), delimiter=delimiter)
        for line in reader:
            rows_raw.append(line)

        if not rows_raw:
            return {'headers': [], 'rows': []}

        headers = [str(h) for h in rows_raw[0]]
        rows = []
        for r in rows_raw[1:]:
            # ★ Keep every value as the EXACT string from the file
            row = [str(cell) for cell in r]
            if any(cell.strip() for cell in row):
                # Pad to header length
                while len(row) < len(headers):
                    row.append('')
                rows.append(row)

        print(f"[CSV] {len(rows)} rows × {len(headers)} cols")
        # ★ Debug: find the 10.9 value
        for ri, row in enumerate(rows[:50]):
            for ci, val in enumerate(row):
                if '10.9' in val:
                    print(f"[CSV-DEBUG] Row {ri} Col {ci}: EXACT value = '{val}' (len={len(val)})")
        return {'headers': headers, 'rows': rows}

    # ═══════════════════════════════════════
    # XLSX — read_only mode for speed, raw values
    # ═══════════════════════════════════════
    import openpyxl

    # ★ read_only=True streams rows — MUCH faster for large files
    wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
    ws = wb.active

    headers = []
    rows = []
    row_count = 0

    for row in ws.iter_rows():
        if row_count == 0:
            headers = [_cell_to_raw_string(cell) for cell in row]
        else:
            row_data = [_cell_to_raw_string(cell) for cell in row]
            if any(v.strip() for v in row_data):
                # Pad to header length
                while len(row_data) < len(headers):
                    row_data.append('')
                rows.append(row_data)
        row_count += 1

    wb.close()

    print(f"[XLSX] {len(rows)} rows × {len(headers)} cols (read_only mode)")
    # ★ Debug: find the 10.9 value
    for ri, row in enumerate(rows[:50]):
        for ci, val in enumerate(row):
            if '10.9' in val:
                print(f"[XLSX-DEBUG] Row {ri} Col {ci}: EXACT value = '{val}' (len={len(val)})")
    return {'headers': headers, 'rows': rows}


def _cell_to_raw_string(cell):
    """Convert a cell to string preserving the EXACT value — NO formatting applied.
    10.9 stays '10.9', not '10.90'. Currency $1234.56 stays '1234.56'."""
    if cell.value is None:
        return ''

    val = cell.value

    # String → as-is
    if isinstance(val, str):
        return val

    # Boolean
    if isinstance(val, bool):
        return 'TRUE' if val else 'FALSE'

    # Date/datetime
    import datetime
    if isinstance(val, (datetime.datetime, datetime.date)):
        if isinstance(val, datetime.datetime):
            if val.hour == 0 and val.minute == 0 and val.second == 0:
                return val.strftime('%m/%d/%Y')
            return val.strftime('%m/%d/%Y %H:%M:%S')
        return val.strftime('%m/%d/%Y')

    # ★ Numbers — use str() which gives the shortest exact representation
    # Python: str(10.9) = '10.9', str(10.90) = '10.9', str(100.0) → '100'
    if isinstance(val, float):
        if val == int(val) and abs(val) < 1e15:
            return str(int(val))
        return str(val)

    if isinstance(val, int):
        return str(val)

    return str(val)


def _apply_number_format(val, fmt):
    """Apply Excel number format to a numeric value."""

    # Currency formats
    for symbol in ['$', '€', '£', '¥']:
        if symbol in fmt:
            decimals = _count_decimal_places(fmt)
            if decimals > 0:
                formatted = f'{abs(val):,.{decimals}f}'
            else:
                formatted = f'{abs(val):,.0f}'

            if val < 0:
                # Check for parentheses negative format
                if '(' in fmt:
                    return f'({symbol}{formatted})'
                return f'-{symbol}{formatted}'
            return f'{symbol}{formatted}'

    # Percentage
    if '%' in fmt:
        decimals = _count_decimal_places(fmt)
        pct = val * 100
        return f'{pct:.{decimals}f}%'

    # Accounting format (sometimes uses _ for spacing)
    if '_' in fmt and ('0.00' in fmt or '#,##0' in fmt):
        decimals = _count_decimal_places(fmt)
        return f'{val:,.{decimals}f}'

    # Number with decimals specified
    if '.' in fmt and ('0' in fmt or '#' in fmt):
        decimals = _count_decimal_places(fmt)
        if ',' in fmt or '#,#' in fmt:
            return f'{val:,.{decimals}f}'
        return f'{val:.{decimals}f}'

    # Number with comma separator but no decimals
    if '#,##0' in fmt or '#,#' in fmt:
        if isinstance(val, float) and val == int(val):
            return f'{int(val):,}'
        return f'{val:,.2f}'

    # General / no format
    if fmt == 'General' or fmt == '0':
        if isinstance(val, float):
            if val == int(val):
                return str(int(val))
            # Preserve meaningful decimals
            return f'{val:g}'
        return str(val)

    # Fallback: preserve as-is
    if isinstance(val, float):
        if val == int(val) and '.' not in fmt:
            return str(int(val))
        return str(val)

    return str(val)


def _count_decimal_places(fmt):
    """Count decimal places in an Excel format string."""
    if '.' not in fmt:
        return 0
    after_dot = fmt.split('.')[-1]
    # Count 0s and #s after the decimal point (before any other char)
    count = 0
    for c in after_dot:
        if c in ('0', '#'):
            count += 1
        elif c in ('"', '\\', '_', ' ', '%', ')'):
            break
        else:
            break
    return max(count, 0)


# ── PDF extract page ──
@app.route('/extract/<sid>')
def extract_page(sid):
    if sid not in sessions:
        return "Session not found. <a href='/'>Upload again</a>", 404
    s = sessions[sid]
    return render_template('extract.html',
                           session_id=sid,
                           bill_type=s['bill_type'],
                           page_count=s.get('page_count', 1),
                           pdf_filename=s['doc_filename'],
                           json_filename=s['json_filename'])


# ── Excel extract page ──
@app.route('/extract-excel/<sid>')
def extract_excel_page(sid):
    if sid not in sessions:
        return "Session not found. <a href='/'>Upload again</a>", 404
    s = sessions[sid]
    return render_template('extract_excel.html',
                           session_id=sid,
                           bill_type=s['bill_type'],
                           doc_filename=s['doc_filename'],
                           json_filename=s['json_filename'])


# ── Compare page (works for both PDF and Excel) ──
@app.route('/compare/<sid>')
def compare_page_view(sid):
    if sid not in sessions:
        return "Session not found", 404
    s = sessions[sid]
    mode = s.get('extract_mode', 'column')
    if mode == 'page':
        back_url = f"/extract-page/{sid}"
    elif s.get('doc_type') == 'excel':
        back_url = f"/extract-excel/{sid}"
    else:
        back_url = f"/extract/{sid}"
    return render_template('compare.html',
                           session_id=sid,
                           page_count=s.get('page_count', 0),
                           pdf_filename=s['doc_filename'],
                           doc_type=s.get('doc_type', 'pdf'),
                           back_url=back_url)


# ══════════════════════════════════════
# API — JSON table (shared)
# ══════════════════════════════════════

@app.route('/api/json-table/<sid>')
def api_json_table(sid):
    s = sessions.get(sid)
    if not s:
        return jsonify({'error': 'Session not found'}), 404
    return jsonify({
        'headers': s['field_names'][1:],
        'rows': s['rows'],
    })


@app.route('/api/select-column/<sid>', methods=['POST'])
def api_select_column(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Session not found'}), 404
        data = request.get_json(force=True)
        col_idx = data.get('column_index')
        if col_idx is None or col_idx < 0 or col_idx >= len(s['field_names']) - 1:
            return jsonify({'error': 'Invalid column'}), 400

        s['selected_col_idx'] = col_idx
        s['selected_column'] = s['field_names'][col_idx + 1]
        s['extractions'] = []
        s['merged_extractions'] = None

        return jsonify({
            'column_name': s['selected_column'],
            'column_values': [row[col_idx] for row in s['rows']],
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


# ══════════════════════════════════════
# API — Excel specific
# ══════════════════════════════════════

def _ensure_excel_loaded(s):
    """Lazy-load Excel data on first access."""
    if s.get('excel_headers') is None and s.get('excel_path'):
        print(f"[LAZY] Loading Excel: {s['excel_path']}")
        import time
        t0 = time.time()
        excel_data = _read_excel(s['excel_path'])
        s['excel_headers'] = excel_data['headers']
        s['excel_rows'] = excel_data['rows']
        t1 = time.time()
        print(f"[LAZY] Loaded {len(s['excel_rows'])} rows in {t1-t0:.2f}s")


@app.route('/api/excel-table/<sid>')
def api_excel_table(sid):
    s = sessions.get(sid)
    if not s:
        return jsonify({'error': 'Not found'}), 404

    _ensure_excel_loaded(s)

    page = request.args.get('page', None, type=int)
    page_size = request.args.get('page_size', 200, type=int)
    all_rows = s.get('excel_rows', []) or []
    headers = s.get('excel_headers', []) or []

    if page is not None:
        start = page * page_size
        end = min(start + page_size, len(all_rows))
        return jsonify({
            'headers': headers,
            'rows': all_rows[start:end],
            'total_rows': len(all_rows),
            'page': page,
            'page_size': page_size,
            'start_row': start,
        })

    # ★ Always paginate — never send more than page_size rows
    return jsonify({
        'headers': headers,
        'rows': all_rows[:page_size],
        'total_rows': len(all_rows),
        'page': 0,
        'page_size': page_size,
        'start_row': 0,
        'is_paginated': len(all_rows) > page_size,
    })


@app.route('/api/excel-column/<sid>/<int:col_idx>')
def api_excel_column(sid, col_idx):
    """Return all values for a single column."""
    s = sessions.get(sid)
    if not s:
        return jsonify({'error': 'Not found'}), 404
    _ensure_excel_loaded(s)
    all_rows = s.get('excel_rows', []) or []
    headers = s.get('excel_headers', []) or []
    if col_idx < 0 or col_idx >= len(headers):
        return jsonify({'error': 'Invalid column'}), 400
    values = [row[col_idx] if col_idx < len(row) else '' for row in all_rows]
    return jsonify({'col_idx': col_idx, 'col_name': headers[col_idx], 'values': values})


@app.route('/api/select-excel-column/<sid>', methods=['POST'])
def api_select_excel_column(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        _ensure_excel_loaded(s)
        data = request.get_json(force=True)
        col_idx = data.get('column_index')
        headers = s.get('excel_headers', []) or []

        if col_idx is None or col_idx < 0 or col_idx >= len(headers):
            return jsonify({'error': 'Invalid column'}), 400

        s['excel_col_idx'] = col_idx
        s['excel_column'] = headers[col_idx]
        s['excel_values'] = [row[col_idx] if col_idx < len(row) else '' for row in s['excel_rows']]

        return jsonify({
            'column_name': s['excel_column'],
            'column_values': s['excel_values'],
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/compare-excel/<sid>', methods=['POST'])
def api_compare_excel(sid):
    """Compare JSON column vs Excel column directly."""
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        _ensure_excel_loaded(s)

        data = request.get_json(force=True)
        json_col_idx = data.get('json_col_idx')
        excel_col_idx = data.get('excel_col_idx')

        if json_col_idx is None or excel_col_idx is None:
            return jsonify({'error': 'Both columns must be selected'}), 400

        json_values = [row[json_col_idx] for row in s['rows']]
        excel_values = [row[excel_col_idx] if excel_col_idx < len(row) else ''
                        for row in s['excel_rows']]

        # Store for comparison page
        s['selected_col_idx'] = json_col_idx
        s['selected_column'] = s['field_names'][json_col_idx + 1]
        s['excel_col_idx'] = excel_col_idx
        s['excel_column'] = s['excel_headers'][excel_col_idx]

        max_len = max(len(json_values), len(excel_values))
        comparison = []

        for i in range(max_len):
            jv = json_values[i] if i < len(json_values) else ''
            ev = excel_values[i] if i < len(excel_values) else ''
            match = _fuzzy_match(jv, ev)
            comparison.append({
                'index': i,
                'json_value': jv,
                'ocr_value': ev,  # reuse same field name for compatibility
                'is_match': match,
                'page_num': None,
                'bbox': None,
            })

        match_count = sum(1 for c in comparison if c['is_match'])

        s['merged_extractions'] = [{'text': ev, 'bbox': None, 'page_num': None}
                                    for ev in excel_values]

        return jsonify({
            'success': True,
            'column_name': s['selected_column'],
            'excel_column': s['excel_column'],
            'comparison': comparison,
            'match_count': match_count,
            'mismatch_count': len(comparison) - match_count,
            'total': len(comparison),
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


# ══════════════════════════════════════
# API — PDF specific (unchanged)
# ══════════════════════════════════════

@app.route('/api/pdf-image/<sid>/<int:page_num>')
def api_pdf_image(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s: return "Not found", 404
        rotation = request.args.get('rotation', 0, type=int)
        doc = fitz.open(s['doc_path'])
        page = doc[page_num - 1]
        mat = fitz.Matrix(2.0, 2.0)
        pix = page.get_pixmap(matrix=mat)
        img_bytes = pix.tobytes("png")
        doc.close()
        if rotation and rotation != 0:
            img = PILImage.open(io.BytesIO(img_bytes))
            img = img.rotate(-rotation, expand=True)
            buf = io.BytesIO()
            img.save(buf, format='PNG')
            img_bytes = buf.getvalue()
        return send_file(BytesIO(img_bytes), mimetype='image/png')
    except Exception as e:
        traceback.print_exc()
        return "Error", 500


@app.route('/api/pdf-dims/<sid>/<int:page_num>')
def api_pdf_dims(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s: return jsonify({'error': 'Not found'}), 404
        rotation = request.args.get('rotation', 0, type=int)
        w, h = ocr.get_page_dims(s['doc_path'], page_num)
        ow, oh = w, h
        if rotation in (90, 270): w, h = h, w
        return jsonify({'width': w, 'height': h, 'original_width': ow,
                        'original_height': oh, 'render_scale': 2.0, 'rotation': rotation})
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/ocr-region/<sid>/<int:page_num>', methods=['POST'])
def api_ocr_region(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Session not found'}), 404

        data = request.get_json(force=True)
        bbox = data.get('bbox')
        rotation = data.get('rotation', 0)

        if not bbox:
            return jsonify({'error': 'No bbox'}), 400

        orig_w, orig_h = ocr.get_page_dims(s['doc_path'], page_num)
        original_bbox = _unrotate_bbox(bbox, rotation, orig_w, orig_h)

        # ★ Pass both bboxes + rotation so OCR can rotate the image
        results = ocr.extract_region_with_positions(
            s['doc_path'], page_num, original_bbox,
            rotation=rotation, display_bbox=bbox
        )

        rotated_results = []
        for r in results:
            rb = _rotate_bbox(r['bbox'], rotation, orig_w, orig_h)
            rotated_results.append({
                'text': r['text'],
                'bbox': rb,
                'original_bbox': r['bbox'],
                'y': r.get('y', r['bbox']['y'] + r['bbox']['height'] / 2), 
            })

        s['extractions'].append({
            'page_num': page_num,
            'draw_bbox': bbox,
            'rotation': rotation,
            'values': rotated_results,
        })

        return jsonify({
            'success': True,
            'values': rotated_results,
            'all_extractions': s['extractions'],
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': f'Extraction failed: {str(e)}'}), 500


@app.route('/api/merge-rows/<sid>', methods=['POST'])
def api_merge_rows(sid):
    try:
        s = sessions.get(sid)
        if not s: return jsonify({'error': 'Not found'}), 404
        data = request.get_json(force=True)
        s['merged_extractions'] = data.get('merged_values', [])
        return jsonify({'success': True})
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500


@app.route('/api/compare/<sid>')
def api_compare(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404

        # ★ If page extraction comparison exists, return it
        if s.get('comparison_data') and s.get('extract_mode') == 'page':
            comp = s['comparison_data']
            mc = sum(1 for c in comp if c.get('is_match'))
            return jsonify({
                'column_name': s.get('selected_column', ''),
                'comparison': comp,
                'match_count': mc,
                'mismatch_count': len(comp) - mc,
                'total': len(comp),
                'doc_type': 'pdf',
                'has_json_page': any(c.get('json_page') for c in comp),
            })
        col_idx = s['selected_col_idx']
        if col_idx is None:
            return jsonify({'error': 'No column selected'}), 400
        
        json_values = [row[col_idx] for row in s['rows']]
        
        # ★ Get JSON page numbers if available (look for PageNumber column)
        json_page_col = None
        for fi, fn in enumerate(s['field_names'][1:]):
            if 'pagenumber' in fn.lower() or 'page' in fn.lower().replace(' ', ''):
                json_page_col = fi
                break
        
        json_pages = []
        if json_page_col is not None:
            json_pages = [row[json_page_col] if json_page_col < len(row) else '' for row in s['rows']]

        if s.get('merged_extractions'):
            ocr_values = s['merged_extractions']
        else:
            ocr_values = []
            for ext in s['extractions']:
                for v in ext['values']:
                    ocr_values.append({
                        'text': v['text'],
                        'bbox': v.get('bbox'),
                        'original_bbox': v.get('original_bbox', v.get('bbox')),
                        'page_num': ext['page_num'],
                    })

        max_len = max(len(json_values), len(ocr_values)) if json_values or ocr_values else 0
        comparison = []
        for i in range(max_len):
            jv = json_values[i] if i < len(json_values) else ''
            ov = ocr_values[i] if i < len(ocr_values) else None
            ocr_text = ov['text'] if ov else ''
            
            json_pg = json_pages[i] if i < len(json_pages) else ''
            ext_pg = ov.get('page_num') if ov else None

            # ★ Check page number mismatch
            page_mismatch = False
            if json_pg and ext_pg is not None:
                try:
                    if str(json_pg).strip() and int(float(str(json_pg))) != int(ext_pg):
                        page_mismatch = True
                except (ValueError, TypeError):
                    pass

            comparison.append({
                'index': i,
                'json_value': str(jv),
                'ocr_value': str(ocr_text),
                'is_match': _fuzzy_match(str(jv), str(ocr_text)),
                'page_num': ext_pg,
                'bbox': ov.get('bbox') if ov else None,
                'original_bbox': ov.get('original_bbox', ov.get('bbox')) if ov else None,
                'json_row': i + 1,
                'json_page': json_pg,
                'excel_row': ov.get('excelRow', '') if ov else '',
                'page_mismatch': page_mismatch,
            })
        
        mc = sum(1 for c in comparison if c['is_match'] and not c.get('page_mismatch'))
        pmc = sum(1 for c in comparison if c.get('page_mismatch'))
        s['comparison_data'] = comparison

        return jsonify({
            'column_name': s['selected_column'],
            'comparison': comparison,
            'match_count': mc,
            'mismatch_count': len(comparison) - mc,
            'page_mismatch_count': pmc,
            'total': len(comparison),
            'doc_type': s.get('doc_type', 'pdf'),
            'has_json_page': json_page_col is not None,
        })
    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500



# =====================================
# Dual Extract
# =====================================
@app.route('/api/dual-extract/<sid>/<int:page_num>', methods=['POST'])
def api_dual_extract(sid, page_num):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Session not found'}), 404

        data = request.get_json(force=True)
        bbox = data.get('bbox')
        rotation = data.get('rotation', 0)

        if not bbox:
            return jsonify({'error': 'No bbox'}), 400

        orig_w, orig_h = ocr.get_page_dims(s['doc_path'], page_num)
        original_bbox = _unrotate_bbox(bbox, rotation, orig_w, orig_h)

        result = ocr.extract_dual_column(s['doc_path'], page_num, original_bbox)

        return jsonify({
            'success': True,
            'columns': result['columns'],
            'split_x': result['split_x'],
        })

    except Exception as e:
        traceback.print_exc()
        return jsonify({'error': str(e)}), 500



@app.route('/api/comparison-image/<sid>/<int:page_num>')
def api_comparison_image(sid, page_num):
    """Render PDF with highlights using simple PIL drawing."""
    from PIL import Image as PILImg, ImageDraw

    s = sessions.get(sid)
    if not s:
        return "Not found", 404

    rotation = request.args.get('rotation', 0, type=int)

    try:
        # Render page
        doc = fitz.open(s['doc_path'])
        page = doc[page_num - 1]
        page_w = page.rect.width
        page_h = page.rect.height
        scale = 2.0
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale))
        png_bytes = pix.tobytes("png")
        doc.close()

        # Open as simple RGB
        img = PILImg.open(io.BytesIO(png_bytes)).convert("RGB")
        draw = ImageDraw.Draw(img)

        comparison = s.get('comparison_data', [])

        page_rows = [r for r in comparison if r.get('page_num') is not None and int(r['page_num']) == page_num]
        bbox_rows = [r for r in page_rows if r.get('original_bbox')]
        mismatch_rows = [r for r in page_rows if not r.get('is_match')]
        print(f"[CMP-IMG] Page {page_num}: total={len(comparison)}, this_page={len(page_rows)}, with_bbox={len(bbox_rows)}, mismatches={len(mismatch_rows)}")
        if bbox_rows:
            print(f"[CMP-IMG] Sample bbox: {bbox_rows[0].get('original_bbox')}")

        bbox_count = sum(1 for r in comparison if r.get('original_bbox'))
        print(f"[CMP-IMG] Page {page_num}: {len(comparison)} rows, {bbox_count} with bbox")
        drawn = 0
        for row in comparison:
            pg = row.get('page_num')
            if pg is None:
                continue
            try:
                if int(pg) != page_num:
                    continue
            except:
                continue

            bbox = row.get('original_bbox') or row.get('bbox')
            if not bbox:
                continue

            try:
                bx = float(bbox.get('x', 0))
                by = float(bbox.get('y', 0))
                bw = float(bbox.get('width', 0))
                bh = float(bbox.get('height', 0))
            except:
                continue

            # ★ Skip invalid bboxes
            if bw < 5 or bh < 3:
                continue

            # ★ Skip bboxes outside page content area
            if bx < 0 or by < 0 or bx > page_w or by > page_h:
                continue
            if bx + bw > page_w * 1.1 or by + bh > page_h * 1.1:
                continue

            # ★ Skip rows with no meaningful text
            ocr_text = str(row.get('ocr_value', ''))
            if not ocr_text or ocr_text == '<not found>':
                continue

            is_match = row.get('is_match', False)

            pad = 6
            x1 = max(0, int(bx * scale) - pad)
            y1 = max(0, int(by * scale) - pad)
            x2 = min(img.width, int((bx + bw) * scale) + pad)
            y2 = min(img.height, int((by + bh) * scale) + pad)

            if x2 <= x1 or y2 <= y1:
                continue

            if not is_match:
                # ★ Transparent red overlay — text stays readable
                overlay = PILImg.new('RGBA', img.size, (0, 0, 0, 0))
                ov_draw = ImageDraw.Draw(overlay)
                ov_draw.rectangle([x1, y1, x2, y2], fill=(255, 60, 60, 50))  # semi-transparent red
                img = PILImg.alpha_composite(img.convert('RGBA'), overlay).convert('RGB')
                draw = ImageDraw.Draw(img)  # re-create draw on new image
                # Red border + left sidebar
                draw.rectangle([x1, y1, x2, y2], outline='red', width=2)
                draw.rectangle([max(0, x1 - 5), y1, max(0, x1 - 1), y2], fill='red')
            else:
                draw.rectangle([x1, y1, x2, y2], outline=(100, 200, 100), width=1)

            drawn += 1

        # ★ Debug: print first 3 highlights
        debug_rows = [r for r in comparison if r.get('page_num') and int(r['page_num']) == page_num]
        for di in range(min(3, len(debug_rows))):
            dr = debug_rows[di]
            bb = dr.get('original_bbox') or dr.get('bbox')
            if bb:
                print(f"[CMP-IMG] Row {dr['index']}: text='{dr.get('ocr_value','')[:20]}' "
                      f"bbox=({bb.get('x',0):.1f}, {bb.get('y',0):.1f}, "
                      f"w={bb.get('width',0):.1f}, h={bb.get('height',0):.1f}) "
                      f"→ px=({int(float(bb['x'])*scale)}, {int(float(bb['y'])*scale)})")

        print(f"[CMP-IMG] Page {page_num}: {drawn} highlights drawn on image")

        # Rotate
        if rotation and rotation != 0:
            img = img.rotate(-rotation, expand=True)

        buf = io.BytesIO()
        img.save(buf, format='PNG')
        buf.seek(0)
        return send_file(buf, mimetype='image/png')

    except Exception as e:
        traceback.print_exc()
        try:
            doc2 = fitz.open(s['doc_path'])
            pix2 = doc2[page_num - 1].get_pixmap(matrix=fitz.Matrix(2.0, 2.0))
            b = pix2.tobytes("png")
            doc2.close()
            return send_file(io.BytesIO(b), mimetype='image/png')
        except:
            return "Error", 500

# ══════════════════════════════════════
# HELPERS
# ══════════════════════════════════════


@app.route('/api/save-state/<sid>', methods=['POST'])
def api_save_state(sid):
    try:
        s = sessions.get(sid)
        if not s:
            return jsonify({'error': 'Not found'}), 404
        data = request.get_json(force=True)
        for key in data:
            s['saved_' + key] = data[key]
        # ★ Also store extract_mode directly
        if 'extract_mode' in data:
            s['extract_mode'] = data['extract_mode']
        return jsonify({'success': True})
    except Exception as e:
        return jsonify({'error': str(e)}), 500

@app.route('/api/load-state/<sid>')
def api_load_state(sid):
    s = sessions.get(sid)
    if not s:
        return jsonify({'error': 'Not found'}), 404
    result = {}
    for key in s:
        if key.startswith('saved_'):
            result[key[6:]] = s[key]
    result['hasState'] = bool(result)
    return jsonify(result)



def _unrotate_bbox(bbox, rot, pw, ph):
    x, y, w, h = bbox['x'], bbox['y'], bbox['width'], bbox['height']
    if rot == 0: return bbox
    elif rot == 90: return {'x': y, 'y': ph-x-w, 'width': h, 'height': w}
    elif rot == 180: return {'x': pw-x-w, 'y': ph-y-h, 'width': w, 'height': h}
    elif rot == 270: return {'x': pw-y-h, 'y': x, 'width': h, 'height': w}
    return bbox

def _rotate_bbox(bbox, rot, pw, ph):
    x, y, w, h = bbox['x'], bbox['y'], bbox['width'], bbox['height']
    if rot == 0: return bbox
    elif rot == 90: return {'x': ph-y-h, 'y': x, 'width': h, 'height': w}
    elif rot == 180: return {'x': pw-x-w, 'y': ph-y-h, 'width': w, 'height': h}
    elif rot == 270: return {'x': y, 'y': pw-x-w, 'width': h, 'height': w}
    return bbox

def _fuzzy_match(a, b):
    """STRICT comparison — values must be character-for-character identical
    after basic Unicode normalization. No numeric equivalence, no fuzzy matching.
    Even '$29.0' vs '$29.00' is a MISMATCH. Even one extra space is a MISMATCH."""
    import unicodedata

    def normalize(s):
        s = str(s)
        s = unicodedata.normalize('NFKC', s)
        # Only normalize Unicode look-alikes — do NOT strip any visible characters
        s = s.replace('\u2018', "'").replace('\u2019', "'")
        s = s.replace('\u201C', '"').replace('\u201D', '"')
        s = s.replace('\u2013', '-').replace('\u2014', '-')
        s = s.replace('\u00A0', ' ')   # non-breaking space → regular space
        s = s.replace('\u200B', '')     # zero-width space → remove
        # ★ Do NOT strip, do NOT collapse spaces, do NOT remove any characters
        return s

    a_n = normalize(a)
    b_n = normalize(b)

    # ★ Exact match (case-insensitive only)
    if a_n == b_n:
        return True
    if a_n.lower() == b_n.lower():
        return True

    # ★ NOTHING ELSE — any difference = mismatch
    return False


if __name__ == '__main__':
    print("=" * 50)
    print("Document ↔ JSON Comparator")
    print("http://localhost:5000")
    print("=" * 50)
    app.run(debug=True, host='0.0.0.0', port=5000)