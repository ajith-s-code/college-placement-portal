export interface TurnstileResult {
  success: boolean;
  errorCodes?: string[];
}

export type TurnstileVerifier = (
  token: string,
  remoteIp?: string,
) => Promise<TurnstileResult>;

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export function createTurnstileVerifier(options: {
  enabled: boolean;
  secretKey: string;
  fetchImpl?: typeof fetch;
}): TurnstileVerifier {
  const fetchFn = options.fetchImpl ?? fetch;

  return async (token: string, remoteIp?: string): Promise<TurnstileResult> => {
    if (!options.enabled) {
      return { success: true };
    }

    const trimmed = token.trim();
    if (!trimmed) {
      return { success: false, errorCodes: ['missing-input-response'] };
    }

    const form = new URLSearchParams();
    form.set('secret', options.secretKey);
    form.set('response', trimmed);
    if (remoteIp) {
      form.set('remoteip', remoteIp);
    }

    try {
      const response = await fetchFn(SITEVERIFY_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: form.toString(),
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        return { success: false, errorCodes: ['siteverify-http-error'] };
      }

      const data = (await response.json()) as {
        success?: unknown;
        'error-codes'?: string[];
      };

      return {
        success: data.success === true,
        errorCodes: Array.isArray(data['error-codes']) ? data['error-codes'] : undefined,
      };
    } catch {
      // Fail closed if CAPTCHA verification cannot be reached.
      return { success: false, errorCodes: ['siteverify-unreachable'] };
    }
  };
}
