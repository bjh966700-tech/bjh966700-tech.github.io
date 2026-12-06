// 방명록: 목록 조회는 누구나, 글쓰기는 GitHub 로그인 또는 손님(이름만 입력) 둘 다 가능,
// 삭제는 로그인한 사람이 자기 글만 (사이트 주인은 모든 글, 손님 글은 주인만)
// 필요한 환경 변수: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (선택: RATE_LIMIT_SALT, OWNER_GITHUB_ID)
const { ipHash, allow } = require("../lib/ratelimit");
const PUBLISHABLE_KEY = "sb_publishable_JfUcCrmNwvuEAmWzZjJu1g_5IPCPRDJ"; // 공개용 키 (브라우저에도 노출되는 값)
const OWNER_GITHUB_ID = process.env.OWNER_GITHUB_ID || "321423967";     // bjh966700-tech 의 GitHub 숫자 ID

const PAGE_SIZE = 30;
// 손님이 쓸 수 없는 이름 (공백·대소문자 무시). 사이트 주인 사칭 방지
const RESERVED_EXACT = ["주인", "사이트주인", "관리자", "운영자", "owner", "admin"];
const RESERVED_PART = ["변재엽", "bjh966700"];
const isReservedName = (name) => {
  const n = name.toLowerCase().replace(/\s/g, "");
  return RESERVED_EXACT.includes(n) || RESERVED_PART.some((w) => n.includes(w));
};

// 브라우저로 내보내는 모양: 내부 사용자 ID(user_id)는 숨기고, 삭제 가능 여부만 서버가 판단해 알려 준다
const toPublic = (row, user) => ({
  id: row.id,
  name: row.name,
  message: row.message,
  avatar_url: row.avatar_url,
  created_at: row.created_at,
  is_guest: !row.user_id,
  can_delete: !!user && (user.githubId === OWNER_GITHUB_ID || (!!row.user_id && row.user_id === user.id)),
});

const json = (status, body) => ({
  statusCode: status,
  headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  body: JSON.stringify(body),
});

// 브라우저가 보낸 로그인 토큰을 Supabase Auth에 확인해 사용자 정보를 얻는다.
// 이름·아이디는 사용자가 바꿀 수 없는 GitHub 연결 정보(identity)에서만 가져온다.
async function getUser(url, event) {
  const auth = event.headers.authorization || event.headers.Authorization || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  const r = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: PUBLISHABLE_KEY, Authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const user = await r.json();
  const gh = (user.identities || []).find((i) => i.provider === "github");
  if (!gh) return null;
  const d = gh.identity_data || {};
  return {
    id: user.id,
    githubId: String(gh.provider_id || d.provider_id || d.sub || gh.id || ""),
    login: d.user_name || d.preferred_username || d.name || "GitHub 사용자",
    avatar: d.avatar_url || null,
  };
}

exports.handler = async (event) => {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return json(500, { error: "서버 환경 변수가 설정되지 않았습니다." });

  const headers = { apikey: key, "Content-Type": "application/json" };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;

  try {
    if (event.httpMethod === "GET") {
      // ?before=글번호 를 주면 그보다 오래된 글을 이어서 가져온다 ("더 보기")
      const before = Number((event.queryStringParameters || {}).before);
      const older = Number.isInteger(before) && before > 0 ? `&id=lt.${before}` : "";
      const [r, user] = await Promise.all([
        fetch(
          `${url}/rest/v1/guestbook?select=id,name,message,avatar_url,user_id,created_at&order=id.desc&limit=${PAGE_SIZE + 1}${older}`,
          { headers }
        ),
        getUser(url, event).catch(() => null), // 로그인했으면 "내 글 삭제" 버튼 표시용
      ]);
      if (!r.ok) { console.error("guestbook select failed", r.status, await r.text()); return json(502, { error: "조회 실패" }); }
      const rows = await r.json();
      return json(200, { items: rows.slice(0, PAGE_SIZE).map((row) => toPublic(row, user)), has_more: rows.length > PAGE_SIZE });
    }

    if (event.httpMethod === "POST") {
      let body;
      try { body = JSON.parse(event.body || "{}"); } catch { return json(400, { error: "잘못된 요청입니다." }); }
      const message = String(body.message || "").trim();
      if (!message || message.length > 300) return json(400, { error: "남길 말은 1~300자로 적어 주세요." });

      const hasToken = /^Bearer\s+\S+/.test(event.headers.authorization || event.headers.Authorization || "");
      let row, user = null;
      if (hasToken) { // GitHub 로그인한 사람: 이름·사진은 GitHub 정보로
        user = await getUser(url, event);
        if (!user) return json(401, { error: "로그인이 만료됐어요. 다시 로그인하거나, 로그아웃한 뒤 이름을 적어 손님으로 남겨 주세요." });
        row = { name: user.login.slice(0, 40), message, user_id: user.id, avatar_url: user.avatar };
      } else { // 손님: 이름만 입력
        // 숨은 칸이 채워져 있으면 봇으로 보고 저장하지 않는다 (사람이 보게 될 수도 있으니 이유를 알려 줌)
        if (body.gb_trap || body.website) return json(400, { error: "자동 입력이 감지돼 저장하지 않았어요. 새로고침한 뒤 직접 다시 써 주세요." });
        const name = String(body.name || "").trim();
        if (!name || name.length > 20) return json(400, { error: "이름은 1~20자로 적어 주세요." });
        if (isReservedName(name)) return json(400, { error: "이 이름은 사이트 주인으로 오해될 수 있어 쓸 수 없어요. 다른 이름을 적어 주세요." });
        row = { name, message, user_id: null, avatar_url: null };
      }

      // 도배 방지: 같은 곳(IP)에서는 10분에 3개까지
      const ok = await allow({
        url, headers, key: `gb:${ipHash(event, process.env.RATE_LIMIT_SALT || key)}`,
        windowSeconds: 10 * 60, max: 3,
      });
      if (!ok) return json(429, { error: "짧은 시간에 글을 너무 많이 남겼어요. 10분쯤 뒤에 다시 남겨 주세요." });

      const r = await fetch(`${url}/rest/v1/guestbook`, {
        method: "POST",
        headers: { ...headers, Prefer: "return=representation" },
        body: JSON.stringify(row),
      });
      if (!r.ok) {
        console.error("guestbook insert failed", r.status, await r.text()); // Netlify 함수 로그에서 원인 확인용
        return json(502, { error: `방명록 서버(Supabase)에 저장하지 못했어요. (코드 ${r.status}) 잠시 후 다시 시도해 주세요.` });
      }
      const [saved] = await r.json();
      return json(200, toPublic(saved, user));
    }

    if (event.httpMethod === "DELETE") {
      const user = await getUser(url, event);
      if (!user) return json(401, { error: "GitHub로 로그인해야 글을 삭제할 수 있어요." });
      const id = Number((event.queryStringParameters || {}).id);
      if (!Number.isInteger(id) || id <= 0) return json(400, { error: "잘못된 글 번호입니다." });
      const isOwner = user.githubId === OWNER_GITHUB_ID;
      // 주인이 아니면 "글 번호 + 내 계정" 둘 다 맞는 글만 지워진다
      const filter = isOwner ? `id=eq.${id}` : `id=eq.${id}&user_id=eq.${user.id}`;
      const r = await fetch(`${url}/rest/v1/guestbook?${filter}`, {
        method: "DELETE",
        headers: { ...headers, Prefer: "return=representation" },
      });
      if (!r.ok) return json(502, { error: "삭제 실패" });
      const rows = await r.json();
      if (!rows.length) return json(isOwner ? 404 : 403, { error: isOwner ? "이미 지워진 글입니다." : "내가 쓴 글만 삭제할 수 있어요." });
      return json(200, { deleted: id });
    }

    return json(405, { error: "허용되지 않는 요청입니다." });
  } catch (e) {
    console.error("guestbook error", e);
    return json(500, { error: "서버 오류" });
  }
};
