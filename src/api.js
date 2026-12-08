// All Tornder data goes through the tornder-api Edge Function (2026-12-08
// security fix): the browser no longer reads or writes the database tables
// directly. The function checks the session (player_id + session_token).
import { supabaseUrl, supabaseAnonKey } from './supabase.js';
import { getPlayerId, getSessionToken } from './main.js';
import { showToast } from './ui/toast.js';

// Returns the parsed JSON, or { error } (never throws). Shows a toast on
// failure unless quiet is set.
export async function api(action, payload = {}, { quiet = false, auth = true } = {}) {
  const body = { action, ...payload };
  if (auth) {
    body.player_id = Number(getPlayerId());
    body.session_token = getSessionToken();
  }
  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/tornder-api`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${supabaseAnonKey}`,
        'apikey': supabaseAnonKey,
      },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({ error: `Server answered ${res.status}` }));
    if (!res.ok && !data.error) data.error = `Server answered ${res.status}`;
    if (data && data.error && !quiet) showToast(`Tornder: ${data.error}`);
    return data;
  } catch (err) {
    if (!quiet) showToast(`Couldn't reach Tornder: ${err.message}`);
    return { error: err.message };
  }
}
