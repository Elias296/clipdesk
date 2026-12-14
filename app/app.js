// ClipDesk Frontend – ohne Build-Schritt. Daten kommen direkt aus dem privaten GitHub-Repo.
import { createGitHub, createClipDesk, fullCaption, TIKTOK_UPLOAD_URL, LOCKED } from './core.js';
import { buildIcs } from './time.js';

const DATA_REPO = 'Elias296/clipdesk-daten';
const REDIRECT_URI = new URL('tiktok-callback.html', location.href).href;
const TIKTOK_SCOPES = 'user.info.basic,video.list,video.publish';
const $ = sel => document.querySelector(sel);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LANG = { de: 'Deutsch', en: 'Englisch' };
const STATUS = {
  offen: 'Nicht geplant',
  lokal_vorgemerkt: 'Vorgemerkt, nicht bestätigt',
  serverseitig_geplant: 'Bestätigt – GitHub postet zum Termin',
  beim_anbieter: 'An TikTok übergeben',
  veroeffentlicht: 'Veröffentlicht',
  fehlgeschlagen: 'Fehlgeschlagen',
};
const SCHEDULE_STATUS_TO_CLIP = { local: 'lokal_vorgemerkt', confirmed: 'serverseitig_geplant', publishing: 'beim_anbieter', submitted: 'beim_anbieter', published: 'veroeffentlicht', failed: 'fehlgeschlagen' };
const PRIVACY = { SELF_ONLY: 'Nur ich', MUTUAL_FOLLOW_FRIENDS: 'Freunde', FOLLOWER_OF_CREATOR: 'Follower', PUBLIC_TO_EVERYONE: 'Alle' };

let config, integrations, cd;
const filters = { collection: '', story: '', language: '', part: '', status: '' };
let calMonth = null; // {y, m}
let planView = 'kalender';

// Medien aus dem privaten Repo als Objekt-URL (im Speicher zwischengespeichert).
const mediaCache = new Map();
function mediaUrl(path, type) {
  if (!mediaCache.has(path)) {
    const p = cd.media(path).then(buf => URL.createObjectURL(new Blob([buf], { type })));
    p.catch(() => mediaCache.delete(path)); // Fehler nicht merken, beim nächsten Anzeigen neu laden
    mediaCache.set(path, p);
  }
  return mediaCache.get(path);
}
// Nacheinander laden: GitHub bremst viele gleichzeitige API-Anfragen aus.
async function loadThumbs() {
  for (const img of document.querySelectorAll('img[data-thumb]')) {
    try {
      img.src = await mediaUrl(img.dataset.thumb, 'image/jpeg');
    } catch (err) {
      console.error(`Vorschau ${img.dataset.thumb}:`, err.message);
    }
  }
}
async function download(path, name, type) {
  const a = Object.assign(document.createElement('a'), { href: await mediaUrl(path, type), download: name });
  a.click();
}
function downloadMp4(c) {
  toast('Video wird geladen…');
  return run(() => download(c.file_name, c.file_name.split('/').pop(), 'video/mp4'));
}

function toast(msg, isErr = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `toast${isErr ? ' err' : ''}`;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, isErr ? 7000 : 3000);
}

// Führt eine Aktion aus und zeigt Fehler sichtbar an.
async function run(fn, okMsg) {
  try {
    const r = await fn();
    if (okMsg) toast(okMsg);
    return r;
  } catch (err) {
    toast(err.message, true);
    throw err;
  }
}

const fmtDur = s => (s == null ? '–' : `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`);
const fmtNum = n => (n == null ? '–' : Number(n).toLocaleString('de-DE'));
const fmtDateTime = (iso, tz = config.defaultTimezone) => new Date(iso).toLocaleString('de-DE', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' });
const chip = status => `<span class="chip st-${status}">${esc(STATUS[status])}</span>`;

function renderBanners() {
  $('#banners').innerHTML = integrations.tiktok.connected ? ''
    : '<div class="banner">TikTok-Konto ist noch nicht verbunden. <a href="#einstellungen">Jetzt verbinden</a></div>';
  const mb = $('#modeBadge');
  mb.textContent = 'LIVE';
  mb.className = 'badge live';
}

// ---------- Videothek ----------
async function viewVideothek() {
  const all = (await cd.overview()).clips;
  const clips = all.filter(c => Object.entries(filters).every(([k, v]) => !v || String(c[k]) === v));
  const collections = [...new Set(all.map(c => c.collection))];
  const stories = [...new Set(all.map(c => c.story))];
  const parts = [...new Set(all.map(c => c.part))].sort((a, b) => a - b);
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur) === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  const noCapcut = all.filter(c => !c.capcut_url).length;

  let html = `<div class="toolbar glass">
    <select id="fColl" aria-label="Sammlung">${opt('', 'Alle Sammlungen', filters.collection)}${collections.map(s => opt(s, s, filters.collection)).join('')}</select>
    <select id="fStory" aria-label="Story">${opt('', 'Alle Storys', filters.story)}${stories.map(s => opt(s, s, filters.story)).join('')}</select>
    <select id="fLang" aria-label="Sprache">${opt('', 'Alle Sprachen', filters.language)}${opt('de', 'Deutsch', filters.language)}${opt('en', 'Englisch', filters.language)}</select>
    <select id="fPart" aria-label="Part">${opt('', 'Alle Parts', filters.part)}${parts.map(p => opt(p, `Part ${p}`, filters.part)).join('')}</select>
    <select id="fStatus" aria-label="Status">${opt('', 'Jeder Status', filters.status)}${Object.entries(STATUS).map(([k, v]) => opt(k, v, filters.status)).join('')}</select>
    <span class="spacer"></span>
    <button id="btnAdd" class="primary">+ Video hinzufügen</button>
  </div>`;
  if (all.length === 0) {
    html += `<div class="section glass"><p>Noch keine Videos. Füge Videos über <b>+ Video hinzufügen</b> hinzu.</p></div>`;
  }
  if (noCapcut) html += `<p class="warnline">⚠ ${noCapcut} Clip(s) ohne CapCut-Link.</p>`;
  if (all.length && clips.length === 0) html += '<p class="muted">Keine Clips für diese Filter.</p>';

  const byStory = new Map();
  for (const c of clips) {
    const k = `${c.collection}\u0000${c.story}`;
    if (!byStory.has(k)) byStory.set(k, { collection: c.collection, story: c.story, de: [], en: [] });
    byStory.get(k)[c.language].push(c);
  }
  for (const langs of byStory.values()) {
    const titles = [...new Set([...langs.de, ...langs.en].map(c => c.title))];
    html += `<h2>${esc(titles.join(' / '))}</h2><p class="muted">Sammlung ${esc(langs.collection)} · Story „${esc(langs.story)}“</p>`;
    for (const lang of ['de', 'en']) {
      if (!langs[lang].length) continue;
      html += `<h3>${LANG[lang]}</h3><div class="grid">${langs[lang].map(clipCard).join('')}</div>`;
    }
  }
  $('#view').innerHTML = html;

  const bind = (id, key) => $(id).addEventListener('change', e => { filters[key] = e.target.value; render(); });
  bind('#fColl', 'collection'); bind('#fStory', 'story'); bind('#fLang', 'language'); bind('#fPart', 'part'); bind('#fStatus', 'status');
  $('#btnAdd').addEventListener('click', () => openAddDialog(collections, stories));
  document.querySelectorAll('[data-open]').forEach(el => el.addEventListener('click', () => openClip(el.dataset.open)));
  document.querySelectorAll('[data-dl]').forEach(el => el.addEventListener('click', () => downloadMp4(clips.find(c => c.id === Number(el.dataset.dl)))));
  loadThumbs();
}

function clipCard(c) {
  const thumb = `<img data-thumb="${esc(c.thumb_file)}" alt="Vorschau ${esc(c.title)}"><span class="play">▶ Abspielen</span>`;
  return `<article class="card glass" data-clip="${c.id}">
    <div class="thumb" data-open="${c.id}">${thumb}<span class="part">Part ${c.part}</span><span class="dur">${fmtDur(c.duration_s)}</span></div>
    <div class="body">
      <div class="title">${esc(c.title)}</div>
      <div>${chip(c.status)}</div>
      <div class="actions">
        <button data-open="${c.id}">Details</button>
        <button data-dl="${c.id}">⬇ MP4</button>
        ${c.capcut_url ? `<a class="btn" href="${esc(c.capcut_url)}" target="_blank" rel="noopener">CapCut ↗</a>` : '<span class="chip st-lokal_vorgemerkt" title="CapCut-Link fehlt">kein CapCut-Link</span>'}
      </div>
    </div>
  </article>`;
}

function openModal(html) {
  $('#modalBody').innerHTML = html;
  const d = $('#modal');
  if (!d.open) d.showModal();
  d.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => d.close()));
}
$('#modal').addEventListener('close', () => { $('#modalBody').innerHTML = ''; render(); });

function openAddDialog(collections, stories) {
  openModal(`<div class="modal-head"><b>Video hinzufügen</b><button data-close>✕</button></div>
    <form id="addForm" class="section">
      <datalist id="collList">${collections.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <datalist id="storyList">${stories.map(c => `<option value="${esc(c)}">`).join('')}</datalist>
      <div class="row">
        <label>Sammlung<input name="collection" required list="collList" value="${esc(collections[0] ?? '')}"></label>
        <label>Story<input name="story" required list="storyList"></label>
        <label>Sprache<select name="language"><option value="de">Deutsch</option><option value="en">Englisch</option></select></label>
        <label>Part<input name="part" type="number" min="1" required style="width:90px"></label>
      </div>
      <div class="row"><label style="flex:1">Titel<input name="title" required></label></div>
      <div class="row"><label style="flex:1">CapCut-Projektlink<input name="capcut_url" type="url" placeholder="https://www.capcut.com/…"></label></div>
      <div class="row"><label>MP4-Datei (höchstens 100 MB)<input name="video" type="file" accept="video/mp4" required></label></div>
      <div class="row"><button class="primary" type="submit">Hochladen</button></div>
    </form>`);
  $('#addForm').addEventListener('submit', async e => {
    e.preventDefault();
    const btn = e.target.querySelector('button[type=submit]');
    btn.disabled = true; btn.textContent = 'Wird hochgeladen…';
    try {
      const form = Object.fromEntries(new FormData(e.target));
      const id = await run(async () => cd.addClip(form, await readVideo(form.video)), 'Video hinzugefügt');
      openClip(id);
    } finally { btn.disabled = false; btn.textContent = 'Hochladen'; }
  });
}

// Liest das Video im Browser: Bytes, Dauer und ein Vorschaubild (Bild nach 1 s).
async function readVideo(file) {
  const url = URL.createObjectURL(file);
  try {
    const v = Object.assign(document.createElement('video'), { src: url, muted: true, playsInline: true, preload: 'auto' });
    await new Promise((ok, fail) => { v.onloadeddata = ok; v.onerror = () => fail(new Error('Datei ist kein abspielbares Video')); });
    const durationS = v.duration;
    v.currentTime = Math.min(1, durationS / 2);
    await new Promise(ok => { v.onseeked = ok; });
    const canvas = Object.assign(document.createElement('canvas'), { width: 360, height: Math.round(360 * v.videoHeight / v.videoWidth) });
    canvas.getContext('2d').drawImage(v, 0, 0, canvas.width, canvas.height);
    const thumb = new Uint8Array(await (await new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8))).arrayBuffer());
    return { video: new Uint8Array(await file.arrayBuffer()), thumb, durationS };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// ---------- Clip-Detail ----------
async function openClip(id) {
  const c = await cd.clip(id);
  const s = c.schedule;
  const locked = s && LOCKED.includes(s.status);
  const tzOptions = config.timezones.map(z => `<option ${z === (s?.timezone ?? config.defaultTimezone) ? 'selected' : ''}>${esc(z)}</option>`).join('');
  const caption = fullCaption(c);
  const autoReady = integrations.tiktok.connected && integrations.tiktok.scopes.includes('video.publish');

  let scheduleInfo = '<p class="muted">Noch kein Termin.</p>';
  if (s) {
    scheduleInfo = `<p>${chip(SCHEDULE_STATUS_TO_CLIP[s.status])}</p>
      <p><b>${esc(s.local_date)} ${esc(s.local_time)}</b> (${esc(s.timezone)}) · ${s.mode === 'auto' ? 'Automatisch' : 'Manuell'}
      ${s.timezone !== config.defaultTimezone ? `<br><span class="muted">= ${fmtDateTime(s.scheduled_at)} ${esc(config.defaultTimezone)}</span>` : ''}</p>
      ${s.status === 'local' && s.mode === 'auto' ? '<p class="warnline">Nur vorgemerkt: Erst nach deiner Bestätigung postet GitHub den Clip zum Termin.</p>' : ''}
      ${s.status === 'confirmed' ? `<p class="muted">Bestätigt am ${fmtDateTime(s.confirmed_at)} · Sichtbarkeit: ${esc(PRIVACY[s.privacy_level] ?? s.privacy_level)}. GitHub prüft alle 30 Minuten, der Post geht also bis zu etwa 30 Minuten nach dem Termin raus. Dein Laptop muss dafür nicht an sein.</p>` : ''}
      ${s.status === 'confirmed' && Date.parse(s.scheduled_at) <= Date.now() ? '<div class="row"><button id="btnRunNow" class="primary">Jetzt an TikTok übergeben</button></div>' : ''}
      ${s.publish_id ? `<p class="muted">TikTok publish_id: ${esc(s.publish_id)} · Status: ${esc(s.provider_status)}</p>` : ''}
      ${s.error ? `<p class="warnline">${esc(s.error)}</p>` : ''}`;
  }

  const hist = c.metrics_history;
  const last = c.latest_metrics;
  openModal(`<div class="modal-head"><b>${esc(c.title)}</b><button data-close>✕</button></div>
  <div class="modal-grid">
    <div>
      <video id="player" controls playsinline></video>
      <div class="row"><button id="btnLoadVideo" class="primary">▶ Video laden (${(c.size_bytes / 1048576).toFixed(0)} MB)</button></div>
      <p class="muted">${esc(c.collection)} · ${esc(c.story)} · ${LANG[c.language]} · Part ${c.part} · ${fmtDur(c.duration_s)}</p>
      <div class="row">
        <button class="dl">⬇ MP4 herunterladen</button>
        ${c.capcut_url ? `<a class="btn" href="${esc(c.capcut_url)}" target="_blank" rel="noopener">In CapCut bearbeiten ↗</a>` : ''}
      </div>
      <div class="section glass">
        <div class="row"><label style="flex:1">Titel<input id="eTitle" value="${esc(c.title)}"></label></div>
        <div class="row"><label style="flex:1">CapCut-Projektlink ${c.capcut_url ? '' : '<span class="warnline">(fehlt)</span>'}<input id="eCapcut" type="url" value="${esc(c.capcut_url)}" placeholder="https://www.capcut.com/…"></label></div>
        <button id="btnSaveMeta">Speichern</button>
      </div>
    </div>
    <div>
      <div class="section glass">
        <h3>TikTok-Post</h3>
        <label class="muted">Caption</label>
        <textarea id="eCaption" ${locked ? 'disabled' : ''}>${esc(c.caption)}</textarea>
        <div class="row"><label style="flex:1">Hashtags<input id="eTags" value="${esc(c.hashtags)}" placeholder="#minecraft #story" ${locked ? 'disabled' : ''}></label></div>
        <div class="row"><button id="btnSaveCaption" ${locked ? 'disabled' : ''}>Caption speichern</button><button id="btnCopy">📋 Caption kopieren</button><span class="muted" id="capLen">${[...caption].length}/2200</span></div>
      </div>

      <div class="section glass">
        <h3>Termin</h3>
        ${scheduleInfo}
        <div class="row">
          <label>Datum<input id="sDate" type="date" value="${esc(s?.local_date ?? '')}" ${locked ? 'disabled' : ''}></label>
          <label>Uhrzeit<input id="sTime" type="time" value="${esc(s?.local_time ?? '18:00')}" ${locked ? 'disabled' : ''}></label>
          <label>Zeitzone<select id="sTz" ${locked ? 'disabled' : ''}>${tzOptions}</select></label>
          <label>Weg<select id="sMode" ${locked ? 'disabled' : ''}>
            <option value="manual" ${s?.mode !== 'auto' ? 'selected' : ''}>Manuell</option>
            <option value="auto" ${s?.mode === 'auto' ? 'selected' : ''}>Automatisch</option></select></label>
        </div>
        <div class="row">
          <button id="btnSchedule" class="primary" ${locked ? 'disabled' : ''}>Termin speichern</button>
          ${s && !locked ? '<button id="btnUnschedule" class="danger">Termin löschen</button>' : ''}
        </div>
        ${s ? `<div class="row"><b>Manuell posten:</b>
          <button class="dl">⬇ MP4</button>
          <button id="btnCopy2">📋 Caption</button>
          <a class="btn" href="${TIKTOK_UPLOAD_URL}" target="_blank" rel="noopener">TikTok-Upload öffnen ↗</a>
          <button id="btnIcs">📅 Kalenderdatei (.ics, Erinnerung ${config.reminderMinutes} Min. vorher)</button></div>` : ''}
        ${s?.mode === 'auto' && ['local', 'failed'].includes(s.status) ? `<div class="row">
          ${autoReady ? '<button id="btnConfirm" class="primary">Automatische Veröffentlichung bestätigen…</button>' : '<span class="warnline">Automatischer Weg nicht verfügbar: TikTok ist nicht verbunden (siehe Einstellungen).</span>'}</div>` : ''}
      </div>

      <div class="section glass">
        <h3>Statistik</h3>
        <div class="row"><label style="flex:1">Link zum veröffentlichten TikTok-Post<input id="tUrl" value="${esc(c.tiktok_url)}" placeholder="https://www.tiktok.com/@name/video/123…"></label><button id="btnLink">Zuordnen</button></div>
        ${c.tiktok_video_id ? `
          ${last ? `<p class="muted">Zuletzt: ${fmtNum(last.views)} Aufrufe · ${fmtNum(last.likes)} Likes · ${fmtNum(last.comments)} Kommentare · ${fmtNum(last.shares)} Shares<br>Quelle: ${esc(last.source)} · ${fmtDateTime(last.recorded_at)}</p>` : '<p class="muted">Noch keine Werte.</p>'}
          <form id="mForm" class="row">
            <label>Aufrufe<input name="views" type="number" min="0" required style="width:110px" value="${last?.views ?? ''}"></label>
            <label>Likes<input name="likes" type="number" min="0" required style="width:90px" value="${last?.likes ?? ''}"></label>
            <label>Kommentare<input name="comments" type="number" min="0" required style="width:90px" value="${last?.comments ?? ''}"></label>
            <label>Shares<input name="shares" type="number" min="0" required style="width:90px" value="${last?.shares ?? ''}"></label>
            <button type="submit">Werte manuell eintragen</button>
          </form>
          ${hist.length ? `<div class="table-wrap"><table><thead><tr><th>Zeitpunkt</th><th>Aufrufe</th><th>Likes</th><th>Komm.</th><th>Shares</th><th>Quelle</th></tr></thead><tbody>
            ${hist.slice().reverse().map(m => `<tr><td>${fmtDateTime(m.recorded_at)}</td><td>${fmtNum(m.views)}</td><td>${fmtNum(m.likes)}</td><td>${fmtNum(m.comments)}</td><td>${fmtNum(m.shares)}</td><td>${esc(m.source)}</td></tr>`).join('')}
          </tbody></table></div>` : ''}` : '<p class="muted">Ordne zuerst den veröffentlichten Post per Link zu.</p>'}
      </div>
    </div>
  </div>`);

  const reopen = () => openClip(c.id);
  const copy = async () => { await navigator.clipboard.writeText(caption); toast('Caption kopiert'); };
  $('#btnCopy').addEventListener('click', copy);
  $('#btnCopy2')?.addEventListener('click', copy);
  document.querySelectorAll('#modal .dl').forEach(b => b.addEventListener('click', () => downloadMp4(c)));
  $('#btnLoadVideo').addEventListener('click', async e => {
    e.target.disabled = true; e.target.textContent = 'Lädt…';
    $('#player').src = await run(() => mediaUrl(c.file_name, 'video/mp4'));
    e.target.parentElement.remove();
  });
  $('#btnIcs')?.addEventListener('click', () => {
    const lang = c.language === 'de' ? 'DE' : 'EN';
    const ics = buildIcs({
      uid: `clipdesk-schedule-${s.id}@clipdesk.local`, startIso: s.scheduled_at, summary: `TikTok posten: ${c.title} (${lang}) Part ${c.part}`,
      description: `${c.title}\n\nCaption:\n${c.caption}\n${c.hashtags}\n\nUpload: ${TIKTOK_UPLOAD_URL}`, reminderMinutes: config.reminderMinutes,
    });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([ics], { type: 'text/calendar' })), download: `clipdesk-${c.id}.ics` });
    a.click();
  });
  $('#btnSaveMeta').addEventListener('click', async () => {
    await run(() => cd.updateClip(c.id, { title: $('#eTitle').value, capcut_url: $('#eCapcut').value }), 'Gespeichert');
    reopen();
  });
  $('#btnSaveCaption').addEventListener('click', async () => {
    await run(() => cd.updateClip(c.id, { caption: $('#eCaption').value, hashtags: $('#eTags').value }), 'Caption gespeichert');
    reopen();
  });
  $('#btnSchedule').addEventListener('click', async () => {
    await run(() => cd.setSchedule(c.id, { date: $('#sDate').value, time: $('#sTime').value, timezone: $('#sTz').value, mode: $('#sMode').value }), 'Termin vorgemerkt');
    reopen();
  });
  $('#btnUnschedule')?.addEventListener('click', async () => { await run(() => cd.deleteSchedule(c.id), 'Termin gelöscht'); reopen(); });
  $('#btnConfirm')?.addEventListener('click', () => openConfirm(c));
  $('#btnRunNow')?.addEventListener('click', () => run(() => cd.requestPublishRun(), 'Gestartet – in 1–2 Minuten ist der Post bei TikTok (Seite dann neu laden)'));
  $('#btnLink').addEventListener('click', async () => { await run(() => cd.linkTikTok(c.id, $('#tUrl').value), 'Post zugeordnet'); reopen(); });
  $('#mForm')?.addEventListener('submit', async e => {
    e.preventDefault();
    await run(() => cd.addMetrics(c.id, Object.fromEntries(new FormData(e.target))), 'Werte gespeichert');
    reopen();
  });
}

async function openConfirm(c) {
  const info = integrations.tiktok.creator;
  const s = c.schedule;
  openModal(`<div class="modal-head"><b>Veröffentlichung bestätigen</b><button data-close>✕</button></div>
    <form id="cForm" class="section">
      <p class="banner">Echte Veröffentlichung über die offizielle TikTok Content Posting API.</p>
      <p>Konto: <b>${esc(info.nickname)}</b> (@${esc(info.username)})</p>
      <p>Clip: <b>${esc(c.title)}</b><br>Termin: <b>${esc(s.local_date)} ${esc(s.local_time)}</b> (${esc(s.timezone)})</p>
      <p class="muted" style="white-space:pre-wrap">${esc(fullCaption(c))}</p>
      <div class="row"><label>Sichtbarkeit<select name="privacyLevel" required>
        <option value="">Bitte wählen…</option>
        ${info.privacyLevelOptions.map(p => `<option value="${esc(p)}">${esc(PRIVACY[p] ?? p)}</option>`).join('')}</select></label></div>
      <div class="row"><label style="flex-direction:row;align-items:center;gap:8px;color:var(--text)"><input type="checkbox" name="ok" required>
        Ich bestätige, dass genau dieser Post zum genannten Termin veröffentlicht werden soll.</label></div>
      <p class="muted">Änderst du danach Caption, Hashtags oder Termin, wird die Bestätigung automatisch aufgehoben.</p>
      <div class="row"><button class="primary" type="submit">Verbindlich bestätigen</button><button type="button" id="cBack">Abbrechen</button></div>
    </form>`);
  $('#cBack').addEventListener('click', () => openClip(c.id));
  $('#cForm').addEventListener('submit', async e => {
    e.preventDefault();
    const privacyLevel = new FormData(e.target).get('privacyLevel');
    await run(() => cd.confirmSchedule(c.id, privacyLevel), 'Bestätigt – GitHub postet den Clip zum Termin');
    openClip(c.id);
  });
}

// ---------- Planung ----------
async function viewPlanung() {
  const items = await cd.schedules();
  const tz = config.defaultTimezone;
  const zoned = iso => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(iso)).map(x => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
  };
  if (!calMonth) { const t = zoned(new Date().toISOString()).date.split('-').map(Number); calMonth = { y: t[0], m: t[1] }; }
  const label = it => `${it.story} ${it.language.toUpperCase()} P${it.part}`;

  let html = `<div class="toolbar glass">
    <button id="vCal" class="${planView === 'kalender' ? 'primary' : ''}">Kalender</button>
    <button id="vList" class="${planView === 'liste' ? 'primary' : ''}">Liste</button>
    <span class="spacer"></span><span class="muted">Anzeige in ${esc(tz)}</span></div>
    <p class="muted">${Object.entries(STATUS).filter(([k]) => k !== 'offen').map(([k, v]) => `<span class="chip st-${k}">${esc(v)}</span>`).join(' ')}</p>`;

  if (planView === 'kalender') {
    const { y, m } = calMonth;
    const first = new Date(Date.UTC(y, m - 1, 1));
    const startOffset = (first.getUTCDay() + 6) % 7; // Montag zuerst
    const today = zoned(new Date().toISOString()).date;
    const byDay = new Map();
    for (const it of items) { const d = zoned(it.scheduled_at); (byDay.get(d.date) ?? byDay.set(d.date, []).get(d.date)).push({ ...it, t: d.time }); }
    html += `<div class="toolbar glass"><button id="calPrev">◀</button><b>${first.toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' })}</b><button id="calNext">▶</button><button id="calToday">Heute</button></div><div class="cal">`;
    html += ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(d => `<div class="dow">${d}</div>`).join('');
    for (let i = 0; i < 42; i++) {
      const d = new Date(Date.UTC(y, m - 1, 1 - startOffset + i));
      const key = d.toISOString().slice(0, 10);
      const evs = byDay.get(key) ?? [];
      html += `<div class="day ${d.getUTCMonth() !== m - 1 ? 'other' : ''} ${key === today ? 'today' : ''}"><div>${d.getUTCDate()}</div>
        ${evs.map(e => `<span class="ev st-${SCHEDULE_STATUS_TO_CLIP[e.status]}" data-open="${e.clip_id}" title="${esc(e.title)} – ${esc(STATUS[SCHEDULE_STATUS_TO_CLIP[e.status]])}">${esc(e.t)} ${esc(label(e))}</span>`).join('')}</div>`;
    }
    html += '</div>';
  } else {
    html += items.length ? `<div class="table-wrap glass"><table><thead><tr><th>Termin (${esc(tz)})</th><th>Clip</th><th>Weg</th><th>Status</th><th></th></tr></thead><tbody>
      ${items.map(it => `<tr><td>${fmtDateTime(it.scheduled_at)}${it.timezone !== tz ? `<br><span class="muted">${esc(it.local_date)} ${esc(it.local_time)} ${esc(it.timezone)}</span>` : ''}</td>
        <td>${esc(it.title)}</td><td>${it.mode === 'auto' ? 'Automatisch' : 'Manuell'}</td>
        <td>${chip(SCHEDULE_STATUS_TO_CLIP[it.status])}${it.error ? `<br><span class="warnline">${esc(it.error)}</span>` : ''}</td>
        <td><button data-open="${it.clip_id}">Öffnen</button></td></tr>`).join('')}</tbody></table></div>`
      : '<div class="section glass">Noch keine Termine. Öffne einen Clip in der Videothek, um einen Termin anzulegen.</div>';
  }
  $('#view').innerHTML = html;
  $('#vCal').addEventListener('click', () => { planView = 'kalender'; render(); });
  $('#vList').addEventListener('click', () => { planView = 'liste'; render(); });
  const shift = n => { const d = new Date(Date.UTC(calMonth.y, calMonth.m - 1 + n, 1)); calMonth = { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1 }; render(); };
  $('#calPrev')?.addEventListener('click', () => shift(-1));
  $('#calNext')?.addEventListener('click', () => shift(1));
  $('#calToday')?.addEventListener('click', () => { calMonth = null; render(); });
  document.querySelectorAll('[data-open]').forEach(el => el.addEventListener('click', () => openClip(el.dataset.open)));
}

// ---------- Statistiken ----------
function sparkline(values) {
  if (values.length < 2) return '';
  const max = Math.max(...values), min = Math.min(...values), w = 120, h = 32;
  const pts = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - ((v - min) / (max - min || 1)) * (h - 4)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}"><polyline fill="none" stroke="currentColor" stroke-width="2" points="${pts}"/></svg>`;
}

async function viewStatistiken() {
  const st = await cd.stats();
  const t = st.totals;
  const lastApi = st.clips.flatMap(c => c.metrics_history).filter(m => m.source !== 'manuell').map(m => m.recorded_at).sort().pop();
  let html = `<div class="toolbar glass">
    <button id="btnRefresh" class="primary" ${st.displayApi.connected ? '' : 'disabled'}>↻ Zahlen von TikTok abrufen</button>
    <span class="muted">${st.displayApi.connected ? `Quelle: TikTok Display API${lastApi ? ` · zuletzt ${fmtDateTime(lastApi)}` : ''}` : '⚠ TikTok Display API nicht eingerichtet – Werte bitte manuell im Clip eintragen.'}</span></div>
    <div class="kpis">
      ${[['views', 'Aufrufe'], ['likes', 'Likes'], ['comments', 'Kommentare'], ['shares', 'Shares']].map(([k, l]) => `<div class="kpi glass"><div class="v">${fmtNum(t[k])}</div><div class="l">${l} gesamt</div></div>`).join('')}
    </div><h2>Pro Video</h2>`;
  html += st.clips.length ? `<div class="table-wrap glass"><table><thead><tr><th>Clip</th><th>Aufrufe</th><th>Likes</th><th>Komm.</th><th>Shares</th><th>Verlauf (Aufrufe)</th><th>Quelle · Stand</th></tr></thead><tbody>
    ${st.clips.map(clip => { const m = clip.latest_metrics; const history = clip.metrics_history; return `<tr>
      <td><a href="#" data-open="${clip.id}">${esc(clip.title)}</a><br><a class="muted" href="${esc(clip.tiktok_url ?? '#')}" target="_blank" rel="noopener">${clip.tiktok_url ? 'auf TikTok ↗' : ''}</a></td>
      <td>${fmtNum(m?.views)}</td><td>${fmtNum(m?.likes)}</td><td>${fmtNum(m?.comments)}</td><td>${fmtNum(m?.shares)}</td>
      <td>${sparkline(history.map(h => h.views))}</td>
      <td class="muted">${m ? `${esc(m.source)}<br>${fmtDateTime(m.recorded_at)}` : 'noch keine Werte'}</td></tr>`; }).join('')}
    </tbody></table></div>` : '<div class="section glass">Noch keine veröffentlichten Posts zugeordnet. Öffne einen Clip und füge den TikTok-Link ein.</div>';
  $('#view').innerHTML = html;
  $('#btnRefresh').addEventListener('click', async () => {
    await run(() => cd.requestStatsRefresh(), 'Abruf gestartet – neue Zahlen sind in etwa 1 Minute da (Seite dann neu laden)');
  });
  document.querySelectorAll('[data-open]').forEach(el => el.addEventListener('click', e => { e.preventDefault(); openClip(el.dataset.open); }));
}

// ---------- Einstellungen ----------
function tiktokAuthorizeUrl() {
  const state = crypto.randomUUID();
  localStorage.setItem('clipdesk.oauthState', state);
  const q = new URLSearchParams({ client_key: config.tiktokClientKey, response_type: 'code', scope: TIKTOK_SCOPES, redirect_uri: REDIRECT_URI, state });
  return `https://www.tiktok.com/v2/auth/authorize/?${q}`;
}

async function viewEinstellungen() {
  await loadOverview();
  const tk = integrations.tiktok;
  $('#view').innerHTML = `<div class="section glass">
      <h3>Veröffentlichung</h3>
      <p><span class="badge live">LIVE</span> Bestätigte Posts veröffentlicht GitHub Actions zum Termin über die offizielle TikTok Content Posting API (Prüfung alle 30 Minuten). Dein Laptop muss nicht laufen.</p>
    </div>
    <div class="section glass">
      <h3>TikTok-Verbindung</h3>
      ${tk.connected ? `<p>✅ Verbunden als <b>${esc(tk.creator.nickname)}</b> (@${esc(tk.creator.username)}) · Berechtigungen: ${tk.scopes.map(esc).join(', ')}<br><span class="muted">Verbindung gültig bis ${fmtDateTime(tk.refreshExpiresAt)}</span></p>
        <div class="row"><button id="btnConnect">Neu verbinden</button><button id="btnDisconnect" class="danger">Trennen</button></div>`
        : '<p class="warnline">Noch nicht verbunden.</p><button id="btnConnect" class="primary">Mit TikTok verbinden</button>'}
      <p class="muted">TikTok-Zugangsdaten liegen nur als Secrets im privaten Daten-Repo, nie im Browser.</p>
    </div>
    <div class="section glass">
      <h3>Statistiken</h3>
      <p>${tk.connected && tk.scopes.includes('video.list') ? '✅ TikTok Display API verfügbar, Zahlen werden täglich abgerufen.' : '⚠ TikTok Display API noch nicht verbunden – Werte werden manuell eingetragen.'}</p>
    </div>
    <div class="section glass"><h3>Dieses Gerät</h3>
      <p>Daten-Repo: <code>${esc(DATA_REPO)}</code> · Der GitHub-Token ist nur auf diesem Gerät gespeichert.</p>
      <button id="btnForget" class="danger">Token von diesem Gerät entfernen</button></div>
    <div class="section glass"><h3>Standards</h3><p>Zeitzone: ${esc(config.defaultTimezone)} · Erinnerung in Kalenderdateien: ${config.reminderMinutes} Min. vorher</p></div>`;
  $('#btnConnect').addEventListener('click', () => { location.href = tiktokAuthorizeUrl(); });
  $('#btnDisconnect')?.addEventListener('click', async () => { await run(() => cd.disconnectTikTok(), 'Getrennt'); render(); });
  $('#btnForget').addEventListener('click', () => { localStorage.removeItem('clipdesk.token'); location.reload(); });
}

const VIEWS = { videothek: viewVideothek, planung: viewPlanung, statistiken: viewStatistiken, einstellungen: viewEinstellungen };
async function render() {
  const name = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'videothek';
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('active', a.dataset.view === name));
  try { await VIEWS[name](); } catch (err) { $('#view').innerHTML = `<div class="banner">Fehler: ${esc(err.message)}</div>`; }
}

async function loadOverview() {
  const o = await cd.overview();
  config = {
    defaultTimezone: o.settings.timezone, reminderMinutes: o.settings.reminderMinutes, tiktokClientKey: o.settings.tiktokClientKey,
    timezones: Intl.supportedValuesOf('timeZone'),
  };
  integrations = { tiktok: o.tiktok
    ? { connected: true, scopes: o.tiktok.scopes, refreshExpiresAt: o.tiktok.refresh_expires_at, creator: o.tiktok.creator }
    : { connected: false, scopes: [] } };
  renderBanners();
}

// Erster Start auf einem Gerät: GitHub-Token eingeben (bleibt nur auf diesem Gerät).
function showSetup(message) {
  $('#view').innerHTML = `<div class="section glass">
    <h3>ClipDesk auf diesem Gerät einrichten</h3>
    ${message ? `<p class="warnline">${esc(message)}</p>` : ''}
    <p>Füge deinen GitHub-Token für <code>${esc(DATA_REPO)}</code> ein. Er wird nur auf diesem Gerät gespeichert.</p>
    <form id="setupForm" class="row"><input name="token" type="password" required placeholder="github_pat_…" style="flex:1" autocomplete="off">
      <button class="primary" type="submit">Verbinden</button></form></div>`;
  $('#setupForm').addEventListener('submit', e => {
    e.preventDefault();
    localStorage.setItem('clipdesk.token', new FormData(e.target).get('token').trim());
    location.reload();
  });
}

window.addEventListener('hashchange', render);
const token = localStorage.getItem('clipdesk.token');
if (!token) showSetup();
else {
  cd = createClipDesk(createGitHub({ repo: DATA_REPO, token }));
  try {
    await loadOverview();
    render();
  } catch (err) {
    showSetup(err.message);
  }
}

