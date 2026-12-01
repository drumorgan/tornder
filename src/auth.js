import { supabase, supabaseUrl, supabaseAnonKey } from './supabase.js';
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

  // Step 2: Derive Torn-verified flags
  const isSingle = !userData.married || userData.married.spouse_id === 0;
  const hasIsland = userData.property === 'Private Island';
  const isDirector = userData.job && userData.job.job === 'Director';

  // Step 3: Build player + flags data, send to set-api-key Edge Function
  // The Edge Function encrypts the key and stores everything server-side.
  // The plaintext API key is NEVER written to the DB from the client.
  const playerData = {
    torn_player_id: playerId,
    name: userData.name,
    faction_id: userData.faction?.faction_id || null,
    faction_name: userData.faction?.faction_name || null,
    company_id: userData.job?.company_id || null,
    company_name: userData.job?.company_name || null,
    company_role: userData.job?.job || null,
    company_type: userData.job?.company_type || null,
    level: userData.level || null,
    age: userData.age || null,
    last_action: userData.last_action?.timestamp ? new Date(userData.last_action.timestamp * 1000).toISOString() : null,
    manual_labor: userData.manual_labor || null,
    intelligence: userData.intelligence || null,
    endurance: userData.endurance || null,
    last_verified: new Date().toISOString(),
  };

  // Step 4: Build flags (Torn-verified fields only, preserve user opt-ins)
  // Fetch existing flags so we can preserve user opt-ins
  const { data: existingFlags } = await supabase
    .from('flags')
    .select('*')
    .eq('torn_player_id', playerId)
    .single();

  const flagsRow = {
    torn_player_id: playerId,
    is_single: isSingle,
    has_island: hasIsland,
    is_director: isDirector,
    seeking_marriage: existingFlags?.seeking_marriage ?? false,
    island_open: existingFlags?.island_open ?? false,
    seeking_island: existingFlags?.seeking_island ?? false,
    company_hiring: existingFlags?.company_hiring ?? false,
    seeking_job: existingFlags?.seeking_job ?? (!isDirector),
    preferred_company_types: existingFlags?.preferred_company_types ?? null,
    train_selling: existingFlags?.train_selling ?? false,
    train_buying: existingFlags?.train_buying ?? false,
    updated_at: new Date().toISOString(),
  };

  // Clear opt-ins that no longer make sense after re-verification
  if (!isSingle) flagsRow.seeking_marriage = false;
  if (!hasIsland) flagsRow.island_open = false;
  if (hasIsland) flagsRow.seeking_island = false;
  if (!isDirector) flagsRow.company_hiring = false;
  if (!isDirector) flagsRow.train_selling = false;
  if (isDirector) flagsRow.seeking_job = false;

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
      player_data: playerData,
      flags_data: flagsRow,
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
