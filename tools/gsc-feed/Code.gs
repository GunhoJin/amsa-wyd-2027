/**
 * 암사동성당 WYD — 구글 서치 콘솔 요약 피드 (Apps Script 웹 앱)
 * - 관리자 대시보드(/admin)의 「구글 검색 실적」에 쓰는 숫자만 만들어 돌려줍니다(읽기 전용).
 * - 스크립트 소유자(사이트 관리자) 계정의 서치 콘솔 권한으로 읽으므로 서비스 계정·비밀키가 필요 없습니다.
 * - 배포: 웹 앱 · 실행 계정 "나" · 액세스 "모든 사용자". 주소는 Cloudflare 환경변수 GSC_FEED_URL 에 넣습니다.
 * - 개인 정보는 없습니다(검색어·페이지별 클릭/노출 집계, 사이트맵 상태). 결과는 1시간 캐시.
 */
const SITE = 'sc-domain:amsawyd.com';

function day_(d, add) { return Utilities.formatDate(new Date(d.getTime() + add * 864e5), 'Asia/Seoul', 'yyyy-MM-dd'); }

function api_(path, body) {
  const base = 'https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(SITE);
  const opt = { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (body) { opt.method = 'post'; opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  const r = UrlFetchApp.fetch(base + path, opt);
  const j = JSON.parse(r.getContentText() || '{}');
  if (r.getResponseCode() >= 300) throw new Error('GSC ' + r.getResponseCode() + ': ' + ((j.error && j.error.message) || ''));
  return j;
}

function build_() {
  const now = new Date();
  const end = day_(now, -2), e = new Date(end + 'T00:00:00+09:00');
  const rg = { start: day_(e, -27), end: end, pStart: day_(e, -55), pEnd: day_(e, -28) };
  const q = b => api_('/searchAnalytics/query', b).rows || [];
  const cur = { startDate: rg.start, endDate: rg.end };
  const pick = r => r ? { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position } : { clicks: 0, impressions: 0, ctr: 0, position: 0 };
  const sm = api_('/sitemaps');
  return {
    ok: true, site: SITE, range: rg,
    total: pick(q(cur)[0]), prev: pick(q({ startDate: rg.pStart, endDate: rg.pEnd })[0]),
    daily: q(Object.assign({ dimensions: ['date'], rowLimit: 100 }, cur)).map(r => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions })),
    queries: q(Object.assign({ dimensions: ['query'], rowLimit: 10 }, cur)).map(r => Object.assign({ key: r.keys[0] }, pick(r))),
    pages: q(Object.assign({ dimensions: ['page'], rowLimit: 10 }, cur)).map(r => Object.assign({ key: r.keys[0].replace(/^https?:\/\/[^/]+/, '') || '/' }, pick(r))),
    sitemaps: (sm.sitemap || []).map(s => ({
      path: s.path, lastDownloaded: s.lastDownloaded || '', lastSubmitted: s.lastSubmitted || '',
      errors: Number(s.errors || 0), warnings: Number(s.warnings || 0), pending: !!s.isPending,
      submitted: (s.contents || []).reduce((a, c) => a + Number(c.submitted || 0), 0),
    })),
    generated: now.toISOString(),
  };
}

function doGet() {
  const cache = CacheService.getScriptCache();
  let out = cache.get('gsc');
  if (!out) {
    try { out = JSON.stringify(build_()); cache.put('gsc', out, 3600); }
    catch (err) { out = JSON.stringify({ ok: false, reason: 'api-error', message: String(err.message || err).slice(0, 300) }); }
  }
  return ContentService.createTextOutput(out).setMimeType(ContentService.MimeType.JSON);
}

/** 편집기에서 ▶ 한 번 실행: 권한 승인 + 결과 확인 */
function test() { Logger.log(JSON.stringify(build_()).slice(0, 2000)); }
