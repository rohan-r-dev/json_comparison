"""
OCR Processor — pdfplumber for digital PDFs, Tesseract for scanned.
"""

import os
import re
import cv2
import numpy as np
import pytesseract
import fitz
import pdfplumber
import platform
import unicodedata

if platform.system() == 'Windows':
    pytesseract.pytesseract.tesseract_cmd = r'C:\Users\Rohan.R\AppData\Local\Programs\Tesseract-OCR\tesseract.exe'


class OCRProcessor:
    DPI_SCALE = 4.0
    CONF_THRESHOLD = 20
    ROW_GAP_PX = 15

    # ═══════════════════════════════════════
    # DIGITAL PDF — pdfplumber
    # ═══════════════════════════════════════
    def extract_digital(self, pdf_path, page_num, bbox_pdf):
        try:
            results = self._extract_pdfplumber(pdf_path, page_num, bbox_pdf)
            if results:
                print(f"[DIGITAL] ✅ pdfplumber: {len(results)} rows")
                return results
        except Exception as e:
            print(f"[DIGITAL] pdfplumber error: {e}")
        print(f"[DIGITAL] Falling back to PyMuPDF")
        return self._extract_native(pdf_path, page_num, bbox_pdf)

    def _extract_pdfplumber(self, pdf_path, page_num, bbox_pdf):
        with pdfplumber.open(pdf_path) as pdf:
            if page_num < 1 or page_num > len(pdf.pages):
                return []
            page = pdf.pages[page_num - 1]

            x0 = max(0, bbox_pdf['x'])
            y0 = max(0, bbox_pdf['y'])
            x1 = min(float(page.width), bbox_pdf['x'] + bbox_pdf['width'])
            y1 = min(float(page.height), bbox_pdf['y'] + bbox_pdf['height'])

            if x1 <= x0 or y1 <= y0:
                return []

            cropped = page.crop((x0, y0, x1, y1))

            # ★ Adaptive tolerance from actual character gaps
            xtol = self._calc_adaptive_tolerance(cropped)

            # ★ Use ONLY extract_words — no extract_text
            # This ensures text content and Y-positions are always in sync
            words = cropped.extract_words(
                keep_blank_chars=False,
                x_tolerance=xtol,
                y_tolerance=3,
            )

            if not words:
                return []

            # Sort by Y then X
            words.sort(key=lambda w: (float(w['top']), float(w['x0'])))

            # Group into lines by Y proximity
            lines = []
            current = [words[0]]
            for w in words[1:]:
                avg_y = sum(float(ww['top']) for ww in current) / len(current)
                if abs(float(w['top']) - avg_y) < 8:
                    current.append(w)
                else:
                    lines.append(current)
                    current = [w]
            if current:
                lines.append(current)

            # Build results — text AND position from the SAME words
            results = []
            for i, line_text in enumerate(text_lines):
                line_text = self._clean_extracted_text(line_text)
                if not line_text or self._is_garbage_row(line_text):
                    continue

                if i < len(word_lines):
                    lw = word_lines[i]
                    
                    # ★ Check if coordinates are crop-relative or page-absolute
                    # If first word's x0 is small (< crop x), coords are crop-relative → add offset
                    # If first word's x0 is large (near crop x), coords are page-absolute → don't add
                    first_x = float(lw[0]['x0'])
                    first_y = float(lw[0]['top'])
                    
                    if first_x < x0 * 0.5 and first_y < y0 * 0.5:
                        # Crop-relative → add offset
                        off_x, off_y = x0, y0
                    else:
                        # Already page-absolute → no offset
                        off_x, off_y = 0, 0

                    min_x = min(float(w['x0']) for w in lw) + off_x
                    min_y = min(float(w['top']) for w in lw) + off_y
                    max_x = max(float(w['x1']) for w in lw) + off_x
                    max_y = max(float(w['bottom']) for w in lw) + off_y
                else:
                    line_h = (y1 - y0) / max(len(text_lines), 1)
                    min_x = x0
                    min_y = y0 + i * line_h
                    max_x = x1
                    max_y = min_y + line_h

                results.append({
                    'text': line_text,
                    'bbox': {
                        'x': round(min_x, 2),
                        'y': round(min_y, 2),
                        'width': round(max_x - min_x, 2),
                        'height': round(max_y - min_y, 2),
                    }
                })

            print(f"[PLUMBER] {len(results)} lines, xtol={xtol:.1f}")
            return results

    def _calc_adaptive_tolerance(self, cropped_page):
        """Calculate x_tolerance from actual character gaps in the region."""
        try:
            chars = cropped_page.chars
            if not chars or len(chars) < 3:
                return 15

            chars.sort(key=lambda c: (round(float(c['top']) / 5) * 5, float(c['x0'])))

            gaps = []
            prev = chars[0]
            for c in chars[1:]:
                if abs(float(c['top']) - float(prev['top'])) < 5:
                    gap = float(c['x0']) - float(prev['x1'])
                    if 0 < gap < 100:
                        gaps.append(gap)
                prev = c

            if len(gaps) < 3:
                return 15

            gaps.sort()
            median = gaps[len(gaps) // 2]

            # Find biggest jump in sorted gaps (cluster boundary)
            max_jump = 0
            threshold = median * 2.5
            for i in range(1, len(gaps)):
                jump = gaps[i] - gaps[i - 1]
                if jump > max_jump and gaps[i] > median:
                    max_jump = jump
                    threshold = (gaps[i - 1] + gaps[i]) / 2

            result = max(threshold, median * 2.5, 5)
            result = min(result, 60)

            print(f"[XTOL] {len(gaps)} gaps, median={median:.1f}, threshold={threshold:.1f}, result={result:.1f}")
            return result

        except Exception as e:
            print(f"[XTOL] Error: {e}")
            return 15
        
    def _fix_spaced_lines(self, cropped_page, text_lines, y0):
        """Fix lines where characters are separated by spaces using char positions."""
        try:
            all_chars = cropped_page.chars
        except:
            return text_lines
        
        if not all_chars:
            return text_lines
        
        # Sort chars by Y then X
        all_chars.sort(key=lambda c: (float(c.get('top', 0)), float(c.get('x0', 0))))
        
        # Group chars into lines by Y
        char_lines = []
        current = [all_chars[0]]
        for c in all_chars[1:]:
            if abs(float(c['top']) - float(current[-1]['top'])) < 5:
                current.append(c)
            else:
                char_lines.append(current)
                current = [c]
        if current:
            char_lines.append(current)
        
        fixed_lines = []
        for i, line_text in enumerate(text_lines):
            words = line_text.split()
            
            # Check if this line has spacing issue (>50% single chars)
            if len(words) >= 4:
                single = sum(1 for w in words if len(w) == 1)
                if single > len(words) * 0.5:
                    # Try to fix using character positions
                    if i < len(char_lines):
                        fixed = self._reconstruct_from_chars(char_lines[i])
                        if fixed and len(fixed) > 2:
                            print(f"[FIX-SPACE] '{line_text[:30]}' → '{fixed[:30]}'")
                            fixed_lines.append(fixed)
                            continue
            
            fixed_lines.append(line_text)
        
        return fixed_lines

    def _reconstruct_from_chars(self, chars):
        """Reconstruct text from character positions, adding spaces at large gaps."""
        if not chars:
            return ''
        
        chars.sort(key=lambda c: float(c.get('x0', 0)))
        
        # Calculate all gaps
        gaps = []
        for i in range(1, len(chars)):
            gap = float(chars[i]['x0']) - float(chars[i - 1].get('x1', float(chars[i - 1]['x0']) + 5))
            gaps.append(gap)
        
        if not gaps:
            return chars[0].get('text', '')
        
        # Find threshold: sort gaps, find natural break
        sorted_gaps = sorted(gaps)
        avg_gap = sum(gaps) / len(gaps)
        
        # Method 1: find biggest jump in sorted gaps
        best_threshold = avg_gap * 1.5
        max_jump = 0
        for i in range(1, len(sorted_gaps)):
            jump = sorted_gaps[i] - sorted_gaps[i - 1]
            if jump > max_jump:
                max_jump = jump
                best_threshold = (sorted_gaps[i - 1] + sorted_gaps[i]) / 2
        
        # Method 2: if no clear jump, use 1.8x median
        median_gap = sorted_gaps[len(sorted_gaps) // 2]
        if max_jump < median_gap * 0.5:
            best_threshold = median_gap * 1.8
        
        # Build text
        result = chars[0].get('text', '')
        for i, gap in enumerate(gaps):
            if gap > best_threshold:
                result += ' '
            result += chars[i + 1].get('text', '')
        
        return result.strip()

    def _calc_adaptive_tolerance(self, cropped_page):
        """Calculate optimal x_tolerance from actual character gaps."""
        try:
            chars = cropped_page.chars
            if not chars or len(chars) < 3:
                return 15  # default

            # Sort chars by line then x position
            chars.sort(key=lambda c: (round(float(c['top']) / 5) * 5, float(c['x0'])))

            # Collect gaps between consecutive chars on the same line
            gaps = []
            prev = chars[0]
            for c in chars[1:]:
                # Same line check
                if abs(float(c['top']) - float(prev['top'])) < 5:
                    gap = float(c['x0']) - float(prev['x1'])
                    if gap > 0:
                        gaps.append(gap)
                prev = c

            if not gaps:
                return 15

            # Sort gaps to find natural break point
            gaps.sort()

            # ★ Find the gap that separates char-spacing from word-spacing
            # Character gaps are small and frequent, word gaps are larger and less frequent
            # Use the median gap as baseline, tolerance = 2x median
            median_gap = gaps[len(gaps) // 2]

            # Also find a natural cluster break if possible
            # Look for the biggest jump between consecutive sorted gaps
            max_jump = 0
            best_threshold = median_gap * 2
            for i in range(1, len(gaps)):
                jump = gaps[i] - gaps[i - 1]
                if jump > max_jump and gaps[i] > median_gap:
                    max_jump = jump
                    # Threshold = midpoint between the two gap clusters
                    best_threshold = (gaps[i - 1] + gaps[i]) / 2

            # Tolerance should be above char-spacing but below word-spacing
            tolerance = max(best_threshold, median_gap * 2, 5)

            # Cap at reasonable range
            tolerance = min(tolerance, 50)
            tolerance = max(tolerance, 5)

            print(f"[TOLERANCE] {len(gaps)} gaps, median={median_gap:.1f}, threshold={best_threshold:.1f}, result={tolerance:.1f}")
            return tolerance

        except Exception as e:
            print(f"[TOLERANCE] Error: {e}, using default")
            return 15

    # ═══════════════════════════════════════
    # NATIVE PyMuPDF fallback
    # ═══════════════════════════════════════
    def _extract_native(self, pdf_path, page_num, bbox_pdf):
        doc = fitz.open(pdf_path)
        page = doc[page_num - 1]
        # ★ NO padding
        rect = fitz.Rect(
            bbox_pdf['x'],
            bbox_pdf['y'],
            bbox_pdf['x'] + bbox_pdf['width'],
            bbox_pdf['y'] + bbox_pdf['height'],
        )
        words = page.get_text("words", clip=rect)
        doc.close()
        if not words:
            return []

        words.sort(key=lambda w: ((w[1] + w[3]) / 2.0, w[0]))
        lines = []
        current = [words[0]]
        for w in words[1:]:
            avg_y = sum((ww[1] + ww[3]) / 2.0 for ww in current) / len(current)
            if abs((w[1] + w[3]) / 2.0 - avg_y) < 10:
                current.append(w)
            else:
                lines.append(current)
                current = [w]
        if current:
            lines.append(current)

        results = []
        for lw in lines:
            lw.sort(key=lambda w: w[0])
            text = ' '.join(w[4] for w in lw)
            text = self._clean_extracted_text(text)
            if not text or self._is_garbage_row(text):
                continue
            results.append({
                'text': text,
                'y': round((min_y + max_y) / 2, 2),
                'bbox': {
                    'x': round(min(w[0] for w in lw), 2),
                    'y': round(min(w[1] for w in lw), 2),
                    'width': round(max(w[2] for w in lw) - min(w[0] for w in lw), 2),
                    'height': round(max(w[3] for w in lw) - min(w[1] for w in lw), 2),
                }
            })
        return results

    # ═══════════════════════════════════════
    # SCANNED PDF — Tesseract OCR
    # ═══════════════════════════════════════
    def extract_scanned(self, pdf_path, page_num, bbox_pdf):
        results = self._extract_ocr(pdf_path, page_num, bbox_pdf)
        if results:
            print(f"[SCANNED] ✅ OCR: {len(results)} rows")
            return results
        return []

    def _extract_ocr(self, pdf_path, page_num, bbox_pdf):
        img, img_w, img_h, page_w, page_h = self._render_page(pdf_path, page_num)
        sx, sy = img_w / page_w, img_h / page_h
        pad = 12
        x1 = max(0, int(bbox_pdf['x'] * sx) - pad)
        y1 = max(0, int(bbox_pdf['y'] * sy) - pad)
        x2 = min(img_w, int((bbox_pdf['x'] + bbox_pdf['width']) * sx) + pad)
        y2 = min(img_h, int((bbox_pdf['y'] + bbox_pdf['height']) * sy) + pad)
        if x2 <= x1 or y2 <= y1:
            return []
        cropped = img[y1:y2, x1:x2]
        strategies = [
            ('raw_psm6', None, '--psm 6 --oem 3'),
            ('raw_psm4', None, '--psm 4 --oem 3'),
            ('gray', self._pre_light, '--psm 6 --oem 3'),
            ('thresh', self._pre_threshold, '--psm 6 --oem 3'),
            ('full', self._pre_full, '--psm 6 --oem 3'),
        ]
        for name, preproc, config in strategies:
            try:
                processed = preproc(cropped) if preproc else cropped
                tsv = pytesseract.image_to_data(processed, output_type=pytesseract.Output.DICT, config=config)
                words = self._extract_words(tsv)
                if words:
                    results = self._words_to_rows(words, x1, y1, page_w, page_h, img_w, img_h)
                    clean = [r for r in results if r['text'].strip() and not self._is_garbage_row(r['text'])]
                    if clean:
                        return clean
            except Exception as e:
                print(f"[OCR] '{name}' error: {e}")
        return []
    
    def _extract_ocr_rotated(self, pdf_path, page_num, original_bbox, rotation=0, display_bbox=None):
        """OCR that handles rotation. Returns bboxes in ORIGINAL PDF space."""
        from PIL import Image as PILImage
        import io

        doc = fitz.open(pdf_path)
        page = doc[page_num - 1]
        mat = fitz.Matrix(self.DPI_SCALE, self.DPI_SCALE)
        pix = page.get_pixmap(matrix=mat)
        img_bytes = pix.tobytes("png")
        page_w, page_h = page.rect.width, page.rect.height
        doc.close()

        pil_img = PILImage.open(io.BytesIO(img_bytes))

        # Rotate image so text is upright for Tesseract
        if rotation and rotation != 0:
            pil_img = pil_img.rotate(-rotation, expand=True)
            print(f"[OCR-ROT] Image rotated {rotation}°: {pil_img.size}")

        img = cv2.cvtColor(np.array(pil_img), cv2.COLOR_RGB2BGR)
        img_h, img_w = img.shape[:2]

        # Determine which bbox and scale to use for cropping
        if rotation and rotation != 0 and display_bbox:
            # Rotated page dimensions
            if rotation in (90, 270):
                rot_pw, rot_ph = page_h, page_w
            else:
                rot_pw, rot_ph = page_w, page_h
            sx = img_w / rot_pw
            sy = img_h / rot_ph
            use_bbox = display_bbox
        else:
            sx = img_w / page_w
            sy = img_h / page_h
            use_bbox = original_bbox
            rot_pw, rot_ph = page_w, page_h

        pad = 12
        x1 = max(0, int(use_bbox['x'] * sx) - pad)
        y1 = max(0, int(use_bbox['y'] * sy) - pad)
        x2 = min(img_w, int((use_bbox['x'] + use_bbox['width']) * sx) + pad)
        y2 = min(img_h, int((use_bbox['y'] + use_bbox['height']) * sy) + pad)

        print(f"[OCR-ROT] Crop: ({x1},{y1})-({x2},{y2}) from {img_w}x{img_h}")

        if x2 <= x1 or y2 <= y1:
            return []

        cropped = img[y1:y2, x1:x2]

        strategies = [
            ('raw_psm6', None, '--psm 6 --oem 3'),
            ('raw_psm4', None, '--psm 4 --oem 3'),
            ('gray', self._pre_light, '--psm 6 --oem 3'),
            ('thresh', self._pre_threshold, '--psm 6 --oem 3'),
            ('full', self._pre_full, '--psm 6 --oem 3'),
        ]

        for name, preproc, config in strategies:
            try:
                processed = preproc(cropped) if preproc else cropped
                tsv = pytesseract.image_to_data(processed, output_type=pytesseract.Output.DICT, config=config)
                words = self._extract_words(tsv)
                if not words:
                    continue

                words.sort(key=lambda w: (w['y'], w['x']))
                rows, cur = [], [words[0]]
                for w in words[1:]:
                    cy = sum(ww['y'] + ww['h'] / 2 for ww in cur) / len(cur)
                    if abs(w['y'] + w['h'] / 2 - cy) <= self.ROW_GAP_PX:
                        cur.append(w)
                    else:
                        rows.append(cur)
                        cur = [w]
                rows.append(cur)

                # Convert pixel coords → rotated PDF space
                inv_sx = rot_pw / img_w
                inv_sy = rot_ph / img_h

                results = []
                for rw in rows:
                    rw.sort(key=lambda w: w['x'])
                    text = ' '.join(w['text'] for w in rw).strip()
                    text = self._clean_extracted_text(text)
                    if not text or self._is_garbage_row(text):
                        continue

                    # Bbox in ROTATED display space
                    rot_x = (min(w['x'] for w in rw) + x1) * inv_sx
                    rot_y = (min(w['y'] for w in rw) + y1) * inv_sy
                    rot_x2 = (max(w['x'] + w['w'] for w in rw) + x1) * inv_sx
                    rot_y2 = (max(w['y'] + w['h'] for w in rw) + y1) * inv_sy

                    rotated_bbox = {
                        'x': rot_x, 'y': rot_y,
                        'width': rot_x2 - rot_x, 'height': rot_y2 - rot_y,
                    }

                    # ★ Convert from rotated space → ORIGINAL PDF space
                    # So api_ocr_region can apply _rotate_bbox uniformly
                    orig_bbox = self._unrotate_bbox(rotated_bbox, rotation, page_w, page_h)

                    results.append({
                        'text': text,
                        'bbox': {
                            'x': round(orig_bbox['x'], 2),
                            'y': round(orig_bbox['y'], 2),
                            'width': round(orig_bbox['width'], 2),
                            'height': round(orig_bbox['height'], 2),
                        }
                    })

                clean = [r for r in results if r['text'].strip()]
                if clean:
                    print(f"[OCR-ROT] ✅ '{name}' → {len(clean)} rows")
                    return clean
            except Exception as e:
                print(f"[OCR-ROT] '{name}' error: {e}")

        return []

    def _unrotate_bbox(self, bbox, rotation, page_w, page_h):
        """Convert bbox from rotated display space to original PDF space."""
        x, y, w, h = bbox['x'], bbox['y'], bbox['width'], bbox['height']
        if rotation == 0:
            return bbox
        elif rotation == 90:
            return {'x': y, 'y': page_h - x - w, 'width': h, 'height': w}
        elif rotation == 180:
            return {'x': page_w - x - w, 'y': page_h - y - h, 'width': w, 'height': h}
        elif rotation == 270:
            return {'x': page_w - y - h, 'y': x, 'width': h, 'height': w}
        return bbox

    # ═══════════════════════════════════════
    # DUAL COLUMN
    # ═══════════════════════════════════════
    def extract_dual_column(self, pdf_path, page_num, bbox_pdf):
        try:
            with pdfplumber.open(pdf_path) as pdf:
                page = pdf.pages[page_num - 1]
                x0 = max(0, bbox_pdf['x'] - 2)
                y0 = max(0, bbox_pdf['y'] - 2)
                x1 = min(float(page.width), bbox_pdf['x'] + bbox_pdf['width'] + 2)
                y1 = min(float(page.height), bbox_pdf['y'] + bbox_pdf['height'] + 2)
                cropped = page.crop((x0, y0, x1, y1))
                words = cropped.extract_words(keep_blank_chars=False, x_tolerance=3, y_tolerance=3)

            if not words or len(words) < 2:
                return self._dual_fallback(pdf_path, page_num, bbox_pdf)

            all_x = [float(w['x0']) + float(w['x1']) for w in words]
            sorted_x = sorted(set([x / 2 for x in all_x]))
            max_gap, split_x = 0, (x0 + x1) / 2
            for i in range(1, len(sorted_x)):
                gap = sorted_x[i] - sorted_x[i - 1]
                if gap > max_gap:
                    max_gap = gap
                    split_x = (sorted_x[i - 1] + sorted_x[i]) / 2

            left_w = [w for w in words if (float(w['x0']) + float(w['x1'])) / 2 < split_x]
            right_w = [w for w in words if (float(w['x0']) + float(w['x1'])) / 2 >= split_x]

            left_rows = self._plumber_words_to_rows(left_w, x0, y0)
            right_rows = self._plumber_words_to_rows(right_w, x0, y0)

            return {
                'columns': [
                    {'name': 'Left Column', 'rows': left_rows, 'count': len(left_rows)},
                    {'name': 'Right Column', 'rows': right_rows, 'count': len(right_rows)},
                ],
                'split_x': round(split_x + x0, 2),
            }
        except Exception as e:
            print(f"[DUAL] Error: {e}")
            return self._dual_fallback(pdf_path, page_num, bbox_pdf)

    def _plumber_words_to_rows(self, words, offset_x, offset_y):
        if not words:
            return []
        words.sort(key=lambda w: (float(w['top']), float(w['x0'])))
        rows = []
        current = [words[0]]
        for w in words[1:]:
            avg_y = sum(float(ww['top']) for ww in current) / len(current)
            if abs(float(w['top']) - avg_y) < 8:
                current.append(w)
            else:
                rows.append(self._finalize_plumber_row(current))
                current = [w]
        rows.append(self._finalize_plumber_row(current))
        return rows

    def _finalize_plumber_row(self, words):
        words.sort(key=lambda w: float(w['x0']))
        text = ' '.join(w['text'] for w in words).strip()
        text = self._clean_extracted_text(text)
        # ★ No offset needed — pdfplumber uses original page coords
        y_center = sum(float(w['top']) + float(w['bottom']) for w in words) / (2 * len(words))
        return {
            'text': text,
            'y': round(y_center, 2),
            'bbox': {
                'x': round(min(float(w['x0']) for w in words), 2),
                'y': round(min(float(w['top']) for w in words), 2),
                'width': round(max(float(w['x1']) for w in words) - min(float(w['x0']) for w in words), 2),
                'height': round(max(float(w['bottom']) for w in words) - min(float(w['top']) for w in words), 2),
            }
        }

    def _dual_fallback(self, pdf_path, page_num, bbox_pdf):
        results = self.extract_digital(pdf_path, page_num, bbox_pdf)
        if not results:
            return {'columns': [{'name': 'Left', 'rows': [], 'count': 0},
                                {'name': 'Right', 'rows': [], 'count': 0}], 'split_x': 0}
        mid_x = bbox_pdf['x'] + bbox_pdf['width'] / 2
        left = [r for r in results if r['bbox']['x'] + r['bbox']['width'] / 2 < mid_x]
        right = [r for r in results if r['bbox']['x'] + r['bbox']['width'] / 2 >= mid_x]
        for r in left:
            r['y'] = r['bbox']['y'] + r['bbox']['height'] / 2
        for r in right:
            r['y'] = r['bbox']['y'] + r['bbox']['height'] / 2
        return {
            'columns': [
                {'name': 'Left Column', 'rows': left, 'count': len(left)},
                {'name': 'Right Column', 'rows': right, 'count': len(right)},
            ],
            'split_x': round(mid_x, 2),
        }

    # ═══════════════════════════════════════
    # BACKWARD COMPATIBLE
    # ═══════════════════════════════════════
    # ═══════════════════════════════════════
    # MAIN METHOD — auto-detect, try all
    # ═══════════════════════════════════════
    def extract_region_with_positions(self, pdf_path, page_num, bbox_pdf, rotation=0, display_bbox=None):
        """Auto-detect: pdfplumber → PyMuPDF → Tesseract (rotation-aware)."""

        # Strategy 1: pdfplumber (uses original/unrotated PDF coords)
        try:
            results = self._extract_pdfplumber(pdf_path, page_num, bbox_pdf)
            if results and self._is_good_quality(results):
                print(f"[EXTRACT] ✅ pdfplumber: {len(results)} rows")
                return results
            elif results:
                print(f"[EXTRACT] pdfplumber: LOW QUALITY — skipping")
        except Exception as e:
            print(f"[EXTRACT] pdfplumber error: {e}")

        # Strategy 2: PyMuPDF native
        try:
            results = self._extract_native(pdf_path, page_num, bbox_pdf)
            if results and self._is_good_quality(results):
                print(f"[EXTRACT] ✅ PyMuPDF: {len(results)} rows")
                return results
            elif results:
                print(f"[EXTRACT] PyMuPDF: LOW QUALITY — skipping")
        except Exception as e:
            print(f"[EXTRACT] PyMuPDF error: {e}")

        # Strategy 3: Tesseract OCR (rotation-aware)
        try:
            # ★ For OCR: use display_bbox + rotation so image is rotated correctly
            results = self._extract_ocr_rotated(pdf_path, page_num, bbox_pdf, rotation, display_bbox)
            if results:
                print(f"[EXTRACT] ✅ Tesseract: {len(results)} rows")
                return results
        except Exception as e:
            print(f"[EXTRACT] Tesseract error: {e}")

        print(f"[EXTRACT] ⚠️ All methods returned 0")
        return []

    def _is_good_quality(self, results):
        """Check if extraction results are meaningful or garbage."""
        if not results:
            return False

        total = len(results)
        
        # Count rows with meaningful text (more than 2 chars)
        meaningful = 0
        for r in results:
            text = r['text'].strip()
            if len(text) > 2:
                meaningful += 1

        quality_ratio = meaningful / total

        # If less than 40% of rows have meaningful text → garbage
        if quality_ratio < 0.4:
            print(f"[QUALITY] ❌ Only {meaningful}/{total} rows meaningful ({quality_ratio:.0%})")
            return False

        # Check average text length
        avg_len = sum(len(r['text'].strip()) for r in results) / total
        if avg_len < 3:
            print(f"[QUALITY] ❌ Avg text length {avg_len:.1f} chars — too short")
            return False

        print(f"[QUALITY] ✓ {meaningful}/{total} meaningful, avg {avg_len:.1f} chars")
        return True

    # ═══════════════════════════════════════
    # TEXT CLEANUP
    # ═══════════════════════════════════════
    def _normalize_text(self, text):
        text = unicodedata.normalize('NFKC', text)
        for old, new in {'\u2018': "'", '\u2019': "'", '\u201C': '"', '\u201D': '"',
                         '\u2013': '-', '\u2014': '-', '\u00A0': ' ', '\u200B': '',
                         '\ufb01': 'fi', '\ufb02': 'fl'}.items():
            text = text.replace(old, new)
        return text

    def _clean_extracted_text(self, text):
        text = text.strip()
        if not text:
            return ''
        text = self._normalize_text(text)

        text = text.replace('¡', '').replace('¦', '').replace('§', '')
        text = text.replace('\xa1', '').replace('\xa6', '')  # same chars as bytes
        text = re.sub(r'[¡¦§¶·¤¥©®™]+', '', text)

        # ★ Strip leading garbage — but NOT "." before digits (like ".00")
        while len(text) > 1 and text[0] in '|}]{>~`^=+\\':
            text = text[1:].strip()

        # ★ Only strip leading "." if NOT followed by a digit
        while len(text) > 1 and text[0] == '.':
            if len(text) > 1 and text[1].isdigit():
                break  # Keep ".00", ".50" etc.
            text = text[1:].strip()

        # Strip trailing garbage
        while len(text) > 1 and text[-1] in '|{[<~`^=+\\':
            text = text[:-1].strip()

        # Remove pipes
        text = text.replace('|', '')

        # Unbalanced braces
        if '}' in text and '{' not in text:
            text = text.replace('}', '')
        if '{' in text and '}' not in text:
            text = text.replace('{', '')

        # Unbalanced leading )
        while text.startswith(')') and text.count(')') > text.count('('):
            text = text[1:].strip()

        # Fix parenthesis spacing
        text = re.sub(r'\(\s+', '(', text)
        text = re.sub(r'\s+\)', ')', text)

        # Collapse spaces
        text = re.sub(r'\s+', ' ', text)

        return text.strip()

    def _is_garbage_row(self, text):
        text = text.strip()
        if not text:
            return True
        if re.match(r'^[\|\-\_\~\=\+\*\#\s\\\/\<\>]+$', text):
            return True
        # ★ Count & and % as valid characters
        alnum = sum(1 for c in text if c.isalnum() or c in '()$%.,&')
        if len(text) > 2 and alnum < 2:
            return True
        return False

    # ═══════════════════════════════════════
    # OCR HELPERS
    # ═══════════════════════════════════════
    def _render_page(self, pdf_path, page_num):
        doc = fitz.open(pdf_path)
        page = doc[page_num - 1]
        mat = fitz.Matrix(self.DPI_SCALE, self.DPI_SCALE)
        pix = page.get_pixmap(matrix=mat)
        png = pix.tobytes("png")
        arr = np.frombuffer(png, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is None:
            from PIL import Image as PILImage
            from io import BytesIO
            pil = PILImage.open(BytesIO(png)).convert("RGB")
            img = cv2.cvtColor(np.array(pil), cv2.COLOR_RGB2BGR)
        pw, ph = page.rect.width, page.rect.height
        doc.close()
        h, w = img.shape[:2]
        return img, w, h, pw, ph

    def _is_garbage_word(self, text, w, h):
        text = text.strip()
        if not text:
            return True
        # ★ Allow & and % — they're valid in names and values
        if len(text) == 1 and text in '|_~`^=+*#\\':
            return True
        if h > 0 and w > 0:
            if w / h < 0.15 and h > 20:
                return True
            if w / h > 15 and w > 50:
                return True
        if re.match(r'^[\|\-\_\~\=\+\*\#\\\/\<\>]+$', text):
            return True
        if len(text) > 1 and len(set(text.replace(' ', ''))) == 1 and text[0] in '|-_~':
            return True
        if len(text) > 2:
            alnum = sum(1 for c in text if c.isalnum() or c in '()$%.,&')
            if alnum / len(text) < 0.3:
                return True
        return False

    def _extract_words(self, tsv):
        words = []
        for i in range(len(tsv['text'])):
            text = str(tsv['text'][i]).strip()
            conf = int(tsv['conf'][i])
            w, h = int(tsv['width'][i]), int(tsv['height'][i])
            if not text or conf < 0:
                continue
            min_conf = 10 if any(c.isdigit() for c in text) else self.CONF_THRESHOLD
            if conf >= min_conf and not self._is_garbage_word(text, w, h):
                words.append({'text': text, 'x': int(tsv['left'][i]),
                              'y': int(tsv['top'][i]), 'w': w, 'h': h, 'conf': conf})
        return words

    def _words_to_rows(self, words, cx1, cy1, pw, ph, iw, ih):
        words.sort(key=lambda w: (w['y'], w['x']))
        rows, cur = [], [words[0]]
        for w in words[1:]:
            cy = sum(ww['y'] + ww['h'] / 2 for ww in cur) / len(cur)
            if abs(w['y'] + w['h'] / 2 - cy) <= self.ROW_GAP_PX:
                cur.append(w)
            else:
                rows.append(cur)
                cur = [w]
        rows.append(cur)
        isx, isy = pw / iw, ph / ih
        results = []
        for rw in rows:
            rw.sort(key=lambda w: w['x'])
            text = ' '.join(w['text'] for w in rw).strip()
            text = self._clean_extracted_text(text)
            if not text:
                continue
            mnx = min(w['x'] for w in rw) + cx1
            mny = min(w['y'] for w in rw) + cy1
            mxx = max(w['x'] + w['w'] for w in rw) + cx1
            mxy = max(w['y'] + w['h'] for w in rw) + cy1
            results.append({'text': text, 'bbox': {
                'x': round(mnx * isx, 2), 'y': round(mny * isy, 2),
                'width': round((mxx - mnx) * isx, 2), 'height': round((mxy - mny) * isy, 2)}})
        return results

    def _pre_light(self, img):
        return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)

    def _pre_threshold(self, img):
        g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        _, b = cv2.threshold(g, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
        return b

    def _pre_full(self, img):
        g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
        cl = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(g)
        h, w = cl.shape
        bs = max(15, min(h, w) // 4)
        if bs % 2 == 0:
            bs += 1
        th = cv2.adaptiveThreshold(cl, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C,
                                    cv2.THRESH_BINARY, bs, 4)
        return cv2.fastNlMeansDenoising(th, None, h=10, templateWindowSize=7, searchWindowSize=21)

    def extract_region(self, pdf_path, page_num, bbox):
        return [r['text'] for r in self.extract_region_with_positions(pdf_path, page_num, bbox)]

    def get_page_count(self, pdf_path):
        doc = fitz.open(pdf_path)
        c = len(doc)
        doc.close()
        return c

    def get_page_dims(self, pdf_path, page_num):
        doc = fitz.open(pdf_path)
        p = doc[page_num - 1]
        w, h = p.rect.width, p.rect.height
        doc.close()
        return w, h