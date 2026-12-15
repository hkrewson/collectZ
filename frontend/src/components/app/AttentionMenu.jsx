import { useEffect, useRef, useState } from 'react';
import { Icons } from './AppPrimitives';

const ATTENTION_EVENT = 'collectz:attention-changed';

export function notifyAttentionChanged() {
  window.dispatchEvent(new Event(ATTENTION_EVENT));
}

export function useAttentionRevision() {
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener(ATTENTION_EVENT, refresh);
    window.addEventListener('focus', refresh);
    return () => {
      window.removeEventListener(ATTENTION_EVENT, refresh);
      window.removeEventListener('focus', refresh);
    };
  }, []);
  return revision;
}

export function useAttentionSummary(apiCall, scopeKey, enabled, importJobs) {
  const revision = useAttentionRevision();
  const [result, setResult] = useState(null);
  const jobRevision = importJobs.map(({ id, status }) => `${id}:${status}`).join(',');
  useEffect(() => {
    if (!enabled) return undefined;
    let active = true;
    apiCall('get', '/dashboard/attention')
      .then((summary) => {
        if (active) setResult({ scopeKey, summary });
      })
      .catch(() => {
        if (active) setResult({ scopeKey, error: true });
      });
    return () => {
      active = false;
    };
  }, [apiCall, enabled, jobRevision, revision, scopeKey]);
  return result?.scopeKey === scopeKey && enabled ? result : null;
}

export function attentionCount(summary) {
  return ['captures', 'batches', 'files', 'conflicts', 'proposals'].reduce((total, key) => total + Number(summary?.[key] || 0), 0);
}

export default function AttentionMenu({ result, desktop = false }) {
  const count = attentionCount(result?.summary);
  const jobs = result?.summary?.jobs || [];
  const disclosure = useRef(null);
  useEffect(() => {
    const close = (event) => {
      const menu = disclosure.current;
      if (!menu?.open) return;
      if (event.type === 'keydown') {
        if (event.key !== 'Escape') return;
        menu.open = false;
        menu.querySelector('summary')?.focus();
      } else if (!menu.contains(event.target)) {
        menu.open = false;
      }
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => {
      document.removeEventListener('keydown', close);
      document.removeEventListener('pointerdown', close);
    };
  }, []);
  return (
    <details
      ref={disclosure}
      className="relative"
      onToggle={(event) => {
        if (event.currentTarget.open) notifyAttentionChanged();
      }}
    >
      <summary className="btn-icon relative h-9 w-9 cursor-pointer list-none [&::-webkit-details-marker]:hidden" aria-label="Notifications">
        <Icons.Bell />
        {(count > 0 || jobs.some((job) => job.status === 'failed')) && (
          <span aria-hidden="true" className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-accent" />
        )}
      </summary>
      <div
        className={`absolute top-full z-50 mt-2 w-64 rounded-lg border border-edge bg-deep p-2 shadow-card ${desktop ? 'left-0' : 'right-0'}`}
      >
        {result?.error && (
          <p role="status" className="px-2 py-2 text-sm text-err">
            Notifications are unavailable.
          </p>
        )}
        {!result && (
          <p role="status" className="px-2 py-2 text-sm text-dim">
            Loading…
          </p>
        )}
        {count > 0 && (
          <a className="block rounded px-2 py-2 text-sm text-ink hover:bg-raised" href="/dashboard?section=review">
            Items need review <span className="ml-1 text-ghost">{count}</span>
          </a>
        )}
        {jobs.length > 0 && (
          <ul className="divide-y divide-edge">
            {jobs.slice(0, 5).map((job) => (
              <li key={job.id}>
                <a
                  className="flex justify-between gap-2 rounded px-2 py-2 text-sm hover:bg-raised"
                  href={`/library/import/activity?job=${job.id}`}
                >
                  <span className="text-ink">{job.provider} sync</span>
                  <span className={job.status === 'failed' ? 'text-err' : 'text-dim'}>
                    {job.status === 'failed' ? 'Failed' : 'Succeeded'}
                  </span>
                </a>
              </li>
            ))}
          </ul>
        )}
        {result && !result.error && !count && !jobs.length && <p className="px-2 py-2 text-sm text-dim">No recent notifications.</p>}
      </div>
    </details>
  );
}
