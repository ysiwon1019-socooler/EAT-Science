"""PDF에서 목차를 뽑아 data/toc.js 를 다시 만듭니다.

사용법 (저장소 맨 위 폴더에서):
    python3 tools/build_toc.py

필요한 것: pdftotext(poppler-utils), pypdf
- 스터디 자료(pdf/study.pdf): PDF 안에 목차 정보가 없어서, 2쪽 '차례'와 본문 제목 모양
  (예: '1부.', '1장.', '1.', '사례 1.')을 읽어 목차를 만듭니다.
- 나채움 플래너(pdf/planner.pdf): PDF에 들어 있는 목차(북마크)를 그대로 씁니다.
"""
import json
import os
import re
import subprocess
import sys

import pypdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STUDY = os.path.join(ROOT, 'pdf', 'study.pdf')
PLANNER = os.path.join(ROOT, 'pdf', 'planner.pdf')
OUT = os.path.join(ROOT, 'data', 'toc.js')


def page_texts(path, n):
    return [subprocess.run(['pdftotext', '-layout', '-f', str(p), '-l', str(p), path, '-'],
                           capture_output=True, text=True, check=True).stdout for p in range(1, n + 1)]


def norm(s):
    return re.sub(r'\s+', '', s)


def study_toc(path):
    n = len(pypdf.PdfReader(path).pages)
    pages = page_texts(path, n)

    # 1) 2쪽 '차례': 들여쓰기 된 줄('1장.' 등)은 바로 위 항목의 하위 항목
    top = []
    for line in pages[1].splitlines()[1:]:
        m = re.match(r'^(\s*)(\S.*?\S)\s{2,}(\d+)\s*$', line)
        if not m:
            continue
        item = {'title': m.group(2).strip(), 'page': int(m.group(3)), 'children': []}
        if len(m.group(1)) >= 2 and top:
            top[-1]['children'].append(item)
        else:
            top.append(item)
    toc = [{'title': '표지', 'page': 1, 'children': []}, {'title': '차례', 'page': 2, 'children': []}] + top

    # 2) 본문에서 소제목 찾기: 각 항목(장이 있으면 장)의 범위 안에서 1., 2., 3. … 순서대로 나오는 제목
    leaves = []
    for t in top:
        if t['children']:
            leaves.extend(t['children'])
        else:
            leaves.append(t)
    for i, leaf in enumerate(leaves):
        nxt = leaves[i + 1] if i + 1 < len(leaves) else None
        end_page = nxt['page'] if nxt else n
        started = False
        in_answers = False
        last = 0
        key = norm(leaf['title'])[:10]
        for p in range(leaf['page'], end_page + 1):
            for line in pages[p - 1].splitlines():
                if nxt and p == nxt['page'] and norm(line).startswith(norm(nxt['title'])[:10]):
                    break  # 다음 항목 제목에 도달
                if not started:
                    if norm(line).startswith(key):
                        started = True
                    continue
                s = line.rstrip()
                m = re.match(r'^(\d+)\. (\S.{0,40})$', s)
                if m and int(m.group(1)) == last + 1:
                    last += 1
                    leaf['children'].append({'title': s.strip(), 'page': p, 'anchor': True})
                    continue
                m = re.match(r'^(사례 \d+[.:]? ?\S.{0,45})$', s)
                if m and not re.search(r'\s{3,}', s):
                    prefix = '해설 · ' if in_answers else ''
                    leaf['children'].append({'title': prefix + s.strip(), 'page': p, 'anchor': True})
                    continue
                if re.match(r'^해설: ?\S.{0,30}$', s):
                    in_answers = True
                    leaf['children'].append({'title': s.strip(), 'page': p, 'anchor': True})
            else:
                continue
            break
    return n, toc, pages[0]


def planner_toc(path):
    r = pypdf.PdfReader(path)

    def walk(o):
        res = []
        for x in o:
            if isinstance(x, list):
                res[-1]['children'] = walk(x)
            else:
                res.append({'title': x.title, 'page': r.get_destination_page_number(x) + 1, 'children': []})
        return res
    return len(r.pages), walk(r.outline)


def main():
    sn, stoc, cover = study_toc(STUDY)
    cover_lines = [l.strip() for l in cover.splitlines() if l.strip()]
    subtitle = cover_lines[0] if cover_lines else '스터디 자료'
    title = next((l for l in cover_lines[1:4] if '식생활코칭' in l), '3과학으로 접근하는 학교 식생활코칭')
    pn, ptoc = planner_toc(PLANNER)
    books = [
        {'id': 'study', 'title': title, 'subtitle': subtitle, 'file': 'pdf/study.pdf', 'pages': sn, 'toc': stoc},
        {'id': 'planner', 'title': '나채움 플래너', 'subtitle': '유치원부터 성인까지', 'file': 'pdf/planner.pdf', 'pages': pn, 'toc': ptoc},
    ]
    with open(OUT, 'w', encoding='utf-8') as f:
        f.write('window.BOOKS = ' + json.dumps(books, ensure_ascii=False, indent=1) + ';\n')

    def show(items, d=0):
        for it in items:
            print('    ' * d + f"p.{it['page']:<4}{it['title']}")
            show(it.get('children', []), d + 1)
    for b in books[:1] if '--all' not in sys.argv else books:
        print(f"== {b['title']} ({b['subtitle']}, {b['pages']}쪽)")
        show(b['toc'])


if __name__ == '__main__':
    main()
