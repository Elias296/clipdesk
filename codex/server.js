#!/usr/bin/env node
// ClipDesk-MCP-Server für OpenAI Codex (stdio).
// Arbeitet direkt mit dem privaten Daten-Repo auf GitHub, genau wie die App.
// Codex darf Termine zur automatischen Veröffentlichung bestätigen (Ilais Entscheidung, Dez. 2026).
// TikTok verbinden/trennen bietet das Plugin bewusst nicht an.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import ffmpegPath from 'ffmpeg-static';
import ffprobe from 'ffprobe-static';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createGitHub, createClipDesk } from '../app/core.js';

if (!process.env.CLIPDESK_GITHUB_TOKEN) throw new Error('Umgebungsvariable CLIPDESK_GITHUB_TOKEN fehlt (siehe README)');
const cd = createClipDesk(createGitHub({ repo: process.env.CLIPDESK_DATA_REPO ?? 'Elias296/clipdesk-daten', token: process.env.CLIPDESK_GITHUB_TOKEN }));
const run = promisify(execFile);

// Laufzeit und Vorschaubild (Bild nach 1 s, 360 px breit) einer lokalen MP4-Datei.
async function readVideo(file) {
  const { stdout } = await run(ffprobe.path, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  const info = JSON.parse(stdout);
  if (!info.streams.some(st => st.codec_type === 'video')) throw new Error(`Keine Videospur in ${file}`);
  const durationS = Number(info.format.duration);
  const thumbFile = path.join(os.tmpdir(), `clipdesk-thumb-${process.pid}.jpg`);
  await run(ffmpegPath, ['-y', '-v', 'error', '-ss', Math.min(1, durationS / 2).toFixed(2), '-i', file, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '4', thumbFile]);
  return { video: new Uint8Array(fs.readFileSync(file)), thumb: new Uint8Array(fs.readFileSync(thumbFile)), durationS };
}

// Für Codex kompakte Sicht auf einen Clip.
const clipView = c => ({
  id: c.id, collection: c.collection, story: c.story, language: c.language, part: c.part, title: c.title,
  status: c.status, caption: c.caption, hashtags: c.hashtags, duration_s: c.duration_s,
  capcut_url: c.capcut_url, tiktok_url: c.tiktok_url,
  schedule: c.schedule && {
    local_date: c.schedule.local_date, local_time: c.schedule.local_time, timezone: c.schedule.timezone,
    scheduled_at_utc: c.schedule.scheduled_at, mode: c.schedule.mode, status: c.schedule.status, error: c.schedule.error,
  },
  latest_metrics: c.latest_metrics && {
    views: c.latest_metrics.views, likes: c.latest_metrics.likes, comments: c.latest_metrics.comments,
    shares: c.latest_metrics.shares, source: c.latest_metrics.source, recorded_at: c.latest_metrics.recorded_at,
  },
});

const server = new McpServer({ name: 'clipdesk', version: '1.0.0' });
const READ = { readOnlyHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const out = data => ({ content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const tool = (name, description, inputSchema, annotations, run) =>
  server.registerTool(name, { description, inputSchema, annotations }, async args => out(await run(args)));

const id = z.number().int().positive().describe('Clip-ID aus list_clips');
const STATUS = ['offen', 'lokal_vorgemerkt', 'serverseitig_geplant', 'beim_anbieter', 'veroeffentlicht', 'fehlgeschlagen'];

tool('clipdesk_status', 'Zeigt Standard-Zeitzone und ob TikTok verbunden ist.', {}, READ, async () => {
  const o = await cd.overview();
  return { defaultTimezone: o.settings.timezone, reminderMinutes: o.settings.reminderMinutes,
    tiktok: o.tiktok ? { connected: true, scopes: o.tiktok.scopes, account: o.tiktok.creator } : { connected: false } };
});

tool('list_clips', `Listet Clips der Videothek, optional gefiltert. Status: ${STATUS.join(', ')}.`, {
  collection: z.string().optional(), story: z.string().optional(), language: z.enum(['de', 'en']).optional(),
  part: z.number().int().positive().optional(), status: z.enum(STATUS).optional(),
}, READ, async filters => {
  const clips = (await cd.overview()).clips;
  return clips.filter(c => Object.entries(filters).every(([k, v]) => v === undefined || c[k] === v)).map(clipView);
});

tool('get_clip', 'Zeigt einen Clip mit Termin und vollständigem Statistik-Verlauf.', { id }, READ, async ({ id }) => {
  const c = await cd.clip(id);
  return { ...clipView(c), metrics_history: c.metrics_history.map(({ views, likes, comments, shares, source, recorded_at }) =>
    ({ views, likes, comments, shares, source, recorded_at })) };
});

tool('add_video', 'Lädt eine lokale MP4-Datei (höchstens 100 MB) als neuen Clip ins Daten-Repo hoch.', {
  file_path: z.string().describe('Absoluter Pfad zur MP4-Datei auf diesem Rechner, z. B. C:\\Users\\elias\\Videos\\clip.mp4'),
  collection: z.string().min(1).describe('Sammlung, z. B. "Testserie"'),
  story: z.string().min(1).describe('Story, z. B. "library"'),
  language: z.enum(['de', 'en']),
  part: z.number().int().positive(),
  title: z.string().min(1),
  capcut_url: z.string().url().optional().describe('CapCut-Link (https://…)'),
}, WRITE, async ({ file_path, capcut_url, part, ...meta }) => {
  if (!file_path.toLowerCase().endsWith('.mp4')) throw new Error('Nur .mp4-Dateien');
  if (!fs.existsSync(file_path)) throw new Error(`Datei nicht gefunden: ${file_path}`);
  const newId = await cd.addClip({ ...meta, part, capcut_url }, await readVideo(file_path));
  return clipView(await cd.clip(newId));
});

tool('update_clip', 'Ändert Titel, Caption, Hashtags oder CapCut-Link. Eine Änderung an Caption/Hashtags hebt eine bestehende Bestätigung auf.', {
  id,
  title: z.string().min(1).optional(),
  caption: z.string().optional(),
  hashtags: z.string().optional().describe('Mit Leerzeichen getrennt, # optional, z. B. "#minecraft #story"'),
  capcut_url: z.string().optional().describe('https://… oder leer zum Entfernen'),
}, WRITE, async ({ id, ...fields }) => { await cd.updateClip(id, fields); return clipView(await cd.clip(id)); });

tool('schedule_clip',
  'Legt den Veröffentlichungstermin fest oder ändert ihn (Datum, Uhrzeit, Zeitzone). Der Termin ist danach nur lokal vorgemerkt. '
  + 'Damit GitHub bei mode "auto" zum Termin auf TikTok postet, danach confirm_publish aufrufen.', {
  id,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD in der angegebenen Zeitzone'),
  time: z.string().regex(/^\d{2}:\d{2}$/).describe('HH:MM, 24 Stunden'),
  timezone: z.string().optional().describe('IANA-Zeitzone, Standard aus ClipDesk (Europe/Berlin)'),
  mode: z.enum(['manual', 'auto']).describe('manual = Ilai postet selbst, auto = ClipDesk übergibt nach Ilais Bestätigung an TikTok'),
}, WRITE, async ({ id, ...body }) => { await cd.setSchedule(id, body); return clipView(await cd.clip(id)); });

tool('publisher_info', 'Zeigt das verbundene TikTok-Konto, erlaubte Sichtbarkeiten (privacy_level) und die maximale Videolänge.', {}, READ, async () => {
  const o = await cd.overview();
  if (!o.tiktok) throw new Error('TikTok ist nicht verbunden (Ilai verbindet es in der App unter Einstellungen)');
  return o.tiktok.creator;
});

tool('confirm_publish',
  'Bestätigt einen automatischen Termin endgültig: GitHub Actions veröffentlicht den Clip dann zum Termin (bis zu ~30 Min. später) auf TikTok. '
  + 'Vorher Caption, Hashtags, Termin und Sichtbarkeit prüfen; erlaubte Sichtbarkeiten liefert publisher_info.', {
  id,
  privacy_level: z.string().describe('z. B. SELF_ONLY (bei ungeprüfter TikTok-App die einzige Option) oder PUBLIC_TO_EVERYONE'),
}, { ...WRITE, destructiveHint: true, openWorldHint: true },
  async ({ id, privacy_level }) => { await cd.confirmSchedule(id, privacy_level); return clipView(await cd.clip(id)); });

tool('unschedule_clip', 'Löscht den Termin eines Clips (nicht möglich, wenn er schon an TikTok übergeben wurde).', { id },
  { ...WRITE, destructiveHint: true }, async ({ id }) => { await cd.deleteSchedule(id); return clipView(await cd.clip(id)); });

tool('list_schedules', 'Listet alle Termine, nach Zeitpunkt sortiert.', {}, READ, async () =>
  (await cd.schedules()).map(s => ({
    clip_id: s.clip_id, title: s.title, story: s.story, language: s.language, part: s.part,
    local_date: s.local_date, local_time: s.local_time, timezone: s.timezone, scheduled_at_utc: s.scheduled_at,
    mode: s.mode, status: s.status, error: s.error,
  })));

tool('link_tiktok', 'Ordnet einem Clip seinen veröffentlichten TikTok-Post per Link zu (https://www.tiktok.com/@name/video/123…).', {
  id, url: z.string().url(),
}, WRITE, async ({ id, url }) => { await cd.linkTikTok(id, url); return clipView(await cd.clip(id)); });

tool('add_metrics', 'Trägt Statistikwerte für einen Clip manuell ein (Quelle "manuell"). Der Clip braucht einen zugeordneten TikTok-Post.', {
  id,
  views: z.number().int().min(0), likes: z.number().int().min(0),
  comments: z.number().int().min(0), shares: z.number().int().min(0),
}, WRITE, async ({ id, ...vals }) => { await cd.addMetrics(id, vals); return clipView(await cd.clip(id)); });

tool('get_stats', 'Zeigt Summen und neueste Werte aller Clips mit TikTok-Post.', {}, READ, async () => {
  const s = await cd.stats();
  return { totals: s.totals, displayApiConnected: s.displayApi.connected, clips: s.clips.map(clipView) };
});

tool('refresh_stats', 'Startet den Abruf aktueller Statistiken über die TikTok Display API (GitHub Action, Ergebnis nach ca. 1 Minute).', {}, WRITE,
  async () => { await cd.requestStatsRefresh(); return { started: true }; });

await server.connect(new StdioServerTransport());
