// Cloudflare Pages Function: gives a signed-in user short-lived TURN credentials,
// so calls still connect behind strict Wi-Fi / mobile networks.
// Needs these settings in Cloudflare Pages (Settings > Variables and Secrets):
//   TURN_KEY_ID         (from Cloudflare dashboard > Realtime > TURN)
//   TURN_KEY_API_TOKEN  (secret, from the same page)
// It also reuses VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY that you already set.
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

export async function onRequest({ request, env }) {
  if (request.method !== "POST") return json({ error: "Use POST" }, 405);
  if (!env.TURN_KEY_ID || !env.TURN_KEY_API_TOKEN) return json({ error: "TURN is not set up" }, 501);
  const supaUrl = env.VITE_SUPABASE_URL || env.SUPABASE_URL;
  const supaKey = env.VITE_SUPABASE_ANON_KEY || env.SUPABASE_ANON_KEY;
  const auth = request.headers.get("authorization") || "";
  if (!supaUrl || !supaKey || !/^Bearer\s+\S+/i.test(auth)) return json({ error: "Not signed in" }, 401);

  // Only people who are really signed in to this journal may get credentials
  const who = await fetch(`${supaUrl}/auth/v1/user`, { headers: { authorization: auth, apikey: supaKey } });
  if (!who.ok) return json({ error: "Not signed in" }, 401);

  const body = JSON.stringify({ ttl: 6 * 3600 });
  const headers = { authorization: `Bearer ${env.TURN_KEY_API_TOKEN}`, "content-type": "application/json" };
  const base = `https://rtc.live.cloudflare.com/v1/turn/keys/${env.TURN_KEY_ID}/credentials`;
  let r = await fetch(`${base}/generate-ice-servers`, { method: "POST", headers, body });
  if (!r.ok) r = await fetch(`${base}/generate`, { method: "POST", headers, body });
  if (!r.ok) return json({ error: "TURN service refused the request" }, 502);
  const data = await r.json();
  return json({ iceServers: data.iceServers || null });
}
