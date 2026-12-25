import { useEffect, useRef, useState } from 'react';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          callback?: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

const DEFAULT_TEST_SITE_KEY = '1x00000000000000000000AA';
const SCRIPT_ID = 'cf-turnstile-script';

export interface TurnstileWidgetProps {
  onToken: (token: string) => void;
  resetSignal?: number;
}

export function TurnstileWidget({ onToken, resetSignal = 0 }: TurnstileWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const [loadError, setLoadError] = useState(false);

  // Public site key only — never a secret key.
  const configuredSiteKey = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined)?.trim();
  const isProdMisconfigured =
    import.meta.env.PROD &&
    (!configuredSiteKey || configuredSiteKey.startsWith('1x00000000'));
  const siteKey = configuredSiteKey || DEFAULT_TEST_SITE_KEY;

  useEffect(() => {
    if (isProdMisconfigured) {
      onToken('');
      return;
    }
    let cancelled = false;

    const renderWidget = () => {
      if (cancelled || !containerRef.current || !window.turnstile) {
        return;
      }
      if (widgetIdRef.current) {
        window.turnstile.remove(widgetIdRef.current);
      }
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: 'light',
        callback: (token) => onToken(token),
        'expired-callback': () => onToken(''),
        'error-callback': () => onToken(''),
      });
    };

    if (window.turnstile) {
      renderWidget();
    } else {
      let script = document.getElementById(SCRIPT_ID) as HTMLScriptElement | null;
      if (!script) {
        script = document.createElement('script');
        script.id = SCRIPT_ID;
        script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }
      const handleLoad = () => renderWidget();
      const handleError = () => {
        if (!cancelled) {
          setLoadError(true);
        }
      };
      script.addEventListener('load', handleLoad);
      script.addEventListener('error', handleError);
      return () => {
        cancelled = true;
        script?.removeEventListener('load', handleLoad);
        script?.removeEventListener('error', handleError);
      };
    }

    return () => {
      cancelled = true;
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [isProdMisconfigured, siteKey, onToken]);

  useEffect(() => {
    if (resetSignal > 0 && widgetIdRef.current && window.turnstile) {
      window.turnstile.reset(widgetIdRef.current);
      onToken('');
    }
  }, [resetSignal, onToken]);

  if (isProdMisconfigured) {
    return (
      <p role="alert" className="text-sm font-semibold text-red">
        Verification is not configured for this environment. Please contact the placement office.
      </p>
    );
  }

  return (
    <div className="space-y-2">
      <div ref={containerRef} data-testid="turnstile-container" />
      {loadError && (
        <p role="alert" className="text-sm font-medium text-red">
          Verification widget could not load. Check your network connection and refresh the page.
        </p>
      )}
    </div>
  );
}
