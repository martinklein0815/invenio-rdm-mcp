# Hosting invenio-rdm-mcp on the Droplet (phase 4)

The server runs as its own container next to InvenioRDM, behind the existing nginx and HTTPS, at `https://notify-inbox.info/mcp`. **Each person uses their own InvenioRDM personal access token**, sent with every request as `Authorization: Bearer <token>`. The server checks the token with InvenioRDM and acts with that person's permissions only. There is no shared service token, and the server reads no files from the Droplet's disk.

Sign-in through InvenioRDM OAuth (for claude.ai on the web) is a later step.

## How it is protected

| Layer | What it does |
|:--|:--|
| nginx | HTTPS, only `/mcp` is proxied, no port published on the host |
| Token check | Every request needs a Bearer token that InvenioRDM accepts (`GET /api/user/records`), remembered for 60 s by hash |
| Per-request token | Upstream calls use the caller's token only; `INVENIO_TOKEN` is ignored and the server refuses to start with a shared token over open HTTP |
| Confirm tokens | Publish, accept and discard confirmations are bound to the caller, so one person's token is useless to another |
| Uploads | Local paths are refused in hosted mode; only public https URLs and inline text |
| Server rules | Internal-only publishing, no public release, no sharing, no community admin (as on a Mac) |

## Deploy (needs Martin's written approval in the thread first)

On the Droplet as `deploy`:

```sh
# 1. Code
git clone https://github.com/martinklein0815/invenio-rdm-mcp.git ~/invenio-rdm-mcp   # or git pull
cd ~/invenio-rdm-mcp
docker build -t invenio-rdm-mcp:latest .
docker builder prune -f            # keep the disk from filling up

# 2. Container (on the frontend's network; check the name with `docker network ls`)
cd ~/mk-local-repo
docker compose -f docker-compose.full.yml -f ~/invenio-rdm-mcp/deploy/docker-compose.mcp.yml up -d invenio-mcp
docker compose -f docker-compose.full.yml -f ~/invenio-rdm-mcp/deploy/docker-compose.mcp.yml logs --tail=50 invenio-mcp

# 3. nginx: add deploy/nginx-mcp.conf inside the notify-inbox.info server block of the
#    frontend config, then
docker compose -f docker-compose.full.yml exec frontend nginx -t
docker compose -f docker-compose.full.yml exec frontend nginx -s reload
```

Check:

```sh
curl -s -o /dev/null -w "%{http_code}\n" https://notify-inbox.info/mcp -X POST \
  -H 'Content-Type: application/json' -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"check","version":"1"}}}'
# 401 without a token is correct.
```

Rollback: remove the `location = /mcp` block, reload nginx, and `docker rm -f` the `invenio-mcp` container. InvenioRDM itself is not changed.

## Connect a client

Each person creates a token in InvenioRDM: **Account settings → Applications → New token** (no scopes needed).

**Claude Code**

```sh
claude mcp add --transport http invenio https://notify-inbox.info/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

**Claude Desktop** (`claude_desktop_config.json`, uses `mcp-remote` to add the header)

```json
{
  "mcpServers": {
    "invenio": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://notify-inbox.info/mcp", "--header", "Authorization:${INVENIO_AUTH}"],
      "env": { "INVENIO_AUTH": "Bearer YOUR_TOKEN" }
    }
  }
}
```

Keep the token in the client config only; never paste it into a chat. Revoking it in InvenioRDM cuts off access within a minute.
