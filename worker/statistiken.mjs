// GitHub Action "statistiken": holt Aufrufe, Likes, Kommentare, Shares über die Display API.
import { clipdesk, connectWithRefreshToken } from './tiktok.mjs';

const cd = clipdesk();
const d = await cd.load();
if (!d.tiktok) throw new Error('TikTok ist in ClipDesk getrennt');
const clips = d.clips.filter(c => c.tiktok_video_id);
if (clips.length === 0) {
  console.log('Keine Clips mit zugeordnetem TikTok-Post.');
  process.exit(0);
}
const tiktok = await connectWithRefreshToken();
if (!tiktok.account.scopes.includes('video.list')) throw new Error('Berechtigung video.list fehlt');
const byId = new Map((await tiktok.queryVideos(clips.map(c => c.tiktok_video_id))).map(v => [String(v.id), v]));
const ts = new Date().toISOString();
await cd.mutate('Statistiken von TikTok', dd => {
  for (const c of clips) {
    const v = byId.get(c.tiktok_video_id);
    if (!v) continue;
    dd.metrics.push({ id: dd.nextId.metric++, clip_id: c.id, views: v.view_count, likes: v.like_count, comments: v.comment_count, shares: v.share_count, source: 'TikTok Display API', recorded_at: ts });
  }
});
console.log(`${byId.size} von ${clips.length} Videos aktualisiert.`);
