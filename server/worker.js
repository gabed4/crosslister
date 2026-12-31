// Crosslister eBay sign-in server (Cloudflare Worker).
// It does one job: finish and refresh eBay sign-ins using the Cert ID, which stays here and is never sent to anyone.
// It does not store anything, and it never sees anyone's eBay password (people sign in on eBay's own page).
//
// Settings (Cloudflare › Workers › this worker › Settings › Variables and Secrets):
//   EBAY_APP_ID   (Text)    your eBay App ID (Client ID)
//   EBAY_RUNAME   (Text)    your eBay RuName
//   EBAY_CERT_ID  (Secret)  your eBay Cert ID (Client Secret)
//   EXTENSION_ID  (Text)    gmggikmldebfgokjkhdackklfeaphljl

const EBAY_TOKEN_URL = 'https://api.ebay.com/identity/v1/oauth2/token';
const ALLOWED_SCOPES = new Set([
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
]);

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = origin === 'chrome-extension://' + env.EXTENSION_ID;
    const cors = allowed ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' } : {};
    const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json', ...cors } });
    if (req.method === 'OPTIONS') return new Response(null, { status: allowed ? 204 : 403, headers: cors });
    if (!env.EBAY_APP_ID || !env.EBAY_RUNAME || !env.EBAY_CERT_ID) return json({ error: 'server_not_set_up' }, 500);

    const url = new URL(req.url);
    // Public values the extension needs to open eBay's sign-in page (eBay shows them in that page's address anyway).
    if (req.method === 'GET' && url.pathname === '/config') return json({ appId: env.EBAY_APP_ID, ruName: env.EBAY_RUNAME });
    // Sign-in requests are accepted only from the Crosslister extension.
    if (!allowed) return json({ error: 'not_allowed' }, 403);

    if (req.method === 'POST' && url.pathname === '/token') {
      let body;
      try { body = await req.json(); } catch { return json({ error: 'bad_request' }, 400); }
      const form = new URLSearchParams();
      const scopes = String(body.scope || '').split(/\s+/).filter(Boolean);
      if (scopes.some((s) => !ALLOWED_SCOPES.has(s))) return json({ error: 'scope_not_allowed' }, 400);
      if (body.grant_type === 'authorization_code' && typeof body.code === 'string' && body.code.length < 2000) {
        form.set('grant_type', 'authorization_code'); form.set('code', body.code); form.set('redirect_uri', env.EBAY_RUNAME);
      } else if (body.grant_type === 'refresh_token' && typeof body.refresh_token === 'string' && body.refresh_token.length < 4000) {
        form.set('grant_type', 'refresh_token'); form.set('refresh_token', body.refresh_token); form.set('scope', scopes.join(' '));
      } else if (body.grant_type === 'client_credentials') {
        form.set('grant_type', 'client_credentials'); form.set('scope', 'https://api.ebay.com/oauth/api_scope');
      } else return json({ error: 'bad_request' }, 400);
      const r = await fetch(EBAY_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(env.EBAY_APP_ID + ':' + env.EBAY_CERT_ID) },
        body: form,
      });
      return new Response(await r.text(), { status: r.status, headers: { 'Content-Type': 'application/json', ...cors } });
    }
    return json({ error: 'not_found' }, 404);
  },
};
