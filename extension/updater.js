// Crosslister updater.
// The Depop and Vinted scripts (depop.js, vinted.js) can be updated with one click from the public
// GitHub repo below. Everything else (this file, background.js, ebay.js, bridge.js, popup, settings,
// manifest) only changes with a manual update: download the new folder, copy it over, press reload.
const REPO_RAW = 'https://raw.githubusercontent.com/gabed4/crosslister/main/';
const REPO_PAGE = 'https://github.com/gabed4/crosslister';
const SHELL = 3; // Raise in files.json "shell" when a manual update is required.
const SITE_SCRIPTS = [
  { id: 'depop', file: 'depop.js', matches: ['https://www.depop.com/*'] },
  { id: 'vinted', file: 'vinted.js', matches: ['https://www.vinted.com/*'] },
];
const BUNDLED = chrome.runtime.getManifest().version;

function newer(a, b) { // true if version a > version b
  const x = String(a || '0').split('.').map(Number), y = String(b || '0').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0; }
  return false;
}

// Chrome only offers chrome.userScripts after "Allow User Scripts" is turned on for this extension.
function userScriptsOn() {
  try { chrome.userScripts.getScripts(); return true; } catch { return false; }
}

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The version of the Depop/Vinted code actually running.
async function codeVersion() {
  const { remoteCode } = await chrome.storage.local.get('remoteCode');
  return remoteCode && newer(remoteCode.version, BUNDLED) ? remoteCode.version : BUNDLED;
}

// Makes sure exactly one copy of each site script runs on Depop/Vinted:
// the downloaded one (as a user script) if it is newer than the bundled one, otherwise the bundled file.
let regChain = Promise.resolve();
function registerSiteScripts() { regChain = regChain.then(doRegister, doRegister); return regChain; }
async function doRegister() {
  const { remoteCode, siteMode } = await chrome.storage.local.get(['remoteCode', 'siteMode']);
  const useRemote = !!(remoteCode && newer(remoteCode.version, BUNDLED) && userScriptsOn());
  const ids = SITE_SCRIPTS.map((s) => s.id);
  const want = useRemote ? 'remote:' + remoteCode.version + ':' + remoteCode.at : 'bundled:' + BUNDLED;
  // Skip if the right scripts are already registered (the worker restarts often).
  if (siteMode === want) {
    try {
      const reg = useRemote ? (await chrome.userScripts.getScripts({ ids })) : (await chrome.scripting.getRegisteredContentScripts({ ids }));
      if (reg.length === ids.length) return useRemote;
    } catch {}
  }
  try {
    const have = (await chrome.scripting.getRegisteredContentScripts()).map((s) => s.id).filter((id) => ids.includes(id));
    if (have.length) await chrome.scripting.unregisterContentScripts({ ids: have });
  } catch {}
  if (userScriptsOn()) { try { await chrome.userScripts.unregister({ ids }); } catch {} }
  if (useRemote) {
    await chrome.userScripts.configureWorld({ messaging: true });
    await chrome.userScripts.register(SITE_SCRIPTS.map((s) => ({
      id: s.id, matches: s.matches, js: [{ code: remoteCode.files[s.file] }], runAt: 'document_idle', world: 'USER_SCRIPT',
    })));
  } else {
    await chrome.scripting.registerContentScripts(SITE_SCRIPTS.map((s) => ({
      id: s.id, matches: s.matches, js: [s.file], runAt: 'document_idle', persistAcrossSessions: true,
    })));
  }
  await chrome.storage.local.set({ siteMode: want });
  return useRemote;
}

// Reads files.json from the repo. Result is saved and sent to the dashboard.
async function checkForUpdate() {
  let info;
  try {
    const r = await fetch(REPO_RAW + 'files.json?t=' + Date.now(), { cache: 'no-store' });
    if (!r.ok) throw new Error('GitHub answered ' + r.status);
    const f = await r.json();
    if (/^https:\/\/[a-z0-9.-]+\.workers\.dev$/.test(String(f.ebayServer || ''))) await chrome.storage.local.set({ ebayServer: f.ebayServer });
    const running = await codeVersion();
    info = {
      at: Date.now(), ok: true, running, latest: String(f.version || ''), notes: String(f.notes || '').slice(0, 300),
      manual: Number(f.shell || 1) > SHELL || Number(f.minShell || 1) > SHELL,
      oneClick: newer(f.version, running) && Number(f.minShell || 1) <= SHELL,
      allowed: userScriptsOn(), page: REPO_PAGE,
    };
  } catch (e) {
    info = { at: Date.now(), ok: false, msg: e.message || String(e), running: await codeVersion(), page: REPO_PAGE };
  }
  await chrome.storage.local.set({ updateInfo: info });
  chrome.action.setBadgeText({ text: info.ok && (info.oneClick || info.manual) ? 'UP' : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#2f6fe0' });
  return info;
}

// Downloads depop.js and vinted.js, checks each against its SHA-256 in files.json, saves and switches to them.
async function applyUpdate(busy) {
  if (busy) throw new Error('A Depop, Vinted or eBay job is still running. Update when it has finished.');
  if (!userScriptsOn()) throw new Error('Turn on "Allow User Scripts" for Crosslister first: chrome://extensions › Crosslister › Details.');
  const f = await fetch(REPO_RAW + 'files.json?t=' + Date.now(), { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error('GitHub answered ' + r.status); return r.json(); });
  if (Number(f.minShell || 1) > SHELL) throw new Error('This update needs the manual download. See ' + REPO_PAGE);
  if (!newer(f.version, await codeVersion())) return { version: await codeVersion(), already: true };
  const files = {};
  for (const s of SITE_SCRIPTS) {
    const want = f.files && f.files[s.file] && String(f.files[s.file].sha256 || '').toLowerCase();
    if (!want) throw new Error(s.file + ' is missing from files.json.');
    const code = await fetch(REPO_RAW + 'extension/' + s.file + '?t=' + Date.now(), { cache: 'no-store' }).then((r) => { if (!r.ok) throw new Error(s.file + ': GitHub answered ' + r.status); return r.text(); });
    if (await sha256(code) !== want) throw new Error(s.file + ' did not match its fingerprint. GitHub may still be updating; try again in 5 minutes.');
    files[s.file] = code;
  }
  const { remoteCode: old } = await chrome.storage.local.get('remoteCode');
  await chrome.storage.local.set({ remoteCode: { version: String(f.version), files, at: Date.now() }, remoteCodePrev: old || null });
  try { await registerSiteScripts(); }
  catch (e) { await chrome.storage.local.set({ remoteCode: old || null }); await registerSiteScripts().catch(() => {}); throw new Error('Could not switch to the new code: ' + (e.message || e)); }
  await checkForUpdate();
  return { version: String(f.version) };
}
