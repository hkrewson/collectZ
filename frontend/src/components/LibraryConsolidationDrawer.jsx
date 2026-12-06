import { useEffect, useRef, useState } from 'react';
import { posterUrl } from './app/AppPrimitives';
import { getOwnedFormatLabels } from './app/mediaFormats';

function RecordSummary({ record, label }) {
  const cover = posterUrl(record.poster_path);
  const formats = getOwnedFormatLabels('movie', record.owned_formats?.length ? record.owned_formats : [record.format]);
  const identifiers = [
    ...(record.identifiers ?? []).map(({ scheme, value }) => `${scheme} ${value}`),
    ...(record.provider_identities ?? []).map(({ kind, value }) => `${kind} ${value}`),
    ...(record.upc ? [`UPC ${record.upc}`] : []),
    ...(record.tmdb_id ? [`TMDB ${record.tmdb_id}`] : [])
  ];
  return (
    <section className="min-w-0 space-y-3 rounded-md border border-edge p-3">
      <div className="flex gap-3">
        {cover && <img src={cover} alt="" className="h-20 w-14 shrink-0 rounded object-cover" />}
        <div className="min-w-0">
          <p className="text-xs text-dim">{label}</p>
          <h3 className="break-words font-medium text-ink">{record.title}</h3>
          <p className="text-sm text-dim">{[record.year, ...formats].filter(Boolean).join(' · ')}</p>
        </div>
      </div>
      {identifiers.length > 0 && <p className="break-words text-sm text-dim">{identifiers.join(' · ')}</p>}
      {record.evidence && (
        <dl className="space-y-1 text-sm text-dim">
          <div>
            <dt className="inline">Source observations </dt>
            <dd className="inline text-ink">{record.evidence.edition_observations + record.evidence.provider_observations}</dd>
          </div>
          <div>
            <dt className="inline">Variants </dt>
            <dd className="inline text-ink">{record.dependents.variants}</dd>
          </div>
          <div>
            <dt className="inline">Collection memberships </dt>
            <dd className="inline text-ink">{record.dependents.collection_items}</dd>
          </div>
          <div>
            <dt className="inline">Relationships </dt>
            <dd className="inline text-ink">{record.evidence.relationships}</dd>
          </div>
          {record.watch_state && (
            <div>
              <dt className="inline">Watch state </dt>
              <dd className="inline text-ink">{record.watch_state}</dd>
            </div>
          )}
          {record.estimated_value != null && (
            <div>
              <dt className="inline">Estimated value </dt>
              <dd className="inline text-ink">
                {record.estimated_value} {record.valuation_currency}
              </dd>
            </div>
          )}
        </dl>
      )}
    </section>
  );
}

function EditionHierarchy({ plan }) {
  return (
    <section className="space-y-3">
      <h3 className="font-medium text-ink">One Work with distinct Editions</h3>
      {plan.warnings.length > 0 && (
        <ul aria-label="Identifier conflicts" className="space-y-1 border-l-2 border-warn pl-3 text-sm text-warn">
          {plan.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      )}
      <p className="text-sm text-dim">
        {plan.survivor_title} · {plan.edition_count} Editions · {plan.owned_copy_count} Owned Copies
      </p>
      {plan.fields_to_review.length > 0 && (
        <details className="text-sm text-dim">
          <summary className="cursor-pointer font-medium text-ink">Work fields to review</summary>
          <ul className="mt-2 space-y-1">
            {plan.fields_to_review.map(({ key, survivor, comparison, action }) => (
              <li key={key}>
                {key.replaceAll('_', ' ')} ·{' '}
                {action === 'fill' ? `Fill with ${comparison}` : `Choose between ${survivor} and ${comparison}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ul className="divide-y divide-edge border-y border-edge">
        {plan.editions.map((edition) => (
          <li key={edition.id} className="space-y-1 py-3 text-sm">
            <p className="font-medium text-ink">{edition.edition_name || edition.release_title || edition.format_label || 'Edition'}</p>
            <p className="text-dim">
              {[
                edition.action === 'move' ? `Move from ${edition.from_title}` : 'Keep on this Work',
                edition.format_label,
                edition.provider_item_id && `${edition.provider} ${edition.provider_item_id}`
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {edition.identifiers?.filter(({ target }) => target === 'edition').length > 0 && (
              <p className="break-words text-dim">
                {edition.identifiers
                  .filter(({ target }) => target === 'edition')
                  .map(({ scheme, value }) => `${scheme} ${value}`)
                  .join(' · ')}
              </p>
            )}
            {edition.asking_price && (
              <p className="text-dim">
                Source asking price{' '}
                {edition.asking_price.display || [edition.asking_price.amount, edition.asking_price.currency].filter(Boolean).join(' ')}
              </p>
            )}
            <ul className="space-y-1 pl-3 text-dim">
              {edition.owned_copies.map((copy) => (
                <li key={copy.id}>
                  {[copy.ownership_status || 'Copy', copy.condition, copy.location, copy.acquired_at?.slice(0, 10), copy.acquisition_notes]
                    .filter(Boolean)
                    .join(' · ')}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {plan.legacy_record_ids.length > 0 && (
        <p className="text-sm text-dim">Legacy formats need review before they can become Editions or Owned Copies.</p>
      )}
    </section>
  );
}

export default function LibraryConsolidationDrawer({ mediaId, candidateId, apiCall, onClose }) {
  const dialog = useRef(null);
  const [pair, setPair] = useState({ survivor: mediaId, candidate: candidateId });
  const [response, setResponse] = useState(null);
  const endpoint = `/media/${pair.survivor}/consolidation${pair.candidate ? `?candidate_id=${pair.candidate}` : ''}`;
  const current = response?.endpoint === endpoint ? response : null;

  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      trigger?.focus?.();
    };
  }, []);

  useEffect(() => {
    let active = true;
    apiCall('get', endpoint)
      .then((data) => {
        if (active) setResponse({ endpoint, data });
      })
      .catch((error) => {
        if (active) setResponse({ endpoint, error: error.message || 'Could not load the comparison.' });
      });
    return () => {
      active = false;
    };
  }, [apiCall, endpoint]);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="library-consolidation-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-3xl border-l border-edge bg-abyss text-ink backdrop:bg-void/72"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-edge p-4 sm:px-6">
          <h2 id="library-consolidation-title" className="text-xl font-semibold">
            Library Consolidation
          </h2>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {!current && (
            <p role="status" className="text-sm text-dim">
              Loading consolidation preview…
            </p>
          )}
          {current?.error && (
            <p role="alert" className="text-sm text-err">
              {current.error}
            </p>
          )}
          {current?.data?.candidates && (
            <>
              <RecordSummary record={current.data.record} label="Selected movie" />
              <h3 className="font-medium">Possible duplicates</h3>
              {current.data.candidates.length === 0 && <p className="text-sm text-dim">No likely duplicates in this library.</p>}
              <ul className="divide-y divide-edge border-y border-edge">
                {current.data.candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-3 px-2 py-3 text-left hover:bg-panel"
                      onClick={() => setPair({ survivor: mediaId, candidate: candidate.id })}
                    >
                      <span>
                        <span className="block font-medium">{candidate.title}</span>
                        <span className="block text-sm text-dim">
                          {[candidate.year, candidate.format, ...candidate.evidence].filter(Boolean).join(' · ')}
                        </span>
                      </span>
                      <span className="text-sm text-dim">Compare</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {current?.data?.plan && (
            <>
              <div className="flex flex-wrap gap-2">
                <button type="button" className="btn-ghost" onClick={() => setPair({ survivor: mediaId, candidate: null })}>
                  Possible duplicates
                </button>
                <button type="button" className="btn-ghost" onClick={() => setPair({ survivor: pair.candidate, candidate: pair.survivor })}>
                  Keep the other record
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <RecordSummary record={current.data.survivor} label="Proposed surviving record" />
                <RecordSummary record={current.data.comparison} label="Compared record" />
              </div>
              <EditionHierarchy plan={current.data.plan} />
            </>
          )}
        </div>
        {pair.candidate && current?.error && (
          <footer className="border-t border-edge p-4">
            <button type="button" className="btn-ghost" onClick={() => setPair({ survivor: mediaId, candidate: null })}>
              Find possible duplicates
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
}
