/**
 * @fileoverview invenio://instance/deposit-guide — how to fill a draft on this instance:
 * required fields, resource types (read live), visibility levels, and the AI-Readiness
 * custom fields. Tool-only clients get the same through the deposit-dataset skill and
 * invenio_lookup_vocabulary.
 * @module mcp-server/resources/deposit-guide
 */

import { resource } from '@cyanheads/mcp-ts-core';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import { label } from '@/services/invenio/normalize.js';
import { RAI_PROPERTIES } from '../tools/definitions/check-ai-readiness.tool.js';

export const depositGuide = resource('invenio://instance/deposit-guide', {
  name: 'Deposit guide',
  description:
    'How to fill a draft on this InvenioRDM instance: required fields, resource type ids, visibility levels, and the 19 AI-Readiness (rai:*) custom fields.',
  mimeType: 'text/markdown',

  async handler(_params, ctx) {
    const service = getInvenioService();
    const types = await service
      .lookup('/api/vocabularies/resourcetypes', undefined, 1, 100, ctx)
      .then((r) => r.hits.map((h) => `- \`${String(h.id)}\`: ${label(h.title) ?? String(h.id)}`))
      .catch(() => ['- (could not be read; use invenio_lookup_vocabulary resource_types)']);
    return [
      `# Deposit guide for ${service.http.origin}`,
      '',
      '## Required before publishing',
      '- title',
      '- resource_type (id from the list below; default dataset)',
      '- publication_date (YYYY-MM-DD)',
      '- creators: at least one, by ORCID (name and affiliation come from the names vocabulary) or "Family, Given"',
      '',
      '## Recommended',
      '- description (plain text), license (e.g. cc-by-4.0), keywords, version (N.N.N), funding (metadata.funding with funder ROR and award), related_identifiers (e.g. a paper that describes the data)',
      '',
      '## Visibility',
      "Drafts made through this server are always Internal: `internal` (record and files for every signed-in user once published) or `internal_files_restricted` (files for the owner and named people only). Public release happens only through the instance's review and release process, never through this server. Publishing happens in the web UI.",
      '',
      '## AI-Readiness fields (custom_fields)',
      'Set with invenio_update_draft custom_fields, as plain text. Mark guesses with "Assumption:" at the start.',
      ...RAI_PROPERTIES.map((p) => `- \`rai:${p}\``),
      '',
      '## Resource types',
      ...types,
      '',
    ].join('\n');
  },
});
