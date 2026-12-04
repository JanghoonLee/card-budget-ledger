/**
 * 카드 가계부 — 화면 조립과 이벤트 처리
 */

import {
  CATEGORIES,
  FIXED_ITEMS,
  CARDS,
  CATEGORY_MAP,
  FIXED_MAP,
  DEFAULT_BUDGET,
  parseCardText,
  classifyMerchant,
  matchMerchantRule,
  SAMPLES,
} from './parser.js?v=13';
import * as store from './store.js?v=13';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const nf = new Intl.NumberFormat('ko-KR');
const num = (n) => nf.format(Math.round(Number(n) || 0));
const won = (n) => `${num(n)}원`;
const pct = (n) => `${Math.round(Number(n) || 0)}%`;

const ui = {
  month: store.monthKey(),
  calMonth: store.monthKey(),
  calSel: null,
  donutCat: null,
  tab: 'home',
  card: 'all',
  cat: 'all',
  query: '',
  sort: 'recent',
  parsed: null,
  lastMessage: '',
};

/* ------------------------------------------------------------------ */
/* 작은 도우미                                                         */
/* ------------------------------------------------------------------ */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function monthLabelOf(month) {
  const [y, m] = month.split('-').map(Number);
  return `${y}년 ${m}월`;
}

function monthBounds(month) {
  const [y, m] = month.split('-').map(Number);
  return { start: new Date(y, m - 1, 1, 0, 0, 0, 0), end: new Date(y, m, 1, 0, 0, 0, 0), year: y, month: m };
}

function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 'YYYY-MM' 에 delta 달을 더한다. */
function monthAdd(month, delta) {
  const [y, m] = month.split('-').map(Number);
  return store.monthKey(new Date(y, m - 1 + delta, 1));
}

/** 달력 셀에 들어가는 짧은 금액: 1.7만 · 3.2만 · 850 */
function shortWon(n) {
  const v = Math.abs(Math.round(Number(n) || 0));
  const trim = (x) => {
    const s = (Math.round(x * 10) / 10).toFixed(1);
    return s.endsWith('.0') ? s.slice(0, -2) : s;
  };
  if (v >= 100000000) return `${trim(v / 100000000)}억`;
  if (v >= 10000) return `${trim(v / 10000)}만`;
  if (v >= 1000) return `${trim(v / 1000)}천`;
  return `${v}`;
}

function fmtWhen(iso) {
  const d = new Date(iso);
  return `${d.getMonth() + 1}/${d.getDate()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function toLocalInput(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function fromLocalInput(value) {
  if (!value) return new Date().toISOString();
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? new Date().toISOString() : d.toISOString();
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

let toastTimer = null;
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    el.hidden = true;
  }, 2400);
}

async function copy(text, label) {
  try {
    await navigator.clipboard.writeText(text);
    toast(label || '복사했어요');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      toast(label || '복사했어요');
    } catch {
      toast('복사 실패 — 길게 눌러 선택하세요');
    }
    ta.remove();
  }
}

/* ------------------------------------------------------------------ */
/* 집계                                                               */
/* ------------------------------------------------------------------ */

function txsOfMonth(month) {
  const { start, end } = monthBounds(month);
  return store.state.txs.filter((t) => {
    const d = new Date(t.occurred_at);
    return d >= start && d < end;
  });
}

/** 날짜별 순지출 합계 { 'YYYY-MM-DD': amount } (취소·환불은 빼진다) */
function daySums(month) {
  const out = new Map();
  for (const t of txsOfMonth(month)) {
    const key = dateKey(new Date(t.occurred_at));
    const sign = t.status === 'cancel' ? -1 : 1;
    out.set(key, (out.get(key) || 0) + sign * (Number(t.amount) || 0));
  }
  for (const [k, v] of out) if (Math.abs(v) < 1) out.set(k, 0);
  return out;
}

function summarize(month) {
  const txs = txsOfMonth(month);
  const budget = store.getBudget(month) || {};
  const { start, end, year, month: m } = monthBounds(month);
  const daysInMonth = Math.round((end - start) / 86400000);
  const now = new Date();

  const spentByCat = {};
  const cardTotals = { woori: 0, toss: 0, hyundai: 0, other: 0 };
  let spent = 0;
  let todaySpent = 0;
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  for (const t of txs) {
    const sign = t.status === 'cancel' ? -1 : 1;
    const amt = sign * (Number(t.amount) || 0);
    if (!FIXED_MAP[t.category]) {
      spent += amt;
      spentByCat[t.category] = (spentByCat[t.category] || 0) + amt;
    }
    cardTotals[t.card] = (cardTotals[t.card] || 0) + amt;
    const d = new Date(t.occurred_at);
    if (d >= todayStart && d < new Date(todayStart.getTime() + 86400000)) todaySpent += amt;
  }

  const totalBudget = CATEGORIES.reduce((s, c) => s + (budget[c.id] ?? 0), 0);
  const remaining = totalBudget - spent;
  const progress = totalBudget > 0 ? (spent / totalBudget) * 100 : 0;

  const isCurrent = dateKey(start).slice(0, 7) === dateKey(now).slice(0, 7);
  const isPast = end <= now;
  const daysLeft = isCurrent ? daysInMonth - now.getDate() + 1 : isPast ? 0 : daysInMonth;
  const elapsedPct = isCurrent ? ((now.getDate() - 1) / daysInMonth) * 100 : isPast ? 100 : 0;
  const daily = daysLeft > 0 ? remaining / daysLeft : 0;

  const fixedBudget = FIXED_ITEMS.reduce((s, f) => s + (budget[f.id] ?? 0), 0);

  return {
    txs,
    budget,
    totalBudget,
    fixedBudget,
    spent,
    spentByCat,
    cardTotals,
    remaining,
    progress,
    todaySpent,
    daysLeft,
    daysInMonth,
    elapsedPct,
    daily,
    isCurrent,
    isPast,
    count: txs.length,
    hasBudget: Object.keys(budget).length > 0,
  };
}

/* ------------------------------------------------------------------ */
/* 헤더 · 탭                                                          */
/* ------------------------------------------------------------------ */

function applyTheme() {
  const theme = store.state.settings.theme || 'auto';
  document.documentElement.dataset.theme = theme;
  $('#themeIcon').textContent = theme === 'dark' ? '☾' : theme === 'light' ? '☀' : '◐';
  const meta = document.querySelector('meta[name="theme-color"]:not([media])');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#101014' : '#F2F4F6');
}

function renderHeader() {
  const s = store.state;
  const shownMonth = ui.tab === 'calendar' ? ui.calMonth || ui.month : ui.month;
  $('#appTitle').textContent = `${Number(shownMonth.split('-')[1])}월 가계부`;
  const line = $('#syncLine');
  if (s.mode === 'cloud') {
    if (s.syncError) {
      line.textContent = '연결 오류 · 저장된 내역 표시';
      line.className = 'sync err';
    } else if (s.busy) {
      line.textContent = '동기화 중…';
      line.className = 'sync';
    } else {
      line.textContent = s.lastSync ? `동기화 · ${timeAgo(s.lastSync)}` : '동기화됨';
      line.className = 'sync ok';
    }
    line.title = s.syncError || '';
  } else {
    line.textContent = '이 기기에 저장 중';
    line.className = 'sync';
  }
}

function timeAgo(iso) {
  const diff = Math.max(0, Date.now() - new Date(iso).getTime());
  if (diff < 5000) return '방금';
  if (diff < 60000) return `${Math.floor(diff / 1000)}초 전`;
  if (diff < 3600000) return `${Math.floor(diff / 60000)}분 전`;
  return `${Math.floor(diff / 3600000)}시간 전`;
}

function renderNav() {
  $$('.tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === ui.tab));
}

function goTab(tab) {
  ui.tab = tab;
  for (const name of ['home', 'calendar', 'tx', 'add', 'settings']) {
    $(`#view-${name}`).hidden = name !== tab;
  }
  renderNav();
  renderHeader();
  window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  if (tab === 'settings') syncSettingsFields();
  if (location.hash !== `#${tab}`) history.replaceState(null, '', `#${tab}`);
}

/* ------------------------------------------------------------------ */
/* 홈                                                                 */
/* ------------------------------------------------------------------ */

function renderHome() {
  const st = summarize(ui.month);
  $('#monthLabel').textContent = monthLabelOf(ui.month);

  $('#homeEmpty').hidden = st.hasBudget;
  $('#homeBody').hidden = !st.hasBudget;
  if (!st.hasBudget) {
    $('#homeEmpty').innerHTML = `
      <h2>${esc(monthLabelOf(ui.month))} 예산이 없습니다</h2>
      <p class="hint">12월 확정 예산안(일상 700,000원 · 14개 항목)을 그대로 가져와 시작할 수 있어요.</p>
      <button class="btn primary wide" data-act="template">12월 예산안으로 시작</button>`;
    renderHeader();
    return;
  }

  const over = st.remaining < 0;
  $('#hRemain').textContent = num(Math.abs(st.remaining));
  $('#hRemain').classList.toggle('neg', over);
  $('.hero-k').textContent = over ? '일상 예산 초과' : '남은 일상 예산';
  $('#hBudget').textContent = won(st.totalBudget);
  $('#hSpent').textContent = won(st.spent);

  const meter = $('#hMeter');
  meter.style.width = `${Math.min(100, Math.max(0, st.progress))}%`;
  meter.classList.toggle('warn', st.progress >= 80 && st.progress < 100);
  meter.classList.toggle('over', st.progress >= 100);

  const diff = st.progress - st.elapsedPct;
  let pace;
  if (!st.isCurrent) pace = st.isPast ? '지난 달 기록' : '아직 시작하지 않은 달';
  else if (diff > 10) pace = `예산 페이스보다 ${Math.round(diff)}%p 빠릅니다`;
  else if (diff < -10) pace = `예산 페이스보다 ${Math.round(-diff)}%p 여유`;
  else pace = '예산 페이스에 맞게 쓰고 있어요';
  $('#hPace').textContent = `${pace} · ${Math.round(st.progress)}% 사용`;

  $('#sToday').textContent = won(st.todaySpent);
  $('#sDaily').textContent = st.daily > 0 ? won(st.daily) : '—';
  $('#sDays').textContent = st.daysLeft > 0 ? `${st.daysLeft}일` : '—';

  // 카드별 (우리·토스·현대 기본 표시 + 기타는 사용 시 표시)
  const cards = Object.keys(CARDS).filter((id) => id !== 'other' || Math.abs(st.cardTotals[id] || 0) > 0);
  $('#cardStats').innerHTML = cards.length
    ? cards
        .sort((a, b) => (st.cardTotals[b] || 0) - (st.cardTotals[a] || 0))
        .map((id) => {
          const share = st.spent > 0 ? Math.max(0, (st.cardTotals[id] / st.spent) * 100) : 0;
          return `<button class="cardstat" data-act="card" data-card="${id}">
            <span class="dot" style="background:${CARDS[id].color}"></span>
            <span class="cs-name">${esc(CARDS[id].short)}</span>
            <span class="cs-amt">${won(st.cardTotals[id] || 0)}</span>
            <span class="cs-share">${Math.round(share)}%</span>
          </button>`;
        })
        .join('')
    : '<p class="hint">아직 카드 결제 내역이 없습니다.</p>';

  // 항목별
  const rows = CATEGORIES.map((c) => {
    const b = st.budget[c.id] ?? 0;
    const s = st.spentByCat[c.id] || 0;
    const p = b > 0 ? (s / b) * 100 : s > 0 ? 999 : 0;
    return { c, b, s, p };
  }).sort((a, b) => b.p - a.p);

  $('#catList').innerHTML = rows
    .map(({ c, b, s, p }) => {
      const state_ = p >= 100 ? 'over' : p >= 80 ? 'warn' : '';
      return `<li class="cat ${state_}" data-act="cat" data-cat="${c.id}">
        <div class="cat-row">
          <span class="cat-emoji">${c.emoji}</span>
          <span class="cat-name">${esc(c.name)}</span>
          <span class="cat-num"><b>${num(s)}</b><span> / ${num(b)}</span></span>
          <span class="cat-pct">${b > 0 ? Math.round(p) : s > 0 ? '초과' : 0}${b > 0 ? '%' : ''}</span>
        </div>
        <div class="cat-foot">
          <div class="cat-bar"><i style="width:${Math.min(100, Math.max(0, p))}%;"></i></div>
          <span class="cat-left">${b - s >= 0 ? `잔여 ${num(b - s)}` : `${num(s - b)} 초과`}</span>
        </div>
      </li>`;
    })
    .join('');

  // 고정·특별
  const fixedRows = FIXED_ITEMS.map((f) => {
    const amount = st.budget[f.id] ?? 0;
    return `<li class="fixed" data-act="fixed" data-fixed="${f.id}">
      <span class="cat-emoji">${f.emoji}</span>
      <span class="fixed-main"><b>${esc(f.name)}</b><span>${esc(f.due)} · ${esc(f.note)}</span></span>
      <span class="fixed-amt">${amount > 0 ? won(amount) : '미정'}</span>
    </li>`;
  }).join('');
  $('#fixedList').innerHTML = fixedRows;
  $('#fixedTotal').textContent = st.fixedBudget > 0 ? won(st.fixedBudget) : '';

  const plan = st.totalBudget + st.fixedBudget;
  $('#homeFoot').textContent = `${monthLabelOf(ui.month)} 총 계획 ${won(plan)} (일상 ${num(st.totalBudget)} + 고정 ${num(st.fixedBudget)}) · 내역 ${st.count}건`;
  renderHeader();
}

/* ------------------------------------------------------------------ */
/* 캘린더                                                             */
/* ------------------------------------------------------------------ */

const CAL_DOW = ['일', '월', '화', '수', '목', '금', '토'];

/** 항목별 색 — 라이트·다크 모두에서 구분되는 팔레트 */
const CAT_COLORS = {
  food: '#2F6BFF',
  transport: '#00B5AD',
  car: '#FF9F1C',
  cafe: '#A45DEB',
  leisure: '#F25C66',
  mart: '#3FBF6A',
  online: '#FF7BA9',
  living: '#7A8AA0',
  fashion: '#D94FD0',
  health: '#8BC34A',
  education: '#5C6BC0',
  service: '#26C6DA',
  tax: '#C08457',
  etc: '#B8C1CC',
};

function todayKey() {
  return dateKey(new Date());
}

/** 달 이동 시 선택 날짜 정리 — 이번 달이면 오늘을 골라 둔다. */
function syncCalSel() {
  const month = ui.calMonth || ui.month;
  const key = todayKey();
  ui.calSel = key.slice(0, 7) === month ? key : null;
  ui.donutCat = null;
}

function renderCalendar() {
  const month = ui.calMonth || ui.month;
  const { year, month: m, start, end } = monthBounds(month);
  const daysInMonth = Math.round((end - start) / 86400000);
  const now = new Date();
  const tKey = todayKey();
  const isCurrent = month === tKey.slice(0, 7);
  const isFuture = start > new Date(now.getFullYear(), now.getMonth(), 1);
  const sums = daySums(month);
  const monthTxs = txsOfMonth(month);
  const hasData = monthTxs.length > 0 || Boolean(store.getBudget(month));

  $('#calMonthLabel').textContent = monthLabelOf(month);
  $('#calSumK').textContent = isCurrent ? '이번 달 지출' : `${m}월 지출`;

  const total = monthTxs.reduce((s, t) => s + (t.status === 'cancel' ? -t.amount : t.amount), 0);
  $('#calTotal').textContent = won(total);

  // 무지출 일수 — 오늘을 포함해 이미 지난 날짜만 센다(미래 날짜는 비워 둔다)
  const countable = isCurrent ? now.getDate() : isFuture ? 0 : daysInMonth;
  let zeroDays = 0;
  for (let d = 1; d <= countable; d += 1) {
    const v = sums.get(`${month}-${pad2(d)}`) || 0;
    if (!(v > 0)) zeroDays += 1;
  }
  const zeroBadge = $('#calZero');
  if (isFuture) {
    zeroBadge.textContent = '아직 시작 전';
    zeroBadge.className = 'calzero muted-badge';
  } else if (!hasData) {
    zeroBadge.textContent = '🌵 기록 없음';
    zeroBadge.className = 'calzero muted-badge';
  } else {
    zeroBadge.textContent = `${isCurrent ? '이번 달' : `${m}월`} 무지출 🌵 ${zeroDays}일`;
    zeroBadge.className = 'calzero';
  }

  let html = '';
  for (let i = 0; i < start.getDay(); i += 1) html += '<span class="calcell blank" aria-hidden="true"></span>';
  for (let d = 1; d <= daysInMonth; d += 1) {
    const key = `${month}-${pad2(d)}`;
    const dow = new Date(year, m - 1, d).getDay();
    const amount = sums.get(key) || 0;
    const future = key > tKey;
    const cls = ['calcell'];
    if (dow === 0) cls.push('sun');
    if (dow === 6) cls.push('sat');
    if (future) cls.push('future');
    if (key === tKey) cls.push('today');
    if (amount > 0) cls.push('spent');
    if (ui.calSel === key) cls.push('sel');

    let inner;
    if (future || !hasData) inner = '';
    else if (!(amount > 0)) inner = '<span class="calcactus" aria-label="무지출">🌵</span>';
    else inner = `<span class="calamt">${shortWon(amount)}</span>`;

    const label = `${m}월 ${d}일 ${CAL_DOW[dow]}요일${future || !hasData ? '' : `, ${amount > 0 ? won(amount) : '지출 없음'}`}`;
    html += `<button class="${cls.join(' ')}" data-act="cal-day" data-key="${key}" aria-label="${esc(label)}" aria-pressed="${ui.calSel === key}">
      <span class="caldate">${d}</span>${inner}</button>`;
  }
  $('#calGrid').innerHTML = html;

  $('#calHint').innerHTML =
    !hasData && !isFuture
      ? `${monthLabelOf(month)}에는 기록된 내역이 없어요.`
      : '날짜를 누르면 그날 내역이 보여요. <span aria-hidden="true">🌵</span>는 지출 0원인 날.';

  renderCalDay(month);
  renderDonut(month);
}

function renderCalDay(month) {
  const card = $('#calDayCard');
  const key = ui.calSel;
  if (!key || !key.startsWith(`${month}-`)) {
    card.hidden = true;
    $('#calDayList').innerHTML = '';
    return;
  }
  const list = store.state.txs
    .filter((t) => dateKey(new Date(t.occurred_at)) === key)
    .sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
  const sum = list.reduce((s, t) => s + (t.status === 'cancel' ? -t.amount : t.amount), 0);
  const date = new Date(`${key}T00:00:00`);
  const future = key > todayKey();

  card.hidden = false;
  $('#calDayTitle').textContent = `${date.getMonth() + 1}월 ${date.getDate()}일 (${CAL_DOW[date.getDay()]})`;
  $('#calDaySum').textContent = future
    ? '아직 오지 않은 날'
    : list.length
      ? `${won(sum)} · ${list.length}건`
      : '지출 없음';

  if (!list.length) {
    $('#calDayList').innerHTML = future
      ? `<div class="empty calempty">
      <p>아직 오지 않은 날</p>
      <p class="hint">지출이 생기면 여기에 쌓여요.</p></div>`
      : `<div class="empty calempty">
      <p>🌵 지출 없이 보낸 날</p>
      <p class="hint">선인장이 한 그루 자랐어요.</p></div>`;
    return;
  }

  $('#calDayList').innerHTML = list
    .map((t) => {
      const cat = CATEGORY_MAP[t.category] || { emoji: '•', name: '기타' };
      const cardInfo = CARDS[t.card] || CARDS.other;
      const cancel = t.status === 'cancel';
      return `<button class="tx ${cancel ? 'cancel' : ''}" data-act="tx" data-id="${t.id}">
        <span class="tx-emoji">${cat.emoji}</span>
        <span class="tx-main">
          <b>${esc(t.merchant || '(가맹점 없음)')}</b>
          <span>${esc(cat.name)} · ${esc(cardInfo.short)} · ${fmtWhen(t.occurred_at)}</span>
        </span>
        <span class="tx-amt">${cancel ? '-' : ''}${won(t.amount)}</span>
      </button>`;
    })
    .join('');
}

/* ------------------------------------------------------------------ */
/* 도넛 차트                                                          */
/* ------------------------------------------------------------------ */

function donutSegments(month) {
  const byCat = new Map();
  for (const t of txsOfMonth(month)) {
    const sign = t.status === 'cancel' ? -1 : 1;
    const amount = sign * (Number(t.amount) || 0);
    if (amount <= 0) continue;
    const id = t.category || 'etc';
    byCat.set(id, (byCat.get(id) || 0) + amount);
  }
  const segs = [];
  for (const c of CATEGORIES) {
    const amount = byCat.get(c.id) || 0;
    if (amount > 0) segs.push({ id: c.id, name: c.name, emoji: c.emoji, amount, color: CAT_COLORS[c.id] || CAT_COLORS.etc });
  }
  for (const [id, amount] of byCat) {
    if (CATEGORY_MAP[id] || !(amount > 0)) continue;
    const fixed = FIXED_MAP[id];
    segs.push({ id, name: fixed ? fixed.name : '기타', emoji: fixed ? fixed.emoji : '•', amount, color: '#8E9AAF' });
  }
  segs.sort((a, b) => b.amount - a.amount);
  return { segs, total: segs.reduce((s, x) => s + x.amount, 0), count: txsOfMonth(month).length };
}

function renderDonut(month) {
  const svg = $('#donutSvg');
  const center = $('#donutCenter');
  const legend = $('#donutLegend');
  const foot = $('#donutFoot');
  $('#donutMonth').textContent = monthLabelOf(month);

  const { segs, total, count } = donutSegments(month);
  const sel = segs.find((s) => s.id === ui.donutCat) || null;
  if (!sel) ui.donutCat = null;

  if (!segs.length || total <= 0) {
    const known = txsOfMonth(month).length > 0 || Boolean(store.getBudget(month));
    svg.innerHTML = `
      <circle class="dtrack" cx="100" cy="100" r="72"></circle>
      <circle cx="100" cy="100" r="72" fill="none" stroke="var(--line)" stroke-width="26" stroke-dasharray="1 6" stroke-linecap="round"></circle>`;
    center.innerHTML = `<span class="dc-k">${monthLabelOf(month)}</span><span class="dc-v" style="font-size:15px">${known ? '🌵 지출 없음' : '기록 없음'}</span>`;
    legend.innerHTML = '';
    foot.textContent = '';
    return;
  }

  const CX = 100;
  const CY = 100;
  const R = 72;
  const C = 2 * Math.PI * R;
  const gap = segs.length > 1 ? 2.8 : 0;
  let offset = 0;
  let rings = '';
  for (const s of segs) {
    const len = (s.amount / total) * C;
    const dash = Math.max(0.6, len - gap);
    const cls = ['dseg'];
    if (sel && sel.id !== s.id) cls.push('dim');
    if (sel && sel.id === s.id) cls.push('on');
    rings += `<circle class="${cls.join(' ')}" cx="${CX}" cy="${CY}" r="${R}" stroke="${s.color}" stroke-dasharray="${dash.toFixed(2)} ${(C - dash).toFixed(2)}" stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${CX} ${CY})" data-act="donut-cat" data-cat="${s.id}"><title>${esc(s.name)} ${won(s.amount)} · ${Math.round((s.amount / total) * 100)}%</title></circle>`;
    offset += len;
  }
  svg.innerHTML = `<circle class="dtrack" cx="${CX}" cy="${CY}" r="${R}"></circle>${rings}`;

  if (sel) {
    center.innerHTML = `<span class="dc-k">${sel.emoji} ${esc(sel.name)}</span>
      <b class="dc-v">${num(sel.amount)}<i>원</i></b>
      <span class="dc-sub">전체의 ${Math.round((sel.amount / total) * 100)}%</span>`;
  } else {
    center.innerHTML = `<span class="dc-k">총 지출</span>
      <b class="dc-v">${num(total)}<i>원</i></b>
      <span class="dc-sub">${segs.length}개 항목 · ${count}건</span>`;
  }

  legend.innerHTML = segs
    .map((s) => {
      const share = Math.round((s.amount / total) * 100);
      const on = sel && sel.id === s.id;
      return `<li><button class="dlrow${on ? ' on' : ''}" data-act="donut-cat" data-cat="${s.id}" aria-pressed="${Boolean(on)}">
        <span class="dot" style="background:${s.color}"></span>
        <span class="dl-name">${s.emoji} ${esc(s.name)}</span>
        <span class="dl-amt">${num(s.amount)}원</span>
        <span class="dl-pct">${share}%</span>
      </button></li>`;
    })
    .join('');

  const zeroCats = CATEGORIES.length - segs.filter((s) => CATEGORY_MAP[s.id]).length;
  foot.textContent =
    zeroCats > 0
      ? `지출이 아직 없는 항목 ${zeroCats}개 · 항목을 누르면 비중이 강조돼요`
      : '항목을 누르면 비중이 강조돼요';
}

/* ------------------------------------------------------------------ */
/* 내역                                                               */
/* ------------------------------------------------------------------ */

function filteredTxs() {
  let list = txsOfMonth(ui.month);
  if (ui.card !== 'all') list = list.filter((t) => t.card === ui.card);
  if (ui.cat !== 'all') list = list.filter((t) => t.category === ui.cat);
  if (ui.query.trim()) {
    const q = ui.query.trim().toLowerCase();
    list = list.filter((t) =>
      `${t.merchant} ${t.memo} ${CATEGORY_MAP[t.category]?.name || ''} ${t.raw_text}`.toLowerCase().includes(q)
    );
  }
  if (ui.sort === 'amount') list = [...list].sort((a, b) => b.amount - a.amount);
  else list = [...list].sort((a, b) => new Date(b.occurred_at) - new Date(a.occurred_at));
  return list;
}

function renderChips() {
  const st = summarize(ui.month);
  const items = [{ id: 'all', short: '전체', amount: st.spent }];
  for (const id of ['woori', 'toss', 'hyundai', 'other']) {
    const amount = st.cardTotals[id] || 0;
    items.push({ id, short: CARDS[id].short, amount });
  }
  $('#cardChips').innerHTML = items
    .map(
      (it) => `<button class="chip ${ui.card === it.id ? 'active' : ''}" data-act="chip-card" data-card="${it.id}">
        ${esc(it.short)} <span>${num(it.amount)}</span></button>`
    )
    .join('');
}

function renderTx() {
  renderChips();
  const list = filteredTxs();
  const sum = list.reduce((s, t) => s + (t.status === 'cancel' ? -t.amount : t.amount), 0);
  $('#txCount').textContent = `${list.length}건`;
  $('#txSum').textContent = won(sum);

  if (!list.length) {
    $('#txList').innerHTML = `<div class="empty"><p>내역이 없습니다.</p><p class="hint">입력 탭에서 결제 문자를 붙여넣어 보세요.</p></div>`;
    return;
  }

  let html = '';
  let currentDay = '';
  for (const t of list) {
    const d = new Date(t.occurred_at);
    const key = dateKey(d);
    if (key !== currentDay) {
      currentDay = key;
      const wd = '일월화수목금토'[d.getDay()];
      html += `<div class="dayhead"><span>${d.getMonth() + 1}월 ${d.getDate()}일 (${wd})</span></div>`;
    }
    const cat = CATEGORY_MAP[t.category] || { emoji: '•', name: '기타' };
    const card = CARDS[t.card] || CARDS.other;
    const cancel = t.status === 'cancel';
    html += `<button class="tx ${cancel ? 'cancel' : ''}" data-act="tx" data-id="${t.id}">
      <span class="tx-emoji">${cat.emoji}</span>
      <span class="tx-main">
        <b>${esc(t.merchant || '(가맹점 없음)')}</b>
        <span>${esc(cat.name)} · ${esc(card.short)} · ${fmtWhen(t.occurred_at)}</span>
      </span>
      <span class="tx-amt">${cancel ? '-' : ''}${won(t.amount)}</span>
    </button>`;
  }
  $('#txList').innerHTML = html;
}

/* ------------------------------------------------------------------ */
/* 입력                                                               */
/* ------------------------------------------------------------------ */

function fillSelects() {
  const catOptions = CATEGORIES.map((c) => `<option value="${c.id}">${c.emoji} ${esc(c.name)}</option>`).join('');
  $('#mCategory').innerHTML = catOptions;
  $('#catFilter').innerHTML =
    `<option value="all">전체 항목</option>` +
    CATEGORIES.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('#mCard').innerHTML = ['woori', 'toss', 'hyundai', 'other']
    .map((id) => `<option value="${id}">${esc(CARDS[id].name)}</option>`)
    .join('');
  $('#catFilter').value = ui.cat;
}

function renderParseCard() {
  const box = $('#parseCard');
  const r = ui.parsed;
  if (!r) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  const rules = store.getMerchantRules();
  const learned = matchMerchantRule(r.merchant, rules);
  const source = learned && learned === r.category ? ' · 학습된 규칙' : classifyMerchant(r.merchant, rules) === r.category ? ' · 자동 분류' : '';
  const warn = r.warnings.length ? `<p class="warnline">${r.warnings.map((w) => `· ${esc(w)}`).join('<br>')}</p>` : '';
  box.innerHTML = `
    <div class="parse-grid">
      <label>금액<input id="pAmount" class="input" inputmode="numeric" value="${r.amount ?? ''}"></label>
      <label>가맹점<input id="pMerchant" class="input" value="${esc(r.merchant || '')}"></label>
      <label>항목<select id="pCategory" class="select">
        ${CATEGORIES.map((c) => `<option value="${c.id}" ${c.id === r.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select></label>
      <label>카드<select id="pCard" class="select">
        ${['woori', 'toss', 'hyundai', 'other'].map((id) => `<option value="${id}" ${id === r.card ? 'selected' : ''}>${esc(CARDS[id].name)}</option>`).join('')}
      </select></label>
    </div>
    <p class="parsemeta">${fmtWhen(r.occurredAt)} · ${r.status === 'cancel' ? '취소' : '승인'} · 분류 신뢰도 ${Math.round(r.confidence * 100)}%${source}</p>
    ${warn}
    <div class="btnrow">
      <button class="btn" data-act="parse-cancel">취소</button>
      <button class="btn primary" data-act="parse-save">내역에 등록</button>
    </div>`;
}

async function saveParsed() {
  const r = ui.parsed;
  if (!r) return;
  const amount = Number(String($('#pAmount').value).replace(/[^\d]/g, ''));
  if (!amount) {
    toast('금액을 확인해 주세요');
    return;
  }
  const category = $('#pCategory').value;
  const card = $('#pCard').value;
  const merchant = $('#pMerchant').value.trim();
  const corrected = Boolean(merchant) && category !== r.category;
  try {
    await store.addTx({
      occurred_at: r.occurredAt,
      amount,
      card,
      merchant,
      category,
      memo: '',
      status: r.status,
      source: 'shortcut',
      raw_text: r.rawText,
    });
    let learned = null;
    if (corrected) learned = await store.saveMerchantRule(merchant, category);
    ui.parsed = null;
    renderParseCard();
    $('#pasteBox').value = '';
    toast(
      corrected
        ? learned && !learned.saved
          ? `${won(amount)} · ${CATEGORY_MAP[category]?.name || '기타'}에 넣었어요 (다음부터 자동 분류 · 이 기기에만 기억)`
          : `${won(amount)} · ${CATEGORY_MAP[category]?.name || '기타'}에 넣었어요 (다음부터 '${merchant}' → 자동 분류)`
        : `${won(amount)} · ${CATEGORY_MAP[category]?.name || '기타'}에 넣었어요`
    );
    goTab('home');
  } catch (e) {
    toast(`저장 실패: ${e.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* 설정                                                               */
/* ------------------------------------------------------------------ */

function endpointCpu() {
  const url = (store.state.settings.url || 'https://PROJECT.supabase.co').replace(/\/+$/, '');
  return `${url}/rest/v1/rpc/ingest_card_alert`;
}

function headerJson() {
  const s = store.state.settings;
  return JSON.stringify(
    {
      apikey: s.key || 'YOUR_ANON_KEY',
      Authorization: `Bearer ${s.key || 'YOUR_ANON_KEY'}`,
      'x-app-token': s.token || 'YOUR_APP_TOKEN',
      'Content-Type': 'application/json',
    },
    null,
    2
  );
}

function syncSettingsFields() {
  const s = store.state.settings;
  const badge = $('#modeBadge');
  badge.textContent = store.state.mode === 'cloud' ? 'Supabase 연결됨' : '로컬 저장';
  badge.className = `badge ${store.state.mode === 'cloud' ? 'ok' : ''}`;
  $('#modeHelp').textContent =
    store.state.mode === 'cloud'
      ? '결제 알림이 Supabase에 쌓이고 이 앱이 10초마다 새로 받아옵니다.'
      : '지금은 이 브라우저에만 저장됩니다. Supabase를 연결하면 아이폰 단축어로 들어온 결제가 자동으로 쌓입니다.';

  for (const [sel, val] of [
    ['#sbUrl', s.url],
    ['#sbKey', s.key],
    ['#sbToken', s.token],
  ]) {
    const el = $(sel);
    if (document.activeElement !== el && el.value !== (val || '')) el.value = val || '';
  }

  const status = $('#sbStatus');
  if (ui.lastMessage) {
    status.textContent = ui.lastMessage;
    status.hidden = false;
  } else if (store.state.syncError) {
    status.textContent = store.state.syncError;
    status.hidden = false;
  } else {
    status.hidden = true;
  }

  $('#endpointText').textContent = endpointCpu();
  $('#sidStep').innerHTML = store.state.settings.url
    ? `URL: <code>${esc(endpointCpu())}</code>`
    : '먼저 Supabase를 연결하면 여기에 내 주소가 표시됩니다.';
  $('#themeSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.theme === (s.theme || 'auto')));
}

function renderShortcutBox() {
  const s = store.state.settings;
  const ready = Boolean(s.url && s.key && s.token);
  $('#shortcutHint').textContent = ready
    ? '아래 세 가지를 단축어 앱에 그대로 붙여 넣으면 끝납니다.'
    : 'Supabase 연결을 먼저 마치면 실제 주소와 키가 여기에 채워집니다.';
}

/* ------------------------------------------------------------------ */
/* 시트(수정)                                                         */
/* ------------------------------------------------------------------ */

function openSheet(html) {
  $('#sheetBody').innerHTML = html;
  $('#sheet').hidden = false;
  $('#sheetBackdrop').hidden = false;
  requestAnimationFrame(() => {
    $('#sheet').classList.add('open');
    $('#sheetBackdrop').classList.add('open');
  });
  document.body.classList.add('noscroll');
}

function closeSheet() {
  $('#sheet').classList.remove('open');
  $('#sheetBackdrop').classList.remove('open');
  document.body.classList.remove('noscroll');
  setTimeout(() => {
    $('#sheet').hidden = true;
    $('#sheetBackdrop').hidden = true;
    $('#sheetBody').innerHTML = '';
  }, 220);
}

function openTxSheet(id) {
  const t = store.state.txs.find((x) => x.id === id);
  if (!t) return;
  ui.editing = id;
  openSheet(`
    <div class="sheet-head"><h2>내역 수정</h2><button class="iconbtn" data-act="sheet-close">✕</button></div>
    <div class="form">
      <label>금액<input id="eAmount" class="input" inputmode="numeric" value="${t.amount}"></label>
      <label>가맹점<input id="eMerchant" class="input" value="${esc(t.merchant)}"></label>
      <label>항목<select id="eCategory" class="select">
        ${CATEGORIES.map((c) => `<option value="${c.id}" ${c.id === t.category ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
      </select></label>
      <label>카드<select id="eCard" class="select">
        ${['woori', 'toss', 'hyundai', 'other'].map((id2) => `<option value="${id2}" ${id2 === t.card ? 'selected' : ''}>${esc(CARDS[id2].name)}</option>`).join('')}
      </select></label>
      <label>일시<input id="eWhen" class="input" type="datetime-local" value="${toLocalInput(t.occurred_at)}"></label>
      <label>메모<input id="eMemo" class="input" value="${esc(t.memo)}"></label>
      <label class="row-inline"><input id="eCancel" type="checkbox" ${t.status === 'cancel' ? 'checked' : ''}> 취소·환불 건</label>
      ${t.raw_text ? `<details class="raw"><summary>결제 문자 원문</summary><pre>${esc(t.raw_text)}</pre></details>` : ''}
    </div>
    <div class="btnrow">
      <button class="btn danger" data-act="tx-delete">삭제</button>
      <button class="btn primary grow" data-act="tx-save">저장</button>
    </div>`);
}

async function saveTxSheet() {
  const id = ui.editing;
  if (!id) return;
  const before = store.state.txs.find((x) => x.id === id);
  const prevCategory = before ? before.category : '';
  const amount = Number(String($('#eAmount').value).replace(/[^\d]/g, ''));
  if (!amount) {
    toast('금액을 확인해 주세요');
    return;
  }
  const merchant = $('#eMerchant').value.trim();
  const category = $('#eCategory').value;
  try {
    await store.updateTx(id, {
      amount,
      merchant,
      category,
      card: $('#eCard').value,
      occurred_at: fromLocalInput($('#eWhen').value),
      memo: $('#eMemo').value.trim(),
      status: $('#eCancel').checked ? 'cancel' : 'approval',
    });
    // 항목을 바꿨으면 그 가맹점은 다음부터 이 항목으로 자동 분류한다
    const corrected = Boolean(merchant) && category !== prevCategory;
    let learned = null;
    if (corrected) learned = await store.saveMerchantRule(merchant, category);
    closeSheet();
    if (corrected) {
      toast(
        learned && !learned.saved
          ? `수정했어요 (이 기기에만 기억 — 클라우드 규칙 저장 실패)`
          : `수정했어요 (다음부터 '${merchant}' → 항목 자동 분류)`
      );
    } else {
      toast('수정했어요');
    }
  } catch (e) {
    toast(`저장 실패: ${e.message}`);
  }
}

async function deleteTxSheet() {
  const id = ui.editing;
  if (!id) return;
  if (!window.confirm('이 내역을 삭제할까요?')) return;
  try {
    await store.deleteTx(id);
    closeSheet();
    toast('삭제했어요');
  } catch (e) {
    toast(`삭제 실패: ${e.message}`);
  }
}

function openBudgetSheet() {
  const budget = store.getBudget(ui.month) || {};
  openSheet(`
    <div class="sheet-head"><h2>${esc(monthLabelOf(ui.month))} 항목 예산</h2><button class="iconbtn" data-act="sheet-close">✕</button></div>
    <p class="hint">금액을 바꾸면 바로 반영됩니다.</p>
    <div class="form budgetform">
      ${CATEGORIES.map(
        (c) => `<label class="budgetrow"><span>${c.emoji} ${esc(c.name)}</span>
          <input class="input num" data-budget="${c.id}" inputmode="numeric" value="${budget[c.id] ?? 0}"></label>`
      ).join('')}
    </div>
    <div class="btnrow"><button class="btn primary grow" data-act="budget-save">저장</button></div>`);
}

async function saveBudgetSheet() {
  const inputs = $$('[data-budget]');
  try {
    for (const el of inputs) {
      const id = el.dataset.budget;
      const value = Number(String(el.value).replace(/[^\d]/g, '')) || 0;
      const current = store.getBudget(ui.month)?.[id] ?? 0;
      if (value !== current) await store.setBudget(ui.month, id, value);
    }
    closeSheet();
    toast('예산을 저장했어요');
  } catch (e) {
    toast(`저장 실패: ${e.message}`);
  }
}

function openFixedSheet(id) {
  const item = FIXED_MAP[id];
  if (!item) return;
  const budget = store.getBudget(ui.month) || {};
  openSheet(`
    <div class="sheet-head"><h2>${esc(item.name)}</h2><button class="iconbtn" data-act="sheet-close">✕</button></div>
    <p class="hint">${esc(item.due)} · ${esc(item.note)}</p>
    <div class="form">
      <label>금액<input id="fAmount" class="input" inputmode="numeric" value="${budget[id] ?? 0}"></label>
    </div>
    <div class="btnrow"><button class="btn primary grow" data-act="fixed-save" data-fixed="${id}">저장</button></div>`);
}

async function saveFixedSheet(id) {
  const value = Number(String($('#fAmount').value).replace(/[^\d]/g, '')) || 0;
  try {
    await store.setBudget(ui.month, id, value);
    closeSheet();
    toast('저장했어요');
  } catch (e) {
    toast(`저장 실패: ${e.message}`);
  }
}

/* ------------------------------------------------------------------ */
/* CSV                                                                */
/* ------------------------------------------------------------------ */

function downloadCsv() {
  const list = filteredTxs();
  if (!list.length) {
    toast('내보낼 내역이 없습니다');
    return;
  }
  const csv = store.toCsv(list);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `카드가계부_${ui.month}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast(`${list.length}건 CSV 저장`);
}

/* ------------------------------------------------------------------ */
/* 이벤트                                                             */
/* ------------------------------------------------------------------ */

async function handleConnect() {
  const url = $('#sbUrl').value.trim();
  const key = $('#sbKey').value.trim();
  const token = $('#sbToken').value.trim();
  ui.lastMessage = '연결 확인 중…';
  syncSettingsFields();
  const res = await store.connect({ url, key, token });
  if (!res.ok) {
    ui.lastMessage = res.message;
    syncSettingsFields();
    toast('연결 실패');
    return;
  }
  const month = ui.month;
  const budget = store.getBudget(month);
  const remoteEmpty = store.state.txs.length === 0;
  ui.lastMessage = remoteEmpty
    ? '연결됐습니다. 클라우드가 비어 있어 지금 내역을 올릴 수 있어요.'
    : '연결됐습니다.';
  syncSettingsFields();
  renderAll();
  if (!budget) {
    try {
      await store.ensureBudget(month, DEFAULT_BUDGET);
    } catch {
      /* 무시 */
    }
  }
  if (remoteEmpty && window.confirm('클라우드가 비어 있습니다. 이 기기의 내역·예산을 올릴까요?')) {
    try {
      const r = await store.uploadLocal();
      toast(`내역 ${r.txs}건 · 예산 ${r.budgets}개 올렸어요`);
      ui.lastMessage = `내역 ${r.txs}건 · 예산 ${r.budgets}개 업로드 완료`;
    } catch (e) {
      ui.lastMessage = `업로드 실패: ${e.message}`;
      toast('업로드 실패');
    }
    syncSettingsFields();
  }
}

const actions = {
  tab: (el) => goTab(el.dataset.tab),
  goto: (el) => goTab(el.dataset.tab),
  month: (el) => {
    const [y, m] = ui.month.split('-').map(Number);
    const d = new Date(y, m - 1 + Number(el.dataset.dir), 1);
    ui.month = store.monthKey(d);
    ui.calMonth = ui.month;
    syncCalSel();
    store.saveSettings({ month: ui.month });
    renderAll();
  },
  'cal-month': (el) => {
    ui.calMonth = monthAdd(ui.calMonth || ui.month, Number(el.dataset.dir));
    syncCalSel();
    renderCalendar();
    renderHeader();
  },
  'cal-day': (el) => {
    const key = el.dataset.key;
    ui.calSel = ui.calSel === key ? null : key;
    renderCalendar();
  },
  'donut-cat': (el) => {
    const id = el.dataset.cat;
    ui.donutCat = ui.donutCat === id ? null : id;
    renderDonut(ui.calMonth || ui.month);
  },
  theme: () => {
    const order = ['auto', 'light', 'dark'];
    const cur = store.state.settings.theme || 'auto';
    const next = order[(order.indexOf(cur) + 1) % order.length];
    store.saveSettings({ theme: next });
    applyTheme();
    syncSettingsFields();
    toast(next === 'auto' ? '시스템 설정을 따릅니다' : next === 'dark' ? '다크 모드' : '라이트 모드');
  },
  'theme-set': (el) => {
    store.saveSettings({ theme: el.dataset.theme });
    applyTheme();
    syncSettingsFields();
  },
  template: async () => {
    try {
      await store.ensureBudget(ui.month, DEFAULT_BUDGET);
      toast('12월 예산안을 넣었어요');
      renderAll();
    } catch (e) {
      toast(`실패: ${e.message}`);
    }
  },
  card: (el) => {
    ui.card = el.dataset.card;
    ui.cat = 'all';
    $('#catFilter').value = 'all';
    goTab('tx');
    renderTx();
  },
  'chip-card': (el) => {
    ui.card = el.dataset.card;
    renderTx();
  },
  cat: (el) => {
    ui.cat = el.dataset.cat;
    ui.card = 'all';
    $('#catFilter').value = ui.cat;
    goTab('tx');
    renderTx();
  },
  fixed: (el) => openFixedSheet(el.dataset.fixed),
  'fixed-save': (el) => saveFixedSheet(el.dataset.fixed),
  budget: () => openBudgetSheet(),
  'budget-save': () => saveBudgetSheet(),
  tx: (el) => openTxSheet(el.dataset.id),
  'tx-save': () => saveTxSheet(),
  'tx-delete': () => deleteTxSheet(),
  'sheet-close': () => closeSheet(),
  csv: () => downloadCsv(),
  sample: () => {
    const s = SAMPLES[Math.floor(Math.random() * SAMPLES.length)];
    $('#pasteBox').value = s.text;
    toast(`${s.label} 예시`);
  },
  parse: () => {
    const text = $('#pasteBox').value;
    if (!text.trim()) {
      toast('결제 문자를 붙여넣어 주세요');
      return;
    }
    const r = parseCardText(text, new Date(), store.getMerchantRules());
    ui.parsed = r;
    renderParseCard();
    if (!r.amount) toast('금액을 찾지 못했어요 — 직접 입력해 주세요');
  },
  'parse-cancel': () => {
    ui.parsed = null;
    renderParseCard();
  },
  'parse-save': () => saveParsed(),
  'sb-connect': () => handleConnect(),
  'sb-off': () => {
    store.disconnect();
    ui.lastMessage = '로컬 저장으로 바꿨습니다.';
    syncSettingsFields();
    renderAll();
    toast('연결을 해제했어요');
  },
  upload: async () => {
    try {
      const r = await store.uploadLocal();
      ui.lastMessage = `내역 ${r.txs}건 · 예산 ${r.budgets}개 올렸어요`;
      syncSettingsFields();
      toast('업로드 완료');
    } catch (e) {
      ui.lastMessage = `업로드 실패: ${e.message}`;
      syncSettingsFields();
      toast('업로드 실패');
    }
  },
  'copy-sql': async () => {
    try {
      const res = await fetch('supabase/schema.sql', { cache: 'no-store' });
      await copy(await res.text(), 'schema.sql을 복사했어요');
    } catch {
      toast('schema.sql을 열어 복사해 주세요');
    }
  },
  'copy-endpoint': () => copy(endpointCpu(), 'URL을 복사했어요'),
  'copy-headers': () => copy(headerJson(), '헤더를 복사했어요'),
  'copy-body': () => copy('{"raw_text": "{{단축어 입력}}"}', '본문을 복사했어요'),
  'test-sample': () => {
    $('#testBox').value = SAMPLES[0].text;
  },
  'test-parse': () => {
    const text = $('#testBox').value.trim();
    if (!text) {
      toast('문자를 붙여넣어 주세요');
      return;
    }
    const rules = store.getMerchantRules();
    const r = parseCardText(text, new Date(), rules);
    $('#testOut').textContent = JSON.stringify(
      {
        ok: r.ok,
        amount: r.amount,
        card: CARDS[r.card].name,
        merchant: r.merchant,
        category: CATEGORY_MAP[r.category]?.name || r.category,
        learned_rule: matchMerchantRule(r.merchant, rules) || null,
        occurred_at: r.occurredAt,
        status: r.status,
        confidence: r.confidence,
        warnings: r.warnings,
      },
      null,
      2
    );
  },
  'hide-hint': () => {
    try {
      localStorage.setItem('cbl.hint.v1', 'closed');
    } catch {
      /* 무시 */
    }
    $('#installHint').hidden = true;
  },
  reset: async () => {
    if (!window.confirm('12월 초기 데이터(내역 3건)로 되돌릴까요? 직접 추가한 내역은 지워집니다.')) return;
    try {
      await store.resetToSeed();
      toast('초기 데이터로 되돌렸어요');
      renderAll();
    } catch (e) {
      toast(`실패: ${e.message}`);
    }
  },
};

function bindEvents() {
  document.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]');
    if (!el) return;
    const fn = actions[el.dataset.act];
    if (!fn) return;
    e.preventDefault();
    fn(el);
  });

  $('#sheetBackdrop').addEventListener('click', closeSheet);

  $('#searchInput').addEventListener('input', (e) => {
    ui.query = e.target.value;
    renderTx();
  });

  $('#catFilter').addEventListener('change', (e) => {
    ui.cat = e.target.value;
    renderTx();
  });

  $('#sortSelect').addEventListener('change', (e) => {
    ui.sort = e.target.value;
    renderTx();
  });

  $('#manualForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const amount = Number(String($('#mAmount').value).replace(/[^\d]/g, ''));
    if (!amount) {
      toast('금액을 입력해 주세요');
      return;
    }
    try {
      await store.addTx({
        occurred_at: fromLocalInput($('#mWhen').value || toLocalInput(new Date().toISOString())),
        amount,
        merchant: $('#mMerchant').value.trim(),
        category: $('#mCategory').value,
        card: $('#mCard').value,
        memo: $('#mMemo').value.trim(),
        status: 'approval',
        source: 'manual',
      });
      $('#mAmount').value = '';
      $('#mMerchant').value = '';
      $('#mMemo').value = '';
      toast('등록했어요');
      renderAll();
      goTab('home');
    } catch (err) {
      toast(`저장 실패: ${err.message}`);
    }
  });

  window.addEventListener('hashchange', () => {
    const tab = location.hash.replace('#', '');
    if (['home', 'calendar', 'tx', 'add', 'settings'].includes(tab) && tab !== ui.tab) goTab(tab);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') renderHeader();
  });
}

/* ------------------------------------------------------------------ */
/* 렌더                                                               */
/* ------------------------------------------------------------------ */

function renderAll() {
  applyTheme();
  renderHeader();
  renderHome();
  renderCalendar();
  renderTx();
  renderNav();
  if (ui.tab === 'settings') syncSettingsFields();
  renderShortcutBox();
}

async function boot() {
  bindEvents();
  fillSelects();
  $('#mWhen').value = toLocalInput(new Date().toISOString());
  $('#testBox').value = SAMPLES[0].text;

  await store.init();
  ui.month = store.state.settings.month || store.monthKey();
  ui.calMonth = ui.month;
  syncCalSel();
  store.subscribe(renderAll);

  const tab = location.hash.replace('#', '');
  goTab(['home', 'calendar', 'tx', 'add', 'settings'].includes(tab) ? tab : 'home');

  // 아이폰 Safari에서 홈 화면에 담기 전에 한 번만 안내
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) && navigator.maxTouchPoints > 0;
  const standalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  let hintClosed = false;
  try {
    hintClosed = localStorage.getItem('cbl.hint.v1') === 'closed';
  } catch {
    /* 무시 */
  }
  if (isIOS && !standalone && !hintClosed) $('#installHint').hidden = false;
  renderAll();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js?v=13').catch(() => {});
  }

  // 디버그·검증용 훅 (앱 동작에는 영향 없음)
  window.CBL = { parseCardText, classifyMerchant, matchMerchantRule, store, ui, renderAll, renderCalendar, renderDonut, shortWon, daySums, goTab };
}

boot();
