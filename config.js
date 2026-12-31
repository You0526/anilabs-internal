/* =========================================================================
 *  애니랩스 사내 관리 사이트 v1 — 설정 파일
 *
 *  ⚠️ 여기에는 Supabase 프로젝트의 "공개" 값 두 개만 넣습니다.
 *     · SUPABASE_URL      : Supabase 콘솔 → Project Settings → API → Project URL
 *     · SUPABASE_ANON_KEY : 같은 화면의 anon / public 클라이언트 키
 *     · service role(관리자 비밀) 키는 절대 넣지 마세요. (RLS 를 우회하는 관리자 키입니다)
 *
 *  실제 재고·판매가·시세 데이터는 이 파일에 쓰지 않습니다.
 *  로그인한 직원의 토큰으로 Supabase REST(/rest/v1/items)를 호출해 불러옵니다.
 * ========================================================================= */
window.APP_CONFIG = {
  /* 예: "https://<project-ref>.supabase.co" */
  SUPABASE_URL: 'https://aipegmjxrmupaekscvdm.supabase.co',

  /* Supabase 콘솔 → Project Settings → API → anon / public 키 (공개 클라이언트 키) */
  SUPABASE_ANON_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImFpcGVnbWp4cm11cGFla3NjdmRtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTg2OTgwOTYsImV4cCI6MjExNDI3NDA5Nn0.VLcbdPGamg5DugJAUKCRwiLPfaRozrorY4y-lLyUsLY',

  /* 기본 환율: 1엔 ≈ 9.2원. 아래 숫자만 바꾸면 사이트 전체 원/엔 환산에 반영됩니다. */
  JPY_TO_KRW_RATE: 9.2,

  /* Supabase Storage → 공개 버킷 이름 (상품 이미지 스프라이트 sp_00~sp_13.jpg 업로드 위치) */
  SPRITE_BUCKET: 'product-images'
};
