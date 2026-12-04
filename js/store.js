/**
 * 저장소 — 로컬(localStorage) 즉시 동작 + Supabase REST 동기화(Dual Mode)
 *
 * 로컬 모드: 브라우저에 바로 저장. 설정 없이도 12월 예산과 기존 지출로 즉시 사용 가능.
 * 클라우드 모드: Supabase Project URL + Anon Key + 앱 토큰으로 REST 동기화.
 *   - 앱 토큰(x-app-token)은 schema.sql의 RLS 정책이 검사한다.
 *   - 처음 연결할 때 앱이 토큰을 만들어 claim_app_token RPC로 등록한다.
 */

import { DEFAULT_BUDGET, CATEGORIES, FIXED_ITEMS, CARDS, catName } from './parser.js?v=14';

const LS = {
  settings: 'cbl.settings.v1',
  tx: 'cbl.tx.v1',
  budgets: 'cbl.budgets.v1',
  rules: 'cbl.merchantRules.v1',
};

const listeners = new Set();

/** 연결 직후 클라우드가 비어 있을 때 되돌릴 이 기기 데이터 */
let localBackup = null;

export const state = {
  settings: {
    url: '',
    key: '',
    token: '',
    realtime: false,
    theme: 'auto',
    month: '', // 'YYYY-MM'
  },
  txs: [],
  budgets: {}, // { 'YYYY-MM': { categoryId: amount } }
  merchantRules: [], // [{ merchant, category, updated_at }] — 가맹점별 학습된 항목
  mode: 'local',
  lastSync: null,
  syncError: '',
  busy: false,
};

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
function emit() {
  for (const fn of listeners) {
    try {
      fn();
    } catch (e) {
      console.error(e);
    }
  }
}

/* ------------------------------------------------------------------ */
/* 초기 데이터 (2026년 12월 확정 예산 + 12/1 기지출 3건)              */
/* ------------------------------------------------------------------ */

export const SEED_MONTH = '2026-12';

const SEED_TX = [
  {
    id: '3f1c2a90-0001-4c00-9a00-000000000001',
    occurred_at: '2026-12-01T12:00:00+09:00',
    amount: 17100,
    card: 'toss',
    merchant: '커피빈',
    category: 'cafe',
    memo: '토스 체크카드 확인서 반영 (결제 시각 미상)',
    status: 'approval',
    source: 'seed',
    raw_text: '',
  },
  {
    id: '3f1c2a90-0002-4c00-9a00-000000000002',
    occurred_at: '2026-12-01T13:41:00+09:00',
    amount: 20226,
    card: 'other',
    merchant: '디트릭스',
    category: 'leisure',
    memo: '영화예매 — 네이버페이 포인트 1,774원 + 카드 간편결제',
    status: 'approval',
    source: 'seed',
    raw_text: '',
  },
  {
    id: '3f1c2a90-0003-4c00-9a00-000000000003',
    occurred_at: '2026-12-01T17:54:00+09:00',
    amount: 11000,
    card: 'other',
    merchant: '디트릭스',
    category: 'leisure',
    memo: 'G12 1석 추가 예매 — 카카오페이',
    status: 'approval',
    source: 'seed',
    raw_text: '',
  },
];

export function seedBudgets() {
  return { [SEED_MONTH]: { ...DEFAULT_BUDGET } };
}

/* ------------------------------------------------------------------ */
/* 유틸                                                               */
/* ------------------------------------------------------------------ */

export function uid() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  const b = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 16; i += 1) b[i] = Math.floor(Math.random() * 256);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function randomToken() {
  const b = new Uint8Array(24);
  crypto.getRandomValues(b);
  return 'cbl_' + [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export function monthKey(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function readJSON(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v ? JSON.parse(v) : fallback;
  } catch {
    return fallback;
  }
}
function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('저장 실패', e);
  }
}

function loadLocal() {
  state.settings = { ...state.settings, ...readJSON(LS.settings, {}) };
  const tx = readJSON(LS.tx, null);
  const budgets = readJSON(LS.budgets, null);
  const rules = readJSON(LS.rules, null);
  state.txs = Array.isArray(tx) ? tx : SEED_TX.map((t) => ({ ...t }));
  state.budgets = budgets && typeof budgets === 'object' ? budgets : seedBudgets();
  state.merchantRules = Array.isArray(rules) ? rules.filter((r) => r && r.merchant && r.category) : [];
  if (!Array.isArray(tx)) persistLocal();
}

function persistLocal() {
  writeJSON(LS.tx, state.txs);
  writeJSON(LS.budgets, state.budgets);
  writeJSON(LS.rules, state.merchantRules);
}

export function saveSettings(patch) {
  state.settings = { ...state.settings, ...patch };
  writeJSON(LS.settings, state.settings);
  emit();
}

export function mode() {
  return state.mode;
}

/* ------------------------------------------------------------------ */
/* Supabase REST                                                      */
/* ------------------------------------------------------------------ */

function sbUrl(path) {
  return `${(state.settings.url || '').replace(/\/+$/, '')}/rest/v1/${path}`;
}

async function sb(path, { method = 'GET', body, prefer } = {}) {
  const s = state.settings;
  if (!s.url || !s.key) throw new Error('Supabase URL과 Anon Key를 먼저 입력하세요.');
  const headers = {
    apikey: s.key,
    Authorization: `Bearer ${s.key}`,
    'Content-Type': 'application/json',
  };
  if (s.token) headers['x-app-token'] = s.token;
  if (prefer) headers.Prefer = prefer;

  let res;
  try {
    res = await fetch(sbUrl(path), {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (e) {
    const err = new Error('네트워크 오류: Supabase에 연결하지 못했습니다.');
    err.cause = e;
    throw err;
  }
  const text = await res.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!res.ok) {
    const msg = (data && (data.message || data.hint)) || `HTTP ${res.status}`;
    const err = new Error(msg);
    err.status = res.status;
    err.code = data && data.code;
    throw err;
  }
  return data;
}

function normalizeRow(r) {
  return {
    id: r.id,
    occurred_at: r.occurred_at,
    amount: Number(r.amount) || 0,
    card: r.card || 'other',
    merchant: r.merchant || '',
    category: r.category || 'etc',
    memo: r.memo || '',
    status: r.status || 'approval',
    source: r.source || 'manual',
    raw_text: r.raw_text || '',
    created_at: r.created_at || new Date().toISOString(),
  };
}

function rowsToBudgets(rows) {
  const out = {};
  for (const r of rows) {
    if (!out[r.month]) out[r.month] = {};
    out[r.month][r.category] = Number(r.amount) || 0;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 연결 테스트 / 연결                                                 */
/* ------------------------------------------------------------------ */

function friendlyError(e) {
  const msg = String(e.message || e);
  if (/relation .* does not exist|Could not find the table/i.test(msg)) {
    return '테이블이 없습니다. Supabase SQL Editor에서 supabase/schema.sql을 먼저 실행하세요.';
  }
  if (/Could not find the function/i.test(msg)) {
    return 'schema.sql의 함수(claim_app_token, ingest_card_alert)가 없습니다. SQL을 다시 실행하세요.';
  }
  if (/row-level security|permission denied|JWT/i.test(msg)) {
    return '앱 토큰이 맞지 않거나 RLS 정책이 없습니다. 토큰을 확인하거나 schema.sql을 다시 실행하세요.';
  }
  if (/Invalid API key|apikey/i.test(msg)) return 'Anon Key가 올바르지 않습니다.';
  if (/Failed to fetch|네트워크/.test(msg)) return 'Project URL을 확인하세요. Supabase에 연결하지 못했습니다.';
  return msg;
}

/**
 * 연결을 시험한다. 성공하면 토큰까지 확정해 돌려준다.
 * @returns {Promise<{ok:boolean, token?:string, message:string}>}
 */
export async function testConnection({ url, key, token }) {
  const backup = { ...state.settings };
  state.settings = {
    ...state.settings,
    url: String(url || '').trim().replace(/\/+$/, ''),
    key: String(key || '').trim(),
    token: String(token || '').trim(),
  };
  try {
    if (!state.settings.url || !state.settings.key) throw new Error('Project URL과 Anon Key를 입력하세요.');
    if (!/^https?:\/\//.test(state.settings.url)) throw new Error('Project URL은 https://로 시작해야 합니다.');

    await sb('transactions?select=id&limit=1');

    // 토큰은 항상 claim으로 확인한다.
    //  - 처음 연결: 새 토큰을 만들어 등록
    //  - 같은 프로젝트 재연결: 기존 토큰이 그대로 통과
    //  - 다른 프로젝트에 남은 토큰: claim이 false → 아래 쓰기 점검에서 안내
    const wanted = state.settings.token || randomToken();
    const claimed = await sb('rpc/claim_app_token', { method: 'POST', body: { p_token: wanted } });
    if (claimed === true) {
      state.settings.token = wanted;
    } else if (!state.settings.token) {
      throw new Error('이미 앱 토큰이 등록돼 있습니다. 기존 토큰을 입력하거나 Supabase에서 delete from app_secrets; 를 실행하세요.');
    }

    const probe = {
      occurred_at: new Date().toISOString(),
      amount: 0,
      card: 'other',
      merchant: '연결 테스트',
      category: 'etc',
      memo: '연결 테스트 — 자동 삭제',
      status: 'approval',
      source: 'probe',
      raw_text: '',
    };
    let probeId = null;
    try {
      const inserted = await sb('transactions', { method: 'POST', body: probe, prefer: 'return=representation' });
      probeId = Array.isArray(inserted) && inserted[0] ? inserted[0].id : null;
    } catch (e) {
      const msg = friendlyError(e);
      throw new Error(
        /앱 토큰이 맞지 않거나/.test(msg) && state.settings.token
          ? '앱 토큰이 맞지 않습니다. 다른 프로젝트에 연결한다면 앱 토큰 칸을 비우고 다시 시도하세요.'
          : msg
      );
    } finally {
      if (probeId) {
        try {
          await sb(`transactions?id=eq.${probeId}`, { method: 'DELETE' });
        } catch {
          /* 남아도 source='probe'로 구분된다 */
        }
      }
    }

    return { ok: true, token: state.settings.token, message: '연결됨 · 읽기/쓰기 권한 확인' };
  } catch (e) {
    state.settings = backup;
    return { ok: false, message: friendlyError(e) };
  }
}

export async function connect({ url, key, token }) {
  const test = await testConnection({ url, key, token });
  if (!test.ok) return test;
  // 클라우드가 비어 있을 때를 대비해 지금 이 기기의 데이터를 잡아 둔다
  localBackup = {
    txs: state.txs.map((t) => ({ ...t })),
    budgets: JSON.parse(JSON.stringify(state.budgets)),
  };
  state.settings = {
    ...state.settings,
    url: String(url).trim().replace(/\/+$/, ''),
    key: String(key).trim(),
    token: test.token,
  };
  state.mode = 'cloud';
  writeJSON(LS.settings, state.settings);
  try {
    await refresh();
  } catch (e) {
    state.syncError = friendlyError(e);
  }
  emit();
  return { ok: true, message: '연결됨' };
}

export function disconnect() {
  state.mode = 'local';
  state.syncError = '';
  // 토큰은 남겨 둔다(같은 프로젝트에 다시 연결할 때 그대로 쓰인다)
  state.settings = { ...state.settings, url: '', key: '' };
  writeJSON(LS.settings, state.settings);
  emit();
}

/* ------------------------------------------------------------------ */
/* 읽기                                                               */
/* ------------------------------------------------------------------ */

export async function refresh() {
  if (state.mode !== 'cloud') return;
  state.busy = true;
  emit();
  try {
    const [txs, budgets, rules] = await Promise.all([
      sb('transactions?select=*&order=occurred_at.desc&limit=2000'),
      sb('budgets?select=*'),
      // 예전 스키마(merchant_rules 없음)에서도 나머지 동기화는 계속되게 한다
      sb('merchant_rules?select=*').catch(() => null),
    ]);
    state.txs = (txs || []).filter((r) => r.source !== 'probe').map(normalizeRow);
    state.budgets = rowsToBudgets(budgets || []);
    if (Array.isArray(rules)) {
      state.merchantRules = rules
        .filter((r) => r && r.merchant && r.category)
        .map((r) => ({ merchant: r.merchant, category: r.category, updated_at: r.updated_at || null }));
    }
    state.lastSync = new Date().toISOString();
    state.syncError = '';
    // 클라우드가 비어 있으면 로컬 데이터를 지우지 않는다(연결 직후 업로드 대비)
    if (state.txs.length || Object.keys(state.budgets).length) persistLocal();
  } catch (e) {
    state.syncError = friendlyError(e);
    throw e;
  } finally {
    state.busy = false;
    emit();
  }
}

/* ------------------------------------------------------------------ */
/* 쓰기                                                               */
/* ------------------------------------------------------------------ */

function prepare(tx) {
  return {
    id: tx.id || uid(),
    occurred_at: tx.occurred_at || new Date().toISOString(),
    amount: Math.max(0, Math.round(Number(tx.amount) || 0)),
    card: tx.card || 'other',
    merchant: (tx.merchant || '').trim(),
    category: tx.category || 'etc',
    memo: (tx.memo || '').trim(),
    status: tx.status === 'cancel' ? 'cancel' : 'approval',
    source: tx.source || 'manual',
    raw_text: tx.raw_text || '',
    created_at: tx.created_at || new Date().toISOString(),
  };
}

export async function addTx(tx) {
  const row = prepare(tx);
  if (state.mode === 'cloud') {
    const saved = await sb('transactions', { method: 'POST', body: row, prefer: 'return=representation' });
    const out = Array.isArray(saved) && saved[0] ? normalizeRow(saved[0]) : row;
    state.txs = [out, ...state.txs];
  } else {
    state.txs = [row, ...state.txs];
    persistLocal();
  }
  emit();
  return row;
}

export async function updateTx(id, patch) {
  const current = state.txs.find((t) => t.id === id);
  if (!current) throw new Error('내역을 찾을 수 없습니다.');
  const merged = prepare({ ...current, ...patch, id });
  if (state.mode === 'cloud') {
    const saved = await sb(`transactions?id=eq.${id}`, { method: 'PATCH', body: merged, prefer: 'return=representation' });
    const out = Array.isArray(saved) && saved[0] ? normalizeRow(saved[0]) : merged;
    state.txs = state.txs.map((t) => (t.id === id ? out : t));
  } else {
    state.txs = state.txs.map((t) => (t.id === id ? merged : t));
    persistLocal();
  }
  emit();
  return merged;
}

export async function deleteTx(id) {
  if (state.mode === 'cloud') await sb(`transactions?id=eq.${id}`, { method: 'DELETE' });
  state.txs = state.txs.filter((t) => t.id !== id);
  if (state.mode !== 'cloud') persistLocal();
  emit();
}

/* ------------------------------------------------------------------ */
/* 가맹점 학습 규칙                                                    */
/* ------------------------------------------------------------------ */

export function getMerchantRules() {
  return state.merchantRules;
}

/**
 * 가맹점 → 항목 규칙을 기억한다. 이 기기에 먼저 쓰고, 클라우드면 merchant_rules에도 upsert.
 * @returns {Promise<{merchant:string, category:string, saved:boolean, error?:string}>}
 */
export async function saveMerchantRule(merchant, category) {
  const m = String(merchant || '').trim();
  const c = String(category || '').trim();
  if (!m || !c) return { merchant: m, category: c, saved: false };

  const rule = { merchant: m, category: c, updated_at: new Date().toISOString() };
  state.merchantRules = [
    rule,
    ...state.merchantRules.filter((r) => String((r && r.merchant) || '').trim().toLowerCase() !== m.toLowerCase()),
  ];
  writeJSON(LS.rules, state.merchantRules);
  emit();

  if (state.mode !== 'cloud') return { ...rule, saved: true };

  try {
    await sb('merchant_rules?on_conflict=merchant', {
      method: 'POST',
      body: [{ merchant: m, category: c, updated_at: rule.updated_at }],
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
    return { ...rule, saved: true };
  } catch (e) {
    // 학습 규칙 저장이 실패해도 수정 자체는 살린다. 이 기기에는 이미 기억해 두었다.
    console.warn('학습 규칙 저장 실패', e);
    return { ...rule, saved: false, error: friendlyError(e) };
  }
}

export function getBudget(month) {
  return state.budgets[month] || null;
}

export async function setBudget(month, category, amount) {
  const value = Math.max(0, Math.round(Number(amount) || 0));
  if (!state.budgets[month]) state.budgets[month] = {};
  state.budgets[month][category] = value;
  if (state.mode === 'cloud') {
    await sb('budgets?on_conflict=month,category', {
      method: 'POST',
      body: [{ month, category, amount: value }],
      prefer: 'resolution=merge-duplicates,return=representation',
    });
  } else {
    persistLocal();
  }
  emit();
}

export async function ensureBudget(month, template) {
  const base = { ...template };
  if (state.mode === 'cloud') {
    const rows = Object.entries(base).map(([category, amount]) => ({ month, category, amount }));
    await sb('budgets?on_conflict=month,category', {
      method: 'POST',
      body: rows,
      prefer: 'resolution=merge-duplicates,return=representation',
    });
    await refresh();
  } else {
    state.budgets[month] = base;
    persistLocal();
    emit();
  }
}

/** 로컬에 있는 내역·예산을 클라우드로 올린다(처음 연결할 때). */
export async function uploadLocal() {
  if (state.mode !== 'cloud') throw new Error('먼저 Supabase에 연결하세요.');

  const byId = new Map();
  for (const t of [...(localBackup ? localBackup.txs : []), ...state.txs]) byId.set(t.id, t);
  const txs = [...byId.values()].map((t) => prepare(t));

  const mergedBudgets = { ...(localBackup ? localBackup.budgets : {}) };
  for (const [month, cats] of Object.entries(state.budgets)) {
    mergedBudgets[month] = { ...(mergedBudgets[month] || {}), ...cats };
  }
  const budgetRows = [];
  for (const [month, cats] of Object.entries(mergedBudgets)) {
    for (const [category, amount] of Object.entries(cats)) budgetRows.push({ month, category, amount });
  }
  if (txs.length) {
    await sb('transactions?on_conflict=id', {
      method: 'POST',
      body: txs,
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }
  if (budgetRows.length) {
    await sb('budgets?on_conflict=month,category', {
      method: 'POST',
      body: budgetRows,
      prefer: 'resolution=merge-duplicates,return=minimal',
    });
  }
  localBackup = null;
  await refresh();
  return { txs: txs.length, budgets: budgetRows.length };
}

export async function resetToSeed() {
  if (state.mode === 'cloud') {
    await sb('transactions?source=eq.seed', { method: 'DELETE' });
    await refresh();
    return;
  }
  state.txs = SEED_TX.map((t) => ({ ...t }));
  state.budgets = { ...state.budgets, ...seedBudgets() };
  persistLocal();
  emit();
}

export async function clearAll() {
  if (state.mode === 'cloud') {
    await sb('transactions?id=not.is.null', { method: 'DELETE' });
    await refresh();
    return;
  }
  state.txs = [];
  persistLocal();
  emit();
}

/* ------------------------------------------------------------------ */
/* CSV                                                                */
/* ------------------------------------------------------------------ */

const CSV_HEADERS = ['결제일시', '카드', '가맹점', '항목', '금액', '상태', '메모', '원문'];

function csvCell(v) {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(txs) {
  const lines = [CSV_HEADERS.join(',')];
  for (const t of txs) {
    const d = new Date(t.occurred_at);
    const when = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    lines.push(
      [
        when,
        CARDS[t.card]?.name || '기타 카드',
        t.merchant,
        catName(t.category),
        t.amount,
        t.status === 'cancel' ? '취소' : '승인',
        t.memo,
        t.raw_text,
      ]
        .map(csvCell)
        .join(',')
    );
  }
  return '\ufeff' + lines.join('\r\n');
}

/* ------------------------------------------------------------------ */
/* 초기화                                                             */
/* ------------------------------------------------------------------ */

export async function init() {
  loadLocal();
  const s = state.settings;
  if (!s.month) saveSettings({ month: monthKey() });
  if (s.url && s.key) {
    state.mode = 'cloud';
    try {
      await refresh();
    } catch {
      /* 캐시로 계속 동작 */
    }
  }
  emit();
  installAutoRefresh();
}

let timer = null;
export function installAutoRefresh() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    if (state.mode === 'cloud' && !state.busy && document.visibilityState === 'visible') {
      refresh().catch(() => {});
    }
  }, 10000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.mode === 'cloud') refresh().catch(() => {});
  });
}

export const SEED_TRANSACTIONS = SEED_TX;
export const CATEGORY_LIST = CATEGORIES;
export const FIXED_LIST = FIXED_ITEMS;
