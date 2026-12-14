# ClipDesk

Story-Clips verwalten, TikTok-Posts planen, Statistiken verfolgen. Läuft komplett auf GitHub:

- **App** (`app/`): statische Seite auf GitHub Pages, https://elias296.github.io/clipdesk/app/
- **Daten** (privat, `Elias296/clipdesk-daten`): `data/clipdesk.json`, `videos/`, `thumbs/` und die GitHub Actions, die zum Termin auf TikTok posten (`posten.yml`, alle 30 Min.), Statistiken holen (`statistiken.yml`, täglich) und TikTok verbinden (`tiktok-verbinden.yml`).
- **Worker** (`worker/`): Node-Skripte, die diese Actions ausführen. `app/core.js` ist der gemeinsame Kern für App, Actions und Codex.

Die App spricht direkt mit der GitHub-API. Auf jedem Gerät wird einmal ein Fine-grained-Token für `clipdesk-daten` eingegeben (Rechte: Contents, Actions, Secrets jeweils Lesen und Schreiben); er bleibt nur auf dem Gerät.

Secrets im Daten-Repo: `CLIPDESK_TOKEN` (derselbe Token), `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `TIKTOK_REFRESH_TOKEN` (setzt die Action beim Verbinden selbst).

Tests: `npm test`
