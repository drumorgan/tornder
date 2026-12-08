import { showToast } from './ui/toast.js';
import { renderLogin } from './auth.js';
import { renderProfile } from './profile.js';
import { renderBrowse } from './browse.js';
import { supabaseUrl, supabaseAnonKey } from './supabase.js';
import { api } from './api.js';

const container = document.getElementById('screen-container');
const nav = document.getElementById('main-nav');
const navButtons = nav.querySelectorAll('[data-screen]');

let currentScreen = null;

export function getPlayerId() {
  return localStorage.getItem('tornder_player_id');
}

export function setPlayerId(id) {
  if (id) localStorage.setItem('tornder_player_id', String(id));
  else localStorage.removeItem('tornder_player_id');
}

// Session token issued by `set-api-key`. Must be sent alongside player_id
// on auto-login so the server can verify this browser actually owns the
// account — knowing someone's Torn player_id is no longer enough.
export function getSessionToken() {
  return localStorage.getItem('tornder_session_token');
}

export function setSessionToken(token) {
  if (token) localStorage.setItem('tornder_session_token', String(token));
  else localStorage.removeItem('tornder_session_token');
}

export function clearSession() {
  setPlayerId(null);
  setSessionToken(null);
}

export function navigate(screen) {
  container.innerHTML = '';
  currentScreen = screen;

  navButtons.forEach(btn => {
    btn.classList.toggle('active', btn.dataset.screen === screen);
  });

  switch (screen) {
    case 'login':
      nav.classList.add('hidden');
      renderLogin(container);
      break;
    case 'profile':
      nav.classList.remove('hidden');
      renderProfile(container);
      break;
    case 'browse':
      nav.classList.remove('hidden');
      renderBrowse(container);
      break;
    default:
      navigate('login');
  }
}

// Nav click handlers
navButtons.forEach(btn => {
  btn.addEventListener('click', () => navigate(btn.dataset.screen));
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  // Deletes the stored (encrypted) key server-side, as the sign-in page says.
  await api('sign-out', {}, { quiet: true });
  clearSession();
  showToast('Logged out', 'info');
  navigate('login');
});

// Boot: try auto-login if we have a stored player_id + session token.
// Hard cutover from the old session shape: if either is missing (e.g.
// pre-token-fix install), force re-entry of the API key.
async function boot() {
  const existingId = getPlayerId();
  const sessionToken = getSessionToken();
  if (!existingId || !sessionToken) {
    clearSession();
    navigate('login');
    return;
  }

  container.innerHTML = '<div class="screen"><div class="deck-loading">Signing in...</div></div>';

  try {
    const res = await fetch(`${supabaseUrl}/functions/v1/auto-login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${supabaseAnonKey}`,
      },
      body: JSON.stringify({
        player_id: Number(existingId),
        session_token: sessionToken,
      }),
    });

    const data = await res.json();

    if (data.success) {
      showToast(`Welcome back, ${data.name}!`, 'success');
      navigate('profile');
    } else if (data.error === 'torn_unavailable') {
      // Transient Torn outage (rate limit, 5xx, paused / inactive key). The
      // session is still good on our side — keep localStorage intact so the
      // next page load can retry. Previously ANY non-success wiped the
      // session and forced the user to re-enter their API key.
      showToast('Torn API is busy — try again in a moment.', 'info');
      navigate('login');
    } else {
      clearSession();
      if (data.error === 'key_invalid') {
        showToast('Your API key expired or was revoked. Please log in again.');
      } else if (data.error === 'unauthorized') {
        showToast('Session expired. Please log in again.');
      }
      navigate('login');
    }
  } catch (err) {
    // Network blip between the browser and our edge function. Leave the
    // stored session alone — re-prompting for the API key over a flaky
    // connection is the wrong answer.
    showToast(`Connection error: ${err.message}`);
    navigate('login');
  }
}

boot();

// Update total user count in header
let statsPromise = null;
function loadStats(force = false) {
  if (force || !statsPromise) statsPromise = api('stats', {}, { quiet: true, auth: false });
  return statsPromise;
}

async function updateUserCount() {
  const s = await loadStats(true);
  const count = s && !s.error ? s.players : null;
  const el = document.getElementById('user-count');
  if (el && count !== null) {
    el.textContent = `${count} Torn Citizen${count !== 1 ? 's' : ''} and counting`;
  }
}

// Update love connections count in header
async function updateLoveConnections() {
  const s = await loadStats();
  const matchCount = s && !s.error ? Number(s.love_connections) || 0 : 0;

  const el = document.getElementById('love-connections');
  if (el) {
    el.textContent = `\u{1F495} ${matchCount} Love Connection${matchCount !== 1 ? 's' : ''} made`;
  }
}

updateUserCount();
updateLoveConnections();

export { updateUserCount, updateLoveConnections };
