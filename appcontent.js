// gpc-cli app-content: fill the Play Console "App content" declarations from one JSON file.
// The Publishing API has none of these forms (except Data safety), so they are filled in the Console UI.
//
//   gpc-cli app-content <pkg> --file declarations.json [--only a,b] [--dry-run] [--headed]
//   gpc-cli app-content <pkg> --status            list each declaration and whether it is done
//
// declarations.json (every key optional; see presets/declarations-example.json):
//   privacyPolicy   "https://..."                       Privacy policy URL
//   ads             true|false                          app contains ads
//   signIn          false | {"instructions": "..."}     restricted parts (false = nothing restricted)
//   adId            false | ["Advertising or marketing", "Analytics", ...]   uses advertising ID + purposes
//   government      false                               (true is not automated: needs proof documents)
//   financial       false | ["<feature label>", ...]    false = none; or tick the listed features (labels as on the page, see --scan)
//   health          false | ["<feature label>", ...]    false = none; or tick the listed features
//   checkboxes      {"<label text or /regex/>": true|false}   any other tick box on any App content page (applied before Save).
//                   Unchecked certification boxes ("I certify / agree / confirm / acknowledge / declare") are never ticked
//                   silently: Save is refused until they are listed here (or covered by a dedicated key).
//   trader          true|false                          account trader status applies to this app
//   tos             "https://..."                       optional Terms of Service URL (trader section)
//   targetAudience  {"ages": ["13-15","16-17","18 and over"], "appealsToChildren": false,
//                    "certifyChildrenLaws": true, "certifyFamilyAds": true, "expertApproved": false, "answers": {"<question regex>": "<option>"}}
//                    (the two certify keys only for ages under 13, and only when the developer confirms them)
//   contentRating   {"email": "...", "category": "...", "answers": {"<question text regex>": "Yes|No"}}
//   dataSafety      {"preset": "admob"} | {"file": "x.csv"}
//   allFilesAccess  {"feature": "...", "usage": ["Core functionality"], "reason": "...", "video": "https://..."}   MANAGE_EXTERNAL_STORAGE (after the first AAB upload)
//   foregroundService {"tasks": ["Other"], "description": "...", "video": "https://..."}   FOREGROUND_SERVICE_* use (appears after the first AAB upload)
//   storeSettings   {"category": "Personalisation", "tags": [], "email": "auto", "website": "...", "phone": "...", "externalMarketing": true|false}
// gpc-cli content <pkg> --scan   lists every tick box / choice on each App content page and the config key that sets it
'use strict';
const fs = require('fs'), path = require('path');

module.exports = function (h) {
  const { log, die, DRY, CONF_DIR, BASE, goto } = h;
  const clean = t => t.split('\n').map(s => s.trim()).filter(l => l && !/^[a-z]+(_[a-z]+)*$/.test(l));
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = s => s instanceof RegExp ? s : new RegExp('^\\s*' + esc(s).replace(/\\-|–/g, '[-–]'), 'i');

  async function radio(page, label) {
    const r = page.locator('material-radio:visible').filter({ hasText: re(label) }).first();
    await r.waitFor({ timeout: 20000 }).catch(() => { throw new Error('radio not found: ' + label); });
    const input = r.locator('input[type=radio]');
    if (!(await input.isChecked().catch(() => false))) await r.click({ position: { x: 10, y: 10 } });
    if (!(await input.isChecked().catch(() => true))) await input.evaluate(e => e.click());
  }
  async function checkbox(page, label, want = true, scope) {
    const c = (scope || page).locator('material-checkbox:visible').filter({ hasText: re(label) }).first();
    await c.waitFor({ timeout: 20000 }).catch(() => { throw new Error('checkbox not found: ' + label); });
    const input = c.locator('input[type=checkbox]');
    if ((await input.isChecked()) !== want) await c.click({ position: { x: 10, y: 10 } });
    if ((await input.isChecked()) !== want) await input.evaluate(e => e.click());
    if ((await input.isChecked()) !== want) throw new Error('could not set checkbox: ' + label);
  }
  async function fill(page, aria, value) {
    const i = page.locator(`input[aria-label="${aria}"]:visible, textarea[aria-label="${aria}"]:visible`).first();
    await i.waitFor({ timeout: 20000 }).catch(() => { throw new Error('field not found: ' + aria); });
    await i.fill(value); await i.press('Tab').catch(() => {});
  }
  const button = (page, text) => page.locator('button:visible, [role="button"]:visible, material-button:visible').filter({ hasText: re(text instanceof RegExp ? text : text + '\\s*$') });
  async function click(page, text) {
    const b = button(page, text).last();
    await b.waitFor({ timeout: 20000 }).catch(() => { throw new Error('button not found: ' + text); });
    await b.click(); await page.waitForTimeout(1500);
  }
  // tick boxes from the "checkboxes" map; refuse unlisted certification boxes
  const BOXES = { map: {} };
  const CERT = /\b(I|we) (certify|agree|confirm|acknowledge|declare|understand)\b/i;
  const boxRe = k => /^\/.*\/[a-z]*$/.test(k) ? new RegExp(k.slice(1, k.lastIndexOf('/')), k.slice(k.lastIndexOf('/') + 1) || 'i') : re(k);
  async function visibleBoxes(page) {
    return page.evaluate(() => [...document.querySelectorAll('material-checkbox')].filter(e => e.offsetParent && e.getBoundingClientRect().height > 0).map(e => ({
      text: (e.innerText || e.getAttribute('aria-label') || e.querySelector('input')?.getAttribute('aria-label') || '').replace(/\s+/g, ' ').replace(/\b(check_box_outline_blank|check_box|check)\b/g, '').trim(),
      on: !!e.querySelector('input[type=checkbox]')?.checked, disabled: !!e.querySelector('input[type=checkbox]')?.disabled })));
  }
  async function applyBoxes(page) {
    const boxes = await visibleBoxes(page);
    for (const [k, want] of Object.entries(BOXES.map)) {
      if (!boxes.some(b => boxRe(k).test(b.text))) continue;   // not on this page
      await checkbox(page, boxRe(k), want === true);
      log(`    ${want ? '☑' : '☐'} ${k}`);
    }
    const left = (await visibleBoxes(page)).filter(b => !b.on && !b.disabled && CERT.test(b.text) && !Object.keys(BOXES.map).some(k => boxRe(k).test(b.text)));
    if (left.length) throw new Error('unconfirmed certification on this page, add it to "checkboxes" only if the developer confirms: ' + left.map(b => JSON.stringify(b.text.slice(0, 160))).join(' ; '));
  }
  async function save(page, name) {
    await applyBoxes(page);
    if (DRY) { const f = path.join(CONF_DIR, `app-content-${name}.png`); await page.screenshot({ path: f, fullPage: true }); log(`    (dry run) not saved, preview ${f}`); return; }
    const b = button(page, /^\s*Save\s*$/).last();
    await b.waitFor({ timeout: 20000 });
    if (await b.getAttribute('aria-disabled') === 'true' || await b.isDisabled().catch(() => false)) { log('    already saved (nothing changed)'); return; }
    await b.evaluate(e => e.setAttribute('data-gpc-clicked', '1'));
    await b.click();
    // a confirmation dialog appears on some forms: an enabled button other than the one just clicked
    const dlg = page.locator('[role="dialog"]:visible').locator('button:not([disabled]):not([data-gpc-clicked]), [role="button"]:not([aria-disabled="true"]):not([data-gpc-clicked])').filter({ hasText: /^\s*(Save|Confirm|OK|Submit)\s*$/ });
    if (await dlg.first().waitFor({ timeout: 4000 }).then(() => true).catch(() => false)) await dlg.first().click({ timeout: 10000 }).catch(() => {});
    const ok = await page.waitForFunction(() => {
      const t = document.body.innerText;
      const btn = [...document.querySelectorAll('button,[role=button],material-button')].find(e => e.offsetParent && /^\s*Save\s*$/.test(e.innerText));
      return /Change(s)? saved|Saved/i.test(t) || !btn || btn.getAttribute('aria-disabled') === 'true' || btn.disabled;
    }, null, { timeout: 30000 }).then(() => true).catch(() => false);
    const err = (await page.evaluate(() => [...document.querySelectorAll('[role=alert], .error-text, .error')].map(e => e.innerText.trim()).filter(Boolean).join(' | '))).slice(0, 300);
    if (!ok || err) { const f = path.join(CONF_DIR, `error-app-content-${name}.png`); await page.screenshot({ path: f, fullPage: true }); throw new Error(`save failed${err ? ': ' + err : ''} (screenshot ${f})`); }
    log('    ✓ saved');
  }
  async function open(page, base, slug) {
    await goto(page, `${base}/app-content/${slug}`);
    await page.waitForFunction(() => /Save|Next|Start questionnaire|Discard/.test(document.body.innerText) && !/Loading Google Play Console/.test(document.querySelector('main')?.innerText || ''), null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2500);
  }
  // multi-step forms (Financial features, Health): tick "none", then Next until Save
  async function noneWizard(page, base, slug, noneLabel, name, features) {
    await open(page, base, slug);
    if (Array.isArray(features) && features.length) {
      const offered = (await visibleBoxes(page)).map(b => b.text);
      await checkbox(page, noneLabel, false).catch(() => {});
      for (const f of features) {
        if (!offered.some(t => boxRe(f).test(t))) throw new Error(`"${f}" not offered; options: ${offered.join(' / ')}`);
        await checkbox(page, boxRe(f), true);
      }
    } else await checkbox(page, noneLabel, true);
    for (let i = 0; i < 4; i++) {
      if (await button(page, /^\s*Save\s*$/).count()) break;
      if (!(await button(page, /^\s*Next\s*$/).count())) break;
      await applyBoxes(page);
      await click(page, /^\s*Next\s*$/);
    }
    await save(page, name);
  }

  const SECTIONS = {
    async privacyPolicy(page, base, v) { await open(page, base, 'privacy-policy'); await fill(page, 'Privacy policy URL', v); await save(page, 'privacy-policy'); },
    async ads(page, base, v) { await open(page, base, 'ads-declaration'); await radio(page, v ? 'Yes, my app contains ads' : 'No, my app does not contain ads'); await save(page, 'ads'); },
    async signIn(page, base, v) {
      await open(page, base, 'testing-credentials');
      if (v) throw new Error('signIn with restricted access is not automated yet; set it to false or fill it in the Console');
      await radio(page, /^\s*No\b/); await save(page, 'sign-in');
    },
    async government(page, base, v) { if (v) throw new Error('government apps need proof documents: fill this one in the Console'); await open(page, base, 'government-apps'); await radio(page, /^\s*No\s*$/); await save(page, 'government'); },
    async financial(page, base, v) { if (v && !Array.isArray(v)) throw new Error('financial: false (none) or a list of feature labels'); await noneWizard(page, base, 'finance', "My app doesn't provide any financial features", 'financial', v); },
    async health(page, base, v) { if (v && !Array.isArray(v)) throw new Error('health: false (none) or a list of feature labels'); await noneWizard(page, base, 'health', 'My app does not have any health features', 'health', v); },
    async trader(page, base, v, all) {
      await open(page, base, 'trader-status');
      await radio(page, v ? 'Yes, my trader status applies' : 'No, my trader status does not apply');
      if (all.tos) await fill(page, 'Terms of Service', all.tos);
      await save(page, 'trader');
    },
    async adId(page, base, v) {
      await open(page, base, 'ad-id-declaration');
      if (!v) { await radio(page, /^\s*No\s*$/); return save(page, 'ad-id'); }
      await radio(page, /^\s*Yes\s*$/);
      await page.waitForTimeout(1000);
      const boxes = clean(await page.evaluate(() => [...document.querySelectorAll('material-checkbox')].filter(e => e.offsetParent).map(e => e.innerText).join('\n')));
      for (const p of v) {
        if (!boxes.some(b => re(p).test(b))) throw new Error(`advertising ID purpose "${p}" not offered; options: ${boxes.join(' / ')}`);
        await checkbox(page, p, true);
      }
      await save(page, 'ad-id');
    },
    async foregroundService(page, base, v) {
      await open(page, base, 'foreground-services');
      if (!/Foreground service permissions/.test(await page.evaluate(() => document.body.innerText))) throw new Error('no Foreground service declaration for this app (upload an AAB first)');
      const boxes = clean(await page.evaluate(() => [...document.querySelectorAll('material-checkbox')].filter(e => e.offsetParent).map(e => e.innerText).join('\n')));
      for (const t of v.tasks || ['Other']) {
        if (!boxes.some(b => re(t).test(b))) throw new Error(`foreground service task "${t}" not offered; options: ${boxes.join(' / ')}`);
        await checkbox(page, t, true);
      }
      await page.waitForTimeout(800);
      if (v.description && await page.locator('textarea[aria-label="Describe permission use"]:visible').count()) await fill(page, 'Describe permission use', v.description);
      if (!v.video) throw new Error('foregroundService.video is required by Play (a link to a video showing the feature)');
      await fill(page, 'Video link', v.video);
      await save(page, 'foreground-service');
    },
    async allFilesAccess(page, base, v) {
      await open(page, base, 'scoped-storage-permissions');
      if (!/All files access/.test(await page.evaluate(() => document.body.innerText))) throw new Error('no All files access declaration for this app (upload an AAB first)');
      if (!v.feature || !v.reason) throw new Error('allFilesAccess needs "feature" and "reason" (each at most 500 characters)');
      if (v.feature.length > 500 || v.reason.length > 500) throw new Error('allFilesAccess feature/reason longer than 500 characters');
      const areas = page.locator('textarea:visible');
      if ((await areas.count()) < 2) throw new Error('All files access form: expected 2 text fields, found ' + await areas.count());
      await areas.nth(0).fill(v.feature);
      for (const u of v.usage || ['Core functionality']) await checkbox(page, u, true);
      await areas.nth(1).fill(v.reason);
      if (v.video) await page.locator('input[type=url]:visible').first().fill(v.video);
      await save(page, 'all-files-access');
    },
  };
  SECTIONS.targetAudience = async (page, base, v) => require('./appcontent-forms').targetAudience(page, base, v, { open, radio, checkbox, click, save, button, log, DRY, applyBoxes });
  SECTIONS.contentRating = async (page, base, v) => require('./appcontent-forms').contentRating(page, base, v, { applyBoxes, open, radio, checkbox, click, save, fill, button, log, DRY, CONF_DIR, h });
  SECTIONS.storeSettings = async (page, base, v) => require('./appcontent-forms').storeSettings(page, base, v, { goto, radio, checkbox, click, save, fill, button, log, DRY, CONF_DIR, h, pkg: CUR.pkg });

  // order matters: target audience needs ads + sign-in first
  const ORDER = ['privacyPolicy', 'ads', 'signIn', 'adId', 'government', 'financial', 'health', 'trader', 'targetAudience', 'contentRating', 'storeSettings', 'foregroundService', 'allFilesAccess'];

  async function status(page, base) {
    await goto(page, `${base}/app-content/overview`);
    await page.waitForFunction(() => /declarations? need attention|Actioned/.test(document.body.innerText), null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(2000);
    const need = clean(await page.evaluate(() => (document.querySelector('main') || document.body).innerText));
    const names = need.filter((l, i) => /^(Start declaration|Start|Manage|Edit)$/.test(need[i + 1] || '') === false && /^(Privacy policy|Ads|Sign-in details|Content ratings?|Target audience and content|Data safety|Advertising ID|Government apps|Financial features|Health apps?|App-level trader status and Terms of Service|Foreground service permissions|All files access permission|News apps|COVID-19.*|Photo and video permissions|Exact alarm.*|Full-screen intent.*)$/.test(l));
    const pending = [...new Set(names)];
    const m = need.find(l => /declarations? need attention/.test(l));
    return { summary: m || 'no declarations need attention', pending };
  }

  async function dataSafety(pkg, v, page, base) {
    const csvDir = path.join(__dirname, 'data-safety'); fs.mkdirSync(csvDir, { recursive: true });
    let file = v.file;
    if (!file) {
      const src = path.join(csvDir, `${pkg}.csv`);
      await h.dataSafetyExport(page, base, src);
      file = path.join(csvDir, `${pkg}.${v.preset}.csv`);
      h.applyPreset(src, v.preset, file);
    }
    if (DRY) { log(`    (dry run) would upload ${file}`); return; }
    const { spawnSync } = require('child_process');
    const r = spawnSync('gpc', ['-a', pkg, 'data-safety', 'update', '--file', file], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error('gpc data-safety update failed: ' + (r.stderr || r.stdout).split('\n').filter(l => /Error/.test(l)).join(' '));
    log('    ✓ uploaded ' + path.basename(file));
  }

  // --scan: every tick box and choice per App content page, with the config key that sets it
  const SCAN = [
    ['privacy-policy', 'privacyPolicy'], ['ads-declaration', 'ads'], ['testing-credentials', 'signIn'], ['ad-id-declaration', 'adId'],
    ['government-apps', 'government'], ['finance', 'financial'], ['health', 'health'], ['trader-status', 'trader / tos'],
    ['target-audience-content', 'targetAudience'], ['content-rating-overview', 'contentRating'], ['foreground-services', 'foregroundService'],
    ['scoped-storage-permissions', 'allFilesAccess'], ['news-apps', 'checkboxes'], ['covid-19-contact-tracing-and-status-apps', 'checkboxes'],
  ];
  const COVERED = [
    [/financial features|health features/i, 'financial/health: false'], [/^(Advertising or marketing|Analytics|Fraud prevention|Account management|App functionality|Personalisation|Developer communications)/i, 'adId: [..]'],
    [/I certify that this app \(including/i, 'targetAudience.certifyChildrenLaws'], [/certify that all ads in my app are from Google Play certified/i, 'targetAudience.certifyFamilyAds'],
    [/^(Aged \d+ and under|\d+(\s*[-–]\s*\d+| and (over|under)))/i, 'targetAudience.ages'], [/IARC/i, 'contentRating.acceptIarcTerms'], [/Core functionality|functionality/i, 'allFilesAccess.usage / foregroundService.tasks'],
  ];
  async function scan(page, base, decl) {
    const map = decl ? Object.keys(decl.checkboxes || {}) : [];
    await goto(page, `${base}/store-settings`); await page.waitForTimeout(6000);
    const sb = await visibleBoxes(page);
    log('  store-settings  → storeSettings');
    for (const b of sb.filter(b => b.text)) log(`    ${b.on ? '☑' : '☐'} ${b.text.slice(0, 110)}   [${/outside|marketing/i.test(b.text) ? 'storeSettings.externalMarketing' : 'checkboxes'}]`);
    for (const [slug, key] of SCAN) {
      await open(page, base, slug).catch(() => {});
      if (/Page not found|isn't available|You don't have permission/i.test(await page.evaluate(() => document.body.innerText))) { log(`  ${slug}: (not shown for this app)`); continue; }
      const boxes = await visibleBoxes(page);
      const radios = await page.evaluate(() => [...document.querySelectorAll('material-radio')].filter(e => e.offsetParent).map(e => e.innerText.replace(/\s+/g, ' ').trim()));
      log(`  ${slug}  → ${key}`);
      const feat = slug === 'finance' ? 'financial: [..]' : slug === 'health' ? 'health: [..]' : null;
      const hidden = boxes.filter(b => !b.text).length;
      if (hidden) log(`    (${hidden} unlabelled sub-option(s), shown only after a choice above)`);
      for (const b of boxes.filter(b => b.text)) {
        const cov = feat && !/financial features|health features/i.test(b.text) ? [null, feat] : COVERED.find(([r]) => r.test(b.text)); const inMap = map.find(k => boxRe(k).test(b.text));
        log(`    ${b.on ? '☑' : '☐'} ${b.text.slice(0, 110)}${inMap ? '   [checkboxes]' : cov ? '   [' + cov[1] + ']' : CERT.test(b.text) ? '   [NOT COVERED: add to "checkboxes"]' : '   [checkboxes]'}`);
      }
      if (radios.length) log(`    choices: ${radios.map(r => r.slice(0, 60)).join(' | ')}`);
    }
  }

  const CUR = {};
  return async function appContent(pkg, opts) {
    CUR.pkg = pkg;
    const { page, base } = opts;
    if (opts.status) {
      const s = await status(page, base);
      log(`■ ${pkg} app content: ${s.summary}`); s.pending.forEach(p => log('  - ' + p));
      return s;
    }
    if (opts.scan) { log(`■ ${pkg} app content scan`); await scan(page, base, opts.file ? JSON.parse(fs.readFileSync(opts.file, 'utf8')) : null); return {}; }
    if (!opts.file) die('usage: app-content <pkg> --file declarations.json [--only a,b] [--dry-run] | --status');
    const decl = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
    BOXES.map = Object.fromEntries(Object.entries(decl.checkboxes || {}).filter(([k]) => !k.startsWith('$')));
    const only = opts.only ? opts.only.split(',') : null;
    const keys = [...ORDER, 'dataSafety'].filter(k => k in decl && (!only || only.includes(k)));
    const unknown = Object.keys(decl).filter(k => ![...ORDER, 'dataSafety', 'tos', 'checkboxes', '$comment'].includes(k) && !k.startsWith('$'));
    if (unknown.length) die('unknown keys in ' + opts.file + ': ' + unknown.join(', '));
    log(`■ ${pkg} app content${DRY ? ' (dry run)' : ''}: ${keys.join(', ')}`);
    const failed = [];
    for (const k of keys) {
      log(`  ${k}`);
      try {
        if (k === 'dataSafety') await dataSafety(pkg, decl[k], page, base);
        else await SECTIONS[k](page, base, decl[k], decl);
      } catch (e) { failed.push(k); log(`    ✗ ${e.message.split("\n")[0]}`); const shot = require("path").join(process.env.HOME, ".config/gpc-cli", `error-content-${k}.png`); await page.screenshot({ path: shot, fullPage: true }).catch(() => {}); log(`    screenshot: ${shot}`); }
    }
    if (!DRY) { const s = await status(page, base); log(`  → ${s.summary}${s.pending.length ? ': ' + s.pending.join(', ') : ''}`); }
    return { failed };
  };
};
