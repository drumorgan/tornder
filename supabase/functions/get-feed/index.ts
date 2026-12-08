// Retired 2026-12-08: it trusted whatever viewer_id it was sent, so anyone
// could read anyone's feed. The feed now lives in tornder-api (action "feed"),
// which takes the viewer from their session. Kept as a stub so old cached
// pages get a clear answer instead of data.
import { serve } from 'https://deno.land/std@0.177.0/http/server.ts'

const corsHeaders: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

serve((req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  return new Response(JSON.stringify({ error: 'Tornder was updated. Reload the page.' }), {
    status: 410,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
})
