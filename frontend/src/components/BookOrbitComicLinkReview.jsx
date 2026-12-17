import { useCallback, useEffect, useRef, useState } from 'react';
import { DetailDrawerShell, Icons } from './app/AppPrimitives';

const ENDPOINT = '/media/bookorbit-comic-links';

function message(error, fallback) {
  return error?.response?.data?.error || fallback;
}

function ComicComparison({ comparison, busy, error, onClose, onConfirm }) {
  const drawer = useRef(null);
  const closeButton = useRef(null);
  useEffect(() => closeButton.current?.focus(), []);
  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape' && busy !== 'confirm') {
        event.preventDefault();
        onClose();
      }
      if (event.key !== 'Tab') return;
      const buttons = Array.from(drawer.current.querySelectorAll('button:not(:disabled)'));
      const first = buttons[0];
      const last = buttons.at(-1);
      if (!buttons.includes(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first)?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);
  const rows = comparison
    ? [
        ['Title', comparison.local.title, comparison.provider.title],
        ...(comparison.provider.nativeTitle && comparison.provider.nativeTitle !== comparison.provider.title
          ? [['Native title', null, comparison.provider.nativeTitle]]
          : []),
        ['Series', comparison.local.series, comparison.provider.series],
        ['Issue', comparison.local.issue, comparison.provider.issue],
        ['Volume', comparison.local.volume, comparison.provider.volume],
        ['Year', comparison.local.year, comparison.provider.year],
        ['Publication date', null, comparison.provider.releaseDate],
        ['Publisher', comparison.local.publisher, comparison.provider.publisher],
        ['Metron ID', comparison.local.metronId, null],
        ['Comic Vine ID', comparison.local.comicVineId, comparison.provider.comicVineId]
      ].filter(([, local, provider]) => local != null || provider != null)
    : [];

  return (
    <DetailDrawerShell onClose={busy === 'confirm' ? () => {} : onClose} panelClassName="max-w-2xl">
      <div
        ref={drawer}
        role="dialog"
        aria-modal="true"
        aria-labelledby="bookorbit-comic-comparison-title"
        className="flex min-h-0 flex-1 flex-col"
      >
        <header className="flex items-center justify-between gap-4 border-b border-edge px-5 py-4">
          <h2 id="bookorbit-comic-comparison-title" className="text-lg font-semibold text-ink">
            Compare comic
          </h2>
          <button
            ref={closeButton}
            type="button"
            className="btn-icon"
            aria-label="Close comparison"
            disabled={busy === 'confirm'}
            onClick={onClose}
          >
            <Icons.X />
          </button>
        </header>
        <div className="flex-1 overflow-auto p-5">
          {busy === 'compare' ? (
            <p role="status" className="text-sm text-dim">
              Loading BookOrbit issue details…
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mb-3 text-sm text-err">
              {error}
            </p>
          ) : null}
          {comparison ? (
            <>
              <table className="w-full table-fixed text-left text-sm">
                <thead className="text-dim">
                  <tr className="border-b border-edge">
                    <th scope="col" className="w-1/4 pb-2 pr-2">
                      Field
                    </th>
                    <th scope="col" className="pb-2 pr-2">
                      CollectZ #{comparison.local.id}
                    </th>
                    <th scope="col" className="pb-2">
                      BookOrbit #{comparison.provider.id}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-edge">
                  {rows.map(([label, local, provider]) => (
                    <tr key={label} className="align-top">
                      <th scope="row" className="py-2 pr-2 font-normal text-dim">
                        {label}
                      </th>
                      <td className="break-words py-2 pr-2">{local ?? '—'}</td>
                      <td className="break-words py-2">{provider ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ul aria-label="Match evidence" className="mt-4 space-y-1 text-sm text-dim">
                {comparison.evidence.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              {comparison.blockers.map((item) => (
                <p key={item} role="alert" className="mt-2 text-sm text-err">
                  {item}
                </p>
              ))}
            </>
          ) : null}
        </div>
        <footer className="flex justify-end gap-2 border-t border-edge p-4">
          <button type="button" className="btn-secondary" disabled={busy === 'confirm'} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!comparison || comparison.blockers.length > 0 || Boolean(busy) || Boolean(error)}
            onClick={onConfirm}
          >
            {busy === 'confirm' ? 'Linking…' : 'Confirm link'}
          </button>
        </footer>
      </div>
    </DetailDrawerShell>
  );
}

export default function BookOrbitComicLinkReview({ apiCall }) {
  const [connections, setConnections] = useState(null);
  const [selectedConnection, setSelectedConnection] = useState('');
  const [search, setSearch] = useState('');
  const [listing, setListing] = useState(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [selection, setSelection] = useState(null);
  const [comparison, setComparison] = useState(null);
  const [comparisonError, setComparisonError] = useState('');
  const compareButton = useRef(null);
  const comparisonRequest = useRef(0);
  const connectionId = selectedConnection || connections?.[0]?.id || '';

  useEffect(() => {
    let active = true;
    apiCall('get', '/media/bookorbit-connections')
      .then((data) => {
        if (active) setConnections(data.connections || []);
      })
      .catch((failure) => {
        if (active) setError(message(failure, 'Could not load BookOrbit connections.'));
      });
    return () => {
      active = false;
    };
  }, [apiCall]);

  async function loadMatches(page, query, refresh = false) {
    setBusy('list');
    setError('');
    const params = new URLSearchParams({ connectionId, search: query, refresh: refresh ? '1' : '0' });
    try {
      let data = await apiCall('get', `${ENDPOINT}?${params}&page=${page}`);
      if (data.items.length === 0 && page > 1) {
        const last = Math.max(1, Math.ceil(data.pagination.total / 25));
        data = await apiCall('get', `${ENDPOINT}?${params}&page=${last}`);
      }
      setListing({ ...data, query });
    } catch (failure) {
      setError(message(failure, 'Could not find BookOrbit matches.'));
    } finally {
      setBusy('');
    }
  }

  async function openComparison(candidate, button) {
    const request = ++comparisonRequest.current;
    compareButton.current = button;
    const pair = { connectionId, mediaId: candidate.local.id, bookOrbitId: candidate.provider.id };
    setSelection(pair);
    setComparison(null);
    setComparisonError('');
    setBusy('compare');
    try {
      const result = await apiCall('post', `${ENDPOINT}/compare`, pair);
      if (comparisonRequest.current === request) setComparison(result);
    } catch (failure) {
      if (comparisonRequest.current === request) setComparisonError(message(failure, 'Could not compare this comic.'));
    } finally {
      if (comparisonRequest.current === request) setBusy('');
    }
  }

  const closeComparison = useCallback(() => {
    comparisonRequest.current += 1;
    setSelection(null);
    setBusy('');
    requestAnimationFrame(() => compareButton.current?.focus());
  }, []);

  async function confirmLink() {
    setBusy('confirm');
    try {
      const linked = await apiCall('post', `${ENDPOINT}/confirm`, { ...selection, fingerprint: comparison.fingerprint });
      setStatus(`Linked CollectZ #${linked.mediaId} to BookOrbit #${linked.bookOrbitId}.`);
      closeComparison();
      await loadMatches(listing.pagination.page, listing.query);
    } catch (failure) {
      setComparisonError(message(failure, 'Could not confirm the link.'));
      setBusy('');
    }
  }

  return (
    <section aria-label="BookOrbit comic links" className="space-y-4">
      {error ? (
        <p role="alert" className="text-sm text-err">
          {error}
        </p>
      ) : null}
      {status ? (
        <p role="status" className="text-sm text-ink">
          {status}
        </p>
      ) : null}
      {connections?.length === 0 ? <p className="text-sm text-dim">Configure BookOrbit under Settings → Integrations → Books.</p> : null}
      {connections?.length > 0 ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            setListing(null);
            setStatus('');
            void loadMatches(1, search.trim(), true);
          }}
        >
          <label className="min-w-48 space-y-1 text-sm text-dim">
            <span>BookOrbit connection</span>
            <select
              className="input w-full"
              value={connectionId}
              disabled={Boolean(busy)}
              onChange={(event) => {
                setSelectedConnection(event.target.value);
                setListing(null);
                setError('');
                setStatus('');
              }}
            >
              {connections.map((connection) => (
                <option key={connection.id} value={connection.id}>
                  {connection.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-48 flex-1 space-y-1 text-sm text-dim">
            <span>Search by title, series, or ID</span>
            <input
              className="input w-full"
              value={search}
              maxLength={150}
              disabled={Boolean(busy)}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
          <button type="submit" className="btn-secondary" disabled={Boolean(busy)}>
            {busy === 'list' ? 'Finding matches…' : 'Find matches'}
          </button>
        </form>
      ) : null}
      {listing?.items.length === 0 ? <p className="text-sm text-dim">No unlinked comics match this search.</p> : null}
      {listing?.items.length > 0 ? (
        <ul className="divide-y divide-edge border-y border-edge">
          {listing.items.map((candidate) => (
            <li key={`${candidate.local.id}:${candidate.provider.id}`} className="flex flex-wrap items-center gap-3 py-3">
              <div className="min-w-0 flex-1 basis-44">
                <h3 className="break-words text-sm font-medium text-ink">{candidate.local.title}</h3>
                <p className="text-sm text-dim">CollectZ #{candidate.local.id}</p>
              </div>
              <div className="min-w-0 flex-1 basis-44">
                <p className="break-words text-sm text-ink">{candidate.provider.title}</p>
                <p className="text-sm text-dim">
                  BookOrbit #{candidate.provider.id} · {candidate.titleEvidence}
                </p>
                {candidate.alternatives > 1 || candidate.localMatches > 1 ? (
                  <p className="text-sm text-warn">Multiple records share this series and issue</p>
                ) : null}
              </div>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={Boolean(busy)}
                onClick={(event) => openComparison(candidate, event.currentTarget)}
              >
                Compare
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {listing && (listing.pagination.page > 1 || listing.pagination.hasMore) ? (
        <div className="flex items-center justify-end gap-3 text-sm text-dim">
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={Boolean(busy) || listing.pagination.page === 1}
            onClick={() => loadMatches(listing.pagination.page - 1, listing.query)}
          >
            Previous
          </button>
          <span>Page {listing.pagination.page}</span>
          <button
            type="button"
            className="btn-secondary btn-sm"
            disabled={Boolean(busy) || !listing.pagination.hasMore}
            onClick={() => loadMatches(listing.pagination.page + 1, listing.query)}
          >
            Next
          </button>
        </div>
      ) : null}
      {selection ? (
        <ComicComparison comparison={comparison} busy={busy} error={comparisonError} onClose={closeComparison} onConfirm={confirmLink} />
      ) : null}
    </section>
  );
}
