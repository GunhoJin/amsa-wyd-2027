// 관리자 API 잠금 (/api/admin/*)
// Cloudflare Zero Trust Access 로 /admin 과 /api/admin/* 을 잠근 뒤, Access 가 넣어 주는 로그인 토큰(JWT)을 여기서 한 번 더 검증합니다.
// 필요한 Cloudflare Pages 환경변수:
//   ACCESS_TEAM_DOMAIN  예) amsawyd.cloudflareaccess.com   (Zero Trust › 설정 › 팀 도메인)
//   ACCESS_AUD          Access 애플리케이션의 "애플리케이션 대상(AUD) 태그"
//   ADMIN_EMAILS        (선택) 쉼표로 구분한 허용 이메일. 비우면 Access 정책만 따름
// 설정이 없거나 토큰이 틀리면 데이터는 절대 내보내지 않습니다(잠긴 상태가 기본).

const json = (o, status) => new Response(JSON.stringify(o), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" },
});

const b64u = s => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), c => c.charCodeAt(0));
const dec = s => JSON.parse(new TextDecoder().decode(b64u(s)));

let JWKS = { at: 0, keys: [] };
async function keys(team) {
  if (Date.now() - JWKS.at < 3600e3 && JWKS.keys.length) return JWKS.keys;
  const r = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("certs " + r.status);
  JWKS = { at: Date.now(), keys: (await r.json()).keys || [] };
  return JWKS.keys;
}

function cookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp("(?:^|;\\s*)" + name + "=([^;]+)"));
  return m ? m[1] : "";
}

async function verify(token, env) {
  const [h, p, sig] = token.split(".");
  if (!h || !p || !sig) return null;
  const head = dec(h), body = dec(p);
  if (head.alg !== "RS256") return null;
  const jwk = (await keys(env.ACCESS_TEAM_DOMAIN)).find(k => k.kid === head.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64u(sig), new TextEncoder().encode(h + "." + p));
  if (!ok) return null;
  const now = Math.floor(Date.now() / 1000);
  const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
  if (!aud.includes(env.ACCESS_AUD)) return null;
  if (body.exp && body.exp < now) return null;
  if (body.iss && body.iss !== `https://${env.ACCESS_TEAM_DOMAIN}`) return null;
  return body;
}

export async function onRequest(context) {
  const { request, env } = context;
  const missing = ["ACCESS_TEAM_DOMAIN", "ACCESS_AUD"].filter(k => !env[k]);
  if (missing.length) return json({ ok: false, locked: true, reason: "access-not-configured", missing }, 503);
  const token = request.headers.get("cf-access-jwt-assertion") || cookie(request, "CF_Authorization");
  if (!token) return json({ ok: false, locked: true, reason: "login-required" }, 401);
  let claims = null;
  try { claims = await verify(token, env); } catch (e) { return json({ ok: false, locked: true, reason: "verify-failed" }, 503); }
  if (!claims) return json({ ok: false, locked: true, reason: "invalid-token" }, 403);
  const allow = String(env.ADMIN_EMAILS || "").split(",").map(s => s.trim().toLowerCase()).filter(Boolean);
  const email = String(claims.email || "").toLowerCase();
  if (allow.length && !allow.includes(email)) return json({ ok: false, locked: true, reason: "not-allowed", email }, 403);
  context.data.admin = { email };
  return context.next();
}
