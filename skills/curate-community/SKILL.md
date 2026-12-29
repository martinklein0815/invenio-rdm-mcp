---
name: curate-community
description: Triage open community submissions and inclusion requests with the invenio_* tools - summarise each, flag missing fields, then accept, decline or comment. Use when a curator asks to review their community inbox.
license: Apache-2.0
metadata:
  author: "Martin Klein"
  version: "0.1"
---

## Scope

For community curators. InvenioRDM decides who may act on a request; this server adds limits: it acts only on community submissions and inclusions, never on public-release requests, never on invitations or membership, and never accepts a request about a public record. Read `invenio-guide` first.

## Steps

1. **List the inbox**: `invenio_list_requests` with `is_open: true` (and `type: community-submission` or `community-inclusion`).
2. **Review each request**: `invenio_get_request` for the conversation, then `invenio_get_record` on its record (`draft: true` for a submission) and `invenio_check_ai_readiness` when the community expects AI-ready data. Note the visibility level, missing required or recommended fields, files, and anything that conflicts with the community's scope.
3. **Report a table to the user**: request, record title, level, what is missing, your suggestion (accept, ask for changes, decline). Do not act yet.
4. **Act only on the user's decision, one request at a time**:
   - Ask for changes: `invenio_act_on_request` with `action: comment` and a short, specific message.
   - Decline: `action: decline` with a comment giving the reason.
   - Accept: `action: accept` without a token returns a preview; show it, and call again with `confirm_token` only after the user agrees. Accepting a submission publishes the record as it stands (Internal).
5. Summarise what was done.

## Gates

- Never accept in bulk or without the user's yes for that request.
- A refused accept (`record_not_verifiable`, `release_request_refused`, `request_type_not_supported`) goes to the web UI; do not look for another way.
