// Crosslister background: opens site tabs, hands each tab its job, reports back to the dashboard.
importScripts('ebay.js', 'updater.js');
const ports = new Set();
const jobs = new Map(); // tabId -> job

chrome.runtime.onConnect.addListener((p) => {
  if (p.name !== 'page') return;
  ports.add(p);
  p.onDisconnect.addListener(() => ports.delete(p));
  flush();
});

async function send(m) {
  if (ports.size) {
    for (const p of ports) { try { p.postMessage(m); } catch {} }
    return;
  }
  // Dashboard not open: keep it until it is.
  const { outbox = [] } = await chrome.storage.local.get('outbox');
  outbox.push(m);
  await chrome.storage.local.set({ outbox: outbox.slice(-200) });
}

async function flush() {
  const { outbox = [] } = await chrome.storage.local.get('outbox');
  if (!outbox.length || !ports.size) return;
  await chrome.storage.local.set({ outbox: [] });
  for (const m of outbox) for (const p of ports) { try { p.postMessage(m); } catch {} }
}

async function saveJobs() {
  const o = {};
  for (const [k, v] of jobs) o[k] = v;
  try { await chrome.storage.session.set({ jobs: o }); } catch {}
}
async function loadJobs() {
  if (jobs.size) return;
  try {
    const { jobs: o = {} } = await chrome.storage.session.get('jobs');
    for (const k in o) jobs.set(Number(k), o[k]);
  } catch {}
}

// Photos downloaded ahead of time for the next item in a queue (kept for 10 minutes, at most 24).
const photoCache = new Map();
async function prefetchPhotos(urls) {
  for (const u of urls.slice(0, 8)) {
    if (photoCache.has(u) || !/^https:\/\/media-photos\.depop\.com\//.test(u)) continue;
    try { photoCache.set(u, { at: Date.now(), d: await fetchDataUrl(u) }); } catch {}
    while (photoCache.size > 24) photoCache.delete(photoCache.keys().next().value);
  }
}
async function urlToDataUrl(url) {
  const c = photoCache.get(url);
  if (c && Date.now() - c.at < 600000) { photoCache.delete(url); return c.d; }
  return fetchDataUrl(url);
}
async function fetchDataUrl(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error('photo ' + r.status);
  const buf = new Uint8Array(await r.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'data:' + (r.headers.get('content-type') || 'image/jpeg') + ';base64,' + btoa(s);
}

async function thumb(url) {
  if (!url) return '';
  const blob = await fetch(url).then((r) => { if (!r.ok) throw 0; return r.blob(); });
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 240 / Math.max(bmp.width, bmp.height));
  const c = new OffscreenCanvas(Math.round(bmp.width * k), Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.72 });
  const buf = new Uint8Array(await out.arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
  return 'data:image/jpeg;base64,' + btoa(s);
}

// Status lives on the toolbar icon and in the popup, so nothing is added to the site's page.
async function setTabStatus(tabId, text, tone) {
  if (!tabId) return;
  const badge = tone === 'ok' ? ['✓', '#1d6b3a'] : tone === 'warn' ? ['!', '#2f5d9e'] : ['…', '#5b554e'];
  try {
    await chrome.action.setBadgeText({ tabId, text: badge[0] });
    await chrome.action.setBadgeBackgroundColor({ tabId, color: badge[1] });
    await chrome.action.setTitle({ tabId, title: 'Crosslister: ' + text });
  } catch {}
  try {
    const { tabStatus = {} } = await chrome.storage.session.get('tabStatus');
    tabStatus[tabId] = { text, tone, at: Date.now() };
    await chrome.storage.session.set({ tabStatus });
  } catch {}
}

const SITE_URL = { depop: 'https://www.depop.com/products/create/', vinted: 'https://www.vinted.com/items/new' };
const SITE_NAME = { depop: 'Depop', vinted: 'Vinted' };
const CREATE_RE = { depop: /\/products\/create/, vinted: /\/items\/new/ };

// Tabs Crosslister opened that are finished but left open so you could see a problem.
// They're closed before Crosslister opens its next Depop tab.
async function markFinished(tabId) {
  const { finished = [] } = await chrome.storage.session.get('finished');
  if (!finished.includes(tabId)) finished.push(tabId);
  await chrome.storage.session.set({ finished });
}
async function closeFinished() {
  const { finished = [] } = await chrome.storage.session.get('finished');
  await chrome.storage.session.set({ finished: [] });
  // The dashboard already recorded what happened in these tabs, so drop their jobs quietly.
  for (const t of finished) jobs.delete(t);
  await saveJobs();
  for (const t of finished) await chrome.tabs.remove(t).catch(() => {});
}
// Closes a tab a few seconds after its job ends.
const closeSoon = (tabId) => setTimeout(() => chrome.tabs.remove(tabId).catch(() => {}), 1000);

function onMsg(m, sender, reply) {
  (async () => {
    await loadJobs();
    // From the extension's own settings page
    if ((m.type === 'ebayConnect' || m.type === 'ebaySetup') && sender.id === chrome.runtime.id && String(sender.url || '').startsWith(chrome.runtime.getURL('options.html'))) {
      try { await (m.type === 'ebayConnect' ? ebayConnect() : ebaySetup()); reply({ ok: true }); }
      catch (e) { reply({ ok: false, error: e.message || String(e) }); }
      return;
    }
    if (m.type === 'checkUpdate') {
      const info = await checkForUpdate();
      send({ type: 'update', info }); reply(info); return;
    }
    if (m.type === 'applyUpdate') {
      try {
        const r = await applyUpdate(jobs.size > 0);
        const info = (await chrome.storage.local.get('updateInfo')).updateInfo;
        send({ type: 'update', info, applied: r.version }); reply({ ok: true, ...r });
      } catch (e) {
        const msg = e.message || String(e);
        send({ type: 'update', info: (await chrome.storage.local.get('updateInfo')).updateInfo, error: msg }); reply({ ok: false, error: msg });
      }
      return;
    }
    if (m.type === 'post' && m.site === 'ebay') {
      const id = m.item.id;
      const progress = (text) => send({ type: 'status', id, site: 'ebay', state: 'posting', msg: text });
      progress('Starting...');
      try {
        const r = await ebayPost(m.item, m.photos, progress);
        send({ type: 'status', id, site: 'ebay', state: 'live', url: r.url, listingId: r.listingId, offerId: r.offerId, sku: r.sku, msg: 'Category: ' + r.category });
      } catch (e) {
        send({ type: 'status', id, site: 'ebay', state: 'error', msg: e.message || String(e), offerId: e.offerId || '' });
      }
      return;
    }
    if (m.type === 'ebayEnd') {
      try {
        await Promise.race([ebayEnd(m.offerId), new Promise((_, rej) => setTimeout(() => rej(new Error('eBay didn\u2019t answer within 45 seconds.')), 45000))]);
        send({ type: 'status', id: m.id, site: 'ebay', state: 'ended' });
      }
      catch (e) { send({ type: 'status', id: m.id, site: 'ebay', state: 'error', msg: 'Could not end the eBay listing: ' + (e.message || e) }); }
      return;
    }
    if (m.type === 'post') {
      const id = m.item.id;
      if (!SITE_URL[m.site]) { send({ type: 'status', id, site: m.site, state: 'error', msg: 'This site is not connected yet.' }); return; }
      send({ type: 'status', id, site: m.site, state: 'filling' });
      let photos;
      try { photos = await Promise.all(m.photos.map((p) => (typeof p === 'string' ? p : urlToDataUrl(p.url)))); }
      catch { send({ type: 'status', id, site: m.site, state: 'error', msg: 'A photo could not be downloaded.' }); return; }
      await closeFinished();
      const tab = await chrome.tabs.create({ url: SITE_URL[m.site], active: true });
      // oldSlug is set for a relist: once the new copy is saved to drafts, this tab deletes the old listing.
      const oldSlug = m.site === 'depop' && /^[a-z0-9-]+$/i.test(m.oldSlug || '') ? m.oldSlug : '';
      // mode: 'draft' presses Save as a draft; 'post' presses Post (Depop) or Upload (Vinted).
      jobs.set(tab.id, { kind: 'fill', site: m.site, item: m.item, photos, oldSlug, mode: m.mode === 'post' ? 'post' : 'draft' });
      await saveJobs();
      return;
    }
    if (m.type === 'deleteOld') {
      // Delete one old listing on its own (after a batch of relists has saved its drafts).
      const slug = /^[a-z0-9-]+$/i.test(m.slug || '') ? m.slug : '';
      if (!slug) { send({ type: 'status', id: m.id, site: 'depop', state: 'deleteFailed', msg: 'No old listing is linked to this item.' }); return; }
      await closeFinished();
      const tab = await chrome.tabs.create({ url: 'https://www.depop.com/products/' + slug + '/', active: true });
      jobs.set(tab.id, { kind: 'delete', slug, item: { id: m.id } });
      await saveJobs();
      return;
    }
    if (m.type === 'prefetch') { if (Array.isArray(m.urls)) prefetchPhotos(m.urls.map(String)); return; }
    if (m.type === 'checkSales' && m.site === 'ebay') { checkEbaySales(true); return; }
    if (m.type === 'ebayAmounts') {
      try { send({ type: 'ebayAmounts', ok: true, rows: await ebayOrderAmounts(Number(m.days) || 14), all: !!m.all }); }
      catch (e) { send({ type: 'ebayAmounts', ok: false, msg: e.message || String(e), all: !!m.all }); }
      return;
    }
    if (m.type === 'checkSales') { if (m.site === 'vinted') checkVintedSales(true); else checkDepopSales(true, !!m.all); return; }
    if (m.type === 'readOrders') { readOrders(m.ids); return; }
    if (m.type === 'salesSettings') {
      const every = [0, 15, 30, 60].includes(Number(m.every)) ? Number(m.every) : 30;
      const vEvery = [0, 15, 30, 60].includes(Number(m.vintedEvery)) ? Number(m.vintedEvery) : 30;
      await chrome.storage.local.set({ depopCheckEvery: every, vintedCheckEvery: vEvery });
      await scheduleDepop();
      await scheduleVinted();
      return;
    }
    if (m.type === 'import') {
      const user = String(m.username || '').trim().replace(/^@/, '');
      if (!/^[A-Za-z0-9._-]+$/.test(user)) { send({ type: 'progress', text: 'Add your Depop username in Settings first.', done: true }); return; }
      const tab = await chrome.tabs.create({ url: 'https://www.depop.com/' + user + '/', active: true });
      jobs.set(tab.id, { kind: 'import', user, full: !!m.full, expect: Number(m.expect) || 0, known: Array.isArray(m.known) ? m.known.slice(0, 5000).map((k) => ({ s: String(k.s || ''), p: String(k.p || '') })) : [] });
      await saveJobs();
      send({ type: 'progress', text: 'Opening your Depop shop. Leave that tab in front until scrolling finishes.', step: 1 });
      return;
    }
    if (m.type === 'fetchPhotos') {
      // Download one item's photos from Depop's photo server, one at a time with short pauses.
      const urls = (m.urls || []).filter((u) => /^https:\/\/media-photos\.depop\.com\//.test(u)).slice(0, 8);
      const photos = [];
      let failed = 0;
      for (const u of urls) {
        try { photos.push(await urlToDataUrl(u)); } catch { failed++; }
        await new Promise((r) => setTimeout(r, 500 + Math.random() * 1000));
      }
      send({ type: 'photos', id: m.id, photos, failed });
      return;
    }
    if (m.type === 'open' && /^https:\/\/(www\.depop\.com\/|github\.com\/gabed4\/crosslister(\/|$))/.test(m.url || '')) {
      chrome.tabs.create({ url: m.url, active: true });
      return;
    }
    // From site tabs
    const tabId = sender.tab && sender.tab.id;
    if (m.type === 'getJob') {
      const j = jobs.get(tabId) || null;
      // A delete job runs once, and only on the old listing's own page.
      if (j && j.kind === 'delete') {
        if (j.started || !String(sender.url || '').includes('/products/' + j.slug)) { reply(null); return; }
        j.started = true; await saveJobs();
      }
      reply(j);
      return;
    }
    if (m.type === 'deleted') {
      const j = jobs.get(tabId);
      if (!j || j.kind !== 'delete') return;
      if (j.delist) { const w = delistWait.get(tabId); if (w) { delistWait.delete(tabId); w({ ok: !!m.ok, msg: m.msg || '' }); } return; }
      jobs.delete(tabId); await saveJobs();
      send({ type: 'status', id: j.item.id, site: 'depop', state: m.ok ? 'deleted' : 'deleteFailed', oldSlug: j.slug, msg: m.msg || '' });
      setTabStatus(tabId, m.ok ? 'Old listing deleted. The new copy is in your Depop drafts.' : 'Old listing not deleted: ' + (m.msg || 'unknown problem'), m.ok ? 'ok' : 'warn');
      if (m.ok) closeSoon(tabId); else markFinished(tabId);
      return;
    }
    if (m.type === 'progress') { send(m); return; }
    if (m.type === 'delist') { queueDelist(m); return; }
    if (m.type === 'vDeleted') { const w = delistWait.get(tabId); if (w) { delistWait.delete(tabId); w({ ok: !!m.ok, msg: m.msg || '' }); } return; }
    if (m.type === 'vJob') { const j = jobs.get(tabId); if (j && j.kind === 'vdelete') { Object.assign(j, { stage: m.stage || j.stage, itemId: m.itemId || j.itemId }); await saveJobs(); } return; }
    if (m.type === 'salesResult') { await onSalesResult(tabId, m); return; }
    if (m.type === 'vSalesResult') { await onVintedResult(tabId, m); return; }
    if (m.type === 'vSalesRetry') {
      const j = jobs.get(tabId);
      if (!j || j.kind !== 'vsales') return;
      j.tries = (j.tries || 0) + 1;
      j.at = Date.now();
      await saveJobs();
      if (j.tries > 3) {
        jobs.delete(tabId); await saveJobs();
        chrome.tabs.remove(tabId).catch(() => {});
        vintedDone({ ok: false, msg: 'Vinted kept showing another page instead of your orders. It will try again at the next check.' }, j.manual);
        return;
      }
      chrome.tabs.update(tabId, { url: VINTED_SOLD_URL }).catch(() => {});
      return;
    }
    if (m.type === 'orderResult') { const w = orderWait.get(tabId); if (w) { orderWait.delete(tabId); w(m); } return; }
    if (m.type === 'tabStatus') { setTabStatus(tabId, m.text, m.tone); return; }
    if (m.type === 'userPressed') {
      const j = jobs.get(tabId);
      if (j) { j.pressed = m.which; if (m.missing) j.missing = m.missing; await saveJobs(); }
      reply(true);
      return;
    }
    if (m.type === 'depopDone') {
      // Depop posted or saved but stayed on the page (it shows "List another?").
      const j = jobs.get(tabId);
      if (!j || j.kind !== 'fill') return;
      const slug = /^[a-z0-9-]+$/i.test(m.slug || '') ? m.slug : '';
      const deleting = !!j.oldSlug;
      if (m.which === 'post') send({ type: 'status', id: j.item.id, site: 'depop', state: 'live', slug, url: slug ? 'https://www.depop.com/products/' + slug + '/' : '', deleting });
      else send({ type: 'status', id: j.item.id, site: 'depop', state: 'drafted', deleting, msg: j.missing && j.missing.length ? 'Fill in yourself before posting: ' + j.missing.join(', ') : '' });
      if (deleting) {
        // Relist: open the old listing in this tab and delete it.
        jobs.set(tabId, { kind: 'delete', slug: j.oldSlug, item: { id: j.item.id } });
        await saveJobs();
        setTabStatus(tabId, (m.which === 'post' ? 'Posted' : 'Saved to drafts') + '. Deleting the old listing...', 'busy');
        setTimeout(() => chrome.tabs.update(tabId, { url: 'https://www.depop.com/products/' + j.oldSlug + '/' }).catch(() => {}), 2500 + Math.random() * 2500);
        return;
      }
      jobs.delete(tabId); await saveJobs();
      setTabStatus(tabId, m.which === 'post' ? 'Posted on Depop.' : 'Saved to your Depop drafts.', 'ok');
      closeSoon(tabId);
      return;
    }
    if (m.type === 'vintedDone') {
      // Vinted posted or saved but stayed on the page (it shows "List another?").
      const j = jobs.get(tabId);
      if (!j || j.kind !== 'fill') return;
      jobs.delete(tabId); await saveJobs();
      if (m.which === 'post') {
        send({ type: 'status', id: j.item.id, site: 'vinted', state: 'live', url: /^https:\/\/www\.vinted\.com\/items\/\d+$/.test(m.url || '') ? m.url : '' });
        setTabStatus(tabId, 'Posted on Vinted.', 'ok');
      } else {
        send({ type: 'status', id: j.item.id, site: 'vinted', state: 'drafted', msg: j.missing && j.missing.length ? 'Fill in yourself before posting: ' + j.missing.join(', ') : '' });
        setTabStatus(tabId, 'Saved to your Vinted drafts.', 'ok');
      }
      closeSoon(tabId);
      return;
    }
    if (m.type === 'filled') {
      const j = jobs.get(tabId);
      if (j) { j.missing = m.missing || []; await saveJobs(); markFinished(tabId); send({ type: 'status', id: j.item.id, site: j.site, state: 'ready', msg: m.missing && m.missing.length ? 'Fill in yourself: ' + m.missing.join(', ') + '.' : '' }); }
      return;
    }
    if (m.type === 'importResult') {
      // Small thumbnails, since the dashboard can't load Depop's photo links itself.
      for (let i = 0; i < m.items.length; i += 8) {
        await Promise.all(m.items.slice(i, i + 8).map(async (it) => { try { it.thumb = await thumb(it.pics[0]); } catch {} }));
        send({ type: 'progress', text: 'Making thumbnail ' + Math.min(i + 8, m.items.length) + ' of ' + m.items.length, step: 4, n: Math.min(i + 8, m.items.length), of: m.items.length });
      }
      send({ type: 'imported', items: m.items, active: m.active, sold: m.sold, errors: m.errors });
      jobs.delete(tabId);
      await saveJobs();
      if (tabId) chrome.tabs.remove(tabId).catch(() => {});
      return;
    }
  })();
  return m.type === 'getJob' || m.type === 'userPressed' || m.type === 'ebayConnect' || m.type === 'ebaySetup' || m.type === 'checkUpdate' || m.type === 'applyUpdate';
}
chrome.runtime.onMessage.addListener(onMsg);
// Downloaded Depop/Vinted code runs as a user script; it may only send the messages a site tab sends.
const SITE_MSGS = new Set(['getJob', 'tabStatus', 'userPressed', 'filled', 'depopDone', 'vintedDone', 'salesResult', 'orderResult', 'deleted', 'progress', 'importResult', 'vSalesResult', 'vSalesRetry', 'vDeleted', 'vJob']);
if (chrome.runtime.onUserScriptMessage) chrome.runtime.onUserScriptMessage.addListener((m, sender, reply) => {
  if (!m || !SITE_MSGS.has(m.type) || !sender.tab) return false;
  return onMsg(m, sender, reply);
});

// A Depop Sell tab that lands on a product page has been posted.
chrome.tabs.onUpdated.addListener(async (tabId, info) => {
  if (!info.url) return;
  await loadJobs();
  const j = jobs.get(tabId);
  if (!j || j.kind !== 'fill') return;
  if ((CREATE_RE[j.site] || CREATE_RE.depop).test(info.url)) return;
  if (j.pressed === 'draft') {
    const deleting = !!j.oldSlug;
    send({ type: 'status', id: j.item.id, site: j.site, state: 'drafted', deleting, msg: j.missing && j.missing.length ? 'Fill in yourself before posting: ' + j.missing.join(', ') : '' });
    if (!deleting) {
      jobs.delete(tabId);
      saveJobs();
      setTabStatus(tabId, 'Saved to your ' + (SITE_NAME[j.site] || 'Depop') + ' drafts.', 'ok');
      closeSoon(tabId);
      return;
    }
    // Relist: the new copy is in drafts, so open the old listing in this tab and delete it.
    jobs.set(tabId, { kind: 'delete', slug: j.oldSlug, item: { id: j.item.id }, missing: j.missing || [] });
    await saveJobs();
    setTabStatus(tabId, 'Saved to drafts. Deleting the old listing...', 'busy');
    setTimeout(() => chrome.tabs.update(tabId, { url: 'https://www.depop.com/products/' + j.oldSlug + '/' }).catch(() => {}), 2500 + Math.random() * 2500);
    return;
  }
  if (j.site === 'vinted') {
    const v = info.url.match(/^https:\/\/www\.vinted\.com\/items\/(\d+)/);
    if (v && j.pressed === 'post') {
      setTabStatus(tabId, 'Posted on Vinted.', 'ok');
      send({ type: 'status', id: j.item.id, site: 'vinted', state: 'live', url: 'https://www.vinted.com/items/' + v[1] });
      jobs.delete(tabId);
      saveJobs();
      closeSoon(tabId);
    }
    return;
  }
  const m = info.url.match(/^https:\/\/www\.depop\.com\/products\/([^/?#]+)\/?/);
  if (m && m[1] !== 'create' && j.pressed === 'post') {
    const deleting = !!j.oldSlug;
    send({ type: 'status', id: j.item.id, site: j.site, state: 'live', url: 'https://www.depop.com/products/' + m[1] + '/', slug: m[1], deleting });
    if (deleting) {
      // Relist posted live: open the old listing in this tab and delete it.
      jobs.set(tabId, { kind: 'delete', slug: j.oldSlug, item: { id: j.item.id } });
      await saveJobs();
      setTabStatus(tabId, 'Posted. Deleting the old listing...', 'busy');
      setTimeout(() => chrome.tabs.update(tabId, { url: 'https://www.depop.com/products/' + j.oldSlug + '/' }).catch(() => {}), 2500 + Math.random() * 2500);
      return;
    }
    setTabStatus(tabId, 'Posted on Depop.', 'ok');
    jobs.delete(tabId);
    saveJobs();
    closeSoon(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await loadJobs();
  const j = jobs.get(tabId);
  if (!j) return;
  if (j.kind === 'fill') send({ type: 'status', id: j.item.id, site: j.site, state: 'cancelled' });
  if (j.kind === 'delete') send({ type: 'status', id: j.item.id, site: 'depop', state: 'deleteFailed', oldSlug: j.slug, msg: 'The Depop tab was closed before the old listing was deleted.' });
  if (j.kind === 'import') send({ type: 'progress', text: 'Import stopped: the Depop tab was closed.', done: true });
  if (j.kind === 'vsales') vintedDone({ ok: false, msg: 'The Vinted tab was closed before the check finished.' }, j.manual);
  if (j.kind === 'sales') salesDone({ ok: false, msg: 'The Depop tab was closed before the check finished.' }, j.manual);
  jobs.delete(tabId);
  saveJobs();
});

// Check eBay for new sales every 15 minutes (official API; only runs once eBay is connected).
// Check Depop for new sales on a schedule you set (default every 30 minutes) by opening your Sold page.
function setup() {
  chrome.alarms.create('ebaySales', { periodInMinutes: 15 });
  chrome.alarms.create('updateCheck', { delayInMinutes: 1, periodInMinutes: 30 });
  scheduleDepop(); scheduleVinted();
  registerSiteScripts().catch(() => {});
}
chrome.runtime.onInstalled.addListener(setup);
chrome.runtime.onStartup.addListener(setup);
// "Allow User Scripts" can be switched on or off at any time; re-check when the worker starts.
registerSiteScripts().catch(() => {});
chrome.alarms.onAlarm.addListener(async (a) => {
  if (a.name === 'updateCheck') { const info = await checkForUpdate(); if (info.ok && (info.oneClick || info.manual)) send({ type: 'update', info }); return; }
  if (a.name === 'depopSales') { checkDepopSales(false); return; }
  if (a.name === 'vintedSales') { checkVintedSales(false); return; }
  if (a.name !== 'ebaySales') return;
  checkEbaySales(false);
});
// eBay sales: asks eBay's order API for orders since the last check. The result (or the problem) is
// saved and sent to the dashboard, so a failed check is never silent.
async function checkEbaySales(manual) {
  let r;
  try {
    const sales = await Promise.race([ebayNewSales(), new Promise((_, rej) => setTimeout(() => rej(new Error('eBay didn\u2019t answer within 45 seconds.')), 45000))]);
    if (sales.length) {
      send({ type: 'ebaySold', sales });
      for (const x of sales) notify('ebay-' + x.orderId + '-' + x.sku, 'Sold on eBay', 'An item you crosslisted sold on eBay. Open the dashboard to remove it from your other sites.');
    }
    r = { at: Date.now(), ok: true, msg: '', found: sales.length };
    // What you received for recent orders (fees can change until an order settles). Sent only when it changed.
    try {
      const rows = await ebayOrderAmounts(14);
      const key = JSON.stringify(rows);
      const { ebayAmountsKey } = await chrome.storage.local.get('ebayAmountsKey');
      if (rows.length && key !== ebayAmountsKey) { send({ type: 'ebayAmounts', ok: true, rows }); await chrome.storage.local.set({ ebayAmountsKey: key }); }
    } catch {}
  } catch (e) {
    r = { at: Date.now(), ok: false, msg: String(e.message || e).slice(0, 200), found: 0 };
  }
  await chrome.storage.local.set({ lastEbayCheck: r });
  send({ type: 'ebayCheck', manual: !!manual, ...r });
}

// ---------- Depop sales check ----------
const DASHBOARD = 'https://claude.ai/artifact/NHm4Fi7oJGMPsYL6JRokTi';
const SOLD_URL = 'https://www.depop.com/sellinghub/sold-items/';

async function scheduleDepop() {
  const { depopCheckEvery = 30 } = await chrome.storage.local.get('depopCheckEvery');
  await chrome.alarms.clear('depopSales');
  if (depopCheckEvery > 0) chrome.alarms.create('depopSales', { delayInMinutes: 1, periodInMinutes: depopCheckEvery });
}

function notify(id, title, message) {
  chrome.notifications.create(id, { type: 'basic', iconUrl: 'icon128.png', title, message, priority: 2 }, () => void chrome.runtime.lastError);
}
chrome.notifications.onClicked.addListener((id) => {
  chrome.tabs.create({ url: DASHBOARD, active: true });
  chrome.notifications.clear(id);
});

// Opens your Depop Sold page in a background tab, reads the list, then closes the tab.
async function checkDepopSales(manual, all) {
  await loadJobs();
  // One Crosslister tab on Depop at a time: skip while filling, deleting or importing.
  for (const j of jobs.values()) {
    if (['fill', 'delete', 'import', 'sales', 'order', 'vsales'].includes(j.kind)) {
      if (manual) send({ type: 'depopSales', ok: false, manual, msg: 'Crosslister is busy on Depop right now. Try again when it finishes.' });
      return;
    }
  }
  await closeFinished();
  const tab = await chrome.tabs.create({ url: SOLD_URL, active: false });
  jobs.set(tab.id, { kind: 'sales', manual: !!manual, all: !!all, at: Date.now() });
  await saveJobs();
  // Give up after 60 seconds (4 minutes when reading every older sale).
  setTimeout(async () => {
    await loadJobs();
    const j = jobs.get(tab.id);
    if (j && j.kind === 'sales') {
      jobs.delete(tab.id); await saveJobs();
      chrome.tabs.remove(tab.id).catch(() => {});
      salesDone({ ok: false, msg: all ? 'Reading all your Depop sales took longer than 4 minutes.' : 'Depop\u2019s Sold page didn\u2019t load within 60 seconds.' }, j.manual);
    }
  }, all ? 240000 : 60000);
}

async function onSalesResult(tabId, m) {
  const j = jobs.get(tabId);
  if (!j || j.kind !== 'sales') return;
  jobs.delete(tabId); await saveJobs();
  chrome.tabs.remove(tabId).catch(() => {});
  if (!m.ok) { salesDone({ ok: false, msg: m.msg }, j.manual); return; }
  const sales = (m.sales || []).filter((x) => /^\d+$/.test(x.id));
  // Only orders not seen before get a notification. The first check ever just records what's there.
  const { depopSeen = null } = await chrome.storage.local.get('depopSeen');
  const seen = new Set(depopSeen || []);
  const fresh = depopSeen ? sales.filter((x) => !seen.has(x.id)) : [];
  for (const x of fresh) notify('depop-' + x.id, 'Sold on Depop', (x.count > 1 ? x.count + ' items' : '1 item') + (x.total ? ' \u00b7 ' + x.total : '') + (x.ship ? ' \u00b7 ' + x.ship : ''));
  for (const x of sales) seen.add(x.id);
  await chrome.storage.local.set({ depopSeen: [...seen].slice(-1000) });
  salesDone({ ok: true, sales, fresh: fresh.length, all: !!j.all }, j.manual);
}

async function salesDone(r, manual) {
  await chrome.storage.local.set({ lastSalesCheck: { at: Date.now(), ok: r.ok, msg: r.msg || '', fresh: r.fresh || 0 } });
  send({ type: 'depopSales', manual: !!manual, ...r });
}

// ---------- read order pages ----------
// For orders the dashboard couldn't match (an item it never imported), open each order's page in a
// background tab and read which listing it was: link, title, size, price and photo IDs. Up to 5 per run.
const orderWait = new Map();
let readingOrders = false;
async function readOrders(ids) {
  ids = (ids || []).filter((x) => /^\d+$/.test(String(x))).slice(0, 5);
  if (!ids.length || readingOrders) return;
  await loadJobs();
  for (const j of jobs.values()) if (['fill', 'delete', 'import', 'sales', 'order', 'vsales'].includes(j.kind)) return;
  readingOrders = true;
  const orders = [];
  try {
    for (const id of ids) {
      const tab = await chrome.tabs.create({ url: SOLD_URL + id + '/', active: false });
      jobs.set(tab.id, { kind: 'order', id });
      await saveJobs();
      const r = await new Promise((res) => {
        orderWait.set(tab.id, res);
        setTimeout(() => { if (orderWait.get(tab.id) === res) { orderWait.delete(tab.id); res({ ok: false }); } }, 45000);
      });
      jobs.delete(tab.id); await saveJobs();
      chrome.tabs.remove(tab.id).catch(() => {});
      orders.push({ id, ok: !!r.ok, items: r.items || [] });
      await new Promise((res) => setTimeout(res, 2000 + Math.random() * 2000));
    }
  } finally { readingOrders = false; }
  send({ type: 'orders', orders });
}

// ---------- Vinted sales check ----------
// Opens your Vinted "My orders > Sold" page in a background tab, reads the order rows, closes the tab.
// Starts 16 minutes after the Depop schedule so the two checks don't run at the same time.
const VINTED_SOLD_URL = 'https://www.vinted.com/my_orders?order_type=sold';
async function scheduleVinted() {
  const { vintedCheckEvery = 30 } = await chrome.storage.local.get('vintedCheckEvery');
  await chrome.alarms.clear('vintedSales');
  if (vintedCheckEvery > 0) chrome.alarms.create('vintedSales', { delayInMinutes: 16, periodInMinutes: vintedCheckEvery });
}
async function checkVintedSales(manual) {
  await loadJobs();
  for (const j of jobs.values()) {
    if (['fill', 'delete', 'import', 'sales', 'order', 'vsales'].includes(j.kind)) {
      if (manual) send({ type: 'vintedSales', ok: false, manual, msg: 'Crosslister is busy in another tab right now. Try again when it finishes.' });
      return;
    }
  }
  await closeFinished();
  const tab = await chrome.tabs.create({ url: VINTED_SOLD_URL, active: false });
  jobs.set(tab.id, { kind: 'vsales', site: 'vinted', manual: !!manual, at: Date.now() });
  await saveJobs();
  // Give up after 2 minutes with no progress (each retry after a session refresh resets the clock).
  const giveUp = async () => {
    await loadJobs();
    const j = jobs.get(tab.id);
    if (!j || j.kind !== 'vsales') return;
    if (Date.now() - j.at < 115000) { setTimeout(giveUp, 15000); return; }
    jobs.delete(tab.id); await saveJobs();
    chrome.tabs.remove(tab.id).catch(() => {});
    vintedDone({ ok: false, msg: 'Vinted\u2019s orders page didn\u2019t finish loading. It will try again at the next check.' }, j.manual);
  };
  setTimeout(giveUp, 120000);
}
async function onVintedResult(tabId, m) {
  const j = jobs.get(tabId);
  if (!j || j.kind !== 'vsales') return;
  jobs.delete(tabId); await saveJobs();
  chrome.tabs.remove(tabId).catch(() => {});
  if (!m.ok) { vintedDone({ ok: false, msg: m.msg }, j.manual); return; }
  const sales = (m.sales || []).filter((x) => x && x.id && !x.cancelled);
  const { vintedSeen = null } = await chrome.storage.local.get('vintedSeen');
  const seen = new Set(vintedSeen || []);
  const fresh = vintedSeen ? sales.filter((x) => !seen.has(x.id)) : [];
  for (const x of fresh) {
    const price = (x.lines || []).find((l) => /\$\s?\d/.test(l)) || '';
    notify('vinted-' + x.id, 'Sold on Vinted', 'A new Vinted order' + (price ? ' \u00b7 ' + price : '') + '. Open the dashboard to see which item.');
  }
  for (const x of sales) seen.add(x.id);
  await chrome.storage.local.set({ vintedSeen: [...seen].slice(-1000) });
  vintedDone({ ok: true, sales }, j.manual);
}
async function vintedDone(r, manual) {
  await chrome.storage.local.set({ lastVintedCheck: { at: Date.now(), ok: r.ok, msg: r.msg || '' } });
  send({ type: 'vintedSales', manual: !!manual, ...r });
}

// ---------- take down listings that sold on another site ----------
// One listing at a time, each in a background tab that closes when done:
// Depop: open the listing and press Delete listing, then confirm.
// Vinted: open the listing (found on your Vinted profile by title if its link isn't saved) and press Delete, then confirm.
const delistQueue = [];
const delistWait = new Map();
let delisting = false;
function queueDelist(m) {
  if (!['depop', 'vinted'].includes(m.site)) return;
  if (m.site === 'depop' && !/^[a-z0-9-]+$/i.test(m.slug || '')) { send({ type: 'status', id: m.id, site: 'depop', state: 'endFailed', msg: 'No Depop link is saved for this item. Run Import from Depop, then try again.' }); return; }
  if (delistQueue.some((d) => d.id === m.id && d.site === m.site)) return;
  delistQueue.push({ id: m.id, site: m.site, slug: m.slug || '', url: /^https:\/\/www\.vinted\.com\/items\/\d+/.test(m.url || '') ? m.url : '', title: String(m.title || '').slice(0, 100) });
  runDelist();
}
async function runDelist() {
  if (delisting) return;
  delisting = true;
  try {
    while (delistQueue.length) {
      // Wait while Crosslister is filling, importing or checking in another tab (up to 10 minutes).
      for (let k = 0; k < 120; k++) {
        await loadJobs();
        if (![...jobs.values()].some((j) => ['fill', 'import', 'sales', 'vsales', 'order', 'delete', 'vdelete'].includes(j.kind))) break;
        await new Promise((r) => setTimeout(r, 5000));
      }
      const d = delistQueue.shift();
      await closeFinished();
      const url = d.site === 'depop' ? 'https://www.depop.com/products/' + d.slug + '/' : (d.url || 'https://www.vinted.com/');
      const tab = await chrome.tabs.create({ url, active: false });
      jobs.set(tab.id, d.site === 'depop' ? { kind: 'delete', delist: true, slug: d.slug, item: { id: d.id } } : { kind: 'vdelete', title: d.title, url: d.url, item: { id: d.id } });
      await saveJobs();
      const r = await new Promise((res) => {
        delistWait.set(tab.id, res);
        setTimeout(() => { if (delistWait.get(tab.id) === res) { delistWait.delete(tab.id); res({ ok: false, msg: 'No result after 2 minutes.' }); } }, 120000);
      });
      jobs.delete(tab.id); await saveJobs();
      setTimeout(() => chrome.tabs.remove(tab.id).catch(() => {}), 2000);
      send({ type: 'status', id: d.id, site: d.site, state: r.ok ? 'ended' : 'endFailed', msg: r.ok ? '' : r.msg });
      await new Promise((res) => setTimeout(res, 4000 + Math.random() * 4000));
    }
  } finally { delisting = false; }
}
