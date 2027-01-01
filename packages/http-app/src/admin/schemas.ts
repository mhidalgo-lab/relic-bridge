// SPDX-License-Identifier: Apache-2.0
// Admin API request/response schemas (P2-09). Requests are strict (unknown fields are refused, so a misspelt field
// never silently does nothing); responses document what is returned and never include key material or token hashes.
import { z } from '@hono/zod-openapi';

// ---------------------------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------------------------

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string().openapi({ description: 'Stable error code (`invalid_request`, `not_found`, …).' }),
      message: z.string().openapi({ description: 'Human-readable; never echoes submitted values.' }),
      field: z.string().optional().openapi({ description: 'The input field at fault, when there is one.' }),
      detail: z
        .string()
        .optional()
        .openapi({ description: 'Extra stable code, e.g. the `RB_*` code New Relic answered with.' }),
    }),
  })
  .openapi('Error');

const ID_RE = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Path `{id}`: any id-shaped value; a well-formed id of the wrong kind is simply not found. */
export const IdParam = z.strictObject({
  id: z
    .string()
    .regex(ID_RE)
    .openapi({ param: { name: 'id', in: 'path' }, example: 'prj_0123456789abcdef0123456789abcdef' }),
});

const idRef = (description: string) => z.string().regex(ID_RE).openapi({ description });

const limitQuery = z.coerce
  .number()
  .int()
  .min(1)
  .max(200)
  .optional()
  .openapi({ description: 'Page size, 1-200 (default 50).', type: 'integer' });
const cursorQuery = z
  .string()
  .max(200)
  .optional()
  .openapi({ description: '`nextCursor` from the previous page.' });

export const PageQuery = z.strictObject({ limit: limitQuery, cursor: cursorQuery });

const timestamp = (description: string) =>
  z
    .number()
    .int()
    .openapi({ description: `${description} (epoch ms)` });
const nullableTimestamp = (description: string) =>
  z
    .number()
    .int()
    .nullable()
    .openapi({ description: `${description} (epoch ms, null = none)` });

const warnings = z.array(z.string()).openapi({
  description: 'Non-fatal notes about the change (e.g. parts of a grant the project does not allow).',
});

const accountId = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const accountIds = z.array(accountId).min(1).max(1000);
const toolNames = z.array(z.string().min(1).max(64)).min(1).max(200);
/**
 * Control characters (C0, DEL, C1), line/paragraph separators and bidi overrides/isolates. Names are printed by the
 * CLI and the admin panel, so they must not move the cursor, colour a terminal or reorder the text around them.
 */
function hasUnsafeChar(value: string): boolean {
  for (const ch of value) {
    const c = ch.codePointAt(0) as number;
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f) || c === 0x2028 || c === 0x2029) return true;
    if ((c >= 0x202a && c <= 0x202e) || (c >= 0x2066 && c <= 0x2069)) return true;
  }
  return false;
}
const text = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((v) => !hasUnsafeChar(v), 'must not contain control or bidi characters')
    .refine((v) => v.trim() !== '', 'must not be blank');
const label = text(100);
const region = z.enum(['US', 'EU', 'JP']);

const LimitsSchema = z
  .strictObject({
    maxLimit: z.number().int().positive().optional(),
    maxWindowDays: z.number().int().positive().optional(),
    rawNrql: z.boolean().optional(),
    maxResponseBytes: z.number().int().positive().optional(),
    eventTypes: z
      .strictObject({
        allow: z.array(z.string().min(1).max(255)).max(200).optional(),
        deny: z.array(z.string().min(1).max(255)).max(200).optional(),
      })
      .optional(),
  })
  .openapi('Limits', { description: 'Query limits; absent fields fall back to the defaults.' });

const RateLimitSchema = z
  .strictObject({
    requests: z.number().int().min(1).max(1_000_000),
    perSeconds: z.number().int().min(1).max(86_400),
  })
  .openapi('RateLimit');

const quotaCap = z.number().int().min(1).max(1_000_000_000_000_000);

const QuotaPeriodSchema = z
  .strictObject({
    queries: quotaCap
      .optional()
      .openapi({ description: 'Real NerdGraph calls per period (cache hits are free).' }),
    inspectedEvents: quotaCap
      .optional()
      .openapi({ description: 'Events New Relic reports as inspected by NRQL queries per period.' }),
  })
  .refine((p) => p.queries !== undefined || p.inspectedEvents !== undefined, 'name at least one cap')
  .openapi('QuotaPeriod');

/** Per-grant usage caps (P7-12): UTC day and UTC month, a soft warning and a hard stop. */
export const QuotaSchema = z
  .strictObject({
    day: QuotaPeriodSchema.optional(),
    month: QuotaPeriodSchema.optional(),
    warnPercent: z
      .number()
      .int()
      .min(1)
      .max(99)
      .optional()
      .openapi({ description: 'Percent of a cap at which results carry a warning. Default 80.' }),
  })
  .refine((q) => q.day !== undefined || q.month !== undefined, 'name day and/or month')
  .openapi('Quota', {
    description:
      'Caps per UTC day and UTC month. Past a cap the connection gets `RB_LIMIT_QUOTA` until the period ends.',
  });

const page = <T extends z.ZodType>(item: T, name: string) =>
  z
    .object({
      data: z.array(item),
      nextCursor: z
        .string()
        .nullable()
        .openapi({ description: 'Pass as `cursor` for the next page; null at the end.' }),
    })
    .openapi(name);

const one = <T extends z.ZodType>(item: T, name: string) =>
  z.object({ data: item, warnings: warnings.optional() }).openapi(name);

// ---------------------------------------------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------------------------------------------

export const UserSchema = z
  .object({
    id: z.string(),
    email: z.string(),
    displayName: z.string().nullable(),
    idp: z.string().nullable(),
    role: z.enum(['owner', 'admin', 'member']),
    createdAt: timestamp('Created'),
    updatedAt: timestamp('Last change'),
    disabledAt: nullableTimestamp('Disabled since'),
  })
  .openapi('User');

export const CreateUserBody = z
  .strictObject({
    email: z.email().max(320),
    displayName: text(100).nullable().optional(),
    role: z.enum(['owner', 'admin', 'member']).optional().openapi({ description: 'Default `member`.' }),
  })
  .openapi('CreateUser');

export const UpdateUserBody = z
  .strictObject({
    displayName: text(100).nullable().optional(),
    role: z.enum(['owner', 'admin', 'member']).optional(),
    disabled: z.boolean().optional().openapi({
      description: 'true disables the user: every grant of theirs and every key they own stops.',
    }),
  })
  .openapi('UpdateUser');

export const UnbindUserBody = z
  .strictObject({
    confirm: z
      .string()
      .min(3)
      .max(320)
      .openapi({
        description:
          "The user's current email address, typed again as a confirmation. Anyone who then signs in with a provider " +
          'that asserts this verified email takes over the account.',
      }),
  })
  .openapi('UnbindUser');

export const UserPage = page(UserSchema, 'UserPage');
export const UserOne = one(UserSchema, 'UserResponse');

// ---------------------------------------------------------------------------------------------------------------
// Credentials
// ---------------------------------------------------------------------------------------------------------------

export const CredentialSchema = z
  .object({
    id: z.string(),
    label: z.string(),
    region: region,
    ownerUserId: z.string().nullable(),
    keyHint: z
      .string()
      .nullable()
      .openapi({ description: 'Last 4 characters of the key, for recognition only.' }),
    keyStorage: z
      .enum(['encrypted', 'env', 'inline'])
      .openapi({ description: 'Where the key lives. The key itself is never returned.' }),
    keyVersion: z
      .number()
      .int()
      .nullable()
      .openapi({ description: 'Master key version it is encrypted under.' }),
    validationStatus: z.enum(['unvalidated', 'valid', 'invalid']),
    validationErrorCode: z.string().nullable(),
    validatedAt: nullableTimestamp('Last validation'),
    nrUserId: z.number().int().nullable(),
    nrUserEmail: z.string().nullable(),
    reachableAccountIds: z.array(z.number().int()).nullable(),
    createdAt: timestamp('Created'),
    updatedAt: timestamp('Last change'),
    revokedAt: nullableTimestamp('Revoked'),
  })
  .openapi('Credential', {
    description: 'Masked credential metadata. Key plaintext and ciphertext are never returned.',
  });

const apiKey = z.string().min(1).max(200).openapi({
  description: 'New Relic User API key (`NRAK-…`). Accepted in the request body only; never returned.',
});

export const CreateCredentialBody = z
  .strictObject({
    label,
    region,
    apiKey,
    ownerUserId: idRef('User who owns this key (their personal key); omit for a shared key.')
      .nullable()
      .optional(),
  })
  .openapi('CreateCredential');

export const UpdateCredentialBody = z.strictObject({ label }).openapi('UpdateCredential');
export const RotateCredentialBody = z.strictObject({ apiKey }).openapi('RotateCredential');

export const CredentialQuery = PageQuery.extend({
  ownerUserId: idRef('Only keys this user owns.').optional(),
});

export const RevalidationSchema = z
  .object({
    id: z.string(),
    outcome: z.enum(['valid', 'invalid', 'error', 'skipped']),
    code: z.string().nullable(),
    accountsAdded: z.array(z.number().int()),
    accountsRemoved: z.array(z.number().int()),
  })
  .openapi('Revalidation');

export const CredentialPage = page(CredentialSchema, 'CredentialPage');
export const CredentialOne = one(CredentialSchema, 'CredentialResponse');
export const RevalidationOne = z
  .object({ data: RevalidationSchema, credential: CredentialSchema })
  .openapi('RevalidationResponse');

// ---------------------------------------------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------------------------------------------

export const ProjectSchema = z
  .object({
    id: z.string(),
    slug: z.string(),
    name: z.string().nullable(),
    defaultAccountId: z.number().int(),
    allowedAccountIds: z.array(z.number().int()),
    enabledTools: z.array(z.string()).nullable().openapi({ description: 'null = every built-in tool.' }),
    limits: LimitsSchema,
    defaultCredentialId: z.string().nullable(),
    createdAt: timestamp('Created'),
    updatedAt: timestamp('Last change'),
    disabledAt: nullableTimestamp('Disabled since'),
  })
  .openapi('Project');

const slug = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/)
  .openapi({ description: 'URL slug: `/p/{slug}/mcp`.' });

export const CreateProjectBody = z
  .strictObject({
    slug,
    name: text(100).nullable().optional(),
    defaultAccountId: accountId,
    allowedAccountIds: accountIds,
    enabledTools: toolNames
      .nullable()
      .optional()
      .openapi({ description: 'Upper limit of tools; null = all.' }),
    limits: LimitsSchema.optional(),
    defaultCredentialId: idRef('Credential used by grants that name none.').nullable().optional(),
  })
  .openapi('CreateProject');

export const UpdateProjectBody = z
  .strictObject({
    slug: slug.optional(),
    name: text(100).nullable().optional(),
    defaultAccountId: accountId.optional(),
    allowedAccountIds: accountIds.optional(),
    enabledTools: toolNames.nullable().optional(),
    limits: LimitsSchema.optional().openapi({ description: 'Replaces the limits as a whole.' }),
    defaultCredentialId: idRef('Credential used by grants that name none.').nullable().optional(),
    disabled: z.boolean().optional().openapi({ description: 'true refuses every request to the project.' }),
  })
  .openapi('UpdateProject');

export const ProjectQuery = PageQuery.extend({ slug: slug.optional() });
export const ProjectPage = page(ProjectSchema, 'ProjectPage');
export const ProjectOne = one(ProjectSchema, 'ProjectResponse');

// ---------------------------------------------------------------------------------------------------------------
// Grants
// ---------------------------------------------------------------------------------------------------------------

export const GrantSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    userId: z.string().nullable().openapi({ description: 'null for a service grant.' }),
    label: z.string().nullable(),
    credentialId: z.string().nullable().openapi({ description: "null = the project's default credential." }),
    tools: z.array(z.string()).nullable(),
    accountIds: z.array(z.number().int()).nullable(),
    limits: LimitsSchema,
    rateLimit: RateLimitSchema.nullable(),
    quota: QuotaSchema.nullable(),
    createdAt: timestamp('Created'),
    updatedAt: timestamp('Last change'),
    expiresAt: nullableTimestamp('Expires'),
    revokedAt: nullableTimestamp('Revoked'),
  })
  .openapi('Grant');

export const CreateGrantBody = z
  .strictObject({
    projectId: idRef('Project the grant is for.'),
    userId: idRef('User the grant is for; omit for a service grant (then `label` is required).')
      .nullable()
      .optional(),
    label: label.nullable().optional(),
    credentialId: idRef("Key to use; null = the project's default.").nullable().optional(),
    tools: toolNames
      .nullable()
      .optional()
      .openapi({ description: 'Tool allowlist; null = all the project enables.' }),
    accountIds: accountIds.nullable().optional(),
    limits: LimitsSchema.optional(),
    rateLimit: RateLimitSchema.nullable().optional(),
    quota: QuotaSchema.nullable().optional(),
    expiresAt: z
      .number()
      .int()
      .positive()
      .nullable()
      .optional()
      .openapi({ description: 'Epoch ms, in the future.' }),
  })
  .openapi('CreateGrant');

export const SetQuotaBody = z
  .strictObject({ quota: QuotaSchema.nullable() })
  .openapi('SetQuota', { description: "The grant's whole quota; `null` removes it. Counters are kept." });

const UsagePeriodSchema = z
  .object({
    period: z
      .string()
      .openapi({ description: 'Period key: `d2026-10-06` (UTC day) or `m2026-10` (UTC month).' }),
    queries: z.number().int(),
    inspected: z.number().int(),
    resetsAt: timestamp('The period ends and the counters start again'),
  })
  .openapi('UsagePeriod');

export const QuotaUsageRow = z
  .object({
    grantId: z.string(),
    projectId: z.string(),
    userId: z.string().nullable(),
    label: z.string().nullable(),
    quota: QuotaSchema,
    day: UsagePeriodSchema,
    month: UsagePeriodSchema,
  })
  .openapi('QuotaUsage');

export const QuotaUsageResponse = z
  .object({
    data: z.array(QuotaUsageRow),
    truncated: z.boolean().openapi({ description: 'More grants have a quota than the 50 listed.' }),
  })
  .openapi('QuotaUsageResponse');

export const GrantQuery = PageQuery.extend({
  projectId: idRef('Only this project.').optional(),
  userId: idRef('Only this user.').optional(),
});
export const GrantPage = page(GrantSchema, 'GrantPage');
export const GrantOne = one(GrantSchema, 'GrantResponse');

// ---------------------------------------------------------------------------------------------------------------
// Access tokens
// ---------------------------------------------------------------------------------------------------------------

export const TokenSchema = z
  .object({
    id: z.string(),
    grantId: z.string(),
    prefix: z.string().openapi({ description: 'First characters (`rb_live_Ab3d`), for recognition only.' }),
    label: z.string(),
    createdAt: timestamp('Created'),
    expiresAt: nullableTimestamp('Expires'),
    lastUsedAt: nullableTimestamp('Last used (updated at most every 5 min)'),
    revokedAt: nullableTimestamp('Revoked'),
  })
  .openapi('AccessToken', { description: 'Token metadata. The token hash is never returned.' });

/** Ten years, in seconds. */
const MAX_TTL_SECONDS = 10 * 365 * 86_400;

export const CreateTokenBody = z
  .strictObject({
    grantId: idRef('Grant the token authenticates.'),
    label: label.openapi({ description: 'Device name (`laptop`, `work-pc`).' }),
    ttlSeconds: z
      .union([z.number().int().min(60).max(MAX_TTL_SECONDS), z.literal('never')])
      .optional()
      .openapi({ description: "Lifetime in seconds (default 90 days), or `'never'` (warned)." }),
  })
  .openapi('CreateToken');

export const TokenQuery = PageQuery.extend({ grantId: idRef('Only this grant.').optional() });
export const TokenPage = page(TokenSchema, 'AccessTokenPage');
export const TokenOne = one(TokenSchema, 'AccessTokenResponse');
export const TokenCreated = z
  .object({
    data: TokenSchema,
    token: z
      .string()
      .openapi({ description: 'The token. Shown once: it is not stored and cannot be recovered.' }),
    warnings,
  })
  .openapi('AccessTokenCreated');

// ---------------------------------------------------------------------------------------------------------------
// Member self-service (P4-10): `/me/*`. The caller's own rows only; no user, owner or project ids are accepted.
// ---------------------------------------------------------------------------------------------------------------

/** A key the caller adds is always theirs: there is no `ownerUserId` (strict: sending one is a `400`). */
export const CreateMyCredentialBody = z.strictObject({ label, region, apiKey }).openapi('CreateMyCredential');

export const MyCredentialQuery = PageQuery;

export const MyGrantSchema = GrantSchema.extend({
  project: z
    .object({
      slug: z.string().openapi({ description: 'Connect at `/p/{slug}/mcp`.' }),
      name: z.string().nullable(),
      disabled: z.boolean(),
    })
    .nullable()
    .openapi({ description: 'The project the grant is for (null if it no longer exists).' }),
}).openapi('MyGrant', {
  description: 'A grant assigned to the caller, with the project it is for.',
});

export const SetMyGrantCredentialBody = z
  .strictObject({
    credentialId: idRef(
      'One of your own keys (`GET /me/credentials`); null = the project default, only while the grant already uses it.',
    ).nullable(),
  })
  .openapi('SetMyGrantCredential');

export const MyGrantPage = page(MyGrantSchema, 'MyGrantPage');
export const MyGrantOne = one(MyGrantSchema, 'MyGrantResponse');

// ---------------------------------------------------------------------------------------------------------------
// OAuth devices (P5-05): one per app authorization (a provider grant); never token material.
// ---------------------------------------------------------------------------------------------------------------

export const OAuthDeviceSchema = z
  .object({
    id: z.string().openapi({ description: '`oauth_…`: also the `tokenId` of its audit rows.' }),
    userId: z.string(),
    clientId: z
      .string()
      .openapi({ description: 'The OAuth client (a metadata document URL or a registered id).' }),
    clientName: z
      .string()
      .nullable()
      .openapi({ description: 'Name from the client registration or metadata document: not verified.' }),
    clientKind: z.enum(['metadata_document', 'dynamic']),
    clientHost: z.string().nullable().openapi({
      description: 'Metadata-document clients: the host of the client id. Null for dynamic ones.',
    }),
    label: z.string().nullable().openapi({ description: 'Device name typed on the consent page.' }),
    projectSlug: z.string().nullable(),
    grantId: z
      .string()
      .nullable()
      .openapi({ description: 'The grant the app was approved with (revoking it revokes the device).' }),
    createdAt: timestamp('Authorized'),
    expiresAt: nullableTimestamp('End of the refresh lifetime: the app must ask again after it'),
  })
  .openapi('OAuthDevice', { description: 'An app connected with OAuth (P5-05). Tokens are never returned.' });

export const OAuthDevicePage = page(OAuthDeviceSchema, 'OAuthDevicePage');
export const OAuthDeviceOne = one(OAuthDeviceSchema, 'OAuthDeviceResponse');

/** `/users/{id}/oauth-devices/{deviceId}`. */
export const UserDeviceParam = z.strictObject({
  id: z
    .string()
    .regex(ID_RE)
    .openapi({ param: { name: 'id', in: 'path' }, example: 'usr_0123456789abcdef0123456789abcdef' }),
  deviceId: z
    .string()
    .regex(ID_RE)
    .openapi({ param: { name: 'deviceId', in: 'path' }, example: 'oauth_AbCdEfGhIjKlMnOp' }),
});

// ---------------------------------------------------------------------------------------------------------------
// OAuth clients and the registration switch (P5-08)
// ---------------------------------------------------------------------------------------------------------------

export const OAuthClientSchema = z
  .object({
    id: z.string().openapi({ description: 'The client id: a metadata document URL or a registered id.' }),
    kind: z.enum(['metadata_document', 'dynamic']),
    name: z
      .string()
      .nullable()
      .openapi({
        description:
          'Name from the registration or metadata document: chosen by whoever registered the client, not verified. ' +
          'Show it as plain text only.',
      }),
    host: z.string().nullable().openapi({
      description:
        'Metadata-document clients: the host of the client id, which vouches for it. Null otherwise.',
    }),
    redirectHosts: z.array(z.string()).openapi({ description: 'Hosts of the redirect URIs.' }),
    registeredAt: nullableTimestamp('Registered or fetched'),
    expiresAt: nullableTimestamp('End of the record (a metadata document is fetched again after it)'),
  })
  .openapi('OAuthClient', { description: 'An OAuth client known to this server (P5-08). No secrets.' });

export const OAuthClientList = z
  .object({
    data: z.array(OAuthClientSchema),
    nextCursor: z
      .null()
      .openapi({ description: 'Always null: the list is one page of the newest 500 clients.' }),
    truncated: z.boolean().openapi({
      description: 'True when more clients exist than the page shows (the oldest are left out).',
    }),
  })
  .openapi('OAuthClientList');

export const RemoveOAuthClientBody = z
  .strictObject({ clientId: z.string().min(1).max(512) })
  .openapi('RemoveOAuthClient');

export const OAuthClientRemovalSchema = z
  .object({
    client: OAuthClientSchema,
    devicesRevoked: z.number().int().openapi({ description: 'Device authorizations revoked, every user.' }),
    approvalsForgotten: z.number().int().openapi({ description: "Remembered 'don't ask again' approvals." }),
    complete: z.boolean().openapi({
      description:
        'False when the call stopped at its work budget: repeat the same removal until it is true (the client record is already gone).',
    }),
  })
  .openapi('OAuthClientRemoval');
export const OAuthClientRemovalOne = one(OAuthClientRemovalSchema, 'OAuthClientRemovalResponse');

export const OAuthRegistrationSchema = z
  .object({
    enabled: z.boolean().openapi({ description: 'What `/oauth/register` does now.' }),
    deployment: z.boolean().openapi({
      description: '`RB_OAUTH_DCR` (default on). When off, the switch cannot turn registration on.',
    }),
    setting: z.boolean().openapi({ description: 'The runtime switch (on when never set).' }),
  })
  .openapi('OAuthRegistration');
export const OAuthRegistrationOne = one(OAuthRegistrationSchema, 'OAuthRegistrationResponse');

export const SetOAuthRegistrationBody = z
  .strictObject({ enabled: z.boolean() })
  .openapi('SetOAuthRegistration');

// ---------------------------------------------------------------------------------------------------------------
// Audit
// ---------------------------------------------------------------------------------------------------------------

export const AuditSchema = z
  .object({
    id: z.number().int(),
    ts: timestamp('When'),
    kind: z.enum(['tool_call', 'admin', 'auth']),
    action: z.string(),
    status: z.enum(['ok', 'error', 'denied']),
    requestId: z.string().nullable(),
    userId: z.string().nullable(),
    grantId: z.string().nullable(),
    tokenId: z.string().nullable(),
    clientId: z.string().nullable(),
    keyId: z
      .string()
      .nullable()
      .openapi({ description: 'Pass-through key fingerprint id (`pt_…`); never the key.' }),
    projectId: z.string().nullable(),
    accountIds: z.array(z.number().int()).nullable(),
    nrql: z.string().nullable().openapi({ description: 'Masked, hashed or full NRQL (RB_AUDIT_NRQL).' }),
    durationMs: z.number().int().nullable(),
    inspectedCount: z.number().int().nullable(),
    errorCode: z.string().nullable(),
    targetType: z.string().nullable(),
    targetId: z.string().nullable(),
    details: z.record(z.string(), z.unknown()).nullable(),
  })
  .openapi('AuditEntry');

const timeQuery = (description: string) =>
  z
    .string()
    .max(40)
    .optional()
    .openapi({ description: `${description}: epoch ms or an ISO 8601 date-time.` });

export const AuditQuerySchema = z.strictObject({
  kind: z.enum(['tool_call', 'admin', 'auth']).optional(),
  action: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
    .optional()
    .openapi({ description: 'Exact action: a tool name or `token.create`, `auth.denied`, ….' }),
  status: z.enum(['ok', 'error', 'denied']).optional(),
  projectId: idRef('Only this project.').optional(),
  userId: idRef('Only this user.').optional(),
  grantId: idRef('Only this grant.').optional(),
  tokenId: idRef('Only this access token.').optional(),
  keyId: z
    .string()
    .regex(/^(pt_[0-9a-f]{12}|any)$/)
    .optional()
    .openapi({
      description: 'Pass-through rows: one key fingerprint id (`pt_…`), or `any` for all pass-through rows.',
    }),
  since: timeQuery('Inclusive lower bound'),
  until: timeQuery('Exclusive upper bound'),
  order: z
    .enum(['newest', 'slowest'])
    .optional()
    .openapi({
      description:
        '`newest` (default) pages with `cursor`. `slowest`: rows that recorded a duration, longest first; one page of ' +
        '`limit` rows, no cursor.',
    }),
  limit: limitQuery,
  cursor: cursorQuery,
});
export const AuditPage = page(AuditSchema, 'AuditPage');

/** Longest window `GET /audit/stats` aggregates (days): one bounded SQL aggregate over `tool_call` rows. */
export const AUDIT_STATS_MAX_DAYS = 90;

export const AuditStatsQuerySchema = z.strictObject({
  groupBy: z.enum(['action', 'project', 'grant', 'token', 'day']).optional().openapi({
    description: 'Group tool calls by tool (`action`, default), project, grant, device token or UTC day.',
  }),
  since: timeQuery(
    `Inclusive lower bound (default: 7 days before \`until\`; at most ${AUDIT_STATS_MAX_DAYS} days)`,
  ),
  until: timeQuery('Exclusive upper bound (default: now)'),
  action: z
    .string()
    .regex(/^[A-Za-z0-9_.:-]{1,64}$/)
    .optional()
    .openapi({ description: 'Only this tool.' }),
  projectId: idRef('Only this project.').optional(),
  userId: idRef('Only this user.').optional(),
  grantId: idRef('Only this grant.').optional(),
  tokenId: idRef('Only this access token.').optional(),
  limit: z.coerce.number().int().min(1).max(100).optional().openapi({
    description: 'Groups returned, 1-100 (default 50): most calls first; `day`: newest first.',
    type: 'integer',
  }),
});

export const AuditStatsRowSchema = z
  .object({
    key: z
      .string()
      .nullable()
      .openapi({ description: 'The group value (null: calls without one, e.g. no project).' }),
    calls: z.number().int(),
    errors: z.number().int().openapi({ description: 'Calls with status `error`.' }),
    denied: z.number().int().openapi({ description: 'Calls with status `denied`.' }),
    durationSumMs: z
      .number()
      .int()
      .openapi({ description: 'Sum of recorded durations; mean = sum / durationCount.' }),
    durationCount: z.number().int().openapi({ description: 'Calls that recorded a duration.' }),
    maxDurationMs: z.number().int().nullable(),
    inspectedCount: z
      .number()
      .int()
      .openapi({ description: 'Events New Relic reported inspecting, summed.' }),
  })
  .openapi('AuditStatsRow');

export const AuditStatsResponse = z
  .object({
    data: z.array(AuditStatsRowSchema),
    window: z.object({ since: timestamp('Window start'), until: timestamp('Window end') }),
  })
  .openapi('AuditStats');

// ---------------------------------------------------------------------------------------------------------------
// Master key (P3-11)
// ---------------------------------------------------------------------------------------------------------------

/** Rows re-encrypted per call by default: about 30 storage calls, well inside a Worker invocation's limits. */
export const DEFAULT_ROTATION_BATCH = 25;
export const MAX_ROTATION_BATCH_SIZE = 100;

export const RotateKeysBody = z
  .strictObject({
    batchSize: z
      .number()
      .int()
      .min(1)
      .max(MAX_ROTATION_BATCH_SIZE)
      .optional()
      .openapi({
        description:
          'Rows to re-encrypt in this call, 1-100 (default 25). A Worker on the Free plan lowers the ceiling to 40 ' +
          '(one call stays under 50 D1 queries); a larger value is reduced, not refused, and `nextCursor` resumes.',
      }),
    after: idRef('`nextCursor` of the previous call; omit to start from the first row.')
      .nullable()
      .optional(),
  })
  .openapi('RotateKeys');

export const KeyRotationSchema = z
  .object({
    currentVersion: z.number().int().openapi({ description: 'The version rows are re-encrypted under.' }),
    total: z.number().int().openapi({ description: 'Credentials with an encrypted key (whole table).' }),
    reencrypted: z.array(z.string()).openapi({ description: 'Credential ids re-encrypted by this call.' }),
    alreadyCurrent: z
      .number()
      .int()
      .openapi({ description: 'Rows of the range this call scanned that were already current.' }),
    failed: z.array(z.object({ id: z.string(), code: z.string() })).openapi({
      description:
        'Rows left unchanged: `conflict` (changed meanwhile; run again), `key_version_unknown` (its key is not ' +
        'loaded: set RB_MASTER_KEY_PREVIOUS), `decrypt_failed` (damaged or tampered row).',
    }),
    nextCursor: z
      .string()
      .nullable()
      .openapi({ description: 'Send as `after` to continue; `null` once every row was visited.' }),
    pending: z
      .number()
      .int()
      .openapi({ description: 'Rows (whole table) not on the current version after this call.' }),
    versionsInUse: z.array(z.number().int()).openapi({
      description:
        'Key versions stored after this call. `[currentVersion]` (or `[]`): the previous key can go.',
    }),
  })
  .openapi('KeyRotation');

export const KeyRotationOne = z.object({ data: KeyRotationSchema }).openapi('KeyRotationResponse');

// ---------------------------------------------------------------------------------------------------------------
// Setup links (P4-01)
// ---------------------------------------------------------------------------------------------------------------

export const CreateSetupLinkBody = z
  .strictObject({
    ttlMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .optional()
      .openapi({ description: 'Lifetime in minutes, 1-10080 (default 60).' }),
    provider: z
      .string()
      .regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/)
      .optional()
      .openapi({
        description: 'Link straight to one sign-in provider (`google`, `github`, `cf-access`, …).',
      }),
  })
  .openapi('CreateSetupLink');

export const SetupLinkSchema = z
  .object({
    url: z.string().openapi({
      description:
        'Open it in a browser and sign in: that identity becomes `owner`. Shown once; single use. The code is in ' +
        'the URL fragment (`#setup=…`), which browsers never send to a server.',
    }),
    expiresAt: z.number().int().openapi({ description: 'Epoch milliseconds.' }),
    provider: z.string().nullable(),
  })
  .openapi('SetupLink');

export const SetupLinkOne = z.object({ data: SetupLinkSchema }).openapi('SetupLinkResponse');

// ---------------------------------------------------------------------------------------------------------------
// Sessions (P4-02)
// ---------------------------------------------------------------------------------------------------------------

export const SessionSchema = z
  .object({
    kind: z.enum(['session', 'admin_token']).openapi({
      description: '`session`: a signed-in browser (cookie). `admin_token`: the bootstrap admin token.',
    }),
    role: z.enum(['owner', 'admin', 'member']).openapi({
      description: 'Effective role. The admin token counts as `owner`.',
    }),
    user: UserSchema.nullable().openapi({ description: 'The signed-in user; null for the admin token.' }),
    csrfToken: z.string().nullable().openapi({
      description:
        'Send it as `X-CSRF-Token` on every POST/PATCH/DELETE made with the session cookie. Null for the admin token.',
    }),
    provider: z.string().nullable().openapi({ description: 'Sign-in provider of the session.' }),
    expiresAt: z
      .number()
      .int()
      .nullable()
      .openapi({ description: 'Absolute end of the session (epoch ms).' }),
    idleExpiresAt: z.number().int().nullable().openapi({
      description: 'When the session ends unless another request comes (epoch ms).',
    }),
  })
  .openapi('Session');

export const SessionOne = z.object({ data: SessionSchema }).openapi('SessionResponse');

export const SessionsRevokedSchema = z
  .object({
    userId: z.string(),
    revoked: z.number().int().openapi({ description: 'How many live sessions were ended.' }),
  })
  .openapi('SessionsRevoked');

export const SessionsRevokedOne = z
  .object({ data: SessionsRevokedSchema })
  .openapi('SessionsRevokedResponse');

export const SessionItemSchema = z
  .object({
    id: z.string().openapi({
      description:
        'Short reference of the session (16 hex characters). Not a credential: it only names the session.',
    }),
    createdAt: timestamp('Sign-in time'),
    lastSeenAt: timestamp('Last request'),
    expiresAt: timestamp('Absolute end of the session'),
    idleExpiresAt: timestamp('End of the session if no request comes'),
    client: z.string().nullable().openapi({
      description:
        'Coarse browser and system label ("Firefox on Linux"); null for a session older than the label.',
    }),
    provider: z.string().openapi({ description: 'The sign-in provider used' }),
    current: z.boolean().openapi({ description: 'The session making this request' }),
  })
  .openapi('SessionItem', {
    description:
      'One live browser session of the caller (P8-96). Never the cookie, its hash or the CSRF token.',
  });

export const SessionPage = page(SessionItemSchema, 'SessionPage');

export const SessionEndedSchema = z
  .object({
    id: z.string(),
    current: z.boolean().openapi({ description: 'It was the caller’s own session.' }),
  })
  .openapi('SessionEnded');
export const SessionEndedOne = one(SessionEndedSchema, 'SessionEndedResponse');

/** The phrase an owner types to end every user's sessions. */
export const REVOKE_ALL_SESSIONS_CONFIRMATION = 'end all sessions';

export const RevokeAllSessionsBody = z
  .strictObject({
    confirm: z
      .string()
      .min(1)
      .max(64)
      .openapi({
        description: `The phrase \`${REVOKE_ALL_SESSIONS_CONFIRMATION}\`, typed as a confirmation.`,
      }),
    includeSelf: z.boolean().optional().openapi({
      description: 'Also end the caller’s own session. Default false: the caller stays signed in.',
    }),
  })
  .openapi('RevokeAllSessions');

export const AllSessionsRevokedSchema = z
  .object({
    users: z.number().int().openapi({ description: 'Users who had sessions that ended.' }),
    revoked: z.number().int().openapi({ description: 'Browser sessions ended.' }),
    ownSessionKept: z.boolean().openapi({ description: 'The caller’s own session was left alone.' }),
  })
  .openapi('AllSessionsRevoked');
export const AllSessionsRevokedOne = one(AllSessionsRevokedSchema, 'AllSessionsRevokedResponse');

// ---------------------------------------------------------------------------------------------------------------
// Config import/export (P7-06)
// ---------------------------------------------------------------------------------------------------------------

const b64 = (max: number) =>
  z
    .string()
    .max(max)
    .regex(/^[A-Za-z0-9+/_-]+={0,2}$/, 'must be base64');

const BundleUserSchema = z.strictObject({
  email: z.email().max(320),
  displayName: text(100).nullable(),
  role: z.enum(['owner', 'admin', 'member']),
});

const BundleCredentialSchema = z.strictObject({
  ref: idRef('Link used inside the bundle.'),
  label,
  region,
  owner: z.email().max(320).nullable(),
});

const BundleProjectSchema = z.strictObject({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  name: text(100).nullable(),
  defaultAccountId: accountId,
  allowedAccountIds: accountIds,
  enabledTools: toolNames.nullable(),
  limits: LimitsSchema,
  defaultCredential: idRef('A `credentials[].ref`.').nullable(),
  disabled: z.boolean(),
});

const BundleGrantSchema = z.strictObject({
  project: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  user: z.email().max(320).nullable(),
  label: text(100).nullable(),
  credential: idRef('A `credentials[].ref`.').nullable(),
  tools: toolNames.nullable(),
  accountIds: accountIds.nullable(),
  limits: LimitsSchema,
  rateLimit: RateLimitSchema.nullable(),
  quota: QuotaSchema.nullable().optional(),
  expiresAt: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable(),
});

const BundleKdfSchema = z.strictObject({
  name: z.literal('pbkdf2-sha256'),
  iterations: z.number().int().min(600_000).max(10_000_000),
  salt: b64(24),
});

const BundleSecretsSchema = z.strictObject({
  kdf: BundleKdfSchema,
  cipher: z.literal('aes-256-gcm'),
  nonce: b64(24),
  sealed: b64(300_000),
});

export const ConfigBundleSchema = z
  .strictObject({
    format: z.literal('relic-bridge-config'),
    version: z.literal(1),
    exportedAt: z.string().max(40),
    users: z.array(BundleUserSchema).max(200),
    credentials: z.array(BundleCredentialSchema).max(100),
    projects: z.array(BundleProjectSchema).max(100),
    grants: z.array(BundleGrantSchema).max(500),
    settings: z.strictObject({ 'oauth.registration': z.boolean().optional() }),
    secrets: BundleSecretsSchema.optional(),
  })
  .openapi('ConfigBundle', {
    description:
      'A relic-bridge configuration. Never holds plaintext New Relic keys, access tokens, sessions or OAuth state; ' +
      'keys appear only in `secrets`, sealed with AES-256-GCM under a passphrase-derived key.',
  });

const wrapKey = b64(64).openapi({
  description:
    'The 32-byte AES wrap key (base64) the CLI derived from the passphrase (PBKDF2-HMAC-SHA-256, 600 000+ ' +
    'iterations). The passphrase itself is never sent. Treat like a password: send over TLS only.',
});

export const ExportConfigBody = z
  .strictObject({
    wrapKey: wrapKey.optional(),
    kdf: BundleKdfSchema.optional().openapi({
      description: 'The KDF parameters the wrap key was derived with (stored in the bundle).',
    }),
  })
  .refine((b) => (b.wrapKey === undefined) === (b.kdf === undefined), 'wrapKey and kdf go together')
  .openapi('ExportConfig', {
    description: 'Omit both for an export without New Relic keys. Give both to include them, sealed.',
  });

export const ExportConfigOne = z
  .object({ data: ConfigBundleSchema, warnings })
  .openapi('ExportConfigResponse');

export const ImportConfigBody = z
  .strictObject({
    bundle: ConfigBundleSchema,
    apply: z.boolean().optional().openapi({ description: 'Default false: a dry run that changes nothing.' }),
    wrapKey: wrapKey.optional(),
  })
  .openapi('ImportConfig');

const PlanEntrySchema = z
  .object({
    kind: z.enum(['user', 'credential', 'project', 'grant', 'setting']),
    key: z.string(),
    action: z.enum(['create', 'update', 'unchanged', 'skip']),
    fields: z.array(z.string()).optional(),
    reason: z.string().optional(),
  })
  .openapi('ImportPlanEntry');

export const ImportReportSchema = z
  .object({
    dryRun: z.boolean(),
    entries: z.array(PlanEntrySchema),
    summary: z.object({
      create: z.number().int(),
      update: z.number().int(),
      unchanged: z.number().int(),
      skip: z.number().int(),
    }),
    warnings: z.array(z.string()),
    failed: z
      .object({ kind: z.string(), key: z.string(), code: z.string(), message: z.string() })
      .nullable()
      .openapi({
        description:
          'Apply stopped at this entity; the entries before it were applied. Import again to resume.',
      }),
  })
  .openapi('ImportReport');

export const ImportReportOne = z.object({ data: ImportReportSchema }).openapi('ImportConfigResponse');
