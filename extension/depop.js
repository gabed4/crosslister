// Crosslister on depop.com: fills the Sell form, or reads your shop for the dashboard.
(async () => {
  const job = await chrome.runtime.sendMessage({ type: 'getJob' }).catch(() => null);
  if (!job) return;
  if (job.kind === 'fill' && location.pathname.startsWith('/products/create')) fill(job).catch((e) => { const msg = (e && e.message) || String(e); banner('Crosslister hit a problem filling this listing: ' + msg, 'warn'); chrome.runtime.sendMessage({ type: 'filled', missing: ['Crosslister error: ' + msg] }); });
  // Depop moved on to another page after Post or Save (for example your shop): the listing went through.
  if (job.kind === 'fill' && !location.pathname.startsWith('/products/create') && job.pressed) {
    const m = location.pathname.match(/^\/products\/([a-z0-9-]+)\/?$/i);
    setTimeout(() => chrome.runtime.sendMessage({ type: 'depopDone', which: job.pressed, slug: m && m[1] !== 'create' ? m[1] : '' }), 1500);
  }
  if (job.kind === 'import') importShop(job);
  if (job.kind === 'delete') deleteOld(job);
  if (job.kind === 'sales') readSales(job);
  if (job.kind === 'order') readOrder(job);
})();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(200); }
  return null;
}
const setVal = (el, v) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');

// ---------- status ----------
// Shown on the extension's toolbar icon and in its popup, never on Depop's page.
function banner(text, tone) {
  chrome.runtime.sendMessage({ type: 'tabStatus', text, tone: tone || 'busy' }).catch(() => {});
}

// ---------- fill the Sell form ----------
// Photos larger than 1600 px on the long side are shrunk to 1600 px (JPEG) before uploading, so uploads finish faster.
async function shrinkPhoto(d) {
  try {
    const blob = dataUrlToFile(d, 'photo'); // decoded here; Depop's page blocks fetch() of data: links
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    if (k === 1 && blob.size < 1.5e6) return d;
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.9);
  } catch { return d; }
}
// Fast mode (chosen in the dashboard) makes the pauses between steps shorter.
let SPEED = 1;

function dataUrlToFile(d, name) {
  const [head, b64] = d.split(',');
  const type = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
  const bin = atob(b64), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new File([u], name + (type === 'image/png' ? '.png' : '.jpg'), { type });
}

async function openMenu(id, text) {
  const inp = document.getElementById(id);
  if (!inp) return null;
  inp.scrollIntoView({ block: 'center' });
  inp.focus();
  inp.click();
  if (text != null) setVal(inp, text);
  return inp;
}
function clickOpt(o) {
  o.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  o.click();
}
const optsFor = (id) => [...document.querySelectorAll('[id^="' + id.replace(/-input$/, '') + '-item-"]')];

// Close an open menu and leave no half-typed search text behind.
function closeMenu(inp) {
  if (inp) {
    if (inp.value && !singleSet(inp)) setVal(inp, '');
    inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));
    inp.blur();
  }
  document.body.click();
}
const fieldOf = (inp) => { let p = inp; for (let k = 0; k < 4 && p.parentElement; k++) p = p.parentElement; return p; };
// A single-choice menu (brand, condition, size) shows the chosen value in its box and has a "clear" button.
const singleSet = (inp) => !!fieldOf(inp).querySelector('button[aria-label="clear the selected value"]');
// Chosen values of a multi-choice menu (color, source, style): each has a "Remove <value>" button.
const chipsOf = (id) => { const inp = document.getElementById(id); return inp ? [...fieldOf(inp).querySelectorAll('button[aria-label^="Remove "]')] : []; };
const chipName = (b) => b.getAttribute('aria-label').replace(/^Remove /, '');

async function pick(id, value, { type = true } = {}) {
  if (!value) return false;
  const inp = await openMenu(id, null);
  if (!inp) return false;
  if (type) { await wait(300 + Math.random() * 400); await typeInto(inp, value); }
  const want = norm(value);
  // Options Depop greys out (already chosen, or the limit reached) can't be picked.
  const o = await waitFor(() => optsFor(id).find((x) => norm(x.innerText.split('\n')[0]) === want && x.getAttribute('aria-disabled') !== 'true'), 4000);
  if (!o) { closeMenu(inp); return false; }
  clickOpt(o);
  await wait(400);
  closeMenu(inp);
  return true;
}

// Single-choice field: keep it if Depop already shows the right value, otherwise clear Depop's guess and pick ours.
async function setSingle(id, value, opts) {
  const inp = document.getElementById(id);
  if (!inp || !value) return false;
  if (singleSet(inp) && norm(inp.value) === norm(value)) return true;
  const clear = fieldOf(inp).querySelector('button[aria-label="clear the selected value"]');
  if (clear) { clear.click(); await wait(500); }
  return pick(id, value, opts);
}

// Multi-choice field: remove values Depop guessed that aren't ours, then add ours that are missing.
async function setMulti(id, values, max, opts) {
  const want = values.filter(Boolean).slice(0, max);
  const bad = [];
  if (!want.length) return bad;
  for (const b of chipsOf(id)) {
    if (!want.some((w) => norm(w) === norm(chipName(b)))) { b.click(); await wait(400); }
  }
  for (const v of want) {
    if (chipsOf(id).some((b) => norm(chipName(b)) === norm(v))) continue;
    await pause(600, 1400);
    if (!(await pick(id, v, opts))) bad.push(v);
  }
  return bad;
}

// After photos upload, Depop fills in its own guesses (brand, colors, sometimes more). Wait until it stops changing.
async function waitAutofill() {
  // Also counts the photo previews, so it waits for uploads to finish.
  const snap = () => ['group-input', 'brand-input', 'condition-input'].map((id) => (document.getElementById(id) || {}).value || '').join('|') + '|' + chipsOf('colour-input').length + '|' + ((document.getElementById('description') || {}).value || '').length + '|' + document.querySelectorAll('form img').length;
  let last = snap(), same = 0;
  for (let k = 0; k < 25 && same < 2; k++) { await wait(1000); const n = snap(); same = n === last ? same + 1 : 0; last = n; }
}

async function pickCategory(dept, group, cat) {
  if (!cat) return false;
  // Depop may have guessed a category from the photos: clear it first unless it's already ours.
  const cur = document.getElementById('group-input');
  if (cur && singleSet(cur)) {
    // Depop shows it as "Men > Jeans".
    if (norm(cur.value) === norm((dept ? dept + ' > ' : '') + cat) || (!dept && norm(cur.value).endsWith(norm(cat)))) return true;
    const clear = fieldOf(cur).querySelector('button[aria-label="clear the selected value"]');
    if (clear) { clear.click(); await wait(600); }
  }
  const inp = await openMenu('group-input', cat);
  if (!inp) return false;
  const header = (String(dept || '') + ' > ' + String(group || '')).toUpperCase();
  const found = await waitFor(() => {
    const first = document.getElementById('group-item-0');
    if (!first) return null;
    const lb = first.closest('[role=listbox]') || first.parentElement.parentElement;
    let cur = '', exact = null, any = null;
    for (const el of lb.querySelectorAll('*')) {
      if (el.getAttribute('role') === 'option') {
        if (norm(el.innerText) === norm(cat)) { any = any || el; if (cur === header) { exact = el; break; } }
      } else if (!el.children.length && / > /.test(el.textContent)) cur = el.textContent.trim().toUpperCase();
    }
    return exact || (dept ? null : any);
  }, 5000);
  if (!found) { setVal(inp, ''); document.body.click(); return false; }
  clickOpt(found);
  await wait(800);
  return true;
}

async function fill(job) {
  SPEED = job.item && job.item.fast ? 0.35 : 1;
  const f = job.item, missing = [];
  banner('Crosslister is filling in this listing...');
  const desc = await waitFor(() => document.getElementById('description'), 20000);
  if (!desc) { banner('Crosslister couldn’t find Depop’s Sell form. Depop may have changed it.', 'warn'); return; }
  await pause(1500, 3000);

  // Photos (Depop takes up to 8), added one at a time like a person would
  const input = document.getElementById('upload-input__input');
  if (input && job.photos.length) {
    const photos = await Promise.all(job.photos.slice(0, 8).map(shrinkPhoto));
    if (input.multiple) {
      // All photos chosen at once, like selecting several files in the file picker.
      banner('Crosslister is adding ' + photos.length + ' photos...');
      const dt = new DataTransfer();
      photos.forEach((ph, i) => dt.items.add(dataUrlToFile(ph, 'photo-' + (i + 1))));
      input.files = dt.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await pause(2000, 3500);
    } else {
      for (let i = 0; i < photos.length; i++) {
        banner('Crosslister is adding photo ' + (i + 1) + ' of ' + photos.length + '...');
        const inp = document.getElementById('upload-input__input') || input;
        const dt = new DataTransfer();
        dt.items.add(dataUrlToFile(photos[i], 'photo-' + (i + 1)));
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        await pause(1200, 2200);
      }
    }
  } else if (!job.photos.length) missing.push('photos');

  banner('Crosslister is waiting for Depop to finish reading the photos...');
  await waitAutofill();
  banner('Crosslister is filling in this listing...');
  desc.scrollIntoView({ block: 'center' });
  desc.focus();
  await typeInto(desc, f.desc || '');
  await pause();

  if (!(await pickCategory(f.dept, f.group, f.cat))) missing.push('category');
  await pause();
  // Brand: ours if Depop has it, otherwise "American Vintage" (also when the listing has no brand).
  const brandOk = async () => (f.brand && await setSingle('brand-input', f.brand)) || await setSingle('brand-input', 'American Vintage');
  if (!(await brandOk())) missing.push('brand');
  await pause();
  if (!(await setSingle('condition-input', f.condition || 'Used - Excellent'))) missing.push('condition');
  await pause();
  for (const c of await setMulti('colour-input', f.colours || [], 2)) missing.push('color ' + c);
  await pause();
  // The size menu appears once a category is chosen.
  const sizeOk = async () => !!(await waitFor(() => document.getElementById('variants-input'), 5000)) && await setSingle('variants-input', f.size);
  if (!f.size) missing.push('size');
  else if (!(await sizeOk())) missing.push('size (' + f.size + ')');
  await pause();
  if (f.source) for (const v of await setMulti('source-input', [f.source], 2, { type: false })) missing.push('source ' + v);
  await pause();
  if (f.age && !(await setSingle('age-input', f.age, { type: false }))) missing.push('age');
  await pause();
  for (const v of await setMulti('style-input', f.styles || [], 3, { type: false })) missing.push('style ' + v);
  await pause();

  // Parcel size (Depop's shipping size menu)
  const PARCEL = { under_4oz: 'Extra extra small', under_8oz: 'Extra small', under_12oz: 'Small', under_1lb: 'Medium', under_2lb: 'Large', under_10lb: 'Extra large' };
  if (f.parcel && PARCEL[f.parcel]) {
    const want = PARCEL[f.parcel].toLowerCase();
    const inp = await openMenu('shippingMethods-input', null);
    const o = inp && await waitFor(() => optsFor('shippingMethods-input').find((x) => (x.innerText.split('\n')[0] || '').trim().toLowerCase() === want), 4000);
    if (o) { clickOpt(o); await pause(); } else { document.body.click(); missing.push('parcel size (' + PARCEL[f.parcel] + ')'); }
  }
  const price = document.getElementById('priceAmount__input');
  if (price && f.price) { price.scrollIntoView({ block: 'center' }); price.focus(); await typeInto(price, String(f.price)); price.blur(); }
  else missing.push('price');

  document.body.click();
  await pause(2000, 4000);

  // Depop can change fields late (its photo guesses). Check brand, colors and size once more before saving.
  const brandInp = document.getElementById('brand-input');
  if (brandInp && (!singleSet(brandInp) || (f.brand && norm(brandInp.value) !== norm(f.brand) && norm(brandInp.value) !== norm('American Vintage')))) await brandOk();
  const wantC = (f.colours || []).slice(0, 2).map(norm).sort().join();
  if (wantC && chipsOf('colour-input').map((b) => norm(chipName(b))).sort().join() !== wantC) await setMulti('colour-input', f.colours, 2);
  const sizeInp = document.getElementById('variants-input');
  if (f.size && sizeInp && !(singleSet(sizeInp) && norm(sizeInp.value) === norm(f.size))) await sizeOk();
  // "Post and add another" keeps the tab on the Sell page after posting; Crosslister needs it off.
  const another = document.getElementById('post-another');
  if (another && another.checked) { (another.closest('label') || another).click(); await wait(400); }

  // Still note it if you press Post yourself instead.
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const b = e.target.closest && e.target.closest('button');
    if (b && b.innerText.trim() === 'Post') chrome.runtime.sendMessage({ type: 'userPressed', which: 'post' });
  }, true);
  if (job.mode === 'post') {
    // Post: press Depop's Post button. The listing goes live straight away.
    const postBtn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Post');
    if (!postBtn) {
      banner('Filled in, but the "Post" button wasn\u2019t found. Press it yourself' + (missing.length ? ' after filling: ' + missing.join(', ') : '') + '.', 'warn');
      chrome.runtime.sendMessage({ type: 'filled', missing: ['"Post" button not found', ...missing] });
      return;
    }
    postBtn.scrollIntoView({ block: 'center' });
    banner('Posting on Depop...');
    await chrome.runtime.sendMessage({ type: 'userPressed', which: 'post', missing });
    await pause(1500, 3000);
    postBtn.click();
    const r = await waitDone(25000);
    if (r === 'modal') { chrome.runtime.sendMessage({ type: 'depopDone', which: 'post', slug: doneSlug() }); return; }
    if (r === 'left') { const m = location.pathname.match(/^\/products\/([a-z0-9-]+)\/?$/i); chrome.runtime.sendMessage({ type: 'depopDone', which: 'post', slug: m && m[1] !== 'create' ? m[1] : '' }); return; }
    if (location.pathname.startsWith('/products/create')) {
      banner('Depop didn\u2019t post it. Check for anything marked in red' + (missing.length ? ' (also missing: ' + missing.join(', ') + ')' : '') + ', then press "Post".', 'warn');
      chrome.runtime.sendMessage({ type: 'filled', missing: ['not posted', ...missing] });
    }
    return;
  }
  // Save to Depop drafts (new listings and relists). You post from your drafts yourself.
  const draftBtn = [...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Save as a draft');
  if (!draftBtn) {
    banner('Filled in, but the "Save as a draft" button wasn\u2019t found. Press it yourself' + (missing.length ? ' after filling: ' + missing.join(', ') : '') + '.', 'warn');
    chrome.runtime.sendMessage({ type: 'filled', missing: ['"Save as a draft" button not found', ...missing] });
    return;
  }
  draftBtn.scrollIntoView({ block: 'center' });
  banner('Saving to your Depop drafts...');
  await chrome.runtime.sendMessage({ type: 'userPressed', which: 'draft', missing });
  await pause(1500, 3000);
  draftBtn.click();
  // If Depop is still on the Sell page after 15 seconds (and shows no "List another?"), the draft didn't save.
  const r = await waitDone(15000);
  if (r === 'modal' || r === 'left') { chrome.runtime.sendMessage({ type: 'depopDone', which: 'draft' }); return; }
  if (location.pathname.startsWith('/products/create')) {
    banner('Depop didn\u2019t save the draft. Check for anything marked in red' + (missing.length ? ' (also missing: ' + missing.join(', ') + ')' : '') + ', then press "Save as a draft".', 'warn');
    chrome.runtime.sendMessage({ type: 'filled', missing: ['draft not saved', ...missing] });
  }
}

// After pressing Post or Save: 'left' if Depop moved off the Sell page, 'modal' if it shows "List another?".
async function waitDone(ms) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (!location.pathname.startsWith('/products/create')) return 'left';
    if (listAnother()) return 'modal';
    // Depop emptied the form for a new listing: the last one went through.
    const d = document.getElementById('description');
    if (Date.now() - t > 4000 && d && !d.value && !document.querySelector('img[src^="blob:"]')) return 'modal';
    await wait(500);
  }
  return null;
}
function listAnother() {
  return [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')].find((x) => x.offsetParent && /list another|listed|is live|now live/i.test(x.innerText));
}
// The new listing's link, if the "List another?" box has one.
function doneSlug() {
  const d = listAnother();
  const a = d && [...d.querySelectorAll('a[href]')].find((x) => /^\/products\/(?!create)[a-z0-9-]+\/?$/i.test(x.getAttribute('href')));
  return a ? a.getAttribute('href').replace(/^\/products\//, '').replace(/\/$/, '') : '';
}

// ---------- check sales ----------
// Reads the order rows on your Selling Hub > Sold page. Only the order number, date, ship-by text,
// total, item count and photo IDs are read; buyer names and addresses are not.
// With job.all (filling in amounts for older sales) it scrolls down slowly until no more orders load.
async function readSales(job = {}) {
  const done = (o) => chrome.runtime.sendMessage({ type: 'salesResult', ...o }).catch(() => {});
  if (!location.pathname.startsWith('/sellinghub/sold-items')) { done({ ok: false, msg: 'Depop didn\u2019t open your Sold page. You may be signed out of Depop in Chrome.' }); return; }
  const links = () => [...document.querySelectorAll('a[href^="/sellinghub/sold-items/"]')].filter((a) => /sold-items\/\d+\//.test(a.getAttribute('href')));
  const ok = await waitFor(() => links().length || /no sold items|haven.t sold/i.test(document.body.innerText), 25000);
  if (!ok) { done({ ok: false, msg: 'Couldn\u2019t read Depop\u2019s Sold page. Depop may have changed it.' }); return; }
  await wait(1500);
  if (job.all) {
    let last = 0, still = 0;
    for (let k = 0; k < 80 && still < 3; k++) {
      window.scrollTo(0, document.body.scrollHeight);
      await pause(1500, 2600);
      const more = [...document.querySelectorAll('button')].find((b) => /^(load|show) more$/i.test(b.innerText.trim()) && b.offsetParent);
      if (more) { more.click(); await pause(1500, 2600); }
      const n = links().length;
      still = n === last ? still + 1 : 0; last = n;
    }
  }
  const ids = [...new Set(links().map((a) => a.getAttribute('href').match(/sold-items\/(\d+)\//)[1]))];
  const sales = [];
  for (const id of ids) {
    let r = document.querySelector('a[href="/sellinghub/sold-items/' + id + '/"]');
    // The order's row: the smallest box holding a date and links to this one order only.
    let row = null;
    for (let k = 0; k < 12 && r.parentElement; k++) {
      r = r.parentElement;
      const t = r.innerText;
      if (/\d{1,2}\/\d{1,2}\/\d{4}/.test(t) && new Set([...r.querySelectorAll('a[href^="/sellinghub/sold-items/"]')].map((a) => a.getAttribute('href'))).size === 1) { row = r; break; }
    }
    if (!row) continue;
    const t = row.innerText;
    sales.push({
      id,
      date: (t.match(/\d{1,2}\/\d{1,2}\/\d{4}/) || [])[0] || '',
      ship: (t.match(/Ship by [^\n]+/) || [])[0] || '',
      // Total = what Depop pays you for the order: item price minus Depop's fee and the payment fee.
      total: (t.match(/US\$[\d.,]+/) || [])[0] || '',
      canceled: /\bcancel+ed\b|\brefunded\b/i.test(t),
      count: Number((t.match(/(\d+) items? sold/) || [])[1] || 1),
      photos: [...row.querySelectorAll('img')].map((i) => ((i.src + ' ' + (i.getAttribute('srcset') || '') + ' ' + (i.getAttribute('data-src') || '')).match(/\/(\d+_[0-9a-f]+)\//) || [])[1]).filter(Boolean)
    });
  }
  done({ ok: true, sales });
}

// One order's page: which of your listings it was. Buyer details are not read.
async function readOrder(job) {
  const done = (o) => chrome.runtime.sendMessage({ type: 'orderResult', ...o }).catch(() => {});
  if (!location.pathname.startsWith('/sellinghub/sold-items/' + job.id)) { done({ ok: false }); return; }
  const links = () => [...document.querySelectorAll('a[href^="/products/"]')].filter((a) => !/\/products\/create/.test(a.getAttribute('href')));
  if (!(await waitFor(() => links().length, 20000))) { done({ ok: false }); return; }
  await wait(800);
  const items = [];
  for (const a of links()) {
    const slug = (a.getAttribute('href').match(/^\/products\/([a-z0-9-]+)\/?$/i) || [])[1];
    if (!slug || items.some((x) => x.slug === slug)) continue;
    const lines = a.innerText.split('\n').map((x) => x.trim()).filter(Boolean);
    const price = lines.find((x) => /^\$[\d,.]+$/.test(x)) || '';
    const title = (lines[0] || '').replace(/\.\.\.$/, '');
    const size = lines.find((x, k) => k > 0 && x !== price && x.length <= 12) || '';
    const box = a.closest('li,article,section,div') || a;
    const photos = [...box.querySelectorAll('img')].map((i) => (i.src.match(/\/(\d+_[0-9a-f]+)\//) || [])[1]).filter(Boolean);
    items.push({ slug, title, size, price, photos });
  }
  done({ ok: true, items });
}

// ---------- relist: delete the old listing ----------
// Runs only after the new copy was saved to drafts, on the old listing's own page.
async function deleteOld(job) {
  const done = (ok, msg) => chrome.runtime.sendMessage({ type: 'deleted', ok, msg: msg || '' }).catch(() => {});
  const url = '/products/' + job.slug + '/';
  // True once Depop no longer shows the listing as active.
  const gone = async () => {
    try {
      const r = await fetch(url, { cache: 'no-store' });
      if (r.status === 404) return true;
      const t = (await r.text()).replace(/\\"/g, '"');
      const m = t.match(/"active_status":"([a-z_]+)"/);
      return !!m && m[1] !== 'active';
    } catch { return false; }
  };
  banner('Crosslister is deleting the old listing...');
  await pause(2000, 4000);
  const btn = await waitFor(() => document.querySelector('button[aria-label="Delete listing"]'), 20000);
  if (!btn) {
    if (await gone()) { done(true, 'It was already gone.'); return; }
    banner('Couldn\u2019t find Depop\u2019s "Delete listing" button. Delete the old listing yourself.', 'warn');
    done(false, 'Couldn\u2019t find Depop\u2019s "Delete listing" button.');
    return;
  }
  btn.scrollIntoView({ block: 'center' });
  await pause(1200, 2500);
  btn.click();
  // Depop asks to confirm in a dialog.
  const confirm = await waitFor(() => {
    for (const d of document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open]')) {
      const b = [...d.querySelectorAll('button')].find((x) => x !== btn && /delete/i.test(x.innerText) && !/cancel|keep/i.test(x.innerText));
      if (b) return b;
    }
    return null;
  }, 8000);
  if (!confirm) {
    banner('Depop\u2019s confirm box didn\u2019t appear. Delete the old listing yourself.', 'warn');
    done(false, 'Depop\u2019s confirm box didn\u2019t appear.');
    return;
  }
  await pause(1000, 2200);
  confirm.click();
  for (let k = 0; k < 10; k++) {
    await wait(2000);
    if (await gone()) { done(true); return; }
  }
  banner('Depop still shows the old listing. Check it and delete it yourself if it\u2019s still there.', 'warn');
  done(false, 'Depop still showed the old listing 20 seconds after confirming.');
}

// Human-paced helpers
function pause(min = 900, max = 2400) { return wait((min + Math.random() * (max - min)) * SPEED); }
async function typeInto(el, text) {
  // Type in short bursts rather than all at once.
  let cur = '';
  const chunks = text.match(/[\s\S]{1,12}/g) || [''];
  for (const c of chunks) { cur += c; setVal(el, cur); await wait(60 + Math.random() * 140); }
  if (!text) setVal(el, '');
}

// ---------- read the shop ----------
function parseProduct(h) {
  const s = h.indexOf('active_status');
  if (s < 0) return null;
  const w = h.slice(s - 400, s + 60000).replace(/\\\\/g, '\\').replace(/\\"/g, '"');
  const st = w.lastIndexOf('{', w.indexOf('"active_status"'));
  let d = 0, inS = false, esc = false, end = -1;
  for (let i = st; i < w.length; i++) {
    const c = w[i];
    if (inS) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inS = false; continue; }
    if (c === '"') inS = true;
    else if (c === '{') d++;
    else if (c === '}') { d--; if (!d) { end = i; break; } }
  }
  return JSON.parse(w.slice(st, end + 1));
}

async function importShop(job) {
  const progress = (text, step, n, of) => chrome.runtime.sendMessage({ type: 'progress', text, step, n: n || 0, of: of || 0 });
  progress('Waiting for your shop to load', 2);
  await waitFor(() => document.querySelector('a[href*="/products/"]'), 20000);
  let prev = -1;
  // Scroll only until every active listing has loaded; stop before the Sold section.
  const findSold = () => [...document.querySelectorAll('h2,h3,p')].find((e) => e.innerText.trim() === 'Sold items');
  const activeCount = () => { const s = findSold(); return new Set([...document.querySelectorAll('a[href*="/products/"]')].filter((a) => !a.href.includes('/create/') && (!s || (s.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING))).map((a) => a.href)).size; };
  // Scroll until the number of active listings (those above "Sold items") stops growing twice in a row.
  // The "Sold items" heading can appear before all active listings have loaded, so it isn't treated as the end.
  const expect = Number(job.expect) || 0;
  let still = 0;
  for (let i = 0; i < 120 && still < 2; i++) {
    const s = findSold();
    // Scroll a little up, then down to just above "Sold items" (or the bottom), so Depop's loader sees real scrolling.
    window.scrollBy(0, -400); await wait(300);
    if (s) s.scrollIntoView({ block: 'end' }); else window.scrollTo(0, document.body.scrollHeight);
    await pause(1800, 3000);
    const n = activeCount();
    // Far fewer than last time: keep scrolling a while longer before deciding.
    still = n === prev ? (expect && n < expect * 0.8 && i < 40 ? still + 0.5 : still + 1) : 0;
    prev = n;
    progress('Scrolling your shop: ' + n + ' active listings loaded', 2);
  }
  const soldHead = findSold();
  const slugOf = (a) => (a.href.match(/\/products\/([^/?#]+)/) || [])[1];
  const links = [...document.querySelectorAll('a[href*="/products/"]')].filter((a) => slugOf(a) && slugOf(a) !== 'create');
  const before = (a) => !soldHead || (soldHead.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_PRECEDING);
  const activeLinks = links.filter(before), soldLinks = links.filter((a) => !before(a));
  const price = {};
  for (const a of activeLinks) { const m = a.innerText.match(/\$[\d,.]+/); if (m && !price[slugOf(a)]) price[slugOf(a)] = m[0]; }
  const active = [...new Set(activeLinks.map(slugOf))], sold = [...new Set(soldLinks.map(slugOf))];

  const items = [], errors = [];
  // Listings the dashboard already has, with the same price on the shop page, aren't opened again (unless Full refresh).
  const known = new Map((job.known || []).map((k) => [k.s, k.p || '']));
  const toRead = job.full ? active : active.filter((s) => !known.has(s) || (known.get(s) && price[s] && known.get(s) !== price[s]));
  // One listing at a time, with a pause, like someone clicking through their shop.
  for (let i = 0; i < toRead.length; i++) {
    await Promise.all(toRead.slice(i, i + 1).map(async (slug) => {
      try {
        const h = await fetch('/products/' + slug + '/').then((r) => r.text());
        const o = parseProduct(h);
        // The seller's own price (the shop grid shows the buyer price, which includes Depop's fee).
        const u = h.replace(/\\"/g, '"');
        const pm = u.match(/"discountedPrice":"([^"]*)","price":"(\d+(?:\.\d+)?)"/);
        const lm = h.match(/"@type":"Offer"[^}]*?"price":"(\d+(?:\.\d+)?)"/);
        const sellerPrice = pm ? pm[2] : lm ? lm[1] : '';
        const salePrice = pm && /^\d/.test(pm[1]) ? pm[1] : '';
        if (!o) throw new Error('no data');
        const a = o.attributes || {};
        items.push({
          slug, desc: o.description || '', brand: o.brand_name || '',
          size: (o.variants_all || []).map((v) => v.variant).filter(Boolean).join('/'),
          condition: a.condition || '', colours: a.colour || [], gender: a.gender || '', group: a.group || '',
          type: a.product_type || '', age: a.age || [], styles: a.style || [], source: a.source || [],
          price: sellerPrice || '', buyerPrice: price[slug] || '', salePrice, pics: (o.pictures || []).map((p) => p.formats && p.formats.P0 && p.formats.P0.url).filter(Boolean),
          created: o.created_at || '', updated: o.updated_at || '', parcel: (o.shipping_method && o.shipping_method.parcel_size) || ''
        });
      } catch (e) { errors.push(slug); }
    }));
    progress('Reading listing ' + (i + 1) + ' of ' + toRead.length + ' (about ' + Math.ceil((toRead.length - i - 1) * 3.5 / 60) + ' min left)', 3, i + 1, toRead.length);
    if (i < toRead.length - 1) await pause(2000, 5000);
  }
  chrome.runtime.sendMessage({ type: 'importResult', items, active, sold, errors, grid: price, skipped: active.length - toRead.length });
}
