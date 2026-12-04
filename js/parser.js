/**
 * 한국 카드·계좌 결제 문자/알림 파서 (우리카드 · 토스뱅크 · 현대카드 · KB국민 + 기타)
 * - 아이폰 단축어가 넘겨주는 알림/문자 원문(raw_text)을 금액·카드·가맹점·일시로 나눈다.
 * - 가맹점명을 보고 14개 예산 항목으로 자동 분류한다.
 */

export const CARDS = {
  woori: { id: 'woori', name: '우리카드', short: '우리', color: '#0B4FBF' },
  toss: { id: 'toss', name: '토스뱅크', short: '토스', color: '#3182F6' },
  hyundai: { id: 'hyundai', name: '현대카드', short: '현대', color: '#00A5A8' },
  kb: { id: 'kb', name: 'KB국민', short: '국민', color: '#F5A600' },
  other: { id: 'other', name: '기타 카드', short: '기타', color: '#8B95A1' },
};

export const CARD_ORDER = ['all', 'woori', 'toss', 'hyundai', 'kb', 'other'];

/** 필터·선택 상자에 쓰는 카드 목록 ('all' 제외) */
export const CARD_IDS = CARD_ORDER.filter((id) => id !== 'all');

/** 2026년 12월 확정 예산 (일상 700,000원 · 14개 항목) */
export const CATEGORIES = [
  { id: 'food', name: '식비', emoji: '🍚', budget: 320000 },
  { id: 'transport', name: '교통', emoji: '🚌', budget: 55000 },
  { id: 'car', name: '차량·주유', emoji: '⛽', budget: 60000 },
  { id: 'cafe', name: '카페·간식', emoji: '☕', budget: 35000 },
  { id: 'leisure', name: '여가·문화', emoji: '🎬', budget: 40000 },
  { id: 'mart', name: '마트·편의점', emoji: '🛒', budget: 30000 },
  { id: 'online', name: '쇼핑(온라인)', emoji: '📦', budget: 30000 },
  { id: 'living', name: '쇼핑(생활)', emoji: '🧴', budget: 30000 },
  { id: 'fashion', name: '패션·뷰티', emoji: '👕', budget: 20000 },
  { id: 'health', name: '의료·건강', emoji: '💊', budget: 20000 },
  { id: 'education', name: '교육', emoji: '📚', budget: 20000 },
  { id: 'service', name: '생활서비스', emoji: '🧺', budget: 15000 },
  { id: 'tax', name: '세금·공공', emoji: '🏛️', budget: 15000 },
  { id: 'etc', name: '기타', emoji: '•', budget: 10000 },
];

/** 고정·특별 지출 (일상 70만 원과 분리) */
export const FIXED_ITEMS = [
  {
    id: 'fixed_installment',
    name: '현대카드 할부 청구',
    emoji: '🧾',
    budget: 175302,
    due: '12/12',
    note: '네이버페이 88,902 + 무신사 86,400',
  },
  { id: 'fixed_year_end', name: '연말 예비', emoji: '🎁', budget: 100000, due: '12월 중', note: '모임·선물·경조사' },
  { id: 'fixed_car_tax', name: '자동차세 2기분', emoji: '🚗', budget: 0, due: '12월', note: '고지서 확인 후 금액 입력' },
];

export const CATEGORY_MAP = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));
export const FIXED_MAP = Object.fromEntries(FIXED_ITEMS.map((c) => [c.id, c]));

export function catName(id) {
  return CATEGORY_MAP[id]?.name || FIXED_MAP[id]?.name || '미분류';
}

export const DEFAULT_BUDGET = Object.fromEntries([
  ...CATEGORIES.map((c) => [c.id, c.budget]),
  ...FIXED_ITEMS.map((c) => [c.id, c.budget]),
]);

/* ------------------------------------------------------------------ */
/* 자동 분류 규칙 — 위에서부터 먼저 맞는 항목이 이긴다.                */
/* ------------------------------------------------------------------ */

const RULES = [
  // 특정 브랜드 우선 예외 (다른 키워드와 겹치는 것들)
  ['food', ['쿠팡이츠', '배달의민족', '배민', '요기요', '땡겨요']],
  ['fashion', ['abc마트', '무신사', '유니클로']],
  ['mart', ['이마트24', 'gs25', '씨유']],
  ['cafe', ['메가커피', '메가mgc']],
  ['leisure', ['디트릭스']],
  ['tax', ['자동차세', '재산세', '지방세', '국세', '홈택스', '위택스', '정부24', '과태료', '범칙금', '등록면허세', '건강보험', '국민연금']],
  [
    'food',
    [
      '맥도날드', '롯데리아', '버거킹', '맘스터치', '서브웨이', '김밥', '분식', '국밥', '치킨', '피자',
      '돈까스', '초밥', '스시', '냉면', '칼국수', '떡볶이', '삼겹', '곱창', '고기', '식당', '한식', '중식',
      '일식', '양식', '뷔페', '정식', '백반', '샐러드', '도시락', '주점', '호프', '포차', '술집', '와인',
      '이자카야', '교촌', 'bhc', 'bbq', '굽네', '도미노', '파파존스', '반점', '식사', '푸드',
    ],
  ],
  [
    'cafe',
    [
      '스타벅스', '커피빈', '투썸', '이디야', '빽다방', '컴포즈', '커피', '카페', '베이커리', '파리바게뜨',
      '뚜레쥬르', '던킨', '크리스피', '배스킨', '베스킨', '설빙', '디저트', '도넛', '폴바셋', '할리스',
      '탐앤탐스', '더벤티', '매머드', '공차', '요거트', '빙수', '제과',
    ],
  ],
  [
    'mart',
    ['씨유', 'cu', '세븐일레븐', 'seven', '미니스톱', '편의점', '마트', '이마트', '홈플러스', '롯데마트', '코스트코', '노브랜드', '하나로마트', '킴스클럽', '컬리', '오아시스'],
  ],
  ['transport', ['카카오t', '카카오모빌리티', '티머니', '지하철', '버스', '택시', '코레일', 'ktx', 'srt', '주차', '파킹', '하이패스', '모빌리티', '킥보드', '쏘카', '그린카', '공항철도', '터미널', '고속버스', '이지스']],
  ['car', ['주유', '칼텍스', 'sk에너지', '에쓰오일', 's-oil', '오일뱅크', '알뜰', '세차', '정비', '카센터', '타이어', '블루핸즈', '오토큐', 'lpg', '충전소']],
  ['leisure', ['cgv', '메가박스', '롯데시네마', '영화', '공연', '전시', '미술관', '박물관', '노래방', 'pc방', '볼링', '수영', '클라이밍', '테니스', '골프', '롯데월드', '에버랜드', '서울랜드', '아쿠아리움', '티켓', '예매', '인터파크', '멜론', '스포츠']],
  ['fashion', ['자라', 'zara', 'h&m', '스파오', '탑텐', '나이키', '아디다스', '뉴발란스', '아식스', '젤카야노', '크록스', '컨버스', '패션', '의류', '신발', '가방', '화장품', '뷰티', '세포라', '이니스프리', '에뛰드', '아리따움', '미용실', '헤어', '네일']],
  ['living', ['다이소', '올리브영', '무인양품', 'muji', '이케아', 'ikea', '리빙', '생활', '욕실', '살림', '락앤락', '한샘', '클린업']],
  ['online', ['쿠팡', '네이버페이', '네이버쇼핑', '스마트스토어', '11번가', '지마켓', 'g마켓', '옥션', '위메프', '티몬', '알리', 'aliexpress', '아마존', '오늘의집', '지그재그', '에이블리', '브랜디']],
  ['health', ['약국', '병원', '의원', '치과', '한의원', '약사', '건강', '진료', '검진', '클리닉', '메디', '필라테스', '헬스', '요가', '닥터', '한약']],
  ['education', ['문고', '교보문고', '영풍문고', '알라딘', '인강', '학원', '강좌', '교육', '시험', '응시', '토익', '토플', '오픽', '자격증', 'udemy', '클래스101', '밀리', '도서']],
  ['service', ['세탁', '빨래', '크린토피아', '프린트', '복사', '인쇄', 'digitalhp', '우체국', '택배', '이사', '수리', '서비스']],
];

const META_WORDS = new Set([
  '승인', '승인취소', '일시불', '할부', '체크', '신용', '결제', '결재', '정상', '취소', '환불', '누적',
  '잔액', '합계', '가맹점', '사용', '이용', '금액', '원', '카드', '체크카드', '신용카드', 'web발신',
  '국제발신', '입금', '출금', '자동이체', '간편결제', '온라인', '해외', '부분취소', '매입', '매입취소',
  '정상승인', '이체', '알림', '결제완료', '승인완료', '님', '결제가', '사용가', '승인가', '금액은',
  '스마트', '결제건', '내역', '앱', '푸시',
  '결제했어요', '결제됐어요', '결제되었습니다', '결제되었어요', '승인됐어요', '승인되었습니다',
  '사용했어요', '사용되었습니다', '사용하셨습니다', '결제하셨습니다', '안내', '문자', '도착',
]);

function esc(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function hit(hay, kw) {
  if (/^[a-z0-9&+\-]{1,3}$/.test(kw)) {
    return new RegExp(`(^|[^a-z0-9])${esc(kw)}([^a-z0-9]|$)`).test(hay);
  }
  return hay.includes(kw);
}

/** 규칙 비교용 열쇠 — 공백·특수문자를 지운 소문자 */
export function ruleKey(s) {
  return String(s || '').toLowerCase().replace(/[^0-9a-z가-힣]/g, '');
}

function ruleTime(r) {
  const t = Date.parse(r && r.updated_at ? r.updated_at : '');
  return Number.isFinite(t) ? t : 0;
}

/**
 * 사용자가 가르친 규칙(merchant_rules)에서 가맹점에 맞는 항목을 찾는다.
 * 정확히 일치 → 공백·특수문자를 지운 뒤 포함(긴 규칙 우선) 순서, 없으면 null.
 * @param {string} merchant
 * @param {Array<{merchant:string, category:string, updated_at?:string}>} rules
 * @returns {string|null}
 */
export function matchMerchantRule(merchant, rules) {
  const list = (Array.isArray(rules) ? rules : []).filter((r) => r && r.merchant && r.category);
  const m = String(merchant || '').trim().toLowerCase();
  if (!list.length || !m) return null;

  const exact = list
    .filter((r) => String(r.merchant).trim().toLowerCase() === m)
    .sort((a, b) => ruleTime(b) - ruleTime(a));
  if (exact.length) return exact[0].category;

  const key = ruleKey(m);
  let best = null;
  for (const r of list) {
    const rk = ruleKey(r.merchant);
    if (rk.length < 2 || !key.includes(rk)) continue;
    if (!best || rk.length > best.len || (rk.length === best.len && ruleTime(r) > ruleTime(best.rule))) {
      best = { rule: r, len: rk.length };
    }
  }
  return best ? best.rule.category : null;
}

export function classifyMerchant(merchant, rules = []) {
  const hay = String(merchant || '').toLowerCase().replace(/\s+/g, ' ');
  if (!hay.trim()) return 'etc';

  // 1순위: 사용자가 가르친 규칙
  const learned = matchMerchantRule(merchant, rules);
  if (learned) return learned;

  // 'cafe'가 독립된 낱말로 들어간 상호(예: 현대그린푸드 cafe 1995)는 카페로 본다.
  // ('푸드'가 식비 키워드에 먼저 걸리는 것을 막는다. cafe24 같은 붙임말은 제외)
  if (/(^|[^a-z0-9])cafe([^a-z0-9]|$)/.test(hay)) return 'cafe';

  // 2순위: 기본 키워드 사전
  for (const [cat, keywords] of RULES) {
    for (const kw of keywords) {
      if (hit(hay, kw)) return cat;
    }
  }
  return 'etc';
}

/** 카드사 판별 */
export function detectCard(raw) {
  const t = String(raw || '');
  // KB국민은행(KB스타뱅킹) 알림: "출금 150,000원 / PAYCO결제 / 671402-**-***342"
  if (/KB\s*스타뱅킹|KB국민|국민카드|국민은행|671402-|(^|[^A-Za-z0-9])KB([^A-Za-z0-9]|$)/i.test(t)) return 'kb';
  if (/현대카드|현대\s*카드|hyundai/i.test(t)) return 'hyundai';
  if (/우리카드|우리\s*카드|woori/i.test(t)) return 'woori';
  if (/토스뱅크|토스\s*카드|토스카드|toss/i.test(t)) return 'toss';
  return 'other';
}

/** 취소·환불 여부 */
export function detectStatus(raw) {
  const t = String(raw || '');
  if (/(승인\s*취소|결제\s*취소|매입\s*취소|취소\s*승인|부분\s*취소|환불|반품)/.test(t)) return 'cancel';
  if (/(^|\s)-\s*[\d,]+\s*원/.test(t)) return 'cancel';
  return 'approval';
}

/** 금액 추출: 누적/잔액/포인트를 걸러내고 첫 번째 'N원'을 쓴다. */
export function extractAmount(raw) {
  let t = ' ' + String(raw || '').replace(/\r/g, ' ') + ' ';
  t = t.replace(/(누적|잔액|합계|한도|포인트|마일리지|캐시|충전|잔여)[^\d\n]{0,8}[\d,]+\s*(원|p|점)?/gi, ' ');
  t = t.replace(/(^|[\s(])-\s*([\d,]+)\s*원/g, ' $2원'); // -12,500원 → 12,500원
  t = t.replace(/\d{1,2}\s*[/.]\s*\d{1,2}/g, ' ');
  t = t.replace(/\d{1,2}:\d{2}/g, ' ');
  const re = /([0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)\s*원/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const v = parseInt(m[1].replace(/,/g, ''), 10);
    if (Number.isFinite(v) && v > 0) return v;
  }
  // '원' 없이 숫자만 오는 알림 (예: "스타벅스 5,000")
  const bare = t.match(/([0-9]{1,3}(?:,[0-9]{3})+)\s*(?:을|를)?\s*(?:결제|승인)/);
  if (bare) return parseInt(bare[1].replace(/,/g, ''), 10);
  return null;
}

/** 가맹점명 정리: 카드사명·메타 단어·날짜·금액 토큰을 걷어낸다. */
export function cleanMerchant(input) {
  if (!input) return '';
  let s = String(input)
    .replace(/\r/g, '\n')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[•·*#!$%^&_=+<>{}[\]|]/g, ' ')
    .replace(/(KB\s*스타뱅킹|KB국민|국민은행|현대카드|우리카드|토스뱅크|신한카드|신한|국민카드|삼성카드|하나카드|롯데카드|농협카드|비씨카드|bc카드|카카오뱅크|케이뱅크|토스)/gi, ' ')
    .replace(/\(주\)|（주）|주식회사/g, ' ');

  const kept = [];
  for (const rawTok of s.split(/\s+/)) {
    const tok = rawTok.replace(/^[,.:;·•\-–'"()]+/, '').replace(/[,.:;·•\-–'"()]+$/, '');
    if (!tok) continue;
    if (/^[\d,]+$/.test(tok)) continue; // 1234 / 12,500
    if (/^[\d,]+\s*(원|p|점)?\s*(을|를|이|가|은|는|의|에)?$/i.test(tok)) continue; // 12,500원을
    if (/^\d{1,2}[/.\-]\d{1,2}$/.test(tok)) continue;
    if (/^\d{4}\.\d{1,2}\.\d{1,2}$/.test(tok)) continue;
    if (/^\d{1,2}:\d{2}$/.test(tok)) continue;
    if (/^\d{1,2}(월|일|년)$/.test(tok)) continue;
    let norm = tok.replace(/[()[\]]/g, '').trim();
    if (!norm) continue;
    // 조사가 붙은 가맹점: "스타벅스에서" → "스타벅스"
    if (norm.length > 3 && /(에서|으로|로|에|은|는|이|가|을|를)$/.test(norm)) {
      const stem = norm.replace(/(에서|으로|로|에|은|는|이|가|을|를)$/, '');
      if (stem.length >= 2 && !META_WORDS.has(stem.toLowerCase())) norm = stem;
    }
    const low = norm.toLowerCase();
    if (META_WORDS.has(low)) continue;
    if (META_WORDS.has(low.replace(/(은|는|이|가|을|를|의|에|와|과)$/, ''))) continue;
    if (/(에서|했어요|됐어요|습니다|하세요)$/.test(norm)) continue;
    if (norm.length > 30) continue;
    kept.push(norm);
  }
  return kept.join(' ').replace(/\s+/g, ' ').trim().slice(0, 40);
}

function brandTrim(candidate) {
  const tokens = candidate.split(' ');
  if (tokens.length < 2) return candidate;
  const hay = candidate.toLowerCase();
  let bestIdx = -1;
  let bestLen = -1;
  for (const [, keywords] of RULES) {
    for (const kw of keywords) {
      if (!hit(hay, kw)) continue;
      const idx = tokens.findIndex((tk) => hit(tk.toLowerCase(), kw));
      if (idx >= 0 && (idx < bestIdx || bestIdx === -1)) {
        bestIdx = idx;
        bestLen = kw.length;
      } else if (idx >= 0 && idx === bestIdx && kw.length > bestLen) {
        bestLen = kw.length;
      }
    }
  }
  if (bestIdx > 0) return tokens.slice(bestIdx).join(' ');
  return candidate;
}

/** "카드명 | 가맹점"에서 파이프 뒤 가맹점을 그대로 살린다 — (주)·지점 번호를 지우지 않는다. */
function pipeMerchant(line) {
  let s = String(line || '').split('|').pop();
  s = s
    .replace(/(토스뱅크|토스|현대카드|우리카드|KB국민|국민카드|신한카드|삼성카드|체크카드|신용카드)\s*/g, ' ')
    .replace(/\s*(결제|승인|일시불|할부|정상|취소|환불)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return s.slice(0, 40);
}

function merchantCandidates(raw) {
  const flat = String(raw || '').replace(/\r/g, ' ').replace(/[ \t]+/g, ' ');
  const out = [];
  const add = (s) => {
    const c = cleanMerchant(s);
    if (c && c.replace(/[^가-힣a-zA-Z]/g, '').length >= 2) out.push(c);
  };

  // "카드명 | 가맹점" (토스 앱 결제 팝업: "토스뱅크 체크카드 | (주)현대그린푸드 cafe 1995")
  for (const line of String(raw || '').split('\n')) {
    if (!line.includes('|')) continue;
    const c = pipeMerchant(line);
    if (c && c.replace(/[^가-힣a-zA-Z]/g, '').length >= 2) out.push(c);
  }

  // "스타벅스에서 5,000원을 결제했어요"
  for (const m of flat.matchAll(/([0-9A-Za-z가-힣&().\s]{2,40}?)에서\s*(?:[0-9][0-9,]*\s*원|결제)/g)) add(m[1]);
  // "5,000원 결제 (스타벅스)" — 괄호 안 가맹점
  for (const m of String(raw || '').matchAll(/\(([^)\n]{2,30})\)/g)) add(m[1]);
  // 줄 단위 (현대카드 문자는 가맹점이 별도 줄)
  for (const line of String(raw || '').split('\n')) add(line);
  // "결제 스타벅스"
  for (const m of flat.matchAll(/결제\s*(?:완료|승인)?\s*[-–:]?\s*([가-힣A-Za-z0-9&().\s]{2,40})/g)) add(m[1]);

  return [...new Set(out)];
}

export function extractMerchant(raw, rules = []) {
  const cands = merchantCandidates(raw);
  if (!cands.length) return '';
  let best = '';
  let bestScore = -1;
  for (const c of cands) {
    const cat = classifyMerchant(c, rules);
    const score = (cat !== 'etc' ? 100 : 0) + Math.min(c.length, 30) + (/[가-힣]/.test(c) ? 5 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  const trimmed = brandTrim(best);
  return (trimmed || best).trim();
}

function parseWhen(raw, now) {
  const text = String(raw || '');
  let year = null;
  let month = null;
  let day = null;

  let m = text.match(/(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/);
  if (m) {
    year = +m[1];
    month = +m[2];
    day = +m[3];
  } else {
    m = text.match(/(?:^|[^\d])(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*(?:일)?/);
    if (m) {
      month = +m[1];
      day = +m[2];
    }
  }

  let hour = 12;
  let minute = 0;
  const t = text.match(/(\d{1,2}):(\d{2})/);
  if (t) {
    hour = +t[1];
    minute = +t[2];
  }

  if (!month || !day || month < 1 || month > 12 || day < 1 || day > 31) {
    const d = new Date(now);
    if (t) d.setHours(hour, minute, 0, 0);
    return { date: d, exactDate: false };
  }

  if (!year) {
    // 연도가 없으면 '지금과 가장 가까운 해'를 고른다.
    // (1월에 12월 문자를 봐도, 12월에 1월 문자를 봐도 맞게)
    const base = now.getFullYear();
    let best = null;
    for (const yy of [base - 1, base, base + 1]) {
      const cand = new Date(yy, month - 1, day, hour, minute, 0, 0);
      const diff = Math.abs(cand.getTime() - now.getTime());
      if (!best || diff < best.diff) best = { date: cand, diff };
    }
    return { date: best.date, exactDate: true };
  }

  const d = new Date(year, month - 1, day, hour, minute, 0, 0);
  return { date: d, exactDate: true };
}

/**
 * 결제 문자/알림 한 건을 파싱한다.
 * @param {string} raw
 * @param {Date} [now]
 * @param {Array<{merchant:string, category:string, updated_at?:string}>} [rules] 학습된 가맹점 규칙
 * @returns {{ok:boolean, amount:number|null, card:string, merchant:string, category:string,
 *            occurredAt:string, status:string, confidence:number, warnings:string[], rawText:string}}
 */
export function parseCardText(raw, now = new Date(), rules = []) {
  const text = String(raw || '').trim();
  const warnings = [];
  if (!text) {
    return {
      ok: false, amount: null, card: 'other', merchant: '', category: 'etc',
      occurredAt: now.toISOString(), status: 'approval', confidence: 0,
      warnings: ['내용이 비어 있습니다.'], rawText: text,
    };
  }

  const amount = extractAmount(text);
  const card = detectCard(text);
  const merchant = extractMerchant(text, rules);
  const category = classifyMerchant(merchant, rules);
  const status = detectStatus(text);
  const { date, exactDate } = parseWhen(text, now);

  if (!amount) warnings.push('금액을 찾지 못했습니다. 직접 입력해 주세요.');
  if (!merchant) warnings.push('가맹점명을 찾지 못했습니다.');
  if (category === 'etc') warnings.push('자동 분류가 애매해 기타로 넣었습니다.');
  if (card === 'other') warnings.push('카드사를 알아보지 못했습니다.');
  if (!exactDate) warnings.push('결제 날짜를 찾지 못해 오늘로 넣었습니다.');

  let confidence = 0.2;
  if (amount) confidence += 0.4;
  if (merchant) confidence += 0.2;
  if (card !== 'other') confidence += 0.1;
  if (category !== 'etc') confidence += 0.1;

  return {
    ok: Boolean(amount),
    amount,
    card,
    merchant,
    category,
    occurredAt: date.toISOString(),
    status,
    confidence: Math.min(1, Math.round(confidence * 100) / 100),
    warnings,
    rawText: text,
  };
}

/** 설정 화면 '파서 테스트'와 입력 예시에 쓰는 샘플 */
export const SAMPLES = [
  {
    label: '현대카드',
    text: '[Web발신]\n현대카드 승인\n12/02 11:30\n12,500원 일시불\n스타벅스 강남2호점\n누적 1,245,300원',
  },
  {
    label: '우리카드',
    text: '[Web발신] 우리카드 승인 홍길동 1234 12/02 11:30 15,000원 일시불 스타벅스',
  },
  {
    label: '토스뱅크',
    text: '[토스뱅크] 12/02 11:30 토스뱅크 체크카드 5,000원 결제 (GS25 역삼점)',
  },
  {
    label: '토스 앱 알림',
    text: '스타벅스에서 5,000원을 결제했어요',
  },
  {
    label: '토스 앱 결제 팝업',
    text: '6,000원 결제\n토스뱅크 체크카드 | (주)현대그린푸드 cafe 1995\n잔액 48,729원',
  },
  {
    label: 'KB스타뱅킹',
    text: '출금 150,000원\nPAYCO결제\n671402-**-***342\n잔액 291,882원',
  },
  {
    label: '승인취소',
    text: '[Web발신] 현대카드 승인취소 12/02 12:10 12,500원 스타벅스 강남2호점',
  },
  {
    label: '배달',
    text: '[Web발신] 현대카드 승인 12/02 19:40 23,000원 일시불 배달의민족',
  },
];
