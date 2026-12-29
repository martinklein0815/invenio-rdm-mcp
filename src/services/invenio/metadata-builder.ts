/**
 * @fileoverview Turns the draft tools' simple inputs (creators by ORCID or name, keywords,
 * a license id, plain-text description) into InvenioRDM metadata. People given by ORCID
 * are completed from the instance's names vocabulary.
 * @module services/invenio/metadata-builder
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { quotePhrase } from './identifiers.js';
import type { InvenioService } from './invenio-service.js';
import type { RawRecord } from './normalize.js';

export interface CreatorInput {
  affiliations?: string[] | undefined;
  name?: string | undefined;
  orcid?: string | undefined;
  organization?: boolean | undefined;
  role?: string | undefined;
}

export interface SimpleMetadata {
  creators?: CreatorInput[] | undefined;
  description?: string | undefined;
  keywords?: string[] | undefined;
  license?: string | undefined;
  publication_date?: string | undefined;
  publisher?: string | undefined;
  resource_type?: string | undefined;
  title?: string | undefined;
  version?: string | undefined;
}

const ORCID = /^(?:https?:\/\/orcid\.org\/)?(\d{4}-\d{4}-\d{4}-\d{3}[\dX])$/i;
const ROR = /^(?:https?:\/\/ror\.org\/)?(0[a-z0-9]{6}\d{2})$/i;

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Plain text to the HTML InvenioRDM stores: one <p> per blank-line-separated paragraph. */
export function textToHtml(text: string): string {
  return text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function affiliation(value: string): RawRecord {
  const ror = value.trim().match(ROR);
  return ror?.[1] ? { id: ror[1].toLowerCase() } : { name: value.trim() };
}

function splitName(name: string): { family_name: string; given_name?: string } {
  const trimmed = name.trim();
  if (trimmed.includes(',')) {
    const [family = '', ...rest] = trimmed.split(',');
    const given = rest.join(',').trim();
    return { family_name: family.trim(), ...(given ? { given_name: given } : {}) };
  }
  const parts = trimmed.split(/\s+/);
  if (parts.length === 1) return { family_name: trimmed };
  const family = parts.pop() ?? trimmed;
  return { family_name: family, given_name: parts.join(' ') };
}

export interface BuiltCreators {
  creators: RawRecord[];
  notes: string[];
}

/**
 * Builds creator entries. An ORCID is looked up in the names vocabulary (name and
 * affiliations from there unless given); a name alone becomes a personal creator
 * ("Family, Given" or "Given Family"); `organization: true` makes an organizational one.
 */
export async function buildCreators(
  service: InvenioService,
  inputs: CreatorInput[],
  ctx: Context,
): Promise<BuiltCreators> {
  const creators: RawRecord[] = [];
  const notes: string[] = [];
  for (const [i, c] of inputs.entries()) {
    const role = c.role ? { role: { id: c.role } } : {};
    const givenAffs = c.affiliations?.length ? c.affiliations.map(affiliation) : undefined;
    if (c.organization) {
      if (!c.name) {
        notes.push(`creator ${i + 1}: organization without a name was skipped`);
        continue;
      }
      creators.push({
        person_or_org: { type: 'organizational', name: c.name.trim() },
        ...role,
        ...(givenAffs ? { affiliations: givenAffs } : {}),
      });
      continue;
    }
    const orcid = c.orcid?.trim().match(ORCID)?.[1]?.toUpperCase();
    if (c.orcid && !orcid) notes.push(`creator ${i + 1}: "${c.orcid}" is not an ORCID; ignored`);
    let fromVocab: RawRecord | undefined;
    if (orcid) {
      const found = await service.lookup(
        '/api/names',
        `identifiers.identifier:${quotePhrase(orcid)}`,
        1,
        1,
        ctx,
      );
      fromVocab = found.hits[0];
      if (!fromVocab) notes.push(`creator ${i + 1}: ORCID ${orcid} is not in the names vocabulary`);
    }
    const nameParts = c.name
      ? splitName(c.name)
      : fromVocab
        ? {
            family_name: String(fromVocab.family_name ?? fromVocab.name ?? ''),
            ...(fromVocab.given_name ? { given_name: String(fromVocab.given_name) } : {}),
          }
        : undefined;
    if (!nameParts?.family_name) {
      notes.push(`creator ${i + 1}: no name given or found; skipped`);
      continue;
    }
    const vocabAffs: RawRecord[] | undefined = Array.isArray(fromVocab?.affiliations)
      ? fromVocab.affiliations.flatMap((a: RawRecord): RawRecord[] =>
          a?.id ? [{ id: String(a.id) }] : a?.name ? [{ name: String(a.name) }] : [],
        )
      : undefined;
    const affs = givenAffs ?? (vocabAffs?.length ? vocabAffs : undefined);
    creators.push({
      person_or_org: {
        type: 'personal',
        ...nameParts,
        ...(orcid ? { identifiers: [{ scheme: 'orcid', identifier: orcid }] } : {}),
      },
      ...role,
      ...(affs ? { affiliations: affs } : {}),
    });
  }
  return { creators, notes };
}

/** Metadata from the simple inputs; keys that were not given are left out. */
export async function buildMetadata(
  service: InvenioService,
  input: SimpleMetadata,
  ctx: Context,
): Promise<{ metadata: RawRecord; notes: string[] }> {
  const metadata: RawRecord = {};
  let notes: string[] = [];
  if (input.title !== undefined) metadata.title = input.title;
  if (input.resource_type !== undefined) metadata.resource_type = { id: input.resource_type };
  if (input.publication_date !== undefined) metadata.publication_date = input.publication_date;
  if (input.description !== undefined) metadata.description = textToHtml(input.description);
  if (input.version !== undefined) metadata.version = input.version;
  if (input.publisher !== undefined) metadata.publisher = input.publisher;
  if (input.license !== undefined) metadata.rights = [{ id: input.license }];
  if (input.keywords !== undefined) metadata.subjects = input.keywords.map((k) => ({ subject: k }));
  if (input.creators !== undefined) {
    const built = await buildCreators(service, input.creators, ctx);
    metadata.creators = built.creators;
    notes = built.notes;
  }
  return { metadata, notes };
}
