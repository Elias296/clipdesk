// GitHub Action "tiktok-verbinden": tauscht den Code aus dem TikTok-Login gegen Tokens.
import { clipdesk, connectWithCode, env } from './tiktok.mjs';

const tiktok = await connectWithCode(env('CODE'), env('TIKTOK_REDIRECT_URI'));
const creator = await tiktok.creatorInfo();
await clipdesk().mutate('TikTok verbunden', d => { d.tiktok = { ...tiktok.account, creator, checked_at: new Date().toISOString() }; });
console.log('TikTok verbunden.');
