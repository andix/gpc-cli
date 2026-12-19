// Google Play Developer API client with no dependencies (Node 20+: fetch + crypto). Replaces the old `gpc` CLI.
// Auth: service account JSON given by GPC_SERVICE_ACCOUNT, "serviceAccount" in ~/.config/gpc-cli/config.json or GOOGLE_APPLICATION_CREDENTIALS.
// The key file is only read to sign the token request; nothing from it is ever printed or logged.
'use strict';
const fs = require('fs');
const crypto = require('crypto');

const API = 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications';
const UP = 'https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications';
const sleep = ms => new Promise(r => setTimeout(r, ms));

let singleton = null;
const make = function ({ conf, die }) {
  let tok = null, exp = 0;
  const keyPath = () => process.env.GPC_SERVICE_ACCOUNT || conf.serviceAccount || process.env.GOOGLE_APPLICATION_CREDENTIALS;

  async function token() {
    if (tok && Date.now() < exp - 60000) return tok;
    const p = keyPath();
    if (!p) die('no Play service account: set GPC_SERVICE_ACCOUNT=/path/key.json (or "serviceAccount" in ~/.config/gpc-cli/config.json)');
    if (!fs.existsSync(p)) die('service account file not found: ' + p);
    const k = JSON.parse(fs.readFileSync(p, 'utf8'));
    const now = Math.floor(Date.now() / 1000), b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
    const aud = k.token_uri || 'https://oauth2.googleapis.com/token';
    const unsigned = b64({ alg: 'RS256', typ: 'JWT' }) + '.' + b64({ iss: k.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher', aud, iat: now, exp: now + 3600 });
    const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), k.private_key).toString('base64url');
    const r = await fetch(aud, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: unsigned + '.' + sig }) });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.access_token) throw new Error('Google sign-in with the service account failed: ' + (d.error_description || d.error || r.status));
    tok = d.access_token; exp = Date.now() + (d.expires_in || 3600) * 1000; return tok;
  }

  // big uploads: fetch() (undici) gives up after 5 minutes, which a slow uplink exceeds; plain https has no such limit
  function bigPost(method, url, headers, body) {
    return new Promise((resolve, reject) => {
      const u = new URL(url);
      const r = require('https').request({ method, hostname: u.hostname, path: u.pathname + u.search, headers: { ...headers, 'content-length': body.length } }, res => {
        const chunks = []; res.on('data', c => chunks.push(c));
        res.on('end', () => { const t = Buffer.concat(chunks).toString(); resolve({ status: res.statusCode, ok: res.statusCode < 400, text: async () => t }); });
      });
      r.on('error', reject); r.setTimeout(0); r.end(body);
    });
  }

  // one request; retries network errors and 5xx (uploads included); API errors keep Google's message
  async function req(method, url, { json, body, type } = {}) {
    for (let a = 0; ; a++) {
      let res;
      try {
        const headers = { authorization: 'Bearer ' + await token() };
        if (json !== undefined) headers['content-type'] = 'application/json'; else if (type) headers['content-type'] = type;
        if (body && body.length > 4e6) res = await bigPost(method, url, headers, body);
        else res = await fetch(url, { method, headers, body: json !== undefined ? JSON.stringify(json) : body });
      } catch (e) { if (a < 3) { await sleep(3000 * (a + 1)); continue; } throw e; }
      if (res.status >= 500 && a < 3) { await sleep(3000 * (a + 1)); continue; }
      const text = await res.text(); let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { raw: text }; }
      if (!res.ok) { const e = new Error((data.error && data.error.message) || data.raw || 'HTTP ' + res.status); e.status = res.status; throw e; }
      return data;
    }
  }

  // run fn(editId) inside one edit; commit (default) or throw the edit away
  async function edit(pkg, fn, { commit = true, notSent = false, validate = false } = {}) {
    const e = await req('POST', `${API}/${pkg}/edits`, { json: {} });
    try {
      const r = await fn(e.id);
      if (validate) await req('POST', `${API}/${pkg}/edits/${e.id}:validate`);
      if (commit) await req('POST', `${API}/${pkg}/edits/${e.id}:commit${notSent ? '?changesNotSentForReview=true' : ''}`);
      else await req('DELETE', `${API}/${pkg}/edits/${e.id}`).catch(() => {});
      return r;
    } catch (err) { await req('DELETE', `${API}/${pkg}/edits/${e.id}`).catch(() => {}); throw err; }
  }

  const bundle = async (pkg, id, file) => (await req('POST', `${UP}/${pkg}/edits/${id}/bundles?uploadType=media`, { body: fs.readFileSync(file), type: 'application/octet-stream' })).versionCode;
  const mapping = (pkg, id, code, file) => req('POST', `${UP}/${pkg}/edits/${id}/apks/${code}/deobfuscationFiles/proguard?uploadType=media`, { body: fs.readFileSync(file), type: 'application/octet-stream' });
  // notes: { "en-US": "text", ... }
  function setTrack(pkg, id, track, { codes, status, notes, priority, fraction, name }) {
    const rel = { versionCodes: codes.map(String), status };
    if (name) rel.name = name;
    if (notes) rel.releaseNotes = Object.entries(notes).map(([language, text]) => ({ language, text }));
    if (priority != null && priority !== '') rel.inAppUpdatePriority = +priority;
    if (status === 'inProgress' && fraction) rel.userFraction = +fraction / 100;
    return req('PUT', `${API}/${pkg}/edits/${id}/tracks/${track}`, { json: { track, releases: [rel] } });
  }
  const tracks = pkg => edit(pkg, async id => (await req('GET', `${API}/${pkg}/edits/${id}/tracks`)).tracks || [], { commit: false });

  // contact details: { email, website, phone }
  function details(pkg, d, o) {
    const body = {}; if (d.email) body.contactEmail = d.email; if (d.website) body.contactWebsite = d.website; if (d.phone) body.contactPhone = d.phone;
    return edit(pkg, id => req('PATCH', `${API}/${pkg}/edits/${id}/details?updateMask=${Object.keys(body).join(',')}`, { json: body }), o);
  }
  const dataSafety = (pkg, csv) => req('POST', `${API}/${pkg}/dataSafety`, { json: { safetyLabels: csv } });

  // store listing text and graphics (inside an edit)
  const listings = (pkg, id) => req('GET', `${API}/${pkg}/edits/${id}/listings`).then(d => d.listings || []);
  const setListing = (pkg, id, lang, b) => req('PUT', `${API}/${pkg}/edits/${id}/listings/${lang}`, { json: b });
  const images = (pkg, id, lang, type) => req('GET', `${API}/${pkg}/edits/${id}/listings/${lang}/${type}`).then(d => d.images || []);
  const deleteImages = (pkg, id, lang, type) => req('DELETE', `${API}/${pkg}/edits/${id}/listings/${lang}/${type}`);
  const uploadImage = (pkg, id, lang, type, file) => req('POST', `${UP}/${pkg}/edits/${id}/listings/${lang}/${type}?uploadType=media`,
    { body: fs.readFileSync(file), type: /\.jpe?g$/i.test(file) ? 'image/jpeg' : 'image/png' });

  return { token, req, edit, bundle, mapping, setTrack, tracks, details, dataSafety, listings, setListing, images, deleteImages, uploadImage };
};

module.exports = make;
module.exports.init = o => (singleton = make(o));
module.exports.shared = () => { if (!singleton) throw new Error('Play API client not initialised'); return singleton; };
