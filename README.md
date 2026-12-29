# invenio-rdm-mcp

An [MCP](https://modelcontextprotocol.io) server for an [InvenioRDM](https://inveniosoftware.org/products/rdm/) repository. It lets an AI assistant such as Claude search and read records, files and exports as **you** (with your personal access token), while keeping internal content clearly marked as internal.

Built on [cyanheads/zenodo-mcp-server](https://github.com/cyanheads/zenodo-mcp-server) (Apache-2.0) and its [`@cyanheads/mcp-ts-core`](https://www.npmjs.com/package/@cyanheads/mcp-ts-core) framework. See [NOTICE](NOTICE).

> **Status: phase 1, read-only.** No tool in this version can create, edit, publish, share, release or delete anything.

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

The `invenio-guide` skill (in `skills/`) explains how to use them together.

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
        "INVENIO_TOKEN": "paste-your-token-here"
      }
    }
  }
}
```

Keep the token in this config file only; never commit it or paste it into a chat.

## Configuration

| Variable | Default | Purpose |
|:--|:--|:--|
| `INVENIO_BASE_URL` | (required) | Instance URL; every request stays on this origin, redirects elsewhere are refused |
| `INVENIO_TOKEN` | (none) | Personal access token; without it only public records are visible |
| `INVENIO_PUBLIC_ONLY` | `false` | Serve public records only |
| `INVENIO_VISIBILITY_FIELD` | `pnnl_visibility` | Custom field holding the internal level |
| `INVENIO_TIMEOUT_MS` | `30000` | Per-request timeout |

Framework settings (transport, HTTP port, logging) are listed in `.env.example`.

## Development

```sh
bun run devcheck        # type-check, lint, MCP definition lint
bun --bun x vitest run  # tests (use Bun, or Node 24+)
```

Tests use a fake InvenioRDM (`tests/helpers/fake-invenio.ts`); they never call a real instance.

## Roadmap

1. **Read-only core** (this version)
2. Drafts and files: create and edit drafts, upload files (internal only)
3. Publish internally, submit to communities you are allowed to publish in
4. Hosted HTTP server with OAuth for colleagues

## License

Apache-2.0. See [LICENSE](LICENSE) and [NOTICE](NOTICE).
