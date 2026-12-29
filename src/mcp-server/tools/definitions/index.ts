/**
 * @fileoverview Barrel of every tool definition the server registers.
 * @module mcp-server/tools/definitions
 */

import { checkAiReadiness } from './check-ai-readiness.tool.js';
import { describeInstance } from './describe-instance.tool.js';
import { deleteDraftFile, uploadFile } from './draft-files.tool.js';
import {
  createDraft,
  discardDraft,
  editRecord,
  newVersion,
  reserveDoi,
  updateDraft,
} from './drafts.tool.js';
import { exportRecord } from './export-record.tool.js';
import { getRecord } from './get-record.tool.js';
import { getStats } from './get-stats.tool.js';
import { listFiles } from './list-files.tool.js';
import { listVersions } from './list-versions.tool.js';
import { lookupVocabulary } from './lookup-vocabulary.tool.js';
import { actOnRequest, publishRecord, setVisibility, submitToCommunity } from './publish.tool.js';
import { readFile } from './read-file.tool.js';
import { getRequest, listRequests } from './requests.tool.js';
import { searchRecords } from './search-records.tool.js';

export const allToolDefinitions = [
  describeInstance,
  searchRecords,
  getRecord,
  listVersions,
  listFiles,
  readFile,
  lookupVocabulary,
  exportRecord,
  checkAiReadiness,
  getStats,
  listRequests,
  getRequest,
];

/** Draft and file tools, registered only when writes are enabled (never in public-only mode). */
export const writeToolDefinitions = [
  createDraft,
  updateDraft,
  editRecord,
  newVersion,
  reserveDoi,
  uploadFile,
  deleteDraftFile,
  discardDraft,
  setVisibility,
  publishRecord,
  submitToCommunity,
  actOnRequest,
];
