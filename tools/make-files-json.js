// Writes files.json: the version people are offered and a SHA-256 fingerprint of each updatable file.
// Usage: node tools/make-files-json.js <version> "<what changed>" [shell] [minShell]
const fs = require('fs'), crypto = require('crypto'), path = require('path');
const [version, notes = '', shell = '1', minShell = '1'] = process.argv.slice(2);
if (!version) { console.error('Give a version, e.g. 0.8.1'); process.exit(1); }
const files = {};
for (const f of ['depop.js', 'vinted.js']) {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'extension', f));
  files[f] = { sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}
let old = {};
try { old = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'files.json'), 'utf8')); } catch {}
const out = { version, notes, shell: Number(shell), minShell: Number(minShell), files };
if (old.ebayServer) out.ebayServer = old.ebayServer; // keep the eBay sign-in server address
fs.writeFileSync(path.join(__dirname, '..', 'files.json'), JSON.stringify(out, null, 2) + '\n');
console.log(out);
