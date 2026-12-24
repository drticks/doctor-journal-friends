# Calls setup (Stage 4)

1. Supabase SQL Editor: run `supabase/stage4_calls.sql` (after stages 1, 2, 3).
2. Deploy as usual. Calls already work on most networks with only this.

## Optional but recommended: TURN (helps on strict Wi-Fi / some mobile networks)
1. Cloudflare dashboard -> Realtime -> TURN -> create a TURN key. Copy the **Key ID** and the **API token**.
2. Cloudflare dashboard -> Workers & Pages -> your project -> Settings -> Variables and Secrets. Add:
   - `TURN_KEY_ID` = the Key ID
   - `TURN_KEY_API_TOKEN` = the API token (type: Secret)
   (`VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are already there and are reused.)
3. Re-deploy (push any commit, or "Retry deployment").

The function is `functions/api/turn.js`. Only signed-in users can get credentials.
