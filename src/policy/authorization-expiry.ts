// Public expiry diagnostics contain only host clock and bounds, never raw proposal or transport data.
export class AuthorizationExpiryError extends Error {
  readonly name = 'AuthorizationExpiryError';
  constructor(readonly reason: 'expires-at-invalid' | 'expires-at-in-past' | 'expires-at-over-limit',
    readonly hostTime: string, readonly maximumExpiresAt: string, readonly maxLifetimeSeconds: number | null) {
    super(`expiresAt ${reason === 'expires-at-in-past' ? 'is in the past or at the host current time'
      : reason === 'expires-at-over-limit' ? 'exceeds the allowed maximum lifetime' : 'must be a valid expiry timestamp'}. Host current time: ${hostTime}. Allowed maximum expiresAt: ${maximumExpiresAt}${maxLifetimeSeconds === null ? '' : ` (maximum lifetime ${maxLifetimeSeconds} seconds)`}.`);
  }
}

export function assertAuthorizationExpiry(expiresAt: string, createdAt: string, maxLifetimeSeconds?: number) {
  const now = Date.now();
  const maximum = maxLifetimeSeconds === undefined ? 'until-revoked'
    : new Date(Date.parse(createdAt) + maxLifetimeSeconds * 1000).toISOString();
  const expiry = expiresAt === 'until-revoked' ? Infinity : Date.parse(expiresAt);
  const reason = Number.isNaN(expiry) ? 'expires-at-invalid' : expiry <= now ? 'expires-at-in-past'
    : maxLifetimeSeconds !== undefined && expiry > Date.parse(maximum) ? 'expires-at-over-limit' : undefined;
  if (reason) throw new AuthorizationExpiryError(reason, new Date(now).toISOString(), maximum, maxLifetimeSeconds ?? null);
}

export function authorizationExpiryRefusal(error: unknown) {
  if (!(error instanceof AuthorizationExpiryError)) return undefined;
  const { reason, message, hostTime, maximumExpiresAt, maxLifetimeSeconds } = error;
  return { status: 'not-recorded', reason, message, hostTime, maximumExpiresAt, maxLifetimeSeconds };
}
