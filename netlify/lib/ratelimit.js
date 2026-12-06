// 도배 방지: 요청한 사람의 IP를 해시로 바꿔 Supabase의 hit_rate_limit 함수로 횟수를 센다.
// IP 원본은 어디에도 저장하지 않는다.
const crypto = require("crypto");

function clientIp(event) {
  const h = event.headers || {};
  return (
    h["x-nf-client-connection-ip"] ||
    h["client-ip"] ||
    String(h["x-forwarded-for"] || "").split(",")[0].trim() ||
    "unknown"
  );
}

function ipHash(event, secret) {
  return crypto.createHash("sha256").update(`${secret}:${clientIp(event)}`).digest("hex").slice(0, 32);
}

// 허용이면 true, 횟수를 넘었으면 false.
// 아직 supabase.sql 의 새 부분을 실행하지 않았거나 DB 오류가 나면, 사이트가 멈추지 않도록 허용(true)하고 로그만 남긴다.
async function allow({ url, headers, key, windowSeconds, max }) {
  try {
    const r = await fetch(`${url}/rest/v1/rpc/hit_rate_limit`, {
      method: "POST",
      headers,
      body: JSON.stringify({ p_key: key, p_window_seconds: windowSeconds, p_max: max }),
    });
    if (!r.ok) {
      console.error("rate limit check failed (supabase.sql 의 도배 방지 부분을 실행했는지 확인)", r.status, await r.text());
      return true;
    }
    return (await r.json()) === true;
  } catch (e) {
    console.error("rate limit check error", e);
    return true;
  }
}

module.exports = { ipHash, allow };
