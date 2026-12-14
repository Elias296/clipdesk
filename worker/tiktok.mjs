// Offizielle TikTok-APIs für die GitHub Actions im Daten-Repo: Login Kit (Token),
// Content Posting API (Direct Post), Display API. Der Refresh-Token liegt als Repo-Secret
// TIKTOK_REFRESH_TOKEN und wird nach jeder Erneuerung dort aktualisiert.
import { execFileSync } from 'node:child_process';
import { createGitHub, createClipDesk } from '../app/core.js';

const API = 'https://open.tiktokapis.com';
const SINGLE_CHUNK_MAX = 64 * 1024 * 1024;
const CHUNK_SIZE = 10 * 1024 * 1024;

export function env(name) {
  const v = process.env[name];
  if (!v) throw new Error(`Umgebungsvariable fehlt: ${name}`);
  return v;
}

export function clipdesk() {
  return createClipDesk(createGitHub({ repo: env('DATA_REPO'), token: env('GH_TOKEN') }));
}

// TikTok-Post-IDs sind 64-Bit-Zahlen und würden als JS-Number gerundet: als Text übernehmen.
const parseJsonKeepBigInts = text => JSON.parse(text, (key, value, ctx) => (
  typeof value === 'number' && !Number.isSafeInteger(value) && /^-?\d+$/.test(ctx.source) ? ctx.source : value));

async function tokenRequest(params) {
  const res = await fetch(`${API}/v2/oauth/token/`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: env('TIKTOK_CLIENT_KEY'), client_secret: env('TIKTOK_CLIENT_SECRET'), ...params }),
  });
  const body = await res.json();
  if (!res.ok || body.error) throw new Error(`TikTok-Anmeldung fehlgeschlagen: ${body.error_description || body.error || res.status}`);
  return body;
}

function saveRefreshToken(token) {
  execFileSync('gh', ['secret', 'set', 'TIKTOK_REFRESH_TOKEN', '--repo', env('DATA_REPO')], { input: token, stdio: ['pipe', 'inherit', 'inherit'] });
  process.env.TIKTOK_REFRESH_TOKEN = token;
}

// Erst nach erfolgreichem Token-Abruf entsteht ein nutzbarer Client.
async function clientFrom(tokenBody) {
  if (tokenBody.refresh_token !== process.env.TIKTOK_REFRESH_TOKEN) saveRefreshToken(tokenBody.refresh_token);
  const accessToken = tokenBody.access_token;

  async function api(pathAndQuery, body) {
    const res = await fetch(`${API}${pathAndQuery}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify(body ?? {}),
    });
    const json = parseJsonKeepBigInts(await res.text());
    if (!res.ok || json.error?.code !== 'ok') throw new Error(`TikTok-API ${pathAndQuery}: ${json.error?.code} ${json.error?.message ?? res.status}`);
    return json.data;
  }

  return {
    account: {
      open_id: tokenBody.open_id,
      scopes: tokenBody.scope.split(','),
      refresh_expires_at: new Date(Date.now() + tokenBody.refresh_expires_in * 1000).toISOString(),
    },
    async creatorInfo() {
      const d = await api('/v2/post/publish/creator_info/query/');
      return { nickname: d.creator_nickname, username: d.creator_username, privacyLevelOptions: d.privacy_level_options, maxVideoDurationS: d.max_video_post_duration_sec };
    },
    async publishVideo({ bytes, title, privacyLevel }) {
      const size = bytes.length;
      const chunkSize = size <= SINGLE_CHUNK_MAX ? size : CHUNK_SIZE;
      const chunkCount = Math.floor(size / chunkSize);
      const init = await api('/v2/post/publish/video/init/', {
        post_info: { title, privacy_level: privacyLevel },
        source_info: { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: chunkCount },
      });
      for (let i = 0; i < chunkCount; i++) {
        const start = i * chunkSize;
        const end = i === chunkCount - 1 ? size - 1 : start + chunkSize - 1; // letzter Chunk nimmt den Rest
        const res = await fetch(init.upload_url, {
          method: 'PUT',
          headers: { 'Content-Type': 'video/mp4', 'Content-Range': `bytes ${start}-${end}/${size}` },
          body: bytes.subarray(start, end + 1),
        });
        if (!res.ok) throw new Error(`Upload-Chunk ${i + 1}/${chunkCount} fehlgeschlagen: HTTP ${res.status}`);
      }
      return init.publish_id;
    },
    async fetchStatus(publishId) {
      const d = await api('/v2/post/publish/status/fetch/', { publish_id: publishId });
      return { status: d.status, failReason: d.fail_reason ?? null, postIds: d.publicaly_available_post_id ?? [] };
    },
    async queryVideos(videoIds) {
      const fields = 'id,share_url,view_count,like_count,comment_count,share_count';
      const out = [];
      for (let i = 0; i < videoIds.length; i += 20) {
        const d = await api(`/v2/video/query/?fields=${fields}`, { filters: { video_ids: videoIds.slice(i, i + 20) } });
        out.push(...d.videos);
      }
      return out;
    },
  };
}

export const connectWithCode = (code, redirectUri) => tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: redirectUri }).then(clientFrom);
export const connectWithRefreshToken = () => tokenRequest({ grant_type: 'refresh_token', refresh_token: env('TIKTOK_REFRESH_TOKEN') }).then(clientFrom);
