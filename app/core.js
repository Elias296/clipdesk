// ClipDesk-Kern: Alle Daten liegen als eine JSON-Datei im privaten Daten-Repo, Videos und
// Vorschaubilder als Dateien daneben. Zugriff nur über die GitHub-API. Läuft im Browser
// (iPad) und in Node (GitHub Actions, Codex-Plugin) gleich.
import { zonedToUtc } from './time.js';

export const DATA_FILE = 'data/clipdesk.json';
export const TIKTOK_UPLOAD_URL = 'https://www.tiktok.com/tiktokstudio/upload';
export const LOCKED = ['publishing', 'submitted', 'published'];

// ---------- GitHub-Zugriff ----------
const bytesToBase64 = bytes => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const base64ToText = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), c => c.charCodeAt(0)));

class Conflict extends Error {}

export function createGitHub({ repo, token }) {
  if (!repo || !token) throw new Error('Daten-Repo und GitHub-Token fehlen');
  async function call(method, path, { body, accept = 'application/vnd.github+json' } = {}) {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`, Accept: accept, 'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(method === 'GET' ? { 'If-None-Match': '' } : {}), // nie aus dem Browser-Cache lesen
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 409) throw new Conflict('GitHub 409');
    if (!res.ok) {
      const msg = (await res.json().catch(() => null))?.message ?? '';
      if (res.status === 401) throw new Error('GitHub-Token ungültig oder abgelaufen (Einstellungen → Token)');
      if (res.status === 404) throw new Error(`Nicht gefunden: ${path} (Repo-Name oder Token-Rechte prüfen)`);
      throw new Error(`GitHub ${res.status}: ${msg}`);
    }
    return res;
  }
  return {
    repo,
    async readJson(path) {
      const meta = await (await call('GET', `contents/${path}`)).json();
      return { json: JSON.parse(base64ToText(meta.content)), sha: meta.sha };
    },
    async writeJson(path, json, sha, message) {
      const bytes = new TextEncoder().encode(`${JSON.stringify(json, null, 2)}\n`);
      await call('PUT', `contents/${path}`, { body: { message, content: bytesToBase64(bytes), sha } });
    },
    async writeFile(path, bytes, message) {
      await call('PUT', `contents/${path}`, { body: { message, content: bytesToBase64(bytes) } });
    },
    async readFile(path) {
      return (await call('GET', `contents/${path}`, { accept: 'application/vnd.github.raw' })).arrayBuffer();
    },
    async deleteSecret(name) {
      await call('DELETE', `actions/secrets/${name}`);
    },
    async dispatch(workflow, inputs = {}) {
      await call('POST', `actions/workflows/${workflow}/dispatches`, { body: { ref: 'main', inputs } });
    },
  };
}

// ---------- Hilfen ----------
export function normalizeHashtags(input) {
  return String(input ?? '').split(/[\s,]+/).filter(Boolean).map(t => (t.startsWith('#') ? t : `#${t}`)).join(' ');
}

export function parseTikTokUrl(url) {
  let u;
  try { u = new URL(url); } catch { throw new Error('Ungültiger Link'); }
  if (!/(^|\.)tiktok\.com$/.test(u.hostname)) throw new Error('Link muss auf tiktok.com zeigen');
  const m = u.pathname.match(/\/video\/(\d+)/);
  if (!m) throw new Error('Bitte den vollständigen Video-Link verwenden (https://www.tiktok.com/@name/video/123…). Kurzlinks wie vm.tiktok.com vorher im Browser öffnen und den langen Link kopieren.');
  return m[1];
}

export function publicationStatus(clip, schedule) {
  if (clip.tiktok_video_id || schedule?.status === 'published') return 'veroeffentlicht';
  if (!schedule) return 'offen';
  if (schedule.status === 'failed') return 'fehlgeschlagen';
  if (schedule.status === 'local') return 'lokal_vorgemerkt';
  if (schedule.status === 'confirmed') return 'serverseitig_geplant';
  return 'beim_anbieter'; // publishing, submitted
}

export const fullCaption = clip => [clip.caption, clip.hashtags].filter(Boolean).join('\n\n');
export const storySlug = story => String(story).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// ---------- ClipDesk ----------
export function createClipDesk(gh) {
  const now = () => new Date().toISOString();

  async function load() {
    return (await gh.readJson(DATA_FILE)).json;
  }

  // Lesen, ändern, mit sha zurückschreiben. Hat jemand anderes (iPad, Actions) dazwischen
  // geschrieben, lehnt GitHub ab und die Änderung wird auf den neuen Stand angewendet.
  async function mutate(message, fn) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { json, sha } = await gh.readJson(DATA_FILE);
      const result = fn(json);
      try {
        await gh.writeJson(DATA_FILE, json, sha, message);
        return result;
      } catch (err) {
        if (!(err instanceof Conflict)) throw err;
      }
    }
    throw new Error('Daten wurden gerade gleichzeitig geändert, bitte nochmal versuchen');
  }

  const findClip = (d, id) => {
    const clip = d.clips.find(c => c.id === Number(id));
    if (!clip) throw new Error(`Clip ${id} nicht gefunden`);
    return clip;
  };
  const findSchedule = (d, clipId) => d.schedules.find(s => s.clip_id === clipId) ?? null;
  const history = (d, clipId) => d.metrics.filter(m => m.clip_id === clipId).sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.id - b.id);

  function present(d, clip) {
    const schedule = findSchedule(d, clip.id);
    const hist = history(d, clip.id);
    return { ...clip, schedule, status: publicationStatus(clip, schedule), latest_metrics: hist.at(-1) ?? null, metrics_history: hist };
  }

  function resetConfirmation(d, clipId) {
    const s = findSchedule(d, clipId);
    if (!s) return;
    if (LOCKED.includes(s.status)) throw new Error('Dieser Post wurde bereits an TikTok übergeben und kann nicht mehr geändert werden');
    if (s.status === 'confirmed') Object.assign(s, { status: 'local', confirmed_at: null, updated_at: now() });
  }

  function validateClipInput({ collection, story, language, part, title, capcut_url }) {
    if (!collection) throw new Error('Sammlung fehlt');
    if (!storySlug(story)) throw new Error('Story braucht mindestens einen Buchstaben oder eine Ziffer (a–z, 0–9)');
    if (!['de', 'en'].includes(language)) throw new Error('Sprache muss "de" oder "en" sein');
    if (!Number.isInteger(part) || part < 1) throw new Error('Part muss eine positive ganze Zahl sein');
    if (!title) throw new Error('Titel fehlt');
    if (capcut_url && !/^https:\/\//.test(capcut_url)) throw new Error('CapCut-Link muss mit https:// beginnen');
  }

  return {
    gh, load, mutate, present, findClip, findSchedule,

    // --- Lesen ---
    async overview() {
      const d = await load();
      return { settings: d.settings, tiktok: d.tiktok, clips: d.clips.map(c => present(d, c)) };
    },
    async clip(id) {
      const d = await load();
      return present(d, findClip(d, id));
    },
    async schedules() {
      const d = await load();
      return d.schedules.map(s => ({ ...s, ...(({ story, language, part, title }) => ({ story, language, part, title }))(findClip(d, s.clip_id)) }))
        .sort((a, b) => a.scheduled_at.localeCompare(b.scheduled_at));
    },
    async stats() {
      const d = await load();
      const rows = d.clips.filter(c => c.tiktok_video_id).map(c => present(d, c));
      const totals = { views: 0, likes: 0, comments: 0, shares: 0 };
      for (const c of rows) if (c.latest_metrics) for (const k of Object.keys(totals)) totals[k] += c.latest_metrics[k];
      return { totals, clips: rows, displayApi: { connected: Boolean(d.tiktok?.scopes.includes('video.list')) } };
    },
    async media(path) {
      return gh.readFile(path);
    },

    // --- Videothek ---
    // Lädt Video (und Vorschaubild) hoch und legt den Clip an.
    async addClip(meta, { video, thumb, durationS }) {
      const input = { ...meta, part: Number(meta.part), capcut_url: meta.capcut_url || null };
      validateClipInput(input);
      const base = `${storySlug(input.story)}-${input.language}-part-${input.part}`;
      const file = `videos/${base}.mp4`;
      const d = await load();
      if (d.clips.some(c => c.collection === input.collection && c.story === input.story && c.language === input.language && c.part === input.part)) {
        throw new Error('Diesen Clip (Story, Sprache, Part) gibt es schon');
      }
      if (video.length > 100 * 1024 * 1024) throw new Error('Video ist größer als 100 MB (GitHub-Grenze)');
      await gh.writeFile(file, video, `Video ${file}`);
      const thumbFile = `thumbs/${base}.jpg`;
      await gh.writeFile(thumbFile, thumb, `Vorschau ${thumbFile}`);
      return mutate(`Clip ${base} angelegt`, dd => {
        const id = dd.nextId.clip++;
        dd.clips.push({
          id, collection: input.collection, story: input.story, language: input.language, part: input.part, title: input.title,
          file_name: file, thumb_file: thumbFile, duration_s: durationS, size_bytes: video.length, capcut_url: input.capcut_url,
          caption: '', hashtags: '', tiktok_url: null, tiktok_video_id: null, created_at: now(),
        });
        return id;
      });
    },
    async updateClip(id, b) {
      return mutate(`Clip ${id} bearbeitet`, d => {
        const clip = findClip(d, id);
        const next = {
          title: b.title ?? clip.title,
          capcut_url: b.capcut_url === undefined ? clip.capcut_url : (b.capcut_url || null),
          caption: b.caption ?? clip.caption,
          hashtags: b.hashtags === undefined ? clip.hashtags : normalizeHashtags(b.hashtags),
        };
        if (!next.title) throw new Error('Titel darf nicht leer sein');
        if (next.capcut_url && !/^https:\/\//.test(next.capcut_url)) throw new Error('CapCut-Link muss mit https:// beginnen');
        if ([...fullCaption(next)].length > 2200) throw new Error('Caption und Hashtags dürfen zusammen höchstens 2200 Zeichen haben');
        if (next.caption !== clip.caption || next.hashtags !== clip.hashtags) resetConfirmation(d, clip.id);
        Object.assign(clip, next);
      });
    },

    // --- Planung ---
    async setSchedule(id, { date, time, timezone, mode }) {
      return mutate(`Termin für Clip ${id}`, d => {
        const clip = findClip(d, id);
        const tz = timezone || d.settings.timezone;
        if (!['manual', 'auto'].includes(mode)) throw new Error('Weg muss "manual" oder "auto" sein');
        const scheduledAt = zonedToUtc(date, time, tz);
        if (Date.parse(scheduledAt) <= Date.now()) throw new Error('Der Termin muss in der Zukunft liegen');
        if (clip.tiktok_video_id) throw new Error('Dieser Clip ist bereits mit einem veröffentlichten TikTok-Post verknüpft');
        const existing = findSchedule(d, clip.id);
        if (existing && LOCKED.includes(existing.status)) throw new Error('Dieser Post wurde bereits an TikTok übergeben und kann nicht neu geplant werden');
        const fields = {
          local_date: date, local_time: time, timezone: tz, scheduled_at: scheduledAt, mode, status: 'local', provider: null,
          privacy_level: null, confirmed_at: null, publish_id: null, provider_status: null, error: null, updated_at: now(),
        };
        if (existing) Object.assign(existing, fields);
        else d.schedules.push({ id: d.nextId.schedule++, clip_id: clip.id, ...fields });
      });
    },
    async deleteSchedule(id) {
      return mutate(`Termin für Clip ${id} gelöscht`, d => {
        const s = findSchedule(d, findClip(d, id).id);
        if (!s) throw new Error('Kein Termin vorhanden');
        if (LOCKED.includes(s.status)) throw new Error('Bereits übergebene Posts können nicht gelöscht werden');
        d.schedules.splice(d.schedules.indexOf(s), 1);
      });
    },
    async confirmSchedule(id, privacyLevel) {
      return mutate(`Termin für Clip ${id} bestätigt`, d => {
        const clip = findClip(d, id);
        const s = findSchedule(d, clip.id);
        const creator = d.tiktok?.creator;
        if (!s) throw new Error('Kein Termin vorhanden');
        if (s.mode !== 'auto') throw new Error('Nur Termine mit automatischem Weg können bestätigt werden');
        if (!['local', 'failed'].includes(s.status)) throw new Error(`Termin hat Status "${s.status}" und kann nicht bestätigt werden`);
        if (clip.tiktok_video_id) throw new Error('Dieser Clip ist bereits mit einem veröffentlichten TikTok-Post verknüpft');
        if (Date.parse(s.scheduled_at) <= Date.now()) throw new Error('Der Termin liegt in der Vergangenheit, bitte neu planen');
        if (!clip.caption.trim()) throw new Error('Caption fehlt');
        if (!creator || !d.tiktok.scopes.includes('video.publish')) throw new Error('TikTok-Konto ist nicht verbunden (siehe Einstellungen)');
        if (!creator.privacyLevelOptions.includes(privacyLevel)) throw new Error(`Sichtbarkeit "${privacyLevel}" ist für dieses Konto nicht erlaubt`);
        if (clip.duration_s > creator.maxVideoDurationS) throw new Error(`Video ist länger als erlaubt (${creator.maxVideoDurationS} s)`);
        Object.assign(s, { status: 'confirmed', provider: 'tiktok', privacy_level: privacyLevel, confirmed_at: now(), error: null, publish_id: null, provider_status: null, updated_at: now() });
      });
    },

    // --- Statistiken ---
    async linkTikTok(id, url) {
      const videoId = parseTikTokUrl(url);
      return mutate(`TikTok-Post für Clip ${id}`, d => {
        const clip = findClip(d, id);
        const other = d.clips.find(c => c.tiktok_video_id === videoId && c.id !== clip.id);
        if (other) throw new Error(`Dieser TikTok-Post ist bereits Clip ${other.id} zugeordnet`);
        Object.assign(clip, { tiktok_url: url, tiktok_video_id: videoId });
      });
    },
    async addMetrics(id, values, source = 'manuell') {
      const vals = Object.fromEntries(['views', 'likes', 'comments', 'shares'].map(k => {
        const v = Number(values[k]);
        if (!Number.isInteger(v) || v < 0) throw new Error(`${k} muss eine ganze Zahl ≥ 0 sein`);
        return [k, v];
      }));
      return mutate(`Werte für Clip ${id}`, d => {
        const clip = findClip(d, id);
        if (!clip.tiktok_video_id) throw new Error('Ordne zuerst einen TikTok-Post per Link zu');
        d.metrics.push({ id: d.nextId.metric++, clip_id: clip.id, ...vals, source, recorded_at: now() });
      });
    },

    // --- TikTok (Ausführung übernimmt GitHub Actions im Daten-Repo) ---
    requestStatsRefresh: () => gh.dispatch('statistiken.yml'),
    requestPublishRun: () => gh.dispatch('posten.yml'),
    connectTikTok: code => gh.dispatch('tiktok-verbinden.yml', { code }),
    async disconnectTikTok() {
      await gh.deleteSecret('TIKTOK_REFRESH_TOKEN');
      return mutate('TikTok getrennt', d => { d.tiktok = null; });
    },
  };
}
