/**
 * @fileoverview invenio_check_ai_readiness — how AI-ready a record is on an instance
 * with the AI-Readiness fields: which of the 19 Croissant RAI fields are filled, the
 * Genesis data card's six capabilities, and a structural check of the Croissant
 * export. Read-only; it reports gaps and never fills them.
 * @module mcp-server/tools/definitions/check-ai-readiness
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { getInvenioService } from '@/services/invenio/invenio-service.js';
import {
  INVALID_ID_ERROR,
  RECORD_MISS_ERROR,
  UPSTREAM_ERRORS,
  VisibilitySchema,
  visibilityLine,
} from '../common.js';
import { inline } from '../render.js';
import { resolveRecordInput } from '../resolve.js';
import { EXPORT_FORMATS } from './export-record.tool.js';

/** The 19 Croissant RAI 1.0 properties stored as custom_fields["rai:<name>"]. */
export const RAI_PROPERTIES = [
  'dataCollection',
  'dataCollectionType',
  'dataCollectionMissingData',
  'dataCollectionRawData',
  'dataPreprocessingProtocol',
  'personalSensitiveInformation',
  'dataManipulationProtocol',
  'dataImputationProtocol',
  'dataReleaseMaintenancePlan',
  'dataAnnotationProtocol',
  'dataAnnotationPlatform',
  'dataAnnotationAnalysis',
  'annotationsPerItem',
  'annotatorDemographics',
  'machineAnnotationTools',
  'dataUseCases',
  'dataLimitations',
  'dataBiases',
  'dataSocialImpact',
] as const;

const CAPABILITIES = [
  'discoverability',
  'accessibility',
  'interoperability',
  'reusability',
  'governed_use',
  'ai_usability',
] as const;

/** Reads the six capability values from a Genesis data card (YAML or Markdown front matter). */
export function datacardCapabilities(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const cap of CAPABILITIES) {
    const m = text.match(new RegExp(`^\\s*-?\\s*${cap}\\s*:\\s*['"]?([A-Za-z]+)`, 'mi'));
    if (m?.[1]) out[cap] = m[1];
  }
  return out;
}

/** Structural checks of a Croissant JSON-LD export (not a full mlcroissant validation). */
export function croissantChecks(text: string): {
  ok: boolean;
  problems: string[];
  record_sets: number;
} {
  let doc: Record<string, unknown>;
  try {
    doc = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return { ok: false, problems: ['The Croissant export is not valid JSON.'], record_sets: 0 };
  }
  const problems: string[] = [];
  const conforms = JSON.stringify(doc.conformsTo ?? doc['dct:conformsTo'] ?? '');
  if (!doc['@context']) problems.push('No @context.');
  if (!/croissant\/1\./.test(conforms)) problems.push('conformsTo does not name Croissant 1.x.');
  if (!/RAI/.test(conforms))
    problems.push('conformsTo does not name RAI (AI-Readiness fields not exported).');
  for (const key of ['name', 'description', 'license', 'url', 'creator', 'datePublished']) {
    if (doc[key] === undefined || doc[key] === '') problems.push(`Missing ${key}.`);
  }
  const dist = Array.isArray(doc.distribution) ? doc.distribution.length : 0;
  if (!dist) problems.push('No distribution (no public files described).');
  const recordSets = Array.isArray(doc.recordSet) ? doc.recordSet.length : 0;
  return { ok: problems.length === 0, problems, record_sets: recordSets };
}

export const checkAiReadiness = tool('invenio_check_ai_readiness', {
  title: 'Check AI-readiness',
  description:
    'Report how AI-ready a record is: which of the 19 AI-Readiness (Croissant RAI) fields are filled or missing and which are marked as assumptions, the six Yes/No capabilities of its Genesis data card, and a structural check of its Croissant export. Works on a draft for the fields (draft: true); exports need a published record. Reports only; to fill fields, edit the draft.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },
  input: z.object({
    id: z.string().trim().min(1).max(500).describe('Record id, DOI, or record URL.'),
    draft: z
      .boolean()
      .default(false)
      .describe('Check the draft (fields only; exports are skipped).'),
  }),
  output: z.object({
    record_id: z.string().describe('Record id.'),
    visibility_level: VisibilitySchema,
    rai_filled: z.array(z.string()).describe('AI-Readiness fields with a value.'),
    rai_missing: z.array(z.string()).describe('AI-Readiness fields without a value.'),
    rai_assumptions: z.array(z.string()).describe('Filled fields whose text says "Assumption".'),
    datacard_capabilities: z
      .record(z.string(), z.string())
      .describe(
        'Data card capability → Yes/No/Conditional/Unknown; empty when no data card export.',
      ),
    datacard_available: z.boolean().describe('True when the Genesis data card export was read.'),
    croissant_available: z.boolean().describe('True when the Croissant export was read.'),
    croissant_ok: z
      .boolean()
      .describe('True when the Croissant export passed every structural check.'),
    croissant_problems: z
      .array(z.string())
      .describe('Structural problems found in the Croissant export.'),
    croissant_record_sets: z
      .number()
      .describe('Record sets (column descriptions) in the Croissant export.'),
  }),
  errors: [...UPSTREAM_ERRORS, INVALID_ID_ERROR, RECORD_MISS_ERROR],

  async handler(input, ctx) {
    const service = getInvenioService();
    const rec = await resolveRecordInput(service, input.id, input.draft, ctx);
    const cf = (rec.raw.custom_fields ?? {}) as Record<string, unknown>;
    const filled: string[] = [];
    const missing: string[] = [];
    const assumptions: string[] = [];
    for (const p of RAI_PROPERTIES) {
      const v = cf[`rai:${p}`];
      if (typeof v === 'string' && v.trim()) {
        filled.push(p);
        if (/assumption/i.test(v)) assumptions.push(p);
      } else missing.push(p);
    }
    let capabilities: Record<string, string> = {};
    let datacardAvailable = false;
    let croissant = { ok: false, problems: [] as string[], record_sets: 0 };
    let croissantAvailable = false;
    if (!input.draft && rec.raw.is_published) {
      const card = await service.exportRecord(
        rec.recid,
        EXPORT_FORMATS.genesis_datacard_yaml,
        1_000_000,
        ctx,
      );
      if (card.status !== 406 && card.text) {
        datacardAvailable = true;
        capabilities = datacardCapabilities(card.text);
      }
      const cr = await service.exportRecord(rec.recid, EXPORT_FORMATS.croissant, 4_000_000, ctx);
      if (cr.status !== 406 && cr.text) {
        croissantAvailable = true;
        croissant = croissantChecks(cr.text);
      }
    }
    return {
      record_id: rec.recid,
      visibility_level: rec.level,
      rai_filled: filled,
      rai_missing: missing,
      rai_assumptions: assumptions,
      datacard_capabilities: capabilities,
      datacard_available: datacardAvailable,
      croissant_available: croissantAvailable,
      croissant_ok: croissant.ok,
      croissant_problems: croissant.problems,
      croissant_record_sets: croissant.record_sets,
    };
  },

  format: (r) => {
    const lines = [
      visibilityLine(r.visibility_level),
      `**Record:** ${r.record_id}`,
      `**AI-Readiness fields:** ${r.rai_filled.length} of ${r.rai_filled.length + r.rai_missing.length} filled`,
      `**Filled:** ${r.rai_filled.join(', ') || 'none'}`,
      `**Missing:** ${r.rai_missing.join(', ') || 'none'}`,
      `**Marked as assumption:** ${r.rai_assumptions.join(', ') || 'none'}`,
      `**Data card available:** ${r.datacard_available}`,
    ];
    for (const [k, v] of Object.entries(r.datacard_capabilities))
      lines.push(`- ${k}: ${inline(v)}`);
    lines.push(
      `**Croissant available:** ${r.croissant_available} | **Croissant OK:** ${r.croissant_ok} | **Record sets:** ${r.croissant_record_sets}`,
    );
    for (const p of r.croissant_problems) lines.push(`- ${p}`);
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
