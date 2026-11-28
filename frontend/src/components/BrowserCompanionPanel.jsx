import { useCallback, useEffect, useState } from 'react';
import { browserCompanionState } from '../lib/browserCompanionLifecycle';

const WEB_SOURCE = 'collectz-web';
const COMPANION_SOURCE = 'collectz-browser-companion';

function requestCompanion(action, timeoutMs = 1600) {
  return new Promise((resolve, reject) => {
    const requestId = globalThis.crypto?.randomUUID?.() || `companion-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', onMessage);
      reject(new Error('Browser companion not detected'));
    }, timeoutMs);
    function onMessage(event) {
      const payload = event.data;
      if (event.source !== window || event.origin !== window.location.origin) return;
      if (payload?.source !== COMPANION_SOURCE || payload?.type !== 'COLLECTZ_COMPANION_RESPONSE' || payload?.requestId !== requestId)
        return;
      window.clearTimeout(timeout);
      window.removeEventListener('message', onMessage);
      if (payload.error) reject(new Error(payload.error));
      else resolve(payload.result);
    }
    window.addEventListener('message', onMessage);
    window.postMessage({ source: WEB_SOURCE, type: 'COLLECTZ_COMPANION_REQUEST', requestId, action }, window.location.origin);
  });
}

const STATE_PRESENTATION = {
  current: { label: 'Connected and current', tone: 'border-ok/30 bg-ok/10 text-ok' },
  update_available: { label: 'Update available', tone: 'border-warn/30 bg-warn/10 text-warn' },
  needs_connection: { label: 'Connection needed', tone: 'border-warn/30 bg-warn/10 text-warn' },
  not_detected: { label: 'Not detected', tone: 'border-edge bg-raised text-dim' }
};

export default function BrowserCompanionPanel({ apiCall, onToast }) {
  const [release, setRelease] = useState(null);
  const [installed, setInstalled] = useState(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState('');
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setMessage('');
    const [releaseResult, companionResult] = await Promise.allSettled([
      apiCall('get', '/browser-companion/release'),
      requestCompanion('status')
    ]);
    if (releaseResult.status === 'fulfilled') setRelease(releaseResult.value);
    else setMessage('CollectZ could not load browser companion release information.');
    setInstalled(companionResult.status === 'fulfilled' && companionResult.value?.ok ? companionResult.value : null);
    setLoading(false);
  }, [apiCall]);

  useEffect(() => {
    const refreshTimer = window.setTimeout(refresh, 0);
    return () => window.clearTimeout(refreshTimer);
  }, [refresh]);

  const state = browserCompanionState(installed, release?.version);
  const presentation = STATE_PRESENTATION[state];
  const primaryInstallUrl = release?.chrome_store_url || release?.download_url;

  const checkUpdates = async () => {
    setAction('update');
    setMessage('');
    try {
      const result = await requestCompanion('check_update', 5000);
      if (!result?.ok) throw new Error(result?.error || 'The browser could not check for updates.');
      if (result.status === 'update_available') {
        setMessage(`Version ${result.availableVersion || release?.version} is available. The browser will apply it automatically.`);
      } else if (result.status === 'throttled') {
        setMessage('The browser recently checked for updates. Try again later.');
      } else {
        setMessage('The browser reports that the companion is current.');
      }
    } catch (error) {
      setMessage(error.message || 'The browser could not check for updates.');
    } finally {
      setAction('');
    }
  };

  const openConnectionSettings = async () => {
    setAction('settings');
    try {
      const result = await requestCompanion('open_options');
      if (!result?.ok) throw new Error(result?.error || 'Could not open browser companion settings.');
      onToast?.('Browser companion settings opened');
    } catch (error) {
      setMessage(error.message || 'Could not open browser companion settings.');
    } finally {
      setAction('');
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-edge bg-raised/45 p-5">
        <div className="flex min-w-0 items-start gap-4">
          <img src="/icons/collectz-192.png" alt="" className="h-14 w-14 rounded-xl border border-edge bg-abyss" />
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-ink">CollectZ Browser Companion</h2>
            <p className="mt-1 max-w-2xl text-sm text-dim">
              Capture authenticated Blu-ray.com collection evidence in your browser, then review and apply it safely in CollectZ.
            </p>
            <div className="mt-3 flex flex-wrap gap-2 text-xs">
              <span className={`rounded-full border px-2.5 py-1 font-medium ${presentation.tone}`}>
                {loading ? 'Checking…' : presentation.label}
              </span>
              {installed?.version ? (
                <span className="rounded-full border border-edge px-2.5 py-1 text-dim">Installed {installed.version}</span>
              ) : null}
              {release?.version ? (
                <span className="rounded-full border border-edge px-2.5 py-1 text-dim">Latest {release.version}</span>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {state === 'not_detected' ? (
        <div className="rounded-xl border border-edge bg-raised/30 p-4 text-sm text-dim">
          The companion may not be installed, may not be connected to this CollectZ address, or may need this page reloaded after
          installation.
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {primaryInstallUrl ? (
          <a className="btn-primary" href={primaryInstallUrl} target={release?.chrome_store_url ? '_blank' : undefined} rel="noreferrer">
            {release?.chrome_store_url
              ? state === 'update_available'
                ? 'Open update page'
                : 'Install from Chrome Web Store'
              : 'Download companion ZIP'}
          </a>
        ) : null}
        {release?.download_url && release?.chrome_store_url ? (
          <a className="btn-secondary" href={release.download_url}>
            Download ZIP fallback
          </a>
        ) : null}
        <button type="button" className="btn-secondary" onClick={refresh} disabled={loading}>
          Refresh status
        </button>
        {installed ? (
          <button type="button" className="btn-secondary" onClick={checkUpdates} disabled={action === 'update'}>
            {action === 'update' ? 'Checking…' : 'Check for updates'}
          </button>
        ) : null}
        {installed ? (
          <button type="button" className="btn-secondary" onClick={openConnectionSettings} disabled={action === 'settings'}>
            Connection settings
          </button>
        ) : null}
      </div>

      {message ? (
        <p role="status" className="rounded-lg border border-edge bg-raised/35 px-4 py-3 text-sm text-dim">
          {message}
        </p>
      ) : null}

      {release ? (
        <div className="grid gap-4 md:grid-cols-2">
          <section className="rounded-xl border border-edge bg-raised/30 p-4">
            <h3 className="text-sm font-semibold text-ink">This release</h3>
            <ul className="mt-3 space-y-2 text-sm text-dim">
              {(release.release_notes || []).map((note) => (
                <li key={note}>• {note}</li>
              ))}
            </ul>
          </section>
          <section className="rounded-xl border border-edge bg-raised/30 p-4">
            <h3 className="text-sm font-semibold text-ink">Manual installation</h3>
            <ol className="mt-3 space-y-2 text-sm text-dim">
              <li>1. Download and unzip the fallback package.</li>
              <li>2. Open the browser extensions page and enable Developer mode.</li>
              <li>3. Choose Load unpacked and select the unzipped folder.</li>
              <li>4. Open companion Options and connect it to this CollectZ address.</li>
            </ol>
          </section>
        </div>
      ) : null}
    </div>
  );
}
