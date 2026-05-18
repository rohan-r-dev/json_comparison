"""
Comparison Engine — normalizes the JSON into page→rows structure,
compares each row/column with OCR output, and produces match metadata.
"""

import re
from difflib import SequenceMatcher


class ComparisonEngine:

    SIMILARITY_THRESHOLD = 0.82  # 82 % char-level similarity → "match"

    # ──────────────────────────────────────────
    # JSON normalisation (handles many formats)
    # ──────────────────────────────────────────
    def normalize_json(self, raw) -> list[dict]:
        """
        Accepts any of:
          • [ {col:val, ...}, ... ]                     → single page, rows=objects
          • { "pages": [ { "headers":[...], "rows":[[...], ...] }, ... ] }
          • { "col1": [...], "col2": [...] }            → columnar
          • { "data": <any of the above> }
        Returns:
          [ { page_num, headers, rows: [{columns, text}], row_count }, ... ]
        """
        if isinstance(raw, dict):
            if 'pages' in raw:
                return self._from_pages(raw['pages'])
            if 'data' in raw:
                return self.normalize_json(raw['data'])
            # Columnar dict  {"col1": [v,v,v], "col2": [v,v,v]}
            if all(isinstance(v, list) for v in raw.values()):
                return self._from_columnar(raw)
            # Single row object
            return self._from_list_of_objects([raw])

        if isinstance(raw, list):
            if len(raw) == 0:
                return [self._empty_page()]
            if isinstance(raw[0], dict):
                return self._from_list_of_objects(raw)
            if isinstance(raw[0], list):
                return self._from_list_of_lists(raw)

        return [self._empty_page()]

    # ── helpers ──

    @staticmethod
    def _empty_page(num=1):
        return {'page_num': num, 'headers': [], 'rows': [], 'row_count': 0}

    def _from_list_of_objects(self, items):
        if not items:
            return [self._empty_page()]
        headers = list(items[0].keys())
        rows = []
        for item in items:
            cols = [str(item.get(h, '')) for h in headers]
            rows.append({'columns': cols, 'text': ' '.join(cols)})
        return [{'page_num': 1, 'headers': headers, 'rows': rows, 'row_count': len(rows)}]

    def _from_list_of_lists(self, items):
        rows = []
        for item in items:
            cols = [str(v) for v in item]
            rows.append({'columns': cols, 'text': ' '.join(cols)})
        return [{'page_num': 1, 'headers': [], 'rows': rows, 'row_count': len(rows)}]

    def _from_columnar(self, data):
        headers = list(data.keys())
        length = max(len(v) for v in data.values())
        rows = []
        for i in range(length):
            cols = [str(data[h][i]) if i < len(data[h]) else '' for h in headers]
            rows.append({'columns': cols, 'text': ' '.join(cols)})
        return [{'page_num': 1, 'headers': headers, 'rows': rows, 'row_count': len(rows)}]

    def _from_pages(self, pages_list):
        result = []
        for idx, pg in enumerate(pages_list):
            headers = pg.get('headers', [])
            raw_rows = pg.get('rows', [])
            rows = []
            for r in raw_rows:
                if isinstance(r, dict):
                    cols = [str(r.get(h, '')) for h in headers]
                elif isinstance(r, list):
                    cols = [str(v) for v in r]
                else:
                    cols = [str(r)]
                rows.append({'columns': cols, 'text': ' '.join(cols)})
            result.append({
                'page_num': pg.get('page_num', idx + 1),
                'headers': headers,
                'rows': rows,
                'row_count': len(rows),
            })
        return result

    # ──────────────────────────────────────────
    # Comparison
    # ──────────────────────────────────────────
    def compare(self, pdf_pages: list, json_pages: list) -> list[dict]:
        n = max(len(pdf_pages), len(json_pages))
        result = []

        for i in range(n):
            pp = pdf_pages[i] if i < len(pdf_pages) else None
            jp = json_pages[i] if i < len(json_pages) else None

            pdf_rows = pp['rows'] if pp else []
            json_rows = jp['rows'] if jp else []
            headers = jp.get('headers', []) if jp else []

            max_r = max(len(pdf_rows), len(json_rows))

            page_result = {
                'page_num': i + 1,
                'pdf_row_count': len(pdf_rows),
                'json_row_count': len(json_rows),
                'headers': headers,
                'rows': [],
                'match_count': 0,
                'mismatch_count': 0,
            }

            for ri in range(max_r):
                pr = pdf_rows[ri] if ri < len(pdf_rows) else None
                jr = json_rows[ri] if ri < len(json_rows) else None

                row_match, col_matches, col_details = self._compare_row(pr, jr)

                page_result['rows'].append({
                    'row_index': ri,
                    'pdf_columns': pr['columns'] if pr else [],
                    'pdf_text': pr['text'] if pr else '',
                    'json_columns': jr['columns'] if jr else [],
                    'json_text': jr['text'] if jr else '',
                    'is_match': row_match,
                    'column_matches': col_matches,
                    'column_details': col_details,
                    'bbox': pr.get('bbox') if pr else None,
                })

                if row_match:
                    page_result['match_count'] += 1
                else:
                    page_result['mismatch_count'] += 1

            result.append(page_result)

        return result

    def _compare_row(self, pdf_row, json_row):
        if pdf_row is None or json_row is None:
            return False, [], []

        pc = pdf_row.get('columns', [])
        jc = json_row.get('columns', [])
        n = max(len(pc), len(jc))

        if n == 0:
            return True, [], []

        matches = []
        details = []
        all_match = True

        for ci in range(n):
            pv = pc[ci].strip() if ci < len(pc) else ''
            jv = jc[ci].strip() if ci < len(jc) else ''
            m, sim = self._fuzzy(pv, jv)
            matches.append(m)
            details.append({'pdf': pv, 'json': jv, 'match': m, 'similarity': round(sim, 3)})
            if not m:
                all_match = False

        return all_match, matches, details

    def _fuzzy(self, a: str, b: str):
        if a == b:
            return True, 1.0
        a_n = self._norm(a)
        b_n = self._norm(b)
        if a_n == b_n:
            return True, 1.0
        sim = SequenceMatcher(None, a_n, b_n).ratio()
        return sim >= self.SIMILARITY_THRESHOLD, sim

    @staticmethod
    def _norm(s):
        s = s.lower().strip()
        s = re.sub(r'\s+', ' ', s)
        s = re.sub(r'[^\w\s]', '', s)
        return s

    # ──────────────────────────────────────────
    # Summary builder
    # ──────────────────────────────────────────
    def build_summary(self, comparison: list) -> dict:
        total_match = 0
        total_mismatch = 0
        pages = []

        for pg in comparison:
            pages.append({
                'page_num': pg['page_num'],
                'pdf_row_count': pg['pdf_row_count'],
                'json_row_count': pg['json_row_count'],
                'match_count': pg['match_count'],
                'mismatch_count': pg['mismatch_count'],
            })
            total_match += pg['match_count']
            total_mismatch += pg['mismatch_count']

        return {
            'total_pages': len(comparison),
            'total_matches': total_match,
            'total_mismatches': total_mismatch,
            'pages': pages,
        }