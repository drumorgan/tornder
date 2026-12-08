# Tornder - Project Notes

## Deployment

- **Always push changes all the way through**: After committing and pushing to a branch, create a pull request and merge it to main yourself. If MCP tools like `mcp__github__create_pull_request` and `mcp__github__merge_pull_request` are available, use those. Otherwise fall back to the GitHub REST API via `curl` against `https://api.github.com/repos/drumorgan/tornder` (authenticated with the `GITHUB_TOKEN` env var). Do not leave changes sitting on a feature branch or ask the user to manually create/merge PRs.
- **Never forget the PR step**: Every task that changes code MUST end with: commit → push → create PR → merge PR. This is not optional. If MCP tools are disconnected, retry or inform the user immediately — do not silently skip the PR/merge step.
- **Supabase migrations**: After merging SQL migration files, remind the user to run the SQL manually in the Supabase Dashboard SQL Editor, since migrations are not auto-applied.

## Tech Stack

- Frontend: Vanilla JS (src/)
- Backend: Supabase (Edge Functions + Postgres)
- Edge Functions: supabase/functions/ (tornder-api, set-api-key, auto-login, torn-proxy; get-feed is a retired stub)
- Hosting: tornder.girovagabondo.com

## Database

- Supabase Postgres with RLS enabled on all tables
- All client reads/writes go through Edge Functions using service_role key
- Migrations tracked in supabase/migrations/ but must be run manually via SQL Editor

## Security model (2026-12-08 fix)

Before: the site read and wrote `players` / `flags` / `interests` / `dismissed` straight from the browser (`allow_all_*` rules for the public role), `set-api-key` trusted the `player_id` and profile rows the browser sent, `torn-proxy` used any player's stored key given just a `player_id`, and `get-feed` trusted `viewer_id`. Anyone could edit anyone's profile, sign in as anyone, or read who liked whom.

Now:
- **`tornder-api`** (single file, `--no-verify-jwt`) is the only thing that touches those tables. Actions: `stats` (public counts), `me`, `people` (card data, only for players in your own interests), `set-flags` (opt-ins + `preferred_company_types`, checked against what Torn allows), `refresh` (server reads Torn with your stored key), `swipe` (`like: true/false`, returns `match`), `feed` (viewer from the session), `delete-me`, `sign-out` (deletes the stored key; the sign-in page promises this). Caller = `{ player_id, session_token }` (website) or `{ api_key }` (GiroVagabondo Suite in Torn PDA, Torn `user/basic` names the caller, key not stored). PDA-only actions: `pda-status`, `pda-profile { torn_id }` (only categories the viewer has turned on), `pda-company { company_type }` (seeker counts, public).
- **`set-api-key`** checks with Torn that the key belongs to `player_id` and builds the player + flags rows itself (client `player_data` / `flags_data` are ignored).
- **`torn-proxy`**: the stored-key path needs the session token; the raw-key path (sign-in lookup) is unchanged.
- **`get-feed`**: retired stub (410). The feed is `tornder-api` `feed`.
- **Migration `011_close_public_tables.sql`** drops every policy on the four tables, revokes anon/authenticated, and drops the old plaintext `players.api_key` column. **Run it only after the new site and `tornder-api` are live.**
- `src/api.js` `api(action, payload)` is the only data path in the site; `src/supabase.js` no longer creates a client.

## Deploy

`deploy.yml`: job `deploy-functions` (Supabase CLI, `SUPABASE_ACCESS_TOKEN` repo secret, project ref read from the `VITE_SUPABASE_URL` secret) deploys `tornder-api`, `set-api-key`, `torn-proxy`, `get-feed` with `--no-verify-jwt`; the site job `needs` it, so **without the token the run fails and the old site stays up** (the new site can't work without `tornder-api`). `auto-login` is not redeployed by CI (unchanged). Never touch `API_KEY_ENCRYPTION_KEY`.
