-- ============================================================
--  2026-12-04 · KB국민(KB스타뱅킹) 알림 지원
--  여러 번 실행해도 안전합니다(idempotent).
--  schema.sql에도 같은 내용이 들어 있습니다.
--
--  대상 알림: "출금 150,000원 / PAYCO결제 / 671402-**-***342 / 잔액 291,882원"
--   → 금액 150000 (잔액 291882 아님), 가맹점 PAYCO결제, 카드 kb
-- ============================================================

-- 1) 카드 판별에 kb 추가 -----------------------------------------
create or replace function public.parse_card(p text)
returns text
language sql
immutable
as $$
  select case
    when coalesce(p, '') ~* 'KB[[:space:]]*스타뱅킹|KB국민|국민카드|국민은행|671402-|(^|[^a-z])kb([^a-z]|$)' then 'kb'
    when coalesce(p, '') ~* '현대카드|현대[[:space:]]*카드|[Hh]yundai' then 'hyundai'
    when coalesce(p, '') ~* '우리카드|우리[[:space:]]*카드|[Ww]oori'   then 'woori'
    when coalesce(p, '') ~* '토스뱅크|토스[[:space:]]*카드|토스카드|[Tt]oss' then 'toss'
    else 'other'
  end;
$$;

-- 2) 한 줄 알림에서 금액 뒤 가맹점 읽기 ---------------------------
--    "KB스타뱅킹 출금 150,000원 PAYCO결제" → PAYCO결제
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

  -- 2) 금액이 있는 줄의 다음 줄 (현대카드·KB스타뱅킹 여러 줄 형태)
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

  -- 2-1) 금액 뒤 같은 줄에 붙은 가맹점 (한 줄 알림)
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

  -- 3) "OO에서 5,000원을 결제했어요"
  cand := (regexp_match(t, '([0-9A-Za-z가-힣&().[:space:]]{2,40}?)에서[[:space:]]*[0-9,]+[[:space:]]*원'))[1];
  if cand is not null then
    cand := btrim(regexp_replace(cand, '(현대카드|우리카드|토스뱅크|체크카드|신용카드|카드)', ' ', 'g'));
    if cand <> '' then
      return cand;
    end if;
  end if;

  -- 4) 뒤에서부터: 한글이 있고 메타 단어가 아닌 줄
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

-- 3) 확인 ------------------------------------------------------
-- select public.parse_amount('출금 150,000원' || chr(10) || 'PAYCO결제' || chr(10) || '671402-**-***342' || chr(10) || '잔액 291,882원');  -- 150000
-- select public.parse_merchant('출금 150,000원' || chr(10) || 'PAYCO결제' || chr(10) || '671402-**-***342' || chr(10) || '잔액 291,882원'); -- PAYCO결제
-- select public.parse_card('출금 150,000원' || chr(10) || 'PAYCO결제' || chr(10) || '671402-**-***342');                            -- kb
