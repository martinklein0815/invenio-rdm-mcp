---
name: deposit-dataset
description: Deposit files as an Internal draft in InvenioRDM with the invenio_* draft tools. Use when the user asks to upload, deposit or archive a dataset, software or paper and the draft tools are available.
license: Apache-2.0
metadata:
  author: "Martin Klein"
  version: "0.1"
---

## What this does and does not do

It builds a complete **draft** and uploads its files. The draft is always Internal. It is **not published**: the user reviews and publishes it in the web UI. Nothing here can make a record public; public release goes through the instance's review and release process. Read `invenio-guide` first for visibility levels.

## Steps

1. **Collect what you need from the user**: which files (absolute paths inside the upload folders, public https URLs, or text you write such as a README), title, a short description, creators, and whether files should be visible to all signed-in users (`internal`) or only the owner (`internal_files_restricted`). Ask once for anything missing; do not invent creators, funding or licenses.
2. **Resolve ids** with `invenio_lookup_vocabulary`: people (`names`, to get their ORCID), affiliations or funders (ROR), awards, license (`licenses`), resource type (`resource_types`). The `invenio://instance/deposit-guide` resource lists required fields and resource types when the client shows resources.
3. **Create the draft** with `invenio_create_draft`: title, resource_type, creators (by `orcid` where known, else `name` as "Family, Given"), description, license, keywords, version, and anything else through `metadata` (funding, related_identifiers, dates). Note the draft id.
4. **Upload files** with `invenio_upload_file`, one call per file. Upload only files the user named. Report each key and size.
5. **Fix validation problems**: the create and update results list `validation_errors`. Correct them with `invenio_update_draft` until the list is empty, or tell the user which ones need their input.
6. **Preview for the user**: show the draft's title, creators, visibility level, files, and the edit URL from the result. Tell them to review and publish it in the web UI. Offer `make-ai-ready` for datasets.

## Gates

- Never upload hidden files, credentials, or files outside what the user named. The server refuses paths outside `INVENIO_UPLOAD_DIRS`; if local uploads are off, say so and offer URL or text uploads.
- A published record changes through `invenio_edit_record` (metadata) or `invenio_new_version` (files); both refuse public records.
- `invenio_discard_draft` deletes a never-published draft and its files. Call it without a token first, show the preview, and pass the token only after the user agrees.
