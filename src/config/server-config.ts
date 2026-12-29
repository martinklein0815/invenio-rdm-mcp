/**
 * @fileoverview Server-specific configuration, parsed lazily from the environment.
 * @module config/server-config
 */

import { z } from '@cyanheads/mcp-ts-core';
import { parseEnvConfig } from '@cyanheads/mcp-ts-core/config';

const ServerConfigSchema = z.object({
  baseUrl: z
    .url({ protocol: /^https?$/ })
    .describe(
      'Base URL of the InvenioRDM instance, e.g. https://notify-inbox.info. Every request goes to this origin only.',
    ),
  token: z
    .string()
    .optional()
    .describe(
      'InvenioRDM personal access token of the user the server acts as. Without it, only public records are visible.',
    ),
  publicOnly: z
    .stringbool()
    .default(false)
    .describe(
      'Serve only records whose visibility level is public. For any install that faces people outside the organization.',
    ),
  visibilityField: z
    .string()
    .default('pnnl_visibility')
    .describe(
      'Custom field holding the internal visibility level of a restricted record (values all, metadata, restricted).',
    ),
  timeoutMs: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(120_000)
    .default(30_000)
    .describe('Per-request time budget in milliseconds.'),
  tokenSource: z
    .enum(['config', 'request'])
    .default('config')
    .describe(
      'config: use INVENIO_TOKEN (one user, stdio on their own computer). request: hosted mode, every HTTP request must carry the caller\'s own InvenioRDM token as "Authorization: Bearer <token>"; INVENIO_TOKEN and local uploads are ignored.',
    ),
  enableWrites: z
    .stringbool()
    .default(false)
    .describe(
      'Register the draft and file tools. Off by default, so a read-only install is safe to share. Ignored in public-only mode.',
    ),
  uploadDirs: z
    .string()
    .optional()
    .transform((v) =>
      (v ?? '')
        .split(/[,\n]/)
        .map((d) => d.trim())
        .filter(Boolean),
    )
    .describe(
      'Comma-separated folders invenio_upload_file may read local files from (stdio installs). Empty: local uploads are off.',
    ),
  maxUploadBytes: z.coerce
    .number()
    .int()
    .min(1)
    .default(5 * 1024 ** 3)
    .describe('Largest file invenio_upload_file sends, in bytes (default 5 GiB).'),
  uploadTimeoutMs: z.coerce
    .number()
    .int()
    .min(10_000)
    .default(3_600_000)
    .describe('Time budget for one file upload, in milliseconds (default 1 hour).'),
});

export type ServerConfig = z.infer<typeof ServerConfigSchema>;

let _config: ServerConfig | undefined;

/** Parsed server config. A blank or unsubstituted `${…}` token reads as unset. */
export function getServerConfig(): ServerConfig {
  _config ??= parseEnvConfig(ServerConfigSchema, {
    baseUrl: 'INVENIO_BASE_URL',
    token: 'INVENIO_TOKEN',
    publicOnly: 'INVENIO_PUBLIC_ONLY',
    visibilityField: 'INVENIO_VISIBILITY_FIELD',
    timeoutMs: 'INVENIO_TIMEOUT_MS',
    tokenSource: 'INVENIO_TOKEN_SOURCE',
    enableWrites: 'INVENIO_ENABLE_WRITES',
    uploadDirs: 'INVENIO_UPLOAD_DIRS',
    maxUploadBytes: 'INVENIO_MAX_UPLOAD_BYTES',
    uploadTimeoutMs: 'INVENIO_UPLOAD_TIMEOUT_MS',
  });
  return _config;
}

/** True when the draft and file tools are registered. Public-only mode always wins. */
export function writesEnabled(config: ServerConfig): boolean {
  return config.enableWrites && !config.publicOnly;
}

/** Hosted mode: each request carries its caller's own token. */
export function perRequestTokens(config: ServerConfig): boolean {
  return config.tokenSource === 'request';
}

/** Test hook: drop the parsed config so the next call re-reads the environment. */
export function resetServerConfig(): void {
  _config = undefined;
}
