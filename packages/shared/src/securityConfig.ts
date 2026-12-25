const PLACEHOLDER_SECRET = /^(?:replace|your(?:[_-]|$)|dev-only|change[-_ ]?me)/i;

export function isCorsOriginAllowed(
  origin: string | undefined,
  allowlist: readonly string[]
): boolean {
  return origin !== undefined && allowlist.includes(origin);
}

export function requireProductionSecret(
  name: string,
  value: string | undefined,
  developmentDefaults: readonly string[] = []
): string {
  const secret = value?.trim();
  if (
    !secret ||
    secret.length < 32 ||
    PLACEHOLDER_SECRET.test(secret) ||
    developmentDefaults.includes(secret)
  ) {
    throw new Error(
      `${name} must be a non-placeholder production secret of at least 32 characters`
    );
  }
  return secret;
}
