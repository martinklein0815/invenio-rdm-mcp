---
name: portfolio-report
description: Report everything a person, group, funder, award or community has in the InvenioRDM instance, with versions, visibility levels and usage. Use for portfolio, impact or grant reports.
license: Apache-2.0
metadata:
  author: "Martin Klein"
  version: "0.1"
---

## Steps

1. **Pin the identity**: resolve the person (ORCID via `invenio_lookup_vocabulary` `names`), funder (ROR), award (within its funder) or community (slug). Confirm with the user when more than one match fits.
2. **Collect records**: `invenio_search_records` with `creator_orcid`, `funder`, `award` or `community`, paging until `has_more` is false. Decide with the user whether to count records (default, latest versions) or every version (`all_versions: true`).
3. **Add detail where needed**: `invenio_list_versions` for version histories, `invenio_get_stats` for views and downloads (this version and all versions).
4. **Report** a table: title, resource type, publication date, version, visibility level, views, downloads, link. Add totals by resource type and by year.

## Gates

- Group or label rows by visibility level. If the report will leave the organization, include only `public` records and say how many internal ones were left out.
- State the scope (identity, date range, versions counted) above the table; the instance may not hold everything a person or project produced.
