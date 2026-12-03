-- ============================================================
--  2026-12-03 · 가맹점별 항목 자동 학습 (merchant_rules)
--  여러 번 실행해도 안전합니다(idempotent).
--  schema.sql에도 같은 내용이 들어 있습니다.
-- ============================================================

-- 1) 학습 규칙 표 -------------------------------------------------
create table if not exists public.merchant_rules (
  merchant   text primary key,
  category   text not null,
  updated_at timestamptz not null default now()
);

alter table public.merchant_rules enable row level security;

grant select, insert, update, delete on public.merchant_rules to anon, authenticated;

drop policy if exists merchant_rules_app on public.merchant_rules;
create policy merchant_rules_app on public.merchant_rules
  for all to anon, authenticated
  using (public.app_token_ok())
  with check (public.app_token_ok());

-- 2) 내역의 항목을 고치면 그 가맹점의 규칙을 자동으로 upsert -------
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

-- 3) 분류기: 학습 규칙 → 키워드 사전 → etc ------------------------
--    기존 함수의 파라미터 이름(p → mrc)이 바뀌므로 먼저 지우고 만든다.
--    (ingest_card_alert은 plpgsql 본문이라 의존성이 없어 지워도 된다)
drop function if exists public.classify_merchant(text);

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
