// Multi-step App content forms: target audience, content rating questionnaire (IARC), store settings.
'use strict';
const path = require('path');
const clean = t => t.split('\n').map(s => s.trim()).filter(l => l && !/^[a-z]+(_[a-z]+)*$/.test(l));
const AGES = ['Aged 5 and under', '6-8', '9-12', '13-15', '16-17', '18 and over'];
const norm = s => s.replace(/[–—]/g, '-').trim();

module.exports = {
  // {"ages": ["13-15","16-17","18 and over"], "appealsToChildren": false}
  async targetAudience(page, base, v, u) {
    const want = (v.ages || []).map(norm);
    const bad = want.filter(a => !AGES.includes(a)); if (bad.length) throw new Error('unknown age group ' + bad.join(', ') + '; use ' + AGES.join(' | '));
    await u.open(page, base, 'target-audience-content');
    for (const a of AGES) {
      const c = page.locator('material-checkbox:visible').filter({ hasText: new RegExp('^\\s*' + a.replace(/-/g, '[-–]') + '\\s*$') }).first();
      if (!(await c.count())) continue;
      const input = c.locator('input'); const on = await input.isChecked(); const should = want.includes(a);
      if (on !== should) {
        if (await input.isDisabled()) { if (should) throw new Error(`age group ${a} cannot be selected (content rating too high)`); continue; }
        await c.click({ position: { x: 10, y: 10 } });
      }
    }
    // later steps (App details, Ads, Store presence) only appear for some age groups
    // children under 13: Play shows a Families-policy notice (modal OK) and asks the developer to certify
    // compliance with children's privacy laws; that legal certification is only ticked when the
    // declarations file says so ("certifyChildrenLaws": true, set by the developer).
    const modalOk = async () => {
      const m = page.locator('.acx-overlay-container .pane.modal.visible');
      if (!(await m.count())) return;
      const ok = m.first().getByRole('button', { name: /^\s*OK\s*$/ });
      if (await ok.count()) { await ok.first().click(); await page.waitForTimeout(2000); }
    };
    for (let i = 0; i < 6; i++) {
      await modalOk();
      const cert = page.locator('material-checkbox:visible').filter({ hasText: /I certify that this app/i });
      if (await cert.count() && !(await cert.first().locator('input').isChecked())) {
        if (v.certifyChildrenLaws !== true) throw new Error('Play asks to certify that the app complies with children\'s privacy laws (COPPA, GDPR); set "certifyChildrenLaws": true in the declarations file only if the developer confirms this');
        await cert.first().click({ position: { x: 10, y: 10 } }); await page.waitForTimeout(800);
      }
      // Ads step (children): certify all ads come from Google Play certified ad networks (e.g. AdMob) and suit children
      const adsCert = page.locator('material-checkbox:visible').filter({ hasText: /certify that all ads in my app are from Google Play certified/i });
      if (await adsCert.count() && !(await adsCert.first().locator('input').isChecked())) {
        if (v.certifyFamilyAds !== true) throw new Error('Play asks to certify that all ads come from Google Play certified ad networks and suit children; set "certifyFamilyAds": true only if the developer confirms this');
        await adsCert.first().click({ position: { x: 10, y: 10 } }); await page.waitForTimeout(800);
      }
      // Store presence (children): Expert Approved programme, opt-in
      if (typeof v.expertApproved === 'boolean') {
        const ea = page.locator('material-radio:visible').filter({ hasText: v.expertApproved ? /^\s*Include my app in the Expert Approved/ : /^\s*Do not include my app in the Expert Approved/ });
        if (await ea.count() && !(await ea.first().locator('input').isChecked())) await ea.first().click({ position: { x: 10, y: 10 } });
      }
      // optional answers for extra questions: {"<question text regex>": "Yes|No|<option text>"}
      const all = page.locator('material-radio-group:visible');
      for (let g = 0; g < await all.count(); g++) {
        const grp = all.nth(g); if (await grp.locator('input:checked').count()) continue;
        const text = await grp.evaluate(e => e.parentElement.parentElement.innerText);
        const hit = Object.entries(v.answers || {}).find(([rx]) => new RegExp(rx, 'i').test(text));
        if (hit) await grp.locator('material-radio').filter({ hasText: new RegExp('^\\s*' + hit[1]) }).first().click({ position: { x: 10, y: 10 } });
      }
      const groups = page.locator('material-radio-group:visible');
      for (let g = 0; g < await groups.count(); g++) {
        const grp = groups.nth(g); const text = await grp.evaluate(e => e.parentElement.parentElement.innerText);
        if (await grp.locator('input:checked').count()) continue;
        if (/appeal|children|child/i.test(text)) { await grp.locator('material-radio').filter({ hasText: v.appealsToChildren ? /^\s*Yes/ : /^\s*No/ }).first().click({ position: { x: 10, y: 10 } }); continue; }
        throw new Error('unanswered question in target audience: ' + clean(text).slice(0, 2).join(' / '));
      }
      if (await u.button(page, /^\s*Save\s*$/).count()) break;
      if (!(await u.button(page, /^\s*Next\s*$/).count())) break;
      await u.applyBoxes(page);
      await u.button(page, /^\s*Next\s*$/).last().click({ timeout: 8000 }).catch(async () => { await modalOk(); await u.click(page, /^\s*Next\s*$/); });
      await page.waitForTimeout(2000);
    }
    const summary = clean(await page.evaluate(() => (document.querySelector('main') || document.body).innerText)).find(l => /target age group for your app is/i.test(l));
    if (summary) u.log('    ' + summary);
    await u.save(page, 'target-audience');
  },

  // {"email": "auto", "category": "All other app types", "acceptIarcTerms": true, "default": "No", "answers": {"regex": "Yes"}, "redo": false}
  async contentRating(page, base, v, u) {
    if (!v.acceptIarcTerms) throw new Error('content rating needs "acceptIarcTerms": true (agreeing to the IARC Terms of Use)');
    await u.open(page, base, 'content-rating-overview');
    const done = clean(await page.evaluate(() => (document.querySelector('main') || document.body).innerText));
    const start = u.button(page, /^\s*(Start questionnaire|Edit|Start new questionnaire)\s*$/);
    // a completed rating shows "Start new questionnaire" (its "Edit" only edits the e-mail): keep it unless "redo": true
    if (done.some(l => l === 'Completed') && done.some(l => /^IARC status$/.test(l)) && !v.redo) { u.log('    already rated (IARC status Completed; set "redo": true to answer again)'); return; }
    const newQ = u.button(page, /^\s*(Start new questionnaire|Start questionnaire)\s*$/);
    // an unfinished questionnaire ("In progress") leaves "Start new questionnaire" disabled: resume it with "Edit"
    const editB = u.button(page, /^\s*Edit\s*$/);
    if (await newQ.count() && await newQ.first().isEnabled()) await newQ.first().click(); else if (await editB.count()) await editB.first().click(); else if (await start.count()) await start.first().click();
    else throw new Error('no questionnaire button: ' + done.slice(0, 4).join(' / '));
    await page.waitForTimeout(6000);
    // step 1: category
    const email = page.locator('input[type=email]:visible');
    if (await email.count()) {
      const addr = !v.email || v.email === 'auto' ? await u.h.accountEmail(page) : v.email;
      await email.fill(addr);
      await u.radio(page, new RegExp('^\\s*' + (v.category || 'All other app types')));
      await u.checkbox(page, /IARC/, true);
      await u.applyBoxes(page); await u.click(page, /^\s*Next\s*$/); await page.waitForTimeout(3000);
    }
    // step 2: questionnaire. Questions appear as earlier ones are answered.
    const answers = Object.entries(v.answers || {}).map(([k, a]) => [new RegExp(k, 'i'), a]);
    const asked = [];
    for (let it = 0; it < 80; it++) {
      const q = await page.evaluate(() => {
        for (const g of [...document.querySelectorAll('material-radio-group')].filter(g => g.offsetParent)) {
          if ([...g.querySelectorAll('input')].some(i => i.checked)) continue;
          let c = g, txt = '';
          for (let k = 0; k < 4 && c; k++) { c = c.parentElement; txt = c.innerText.replace(g.innerText, '').trim(); if (txt.length > 15) break; }
          document.querySelectorAll('[data-gq]').forEach(e => e.removeAttribute('data-gq')); g.setAttribute('data-gq', '1');
          return txt.split('\n').map(s => s.trim()).filter(l => l && !/^(Learn more|Yes|No)$/.test(l)).slice(-1)[0] || txt;
        }
        return null;
      });
      if (!q) break;
      const hit = answers.find(([r]) => r.test(q));
      const ans = hit ? hit[1] : v.default;
      if (!ans) throw new Error('no answer configured for: ' + q);
      asked.push(`${ans.padEnd(3)} ${q.replace(/ Learn more$/, '').slice(0, 110)}`);
      const r = page.locator('material-radio-group[data-gq="1"] material-radio').filter({ hasText: new RegExp('^\\s*' + ans + '\\b', 'i') }).first();
      if (!(await r.count())) throw new Error(`answer "${ans}" not offered for: ${q}`);
      await r.click({ position: { x: 10, y: 10 } }); await page.waitForTimeout(600);
    }
    asked.forEach(a => u.log('    ' + a));
    if (u.DRY) { const f = path.join(u.CONF_DIR, 'app-content-content-rating.png'); await page.screenshot({ path: f, fullPage: true }); u.log(`    (dry run) answers not saved, preview ${f}`); return; }
    // the questionnaire is saved first; "Next" (to the summary) is disabled until then
    await u.click(page, /^\s*Save\s*$/);
    await page.waitForFunction(() => { const b = [...document.querySelectorAll('button')].find(e => e.offsetParent && e.innerText.trim() === 'Next'); return b && !b.disabled; }, null, { timeout: 30000 })
      .catch(() => { throw new Error('questionnaire was not saved (Next stayed disabled)'); });
    await u.click(page, /^\s*Next\s*$/); await page.waitForTimeout(4000);
    const sum = clean(await page.evaluate(() => (document.querySelector('main') || document.body).innerText));
    const i = sum.findIndex(l => /^Summary$/.test(l));
    const rating = sum.filter(l => /^(PEGI|ESRB|USK|ClassInd|IARC|Generic|Everyone|Teen|Rated|3\+|7\+|12\+|16\+|18\+|L$|All ages)/.test(l)).slice(0, 8);
    if (rating.length) u.log('    ratings: ' + rating.join(', '));
    else if (i >= 0) u.log('    ' + sum.slice(i, i + 6).join(' / '));
    await u.save(page, 'content-rating');
  },

  // {"category": "Personalisation", "email": "auto", "website": "...", "phone": "..."}
  // {"category": "Personalisation", "type": "App", "email": "auto", "website": "...", "phone": "..."}
  // category/type through the Console (not in the API); contact details through the Publishing API (gpc apps update)
  async storeSettings(page, base, v, u) {
    const pkg = u.pkg;
    if (v.category) {
      await u.goto(page, `${base}/store-settings`);
      await page.waitForFunction(() => /App category/.test(document.body.innerText) && /Category/.test(document.body.innerText), null, { timeout: 60000 });
      // the value is filled in after the labels; wait until it is no longer empty
      await page.waitForFunction(() => { const t = document.body.innerText.split('\n').map(s => s.trim()).filter(Boolean); return t[t.indexOf('Category') + 1] && t[t.indexOf('Category') + 1] !== 'Edit'; }, null, { timeout: 20000 }).catch(() => {});
      await page.waitForTimeout(3000);
      const current = clean(await page.evaluate(() => (document.querySelector('main') || document.body).innerText));
      const now = current[current.indexOf('Category') + 1];
      if (now === v.category) u.log(`    category already ${now}`);
      else {
        await u.button(page, /^\s*Edit\s*$/).first().click(); await page.waitForTimeout(2500);
        const dds = page.locator('material-dropdown-select:visible');
        if (v.type) {
          await dds.nth(0).click(); await page.waitForTimeout(800);
          await page.locator('[role="option"]:visible').filter({ hasText: new RegExp('^\\s*' + v.type + '\\s*$') }).first().click(); await page.waitForTimeout(800);
        }
        await dds.nth(1).click(); await page.waitForTimeout(1200);
        const opts = (await page.locator('[role="option"]:visible').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim());
        const idx = opts.findIndex(o => o.toLowerCase() === v.category.toLowerCase());
        if (idx < 0) throw new Error(`category "${v.category}" not offered; options: ${opts.join(', ')}`);
        await page.locator('[role="option"]:visible').nth(idx).click(); await page.waitForTimeout(800);
        u.log(`    category ${now} -> ${opts[idx]}`);
        await u.save(page, 'store-settings');
      }
    }
    if (typeof v.externalMarketing === 'boolean') {
      await u.goto(page, `${base}/store-settings`);
      await page.waitForFunction(() => /Advertise my app outside Google Play/.test(document.body.innerText), null, { timeout: 60000 });
      await page.waitForTimeout(2500);
      const box = () => page.locator('material-checkbox:visible').filter({ hasText: /Advertise my app outside Google Play/ }).first();
      const on = await box().locator('input').isChecked();
      if (on === v.externalMarketing) u.log(`    external marketing already ${on ? 'on' : 'off'}`);
      else {
        if (await box().locator('input').isDisabled()) {
          // read-only until the section's Edit button is pressed
          const sec = page.locator('section, console-block-1-column, .section').filter({ hasText: /External marketing/ }).last();
          await sec.locator('button, [role=button]').filter({ hasText: /^\s*Edit\s*$/ }).first().click(); await page.waitForTimeout(1500);
        }
        await u.checkbox(page, /Advertise my app outside Google Play/, v.externalMarketing);
        u.log(`    external marketing -> ${v.externalMarketing ? 'on' : 'off'}`);
        await u.save(page, 'external-marketing');
      }
    }
    const d = {};
    if (v.email) d.email = v.email === 'auto' ? await u.h.accountEmail(page) : v.email;
    if (v.website) d.website = v.website;
    if (v.phone) d.phone = v.phone;
    if (Object.keys(d).length) {
      if (!u.DRY) { try { await require('./playapi').shared().details(pkg, d); } catch (e) { throw new Error('contact details update failed: ' + e.message); } }
      u.log(`    ✓ contact details ${Object.values(d).join(', ')}${u.DRY ? ' (dry run)' : ''}`);
    }
  },
};
