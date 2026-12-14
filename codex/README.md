# ClipDesk für Codex

MCP-Server, mit dem Codex ClipDesk bedient. Er arbeitet direkt mit dem privaten Daten-Repo auf GitHub, der Laptop-Server wird nicht mehr gebraucht.

Einrichten (einmalig, im Ordner `codex`): `npm install`

In `~/.codex/config.toml`:

```toml
[mcp_servers.clipdesk]
command = "node"
args = ["C:\\Users\\elias\\Downloads\\clipdesk\\clipdesk-github\\codex\\server.js"]
env = { CLIPDESK_GITHUB_TOKEN = "github_pat_…" }
```

Der Token ist derselbe Fine-grained-Token wie in der App.
