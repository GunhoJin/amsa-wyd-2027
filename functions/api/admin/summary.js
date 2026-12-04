// 관리자 대시보드 데이터 (/api/admin/summary) — _middleware.js 의 로그인 검증을 통과한 요청만 들어옵니다.
// 구글 서치 콘솔: GSC_FEED_URL(tools/gsc-feed Apps Script 웹 앱, 관리자 계정 권한·비밀키 없음)을 우선 쓰고,
//   없으면 서비스 계정(GSC_SA_JSON)으로 직접 읽습니다(읽기 전용).
//   GSC_SA_JSON  서비스 계정 키(JSON 전체). 서치 콘솔 › 설정 › 사용자 및 권한에서 이 계정 이메일을 "제한됨" 사용자로 추가
//   GSC_SITE     (선택) 기본 sc-domain:amsawyd.com
// 네이버 서치어드바이저는 공개 통계 API가 없어 화면에서 바로가기로 연결하고, 여기서는 사이트 점검만 합니다.
// 비공개 바로가기(선택): BOOTH_ADMIN_URL, BOOTH_SHEET_URL, REQUEST_SHEET_URL

const json = o => new Response(JSON.stringify(o), {
  headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
});

// ── 날짜 (서울 기준) ──
const day = (d, add = 0) => new Date(d.getTime() + add * 864e5).toISOString().slice(0, 10);
function ranges() {
  const kst = new Date(Date.now() + 9 * 3600e3);
  const end = day(kst, -2);                       // 서치 콘솔 데이터는 2~3일 늦게 들어옴
  const e = new Date(end + "T00:00:00Z");
  return { start: day(e, -27), end, pStart: day(e, -55), pEnd: day(e, -28) };
}

// ── 구글 서비스 계정 토큰 ──
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uStr = s => b64u(new TextEncoder().encode(s));
async function googleToken(sa) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64uStr(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64uStr(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: sa.token_uri || "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const pem = String(sa.private_key).replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(head + "." + body));
  const r = await fetch(sa.token_uri || "https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: head + "." + body + "." + b64u(sig) }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error("token: " + (j.error_description || j.error || r.status));
  return j.access_token;
}

async function gscFeed(url) {
  try {
    const r = await fetch(url, { redirect: "follow", cf: { cacheTtl: 600 } });
    const j = await r.json();
    return j && typeof j === "object" ? j : { ok: false, reason: "api-error", message: "빈 응답" };
  } catch (e) { return { ok: false, reason: "api-error", message: "피드 응답을 읽지 못했습니다" }; }
}

async function gsc(env) {
  if (env.GSC_FEED_URL) return gscFeed(env.GSC_FEED_URL);   // Apps Script 피드(비밀키 없음) 우선
  if (!env.GSC_SA_JSON) return { ok: false, reason: "not-configured" };
  const site = env.GSC_SITE || "sc-domain:amsawyd.com";
  const rg = ranges();
  const cache = caches.default, ck = new Request(`https://cache.amsawyd.internal/gsc/${encodeURIComponent(site)}/${rg.end}`);
  const hit = await cache.match(ck);
  if (hit) return { ...(await hit.json()), cached: true };
  let sa; try { sa = JSON.parse(env.GSC_SA_JSON); } catch (e) { return { ok: false, reason: "bad-key" }; }
  try {
    const tok = await googleToken(sa);
    const base = "https://www.googleapis.com/webmasters/v3/sites/" + encodeURIComponent(site);
    const q = async body => {
      const r = await fetch(base + "/searchAnalytics/query", {
        method: "POST", headers: { authorization: "Bearer " + tok, "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const j = await r.json();
      if (!r.ok) throw new Error("query " + r.status + ": " + ((j.error && j.error.message) || ""));
      return j.rows || [];
    };
    const cur = { startDate: rg.start, endDate: rg.end };
    const [tot, prev, byDate, queries, pages, sm] = await Promise.all([
      q(cur), q({ startDate: rg.pStart, endDate: rg.pEnd }),
      q({ ...cur, dimensions: ["date"], rowLimit: 100 }),
      q({ ...cur, dimensions: ["query"], rowLimit: 10 }),
      q({ ...cur, dimensions: ["page"], rowLimit: 10 }),
      fetch(base + "/sitemaps", { headers: { authorization: "Bearer " + tok } }).then(r => r.json()).catch(() => ({})),
    ]);
    const pick = r => r ? { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position } : { clicks: 0, impressions: 0, ctr: 0, position: 0 };
    const out = {
      ok: true, site, range: rg,
      total: pick(tot[0]), prev: pick(prev[0]),
      daily: byDate.map(r => ({ date: r.keys[0], clicks: r.clicks, impressions: r.impressions })),
      queries: queries.map(r => ({ key: r.keys[0], ...pick(r) })),
      pages: pages.map(r => ({ key: r.keys[0].replace(/^https?:\/\/[^/]+/, "") || "/", ...pick(r) })),
      sitemaps: (sm.sitemap || []).map(s => ({
        path: s.path, lastDownloaded: s.lastDownloaded || "", lastSubmitted: s.lastSubmitted || "",
        errors: Number(s.errors || 0), warnings: Number(s.warnings || 0), pending: !!s.isPending,
        submitted: (s.contents || []).reduce((a, c) => a + Number(c.submitted || 0), 0),
      })),
    };
    await cache.put(ck, new Response(JSON.stringify(out), { headers: { "cache-control": "max-age=3600" } }));
    return out;
  } catch (e) {
    return { ok: false, reason: "api-error", message: String(e.message || e).slice(0, 300) };
  }
}

// ── 사이트 점검 (구글·네이버 공통) ──
async function checks(origin) {
  const get = async p => {
    try { const r = await fetch(origin + p, { cf: { cacheTtl: 0 } }); return { status: r.status, text: r.ok ? await r.text() : "" }; }
    catch (e) { return { status: 0, text: "" }; }
  };
  const [home, robots, sitemap, rss, en] = await Promise.all(["/", "/robots.txt", "/sitemap.xml", "/rss.xml", "/en/"].map(get));
  const m = (s, re) => (s.match(re) || [])[1] || "";
  const items = [...rss.text.matchAll(/<item>[\s\S]*?<title>([\s\S]*?)<\/title>[\s\S]*?<pubDate>([\s\S]*?)<\/pubDate>/g)];
  return [
    { k: "홈 화면", ok: home.status === 200, v: home.status === 200 ? m(home.text, /<title>([^<]*)<\/title>/) : "응답 " + home.status },
    { k: "검색 설명(description)", ok: /<meta name="description"/.test(home.text), v: m(home.text, /<meta name="description" content="([^"]*)"/).slice(0, 80) },
    { k: "네이버 소유 확인 태그", ok: /naver-site-verification/.test(home.text), v: /naver-site-verification/.test(home.text) ? "있음" : "없음" },
    { k: "구조화 데이터(JSON-LD)", ok: /application\/ld\+json/.test(home.text), v: m(home.text, /"name":\s*"([^"]+)"/) || "없음" },
    { k: "robots.txt", ok: robots.status === 200 && !/Disallow:\s*\/\s*$/m.test(robots.text), v: robots.status === 200 ? (/Sitemap:/i.test(robots.text) ? "사이트맵 안내 있음" : "사이트맵 안내 없음") : "응답 " + robots.status },
    { k: "sitemap.xml", ok: sitemap.status === 200, v: sitemap.status === 200 ? (sitemap.text.match(/<loc>/g) || []).length + "개 주소" : "응답 " + sitemap.status },
    { k: "rss.xml", ok: rss.status === 200 && items.length > 0, v: items.length ? `${items.length}개 소식 · 최신 「${items[0][1].trim().slice(0, 40)}」` : "응답 " + rss.status },
    { k: "영문판 /en/", ok: en.status === 200, v: en.status === 200 ? "열림" : "응답 " + en.status },
  ];
}

async function ops(origin) {
  const get = p => fetch(origin + p).then(r => r.ok ? r.json() : null).catch(() => null);
  const [b, r] = await Promise.all([get("/api/booths"), get("/api/rosary")]);
  const caps = { exp: 4, snack: 6, market: 10 };
  const booths = b && b.ok ? Object.keys(caps).map(k => ({ zone: k, taken: (b.booths[k] || []).length, cap: caps[k] })) : null;
  const rosary = r && r.ok ? { total: r.total, percent: r.percent, fetchedAt: r.fetchedAt || "" } : null;
  return { booths, boothsUpdated: b && b.updated || "", rosary };
}

export async function onRequestGet({ request, env, data }) {
  const origin = new URL(request.url).origin;
  const [search, site, op] = await Promise.all([gsc(env), checks(origin), ops(origin)]);
  return json({
    ok: true, user: data.admin && data.admin.email, generated: new Date().toISOString(),
    search, checks: site, ops: op,
    private: {
      boothAdmin: env.BOOTH_ADMIN_URL || "", boothSheet: env.BOOTH_SHEET_URL || "", requestSheet: env.REQUEST_SHEET_URL || "",
    },
  });
}
