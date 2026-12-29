# invenio-rdm-mcp: notes for agents

MCP server for InvenioRDM, ported from cyanheads/zenodo-mcp-server onto `@cyanheads/mcp-ts-core`.

## Hard rules (owner's decisions)

- The server must never make a record public or bypass the instance's review and release process. No public-release, sharing-link or access-grant tool. `invenio_publish` publishes **Internal only** and verifies the result; `invenio_set_visibility` switches only between the two internal levels. `invenio_act_on_request` never touches release requests, acts only on community submissions/inclusions, and refuses to accept when the record is public or unreadable.
- Every record in any output carries `visibility_level`; compute it only with `visibilityLevel()` in `src/services/invenio/visibility.ts` (unknown means `restricted`).
- `INVENIO_PUBLIC_ONLY=true` must hide everything that is not public, including drafts and requests.
- No community administration (create, configure, members). No COAR Notify tools in v1.
- No caching of upstream responses (results depend on the user's permissions).
- The token is sent only to `INVENIO_BASE_URL`'s origin; redirects to other origins are refused.
- Write tools (`writeToolDefinitions`) register only when `INVENIO_ENABLE_WRITES=true` and never in public-only mode. All writes go through `DraftWriter` (`src/services/invenio/drafts.ts`): drafts are created Internal and checked, protected keys are refused, public records and their drafts are refused. Destructive steps use the confirm token (`confirm.ts`).
- Hosted mode (`INVENIO_TOKEN_SOURCE=request`): every upstream call uses the caller's own token (`ctx.auth.token`, checked by `token-strategy.ts`), never `INVENIO_TOKEN`; no local-path uploads; confirm tokens are bound to the caller. The server refuses to serve `INVENIO_TOKEN` over open HTTP. The framework hook lives in `patches/` (re-create it with `bun patch` when upgrading mcp-ts-core).
- Uploads: local files only inside `INVENIO_UPLOAD_DIRS` and never hidden; URLs only https to public hosts (`upload-source.ts`).

## Layout

- `src/services/invenio/`: HTTP client (`http.ts`), service, visibility, normalization, identifiers.
- `src/mcp-server/tools/definitions/`: one file per tool; `index.ts` lists them.
- `skills/invenio-guide/`: the usage skill served to clients.
- `tests/`: unit tests with a fake instance (`tests/helpers/fake-invenio.ts`).

## Checks

`bunx tsc --noEmit`, `bunx biome check .`, `bun run lint:mcp`, `bun --bun x vitest run --project unit`. Every `format()` must render every output field (format-parity lint). Declared error reasons need a matching `ctx.fail` or `thrownBy: 'service'`.
