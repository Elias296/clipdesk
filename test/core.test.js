// Tests gegen ein nachgebautes GitHub (Contents-API im Speicher) und ein nachgebautes TikTok.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitHub, createClipDesk, DATA_FILE } from '../app/core.js';
import { zonedToUtc } from '../app/time.js';

function fakeGitHub(initial) {
  const files = new Map([[DATA_FILE, { content: Buffer.from(JSON.stringify(initial)), sha: 's0' }]]);
  let n = 0;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(url);
    calls.push(`${init.method} ${u.pathname}`);
    const path = decodeURIComponent(u.pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, ''));
    if (init.method === 'GET') {
      const f = files.get(path);
      if (!f) return new Response('{}', { status: 404 });
      if (init.headers.Accept === 'application/vnd.github.raw') return new Response(f.content);
      return Response.json({ content: f.content.toString('base64'), sha: f.sha });
    }
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body);
      const f = files.get(path);
      if (f && f.sha !== body.sha) return new Response('{}', { status: 409 });
      files.set(path, { content: Buffer.from(body.content, 'base64'), sha: `s${++n}` });
      return Response.json({}, { status: 201 });
    }
    return new Response(null, { status: 204 });
  };
  return { files, calls, data: () => JSON.parse(files.get(DATA_FILE).content) };
}

const base = () => ({
  version: 1, settings: { timezone: 'Europe/Berlin', reminderMinutes: 15, tiktokClientKey: 'ck' },
  nextId: { clip: 2, schedule: 1, metric: 1 }, schedules: [], metrics: [],
  clips: [{ id: 1, collection: 'Testserie', story: 'library', language: 'de', part: 1, title: 'Zettel', file_name: 'videos/a.mp4', thumb_file: 'thumbs/a.jpg',
    duration_s: 60, size_bytes: 10, capcut_url: null, caption: '', hashtags: '', tiktok_url: null, tiktok_video_id: null, created_at: '2026-01-01T00:00:00.000Z' }],
  tiktok: { open_id: 'o', scopes: ['user.info.basic', 'video.list', 'video.publish'], refresh_expires_at: '2027-12-01T00:00:00.000Z',
    creator: { nickname: 'Ilai', username: 'ilai', privacyLevelOptions: ['SELF_ONLY'], maxVideoDurationS: 600 } },
});
const tomorrow = () => new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });

test('Caption, Termin, Bestätigung, Umlaute bleiben erhalten', async () => {
  const gh = fakeGitHub(base());
  const cd = createClipDesk(createGitHub({ repo: 'x/y', token: 't' }));
  await cd.updateClip(1, { caption: 'Grüße 😀', hashtags: 'minecraft, story' });
  await cd.setSchedule(1, { date: tomorrow(), time: '18:00', mode: 'auto' });
  await assert.rejects(cd.confirmSchedule(1, 'PUBLIC_TO_EVERYONE'), /nicht erlaubt/);
  await cd.confirmSchedule(1, 'SELF_ONLY');
  let c = await cd.clip(1);
  assert.equal(c.caption, 'Grüße 😀');
  assert.equal(c.hashtags, '#minecraft #story');
  assert.equal(c.schedule.status, 'confirmed');
  assert.equal(c.schedule.scheduled_at, zonedToUtc(tomorrow(), '18:00', 'Europe/Berlin'));
  await cd.updateClip(1, { caption: 'neu' });
  c = await cd.clip(1);
  assert.equal(c.schedule.status, 'local', 'Änderung hebt Bestätigung auf');
  assert.equal(gh.data().clips[0].caption, 'neu');
});

test('gleichzeitige Änderung wird nicht überschrieben', async () => {
  const gh = fakeGitHub(base());
  const cd = createClipDesk(createGitHub({ repo: 'x/y', token: 't' }));
  let first = true;
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (init.method === 'PUT' && first) { // jemand anderes schreibt dazwischen
      first = false;
      const d = gh.data(); d.clips[0].title = 'vom iPad';
      gh.files.set(DATA_FILE, { content: Buffer.from(JSON.stringify(d)), sha: 'anders' });
    }
    return orig(url, init);
  };
  await cd.updateClip(1, { caption: 'vom Laptop' });
  assert.equal(gh.data().clips[0].title, 'vom iPad');
  assert.equal(gh.data().clips[0].caption, 'vom Laptop');
});

test('Statistik: Link zuordnen und Werte eintragen', async () => {
  fakeGitHub(base());
  const cd = createClipDesk(createGitHub({ repo: 'x/y', token: 't' }));
  await assert.rejects(cd.addMetrics(1, { views: 1, likes: 0, comments: 0, shares: 0 }), /zuerst/);
  await cd.linkTikTok(1, 'https://www.tiktok.com/@ilai/video/7451234567890123456');
  await cd.addMetrics(1, { views: '120', likes: 5, comments: 1, shares: 0 });
  const st = await cd.stats();
  assert.equal(st.totals.views, 120);
  assert.equal(st.clips[0].tiktok_video_id, '7451234567890123456');
});

test('Action "posten" übergibt fälligen Termin genau einmal', async () => {
  const d = base();
  d.clips[0].caption = 'Hallo';
  d.schedules.push({ id: 1, clip_id: 1, local_date: '2026-01-01', local_time: '10:00', timezone: 'Europe/Berlin', scheduled_at: new Date(Date.now() - 60000).toISOString(),
    mode: 'auto', status: 'confirmed', provider: 'tiktok', privacy_level: 'SELF_ONLY', confirmed_at: 'x', publish_id: null, provider_status: null, error: null, updated_at: 'x' });
  const gh = fakeGitHub(d);
  gh.files.set('videos/a.mp4', { content: Buffer.from('0123456789'), sha: 'v' });
  const ghFetch = globalThis.fetch;
  const tiktokCalls = [];
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    if (u.hostname === 'api.github.com') return ghFetch(url, init);
    tiktokCalls.push(u.pathname);
    if (u.pathname === '/v2/oauth/token/') return Response.json({ access_token: 'a', refresh_token: 'r', open_id: 'o', scope: 'user.info.basic,video.list,video.publish', expires_in: 86400, refresh_expires_in: 31536000 });
    if (u.pathname.endsWith('creator_info/query/')) return Response.json({ data: { creator_nickname: 'Ilai', creator_username: 'ilai', privacy_level_options: ['SELF_ONLY'], max_video_post_duration_sec: 600 }, error: { code: 'ok' } });
    if (u.pathname.endsWith('video/init/')) return Response.json({ data: { publish_id: 'p1', upload_url: 'https://upload.tiktok.test/u' }, error: { code: 'ok' } });
    if (u.hostname === 'upload.tiktok.test') return new Response(null, { status: 201 });
    if (u.pathname.endsWith('status/fetch/')) return new Response('{"data":{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7451234567890123456]},"error":{"code":"ok"}}');
    throw new Error(`unerwartet: ${url}`);
  };
  Object.assign(process.env, { DATA_REPO: 'x/y', GH_TOKEN: 't', TIKTOK_CLIENT_KEY: 'k', TIKTOK_CLIENT_SECRET: 's', TIKTOK_REFRESH_TOKEN: 'r' });
  await import(`../worker/posten.mjs?${Date.now()}`);
  const s = gh.data().schedules[0];
  assert.equal(s.status, 'published');
  assert.equal(s.publish_id, 'p1');
  assert.equal(gh.data().clips[0].tiktok_video_id, '7451234567890123456');
  assert.equal(tiktokCalls.filter(p => p.endsWith('video/init/')).length, 1);
});
