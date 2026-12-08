// tornder-api: every Tornder read and write that touches player data.
//
// Why (2026-12-08): the website used to read and write the players / flags /
// interests / dismissed tables straight from the browser with the public key,
// so anyone could change anyone's flags, like or pass for them, and read who
// liked whom. Migration 011 removes those open table rules; from then on only
// this function (service role) touches the tables, and every action checks
// who is asking:
//
//   website       { player_id, session_token }  (hash checked against player_secrets)
//   Torn PDA      { api_key }                   (Torn user/basic says whose key it is;
//                                                the key is not stored here)
//
// Single file, no _shared imports, so it can also be pasted into the dashboard.
// Deploy with --no-verify-jwt (the GiroVagabondo Suite calls it without a JWT).

import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } })

const CATEGORIES = ['marriage', 'island', 'company', 'train']
// Opt-ins the player chooses. Everything else on `flags` comes from Torn.
const USER_FLAGS = ['seeking_marriage', 'island_open', 'seeking_island', 'company_hiring', 'seeking_job', 'train_selling', 'train_buying']
const FLAG_COLS = 'torn_player_id, is_single, seeking_marriage, has_island, island_open, seeking_island, is_director, company_hiring, seeking_job, preferred_company_types, train_selling, train_buying'
const CARD_COLS = 'torn_player_id, name, faction_id, faction_name, company_id, company_name, company_role, company_type, company_stars, level, age, last_action, manual_labor, intelligence, endurance'

// ---- crypto (same as auto-login / set-api-key) --------------------------------

function base64ToBytes(b64: string): Uint8Array {
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}
async function decryptApiKey(ciphertextB64: string, ivB64: string): Promise<string> {
  const rawKey = Deno.env.get('API_KEY_ENCRYPTION_KEY')
  if (!rawKey) throw new Error('Missing API_KEY_ENCRYPTION_KEY env var')
  const key = await crypto.subtle.importKey('raw', base64ToBytes(rawKey), { name: 'AES-GCM' }, false, ['decrypt'])
  const out = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(ivB64) }, key, base64ToBytes(ciphertextB64))
  return new TextDecoder().decode(out)
}
async function sha256Hex(input: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input))
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('')
}
function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// ---- rules shared with the website ----------------------------------------------

function isInterestActive(flags: any, category: string): boolean {
  if (!flags) return false
  switch (category) {
    case 'marriage': return !!flags.seeking_marriage
    case 'island': return !!(flags.island_open || flags.seeking_island)
    case 'company': return !!(flags.company_hiring || flags.seeking_job)
    case 'train': return !!(flags.train_selling || flags.train_buying)
    default: return false
  }
}

// Which opt-ins Torn allows right now (same rules the site's refresh uses).
function allowedFlags(f: any): Record<string, boolean> {
  return {
    seeking_marriage: !!f.is_single,
    island_open: !!f.has_island,
    seeking_island: !f.has_island,
    company_hiring: !!f.is_director,
    seeking_job: !f.is_director,
    train_selling: !!f.is_director,
    train_buying: true,
  }
}

// Torn data -> players row + Torn-verified flags (opt-ins kept, then cleared
// where Torn no longer allows them). Used by refresh; set-api-key has a copy.
async function tornProfile(apiKey: string): Promise<any> {
  const r = await fetch(`https://api.torn.com/user/?selections=basic,profile,properties,workstats&key=${encodeURIComponent(apiKey)}`)
  return await r.json()
}

async function writeFromTorn(supabase: any, playerId: number, u: any, apiKey: string) {
  const isSingle = !u.married || u.married.spouse_id === 0
  const hasIsland = u.property === 'Private Island'
  const isDirector = !!(u.job && u.job.job === 'Director')
  let companyStars: number | null = null
  if (u.job?.company_id) {
    try {
      const cr = await fetch(`https://api.torn.com/company/${u.job.company_id}?selections=profile&key=${encodeURIComponent(apiKey)}`)
      const cd = await cr.json()
      if (cd?.company?.rating) companyStars = cd.company.rating
    } catch (_) { /* stars are optional */ }
  }
  const nowIso = new Date().toISOString()
  const { error: pErr } = await supabase.from('players').upsert({
    torn_player_id: playerId,
    name: u.name,
    faction_id: u.faction?.faction_id || null,
    faction_name: u.faction?.faction_name || null,
    company_id: u.job?.company_id || null,
    company_name: u.job?.company_name || null,
    company_role: u.job?.job || null,
    company_type: u.job?.company_type || null,
    company_stars: companyStars,
    level: u.level || null,
    age: u.age || null,
    last_action: u.last_action?.timestamp ? new Date(u.last_action.timestamp * 1000).toISOString() : null,
    manual_labor: u.manual_labor || null,
    intelligence: u.intelligence || null,
    endurance: u.endurance || null,
    last_verified: nowIso,
  }, { onConflict: 'torn_player_id' })
  if (pErr) throw new Error('players: ' + pErr.message)

  const { data: existing } = await supabase.from('flags').select(FLAG_COLS).eq('torn_player_id', playerId).maybeSingle()
  const f: Record<string, any> = {
    torn_player_id: playerId,
    is_single: isSingle,
    has_island: hasIsland,
    is_director: isDirector,
    seeking_marriage: existing?.seeking_marriage ?? false,
    island_open: existing?.island_open ?? false,
    seeking_island: existing?.seeking_island ?? false,
    company_hiring: existing?.company_hiring ?? false,
    seeking_job: existing?.seeking_job ?? !isDirector,
    preferred_company_types: existing?.preferred_company_types ?? null,
    train_selling: existing?.train_selling ?? false,
    train_buying: existing?.train_buying ?? false,
    updated_at: nowIso,
  }
  const ok = allowedFlags(f)
  for (const k of USER_FLAGS) if (!ok[k]) f[k] = false
  const { error: fErr } = await supabase.from('flags').upsert(f, { onConflict: 'torn_player_id' })
  if (fErr) throw new Error('flags: ' + fErr.message)
}

// ---- who is asking -----------------------------------------------------------------

type Caller = { id: number; key?: string; via: 'session' | 'pda' }

async function resolveCaller(supabase: any, body: any): Promise<Caller | Response> {
  if (body.player_id && body.session_token) {
    const pid = Number(body.player_id)
    const { data: secret } = await supabase
      .from('player_secrets')
      .select('session_token_hash, api_key_enc, api_key_iv')
      .eq('torn_player_id', pid)
      .maybeSingle()
    const provided = await sha256Hex(String(body.session_token))
    if (!secret?.session_token_hash || !timingSafeEqual(provided, secret.session_token_hash)) {
      return json({ error: 'unauthorized' }, 401)
    }
    return { id: pid, via: 'session' }
  }
  if (body.api_key) {
    try {
      const r = await fetch(`https://api.torn.com/user/?selections=basic&key=${encodeURIComponent(String(body.api_key))}`)
      const d = await r.json()
      if (d?.player_id) return { id: Number(d.player_id), key: String(body.api_key), via: 'pda' }
      return json({ error: 'Torn API: ' + (d?.error?.error || 'no player id'), torn_error_code: d?.error?.code }, 401)
    } catch (_) {
      return json({ error: 'Could not reach Torn to check your key.' }, 502)
    }
  }
  return json({ error: 'unauthorized' }, 401)
}

async function storedKey(supabase: any, id: number): Promise<string | null> {
  const { data } = await supabase.from('player_secrets').select('api_key_enc, api_key_iv').eq('torn_player_id', id).maybeSingle()
  if (!data?.api_key_enc || !data?.api_key_iv) return null
  return await decryptApiKey(data.api_key_enc, data.api_key_iv)
}

async function flagsMap(supabase: any, ids: number[]): Promise<Record<string, any>> {
  const uniq = [...new Set(ids.filter((x) => x != null).map(Number))]
  const out: Record<string, any> = {}
  if (!uniq.length) return out
  const { data } = await supabase.from('flags').select(FLAG_COLS).in('torn_player_id', uniq)
  for (const r of data || []) out[String(r.torn_player_id)] = r
  return out
}

// My interests both ways, my dismissals, and every counterparty's flags.
async function myGraph(supabase: any, id: number) {
  const [{ data: sent }, { data: received }, { data: dismissed }] = await Promise.all([
    supabase.from('interests').select('to_player_id, category').eq('from_player_id', id),
    supabase.from('interests').select('from_player_id, category').eq('to_player_id', id),
    supabase.from('dismissed').select('to_player_id, category').eq('from_player_id', id),
  ])
  const flags_by_id = await flagsMap(supabase, [
    id,
    ...(sent || []).map((r: any) => r.to_player_id),
    ...(received || []).map((r: any) => r.from_player_id),
  ])
  return { sent: sent || [], received: received || [], dismissed: dismissed || [], flags_by_id }
}

function activeCounts(id: number, g: any) {
  const mine = g.flags_by_id[String(id)]
  const activeSent = g.sent.filter((r: any) => isInterestActive(mine, r.category))
  const activeReceived = g.received.filter((r: any) => isInterestActive(g.flags_by_id[String(r.from_player_id)], r.category))
  const rev = new Set(activeReceived.map((r: any) => `${r.from_player_id}-${r.category}`))
  const matches = activeSent.filter((r: any) => rev.has(`${r.to_player_id}-${r.category}`))
  return { activeSent, activeReceived, matches }
}

// ---- actions ----------------------------------------------------------------------

async function stats(supabase: any) {
  const { count } = await supabase.from('players').select('torn_player_id', { count: 'exact', head: true })
  const { data: all } = await supabase.from('interests').select('from_player_id, to_player_id, category').limit(100000)
  const keys = new Set((all || []).map((i: any) => `${i.from_player_id}-${i.to_player_id}-${i.category}`))
  const seen = new Set<string>()
  let matches = 0
  for (const i of all || []) {
    const pair = [Math.min(i.from_player_id, i.to_player_id), Math.max(i.from_player_id, i.to_player_id), i.category].join('-')
    if (!seen.has(pair) && keys.has(`${i.to_player_id}-${i.from_player_id}-${i.category}`)) { matches++; seen.add(pair) }
  }
  return json({ players: count || 0, love_connections: matches })
}

async function me(supabase: any, c: Caller) {
  const [{ data: player }, g] = await Promise.all([
    supabase.from('players').select('*').eq('torn_player_id', c.id).maybeSingle(),
    myGraph(supabase, c.id),
  ])
  if (!player) return json({ error: 'not_registered' }, 404)
  delete player.api_key
  return json({ player, flags: g.flags_by_id[String(c.id)] || null, ...g })
}

// Card data for players I have a connection with (I liked them, they liked me).
// Not a general lookup: ids outside my interests are dropped.
async function people(supabase: any, c: Caller, body: any) {
  const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter((n: number) => n > 0).slice(0, 200) : []
  if (!ids.length) return json({ players: [] })
  const g = await myGraph(supabase, c.id)
  const allowed = new Set([...g.sent.map((r: any) => r.to_player_id), ...g.received.map((r: any) => r.from_player_id)].map(Number))
  const ok = ids.filter((id: number) => allowed.has(id))
  if (!ok.length) return json({ players: [] })
  const { data } = await supabase.from('players').select(CARD_COLS).in('torn_player_id', ok)
  const fl = await flagsMap(supabase, ok)
  return json({ players: (data || []).map((p: any) => ({ ...p, ...(fl[String(p.torn_player_id)] || {}) })) })
}

async function setFlags(supabase: any, c: Caller, body: any) {
  const { data: cur } = await supabase.from('flags').select(FLAG_COLS).eq('torn_player_id', c.id).maybeSingle()
  if (!cur) return json({ error: 'not_registered' }, 404)
  const ok = allowedFlags(cur)
  const patch: Record<string, any> = {}
  for (const k of USER_FLAGS) {
    if (body.flags && k in body.flags) {
      const v = !!body.flags[k]
      if (v && !ok[k]) return json({ error: `You can't turn on ${k} right now (Torn says it doesn't apply to you). Refresh from Torn if that changed.` }, 400)
      patch[k] = v
    }
  }
  if (body.flags && 'preferred_company_types' in body.flags) {
    const arr = body.flags.preferred_company_types
    patch.preferred_company_types = Array.isArray(arr) ? [...new Set(arr.map(Number).filter((n: number) => Number.isInteger(n) && n > 0 && n < 100))] : null
  }
  if (!Object.keys(patch).length) return json({ error: 'Nothing to change' }, 400)
  patch.updated_at = new Date().toISOString()
  const { error } = await supabase.from('flags').update(patch).eq('torn_player_id', c.id)
  if (error) return json({ error: error.message }, 500)
  return json({ success: true })
}

async function refresh(supabase: any, c: Caller) {
  const key = c.key || await storedKey(supabase, c.id)
  if (!key) return json({ error: 'No stored key. Please log in again.' }, 401)
  const u = await tornProfile(key)
  if (u?.error) return json({ error: 'Torn API: ' + u.error.error, torn_error_code: u.error.code }, 400)
  if (Number(u.player_id) !== c.id) return json({ error: 'That key belongs to someone else.' }, 401)
  await writeFromTorn(supabase, c.id, u, key)
  return json({ success: true })
}

async function swipe(supabase: any, c: Caller, body: any) {
  const to = Number(body.to_player_id)
  const category = String(body.category || '')
  if (!(to > 0) || to === c.id) return json({ error: 'Bad target' }, 400)
  if (!CATEGORIES.includes(category)) return json({ error: 'Bad category' }, 400)
  const { data: exists } = await supabase.from('players').select('torn_player_id, name').eq('torn_player_id', to).maybeSingle()
  if (!exists) return json({ error: 'That player isn’t on Tornder' }, 404)
  if (body.like) {
    const { data: mine } = await supabase.from('flags').select(FLAG_COLS).eq('torn_player_id', c.id).maybeSingle()
    if (!isInterestActive(mine, category)) return json({ error: 'Turn on that category on your profile first.' }, 400)
    const { error } = await supabase.from('interests').insert({ from_player_id: c.id, to_player_id: to, category })
    if (error && !/duplicate/i.test(error.message)) return json({ error: error.message }, 500)
    const { data: back } = await supabase.from('interests').select('id')
      .eq('from_player_id', to).eq('to_player_id', c.id).eq('category', category).maybeSingle()
    let match = false
    if (back) {
      const { data: theirs } = await supabase.from('flags').select(FLAG_COLS).eq('torn_player_id', to).maybeSingle()
      match = isInterestActive(theirs, category)
    }
    return json({ success: true, match, name: exists.name })
  }
  const { error } = await supabase.from('dismissed').insert({ from_player_id: c.id, to_player_id: to, category })
  if (error && !/duplicate/i.test(error.message)) return json({ error: error.message }, 500)
  return json({ success: true })
}

// Same rules as the old get-feed, with the viewer taken from the session.
async function feed(supabase: any, c: Caller, body: any) {
  const category = String(body.category || '')
  if (!CATEGORIES.includes(category)) return json({ error: 'Invalid category' }, 400)
  const { data: vf } = await supabase.from('flags').select(FLAG_COLS).eq('torn_player_id', c.id).maybeSingle()
  if (!isInterestActive(vf, category)) return json([])

  let q = supabase.from('players')
    .select(`${CARD_COLS}, flags!inner (is_single, seeking_marriage, has_island, island_open, seeking_island, is_director, company_hiring, seeking_job, preferred_company_types, train_selling, train_buying)`)
    .neq('torn_player_id', c.id)
    .order('last_verified', { ascending: false })
    .limit(50)
  if (category === 'marriage') q = q.eq('flags.seeking_marriage', true)
  if (category === 'island') q = vf.island_open ? q.eq('flags.seeking_island', true) : q.eq('flags.island_open', true)
  if (category === 'company') q = vf.is_director ? q.eq('flags.seeking_job', true) : q.eq('flags.company_hiring', true)
  if (category === 'train') q = vf.train_selling ? q.eq('flags.train_buying', true) : q.eq('flags.train_selling', true)
  const { data: players, error } = await q
  if (error) return json({ error: error.message }, 500)

  const [{ data: sw }, { data: di }] = await Promise.all([
    supabase.from('interests').select('to_player_id').eq('from_player_id', c.id).eq('category', category),
    supabase.from('dismissed').select('to_player_id').eq('from_player_id', c.id).eq('category', category),
  ])
  const done = new Set([...(sw || []), ...(di || [])].map((r: any) => r.to_player_id))

  let viewerType: number | null = null
  if (category === 'company' && vf.is_director) {
    const { data: vp } = await supabase.from('players').select('company_type').eq('torn_player_id', c.id).maybeSingle()
    viewerType = vp?.company_type ?? null
  }
  const prefs = vf.preferred_company_types as number[] | null
  const seekerSet = category === 'company' && !vf.is_director && prefs && prefs.length ? new Set(prefs) : null

  const out = (players || [])
    .filter((p: any) => !done.has(p.torn_player_id))
    .filter((p: any) => {
      if (category !== 'company') return true
      const pf = Array.isArray(p.flags) ? p.flags[0] : p.flags
      if (seekerSet) return p.company_type && seekerSet.has(p.company_type)
      if (vf.is_director && viewerType) {
        const sp = pf?.preferred_company_types as number[] | null
        return !sp || !sp.length || sp.includes(viewerType)
      }
      return true
    })
    .map((p: any) => ({ ...p, ...(Array.isArray(p.flags) ? p.flags[0] : p.flags), flags: undefined }))
  return json(out)
}

async function deleteMe(supabase: any, c: Caller) {
  const id = c.id
  const steps = [
    supabase.from('interests').delete().or(`from_player_id.eq.${id},to_player_id.eq.${id}`),
    supabase.from('dismissed').delete().or(`from_player_id.eq.${id},to_player_id.eq.${id}`),
  ]
  for (const s of steps) { const { error } = await s; if (error) return json({ error: error.message }, 500) }
  const { error: fErr } = await supabase.from('flags').delete().eq('torn_player_id', id)
  if (fErr) return json({ error: fErr.message }, 500)
  const { error: pErr } = await supabase.from('players').delete().eq('torn_player_id', id)
  if (pErr) return json({ error: pErr.message }, 500)
  await supabase.from('player_secrets').delete().eq('torn_player_id', id)
  return json({ success: true })
}

// ---- Torn PDA (GiroVagabondo Suite) -------------------------------------------------

// Your Tornder at a glance: on Tornder?, opt-ins, likes, matches (names).
async function pdaStatus(supabase: any, c: Caller) {
  const { data: player } = await supabase.from('players').select('torn_player_id, name').eq('torn_player_id', c.id).maybeSingle()
  if (!player) return json({ registered: false })
  const g = await myGraph(supabase, c.id)
  const { activeSent, activeReceived, matches } = activeCounts(c.id, g)
  const acted = new Set([...g.sent, ...g.dismissed].map((r: any) => `${r.to_player_id}-${r.category}`))
  const waiting = activeReceived.filter((r: any) => !acted.has(`${r.from_player_id}-${r.category}`))
  const ids = [...new Set(matches.map((r: any) => Number(r.to_player_id)))]
  const { data: names } = ids.length
    ? await supabase.from('players').select('torn_player_id, name').in('torn_player_id', ids)
    : { data: [] }
  const nameOf = new Map((names || []).map((n: any) => [Number(n.torn_player_id), n.name]))
  const flags = g.flags_by_id[String(c.id)] || {}
  return json({
    registered: true,
    flags: Object.fromEntries(USER_FLAGS.map((k) => [k, !!flags[k]])),
    liked_you: activeReceived.length,
    waiting: waiting.length,
    sent: activeSent.length,
    matches: matches.map((r: any) => ({ torn_id: Number(r.to_player_id), name: nameOf.get(Number(r.to_player_id)) || null, category: r.category })),
  })
}

// On someone's Torn profile: what they're open to on Tornder, limited to the
// categories the viewer has turned on (the same people would see them in their
// feed anyway). Nothing for viewers who aren't on Tornder.
async function pdaProfile(supabase: any, c: Caller, body: any) {
  const target = Number(body.torn_id)
  if (!(target > 0)) return json({ error: 'Missing torn_id' }, 400)
  const fm = await flagsMap(supabase, [c.id, target])
  const mine = fm[String(c.id)]
  if (!mine) return json({ viewer_registered: false })
  const theirs = fm[String(target)]
  if (!theirs || target === c.id) return json({ viewer_registered: true, on_tornder: !!theirs, self: target === c.id })
  const open: string[] = []
  if (mine.seeking_marriage && theirs.seeking_marriage) open.push('marriage')
  if ((mine.seeking_island && theirs.island_open) || (mine.island_open && theirs.seeking_island)) open.push(theirs.island_open ? 'island_open' : 'seeking_island')
  if ((mine.seeking_job && theirs.company_hiring) || (mine.company_hiring && theirs.seeking_job)) open.push(theirs.company_hiring ? 'hiring' : 'seeking_job')
  if ((mine.train_buying && theirs.train_selling) || (mine.train_selling && theirs.train_buying)) open.push(theirs.train_selling ? 'train_selling' : 'train_buying')
  const [{ data: liked }, { data: likedMe }] = await Promise.all([
    supabase.from('interests').select('category').eq('from_player_id', c.id).eq('to_player_id', target),
    supabase.from('interests').select('category').eq('from_player_id', target).eq('to_player_id', c.id),
  ])
  const likedSet = new Set((liked || []).map((r: any) => r.category))
  const match = (likedMe || []).some((r: any) => likedSet.has(r.category) && isInterestActive(theirs, r.category) && isInterestActive(mine, r.category))
  return json({ viewer_registered: true, on_tornder: true, open_to: open, you_liked: [...likedSet], match })
}

// On a company page: how many Tornder job seekers would take this company type.
async function pdaCompany(supabase: any, body: any) {
  const type = Number(body.company_type)
  if (!(type > 0)) return json({ error: 'Missing company_type' }, 400)
  const { data } = await supabase.from('flags').select('preferred_company_types').eq('seeking_job', true).limit(5000)
  let any = 0, wants = 0
  for (const r of data || []) {
    const p = r.preferred_company_types as number[] | null
    if (!p || !p.length) any++
    else if (p.includes(type)) wants++
  }
  return json({ company_type: type, seekers_this_type: wants, seekers_any_type: any })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!)
    const body = await req.json().catch(() => ({}))
    const action = String(body.action || '')

    if (action === 'stats') return await stats(supabase)
    if (action === 'pda-company') return await pdaCompany(supabase, body)

    const c = await resolveCaller(supabase, body)
    if (c instanceof Response) return c

    switch (action) {
      case 'me': return await me(supabase, c)
      case 'people': return await people(supabase, c, body)
      case 'set-flags': return await setFlags(supabase, c, body)
      case 'refresh': return await refresh(supabase, c)
      case 'swipe': return await swipe(supabase, c, body)
      case 'feed': return await feed(supabase, c, body)
      case 'delete-me':
        if (c.via !== 'session') return json({ error: 'Delete your data from the Tornder website.' }, 403)
        return await deleteMe(supabase, c)
      case 'sign-out':
        if (c.via !== 'session') return json({ error: 'Website only.' }, 403)
        // Deletes the stored (encrypted) key and session. Profile and likes stay.
        await supabase.from('player_secrets').delete().eq('torn_player_id', c.id)
        return json({ success: true })
      case 'pda-status': return await pdaStatus(supabase, c)
      case 'pda-profile': return await pdaProfile(supabase, c, body)
      default: return json({ error: 'Unknown action: ' + action }, 400)
    }
  } catch (err) {
    return json({ error: 'tornder-api error: ' + (err as Error).message }, 500)
  }
})
