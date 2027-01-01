// Crosslister on vinted.com: fills the "Sell an item" form and presses "Save draft".
// Runs only in a tab the extension opened for a fill job, and only on /items/new.
(async () => {
  const job = await chrome.runtime.sendMessage({ type: 'getJob' }).catch(() => null);
  if (!job) return;
  if (job.kind === 'vsales') { readSales(); return; }
  if (job.kind === 'vdelete') { vDelete(job); return; }
  if (job.kind !== 'fill' || job.site !== 'vinted') return;
  if (!location.pathname.startsWith('/items/new')) {
    // Vinted moved on after Upload or Save draft (for example to your profile with an "Item listed" box): it went through.
    if (job.pressed) {
      const m = location.pathname.match(/^\/items\/(\d+)/);
      setTimeout(() => chrome.runtime.sendMessage({ type: 'vintedDone', which: job.pressed, url: m ? 'https://www.vinted.com/items/' + m[1] : '' }), 1500);
    }
    return;
  }
  fill(job).catch((e) => { const msg = (e && e.message) || String(e); banner('Crosslister hit a problem filling this listing: ' + msg, 'warn'); chrome.runtime.sendMessage({ type: 'filled', missing: ['Crosslister error: ' + msg] }); });
})();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const pause = (min = 900, max = 2400) => wait((min + Math.random() * (max - min)) * SPEED);
async function waitFor(fn, ms = 15000) {
  const t = Date.now();
  while (Date.now() - t < ms) { const v = fn(); if (v) return v; await wait(200); }
  return null;
}
const norm = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '');
const $t = (id) => document.querySelector('[data-testid="' + id + '"]');
function banner(text, tone) { chrome.runtime.sendMessage({ type: 'tabStatus', text, tone: tone || 'busy' }).catch(() => {}); }

const setVal = (el, v) => {
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
async function typeInto(el, text) {
  // Typed in short bursts rather than all at once, same as on Depop.
  let cur = '';
  for (const c of String(text).match(/[\s\S]{1,12}/g) || ['']) { cur += c; setVal(el, cur); await wait(60 + Math.random() * 140); }
  if (!text) setVal(el, '');
}
// Vinted's menus open on a full press (pointer down, mouse down, up, click), not a bare click.
function press(el) {
  el.scrollIntoView({ block: 'center' });
  const r = el.getBoundingClientRect();
  const o = { bubbles: true, cancelable: true, clientX: r.x + Math.min(12, r.width / 2), clientY: r.y + Math.min(10, r.height / 2), button: 0 };
  for (const t of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click']) el.dispatchEvent(new (t.startsWith('pointer') ? PointerEvent : MouseEvent)(t, o));
}
const menuOpen = () => [...document.querySelectorAll('[role="menu"]')].some((m) => m.offsetParent);
async function openMenu(tid) {
  const b = await waitFor(() => $t(tid), 6000);
  if (!b) return null;
  if (!menuOpen()) press(b);
  await waitFor(menuOpen, 4000);
  await wait(500);
  return b;
}
async function closeMenu(b) { if (b && menuOpen()) { press(b); await wait(500); } }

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

// ---------- field mappings (Depop values to Vinted's) ----------
// Vinted's category search term for each Depop category.
const CAT = {
  't-shirts': 'T-shirts', hoodies: 'Hoodies', sweatshirts: 'Sweatshirts', jeans: 'Jeans', shorts: 'Shorts',
  jackets: 'Jackets', coats: 'Coats', shirts: 'Shirts', sweaters: 'Sweaters', jumpers: 'Sweaters', pants: 'Pants',
  trousers: 'Pants', sweatpants: 'Sweatpants', 'polo shirts': 'Polo shirts', 'tank tops and camis': 'Tank tops',
  cardigans: 'Cardigans', vests: 'Vests', boots: 'Boots', skirts: 'Skirts', dresses: 'Dresses'
};
const CONDITION = { 'brand new': 'New with tags', 'like new': 'Very good', 'used - excellent': 'Very good', 'used - good': 'Good', 'used - fair': 'Satisfactory' };
const COLOR = { grey: 'Gray', tan: 'Beige', multi: 'Multi', 'light blue': 'Light blue', 'dark green': 'Dark green' };

// Vinted splits many categories into types (for example Men > Jeans > Slim fit / Straight fit).
// The type is picked from words in your title and description, else a default.
const CAT_DEFAULT = { pants: 'Other pants', jeans: 'Straight fit jeans', jackets: 'Field & utility jackets', coats: 'Overcoats & long coats', hoodies: 'Hoodies & sweatshirts', sweatshirts: 'Hoodies & sweatshirts' };
const ALIAS = { leather: 'biker', moto: 'biker', windbreaker: 'field', work: 'field', carhartt: 'field', canvas: 'field', utility: 'field', puffer: 'puffer', down: 'puffer', varsity: 'bomber', letterman: 'bomber', jean: 'denim', trucker: 'denim', fleece: 'fleece', cargo: 'cargo', chino: 'chino', sweat: 'sweat', baggy: 'wide', loose: 'wide', relaxed: 'wide', wideleg: 'wide' };
let chosenCat = '';
async function pickCategory(dept, cat, text) {
  const want = CAT[String(cat || '').toLowerCase()] || cat;
  if (!want) return false;
  const root = /wom/i.test(dept || '') ? 'Women' : 'Men';
  const b = await openMenu('catalog-select-dropdown-input');
  const s = b && await waitFor(() => document.getElementById('catalog-search-input'), 4000);
  if (!s) { await closeMenu(b); return false; }
  s.focus();
  await typeInto(s, want);
  await wait(1500);
  const w = norm(want), stem = w.replace(/s$/, '');
  const rows = [...document.querySelectorAll('[id^="catalog-search-"][id$="-result"]')].map((e) => {
    const [leaf, path] = e.innerText.split('\n');
    return { e, leafText: String(leaf || '').trim(), leaf: norm(leaf), path: String(path || '') };
  }).filter((r) => r.path.startsWith(root + ' >') && (r.leaf + norm(r.path)).includes(stem));
  // Leave out Activewear, Sleepwear and Suits versions (for example Activewear > Pants, which has no waist sizes)
  // when the main Clothing category has a match.
  const main = rows.filter((r) => !/activewear|sleepwear|suits/i.test(r.path));
  if (main.length) rows.splice(0, rows.length, ...main);
  if (!rows.length) { await closeMenu(b); return false; }
  // Score each type by its words that appear in the listing text.
  const words = new Set(String(text || '').toLowerCase().match(/[a-z]+/g) || []);
  for (const x of [...words]) if (ALIAS[x]) words.add(ALIAS[x]);
  const score = (r) => (r.leafText.toLowerCase().match(/[a-z]+/g) || []).filter((x) => x.length >= 4 && !w.includes(x) && !x.startsWith(stem) && words.has(x)).length;
  let best = null, top = 0;
  for (const r of rows) { const sc = score(r); if (sc > top) { top = sc; best = r; } }
  const def = CAT_DEFAULT[w];
  best = best || (def && rows.find((r) => r.leafText === def)) || rows.find((r) => r.leaf === w) || rows.find((r) => /^other/i.test(r.leafText)) || rows[0];
  await pause(500, 1200);
  chosenCat = best.leafText;
  press(best.e);
  // The brand, size, condition and color fields appear once a category is set.
  return !!(await waitFor(() => $t('brand-select-dropdown-input'), 6000));
}

async function pickBrand(brand) {
  const b = await openMenu('brand-select-dropdown-input');
  const s = b && await waitFor(() => document.getElementById('brand-search-input'), 4000);
  if (!s) { await closeMenu(b); return false; }
  s.focus();
  await typeInto(s, brand);
  await wait(1500);
  const opts = [...document.querySelectorAll('[id^="brand-"]')].filter((e) => /^brand-\d+$/.test(e.id) && e.offsetParent);
  const w = norm(brand);
  const o = opts.find((e) => norm(e.innerText.split('\n')[0]) === w);
  if (!o) { await closeMenu(b); return false; }
  await pause(400, 1000);
  press(o);
  await wait(600);
  await closeMenu(b);
  return true;
}

async function pickSize(size) {
  const b = await openMenu('category-size-single-grid-input');
  if (!b) return false;
  const opts = [...document.querySelectorAll('[data-testid*="-grid-option-"]')].filter((e) => e.offsetParent && /size-group/.test(e.getAttribute('data-testid')));
  const txt = (e) => e.innerText.split('\n')[0].trim();
  const w = norm(size);
  let o = opts.find((e) => norm(txt(e)) === w);
  // Waist sizes like 36" match an option that has the same number (for example W36).
  const n = (String(size).match(/\d+(\.\d+)?/) || [])[0];
  if (!o && n) o = opts.find((e) => (txt(e).match(/\d+(\.\d+)?/g) || []).includes(n));
  if (!o) { await closeMenu(b); return false; }
  await pause(400, 1000);
  press(o);
  await wait(600);
  await closeMenu(b);
  return true;
}

async function pickCondition(cond) {
  const want = CONDITION[String(cond || '').toLowerCase()] || 'Very good';
  const b = await openMenu('category-condition-single-list-input');
  if (!b) return false;
  const o = [...document.querySelectorAll('[id^="condition-"]')].find((e) => /^condition-\d+$/.test(e.id) && norm(e.innerText.split('\n')[0]) === norm(want));
  if (!o) { await closeMenu(b); return false; }
  await pause(400, 1000);
  press(o);
  await wait(600);
  await closeMenu(b);
  return true;
}

const VINTED_COLORS = ['Black', 'Gray', 'Grey', 'White', 'Cream', 'Beige', 'Tan', 'Orange', 'Red', 'Burgundy', 'Pink', 'Purple', 'Light blue', 'Blue', 'Navy', 'Turquoise', 'Mint', 'Green', 'Dark green', 'Khaki', 'Olive', 'Brown', 'Mustard', 'Yellow', 'Silver', 'Gold'];
// Colors to use: the item's own, else the first color words in the title.
function colorsFor(f) {
  if ((f.colours || []).length) return f.colours;
  const t = ' ' + String(f.title || '').toLowerCase() + ' ';
  const out = [];
  for (const c of VINTED_COLORS) if (t.includes(' ' + c.toLowerCase() + ' ') && out.length < 2) out.push(c === 'Olive' ? 'Khaki' : c);
  return out;
}
async function pickColors(colours) {
  const list = (colours || []).slice(0, 2);
  if (!list.length) return [];
  const b = await openMenu('color-select-dropdown-input');
  if (!b) return list;
  const missed = [];
  const opts = [...document.querySelectorAll('[data-testid^="color-"]')].filter((e) => /^color-\d+$/.test(e.getAttribute('data-testid')));
  for (const c of list) {
    const want = COLOR[String(c).toLowerCase()] || (String(c).toLowerCase() === 'tan' ? 'Beige' : c);
    const o = opts.find((e) => norm(e.innerText) === norm(want));
    if (!o) { missed.push(c); continue; }
    await pause(400, 1000);
    press(o);
    await wait(500);
  }
  await closeMenu(b);
  return missed;
}

// Package size: Small fits a large envelope, Medium a shoebox, Large a moving box.
function packageFor(f) {
  const c = String(f.cat || '').toLowerCase();
  if (/jacket|coat/.test(c)) return ['3', 'Large'];
  if (/jean|pant|trouser|short|hood|sweatpant|boot/.test(c)) return ['2', 'Medium'];
  if (f.parcel === 'under_10lb') return ['3', 'Large'];
  if (f.parcel === 'under_2lb') return ['2', 'Medium'];
  return ['1', 'Small'];
}

// ---------- fill ----------
async function fill(job) {
  SPEED = job.item && job.item.fast ? 0.35 : 1;
  const f = job.item, missing = [];
  banner('Crosslister is filling in this Vinted listing...');
  const title = await waitFor(() => $t('title--input'), 20000);
  if (!title) { banner('Crosslister couldn’t find Vinted’s Sell form. Vinted may have changed it.', 'warn'); return; }
  await pause(1500, 3000);

  // Photos, one at a time
  const photos = await Promise.all((job.photos || []).slice(0, 8).map(shrinkPhoto));
  if (photos.length && $t('add-photos-input')) {
    if ($t('add-photos-input').multiple) {
      // All photos chosen at once, like selecting several files in the file picker.
      banner('Crosslister is adding ' + photos.length + ' photos...');
      const inp = $t('add-photos-input');
      const dt = new DataTransfer();
      photos.forEach((ph, i) => dt.items.add(dataUrlToFile(ph, 'photo-' + (i + 1))));
      inp.files = dt.files;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      await pause(3000, 5000);
    } else {
      for (let i = 0; i < photos.length; i++) {
        banner('Crosslister is adding photo ' + (i + 1) + ' of ' + photos.length + '...');
        const inp = $t('add-photos-input');
        const dt = new DataTransfer();
        dt.items.add(dataUrlToFile(photos[i], 'photo-' + (i + 1)));
        inp.files = dt.files;
        inp.dispatchEvent(new Event('change', { bubbles: true }));
        await pause(1200, 2200);
      }
    }
  } else missing.push('photos');

  banner('Crosslister is filling in this Vinted listing...');
  title.scrollIntoView({ block: 'center' });
  title.focus();
  await typeInto(title, String(f.title || '').slice(0, 100));
  await pause();
  const desc = $t('description--input');
  if (desc) { desc.focus(); await typeInto(desc, f.desc || ''); } else missing.push('description');
  await pause();

  if (!(await pickCategory(f.dept, f.cat, (f.title || '') + ' ' + (f.desc || '')))) missing.push('category');
  else {
    await pause();
    if (f.brand && !(await pickBrand(f.brand))) missing.push('brand (' + f.brand + ')');
    await pause();
    if ($t('category-size-single-grid-input')) {
      if (!f.size) missing.push('size');
      else if (!(await pickSize(f.size))) missing.push('size (' + f.size + ')');
      await pause();
    }
    if ($t('category-condition-single-list-input') && !(await pickCondition(f.condition))) missing.push('condition');
    await pause();
    if ($t('color-select-dropdown-input')) { const cs = colorsFor(f); if (!cs.length) missing.push('color'); for (const c of await pickColors(cs)) missing.push('color ' + c); }
    await pause();
  }

  const price = $t('price-input--input');
  if (price && f.price) await setPrice(price, f.price);
  else missing.push('price');
  await pause();

  const [pk, pname] = packageFor(f);
  const radio = document.getElementById('package_type_selector_' + pk);
  if (radio) { if (!radio.checked) { press(radio.closest('label') || radio); await pause(); } }
  else missing.push('package size (' + pname + ')');

  // Vinted can change the form on its own while photos finish processing (for example by suggesting a
  // category), which clears color and price. Check every field again and refill anything cleared.
  await pause(3000, 5000);
  await recheck(f);

  // Note it if you press Upload yourself instead.
  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const b = e.target.closest && e.target.closest('[data-testid="upload-form-save-button"]');
    if (b) chrome.runtime.sendMessage({ type: 'userPressed', which: 'post' });
  }, true);

  const isPost = job.mode === 'post';
  const label = isPost ? '"Upload"' : '"Save draft"';
  for (let attempt = 0; attempt < 2; attempt++) {
    const btn = $t(isPost ? 'upload-form-save-button' : 'upload-form-save-draft-button');
    if (!btn) {
      banner('Filled in, but Vinted’s ' + label + ' button wasn’t found. Press it yourself' + (missing.length ? ' after filling: ' + missing.join(', ') : '') + '.', 'warn');
      chrome.runtime.sendMessage({ type: 'filled', missing: [label + ' button not found', ...missing] });
      return;
    }
    btn.scrollIntoView({ block: 'center' });
    banner(isPost ? 'Posting on Vinted...' : 'Saving to your Vinted drafts...');
    await chrome.runtime.sendMessage({ type: 'userPressed', which: isPost ? 'post' : 'draft', missing });
    await pause(1500, 3000);
    press(btn);
    const r = await waitDone(20000);
    if (r === 'left') { // Vinted moved to another page without reloading: the listing went through.
      const m = location.pathname.match(/^\/items\/(\d+)/);
      chrome.runtime.sendMessage({ type: 'vintedDone', which: isPost ? 'post' : 'draft', url: m ? 'https://www.vinted.com/items/' + m[1] : '' });
      return;
    }
    if (r === 'modal') {
      // Vinted shows "List another?" after a listing goes up, without leaving the page.
      chrome.runtime.sendMessage({ type: 'vintedDone', which: isPost ? 'post' : 'draft', url: doneLink() });
      return;
    }
    // Still on the form: refill anything Vinted marked in red, then press once more.
    const errs = fieldErrors();
    if (attempt === 0 && errs.length) {
      banner('Vinted marked: ' + errs.join('; ') + '. Refilling and trying again...');
      await recheck(f, true);
      await pause(2000, 3500);
      continue;
    }
    break;
  }
  const errs = fieldErrors();
  banner('Vinted didn’t ' + (isPost ? 'post it' : 'save the draft') + '. ' + (errs.length ? 'Vinted says: ' + errs.join('; ') + '. ' : 'Check for anything marked in red. ') + 'Fix it, then press ' + label + '.', 'warn');
  chrome.runtime.sendMessage({ type: 'filled', missing: [(isPost ? 'not posted' : 'draft not saved'), ...errs, ...missing] });
}

// Vinted's red messages under fields, like "Fill in color to continue".
function fieldErrors() {
  const form = $t('title--input') ? ($t('title--input').closest('form') || document.body) : document.body;
  return [...new Set([...form.querySelectorAll('*')].filter((e) => e.children.length === 0 && e.offsetParent && /to continue|must be|is required|can.t be blank/i.test(e.textContent)).map((e) => e.textContent.trim().slice(0, 80)))];
}
// After pressing the button: 'left' if Vinted moved off the Sell page, 'modal' if it shows "List another?".
async function waitDone(ms) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (!location.pathname.startsWith('/items/new')) return 'left';
    const d = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')].find((x) => x.offsetParent && /list another|item listed/i.test(x.innerText));
    if (d) return 'modal';
    await wait(500);
  }
  return null;
}
function doneLink() {
  const d = [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open]')].find((x) => /list another/i.test(x.innerText));
  const a = d && [...d.querySelectorAll('a[href]')].find((x) => /\/items\/\d+/.test(x.getAttribute('href')));
  const m = a && a.getAttribute('href').match(/\/items\/(\d+)/);
  return m ? 'https://www.vinted.com/items/' + m[1] : '';
}
// Price: cleared and typed again the way a keyboard would, so Vinted's form records it.
async function setPrice(el, v) {
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (el.select) el.select();
  document.execCommand('selectAll');
  document.execCommand('delete');
  await wait(250);
  document.execCommand('insertText', false, String(v));
  await wait(300);
  if (!/\d/.test(el.value)) setVal(el, String(v));
  el.blur();
  await wait(300);
}
// Re-checks every field and refills any that are empty (or that Vinted changed).
async function recheck(f, force) {
  const empty = (tid) => { const b = $t(tid); return !!b && /^select\b/i.test(b.innerText.trim()); };
  const cat = $t('catalog-select-dropdown-input');
  const catChanged = cat && (empty('catalog-select-dropdown-input') || (chosenCat && cat.innerText.trim() !== chosenCat));
  if (catChanged) {
    banner('Vinted changed the category. Setting it again...');
    if (await pickCategory(f.dept, f.cat, (f.title || '') + ' ' + (f.desc || ''))) {
      await pause();
      if (f.brand) await pickBrand(f.brand);
      if (f.size && $t('category-size-single-grid-input')) await pickSize(f.size);
      if ($t('category-condition-single-list-input')) await pickCondition(f.condition);
      if ($t('color-select-dropdown-input')) await pickColors(colorsFor(f));
    }
  } else {
    if (f.brand && empty('brand-select-dropdown-input')) { await pickBrand(f.brand); await pause(); }
    if (f.size && empty('category-size-single-grid-input')) { await pickSize(f.size); await pause(); }
    if (empty('category-condition-single-list-input')) { await pickCondition(f.condition); await pause(); }
    if (empty('color-select-dropdown-input')) { await pickColors(colorsFor(f)); await pause(); }
  }
  const price = $t('price-input--input');
  const priceBad = price && (!/\d/.test(price.value) || fieldErrors().some((e) => /price/i.test(e)));
  if (price && f.price && (force || priceBad || catChanged)) await setPrice(price, f.price);
  const [pk] = packageFor(f);
  const radio = document.getElementById('package_type_selector_' + pk);
  if (radio && !radio.checked) { press(radio.closest('label') || radio); await pause(); }
}

// ---------- check sales ----------
// Reads the rows on My orders > Sold. Each row's text is sent to the dashboard only to match it to your
// item titles; the dashboard saves nothing from the row except which item sold.
async function readSales() {
  const done = (o) => chrome.runtime.sendMessage({ type: 'vSalesResult', ...o }).catch(() => {});
  if (!location.pathname.startsWith('/my_orders')) {
    if (/signup|login|select_type|sign_in/i.test(location.pathname)) { done({ ok: false, msg: 'Vinted asked you to sign in. Sign in to Vinted in Chrome and the checks will resume.' }); return; }
    // Vinted showed another page first (for example while it refreshes your session). Wait until the page
    // has stopped reloading, then go to My orders > Sold. If the page reloads by itself, this runs again there.
    await wait(6000);
    chrome.runtime.sendMessage({ type: 'vSalesRetry' }).catch(() => {});
    return;
  }
  // Each order is a "my-orders-item-row" with the item title, then the price and status.
  const rowsNow = () => [...document.querySelectorAll('[data-testid="my-orders-item-row"]')];
  const ok = await waitFor(() => $t('my-orders-empty-state') || rowsNow().length, 25000);
  if (!ok) { done({ ok: false, msg: 'Couldn\u2019t read Vinted\u2019s orders page. Vinted may have changed it.' }); return; }
  await wait(1500);
  const rows = rowsNow();
  if (!rows.length) { done({ ok: true, sales: [] }); return; }
  const sales = [];
  for (const row of rows.slice(0, 30)) {
    const a = row.closest('a[href]') || row.querySelector('a[href]');
    const href = a ? a.getAttribute('href') || '' : '';
    const title = (row.querySelector('[data-testid="my-orders-item--title"]') || {}).innerText || '';
    const content = (row.querySelector('[data-testid="my-orders-item--content"]') || {}).innerText || '';
    const lines = [title, ...content.split('\n')].map((x) => x.trim()).filter((x) => x.length > 1).slice(0, 6).map((x) => x.slice(0, 120));
    if (!lines.length) continue;
    const id = (href.match(/\/inbox\/([0-9a-f-]{8,})/i) || href.match(/(\d{4,})/) || [])[1] || ('t' + lines.join('|').slice(0, 60));
    sales.push({ id: id.slice(0, 80), lines, cancelled: /cancel/i.test(content) });
  }
  done({ ok: true, sales });
}

// ---------- take down a listing that sold elsewhere ----------
// Runs again on every page load in its tab. Vinted's "Just a moment..." check page reloads by itself,
// so nothing is done on it.
async function vDelete(job) {
  const done = (ok, msg) => chrome.runtime.sendMessage({ type: 'vDeleted', ok, msg: msg || '' }).catch(() => {});
  const setJob = (o) => chrome.runtime.sendMessage({ type: 'vJob', ...o }).catch(() => {});
  await wait(2500);
  if (/just a moment/i.test(document.title)) return;
  const p = location.pathname;
  if (/signup|login|select_type|sign_in/i.test(p)) { done(false, 'Vinted asked you to sign in.'); return; }
  const gone = async (id) => { try { const r = await fetch('/items/' + id, { cache: 'no-store' }); return r.status === 404 || r.status === 410; } catch { return false; } };
  // Already pressed Delete on an earlier page: check that the listing is gone.
  if (job.stage === 'deleting' && job.itemId) { await wait(3000); done(await gone(job.itemId), 'Vinted still shows the listing after Delete was confirmed.'); return; }
  const want = norm(job.title).slice(0, 60);
  const item = p.match(/^\/items\/(\d+)/);
  if (item) {
    // Make sure this is the right listing before deleting.
    if (!job.url && want && !norm(document.title).startsWith(want.slice(0, 40))) { done(false, 'The Vinted listing that opened doesn\u2019t match this item\u2019s title.'); return; }
    const del = await waitFor(() => $t('item-delete-button'), 15000);
    if (!del) { done(false, 'Vinted\u2019s Delete button wasn\u2019t found on the listing.'); return; }
    await pause(1500, 3000);
    press(del);
    const confirm = await waitFor(() => {
      for (const d of document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[aria-modal="true"]')) {
        if (!d.offsetParent) continue;
        const b = [...d.querySelectorAll('button')].find((x) => /delete|confirm|yes/i.test(x.innerText) && !/cancel|keep|no\b/i.test(x.innerText));
        if (b) return b;
      }
      return null;
    }, 8000);
    if (!confirm) { done(false, 'Vinted\u2019s confirm box didn\u2019t appear.'); return; }
    await setJob({ stage: 'deleting', itemId: item[1] });
    await pause(1000, 2200);
    press(confirm);
    for (let k = 0; k < 10; k++) { await wait(2000); if (await gone(item[1])) { done(true); return; } }
    if (!location.pathname.startsWith('/items/' + item[1])) return; // moved to another page; checked there
    done(false, 'Vinted still shows the listing after Delete was confirmed.');
    return;
  }
  const member = p.match(/^\/member\/(\d+)/);
  if (member) {
    // Find the listing on your profile by its title (scrolls to load more, up to 8 times).
    const find = () => [...document.querySelectorAll('[data-testid^="product-item-id-"][data-testid$="--image--img"]')].find((img) => norm(String(img.alt).split(', brand:')[0]).startsWith(want.slice(0, 40)));
    let img = find();
    for (let k = 0; k < 8 && !img; k++) { window.scrollTo(0, document.body.scrollHeight); await pause(1500, 2500); img = find(); }
    const id = img && (img.getAttribute('data-testid').match(/product-item-id-(\d+)/) || [])[1];
    if (!id) { done(false, 'This item wasn\u2019t found on your Vinted profile. It may already be gone.'); return; }
    await pause(1000, 2000);
    location.assign('/items/' + id);
    return;
  }
  // Any other page: go to your own profile (its link is on every Vinted page).
  const me = (document.documentElement.innerHTML.match(/\/member\/(\d+)/) || [])[1];
  if (!me) { done(false, 'Couldn\u2019t find your Vinted profile. You may be signed out of Vinted in Chrome.'); return; }
  location.assign('/member/' + me);
}
