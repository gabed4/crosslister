// Crosslister: eBay, through eBay's official APIs.
// Loaded by background.js. Keys and tokens are kept in chrome.storage.local on this computer only.

const EBAY_API = 'https://api.ebay.com';
const EBAY_MEDIA = 'https://apim.ebay.com/commerce/media/v1_beta';
const EBAY_SCOPES = [
  'https://api.ebay.com/oauth/api_scope',
  'https://api.ebay.com/oauth/api_scope/sell.inventory',
  'https://api.ebay.com/oauth/api_scope/sell.account',
  'https://api.ebay.com/oauth/api_scope/sell.fulfillment'
].join(' ');
const LOCATION_KEY = 'crosslister';
// Depop parcel size -> package weight (top of each Depop range)
const PARCEL_WEIGHT = {
  under_4oz: { value: 4, unit: 'OUNCE' }, under_8oz: { value: 8, unit: 'OUNCE' }, under_12oz: { value: 12, unit: 'OUNCE' },
  under_1lb: { value: 1, unit: 'POUND' }, under_2lb: { value: 2, unit: 'POUND' }, under_10lb: { value: 10, unit: 'POUND' }
};
const MAILER = { length: 19, width: 14, height: 2, unit: 'INCH' };
// Fixed eBay weights for these Depop categories; everything else uses the Depop parcel size above.
const CATEGORY_WEIGHT = { Jeans: { value: 3, unit: 'POUND' }, Pants: { value: 3, unit: 'POUND' }, Shorts: { value: 3, unit: 'POUND' }, Hoodies: { value: 2, unit: 'POUND' }, Jackets: { value: 5, unit: 'POUND' }, Coats: { value: 5, unit: 'POUND' } };

async function ebayCfg() {
  const { ebay = {} } = await chrome.storage.local.get('ebay');
  return ebay;
}
async function ebaySave(patch) {
  const cur = await ebayCfg();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ ebay: next });
  return next;
}

// ---------- sign-in ----------
// Without your own keys, sign-ins are finished by the Crosslister eBay sign-in server (address in files.json on GitHub),
// which holds the Cert ID. It passes the sign-in code or refresh token on to eBay and keeps nothing.
async function ebayServer() {
  let { ebayServer: s } = await chrome.storage.local.get('ebayServer');
  if (!s && typeof checkForUpdate === 'function') { await checkForUpdate().catch(() => {}); ({ ebayServer: s } = await chrome.storage.local.get('ebayServer')); }
  if (!s) throw new Error('The Crosslister eBay sign-in server is not available yet. Try again later, or enter your own eBay developer keys.');
  return s;
}
async function ebayToken(form) {
  const c = await ebayCfg();
  if (!c.certId) {
    const r = await fetch((await ebayServer()) + '/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('eBay sign-in failed: ' + (j.error_description || j.error || r.status));
    return j;
  }
  const r = await fetch(EBAY_API + '/identity/v1/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: 'Basic ' + btoa(c.appId + ':' + c.certId) },
    body: new URLSearchParams(form).toString()
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('eBay sign-in failed: ' + (j.error_description || j.error || r.status));
  return j;
}

async function ebayConnect() {
  let c = await ebayCfg();
  if (c.certId) {
    if (!c.appId || !c.ruName) throw new Error('With your own keys, enter the App ID and RuName too.');
  } else {
    const r = await fetch((await ebayServer()) + '/config').catch(() => null);
    const j = r && r.ok ? await r.json().catch(() => null) : null;
    if (!j || !j.appId || !j.ruName) throw new Error('The Crosslister eBay sign-in server did not answer. Try again later.');
    c = { ...c, appId: j.appId, ruName: j.ruName };
  }
  const state = crypto.getRandomValues(new Uint32Array(2)).join('');
  const url = 'https://auth.ebay.com/oauth2/authorize?' + new URLSearchParams({
    client_id: c.appId, response_type: 'code', redirect_uri: c.ruName, scope: EBAY_SCOPES, state
  });
  const back = await chrome.identity.launchWebAuthFlow({ url, interactive: true });
  const u = new URL(back);
  if (u.pathname.includes('declined') || u.searchParams.get('error')) throw new Error('eBay sign-in was declined.');
  if (u.searchParams.get('state') !== state) throw new Error('eBay sign-in returned an unexpected response.');
  const code = u.searchParams.get('code');
  if (!code) throw new Error('eBay did not return a sign-in code.');
  const t = await ebayToken({ grant_type: 'authorization_code', code, redirect_uri: c.ruName });
  await ebaySave({
    accessToken: t.access_token, accessExp: Date.now() + (t.expires_in - 120) * 1000,
    refreshToken: t.refresh_token, refreshExp: Date.now() + (t.refresh_token_expires_in || 0) * 1000
  });
  return ebaySetup();
}

async function ebayAccess() {
  const c = await ebayCfg();
  if (c.accessToken && c.accessExp > Date.now()) return c.accessToken;
  if (!c.refreshToken) throw new Error('eBay is not connected. Open the extension settings and press Connect eBay.');
  const t = await ebayToken({ grant_type: 'refresh_token', refresh_token: c.refreshToken, scope: EBAY_SCOPES });
  await ebaySave({ accessToken: t.access_token, accessExp: Date.now() + (t.expires_in - 120) * 1000 });
  return t.access_token;
}

// Application token (no user involved) for the Taxonomy API.
async function ebayAppToken() {
  const c = await ebayCfg();
  if (c.appToken && c.appTokenExp > Date.now()) return c.appToken;
  const t = await ebayToken({ grant_type: 'client_credentials', scope: 'https://api.ebay.com/oauth/api_scope' });
  await ebaySave({ appToken: t.access_token, appTokenExp: Date.now() + (t.expires_in - 120) * 1000 });
  return t.access_token;
}

async function ebayCall(method, path, body, { base = EBAY_API, raw = false, headers = {}, app = false } = {}) {
  const token = app ? await ebayAppToken() : await ebayAccess();
  const h = { Authorization: 'Bearer ' + token, Accept: 'application/json', 'Accept-Language': 'en-US', ...headers };
  if (body && !(body instanceof FormData)) { h['Content-Type'] = 'application/json'; h['Content-Language'] = 'en-US'; }
  const r = await fetch(base + path, { method, headers: h, body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined });
  if (raw) return r;
  const text = await r.text();
  const j = text ? (() => { try { return JSON.parse(text); } catch { return { text }; } })() : {};
  if (!r.ok) {
    const e = (j.errors || [])[0] || {};
    const err = new Error(e.longMessage || e.message || ('eBay error ' + r.status));
    err.ebay = j.errors || [];
    err.status = r.status;
    throw err;
  }
  return j;
}

// Find the three business policies by name and make sure the shipping-from location exists.
async function ebaySetup() {
  const c = await ebayCfg();
  const want = { ship: c.shipPolicy || '3 day shipping', pay: c.payPolicy || 'payment', ret: c.retPolicy || 'return' };
  const [f, p, r] = await Promise.all([
    ebayCall('GET', '/sell/account/v1/fulfillment_policy?marketplace_id=EBAY_US'),
    ebayCall('GET', '/sell/account/v1/payment_policy?marketplace_id=EBAY_US'),
    ebayCall('GET', '/sell/account/v1/return_policy?marketplace_id=EBAY_US')
  ]);
  const pick = (list, name) => (list || []).find((x) => String(x.name).trim().toLowerCase() === name.trim().toLowerCase());
  const fs = pick(f.fulfillmentPolicies, want.ship), ps = pick(p.paymentPolicies, want.pay), rs = pick(r.returnPolicies, want.ret);
  const missing = [!fs && 'shipping "' + want.ship + '"', !ps && 'payment "' + want.pay + '"', !rs && 'return "' + want.ret + '"'].filter(Boolean);
  if (missing.length) throw new Error('Policy not found on eBay: ' + missing.join(', ') + '. Check the names in the extension settings.');
  const policies = { fulfillmentPolicyId: fs.fulfillmentPolicyId, paymentPolicyId: ps.paymentPolicyId, returnPolicyId: rs.returnPolicyId };
  await ebaySave(policies);
  // Ship-from location: reuse one if it exists, otherwise create it.
  if (!c.zip || !c.city || !c.state) throw new Error('Policies found. Now enter your ship-from city, state and ZIP code in the extension settings.');
  let list = { locations: [] };
  try { list = await ebayCall('GET', '/sell/inventory/v1/location?limit=100'); } catch {}
  const locs = list.locations || [];
  let key = locs.some((l) => l.merchantLocationKey === LOCATION_KEY) ? LOCATION_KEY : '';
  if (!key) {
    try {
      await ebayCall('POST', '/sell/inventory/v1/location/' + LOCATION_KEY, {
        location: { address: { city: c.city, stateOrProvince: c.state, postalCode: c.zip, country: 'US' } },
        locationTypes: ['WAREHOUSE'], merchantLocationStatus: 'ENABLED', name: 'Crosslister ship-from'
      });
      key = LOCATION_KEY;
    } catch (e) {
      const enabled = locs.find((l) => l.merchantLocationStatus === 'ENABLED') || locs[0];
      if (enabled) key = enabled.merchantLocationKey;
      else throw new Error('Policies found, but eBay would not create the ship-from location: ' + e.message);
    }
  }
  return ebaySave({ ...policies, locationKey: key, connectedAt: Date.now() });
}

// ---------- listing ----------
const skuFor = (id) => 'XL-' + String(id).replace(/[^A-Za-z0-9]/g, '').slice(-40);
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function ebayDescription(desc) {
  // Your Depop description, minus the "Ships next day" line (your eBay handling time is set by your shipping policy).
  const lines = String(desc || '').split('\n').filter((l) => !/^\s*ships next day\.?\s*$/i.test(l));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
function ebayTitle(desc) {
  const first = String(desc || '').split('\n').map((l) => l.trim()).find(Boolean) || 'Vintage clothing';
  if (first.length <= 80) return first;
  return first.slice(0, 80).replace(/\s+\S*$/, '');
}

// Uploads photos to eBay. A photo link eBay can't download is fetched here by the extension and uploaded
// as a file instead. A photo that can't be fetched either (for example deleted from Depop) is skipped.
async function ebayImages(photos) {
  const out = [];
  let lastErr = null;
  const fromBlob = async (blob) => {
    const fd = new FormData();
    fd.append('image', blob, 'photo.jpg');
    return ebayCall('POST', '/image/create_image_from_file', fd, { base: EBAY_MEDIA });
  };
  for (const p of photos.slice(0, 12)) {
    try {
      let j;
      if (typeof p === 'string') {
        const [head, b64] = p.split(',');
        const type = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
        const bin = atob(b64), u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        j = await fromBlob(new Blob([u], { type }));
      } else {
        try { j = await ebayCall('POST', '/image/create_image_from_url', { imageUrl: p.url }, { base: EBAY_MEDIA }); }
        catch (e) {
          const r = await fetch(p.url);
          if (!r.ok) throw new Error('A photo could not be downloaded (' + r.status + ').');
          j = await fromBlob(await r.blob());
        }
      }
      if (j.imageUrl) out.push(j.imageUrl);
    } catch (e) { lastErr = e; }
  }
  if (!out.length && lastErr) throw lastErr;
  return out;
}

// Map Crosslister fields to eBay item specifics. Only fills what we actually know.
// Measurements and size read from the description, e.g. "Size 35x32", "Inseam 30", "Length 31", "Size tagged XXL".
function fromDescription(desc) {
  const d = String(desc || '');
  const out = {};
  const wl = d.match(/\b(\d{2})\s*[x×]\s*(\d{2})\b/i);
  if (wl) { out.waist = wl[1]; out.inseam = wl[2]; }
  const ins = d.match(/inseam\s*(?:is|:|-)?\s*(\d{2}(?:\.\d)?)/i) || d.match(/(\d{2}(?:\.\d)?)\s*(?:"|in(?:ch(?:es)?)?)?\s*inseam/i);
  if (ins) out.inseam = ins[1];
  const len = d.match(/\blength\s*(?:is|:|-)?\s*(\d{2}(?:\.\d)?)/i);
  if (len) out.length = len[1];
  const waist = d.match(/\bwaist\s*(?:is|:|-)?\s*(\d{2}(?:\.\d)?)/i);
  if (waist) out.waist = waist[1];
  // Prefer a line that starts with "Size"; ignore "model wears size ...".
  const SZ = '(xxs|xs|small|medium|large|x-?large|xx-?large|xxl|xl|s|m|l|\\d{1,2}(?:\\.\\d)?)\\b';
  const sz = d.match(new RegExp('^[\\s\\-•*]*size\\s+(?:tagged\\s+)?' + SZ, 'im')) || d.match(new RegExp('(?<!wears\\s)(?<!wear\\s)\\bsize\\s+(?:tagged\\s+)?' + SZ, 'i'));
  if (sz) {
    const w = sz[1].toLowerCase().replace('-', '');
    out.size = { small: 'S', medium: 'M', large: 'L', xlarge: 'XL', xxlarge: 'XXL' }[w] || sz[1].toUpperCase();
  }
  return out;
}

// Depop-style word to use when an item has no style: the first one found in the title, otherwise Skater.
const STYLE_WORDS = ['Skater', 'Grunge', 'Y2K', 'Streetwear', 'Preppy', 'Biker', 'Western', 'Retro', 'Sportswear', 'Gorpcore', 'Punk', 'Goth', 'Emo', 'Rave', 'Utility', 'Casual', 'Minimalist'];
function guessStyle(item) {
  const t = ' ' + ebayTitle(item.desc).toLowerCase() + ' ';
  return STYLE_WORDS.find((w) => t.includes(' ' + w.toLowerCase() + ' ')) || 'Skater';
}

// Read one item specific from the size field, title and description. Used for anything eBay still needs
// after the normal mapping, and again if eBay rejects the listing for a missing specific.
const MATERIALS = ['faux leather', 'leather', 'suede', 'denim', 'canvas', 'corduroy', 'cotton', 'wool', 'cashmere', 'fleece', 'nylon', 'polyester', 'acrylic', 'rayon', 'linen', 'silk', 'velvet', 'spandex', 'twill', 'down', 'flannel', 'mesh', 'rubber', 'synthetic'];
// What to try when the material word itself isn't one of eBay's choices.
const MATERIAL_FALLBACK = { canvas: 'cotton', twill: 'cotton', corduroy: 'cotton', flannel: 'cotton', denim: 'cotton', fleece: 'polyester', suede: 'leather', 'faux leather': 'synthetic', mesh: 'polyester' };
function fromText(name, info, item) {
  const desc = String(item.desc || '');
  const text = ebayTitle(desc) + '\n' + desc + '\n' + String(item.size || '');
  const low = text.toLowerCase();
  const values = (info && info.values) || [];
  const list = !!(info && info.mode === 'SELECTION_ONLY' && values.length);
  const pickValue = (cands) => {
    // Free-text specifics take the first word found (matched to eBay's spelling if it's one of their suggestions).
    if (!list) { const c = cands.find(Boolean); return c ? (values.find((v) => v.toLowerCase() === String(c).toLowerCase()) || c) : null; }
    for (const c of cands) {
      if (!c) continue;
      const hit = values.find((v) => v.toLowerCase() === String(c).toLowerCase());
      if (hit) return hit;
    }
    return list ? null : (cands.find(Boolean) || null);
  };
  const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // 1. A "Name: value" line in the description, e.g. "US Shoe Size: 6" or "Material: Canvas".
  const line = desc.match(new RegExp('^[\\s\\-•*]*' + reEsc(name) + '\\s*[:\\-]?\\s*([^\\n]{1,40})$', 'im'));
  if (line) { const v = pickValue([line[1].trim()]); if (v) return v; }
  // 2. Shoe sizes: "US 6", "Size US Shoe size 6", "size 10.5".
  if (/shoe size/i.test(name) || (/size/i.test(name) && /boot|shoe|sneaker|heel|loafer|sandal|clog|slide/i.test(String(item.cat) + ' ' + low))) {
    const m = String(item.size || '').match(/(\d{1,2}(?:\.5)?)/) || text.match(/shoe\s*size\s*(?:us\s*)?(\d{1,2}(?:\.5)?)/i) || text.match(/\bus\s*(?:men'?s\s*|women'?s\s*)?(\d{1,2}(?:\.5)?)\b/i) || text.match(/\bsize\s*(\d{1,2}(?:\.5)?)\b/i);
    if (m) { const v = pickValue([m[1], 'US ' + m[1], m[1] + ' US']); if (v) return v; }
  }
  // 3. Materials: the first material word in the text, else a close eBay choice.
  if (/material|fabric|lining/i.test(name)) {
    const found = MATERIALS.filter((w) => new RegExp('\\b' + w + '\\b', 'i').test(low));
    const cap = (w) => w.replace(/\b\w/g, (c) => c.toUpperCase());
    const v = pickValue([...found.map(cap), ...found.map((w) => MATERIAL_FALLBACK[w]).filter(Boolean).map(cap)]);
    if (v) return v;
  }
  // 4. Pick-from-a-list: an eBay choice whose words all appear in the text.
  if (values.length) {
    const words = new Set(low.match(/[a-z0-9]+/g) || []);
    const hits = values.filter((v) => { const w = String(v).toLowerCase().match(/[a-z0-9]+/g) || []; return w.length && w.every((x) => words.has(x)) && w.join('').length > 2; });
    if (hits.length) return hits.sort((a, b) => b.length - a.length)[0];
  }
  return null;
}

// Turns a size or measurement into one of eBay's standard values for that specific.
// Exact match first; then a value with the same number (37 -> "37", "W37", "37 in"); then letter-size spellings
// (XL -> "X-Large"); then, for numbers only, the nearest standard number (a tie goes to the larger one).
const LETTER = { xs: ['xs', 'x-small', 'extra small'], s: ['s', 'small'], m: ['m', 'medium'], l: ['l', 'large'], xl: ['xl', 'x-large', 'extra large'], xxl: ['xxl', '2xl', 'xx-large'], xxxl: ['xxxl', '3xl', 'xxx-large'] };
function standardValue(values, current) {
  if (!values || !values.length || !current) return null;
  const cur = String(current).trim();
  const exact = values.find((v) => v.toLowerCase() === cur.toLowerCase());
  if (exact) return exact;
  const n = (cur.match(/\d+(?:\.\d+)?/) || [])[0];
  if (n) {
    const same = values.find((v) => (String(v).match(/\d+(?:\.\d+)?/g) || []).length === 1 && (String(v).match(/\d+(?:\.\d+)?/) || [])[0] === n);
    if (same) return same;
    const nums = values.map((v) => [v, (String(v).match(/^\D{0,3}(\d+(?:\.\d+)?)\D{0,4}$/) || [])[1]]).filter((x) => x[1]);
    if (nums.length) return nums.sort((a, b) => (Math.abs(a[1] - n) - Math.abs(b[1] - n)) || (b[1] - a[1]))[0][0];
    return null;
  }
  const key = Object.keys(LETTER).find((k) => LETTER[k].includes(cur.toLowerCase()));
  if (key) return values.find((v) => LETTER[key].includes(String(v).toLowerCase())) || null;
  return null;
}

// Map Crosslister fields to eBay item specifics. Only fills what we know or can read from the title/description.
function ebayAspects(item, required) {
  const a = {};
  const set = (k, v) => { if (v) a[k] = [String(v)]; };
  const fd = fromDescription(item.desc);
  const isBottom = ['Jeans', 'Pants', 'Shorts', 'Sweatpants', 'Skirts', 'Leggings'].includes(item.cat);
  set('Brand', item.brand || 'Unbranded');
  // No department saved: Men, or Women if the title or description says women's.
  set('Department', item.dept === 'Women' ? 'Women' : item.dept === 'Men' ? 'Men' : /\bwom[ae]n'?s?\b/i.test(String(item.desc)) ? 'Women' : 'Men');
  set('Color', (item.colours || [])[0]);
  const size = item.size || (isBottom && fd.waist) || fd.size || '';
  if (size) {
    const waist = String(size).match(/^(\d{2})"?$/);
    if (waist) { set('Size', waist[1]); set('Waist Size', waist[1] + ' in'); }
    else set('Size', size);
    set('Size Type', 'Regular');
  }
  if (fd.waist && !a['Waist Size']) set('Waist Size', fd.waist + ' in');
  if (isBottom && (fd.inseam || fd.length)) set('Inseam', (fd.inseam || fd.length) + ' in');
  if (!isBottom && fd.length) set('Garment Length', fd.length + ' in');
  set('Style', (item.styles || [])[0] || guessStyle(item));
  set('Vintage', item.source === 'Vintage' ? 'Yes' : '');
  const TYPE = { 'T-shirts': 'T-Shirt', Hoodies: 'Hoodie', Sweatshirts: 'Sweatshirt', Sweaters: 'Pullover', Cardigans: 'Cardigan', Shirts: 'Button-Up', 'Polo shirts': 'Polo', Jerseys: 'Jersey', Jackets: 'Jacket', Coats: 'Coat', Vests: 'Vest', Jeans: 'Jeans', Pants: 'Pants', Sweatpants: 'Sweatpants', Shorts: 'Shorts', Skirts: 'Skirt', Dresses: 'Dress', Boots: 'Boots', Sneakers: 'Sneakers' };
  set('Type', TYPE[item.cat] || '');
  const missing = [];
  if (required) {
    // For pick-from-a-list specifics: use the eBay value that appears in the title or description (longest match wins).
    const text = ' ' + (ebayTitle(item.desc) + ' ' + String(item.desc || '')).toLowerCase().replace(/[^a-z0-9"]+/g, ' ') + ' ';
    const inText = (v) => { const w = ' ' + String(v).toLowerCase().replace(/[^a-z0-9"]+/g, ' ').trim() + ' '; return w.trim().length > 2 && text.includes(w); };
    const closest = (values) => values.filter(inText).sort((x, y) => y.length - x.length)[0];
    for (const [name, info] of Object.entries(required)) {
      const isList = info.mode === 'SELECTION_ONLY' && info.values && info.values.length;
      if (a[name] && isList) {
        const want = a[name][0].toLowerCase();
        // Department spellings differ between categories (Women / Womens / Women's / Unisex Adult).
        const dept = name === 'Department' ? (info.values.find((v) => (want === 'women' ? /^wom[ae]n'?s?$/i : /^men'?s?$/i).test(v.trim())) || info.values.find((v) => /unisex adult|^unisex$/i.test(v))) : null;
        const hit = info.values.find((v) => v.toLowerCase() === want) || dept || (name === 'Style' ? closest(info.values) : /size|waist|inseam|length/i.test(name) ? standardValue(info.values, a[name][0]) : null);
        if (hit) a[name] = [hit]; else delete a[name];
      } else if (a[name] && info.values && info.values.length && /size/i.test(name)) {
        // eBay now refuses custom sizes in many clothing categories even when it lists Size as free text.
        const hit = standardValue(info.values, a[name][0]);
        if (hit) a[name] = [hit];
      }
      if (!a[name] && info.values && info.values.length && !['Brand', 'Department', 'Size', 'Waist Size', 'Inseam', 'Color'].includes(name)) {
        const hit = closest(info.values);
        if (hit) a[name] = [hit];
      }
      if (!a[name] && info.required) { const v = fromText(name, info, item); if (v) a[name] = [v]; }
      if (!a[name] && info.required) missing.push(name);
    }
    for (const k of Object.keys(a)) if (!required[k]) delete a[k];
  }
  return { aspects: a, missing };
}

async function ebayCategory(item) {
  const q = [item.dept === 'Women' ? "women's" : item.dept === 'Men' ? "men's" : '', item.cat || '', item.brand || '', ebayTitle(item.desc)].join(' ').slice(0, 300);
  const s = await ebayCall('GET', '/commerce/taxonomy/v1/category_tree/0/get_category_suggestions?q=' + encodeURIComponent(q), null, { app: true });
  const c = (s.categorySuggestions || [])[0];
  if (!c) throw new Error('eBay could not suggest a category for this item.');
  const asp = await ebayCall('GET', '/commerce/taxonomy/v1/category_tree/0/get_item_aspects_for_category?category_id=' + c.category.categoryId, null, { app: true });
  const required = {};
  for (const x of asp.aspects || []) {
    const k = x.aspectConstraint || {};
    required[x.localizedAspectName] = { required: !!k.aspectRequired, mode: k.aspectMode, values: (x.aspectValues || []).map((v) => v.localizedValue) };
  }
  return { categoryId: c.category.categoryId, categoryName: c.category.categoryName, required };
}

async function ebayPost(item, photos, progress) {
  const c = await ebayCfg();
  if (!c.fulfillmentPolicyId || !c.locationKey) await ebaySetup();
  const cfg = await ebayCfg();
  const sku = skuFor(item.id);
  progress('Finding the eBay category...');
  const cat = await ebayCategory(item);
  const { aspects, missing } = ebayAspects(item, cat.required);
  progress('Uploading ' + photos.length + ' photos to eBay...');
  const imageUrls = await ebayImages(photos);
  if (!imageUrls.length) throw new Error('No photos could be uploaded to eBay.');
  const desc = ebayDescription(item.desc);
  const conditions = ['PRE_OWNED_EXCELLENT', 'USED_EXCELLENT'];
  let lastErr = null;
  for (const condition of conditions) {
    progress('Creating the eBay listing...');
    await ebayCall('PUT', '/sell/inventory/v1/inventory_item/' + encodeURIComponent(sku), {
      availability: { shipToLocationAvailability: { quantity: 1 } },
      condition,
      product: { title: ebayTitle(item.desc), description: desc, aspects, imageUrls },
      packageWeightAndSize: { dimensions: MAILER, packageType: 'PACKAGE_THICK_ENVELOPE', weight: CATEGORY_WEIGHT[item.cat] || PARCEL_WEIGHT[item.parcel] || PARCEL_WEIGHT.under_1lb }
    });
    const offerBody = {
      sku, marketplaceId: 'EBAY_US', format: 'FIXED_PRICE', availableQuantity: 1, categoryId: cat.categoryId,
      listingDescription: '<div>' + esc(desc).replace(/\n/g, '<br>') + '</div>',
      listingPolicies: { fulfillmentPolicyId: cfg.fulfillmentPolicyId, paymentPolicyId: cfg.paymentPolicyId, returnPolicyId: cfg.returnPolicyId },
      pricingSummary: { price: { value: Number(item.price).toFixed(2), currency: 'USD' } },
      merchantLocationKey: cfg.locationKey || LOCATION_KEY
    };
    let offerId = item.ebayOfferId;
    if (!offerId) {
      const existing = await ebayCall('GET', '/sell/inventory/v1/offer?sku=' + encodeURIComponent(sku)).catch(() => ({}));
      offerId = ((existing.offers || [])[0] || {}).offerId;
    }
    if (offerId) await ebayCall('PUT', '/sell/inventory/v1/offer/' + offerId, offerBody);
    else offerId = (await ebayCall('POST', '/sell/inventory/v1/offer', offerBody)).offerId;
    // If eBay says an item specific is missing, look for it in the description, add it and publish again.
    const tried = new Set();
    let pubErr = null;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        progress('Publishing on eBay...');
        const pub = await ebayCall('POST', '/sell/inventory/v1/offer/' + offerId + '/publish');
        return { listingId: pub.listingId, offerId, sku, url: 'https://www.ebay.com/itm/' + pub.listingId, category: cat.categoryName };
      } catch (e) {
        pubErr = e;
        const msg = String(e.message);
        const need = (msg.match(/item specific ([^.]+?) is missing/i) || [])[1] || (msg.match(/no longer support custom values for ([^.]+?)\./i) || [])[1];
        if (!need || tried.has(need)) break;
        tried.add(need);
        // A rejected custom value: swap in eBay's closest standard value. A missing one: read it from the description.
        const v = /custom values/i.test(msg) ? standardValue((cat.required[need] || {}).values, (aspects[need] || [])[0] || item.size) : fromText(need, cat.required[need], item);
        if (!v) break;
        aspects[need] = [v];
        progress('Adding ' + need + ' (' + v + ') from the description...');
        await ebayCall('PUT', '/sell/inventory/v1/inventory_item/' + encodeURIComponent(sku), {
          availability: { shipToLocationAvailability: { quantity: 1 } },
          condition,
          product: { title: ebayTitle(item.desc), description: desc, aspects, imageUrls },
          packageWeightAndSize: { dimensions: MAILER, packageType: 'PACKAGE_THICK_ENVELOPE', weight: CATEGORY_WEIGHT[item.cat] || PARCEL_WEIGHT[item.parcel] || PARCEL_WEIGHT.under_1lb }
        });
        const k = missing.indexOf(need);
        if (k >= 0) missing.splice(k, 1);
      }
    }
    lastErr = pubErr;
    lastErr.offerId = offerId;
    // Try the next condition only if eBay rejected the condition.
    if (!/condition/i.test(pubErr.message)) break;
  }
  const extra = missing.length ? ' eBay needs: ' + missing.join(', ') + '.' : '';
  const err = new Error((lastErr && lastErr.message ? lastErr.message : 'eBay did not publish the listing.') + extra);
  err.offerId = lastErr && lastErr.offerId;
  throw err;
}

async function ebayEnd(offerId) {
  if (!offerId) throw new Error('No eBay offer is linked to this item.');
  await ebayCall('POST', '/sell/inventory/v1/offer/' + offerId + '/withdraw');
}

// Orders created since the last check. Returns [{sku, orderId, date}].
// What you received for each Crosslister order line: sale price (after discounts) minus eBay's fees.
// Shipping the buyer paid and sales tax are left out on both sides. Promoted Listings fees are charged
// separately by eBay and are not in the order, so they aren't subtracted.
const money2 = (x) => Math.round(Number((x && x.value) || 0) * 100) / 100;
async function ebayOrderAmounts(days) {
  const rows = [];
  const get = async (from) => {
    rows.length = 0;
    for (let offset = 0; offset < 2000; offset += 200) {
      const j = await ebayCall('GET', '/sell/fulfillment/v1/order?limit=200&offset=' + offset + '&filter=' + encodeURIComponent('creationdate:[' + new Date(from).toISOString() + '..]'));
      for (const o of j.orders || []) {
        const lines = (o.lineItems || []).filter((li) => li.sku && li.sku.startsWith('XL-'));
        if (!lines.length) continue;
        const allCost = (o.lineItems || []).reduce((t, li) => t + money2(li.lineItemCost) - (li.appliedPromotions || []).reduce((s, p) => s + money2(p.discountAmount), 0), 0) || 1;
        const fee = money2(o.totalMarketplaceFee);
        const canceled = /CANCELED|CANCELLED/i.test((o.cancelStatus && o.cancelStatus.cancelState) || '') || /FULLY_REFUNDED/i.test(o.orderPaymentStatus || '');
        for (const li of lines) {
          const price = Math.round((money2(li.lineItemCost) - (li.appliedPromotions || []).reduce((s, p) => s + money2(p.discountAmount), 0)) * 100) / 100;
          const share = Math.round(fee * (price / allCost) * 100) / 100;
          rows.push({ sku: li.sku, orderId: o.orderId, date: o.creationDate, price, fee: share, received: canceled ? 0 : Math.round((price - share) * 100) / 100, canceled, hasFee: !!o.totalMarketplaceFee });
        }
      }
      if (!j.next || !(j.orders || []).length) break;
    }
  };
  try { await get(Date.now() - days * 864e5); }
  catch (e) { if (days > 90) await get(Date.now() - 90 * 864e5); else throw e; }
  return rows;
}

async function ebayNewSales() {
  const c = await ebayCfg();
  if (!c.refreshToken) throw new Error('eBay is not connected in the extension. Open the extension\u2019s eBay settings and press Save and connect eBay.');
  // First check after connecting looks back 14 days; after that, from 15 minutes before the last check.
  // No end date is sent: eBay rejects an end time that is ahead of its own clock, which happens when
  // this computer's clock runs slightly fast.
  const start = Math.min(c.lastOrderCheck || Date.now() - 14 * 864e5, Date.now() - 15 * 60000);
  const j = await ebayCall('GET', '/sell/fulfillment/v1/order?limit=100&filter=' + encodeURIComponent('creationdate:[' + new Date(start).toISOString() + '..]'));
  await ebaySave({ lastOrderCheck: Date.now() - 15 * 60000 });
  // Orders already reported are skipped, since the time windows overlap.
  const { ebaySeen = [] } = await chrome.storage.local.get('ebaySeen');
  const seen = new Set(ebaySeen);
  const out = [];
  for (const o of j.orders || []) for (const li of o.lineItems || []) {
    const key = o.orderId + '/' + li.sku;
    if (li.sku && li.sku.startsWith('XL-') && !seen.has(key)) { out.push({ sku: li.sku, orderId: o.orderId, date: o.creationDate }); seen.add(key); }
  }
  await chrome.storage.local.set({ ebaySeen: [...seen].slice(-500) });
  return out;
}
