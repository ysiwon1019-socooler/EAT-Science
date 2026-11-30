import * as pdfjsLib from '../vendor/pdfjs/pdf.min.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
const PDF_OPTS = {
  cMapUrl: new URL('../vendor/pdfjs/cmaps/', import.meta.url).href,
  cMapPacked: true,
  standardFontDataUrl: new URL('../vendor/pdfjs/standard_fonts/', import.meta.url).href,
};

/* =========================================================
 *  상수
 * ========================================================= */
const PASTELS = [
  { id: 'pink',     name: '벚꽃',   hex: '#FFD9E3' },
  { id: 'peach',    name: '복숭아', hex: '#FFE3C8' },
  { id: 'lemon',    name: '레몬',   hex: '#FFF4BD' },
  { id: 'mint',     name: '민트',   hex: '#D5F3E2' },
  { id: 'sky',      name: '하늘',   hex: '#D7EAFF' },
  { id: 'lavender', name: '라벤더', hex: '#E6DDFF' },
];
const HL = { pink: '#FF9EBB', peach: '#FFC285', lemon: '#FFE55C', mint: '#94E3B8', sky: '#9CCBFF', lavender: '#C6B0FF' };
const RIBBON = { pink: '#F4A3B8', peach: '#F6BE8A', lemon: '#EED45E', mint: '#8DD3AE', sky: '#8FBFF0', lavender: '#B7A3F0' };
const TEXT_COLORS = [
  { name: '기본(진회색)', hex: '#33302b' }, { name: '빨강', hex: '#d9433b' }, { name: '주황', hex: '#e8730c' },
  { name: '초록', hex: '#2f8f4e' }, { name: '파랑', hex: '#1f6fc9' }, { name: '보라', hex: '#7046d6' }, { name: '회색', hex: '#8a847a' },
];
const FONT_SIZES = [12, 14, 16, 18, 20, 24, 28, 32];
const STORE_KEY = 'eatscience.study.v1';
const pastel = (id) => (PASTELS.find((p) => p.id === id) || PASTELS[2]).hex;

/* =========================================================
 *  저장소 (localStorage)
 * ========================================================= */
const store = {
  data: { bookmarks: [], memos: [], highlights: [], last: null, zoom: 1, collapsed: {} },
  load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) Object.assign(this.data, JSON.parse(raw));
    } catch (e) { console.warn('저장 데이터 읽기 실패', e); }
  },
  save() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(this.data)); }
    catch (e) { toast('⚠ 저장 공간이 부족해 저장하지 못했어요. 백업 후 오래된 메모를 정리해 주세요.'); }
  },
};
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const nowISO = () => new Date().toISOString();
function fmt(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const day = '일월화수목금토'[d.getDay()];
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}.${p(d.getMonth() + 1)}.${p(d.getDate())}(${day}) ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* =========================================================
 *  목차 모델
 * ========================================================= */
const BOOKS = window.BOOKS;
const nodes = [];           // 평탄화한 모든 목차 항목
const bookById = {};
for (const book of BOOKS) {
  bookById[book.id] = book;
  book.flat = [];
  const walk = (list, depth, parent) => {
    for (const n of list) {
      const node = { id: `${book.id}:${book.flat.length}`, book: book.id, title: n.title, page: n.page, depth, anchor: !!n.anchor, parent, children: [] };
      book.flat.push(node); nodes.push(node);
      if (parent) parent.children.push(node);
      walk(n.children || [], depth + 1, node);
    }
  };
  walk(book.toc, 0, null);
  // 각 항목의 끝 페이지 = 같은 깊이 이하인 다음 항목의 시작 페이지 - 1
  book.flat.forEach((n, i) => {
    let end = book.pages;
    for (let j = i + 1; j < book.flat.length; j++) {
      if (book.flat[j].depth <= n.depth) { end = Math.max(n.page, book.flat[j].page - 1); break; }
    }
    n.end = end;
  });
  // 다음 단원과 같은 쪽에서 끝나는 경우: 자기 소제목이 있는 쪽까지는 포함
  for (const n of [...book.flat].reverse()) {
    for (const c of n.children) n.end = Math.max(n.end, c.end, c.page);
  }
}
const nodeById = Object.fromEntries(nodes.map((n) => [n.id, n]));
/** 화면에 펼칠 단원(anchor 항목이면 상위 단원) */
const viewNodeOf = (n) => (n.anchor && n.parent ? n.parent : n);
/** 페이지가 속한 가장 깊은 '단원'(anchor 제외) */
function sectionOf(bookId, page) {
  let best = null;
  for (const n of bookById[bookId].flat) {
    if (n.anchor) continue;
    if (page >= n.page && page <= n.end && (!best || n.depth >= best.depth)) best = n;
  }
  return best || bookById[bookId].flat[0];
}
/** 메모·책갈피 목록에 보여 줄 제목: 단원 첫 페이지면 단원 이름, 아니면 그 페이지까지 시작한 마지막 소제목 */
function labelOf(bookId, page) {
  const sec = sectionOf(bookId, page);
  if (sec.page === page) return sec.title;
  let best = null;
  for (const n of bookById[bookId].flat) {
    if (n.parent === sec && n.page <= page) best = n;
  }
  return best ? `${sec.title.split(/[:.]/)[0]} · ${best.title}` : sec.title;
}

/* =========================================================
 *  PDF 로딩 · 렌더링
 * ========================================================= */
const docs = {};
function getDoc(bookId) {
  if (!docs[bookId]) {
    docs[bookId] = pdfjsLib.getDocument({ url: bookById[bookId].file, ...PDF_OPTS }).promise;
  }
  return docs[bookId];
}

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const el = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'style') e.style.cssText = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};

const viewer = $('#viewer');
const pagesEl = $('#pages');
let current = null;          // { node, bookId }
let pageAspect = 1.4;
let io = null;
let renderToken = 0;

function baseWidth() {
  const w = viewer.clientWidth - (window.innerWidth < 860 ? 16 : 48);
  return Math.min(w, 860);
}
function zoom() { return store.data.zoom || 1; }
function pageWidth() { return Math.round(baseWidth() * zoom()); }

async function openNode(node, { scrollPage = null, flash = false } = {}) {
  const vnode = viewNodeOf(node);
  const target = scrollPage ?? node.page;
  const sameView = current && current.node === vnode;
  current = { node: vnode, bookId: vnode.book, activeId: node.id };
  store.data.last = { node: node.id, page: target };
  store.save();
  closeSidebarMobile();
  highlightToc();
  renderCrumbs();

  if (!sameView) await renderSection();
  scrollToPage(target, flash || node.anchor);
}

async function renderSection() {
  const token = ++renderToken;
  const { node, bookId } = current;
  $('#welcome').classList.add('hidden');
  pagesEl.innerHTML = '';
  if (io) io.disconnect();
  const doc = await getDoc(bookId);
  if (token !== renderToken) return;
  const first = await doc.getPage(node.page);
  const vp = first.getViewport({ scale: 1 });
  pageAspect = vp.height / vp.width;

  io = new IntersectionObserver((entries) => {
    for (const en of entries) if (en.isIntersecting) drawPage(en.target);
  }, { root: viewer, rootMargin: '800px 0px' });

  for (let p = node.page; p <= node.end; p++) {
    const wrap = buildPageWrap(bookId, p);
    pagesEl.append(wrap);
    renderPageMemos(bookId, p);
    io.observe($('.page', wrap));
  }
  sizePages();
  updatePrevNext();
}

function buildPageWrap(bookId, p) {
  const wrap = el('div', { class: 'page-wrap', 'data-page': p, id: `pg-${p}` });
  const head = el('div', { class: 'page-head' },
    el('span', { class: 'pno' }, `p. ${p}`),
    el('button', { class: 'btn bm-btn', onclick: (e) => toggleBookmark(bookId, p, e.currentTarget) }),
    el('button', { class: 'btn', onclick: () => addMemo(bookId, p) }, '📝 메모 추가'),
  );
  const page = el('div', { class: 'page', 'data-book': bookId, 'data-page': p }, el('div', { class: 'loading' }, '불러오는 중…'));
  const memos = el('div', { class: 'page-memos' });
  wrap.append(head, page, memos);
  refreshPageDecor(wrap);
  return wrap;
}

function sizePages() {
  const w = pageWidth();
  for (const wrap of $$('.page-wrap', pagesEl)) {
    wrap.style.width = w + 'px';
    const page = $('.page', wrap);
    page.style.height = Math.round(w * pageAspect) + 'px';
  }
  $('#zoomLabel').textContent = Math.round(zoom() * 100) + '%';
}

async function drawPage(pageEl) {
  const w = pageWidth();
  if (pageEl.dataset.renderedWidth == w || pageEl.dataset.busy) return;
  pageEl.dataset.busy = '1';
  const bookId = pageEl.dataset.book;
  const p = +pageEl.dataset.page;
  try {
    const doc = await getDoc(bookId);
    const page = await doc.getPage(p);
    const unscaled = page.getViewport({ scale: 1 });
    const scale = w / unscaled.width;
    const viewport = page.getViewport({ scale });
    const ratio = Math.min(window.devicePixelRatio || 1, 2.5);
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = viewport.width + 'px';
    canvas.style.height = viewport.height + 'px';
    pageEl.style.height = viewport.height + 'px';
    await page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;

    const textDiv = el('div', { class: 'textLayer' });
    textDiv.style.setProperty('--scale-factor', scale);
    const tl = new pdfjsLib.TextLayer({ textContentSource: page.streamTextContent(), container: textDiv, viewport });
    await tl.render();
    // 일부 PDF(플래너)에 들어 있는, 화면 글자와 맞지 않게 늘어난 숨은 글자는 선택·형광펜에서 제외
    for (const sp of textDiv.querySelectorAll('span')) {
      const m = /scaleX\(([\d.e-]+)\)/.exec(sp.style.transform);
      if (m && (+m[1] < 0.35 || +m[1] > 3)) sp.remove();
    }
    textDiv.append(el('div', { class: 'endOfContent' }));

    [...pageEl.children].forEach((c) => c.remove());
    pageEl.append(canvas, textDiv);
    pageEl.dataset.renderedWidth = w;
    const wrapEl = pageEl.closest('.page-wrap');
    if (wrapEl) refreshPageDecor(wrapEl);
  } catch (e) {
    console.error(e);
    pageEl.innerHTML = '<div class="loading">페이지를 불러오지 못했어요. (웹 서버로 열었는지 확인해 주세요)</div>';
  } finally {
    delete pageEl.dataset.busy;
    // 렌더링 도중 확대·축소된 경우 다시 그림
    if (pageEl.dataset.renderedWidth && pageEl.dataset.renderedWidth != pageWidth() && isNearViewport(pageEl)) drawPage(pageEl);
  }
}
function isNearViewport(e) {
  const r = e.getBoundingClientRect(), v = viewer.getBoundingClientRect();
  return r.bottom > v.top - 800 && r.top < v.bottom + 800;
}

function scrollToPage(p, flash, y = null) {
  const wrap = $(`#pg-${p}`, pagesEl);
  if (!wrap) return;
  if (y == null) viewer.scrollTop = wrap.offsetTop - 12;
  else {
    const page = $('.page', wrap);
    viewer.scrollTop = page.offsetTop + y * page.offsetHeight - viewer.clientHeight * 0.3;
  }
  if (flash) { wrap.classList.remove('flash'); void wrap.offsetWidth; wrap.classList.add('flash'); }
  updatePageIndicator();
}

function visiblePage() {
  const wraps = $$('.page-wrap', pagesEl);
  if (!wraps.length) return null;
  const mark = viewer.scrollTop + viewer.clientHeight * 0.3;
  let cur = wraps[0];
  for (const w of wraps) { if (w.offsetTop <= mark) cur = w; else break; }
  return +cur.dataset.page;
}
function updatePageIndicator() {
  const p = visiblePage();
  if (!p || !current) { $('#pageInd').textContent = ''; return; }
  $('#pageInd').textContent = `p. ${p} / ${bookById[current.bookId].pages}`;
}
let saveScrollTimer;
viewer.addEventListener('scroll', () => {
  updatePageIndicator();
  clearTimeout(saveScrollTimer);
  saveScrollTimer = setTimeout(() => {
    const p = visiblePage();
    if (p && store.data.last) { store.data.last.page = p; store.save(); }
  }, 400);
});

function setZoom(z) {
  const keep = visiblePage();
  store.data.zoom = Math.min(2.5, Math.max(0.5, Math.round(z * 10) / 10));
  store.save();
  sizePages();
  $$('.page', pagesEl).forEach((pg) => { if (isNearViewport(pg)) drawPage(pg); });
  if (keep) scrollToPage(keep, false);
}
$('#btnZoomIn').onclick = () => setZoom(zoom() + 0.1);
$('#btnZoomOut').onclick = () => setZoom(zoom() - 0.1);
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (current) setZoom(zoom()); }, 200);
});

/* 단원 이동 */
function sectionsOf(bookId) {
  return bookById[bookId].flat.filter((n) => !n.anchor);
}
function updatePrevNext() {
  const list = current ? sectionsOf(current.bookId) : [];
  const i = current ? list.indexOf(current.node) : -1;
  $('#btnPrev').disabled = i <= 0;
  $('#btnNext').disabled = i < 0 || i >= list.length - 1;
}
$('#btnPrev').onclick = () => { const l = sectionsOf(current.bookId); const i = l.indexOf(current.node); if (i > 0) openNode(l[i - 1]); };
$('#btnNext').onclick = () => { const l = sectionsOf(current.bookId); const i = l.indexOf(current.node); if (i < l.length - 1) openNode(l[i + 1]); };

function renderCrumbs() {
  const b = bookById[current.bookId];
  const chain = [];
  for (let n = nodeById[current.activeId]; n; n = n.parent) chain.unshift(n.title);
  $('#crumbs').innerHTML = '';
  $('#crumbs').append(el('span', { class: 'b' }, b.title + ' › '), chain.join(' › '));
  $('#crumbs').title = b.title + ' › ' + chain.join(' › ');
}

/* =========================================================
 *  사이드바: 목차
 * ========================================================= */
function renderToc() {
  const tree = $('#tocTree');
  tree.innerHTML = '';
  for (const book of BOOKS) {
    const box = el('div', { class: 'book' + (store.data.collapsed[book.id] ? ' collapsed' : ''), 'data-book': book.id });
    const head = el('button', { class: 'book-head', onclick: () => {
      box.classList.toggle('collapsed');
      store.data.collapsed[book.id] = box.classList.contains('collapsed');
      store.save();
    } },
      el('span', { class: 'chev' }, '▾'),
      el('span', {}, el('div', { class: 't' }, book.title), el('div', { class: 's' }, `${book.subtitle} · ${book.pages}쪽`)),
    );
    const body = el('div', { class: 'book-body' });
    for (const n of book.flat) {
      body.append(el('button', { class: `node d${Math.min(n.depth, 2)}` + (n.depth > 0 && !n.anchor && n.children.length ? ' kids' : ''), 'data-id': n.id, title: n.title, onclick: () => openNode(n) },
        el('span', {}, n.title), el('span', { class: 'dots' }), el('span', { class: 'pg' }, 'p.' + n.page)));
    }
    box.append(head, body);
    tree.append(box);
  }
  refreshTocDots();
  highlightToc();
}
function highlightToc() {
  $$('.node').forEach((b) => b.classList.toggle('active', !!current && b.dataset.id === current.activeId));
  const act = $('.node.active');
  if (act) {
    act.closest('.book')?.classList.remove('collapsed');
    const panel = $('#panel-toc');
    const r = act.getBoundingClientRect(), pr = panel.getBoundingClientRect();
    if (r.top < pr.top || r.bottom > pr.bottom) act.scrollIntoView({ block: 'center' });
  }
}
/** 목차 항목 옆에 그 단원의 책갈피 색 점 표시 */
function refreshTocDots() {
  for (const btn of $$('.node')) {
    const n = nodeById[btn.dataset.id];
    const dots = $('.dots', btn);
    dots.innerHTML = '';
    if (n.anchor) continue;
    const own = store.data.bookmarks.filter((b) => b.book === n.book && sectionOf(b.book, b.page) === n);
    own.slice(0, 4).forEach((b) => dots.append(el('i', { style: `background:${RIBBON[b.color]}` })));
  }
}
$('#tocFilter').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  for (const btn of $$('.node')) {
    const n = nodeById[btn.dataset.id];
    const hit = !q || n.title.toLowerCase().includes(q) || (n.parent && n.parent.title.toLowerCase().includes(q));
    btn.classList.toggle('hidden', !hit);
  }
  if (q) $$('.book').forEach((b) => b.classList.remove('collapsed'));
});

/* =========================================================
 *  탭
 * ========================================================= */
$$('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));
function switchTab(name) {
  $$('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  $$('.panel').forEach((x) => x.classList.toggle('active', x.id === 'panel-' + name));
}

/* =========================================================
 *  팝오버 / 토스트
 * ========================================================= */
const pop = $('#popover');
function openPopover(anchor, content) {
  pop.innerHTML = '';
  pop.append(content);
  pop.hidden = false;
  const r = anchor.getBoundingClientRect ? anchor.getBoundingClientRect() : anchor;
  const pw = pop.offsetWidth, ph = pop.offsetHeight;
  let left = Math.min(window.innerWidth - pw - 10, Math.max(10, r.left + r.width / 2 - pw / 2));
  let top = r.bottom + 8;
  if (top + ph > window.innerHeight - 10) top = Math.max(10, r.top - ph - 8);
  pop.style.left = left + 'px';
  pop.style.top = top + 'px';
  setTimeout(() => $('input[type=text]', pop)?.focus(), 0);
}
function closePopover() { pop.hidden = true; pop.innerHTML = ''; }
document.addEventListener('mousedown', (e) => {
  if (!pop.hidden && !pop.contains(e.target) && !e.target.closest('.bm-btn, .ribbon, .flag, .pin, #selbar')) closePopover();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closePopover(); if (!selbar.hidden) clearSel(); } });
viewer.addEventListener('scroll', () => { if (!pop.hidden) closePopover(); });

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2200);
}

function swatchRow(selected, onPick, small = false) {
  const row = el('div', { class: 'swatches' });
  for (const c of PASTELS) {
    row.append(el('button', {
      class: 'swatch' + (small ? ' sm' : '') + (c.id === selected ? ' sel' : ''),
      title: c.name, 'aria-label': c.name, type: 'button',
      style: `background:${c.hex}`,
      onmousedown: (e) => e.preventDefault(),
      onclick: (e) => { e.stopPropagation(); $$('.swatch', row).forEach((s) => s.classList.remove('sel')); e.currentTarget.classList.add('sel'); onPick(c.id); },
    }));
  }
  return row;
}

/* =========================================================
 *  책갈피
 * ========================================================= */
/** 페이지 전체 책갈피(y 없음) */
const findBookmark = (bookId, p) => store.data.bookmarks.find((b) => b.book === bookId && b.page === p && b.y == null);
let lastBmColor = 'pink';

function toggleBookmark(bookId, p, anchor) {
  let bm = findBookmark(bookId, p);
  if (!bm) {
    bm = { id: uid(), book: bookId, page: p, title: labelOf(bookId, p), color: lastBmColor, createdAt: nowISO(), updatedAt: nowISO() };
    store.data.bookmarks.push(bm);
    store.save();
    toast(`🔖 p.${p} 책갈피 저장 · ${fmt(bm.createdAt)}`);
    refreshAll();
  }
  editBookmark(bm, anchor || $(`#pg-${p} .bm-btn`));
}

/** 드래그한 문장 자리에 책갈피 */
function addBookmarkAt(cap) {
  const bm = {
    id: uid(), book: cap.book, page: cap.page, y: cap.y, rects: cap.rects, quote: cap.text,
    title: cap.text.length > 40 ? cap.text.slice(0, 40) + '…' : cap.text,
    color: lastBmColor, createdAt: nowISO(), updatedAt: nowISO(),
  };
  store.data.bookmarks.push(bm);
  store.save();
  toast(`🔖 p.${cap.page} 문장 책갈피 저장 · ${fmt(bm.createdAt)}`);
  refreshAll();
  const flag = $(`.flag[data-id="${bm.id}"]`);
  editBookmark(bm, flag || cap.box);
}

function editBookmark(bm, anchor) {
  const input = el('input', { type: 'text', value: bm.title, placeholder: '책갈피 이름' });
  const meta = el('div', { class: 'meta' });
  const paintMeta = () => {
    meta.innerHTML = '';
    meta.append(`${bookById[bm.book].title} · p.${bm.page}${bm.y != null ? ' (문장 위치)' : ''}`, el('br'), `처음 저장: ${fmt(bm.createdAt)}`, el('br'), `마지막 저장: ${fmt(bm.updatedAt)}`);
  };
  paintMeta();
  const saveTitle = () => {
    const v = input.value.trim() || labelOf(bm.book, bm.page);
    if (v !== bm.title) { bm.title = v; bm.updatedAt = nowISO(); store.save(); paintMeta(); refreshAll(); }
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { saveTitle(); closePopover(); toast('🔖 책갈피 저장됨'); } });
  input.addEventListener('change', saveTitle);
  const box = el('div', {},
    el('h4', {}, '🔖 책갈피'),
    bm.quote ? el('div', { class: 'quote' }, bm.quote) : null,
    el('div', { class: 'row' }, input),
    el('div', { class: 'row' }, el('span', { style: 'font-size:12px;color:#7b746a' }, '색상'),
      swatchRow(bm.color, (c) => { bm.color = c; lastBmColor = c; bm.updatedAt = nowISO(); store.save(); paintMeta(); refreshAll(); })),
    meta,
    el('div', { class: 'foot' },
      el('button', { class: 'btn danger', onclick: () => { removeBookmark(bm.id); closePopover(); } }, '🗑 삭제'),
      el('button', { class: 'btn primary', onclick: () => { saveTitle(); closePopover(); toast('🔖 책갈피 저장됨'); } }, '저장'),
    ),
  );
  if (anchor && (anchor.isConnected || !anchor.nodeType)) openPopover(anchor, box);
}

function removeBookmark(id) {
  store.data.bookmarks = store.data.bookmarks.filter((b) => b.id !== id);
  store.save();
  toast('책갈피를 삭제했어요');
  refreshAll();
}

/* =========================================================
 *  메모
 * ========================================================= */
let lastMemoColor = 'lemon';
let openEditorId = null;

function selectedQuote(bookId, p) {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return '';
  const pageEl = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('.page');
  if (!pageEl || pageEl.dataset.book !== bookId || +pageEl.dataset.page !== p) return '';
  return sel.toString().replace(/\s+/g, ' ').trim().slice(0, 600);
}

function addMemo(bookId, p, cap) {
  if (cap === undefined) cap = (captureSelection() || []).find((c) => c.book === bookId && c.page === p) || null;
  const quote = cap ? cap.text : selectedQuote(bookId, p);
  const memo = { id: uid(), book: bookId, page: p, color: lastMemoColor, html: '', createdAt: null, updatedAt: null, draft: true };
  if (cap) { memo.y = cap.y; memo.rects = cap.rects; memo.quote = cap.text; }
  if (quote) memo.html = `<blockquote>${escapeHtml(quote)}</blockquote><p><br></p>`;
  hideSelbar();
  window.getSelection()?.removeAllRanges();
  store.data.memos.push(memo);
  openEditorId = memo.id;
  renderPageMemos(bookId, p);
  const card = $(`.memo[data-id="${memo.id}"]`);
  if (card) { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
}

function renderPageMemos(bookId, p) {
  const wrap = $(`#pg-${p}`, pagesEl);
  if (!wrap || !current || current.bookId !== bookId) return;
  const box = $('.page-memos', wrap);
  box.innerHTML = '';
  const list = store.data.memos.filter((m) => m.book === bookId && m.page === p)
    .sort((a, b) => (a.createdAt || '9').localeCompare(b.createdAt || '9'));
  for (const m of list) {
    const card = m.id === openEditorId ? memoEditor(m) : memoCard(m);
    box.append(card);
    card.focusEditor?.();
  }
}

function memoCard(m) {
  const card = el('div', { class: 'memo', 'data-id': m.id, style: `background:${pastel(m.color)}` });
  const when = el('span', { class: 'when' },
    `📝 작성 ${fmt(m.createdAt)}` + (m.updatedAt && m.updatedAt !== m.createdAt ? `  ·  수정 ${fmt(m.updatedAt)}` : ''));
  const head = el('div', { class: 'memo-head' },
    when,
    swatchRow(m.color, (c) => {
      m.color = c; lastMemoColor = c; m.updatedAt = nowISO(); store.save();
      card.style.background = pastel(c); refreshLists();
      const w = $(`#pg-${m.page}`, pagesEl); if (w) refreshPageDecor(w);
      when.textContent = `📝 작성 ${fmt(m.createdAt)}  ·  수정 ${fmt(m.updatedAt)}`;
    }, true),
    el('button', { class: 'mini', onclick: () => { openEditorId = m.id; renderPageMemos(m.book, m.page); } }, '✏️ 편집'),
    el('button', { class: 'mini', onclick: () => { if (confirm('이 메모를 삭제할까요?')) removeMemo(m.id); } }, '🗑'),
  );
  const body = el('div', { class: 'memo-body' });
  body.innerHTML = sanitize(m.html);
  card.append(head, body);
  return card;
}

function memoEditor(m) {
  const card = el('div', { class: 'memo editing', 'data-id': m.id, style: `background:${pastel(m.color)}` });
  const editor = el('div', { class: 'editor', contenteditable: 'true', 'data-ph': '여기에 메모를 적어 보세요…' });
  editor.innerHTML = sanitize(m.html);
  let savedRange = null;
  const keepRange = () => {
    const s = window.getSelection();
    if (s.rangeCount && editor.contains(s.getRangeAt(0).commonAncestorContainer)) savedRange = s.getRangeAt(0).cloneRange();
  };
  const restore = () => {
    editor.focus();
    if (savedRange) { const s = window.getSelection(); s.removeAllRanges(); s.addRange(savedRange); }
  };
  document.addEventListener('selectionchange', keepRange);
  const cleanup = () => document.removeEventListener('selectionchange', keepRange);

  const cmd = (c, v = null) => { restore(); document.execCommand('styleWithCSS', false, true); document.execCommand(c, false, v); keepRange(); syncState(); };
  const tb = (label, title, c, style = '') => el('button', { class: 'tb', type: 'button', title, 'data-cmd': c, style, onmousedown: (e) => e.preventDefault(), onclick: () => cmd(c) }, label);

  const sizeSel = el('select', { title: '글자 크기' },
    el('option', { value: '' }, '크기'),
    ...FONT_SIZES.map((s) => el('option', { value: s }, s + 'px')));
  sizeSel.addEventListener('change', () => { if (sizeSel.value) applyFontSize(+sizeSel.value); sizeSel.value = ''; });

  function applyFontSize(px) {
    restore();
    const s = window.getSelection();
    if (!s.rangeCount) return;
    const range = s.getRangeAt(0);
    if (range.collapsed) {
      // 커서만 있을 때: 이후 입력될 글자에 크기 적용
      const span = el('span', { style: `font-size:${px}px` }, '​');
      range.insertNode(span);
      const r = document.createRange();
      r.setStart(span.firstChild, 1); r.collapse(true);
      s.removeAllRanges(); s.addRange(r);
    } else {
      document.execCommand('styleWithCSS', false, false);
      document.execCommand('fontSize', false, '7');
      for (const f of $$('font[size="7"]', editor)) {
        const span = el('span', { style: `font-size:${px}px` });
        span.innerHTML = f.innerHTML;
        // 안쪽에 남아 있는 이전 크기 지정은 제거
        $$('[style]', span).forEach((x) => { x.style.fontSize = ''; if (!x.getAttribute('style')) x.removeAttribute('style'); });
        f.replaceWith(span);
      }
    }
    keepRange();
  }

  const colorRow = el('span', { class: 'swatches' }, ...TEXT_COLORS.map((c) =>
    el('button', { class: 'tcolor', type: 'button', title: '글자색: ' + c.name, style: `background:${c.hex}`, onmousedown: (e) => e.preventDefault(), onclick: () => cmd('foreColor', c.hex) })));
  const hiRow = el('span', { class: 'swatches' }, ...['#fff59d', '#c8f7d2', '#ffd1dc', '#cfe5ff'].map((hx) =>
    el('button', { class: 'tcolor', type: 'button', title: '형광펜', style: `background:${hx}`, onmousedown: (e) => e.preventDefault(), onclick: () => cmd('hiliteColor', hx) })));

  const tools = el('div', { class: 'etools' },
    sizeSel,
    tb('B', '굵게 (Ctrl+B)', 'bold', 'font-weight:800'),
    tb('I', '기울임 (Ctrl+I)', 'italic', 'font-style:italic'),
    tb('U', '밑줄 (Ctrl+U)', 'underline', 'text-decoration:underline'),
    tb('S', '취소선', 'strikeThrough', 'text-decoration:line-through'),
    tb('•', '글머리 목록', 'insertUnorderedList'),
    el('span', { class: 'lbl' }, '글자색'), colorRow,
    el('span', { class: 'lbl' }, '형광펜'), hiRow,
    el('button', { class: 'tb', type: 'button', title: '서식 지우기', onmousedown: (e) => e.preventDefault(), onclick: () => cmd('removeFormat') }, '⌫'),
  );
  const syncState = () => {
    for (const b of $$('.tb[data-cmd]', tools)) {
      try { b.classList.toggle('on', document.queryCommandState(b.dataset.cmd)); } catch { /* noop */ }
    }
  };
  editor.addEventListener('keyup', syncState);
  editor.addEventListener('mouseup', syncState);
  editor.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); doSave(); }
    if (e.key === 'Escape') { e.preventDefault(); doCancel(); }
  });
  editor.addEventListener('paste', (e) => {
    // 붙여넣기는 서식 없는 텍스트로
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData).getData('text/plain');
    document.execCommand('insertText', false, text);
  });

  let color = m.color;
  const head = el('div', { class: 'memo-head' },
    el('span', { class: 'when' }, m.createdAt ? `📝 작성 ${fmt(m.createdAt)}` + (m.updatedAt !== m.createdAt ? ` · 수정 ${fmt(m.updatedAt)}` : '') : '📝 새 메모'),
    el('span', { style: 'font-size:12px;color:#6c665c' }, '메모지 색'),
    swatchRow(color, (c) => { color = c; card.style.background = pastel(c); }, true),
  );

  function doSave() {
    const html = sanitize(editor.innerHTML.replace(/​/g, ''));
    const plain = htmlToText(html).trim();
    if (!plain) { toast('내용이 비어 있어요'); editor.focus(); return; }
    const t = nowISO();
    m.html = html; m.color = color; lastMemoColor = color;
    if (!m.createdAt) m.createdAt = t;
    m.updatedAt = t;
    delete m.draft;
    store.save();
    cleanup();
    openEditorId = null;
    renderPageMemos(m.book, m.page);
    refreshLists();
    const w = $(`#pg-${m.page}`, pagesEl); if (w) refreshPageDecor(w);
    toast(`📝 메모 저장 · ${fmt(t)}`);
  }
  function doCancel() {
    cleanup();
    openEditorId = null;
    if (m.draft) store.data.memos = store.data.memos.filter((x) => x.id !== m.id);
    renderPageMemos(m.book, m.page);
  }

  const foot = el('div', { class: 'efoot' },
    el('span', { class: 'hint' }, 'Ctrl+Enter 저장 · Esc 취소'),
    el('button', { class: 'btn', onclick: doCancel }, '취소'),
    el('button', { class: 'btn primary', onclick: doSave }, '💾 저장'),
  );
  card.append(head, el('div', { class: 'editor-wrap' }, tools, editor), foot);
  card.focusEditor = () => {
    editor.focus();
    const r = document.createRange(); r.selectNodeContents(editor); r.collapse(false);
    const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
    keepRange();
  };
  return card;
}

function removeMemo(id) {
  const m = store.data.memos.find((x) => x.id === id);
  store.data.memos = store.data.memos.filter((x) => x.id !== id);
  store.save();
  if (m) renderPageMemos(m.book, m.page);
  refreshLists();
  const w = m && $(`#pg-${m.page}`, pagesEl); if (w) refreshPageDecor(w);
  toast('메모를 삭제했어요');
}

/* ---------- HTML 정리(허용 목록 방식) ---------- */
const ALLOWED = new Set(['B', 'STRONG', 'I', 'EM', 'U', 'S', 'STRIKE', 'SPAN', 'FONT', 'DIV', 'P', 'BR', 'BLOCKQUOTE', 'UL', 'OL', 'LI']);
const ALLOWED_CSS = ['color', 'background-color', 'font-size', 'font-weight', 'font-style', 'text-decoration', 'text-decoration-line'];
function sanitize(html) {
  const doc = new DOMParser().parseFromString(`<div>${html || ''}</div>`, 'text/html');
  const root = doc.body.firstChild;
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === 3) continue;
      if (child.nodeType !== 1) { child.remove(); continue; }
      walk(child);
      if (!ALLOWED.has(child.tagName)) { child.replaceWith(...child.childNodes); continue; }
      let target = child;
      if (child.tagName === 'FONT') {
        target = doc.createElement('span');
        if (child.getAttribute('color')) target.style.color = child.getAttribute('color');
        target.append(...child.childNodes);
        child.replaceWith(target);
      }
      const style = target.style;
      const keep = ALLOWED_CSS.map((p) => [p, style.getPropertyValue(p)]).filter(([, v]) => v && !/url\(|expression/i.test(v));
      for (const a of [...target.attributes]) target.removeAttribute(a.name);
      if (keep.length) target.setAttribute('style', keep.map(([p, v]) => `${p}:${v}`).join(';'));
    }
  };
  walk(root);
  for (const sp of [...root.querySelectorAll('span')].reverse()) {
    if (!sp.textContent.replace(/\u200b/g, '') && !sp.querySelector('br')) sp.remove();
  }
  return root.innerHTML;
}
function htmlToText(html) {
  const d = document.createElement('div');
  d.innerHTML = sanitize(html.replace(/<(br|\/p|\/div|\/li|\/blockquote)[^>]*>/gi, '$& '));
  return d.textContent.replace(/​/g, '');
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/* =========================================================
 *  사이드바: 책갈피·메모 목록
 * ========================================================= */
const filters = { bm: 'all', memo: 'all', hl: 'all' };
function filterChips(container, key, items) {
  container.innerHTML = '';
  const mk = (id, label, sw) => el('button', {
    class: 'chip' + (filters[key] === id ? ' active' : ''),
    onclick: () => { filters[key] = id; refreshLists(); },
  }, sw ? el('span', { class: 'sw', style: `background:${sw}` }) : null, label);
  container.append(mk('all', `전체 ${items.length}`));
  for (const c of PASTELS) {
    const n = items.filter((x) => x.color === c.id).length;
    if (n) container.append(mk(c.id, String(n), key === 'bm' ? RIBBON[c.id] : key === 'hl' ? HL[c.id] : c.hex));
  }
}

async function goTo(bookId, p, y = null) {
  const sec = sectionOf(bookId, p);
  if (current && current.node === sec) {
    current.activeId = sec.id; highlightToc(); renderCrumbs(); closeSidebarMobile();
    scrollToPage(p, y == null, y);
    return;
  }
  await openNode(sec, { scrollPage: p, flash: y == null });
  if (y != null) scrollToPage(p, false, y);
}

function refreshLists() {
  const bms = [...store.data.bookmarks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const memos = store.data.memos.filter((m) => !m.draft).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  $('#cntBookmarks').textContent = bms.length;
  $('#cntMemos').textContent = memos.length;
  filterChips($('#bmFilter'), 'bm', bms);
  filterChips($('#memoFilter'), 'memo', memos);

  const bmList = $('#bmList');
  bmList.innerHTML = '';
  const bmShown = bms.filter((b) => filters.bm === 'all' || b.color === filters.bm);
  if (!bmShown.length) bmList.append(el('div', { class: 'empty' }, '아직 책갈피가 없어요.', el('br'), '페이지 위의 🔖 버튼이나', el('br'), '본문을 드래그해서 꽂아 보세요.'));
  for (const b of bmShown) {
    const item = el('div', { class: 'item', style: `background:${pastel(b.color)};border-left:6px solid ${RIBBON[b.color]}`, tabindex: 0, onclick: () => goTo(b.book, b.page, b.y ?? null) },
      el('div', { class: 'title' }, b.title || labelOf(b.book, b.page)),
      b.quote && b.quote !== b.title ? el('div', { class: 'quote' }, b.quote) : null,
      el('div', { class: 'where' }, `${bookById[b.book].title} · p.${b.page}` + (b.y != null ? ' · 문장' : '')),
      el('div', { class: 'when' }, `🕒 저장 ${fmt(b.updatedAt)}`),
      el('div', { class: 'acts' },
        el('button', { title: '이름·색상 바꾸기', onclick: async (e) => {
          e.stopPropagation(); const item = e.currentTarget.closest('.item');
          editBookmark(b, item);
        } }, '🎨'),
        el('button', { title: '삭제', onclick: (e) => { e.stopPropagation(); removeBookmark(b.id); } }, '🗑'),
      ),
    );
    bmList.append(item);
  }

  const mList = $('#memoList');
  mList.innerHTML = '';
  const mShown = memos.filter((m) => filters.memo === 'all' || m.color === filters.memo);
  if (!mShown.length) mList.append(el('div', { class: 'empty' }, '아직 메모가 없어요.', el('br'), '본문을 드래그한 뒤 📝 메모를 눌러 보세요.'));
  for (const m of mShown) {
    const item = el('div', { class: 'item', style: `background:${pastel(m.color)}`, tabindex: 0, onclick: async () => {
      await goTo(m.book, m.page);
      const card = $(`.memo[data-id="${m.id}"]`);
      if (card) { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); card.animate([{ outline: '3px solid #6c9a7f' }, { outline: '3px solid transparent' }], { duration: 1400 }); }
    } },
      el('div', { class: 'where' }, `${bookById[m.book].title} · p.${m.page} · ${labelOf(m.book, m.page)}`),
      el('div', { class: 'preview' }, htmlToText(m.html).slice(0, 160)),
      el('div', { class: 'when' }, `🕒 작성 ${fmt(m.createdAt)}` + (m.updatedAt !== m.createdAt ? ` · 수정 ${fmt(m.updatedAt)}` : '')),
      el('div', { class: 'acts' },
        el('button', { title: '메모지 색 바꾸기', onclick: (e) => {
          e.stopPropagation();
          openPopover(e.currentTarget, el('div', {}, el('h4', {}, '🎨 메모지 색'),
            swatchRow(m.color, (c) => { m.color = c; lastMemoColor = c; m.updatedAt = nowISO(); store.save(); refreshAll(); closePopover(); })));
        } }, '🎨'),
        el('button', { title: '삭제', onclick: (e) => { e.stopPropagation(); if (confirm('이 메모를 삭제할까요?')) removeMemo(m.id); } }, '🗑'),
      ),
    );
    mList.append(item);
  }

  // 형광펜 목록
  const hls = [...store.data.highlights].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  $('#cntHighlights').textContent = hls.length;
  filterChips($('#hlFilter'), 'hl', hls);
  const hList = $('#hlList');
  hList.innerHTML = '';
  const hShown = hls.filter((h) => filters.hl === 'all' || h.color === filters.hl);
  if (!hShown.length) hList.append(el('div', { class: 'empty' }, '아직 형광펜이 없어요.', el('br'), '본문을 드래그한 뒤 색을 골라 보세요.'));
  for (const h of hShown) {
    hList.append(el('div', { class: 'item', style: `background:#fff;border-left:6px solid ${HL[h.color]}`, tabindex: 0, onclick: async () => {
      await goTo(h.book, h.page, h.y);
      $$(`.hl[data-id="${h.id}"]`).forEach((x) => { x.classList.remove('flash'); void x.offsetWidth; x.classList.add('flash'); });
    } },
      el('div', { class: 'preview', style: `background:linear-gradient(transparent 55%, ${HL[h.color]}99 55%);display:inline` }, h.text.slice(0, 160)),
      el('div', { class: 'where', style: 'margin-top:4px' }, `${bookById[h.book].title} · p.${h.page} · ${labelOf(h.book, h.page)}`),
      el('div', { class: 'when' }, `🕒 칠한 날 ${fmt(h.createdAt)}` + (h.updatedAt !== h.createdAt ? ` · 수정 ${fmt(h.updatedAt)}` : '')),
      el('div', { class: 'acts' },
        el('button', { title: '색 바꾸기', onclick: (e) => { e.stopPropagation(); editHighlight(h, e.currentTarget); } }, '🎨'),
        el('button', { title: '삭제', onclick: (e) => { e.stopPropagation(); removeHighlight(h.id); } }, '🗑'),
      ),
    ));
  }
}

function refreshPageDecor(wrap) {
  if (!current) return;
  const p = +wrap.dataset.page;
  const bm = findBookmark(current.bookId, p);
  const btn = $('.bm-btn', wrap);
  btn.textContent = bm ? '🔖 책갈피됨' : '🔖 책갈피';
  btn.classList.toggle('marked', !!bm);
  btn.style.background = bm ? pastel(bm.color) : '';
  btn.title = bm ? `저장 ${fmt(bm.updatedAt)} · 눌러서 이름/색 변경·삭제` : '이 페이지에 책갈피 꽂기';
  const page = $('.page', wrap);
  $$('.ribbon, .marks, .flag, .pin', page).forEach((x) => x.remove());
  if (bm) page.append(el('div', { class: 'ribbon', title: bm.title, style: `background:${RIBBON[bm.color]}`, onclick: (e) => editBookmark(bm, e.currentTarget) }));

  const book = current.bookId;
  const marks = el('div', { class: 'marks' });
  const pct = (v) => (v * 100).toFixed(3) + '%';
  const box = (r, cls, style) => el('div', { class: cls, style: `left:${pct(r.x)};top:${pct(r.y)};width:${pct(r.w)};height:${pct(r.h)};${style}` });
  for (const h of store.data.highlights) {
    if (h.book !== book || h.page !== p) continue;
    for (const r of h.rects) { const d = box(r, 'hl', `background:${HL[h.color]}`); d.dataset.id = h.id; marks.append(d); }
  }
  for (const m of store.data.memos) {
    if (m.book !== book || m.page !== p || m.draft || !m.rects?.length) continue;
    for (const r of m.rects) marks.append(box(r, 'uline dash', `border-color:${RIBBON[m.color]}`));
    const last = m.rects[m.rects.length - 1];
    page.append(el('div', {
      class: 'pin', title: '메모 보기: ' + htmlToText(m.html).slice(0, 60),
      style: `left:${pct(Math.min(last.x + last.w, 0.95))};top:${pct(last.y)};background:${pastel(m.color)}`,
      onclick: () => {
        const card = $(`.memo[data-id="${m.id}"]`);
        if (card) { card.scrollIntoView({ block: 'center', behavior: 'smooth' }); card.animate([{ outline: '3px solid #6c9a7f' }, { outline: '3px solid transparent' }], { duration: 1400 }); }
      },
    }, '📝'));
  }
  for (const b of store.data.bookmarks) {
    if (b.book !== book || b.page !== p || b.y == null) continue;
    for (const r of b.rects || []) marks.append(box(r, 'uline', `border-color:${RIBBON[b.color]}`));
    const f = el('div', { class: 'flag', title: `${b.title} · 저장 ${fmt(b.updatedAt)}`, style: `top:${pct(b.y + (b.rects?.[0]?.h || 0) / 2)};background:${RIBBON[b.color]}`, onclick: (e) => editBookmark(b, e.currentTarget) }, '🔖');
    f.dataset.id = b.id;
    page.append(f);
  }
  page.append(marks);
}

function refreshAll() {
  refreshLists();
  refreshTocDots();
  if (current) {
    for (const wrap of $$('.page-wrap', pagesEl)) {
      refreshPageDecor(wrap);
      if (!openEditorId) renderPageMemos(current.bookId, +wrap.dataset.page);
    }
  }
}

/* 현재 보고 있는 페이지에 책갈피·메모 */
$('#btnBookmarkHere').onclick = () => {
  if (!current) return toast('먼저 목차에서 단원을 골라 주세요');
  const caps = captureSelection();
  if (caps) { clearSel(); addBookmarkAt(caps[0]); return; }
  const p = visiblePage();
  toggleBookmark(current.bookId, p, $(`#pg-${p} .bm-btn`));
};
$('#btnBookmarkHere').addEventListener('mousedown', (e) => e.preventDefault());
$('#btnMemoHere').onclick = () => {
  if (!current) return toast('먼저 목차에서 단원을 골라 주세요');
  // 선택한 글이 있으면 그 페이지에, 없으면 보고 있는 페이지에
  const sel = window.getSelection();
  const selPage = sel && !sel.isCollapsed && sel.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement).closest('.page') : null;
  addMemo(current.bookId, selPage ? +selPage.dataset.page : visiblePage());
};
// 툴바 버튼을 눌러도 본문 선택이 풀리지 않도록
$('#btnMemoHere').addEventListener('mousedown', (e) => e.preventDefault());
document.addEventListener('mousedown', (e) => { if (e.target.closest('.page-head .btn')) e.preventDefault(); });

/* =========================================================
 *  본문 드래그: 형광펜 · 문장 책갈피 · 문장 메모
 * ========================================================= */
/** 현재 선택 영역을 페이지별 {book, page, rects(0~1 비율), y, text}로 */
function captureSelection() {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  let root = range.commonAncestorContainer;
  if (root.nodeType !== 1) root = root.parentElement;
  if (root.contains(pagesEl)) root = pagesEl;
  if (!pagesEl.contains(root) || root.closest('.memo, .page-head')) return null;
  const groups = new Map();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (!range.intersectsNode(n)) continue;
    const layer = n.parentElement.closest('.textLayer');
    if (!layer) continue;
    const pageEl = layer.parentElement;
    const st = n === range.startContainer ? range.startOffset : 0;
    const en = n === range.endContainer ? range.endOffset : n.length;
    if (en <= st) continue;
    const r = document.createRange();
    r.setStart(n, st); r.setEnd(n, en);
    let g = groups.get(pageEl);
    if (!g) { g = { pageEl, book: pageEl.dataset.book, page: +pageEl.dataset.page, raw: [], text: '', lastTop: null }; groups.set(pageEl, g); }
    const cr = [...r.getClientRects()].filter((c) => c.width > 0.5 && c.height > 0.5);
    if (cr.length && g.lastTop != null && Math.abs(cr[0].top - g.lastTop) > cr[0].height * 0.6) g.text += ' ';
    if (cr.length) g.lastTop = cr[cr.length - 1].top;
    g.text += n.data.slice(st, en);
    g.raw.push(...cr);
  }
  const out = [];
  for (const g of groups.values()) {
    const text = g.text.replace(/\s+/g, ' ').trim();
    if (!text || !g.raw.length) continue;
    const pr = g.pageEl.getBoundingClientRect();
    const lines = [];
    for (const c of [...g.raw].sort((a, b) => a.top - b.top || a.left - b.left)) {
      const mid = c.top + c.height / 2;
      let line = lines.find((L) => Math.abs(L.mid - mid) < Math.min(L.h, c.height) * 0.5 && c.left - L.right < Math.max(L.h, c.height) * 1.5 && L.left - c.right < Math.max(L.h, c.height) * 1.5);
      if (!line) { lines.push({ left: c.left, right: c.right, top: c.top, bottom: c.bottom, mid, h: c.height }); continue; }
      line.left = Math.min(line.left, c.left); line.right = Math.max(line.right, c.right);
      line.top = Math.min(line.top, c.top); line.bottom = Math.max(line.bottom, c.bottom);
      line.h = line.bottom - line.top;
    }
    const rects = lines.slice(0, 300).map((L) => ({
      x: (L.left - pr.left) / pr.width, y: (L.top - pr.top) / pr.height,
      w: (L.right - L.left) / pr.width, h: (L.bottom - L.top) / pr.height,
    })).sort((a, b) => a.y - b.y || a.x - b.x);
    const b = g.raw.reduce((a, c) => ({ left: Math.min(a.left, c.left), top: Math.min(a.top, c.top), right: Math.max(a.right, c.right), bottom: Math.max(a.bottom, c.bottom) }),
      { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    out.push({ book: g.book, page: g.page, rects, y: rects[0].y, text: text.slice(0, 2000), box: { ...b, width: b.right - b.left, height: b.bottom - b.top } });
  }
  return out.length ? out.sort((a, b) => a.page - b.page) : null;
}

const selbar = $('#selbar');
let selCaps = null;
let pointerDown = false;
function hideSelbar() { selbar.hidden = true; selCaps = null; }
function showSelbar() {
  const caps = captureSelection();
  if (!caps) { hideSelbar(); return; }
  selCaps = caps;
  selbar.innerHTML = '';
  const keep = (e) => e.preventDefault();
  selbar.append(el('span', { class: 'lbl' }, '🖍'));
  for (const c of PASTELS) {
    selbar.append(el('button', { class: 'hlsw', type: 'button', title: `형광펜: ${c.name}`, 'aria-label': `형광펜 ${c.name}`, style: `background:${HL[c.id]}`, onmousedown: keep, onclick: () => addHighlight(c.id) }));
  }
  selbar.append(
    el('span', { class: 'vsep' }),
    el('button', { class: 'sb', type: 'button', title: '이 문장 자리에 책갈피', onmousedown: keep, onclick: () => { const c = selCaps[0]; clearSel(); addBookmarkAt(c); } }, '🔖 책갈피'),
    el('button', { class: 'sb', type: 'button', title: '이 문장에 메모 달기', onmousedown: keep, onclick: () => { const c = selCaps[0]; clearSel(); addMemo(c.book, c.page, c); } }, '📝 메모'),
    el('button', { class: 'sb', type: 'button', title: '복사', onmousedown: keep, onclick: async () => {
      const t = selCaps.map((c) => c.text).join(' ');
      try { await navigator.clipboard.writeText(t); toast('복사했어요'); } catch { toast('복사하지 못했어요'); }
    } }, '📋'),
    el('span', { class: 'vsep' }),
    el('button', { class: 'sbclose', type: 'button', title: '닫기 (Esc)', 'aria-label': '도구 막대 닫기', onmousedown: keep, onclick: clearSel }, '✕'),
  );
  selbar.hidden = false;
  placeSelbar();
}
function placeSelbar() {
  if (selbar.hidden || !selCaps) return;
  const sel = window.getSelection();
  if (!sel.rangeCount) return;
  const r = sel.getRangeAt(0).getBoundingClientRect();
  const vr = viewer.getBoundingClientRect();
  const bw = selbar.offsetWidth, bh = selbar.offsetHeight;
  let top = r.top - bh - 10;
  if (top < vr.top + 4) top = Math.min(r.bottom + 10, window.innerHeight - bh - 10);
  const left = Math.min(window.innerWidth - bw - 8, Math.max(8, r.left + r.width / 2 - bw / 2));
  selbar.style.left = left + 'px';
  selbar.style.top = top + 'px';
}
function clearSel() { clearTimeout(selTimer); window.getSelection()?.removeAllRanges(); hideSelbar(); }

let selTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(selTimer);
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) { hideSelbar(); return; }
  if (pointerDown) return;
  selTimer = setTimeout(showSelbar, 200);
});
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('#selbar')) return;
  pointerDown = true;
  const layer = e.target.closest('.textLayer');
  if (layer) layer.classList.add('selecting');
});
document.addEventListener('pointerup', () => {
  pointerDown = false;
  $$('.textLayer.selecting').forEach((x) => x.classList.remove('selecting'));
  clearTimeout(selTimer);
  selTimer = setTimeout(showSelbar, 30);
});
viewer.addEventListener('scroll', placeSelbar);

function addHighlight(color) {
  if (!selCaps) return;
  const t = nowISO();
  for (const c of selCaps) {
    store.data.highlights.push({ id: uid(), book: c.book, page: c.page, y: c.y, rects: c.rects, text: c.text, color, createdAt: t, updatedAt: t });
  }
  store.save();
  clearSel();
  refreshAll();
  toast(`🖍 형광펜 저장 · ${fmt(t)}`);
}

function editHighlight(h, anchor) {
  const meta = el('div', { class: 'meta' });
  const paint = () => { meta.innerHTML = ''; meta.append(`${bookById[h.book].title} · p.${h.page}`, el('br'), `칠한 날: ${fmt(h.createdAt)}`, el('br'), `마지막 저장: ${fmt(h.updatedAt)}`); };
  paint();
  const row = el('div', { class: 'swatches' });
  for (const c of PASTELS) {
    row.append(el('button', { class: 'swatch' + (c.id === h.color ? ' sel' : ''), title: c.name, type: 'button', style: `background:${HL[c.id]}`,
      onclick: (e) => {
        h.color = c.id; h.updatedAt = nowISO(); store.save(); paint(); refreshAll();
        $$('.swatch', row).forEach((s) => s.classList.remove('sel')); e.currentTarget.classList.add('sel');
      } }));
  }
  openPopover(anchor, el('div', {},
    el('h4', {}, '🖍 형광펜'),
    el('div', { class: 'quote' }, h.text),
    el('div', { class: 'row' }, el('span', { style: 'font-size:12px;color:#7b746a' }, '색상'), row),
    meta,
    el('div', { class: 'foot' },
      el('button', { class: 'btn danger', onclick: () => { removeHighlight(h.id); closePopover(); } }, '🗑 지우기'),
      el('button', { class: 'btn soft', onclick: async () => {
        closePopover();
        if (!current || current.bookId !== h.book || !$(`#pg-${h.page}`, pagesEl)) await goTo(h.book, h.page, h.y);
        addMemo(h.book, h.page, { book: h.book, page: h.page, y: h.y, rects: h.rects, text: h.text });
      } }, '📝 메모 달기'),
    ),
  ));
}
function removeHighlight(id) {
  store.data.highlights = store.data.highlights.filter((h) => h.id !== id);
  store.save();
  refreshAll();
  toast('형광펜을 지웠어요');
}
// 칠한 형광펜을 누르면 편집
pagesEl.addEventListener('click', (e) => {
  const pageEl = e.target.closest('.page');
  if (!pageEl || e.target.closest('.flag, .pin, .ribbon')) return;
  const sel = window.getSelection();
  if (sel && !sel.isCollapsed) return;
  const pr = pageEl.getBoundingClientRect();
  const x = (e.clientX - pr.left) / pr.width, y = (e.clientY - pr.top) / pr.height;
  const hit = [...store.data.highlights].reverse().find((h) => h.book === pageEl.dataset.book && h.page === +pageEl.dataset.page
    && h.rects.some((r) => x >= r.x - 0.003 && x <= r.x + r.w + 0.003 && y >= r.y - 0.003 && y <= r.y + r.h + 0.003));
  if (hit) editHighlight(hit, { left: e.clientX, right: e.clientX, top: e.clientY, bottom: e.clientY, width: 0, height: 0 });
});

/* =========================================================
 *  백업 내보내기 / 불러오기
 * ========================================================= */
$('#btnExport').onclick = () => {
  const data = { app: 'eat-science-study', version: 1, exportedAt: nowISO(), bookmarks: store.data.bookmarks, memos: store.data.memos.filter((m) => !m.draft), highlights: store.data.highlights };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `스터디-책갈피메모형광펜-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast('백업 파일을 내려받았어요');
};
$('#fileImport').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data.bookmarks) || !Array.isArray(data.memos)) throw new Error('형식 오류');
    const okColor = (c) => PASTELS.some((p) => p.id === c) ? c : 'lemon';
    const merge = (mine, theirs, clean) => {
      const map = new Map(mine.map((x) => [x.id, x]));
      let added = 0;
      for (const raw of theirs) {
        const x = clean(raw);
        if (!x) continue;
        const cur = map.get(x.id);
        if (!cur) { map.set(x.id, x); added++; } else if ((x.updatedAt || '') > (cur.updatedAt || '')) map.set(x.id, x);
      }
      return [[...map.values()], added];
    };
    const valid = (r) => r && typeof r.id === 'string' && bookById[r.book] && Number.isInteger(r.page) && r.page >= 1 && r.page <= bookById[r.book].pages;
    const num = (v) => (typeof v === 'number' && isFinite(v) && v >= -0.1 && v <= 1.1 ? v : null);
    const cleanRects = (rs) => (Array.isArray(rs) ? rs.slice(0, 300).map((r) => r && { x: num(r.x), y: num(r.y), w: num(r.w), h: num(r.h) })
      .filter((r) => r && r.x != null && r.y != null && r.w != null && r.h != null) : []);
    const anchorOf = (r) => {
      const rects = cleanRects(r.rects);
      return rects.length ? { y: num(r.y) ?? rects[0].y, rects, quote: String(r.quote || '').slice(0, 1000) } : {};
    };
    const [bms, nb] = merge(store.data.bookmarks, data.bookmarks, (r) => valid(r) ? {
      id: r.id, book: r.book, page: r.page, title: String(r.title || '').slice(0, 200), color: okColor(r.color), createdAt: String(r.createdAt || nowISO()), updatedAt: String(r.updatedAt || nowISO()), ...anchorOf(r),
    } : null);
    const [memos, nm] = merge(store.data.memos.filter((m) => !m.draft), data.memos, (r) => valid(r) ? {
      id: r.id, book: r.book, page: r.page, html: sanitize(String(r.html || '')), color: okColor(r.color), createdAt: String(r.createdAt || nowISO()), updatedAt: String(r.updatedAt || nowISO()), ...anchorOf(r),
    } : null);
    const [hls, nh] = merge(store.data.highlights, Array.isArray(data.highlights) ? data.highlights : [], (r) => {
      if (!valid(r)) return null;
      const a = anchorOf(r);
      return a.rects ? { id: r.id, book: r.book, page: r.page, y: a.y, rects: a.rects, text: String(r.text || '').slice(0, 2000), color: okColor(r.color), createdAt: String(r.createdAt || nowISO()), updatedAt: String(r.updatedAt || nowISO()) } : null;
    });
    store.data.bookmarks = bms; store.data.memos = memos; store.data.highlights = hls;
    // 같은 페이지 전체 책갈피가 두 개면 최신 것만 남김
    const seen = new Map();
    for (const b of [...store.data.bookmarks].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) { const k = b.y == null ? b.book + b.page : b.id; if (!seen.has(k)) seen.set(k, b); }
    store.data.bookmarks = [...seen.values()];
    store.save();
    openEditorId = null;
    refreshAll();
    toast(`불러오기 완료 · 책갈피 ${nb}개, 메모 ${nm}개, 형광펜 ${nh}개 추가`);
  } catch (err) {
    console.error(err);
    toast('⚠ 백업 파일을 읽을 수 없어요');
  }
});

/* =========================================================
 *  모바일 사이드바
 * ========================================================= */
$('#btnSidebar').onclick = () => document.body.classList.toggle('sidebar-open');
$('#scrim').onclick = closeSidebarMobile;
function closeSidebarMobile() { document.body.classList.remove('sidebar-open'); }

/* =========================================================
 *  시작
 * ========================================================= */
if (location.protocol === 'file:') {
  $('#welcome').append(el('div', { class: 'notice' },
    '⚠ 파일을 더블클릭해서 열면 브라우저 보안 정책 때문에 PDF를 불러올 수 없어요. ',
    'GitHub Pages 주소로 접속하거나, 이 폴더에서 ', el('code', {}, 'python3 -m http.server'), ' 를 실행한 뒤 ',
    el('code', {}, 'http://localhost:8000'), ' 으로 열어 주세요.'));
}
store.load();
store.data.memos = store.data.memos.filter((m) => !m.draft);
if (!Array.isArray(store.data.highlights)) store.data.highlights = [];
renderToc();
refreshLists();
const wb = $('#welcomeBooks');
for (const b of BOOKS) {
  wb.append(el('button', { onclick: () => openNode(b.flat[0]) },
    el('span', { class: 't' }, '📖 ' + b.title), el('span', { class: 's' }, `${b.subtitle} · ${b.pages}쪽 · 목차 ${b.flat.length}개`)));
}
if (store.data.last && nodeById[store.data.last.node]) {
  const n = nodeById[store.data.last.node];
  openNode(n, { scrollPage: store.data.last.page });
}
window.addEventListener('beforeunload', (e) => {
  if (openEditorId) { e.preventDefault(); e.returnValue = ''; }
});
