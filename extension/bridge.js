// Runs inside the Crosslister dashboard (a Claude artifact frame).
// Relays messages between the dashboard page and the extension.
(() => {
  if (window.__xlBridge) return;
  window.__xlBridge = true;
  const VERSION = chrome.runtime.getManifest().version;
  const toPage = (m) => window.postMessage({ ...m, xlFrom: 'ext' }, '*');

  let port = null;
  function connect() {
    try {
      port = chrome.runtime.connect({ name: 'page' });
      port.onMessage.addListener((m) => toPage(m));
      port.onDisconnect.addListener(() => { port = null; setTimeout(connect, 1000); });
    } catch (e) { port = null; }
  }
  connect();

  const toDataUrl = (blob) => new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

  window.addEventListener('message', async (e) => {
    if (e.source !== window) return;
    const m = e.data;
    if (!m || m.xlFrom !== 'page') return;
    if (m.type === 'hello') {
      const st = await chrome.storage.local.get(['ebay', 'lastEbayCheck', 'updateInfo']).catch(() => ({}));
      toPage({ type: 'ext', version: VERSION, ebayConnected: !!(st.ebay && st.ebay.refreshToken), ebayCheck: st.lastEbayCheck || null, update: st.updateInfo || null });
      // Look for a new version when the dashboard opens (at most every 5 minutes).
      if (!st.updateInfo || Date.now() - st.updateInfo.at > 5 * 60000) chrome.runtime.sendMessage({ type: 'checkUpdate' }).catch(() => {});
      return;
    }
    if (m.type === 'post') {
      // Photos stored in the dashboard are read here, where the page's own files are reachable.
      const photos = [];
      for (const p of m.photos || []) {
        if (p.blob) {
          try { photos.push(await toDataUrl(await fetch('/_blob/' + p.blob).then((r) => { if (!r.ok) throw 0; return r.blob(); }))); }
          catch { toPage({ type: 'status', id: m.item.id, site: m.site, state: 'error', msg: 'A photo could not be read from the dashboard.' }); return; }
        } else if (p.url) photos.push({ url: p.url });
      }
      chrome.runtime.sendMessage({ type: 'post', site: m.site, item: m.item, photos, oldSlug: m.oldSlug || '', mode: m.mode === 'post' ? 'post' : 'draft' });
      return;
    }
    if (m.type === 'import' || m.type === 'open' || m.type === 'fetchPhotos' || m.type === 'ebayEnd' || m.type === 'deleteOld' || m.type === 'checkSales' || m.type === 'salesSettings' || m.type === 'readOrders' || m.type === 'delist' || m.type === 'checkUpdate' || m.type === 'applyUpdate' || m.type === 'ebayAmounts' || m.type === 'prefetch') chrome.runtime.sendMessage(m);
  });
})();
