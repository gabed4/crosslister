const F = ['appId', 'certId', 'ruName', 'city', 'state', 'zip', 'shipPolicy', 'payPolicy', 'retPolicy'];
const $ = (id) => document.getElementById(id);

function show(text, tone) { const s = $('status'); s.textContent = text; s.className = 'note ' + (tone || ''); }

async function load() {
  $('redir').textContent = chrome.identity.getRedirectURL();
  const { ebay = {} } = await chrome.storage.local.get('ebay');
  for (const k of F) if (ebay[k]) $(k).value = ebay[k];
  if (ebay.certId) document.querySelector('details').open = true;
  if (ebay.refreshToken && ebay.fulfillmentPolicyId && ebay.locationKey) show('Connected to eBay. Policies and ship-from location set.', 'ok');
  else if (ebay.refreshToken) show('Signed in to eBay, but the policies or ZIP code still need checking. Press "Check policies again".', 'bad');
}

async function save() {
  const { ebay = {} } = await chrome.storage.local.get('ebay');
  const next = { ...ebay };
  for (const k of F) next[k] = $(k).value.trim();
  if (next.zip && !/^\d{5}(-\d{4})?$/.test(next.zip)) { show('The ZIP code should be 5 digits.', 'bad'); return false; }
  next.state = next.state.toUpperCase();
  if (next.state && !/^[A-Z]{2}$/.test(next.state)) { show('The state should be 2 letters, like CA.', 'bad'); return false; }
  // Changing keys means the old sign-in no longer applies.
  if ((ebay.appId || '') !== (next.appId || '') || !!ebay.certId !== !!next.certId) { delete next.refreshToken; delete next.accessToken; delete next.appToken; }
  await chrome.storage.local.set({ ebay: next });
  show('Saved.', '');
  return true;
}

async function run(type) {
  show(type === 'ebayConnect' ? 'Opening eBay sign-in...' : 'Checking your eBay policies...', '');
  let r;
  try { r = await chrome.runtime.sendMessage({ type }); }
  catch (e) { r = { ok: false, error: 'The extension did not respond: ' + (e.message || e) }; }
  if (r && r.ok) show('Connected to eBay. Policies and ship-from location set.', 'ok');
  else show((r && r.error) || 'Something went wrong.', 'bad');
}

$('save').onclick = save;
$('connect').onclick = async () => { if (await save()) run('ebayConnect'); };
$('recheck').onclick = async () => { if (await save()) run('ebaySetup'); };
load();
