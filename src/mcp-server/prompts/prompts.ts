/**
 * @fileoverview Slash-command prompts for clients that show prompts but not skills.
 * Each one starts the matching skill's workflow.
 * @module mcp-server/prompts/prompts
 */

import { prompt, z } from '@cyanheads/mcp-ts-core';

const say = (text: string) => [{ role: 'user' as const, content: { type: 'text' as const, text } }];

export const depositPrompt = prompt('deposit', {
  title: 'Deposit a dataset',
  description:
    'Deposit files as an Internal draft, then publish internally or submit to a community when you say so.',
  args: z.object({
    what: z
      .string()
      .optional()
      .describe('What to deposit, e.g. file paths or a short description.'),
  }),
  generate: (args) =>
    say(
      `Help me deposit ${args.what ? `this: ${args.what}` : 'a dataset'} in InvenioRDM. Follow the deposit-dataset skill: ask me for anything missing, create an Internal draft, upload only the files I name, fix validation problems, and show me a preview. Publish (Internal only) or submit to a community only after I say so.`,
    ),
});

export const aiReadyPrompt = prompt('ai-ready', {
  title: 'Make a record AI-ready',
  description: 'Fill the 19 AI-Readiness fields of a draft from its files, then check the exports.',
  args: z.object({ record: z.string().describe('Record id of the draft, e.g. ey6z3-3n645.') }),
  generate: (args) =>
    say(
      `Make record ${args.record} AI-ready. Follow the make-ai-ready skill: check where it stands, read its description and files, propose values for the missing AI-Readiness fields (mark guesses with "Assumption:"), and write them only after I approve.`,
    ),
});

export const reviewInboxPrompt = prompt('review-inbox', {
  title: 'Review my community inbox',
  description:
    'Summarise open community submissions and inclusion requests and suggest what to do with each.',
  args: z.object({
    community: z.string().optional().describe('Community slug to limit the review to.'),
  }),
  generate: (args) =>
    say(
      `Review my open community requests${args.community ? ` for ${args.community}` : ''}. Follow the curate-community skill: summarise each request and record in a table with its visibility level and what is missing, suggest accept, ask for changes or decline, and act on a request only after I decide.`,
    ),
});
