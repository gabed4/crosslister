# Crosslister

A Chrome extension that works with the Crosslister dashboard to list clothes on **Depop**, **Vinted** and **eBay**, keep them in sync, and take listings down everywhere when something sells.

## What it does
- Fills in Depop's and Vinted's Sell forms from the dashboard. You choose **Save to drafts** or **Post** each time.
- Imports your Depop shop into the dashboard.
- Relists old Depop listings: saves a new copy, then deletes the old one.
- Lists on eBay through eBay's official API (optional, needs your own eBay developer keys).
- Checks for new sales on Depop and Vinted every 30 minutes and on eBay every 15 minutes, while Chrome is open.
- When something sells, it ends the eBay listing and deletes the Depop and Vinted listings for that item.

## Before you use it
- Depop and Vinted have no public tools for this, so the extension fills and presses their forms in your own Chrome, like you would. **Vinted's terms do not allow outside automation tools, and Depop can detect automated clicks.** Using it could get your account limited. That risk is yours.
- Deleting a listing can't be undone. The extension deletes listings only for items that sold, or when you choose it in the dashboard.

## Install
1. On this page, press **Code** › **Download ZIP**, and unzip it.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode** (top right).
3. Press **Load unpacked** and choose the **extension** folder from the zip.
4. Press **Details** on Crosslister and turn on **Allow User Scripts**. This lets the Update button work. (On older Chrome versions, Developer mode alone does this.)
5. Ask gabed4 to invite your claude.ai email to the Crosslister dashboard as an **Editor**. A free Claude account works. Accept the email invite, then open the dashboard signed in to claude.ai. Your inventory there is private to you; other people using the dashboard can't see it. AI listing writing counts toward your own Claude usage limits.
6. Sign in to Depop and Vinted in the same Chrome.

## Updates
- **Update button:** when a new version is out, an **Update** bar shows in the dashboard and an **UP** badge on the extension icon. Pressing Update downloads the new Depop and Vinted code from this repo, checks each file's SHA-256 fingerprint against `files.json`, and switches to it. New Depop and Vinted tabs use it from then on.
- **Manual update:** some versions change the extension itself. The dashboard then says **New Crosslister download**. Download the ZIP again, copy the new `extension` files over your old folder, and press the reload arrow on Crosslister in `chrome://extensions`. **Don't press Remove**: it erases the extension's saved data, including your eBay connection.
- Pressing Update runs code from this repo on your Depop and Vinted pages. Only install Crosslister if you trust whoever controls this GitHub account.

## eBay (optional)
1. In your eBay account, turn on **business policies** and make a shipping, payment and return policy.
2. Open the extension's **eBay settings** (from its popup). Enter your ship-from address and the names of your three policies.
3. Press **Save and connect eBay**, sign in on eBay's own page and approve Crosslister.

The sign-in is finished by the Crosslister eBay sign-in server (`server/worker.js`, run by gabed4 on Cloudflare). It passes your one-time sign-in code and sign-in token on to eBay and stores nothing. It never sees your eBay password.

**Own keys instead (advanced):** under "Use your own eBay developer keys", enter a Production App ID, Cert ID and RuName from developer.ebay.com. Set the RuName's accepted URL to the address shown on that page. Your keys stay in Chrome on your computer.

## For the maintainer
- eBay sign-in server: `server/worker.js` on Cloudflare Workers. Its address is `ebayServer` in `files.json`. Variables: `EBAY_APP_ID`, `EBAY_RUNAME`, `EXTENSION_ID` (text) and `EBAY_CERT_ID` (secret).
- One-click files: `extension/depop.js`, `extension/vinted.js`.
- After changing them: raise the version and run `node tools/make-files-json.js <version> "<what changed>"`, then push. Raise `files.json` `version` above the manifest version.
- After changing anything else (`manifest.json`, `background.js`, `updater.js`, `ebay.js`, `bridge.js`, popup, settings): raise `manifest.json` version, raise `SHELL` in `extension/updater.js`, and run `node tools/make-files-json.js <version> "<what changed>" <shell> <minShell>` with the new shell number. Set `minShell` to the new shell too if the new `depop.js`/`vinted.js` need the new extension.
