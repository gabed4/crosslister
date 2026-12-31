const DASHBOARD = 'https://claude.ai/artifact/NHm4Fi7oJGMPsYL6JRokTi';
document.getElementById('open').href = DASHBOARD;
(async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { tabStatus = {} } = await chrome.storage.session.get('tabStatus').catch(() => ({}));
  const s = tab && tabStatus[tab.id];
  const p = document.getElementById('msg');
  if (s) { p.textContent = s.text; p.className = s.tone || ''; }
})();

document.getElementById('opts').onclick = (e) => { e.preventDefault(); chrome.runtime.openOptionsPage(); };

(async () => {
  const { lastSalesCheck: c } = await chrome.storage.local.get('lastSalesCheck');
  const { depopCheckEvery = 30 } = await chrome.storage.local.get('depopCheckEvery');
  const el = document.getElementById('sales');
  const when = c ? new Date(c.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '';
  const { lastVintedCheck: v } = await chrome.storage.local.get('lastVintedCheck');
  if (v) document.getElementById('vsales').textContent = 'Vinted sales last checked ' + new Date(v.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + (v.ok ? '.' : ' (problem: ' + v.msg + ').');
  el.textContent = (c ? 'Depop sales last checked ' + when + (c.ok ? '' : ' (problem: ' + c.msg + ')') : 'Depop sales: not checked yet') + '. ' + (depopCheckEvery ? 'Checks every ' + depopCheckEvery + ' min while Chrome is open.' : 'Automatic checks are off.');
})();
document.getElementById('check').onclick = (e) => {
  e.preventDefault();
  chrome.runtime.sendMessage({ type: 'checkSales' });
  document.getElementById('sales').textContent = 'Checking your Depop Sold page in a background tab...';
};

document.getElementById('vcheck').onclick = (e) => {
  e.preventDefault();
  chrome.runtime.sendMessage({ type: 'checkSales', site: 'vinted' });
  document.getElementById('vsales').textContent = 'Checking your Vinted orders page in a background tab...';
};

// Update: one click for new Depop/Vinted code; a manual download when the extension itself changed.
async function showUpdate(info) {
  const box = document.getElementById('upd'), t = document.getElementById('updT'), n = document.getElementById('updN'), b = document.getElementById('updB');
  if (!info || !info.ok || (!info.oneClick && !info.manual)) { box.style.display = 'none'; return; }
  box.style.display = '';
  if (info.manual) {
    t.textContent = 'New Crosslister download (' + info.latest + ')';
    n.textContent = 'This version changes the extension itself. Download it, copy the files over your Crosslister folder, then press the reload arrow on chrome://extensions. Do not press Remove.';
    b.textContent = 'Open download page'; b.onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: info.page }); };
  } else if (!info.allowed) {
    t.textContent = 'Update ' + info.latest + ' is ready';
    n.textContent = 'First turn on "Allow User Scripts": chrome://extensions › Crosslister › Details. Then open this again.';
    b.textContent = 'Open extension details'; b.onclick = (e) => { e.preventDefault(); chrome.tabs.create({ url: 'chrome://extensions/?id=' + chrome.runtime.id }); };
  } else {
    t.textContent = 'Update ' + info.running + ' → ' + info.latest;
    n.textContent = info.notes || 'New Depop and Vinted code.';
    b.textContent = 'Update'; b.onclick = async (e) => {
      e.preventDefault(); b.textContent = 'Updating...';
      const r = await chrome.runtime.sendMessage({ type: 'applyUpdate' });
      if (r && r.ok) { t.textContent = 'Updated to ' + r.version; n.textContent = 'Depop and Vinted pages opened from now on use the new code.'; b.style.display = 'none'; }
      else { n.textContent = (r && r.error) || 'Update failed.'; b.textContent = 'Try again'; }
    };
  }
}
(async () => {
  const { updateInfo } = await chrome.storage.local.get('updateInfo');
  showUpdate(updateInfo);
  showUpdate(await chrome.runtime.sendMessage({ type: 'checkUpdate' }).catch(() => updateInfo));
})();
