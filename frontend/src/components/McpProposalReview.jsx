import { useEffect, useState } from 'react';

const STATUS_LABEL = { pending: 'Pending', stale: 'Stale', decided: 'Decided' };

export default function McpProposalReview({ apiCall, onOpen }) {
  const [page, setPage] = useState(1);
  const [request, setRequest] = useState(0);
  const [response, setResponse] = useState(null);
  const current = response?.page === page && response?.request === request ? response : null;

  useEffect(() => {
    let active = true;
    apiCall('get', `/media/provider-observation-proposals?page=${page}`)
      .then((data) => {
        if (active) setResponse({ page, request, data });
      })
      .catch(() => {
        if (active) setResponse({ page, request, error: true });
      });
    return () => {
      active = false;
    };
  }, [apiCall, page, request]);

  const items = current?.data?.items || [];
  return (
    <section aria-label="MCP proposals" className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold text-ink">MCP proposals</h2>
        <button type="button" className="btn-secondary btn-sm" disabled={!current} onClick={() => setRequest((value) => value + 1)}>
          Refresh
        </button>
      </div>
      {!current ? (
        <p role="status" className="text-sm text-dim">
          Loading proposals…
        </p>
      ) : null}
      {current?.error ? (
        <p role="alert" className="text-sm text-err">
          Couldn’t load MCP proposals.
        </p>
      ) : null}
      {current?.data && !items.length ? <p className="text-sm text-dim">No MCP proposals on this page.</p> : null}
      {items.length > 0 && (
        <ul className="divide-y divide-edge border-y border-edge">
          {items.map((item) => (
            <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
              <div className="min-w-0 flex-1 basis-52 space-y-1">
                <h3 className="break-words text-sm font-medium text-ink">{item.title}</h3>
                <p className="break-words text-sm text-dim">
                  {item.fieldLabel} · {String(item.proposedValue ?? 'Not set')}
                </p>
                <p className="text-xs text-dim">
                  BookOrbit #{item.bookOrbitId} · {item.submitterName || 'Former user'} · {new Date(item.createdAt).toLocaleString()}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <span className={item.status === 'stale' ? 'badge badge-warn' : 'badge badge-dim'}>
                  {STATUS_LABEL[item.status]}
                  {item.decision ? ` · ${item.decision}` : ''}
                </span>
                {item.canOpen ? (
                  <button type="button" className="btn-secondary btn-sm" onClick={() => onOpen(item)}>
                    Open observation
                  </button>
                ) : (
                  <span className="text-xs text-dim">Observation unavailable</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {page > 1 || current?.data?.pagination?.hasMore ? (
        <div className="flex items-center justify-end gap-3 text-sm text-dim">
          <button type="button" className="btn-secondary btn-sm" disabled={page === 1 || !current} onClick={() => setPage(page - 1)}>
            Previous
          </button>
          <span>Page {page}</span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={!current?.data?.pagination?.hasMore}
            onClick={() => setPage(page + 1)}
          >
            Next
          </button>
        </div>
      ) : null}
    </section>
  );
}
