export interface FrontendUrls {
  apiBase: string;
  wsBase: string;
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.startsWith('127.')
  );
}

function requireSecureUrl(name: string, value: string | undefined, protocol: string): string {
  let url: URL;
  try {
    if (!value) throw new Error();
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an absolute ${protocol.slice(0, -1).toUpperCase()} URL in production`);
  }
  if (url.protocol !== protocol || isLocalHost(url.hostname)) {
    throw new Error(`${name} must use ${protocol}// and a non-localhost host in production`);
  }
  return value.replace(/\/$/, '');
}

export function resolveFrontendUrls(
  apiUrl: string | undefined,
  wsUrl: string | undefined,
  hostname: string,
  production: boolean
): FrontendUrls {
  if (production) {
    return {
      apiBase: requireSecureUrl('VITE_API_URL', apiUrl, 'https:'),
      wsBase: requireSecureUrl('VITE_WS_URL', wsUrl, 'wss:'),
    };
  }
  return {
    apiBase: apiUrl?.replace(/\/$/, '') ?? '',
    wsBase: wsUrl?.replace(/\/$/, '') ?? `ws://${hostname}:4001`,
  };
}
