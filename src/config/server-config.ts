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
  });
  return _config;
}

/** Test hook: drop the parsed config so the next call re-reads the environment. */
export function resetServerConfig(): void {
  _config = undefined;
}
