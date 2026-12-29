# invenio-rdm-mcp

An [MCP](https://modelcontextprotocol.io) server for an [InvenioRDM](https://inveniosoftware.org/products/rdm/) repository. It lets an AI assistant such as Claude search and read records, files and exports as **you** (with your personal access token), while keeping internal content clearly marked as internal.

Built on [cyanheads/zenodo-mcp-server](https://github.com/cyanheads/zenodo-mcp-server) (Apache-2.0) and its [`@cyanheads/mcp-ts-core`](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) framework. See [NOTICE](NOTICE).

> **Status: phase 4 (hosted mode built, not yet deployed).** Read tools, plus optional write tools (off unless `INVENIO_ENABLE_WRITES=true`): drafts, files, **Internal-only** publishing, community submission and request actions. No tool can make anything public, share, grant access, delete a published record, administer a community, or act on a public-release request.

## Visibility levels

Every record the server returns carries a `visibility_level`, computed from the record's access settings and the instance's internal-visibility custom field (default `pnnl_visibility`):

| Level | Meaning |
|:--|:--|
| `public` | Approved for public release (record access is public) |
| `internal` | Restricted record with field `all`: every signed-in user |
| `internal_files_restricted` | Field `metadata`: metadata to signed-in users, files restricted |
| `restricted` | Anything else: owner and named people only |

The level is computed conservatively: a missing or unknown value is treated as `restricted`, never as more visible. Searches with a `visibility_level` filter add a query clause **and** re-check every hit, so a mismatching hit is never returned (`dropped` counts them).

With `INVENIO_PUBLIC_ONLY=true` the server serves only public records: drafts, internal and restricted records, and requests are refused.

The server never makes anything public and offers no way around the instance's review and release process; there is no sharing, access-grant or public-release tool, by design.

## Tools

| Tool | What it does |
|:--|:--|
| `invenio_describe_instance` | Checks the token, counts records per level, lists available export formats |
| `invenio_search_records` | Search published records, your own records and drafts (`mine`), or one community, with filters |
| `invenio_get_record` | Full record (or draft) by id, DOI or URL; optional formatted citation |
| `invenio_list_versions` | All versions of a record |
| `invenio_list_files` | File manifest, or the members of a ZIP file |
| `invenio_read_file` | Read part of a text file or ZIP member |
| `invenio_lookup_vocabulary` | Communities, names, affiliations, funders, awards, subjects, licenses, resource types, languages |
| `invenio_export_record` | Croissant, FAIR², Genesis data card, DataCite, DCAT, schema.org, BibTeX and more |
| `invenio_check_ai_readiness` | AI-Readiness (RAI) fields, data-card capabilities, Croissant shape check |
| `invenio_get_stats` | Views and downloads |
| `invenio_list_requests`, `invenio_get_request` | Your community submission and inclusion requests, with comments |

### Write tools (only with `INVENIO_ENABLE_WRITES=true`)

| Tool | What it does |
|:--|:--|
| `invenio_create_draft` | New draft, always Internal; creators by ORCID are completed from the names vocabulary |
| `invenio_update_draft` | Change only the fields given (incl. AI-Readiness `rai:*` custom fields); access and visibility cannot change |
| `invenio_edit_record` | Open an edit draft of a published record |
| `invenio_new_version` | Start a new version (Internal), optionally importing the previous files |
| `invenio_reserve_doi` | Reserve a DOI on a draft |
| `invenio_upload_file` | Upload a local file (inside `INVENIO_UPLOAD_DIRS`), a public https URL, or inline text |
| `invenio_delete_draft_file` | Remove a file from a draft |
| `invenio_discard_draft` | Discard a draft, in two steps: preview + confirm token |
| `invenio_set_visibility` | Switch a draft between `internal` and `internal_files_restricted` (nothing else) |
| `invenio_publish` | Publish a draft **as Internal**, in two steps; the record is read back and checked |
| `invenio_submit_to_community` | Submit a draft for community review, or request inclusion of a published record |
| `invenio_act_on_request` | Accept (two steps), decline, cancel or comment on community submissions and inclusions |

Rules the server enforces on top of InvenioRDM's own permission checks:

- New drafts and new versions are Internal (`internal` or `internal_files_restricted`), and the server checks the level the instance returns.
- `access`, `pids`, `files` and the visibility custom field cannot be set through `metadata` or `custom_fields`.
- Public records, and drafts of them, are read-only: every draft tool refuses them.
- Local uploads only from folders in `INVENIO_UPLOAD_DIRS`, never hidden files; URL uploads only over https from public hosts (each redirect re-checked, no credentials sent).
- `invenio_publish` sets the draft to its internal level (a restricted draft becomes `internal`), publishes, reads the record back, and reports a failure if it is not Internal. There is no public-release tool.
- `invenio_act_on_request` never acts on public-release requests, handles only community submissions and inclusions (invitations and membership stay in the web UI), and refuses to accept when the record is public or cannot be read.
- Confirm tokens (publish, accept, discard) are bound to the item and its revision and expire after 10 minutes.

### Skills and resources

`invenio-guide` explains the tools and visibility levels, `deposit-dataset` walks through a deposit, `make-ai-ready` fills the 19 AI-Readiness fields, `curate-community` triages a community inbox, and `portfolio-report` reports a person's, funder's or community's records. The `invenio://instance/deposit-guide` resource lists required fields, resource types and the `rai:*` fields. With writes on, the prompts `/deposit`, `/ai-ready` and `/review-inbox` start those workflows.

## Setup (Claude Desktop, stdio)

Requires [Bun](https://bun.sh) 1.4+ (or Node.js 24+).

```sh
git clone https://github.com/martinklein0815/invenio-rdm-mcp.git
cd invenio-rdm-mcp
bun install
bun run build
```

Create a personal access token in InvenioRDM (Account settings → Applications → New token, no scopes needed), then add the server to Claude Desktop's `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "invenio": {
      "command": "bun",
      "args": ["/path/to/invenio-rdm-mcp/dist/index.js"],
      "env": {
        "INVENIO_BASE_URL": "https://notify-inbox.info",
        "INVENIO_TOKEN": "paste-your-token-here",
        "INVENIO_ENABLE_WRITES": "true",
        "INVENIO_UPLOAD_DIRS": "/Users/you/Desktop/Claude/InvenioRDM"
      }
    }
  }
}
```

Leave out `INVENIO_ENABLE_WRITES` (or set it to `false`) for a read-only install. Keep the token in this config file only; never commit it or paste it into a chat.

## Hosted mode (shared server, each person's own token)

With `MCP_TRANSPORT_TYPE=http` and `INVENIO_TOKEN_SOURCE=request`, every request must carry the caller's own InvenioRDM token as `Authorization: Bearer <token>`; the server checks it with InvenioRDM and acts with that person's permissions only. Local-path uploads are refused, and the server will not start if it would serve a single `INVENIO_TOKEN` over unauthenticated HTTP. Deployment and client setup: [docs/deploy-droplet.md](docs/deploy-droplet.md).

This uses a small patch to `@cyanheads/mcp-ts-core` (in `patches/`, applied by `bun install`) that lets the server register its own token check.

## Configuration

| Variable | Default | Purpose |
|:--|:--|:--|
| `INVENIO_BASE_URL` | (required) | Instance URL; every request stays on this origin, redirects elsewhere are refused |
| `INVENIO_TOKEN` | (none) | Personal access token; without it only public records are visible |
| `INVENIO_PUBLIC_ONLY` | `false` | Serve public records only |
| `INVENIO_VISIBILITY_FIELD` | `pnnl_visibility` | Custom field holding the internal level |
| `INVENIO_TIMEOUT_MS` | `30000` | Per-request timeout |
| `INVENIO_TOKEN_SOURCE` | `config` | `request` = hosted mode: each HTTP request brings its caller's own token |
| `INVENIO_ENABLE_WRITES` | `false` | Register the draft and file tools (ignored in public-only mode) |
| `INVENIO_UPLOAD_DIRS` | (none) | Comma-separated folders local files may be uploaded from; empty turns local uploads off |
| `INVENIO_MAX_UPLOAD_BYTES` | `5368709120` | Largest upload (5 GiB) |
| `INVENIO_UPLOAD_TIMEOUT_MS` | `3600000` | Time budget for one upload |

Framework settings (transport, HTTP port, logging) are listed in `.env.example`.

## Development

```sh
bun run devcheck        # type-check, lint, MCP definition lint
bun --bun x vitest run  # tests (use Bun, or Node 24+)
```

Tests use a fake InvenioRDM (`tests/helpers/fake-invenio.ts`); they never call a real instance.

## Roadmap

1. Read-only core
2. Drafts and files: create and edit drafts, upload files (internal only)
3. Publish and collaborate: publish internally, submit to communities you may submit to, act on community requests
4. **Hosted** (this version, deployment pending): run on the Droplet as its own container behind nginx/HTTPS (e.g. notify-inbox.info/mcp), each person signing in with their own InvenioRDM account (OAuth or their own token), never a shared service token

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
