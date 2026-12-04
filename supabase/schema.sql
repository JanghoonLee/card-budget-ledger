-- ============================================================
--  카드 가계부 (card-budget-ledger) — Supabase 스키마
--  Supabase Dashboard → SQL Editor 에 이 파일 전체를 붙여 한 번 실행하세요.
--  여러 번 실행해도 안전합니다(idempotent).
--
--  무엇이 만들어지나
--   1) transactions  : 카드 결제 내역
--   2) budgets       : 달마다 항목별 예산 (month = 'YYYY-MM')
--   3) merchant_rules: 가맹점별 학습된 항목 (내역에서 항목을 고치면 자동 기록)
--   4) app_secrets   : 앱 토큰 (RLS로 잠가 REST에서는 읽을 수 없음)
--   5) ingest_card_alert(raw_text) : 아이폰 단축어가 문자 원문만 POST하면
--      서버에서 금액·카드·가맹점·항목을 파싱해 transactions에 넣는 RPC
--   6) claim_app_token(token)       : 앱이 처음 연결할 때 토큰을 등록하는 RPC
--
--  보안
--   - 모든 표에 RLS를 켜고, 요청 헤더 x-app-token이 app_secrets의 값과
--     같을 때만 읽기/쓰기를 허용합니다. anon 키만으로는 아무것도 보이지 않습니다.
--   - 앱 토큰은 앱이 자동으로 만들어 등록하며, 이 기기의 localStorage에만 남습니다.
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1) 표
-- ------------------------------------------------------------

create table if not exists public.transactions (
  id          uuid primary key default gen_random_uuid(),
  occurred_at timestamptz not null default now(),
  amount      integer      not null default 0 check (amount >= 0),
  card        text         not null default 'other',   -- woori | toss | hyundai | kb | other
  merchant    text         not null default '',
  category    text         not null default 'etc',     -- 14개 항목 키 + fixed_*
  memo        text         not null default '',
  raw_text    text         not null default '',
  status      text         not null default 'approval' check (status in ('approval', 'cancel')),
  source      text         not null default 'manual',  -- manual | shortcut | seed | probe
  created_at  timestamptz  not null default now()
);

create index if not exists transactions_occurred_at_idx on public.transactions (occurred_at desc);

create table if not exists public.budgets (
  id         uuid primary key default gen_random_uuid(),
  month      text    not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  category   text    not null,
  amount     integer not null default 0 check (amount >= 0),
  created_at timestamptz not null default now(),
  unique (month, category)
);

create table if not exists public.app_secrets (
  id         integer primary key default 1 check (id = 1),
  token      text not null,
  created_at timestamptz not null default now()
);

-- 가맹점별 학습 규칙 — 내역에서 항목을 한 번 고치면 그 가맹점은 다음부터 그 항목으로
create table if not exists public.merchant_rules (
  merchant   text primary key,
  category   text not null,
  updated_at timestamptz not null default now()
);

-- ------------------------------------------------------------
-- 2) 앱 토큰 검사 / 등록
-- ------------------------------------------------------------

create or replace function public.app_token_ok()
returns boolean
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  hdr json;
  tok text;
begin
  begin
    hdr := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  exception when others then
    hdr := '{}'::json;
  end;

  select s.token into tok from public.app_secrets s where s.id = 1;
  if tok is null then
    return false;
  end if;

  return coalesce(hdr ->> 'x-app-token', '') = tok;
end;
$$;

create or replace function public.claim_app_token(p_token text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if p_token is null or length(btrim(p_token)) < 16 then
    raise exception '앱 토큰은 16자 이상이어야 합니다.' using errcode = '22023';
  end if;

  insert into public.app_secrets (id, token)
  values (1, btrim(p_token))
  on conflict (id) do nothing;

  return exists (
    select 1 from public.app_secrets where id = 1 and token = btrim(p_token)
  );
end;
$$;

-- ------------------------------------------------------------
-- 3) 한국 카드 문자 파서 (서버 측)
--    앱의 js/parser.js와 같은 규칙을 단순화해 옮긴 것.
--    완벽하지 않으므로 앱 '내역'에서 고칠 수 있다.
-- ------------------------------------------------------------

create or replace function public.parse_amount(p text)
returns integer
language plpgsql
immutable
as $$
declare
  t text;
  m text[];
begin
  t := ' ' || coalesce(p, '') || ' ';
  -- 누적·잔액·포인트 같은 금액은 결제액이 아니다
  t := regexp_replace(t, '(누적|잔액|합계|한도|포인트|마일리지|캐시|충전|잔여)[^0-9]{0,8}[0-9,]+[[:space:]]*(원|p|점)?', ' ', 'gi');
  t := regexp_replace(t, '-[0-9,]+[[:space:]]*원', ' ', 'g');
  t := regexp_replace(t, '[0-9]{1,2}[[:space:]]*[/.][[:space:]]*[0-9]{1,2}', ' ', 'g');
  t := regexp_replace(t, '[0-9]{1,2}:[0-9]{2}', ' ', 'g');

  m := regexp_match(t, '([0-9]{1,3}(,[0-9]{3})+|[0-9]+)[[:space:]]*원');
  if m is null then
    return null;
  end if;
  return replace(m[1], ',', '')::integer;
exception when others then
  return null;
end;
$$;

create or replace function public.parse_card(p text)
returns text
language sql
immutable
as $$
  select case
    -- KB국민은행(KB스타뱅킹) 알림: "출금 150,000원 / PAYCO결제 / 671402-**-***342 / 잔액 291,882원"
    when coalesce(p, '') ~* 'KB[[:space:]]*스타뱅킹|KB국민|국민카드|국민은행|671402-|(^|[^a-z])kb([^a-z]|$)' then 'kb'
    when coalesce(p, '') ~* '현대카드|현대[[:space:]]*카드|[Hh]yundai' then 'hyundai'
    when coalesce(p, '') ~* '우리카드|우리[[:space:]]*카드|[Ww]oori'   then 'woori'
    when coalesce(p, '') ~* '토스뱅크|토스[[:space:]]*카드|토스카드|[Tt]oss' then 'toss'
    else 'other'
  end;
$$;

create or replace function public.parse_merchant(p text)
returns text
language plpgsql
immutable
as $$
declare
  t text := coalesce(p, '');
  lines text[];
  n int;
  i int;
  cand text;
begin
  -- 1) 괄호 안 가맹점: "5,000원 결제 (GS25 역삼점)"
  cand := (regexp_match(t, '\(([^)\n]{2,30})\)'))[1];
  if cand is not null then
    return btrim(regexp_replace(cand, '[\[\]]', '', 'g'));
  end if;

  lines := string_to_array(replace(t, chr(13), ''), chr(10));
  n := coalesce(array_length(lines, 1), 0);

  -- 2) 카드명 | 가맹점 (토스 앱 결제 팝업: "토스뱅크 체크카드 | (주)현대그린푸드 cafe 1995")
  for i in 1 .. n loop
    if lines[i] ~ '\|' then
      cand := btrim(regexp_replace(lines[i], '^.*\|', ''));
      cand := btrim(regexp_replace(cand, '(토스뱅크|토스|현대카드|우리카드|KB국민|국민카드|신한카드|삼성카드|체크카드|신용카드)', ' ', 'g'));
      cand := btrim(regexp_replace(cand, '(결제|승인|일시불|할부|정상|취소|환불)', ' ', 'g'));
      cand := btrim(regexp_replace(cand, '[[:space:]]+', ' ', 'g'));
      if cand <> '' and cand ~ '[가-힣A-Za-z]' and cand !~ '누적|잔액' then
        return cand;
      end if;
    end if;
  end loop;

  -- 3) 금액이 있는 줄의 다음 줄 (현대카드 문자 형태)
  for i in 1 .. n loop
    if lines[i] ~ '[0-9,]+[[:space:]]*원' and i < n then
      cand := btrim(lines[i + 1]);
      if cand <> ''
         and cand !~ '^[0-9,]+[[:space:]]*(원|P|p)?$'
         and cand !~ '누적|잔액|승인|일시불|할부' then
        return cand;
      end if;
    end if;
  end loop;

  -- 4) 금액 뒤 같은 줄에 붙은 가맹점 (KB스타뱅킹 한 줄 알림: "KB스타뱅킹 출금 150,000원 PAYCO결제")
  for i in 1 .. n loop
    cand := (regexp_match(lines[i], '[0-9,]+[[:space:]]*원[[:space:]]*(.+)$'))[1];
    if cand is not null then
      cand := btrim(regexp_replace(cand, '일시불|할부|승인|결제완료|정상|체크|신용', ' ', 'g'));
      cand := btrim(regexp_replace(cand, '(KB[[:space:]]*스타뱅킹|KB국민|국민카드|국민은행|현대카드|우리카드|토스뱅크)', ' ', 'g'));
      if cand <> '' and cand ~ '[가-힣A-Za-z]' and cand !~ '누적|잔액'
         and cand !~ '^(을|를|이|가|은|는|의|에|으로|로|에서|와|과|도|만|부터|까지)'
         and cand !~ '(했어요|됐어요|습니다|하셨)$' then
        return cand;
      end if;
    end if;
  end loop;

  -- 5) "OO에서 5,000원을 결제했어요"
  cand := (regexp_match(t, '([0-9A-Za-z가-힣&().[:space:]]{2,40}?)에서[[:space:]]*[0-9,]+[[:space:]]*원'))[1];
  if cand is not null then
    cand := btrim(regexp_replace(cand, '(현대카드|우리카드|토스뱅크|체크카드|신용카드|카드)', ' ', 'g'));
    if cand <> '' then
      return cand;
    end if;
  end if;

  -- 6) 뒤에서부터: 한글이 있고 메타 단어가 아닌 줄
  for i in reverse n .. 1 loop
    cand := btrim(lines[i]);
    if cand ~ '[가-힣]'
       and cand !~ '승인|결제|일시불|할부|누적|잔액|취소|환불|카드'
       and length(cand) between 2 and 30 then
      return cand;
    end if;
  end loop;

  return '';
end;
$$;

create or replace function public.classify_merchant(mrc text)
returns text
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  m   text := lower(btrim(coalesce(mrc, '')));
  key text;
  hit text;
begin
  if m = '' then
    return 'etc';
  end if;

  -- 1순위: 사용자가 가르친 규칙
  --   정확히 일치 → 공백·특수문자를 지운 뒤 포함(긴 규칙 우선) → 최근 것 우선
  key := regexp_replace(m, '[^0-9a-z가-힣]', '', 'g');

  select r.category into hit
    from public.merchant_rules r
   where lower(btrim(r.merchant)) = m
   order by r.updated_at desc
   limit 1;
  if hit is not null then
    return hit;
  end if;

  select r.category into hit
    from public.merchant_rules r
   where length(regexp_replace(lower(r.merchant), '[^0-9a-z가-힣]', '', 'g')) >= 2
     and position(regexp_replace(lower(r.merchant), '[^0-9a-z가-힣]', '', 'g') in key) > 0
   order by length(regexp_replace(lower(r.merchant), '[^0-9a-z가-힣]', '', 'g')) desc,
            r.updated_at desc
   limit 1;
  if hit is not null then
    return hit;
  end if;

  -- 2순위: 기본 키워드 사전
  -- 'cafe'가 독립된 낱말로 들어간 상호(예: 현대그린푸드 cafe 1995)는 카페 ('푸드'보다 먼저)
  if m ~ '(^|[^a-z0-9])cafe([^a-z0-9]|$)' then return 'cafe'; end if;
  if m ~ '쿠팡이츠|배달의민족|배민|요기요|땡겨요' then return 'food'; end if;
  if m ~ 'abc마트|무신사|유니클로' then return 'fashion'; end if;
  if m ~ '이마트24|gs25|씨유|세븐일레븐|cu' then return 'mart'; end if;
  if m ~ '메가커피|메가mgc' then return 'cafe'; end if;
  if m ~ '디트릭스|씨네큐브' then return 'leisure'; end if;
  if m ~ '자동차세|재산세|지방세|국세|홈택스|위택스|정부24|과태료|범칙금|등록면허세|건강보험|국민연금' then return 'tax'; end if;
  if m ~ '맥도날드|롯데리아|버거킹|맘스터치|서브웨이|김밥|분식|국밥|치킨|피자|돈까스|초밥|스시|냉면|칼국수|떡볶이|삼겹|곱창|고기|식당|한식|중식|일식|양식|뷔페|정식|백반|샐러드|도시락|주점|호프|포차|술집|와인|이자카야|교촌|bhc|bbq|굽네|도미노|파파존스|반점|식사|푸드' then return 'food'; end if;
  if m ~ '스타벅스|커피빈|투썸|이디야|빽다방|컴포즈|메가mgc|커피|카페|베이커리|파리바게뜨|뚜레쥬르|던킨|크리스피|배스킨|베스킨|설빙|디저트|도넛|폴바셋|할리스|탐앤탐스|더벤티|매머드|공차|요거트|빙수|제과' then return 'cafe'; end if;
  if m ~ '미니스톱|편의점|마트|이마트|홈플러스|롯데마트|코스트코|노브랜드|하나로마트|킴스클럽|컬리|오아시스' then return 'mart'; end if;
  if m ~ '카카오t|카카오모빌리티|티머니|지하철|버스|택시|코레일|ktx|srt|주차|파킹|하이패스|모빌리티|킥보드|쏘카|그린카|공항철도|터미널|고속버스|이지스' then return 'transport'; end if;
  if m ~ '주유|칼텍스|sk에너지|에쓰오일|s-oil|오일뱅크|알뜰|세차|정비|카센터|타이어|블루핸즈|오토큐|lpg|충전소' then return 'car'; end if;
  if m ~ 'cgv|메가박스|롯데시네마|씨네큐브|영화|공연|전시|미술관|박물관|노래방|pc방|볼링|수영|클라이밍|테니스|골프|롯데월드|에버랜드|서울랜드|아쿠아리움|티켓|예매|인터파크|멜론|스포츠' then return 'leisure'; end if;
  if m ~ '자라|zara|h&m|스파오|탑텐|나이키|아디다스|뉴발란스|아식스|젤카야노|크록스|컨버스|패션|의류|신발|가방|화장품|뷰티|세포라|이니스프리|에뛰드|아리따움|미용실|헤어|네일' then return 'fashion'; end if;
  if m ~ '다이소|올리브영|무인양품|muji|이케아|ikea|리빙|생활|욕실|살림|락앤락|한샘|클린업' then return 'living'; end if;
  if m ~ '쿠팡|네이버페이|네이버쇼핑|스마트스토어|11번가|지마켓|g마켓|옥션|위메프|티몬|알리|aliexpress|아마존|오늘의집|지그재그|에이블리|브랜디' then return 'online'; end if;
  if m ~ '약국|병원|의원|치과|한의원|약사|건강|진료|검진|클리닉|메디|필라테스|헬스|요가|닥터|한약' then return 'health'; end if;
  if m ~ '문고|교보문고|영풍문고|알라딘|인강|학원|강좌|교육|시험|응시|토익|토플|오픽|자격증|udemy|클래스101|밀리|도서' then return 'education'; end if;
  if m ~ '세탁|빨래|크린토피아|프린트|복사|인쇄|digitalhp|우체국|택배|이사|수리|서비스' then return 'service'; end if;

  return 'etc';
end;
$$;

-- 분류기는 서버(ingest·트리거) 안에서만 쓴다. anon 키로는 못 부른다.
revoke all on function public.classify_merchant(text) from public;

-- ------------------------------------------------------------
-- 3-1) 가맹점 학습 규칙
--    내역의 항목(category)을 고치면 그 가맹점의 규칙을 자동으로 upsert한다.
--    (아이폰 단축어로 들어온 건도 앱에서 고치면 학습된다)
-- ------------------------------------------------------------

create or replace function public.learn_merchant_rule()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  m text := btrim(coalesce(new.merchant, ''));
begin
  if m <> '' then
    insert into public.merchant_rules (merchant, category, updated_at)
    values (m, new.category, now())
    on conflict (merchant) do update
      set category   = excluded.category,
          updated_at = now();
  end if;
  return new;
end;
$$;

grant execute on function public.learn_merchant_rule() to anon, authenticated;

drop trigger if exists transactions_learn_merchant on public.transactions;
create trigger transactions_learn_merchant
  after update of category on public.transactions
  for each row
  when (new.category is distinct from old.category)
  execute function public.learn_merchant_rule();

create or replace function public.parse_occurred_at(p text)
returns timestamptz
language plpgsql
stable
as $$
declare
  t text := coalesce(p, '');
  m text[];
  y int;
  mo int;
  d int;
  hh int := 12;
  mi int := 0;
  ts timestamptz;
begin
  m := regexp_match(t, '(20[0-9]{2})[[:space:]]*[.\-/년][[:space:]]*([0-9]{1,2})[[:space:]]*[.\-/월][[:space:]]*([0-9]{1,2})');
  if m is not null then
    y := m[1]::int; mo := m[2]::int; d := m[3]::int;
  else
    m := regexp_match(t, '(?:^|[^0-9])([0-9]{1,2})[[:space:]]*[.\-/월][[:space:]]*([0-9]{1,2})');
    if m is not null then
      y := extract(year from now())::int; mo := m[1]::int; d := m[2]::int;
    end if;
  end if;

  m := regexp_match(t, '([0-9]{1,2}):([0-9]{2})');
  if m is not null then
    hh := least(m[1]::int, 23);
    mi := least(m[2]::int, 59);
  end if;

  if mo is null or d is null or mo < 1 or mo > 12 or d < 1 or d > 31 then
    return now();
  end if;

  begin
    ts := make_timestamptz(y, mo, d, hh, mi, 0);
  exception when others then
    return now();
  end;

  if ts > now() + interval '36 hours' then
    ts := ts - interval '1 year';
  end if;

  return ts;
end;
$$;

-- ------------------------------------------------------------
-- 4) 아이폰 단축어 진입점
--    POST /rest/v1/rpc/ingest_card_alert
--    body: {"raw_text": "현대카드 승인 12/02 11:30 12,500원 스타벅스"}
-- ------------------------------------------------------------

create or replace function public.ingest_card_alert(raw_text text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  txt text := btrim(coalesce(raw_text, ''));
  amt integer;
  mrc text;
  rec public.transactions;
begin
  if not public.app_token_ok() then
    raise exception '앱 토큰이 필요합니다 (x-app-token 헤더).' using errcode = '28000';
  end if;

  if txt = '' then
    raise exception 'raw_text가 비었습니다.' using errcode = '22023';
  end if;

  -- 같은 문자가 1분 안에 두 번 들어오면(메시지+알림 중복) 한 번만 저장한다
  if exists (
    select 1 from public.transactions t
    where t.raw_text = txt and t.created_at > now() - interval '2 minutes'
  ) then
    return jsonb_build_object('ok', true, 'duplicate', true);
  end if;

  amt := public.parse_amount(txt);
  mrc := public.parse_merchant(txt);

  insert into public.transactions (occurred_at, amount, card, merchant, category, memo, raw_text, status, source)
  values (
    public.parse_occurred_at(txt),
    coalesce(amt, 0),
    public.parse_card(txt),
    coalesce(mrc, ''),
    public.classify_merchant(mrc),
    case when amt is null then '금액 자동 인식 실패 — 확인 필요' else '' end,
    txt,
    case
      when txt ~ '승인[[:space:]]*취소|결제[[:space:]]*취소|매입[[:space:]]*취소|부분[[:space:]]*취소|환불' then 'cancel'
      else 'approval'
    end,
    'shortcut'
  )
  returning * into rec;

  return jsonb_build_object('ok', true, 'duplicate', false, 'transaction', to_jsonb(rec));
end;
$$;

-- ------------------------------------------------------------
-- 5) RLS · 권한
--    anon 키만으로는 아무 행도 읽히지 않는다.
--    앱 토큰이 등록된 뒤 x-app-token 헤더가 일치해야 통과.
-- ------------------------------------------------------------

alter table public.transactions   enable row level security;
alter table public.budgets        enable row level security;
alter table public.merchant_rules enable row level security;
alter table public.app_secrets    enable row level security;

grant usage on schema public to anon, authenticated;

grant select, insert, update, delete on public.transactions   to anon, authenticated;
grant select, insert, update, delete on public.budgets        to anon, authenticated;
grant select, insert, update, delete on public.merchant_rules to anon, authenticated;
revoke all on public.app_secrets from anon, authenticated;

drop policy if exists transactions_app on public.transactions;
create policy transactions_app on public.transactions
  for all to anon, authenticated
  using (public.app_token_ok())
  with check (public.app_token_ok());

drop policy if exists budgets_app on public.budgets;
create policy budgets_app on public.budgets
  for all to anon, authenticated
  using (public.app_token_ok())
  with check (public.app_token_ok());

drop policy if exists merchant_rules_app on public.merchant_rules;
create policy merchant_rules_app on public.merchant_rules
  for all to anon, authenticated
  using (public.app_token_ok())
  with check (public.app_token_ok());

grant execute on function public.claim_app_token(text)      to anon, authenticated;
grant execute on function public.ingest_card_alert(text)    to anon, authenticated;
grant execute on function public.app_token_ok()             to anon, authenticated;

-- ------------------------------------------------------------
-- 6) 실시간(Realtime) — 선택
--    RLS 정책은 요청 헤더를 보므로 Realtime 구독에는 헤더가 없습니다.
--    즉 이 스키마에서는 Realtime 이벤트가 오지 않을 수 있고,
--    앱은 10초 폴링 + 화면 복귀 시 새로고침으로 같은 효과를 냅니다.
--    Realtime을 꼭 쓰겠다면 아래 두 줄의 주석을 풀되,
--    "anon 읽기 허용"만큼 보안이 약해진다는 점을 감수해야 합니다.
-- ------------------------------------------------------------
-- alter publication supabase_realtime add table public.transactions;

-- ------------------------------------------------------------
-- 7) 참고: 앱에서 업로드하는 12월 예산(14개 항목 + 고정 3개)
--    앱 설정 → "로컬 내역 → Supabase 업로드"를 누르면 자동으로 들어갑니다.
--    SQL로 미리 넣고 싶을 때만 아래 주석을 해제하세요.
-- ------------------------------------------------------------
-- insert into public.budgets (month, category, amount) values
--   ('2026-12', 'food', 320000), ('2026-12', 'transport', 55000), ('2026-12', 'car', 60000),
--   ('2026-12', 'cafe', 35000), ('2026-12', 'leisure', 40000), ('2026-12', 'mart', 30000),
--   ('2026-12', 'online', 30000), ('2026-12', 'living', 30000), ('2026-12', 'fashion', 20000),
--   ('2026-12', 'health', 20000), ('2026-12', 'education', 20000), ('2026-12', 'service', 15000),
--   ('2026-12', 'tax', 15000), ('2026-12', 'etc', 10000),
--   ('2026-12', 'fixed_installment', 175302), ('2026-12', 'fixed_year_end', 100000),
--   ('2026-12', 'fixed_car_tax', 0)
-- on conflict (month, category) do update set amount = excluded.amount;
