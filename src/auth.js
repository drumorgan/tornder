import { supabaseUrl, supabaseAnonKey } from './supabase.js';
import { callTornApi } from './torn-api.js';
import { showToast } from './ui/toast.js';
import { setPlayerId, setSessionToken, navigate, updateUserCount } from './main.js';

export function renderLogin(container) {
  container.innerHTML = `
    <div class="screen login-screen">
      <div class="login-card">
        <h2>Welcome to Tornder</h2>
        <p class="login-subtitle">Swipe your way through Torn City</p>
        <p class="gv-intro">Enter your GiroVagabondo Suite Key once — we'll remember you so you can jump straight in next time.</p>
        <form id="login-form" class="gv-key-form" autocomplete="off" onsubmit="return false">
          <input type="text" id="api-key-input" class="gv-key-input" placeholder="Your Torn API key" autocomplete="off" autocapitalize="off" spellcheck="false" />
          <button type="button" id="login-btn" class="gv-look-up">Look Up</button>
        </form>
        <a href="https://www.torn.com/preferences.php#tab=api" target="_blank" rel="noopener" class="gv-find-key">Already have your Suite Key? Find it on Torn &rarr;</a>
        <p class="gv-key-note">Need a key? <a href="https://girovagabondo.com/#suite-key" target="_blank" rel="noopener">Create your GiroVagabondo Suite Key</a> — one key for every GiroVagabondo app. Your key is sent to our server once, encrypted with AES-256-GCM, and stored so you can auto-login. Your browser only holds an opaque session token — not the key itself. Sign Out wipes the server-side copy. See our <a href="#api-tos">API Terms of Service</a> below.</p>
      </div>

      <div class="gv-tos tos-box" id="api-tos">
        <p class="gv-tos-title">API Terms of Service</p>
        <div class="gv-tos-scroll">
          <table class="gv-tos-table">
            <thead><tr><th>Data Storage</th><th>Data Sharing</th><th>Purpose of Use</th><th>Key Storage &amp; Sharing</th><th>Key Access Level</th></tr></thead>
            <tbody><tr><td data-label="Data Storage">Persistent — player name, ID, level, age, faction, company, working stats, marriage &amp; property status, stored until you delete your data</td><td data-label="Data Sharing">Shown to other Tornder users only when you opt in (name, level, age, faction, company, working stats)</td><td data-label="Purpose of Use">Public community tool (player matching)</td><td data-label="Key Storage &amp; Sharing">Encrypted at rest (AES-256-GCM) server-side so returning visitors can auto-login / Not shared. Browser holds only an opaque session token; the raw key is never stored client-side. Sign Out deletes the server-side copy.</td><td data-label="Key Access Level">GiroVagabondo Suite Key (Custom). Tornder reads only: user → basic, profile, properties, workstats</td></tr></tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  const input = document.getElementById('api-key-input');
  const btn = document.getElementById('login-btn');

  btn.addEventListener('click', () => handleLogin(input.value.trim()));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleLogin(input.value.trim());
  });
}

async function handleLogin(key) {
  if (!key) {
    showToast('Please enter your API key');
    return;
  }

  const btn = document.getElementById('login-btn');
  btn.disabled = true;
  btn.textContent = 'Checking…';

  // Step 1: Verify key and get user data
  const userData = await callTornApi({
    section: 'user',
    selections: 'basic,profile,properties,workstats',
    key,
  });

  if (!userData) {
    btn.disabled = false;
    btn.textContent = 'Look Up';
    return;
  }

  const playerId = userData.player_id;
  if (!playerId) {
    showToast('Unexpected response from Torn API');
    btn.disabled = false;
    btn.textContent = 'Look Up';
    return;
  }

  // Step 2: set-api-key checks with Torn that the key is this player's, then
  // builds the profile and flags itself (2026-12-08 security fix). The client
  // no longer sends profile rows.
  // Step 5: Send everything to set-api-key (encrypts + stores server-side)
  const setKeyRes = await fetch(`${supabaseUrl}/functions/v1/set-api-key`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${supabaseAnonKey}`,
    },
    body: JSON.stringify({
      player_id: playerId,
      api_key: key,
    }),
  });

  const setKeyResult = await setKeyRes.json();
  if (!setKeyRes.ok || setKeyResult.error) {
    showToast(`Database error: ${setKeyResult.error || 'Failed to store key'}`);
    btn.disabled = false;
    btn.textContent = 'Look Up';
    return;
  }
  if (!setKeyResult.session_token) {
    showToast('Server did not issue a session token. Please try again.');
    btn.disabled = false;
    btn.textContent = 'Look Up';
    return;
  }

  // Step 6: Store session (player_id + server-issued session token). Both
  // are required to auto-login; without the token, knowing a player_id is
  // not enough for impersonation.
  setPlayerId(playerId);
  setSessionToken(setKeyResult.session_token);
  updateUserCount();

  showToast(`Welcome, ${userData.name}!`, 'success');
  navigate('profile');
}
