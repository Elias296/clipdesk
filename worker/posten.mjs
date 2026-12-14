// GitHub Action "posten": übergibt fällige, bestätigte Termine an TikTok und fragt den Status
// übergebener Posts ab. Läuft alle 30 Minuten (Gruppe "tiktok", nie parallel).
import { clipdesk, connectWithRefreshToken } from './tiktok.mjs';
import { fullCaption } from '../app/core.js';

// Cron-Läufe kommen bei GitHub oft verspätet; erst nach 3 Stunden gilt ein Termin als verpasst.
const MISS_WINDOW_MS = 3 * 60 * 60 * 1000;
const cd = clipdesk();
const set = (id, fields) => cd.mutate(`Termin ${id}: ${fields.status ?? fields.provider_status}`, d => {
  Object.assign(d.schedules.find(s => s.id === id), fields, { updated_at: new Date().toISOString() });
});

const d = await cd.load();
const now = Date.now();
// Läufe sind serialisiert: ein "publishing" von früher heißt, dass der Lauf abgebrochen ist.
for (const s of d.schedules.filter(x => x.status === 'publishing')) {
  await set(s.id, { status: 'failed', error: 'Übergabe wurde unterbrochen. Prüfe in TikTok, ob der Post existiert, bevor du erneut bestätigst.' });
}
const due = d.schedules.filter(s => s.status === 'confirmed' && Date.parse(s.scheduled_at) <= now);
const submitted = d.schedules.filter(s => s.status === 'submitted');
if (due.length === 0 && submitted.length === 0) {
  console.log('Nichts fällig.');
  process.exit(0);
}
if (!d.tiktok) throw new Error('TikTok ist in ClipDesk getrennt, nichts wird gepostet');

const tiktok = await connectWithRefreshToken();
const creator = await tiktok.creatorInfo();
await cd.mutate('TikTok-Konto aktualisiert', dd => { dd.tiktok = { ...tiktok.account, creator, checked_at: new Date().toISOString() }; });

for (const s of due) {
  if (now - Date.parse(s.scheduled_at) > MISS_WINDOW_MS) {
    await set(s.id, { status: 'failed', error: 'Termin verpasst: GitHub hat den Lauf zu spät gestartet. Bitte neu planen und bestätigen.' });
    continue;
  }
  const clip = d.clips.find(c => c.id === s.clip_id);
  if (!creator.privacyLevelOptions.includes(s.privacy_level)) {
    await set(s.id, { status: 'failed', error: `Sichtbarkeit ${s.privacy_level} ist für das Konto nicht mehr erlaubt. Bitte neu bestätigen.` });
    continue;
  }
  await set(s.id, { status: 'publishing' });
  try {
    const bytes = new Uint8Array(await cd.media(clip.file_name));
    const publishId = await tiktok.publishVideo({ bytes, title: fullCaption(clip), privacyLevel: s.privacy_level });
    await set(s.id, { status: 'submitted', publish_id: publishId, provider_status: 'UEBERGEBEN', error: null });
    console.log(`Termin ${s.id} übergeben.`);
  } catch (err) {
    await set(s.id, { status: 'failed', error: `Übergabe fehlgeschlagen: ${err.message}. Prüfe in TikTok, ob der Post existiert, bevor du erneut bestätigst.` });
    console.error(`Termin ${s.id} fehlgeschlagen.`);
  }
}

for (const s of (await cd.load()).schedules.filter(x => x.status === 'submitted')) {
  const st = await tiktok.fetchStatus(s.publish_id);
  if (st.status === 'PUBLISH_COMPLETE') {
    await cd.mutate(`Termin ${s.id}: veröffentlicht`, dd => {
      Object.assign(dd.schedules.find(x => x.id === s.id), { status: 'published', provider_status: st.status, updated_at: new Date().toISOString() });
      if (st.postIds.length > 0) dd.clips.find(c => c.id === s.clip_id).tiktok_video_id = String(st.postIds[0]);
    });
  } else if (st.status === 'FAILED') {
    await set(s.id, { status: 'failed', provider_status: st.status, error: `TikTok meldet Fehler: ${st.failReason}` });
  } else if (st.status !== s.provider_status) {
    await set(s.id, { provider_status: st.status });
  }
}
