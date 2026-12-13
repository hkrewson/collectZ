import { useEffect, useRef, useState } from 'react';
import { ConsolidationEventDetails, ConsolidationReasonField } from './ConsolidationReasonField';

function editionLabel(edition) {
  return [edition.name, edition.format, [edition.provider, edition.product_id].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
}

export default function EditionConsolidationDrawer({ mediaId, apiCall, onClose, onChanged }) {
  const dialog = useRef(null);
  const [response, setResponse] = useState(null);
  const [survivor, setSurvivor] = useState('');
  const [compared, setCompared] = useState('');
  const [review, setReview] = useState(null);
  const [confirmation, setConfirmation] = useState(false);
  const [undo, setUndo] = useState(null);
  const [applyReason, setApplyReason] = useState('');
  const [undoReason, setUndoReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const endpoint = `/media/${mediaId}/edition-consolidation`;
  const editions = response?.editions || [];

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
        if (active) setResponse(data);
      })
      .catch((reason) => {
        if (active) setError(reason.response?.data?.error || reason.message);
      });
    return () => {
      active = false;
    };
  }, [apiCall, endpoint, revision]);

  async function preview() {
    setBusy(true);
    setError('');
    setNotice('');
    setReview(null);
    setConfirmation(false);
    setApplyReason('');
    try {
      const params = new URLSearchParams({ survivor_id: survivor, compared_id: compared });
      const data = await apiCall('get', `${endpoint}?${params}`);
      setReview(data.review);
    } catch (reason) {
      setError(reason.response?.data?.error || reason.message);
    } finally {
      setBusy(false);
    }
  }

  async function mutate(action) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await apiCall(
        'post',
        `${endpoint}/${action}`,
        action === 'apply'
          ? {
              survivor_id: survivor,
              compared_id: compared,
              fingerprint: review.fingerprint,
              confirmed_same_release: true,
              reason: applyReason.trim()
            }
          : { operation_id: undo, reason: undoReason.trim() },
        { requireRecentReauthentication: true, reauthenticationReason: 'Confirm your password to change this Edition consolidation.' }
      );
      setNotice(action === 'apply' ? 'Editions consolidated.' : 'Edition consolidation undone.');
      setSurvivor('');
      setCompared('');
      setResponse(null);
      setRevision((value) => value + 1);
      onChanged();
    } catch (reason) {
      setError(reason.response?.data?.error || reason.message);
    } finally {
      setReview(null);
      setConfirmation(false);
      setUndo(null);
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="edition-consolidation-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-3xl border-l border-edge bg-abyss text-ink backdrop:bg-void/72"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-edge p-4 sm:px-6">
          <h2 id="edition-consolidation-title" className="text-xl font-semibold">
            Edition Consolidation
          </h2>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>
            Close
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {error && (
            <p role="alert" className="text-sm text-warn">
              {error}
            </p>
          )}
          {notice && (
            <p role="status" className="text-sm text-ok">
              {notice}
            </p>
          )}
          {!response && !error && <p className="text-sm text-dim">Loading Editions…</p>}
          {response && editions.length < 2 && <p className="text-sm text-dim">Two separate reviewed Editions are required to compare.</p>}
          {editions.length >= 2 && (
            <div className="space-y-3">
              <div className="grid gap-3 sm:grid-cols-2">
                {[
                  ['Edition to keep', survivor, setSurvivor, compared, false],
                  ['Edition to consolidate', compared, setCompared, survivor, true]
                ].map(([label, value, update, exclude, allowGroup]) => (
                  <label className="grid min-w-0 gap-1.5 text-sm text-dim" key={label}>
                    {label}
                    <select
                      className="input min-w-0"
                      value={value}
                      disabled={busy}
                      onChange={(event) => {
                        update(event.target.value);
                        setReview(null);
                        setUndo(null);
                      }}
                    >
                      <option value="">Select an Edition</option>
                      {editions
                        .filter(({ id, consolidated }) => id !== exclude && (allowGroup || !consolidated))
                        .map((edition) => (
                          <option key={edition.id} value={edition.id}>
                            {editionLabel(edition)}
                            {edition.consolidated ? ' · Grouped Editions' : ''}
                          </option>
                        ))}
                    </select>
                  </label>
                ))}
              </div>
              <button type="button" className="btn-secondary" disabled={busy || !survivor || !compared} onClick={preview}>
                Preview Editions
              </button>
            </div>
          )}
          {review && (
            <section className="space-y-3 border-t border-edge pt-4">
              <h3 className="font-medium">Same Edition review</h3>
              <p className="text-sm text-dim">
                {review.copies.length} Owned {review.copies.length === 1 ? 'Copy' : 'Copies'} · {review.observation_count} source
                observations
              </p>
              {[review.survivor, review.compared].map((edition) => (
                <div key={edition.id} className="space-y-1.5 rounded-md border border-edge p-3 text-sm">
                  <p className="break-words font-medium">{editionLabel(edition)}</p>
                  <p className="text-dim">{review.copies.filter(({ edition_id }) => edition_id === edition.id).length} copies</p>
                  {review.identifiers
                    .filter(({ edition_id }) => edition_id === edition.id)
                    .map(({ scheme, value, provider }, index) => (
                      <p key={index} className="break-all text-dim">
                        {scheme} {value}
                        {provider ? ` · ${provider}` : ''}
                      </p>
                    ))}
                </div>
              ))}
              {review.blockers.length ? (
                <ul aria-label="Consolidation blockers" className="space-y-1 border-l-2 border-warn pl-3 text-sm text-warn">
                  {review.blockers.map((blocker) => (
                    <li key={blocker}>{blocker}</li>
                  ))}
                </ul>
              ) : (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={confirmation}
                      disabled={busy}
                      onChange={(event) => setConfirmation(event.target.checked)}
                    />
                    These records represent the same release
                  </label>
                  <ConsolidationReasonField value={applyReason} onChange={setApplyReason} disabled={busy} />
                  <button type="button" className="btn-primary" disabled={!confirmation || busy} onClick={() => mutate('apply')}>
                    Apply Edition consolidation
                  </button>
                </>
              )}
            </section>
          )}
          {response?.history?.length > 0 && (
            <section aria-labelledby="edition-consolidation-history" className="space-y-2 border-t border-edge pt-4">
              <h3 id="edition-consolidation-history" className="font-medium">
                Consolidation history
              </h3>
              <ol className="divide-y divide-edge">
                {response.history.map((event) => {
                  const [kept, ...grouped] = event.editions;
                  const isMerge = event.action === 'merge';
                  const groupedLabels = grouped.map(editionLabel).join(' + ');
                  return (
                    <li key={`${event.operation_id}:${event.action}`} className="space-y-2 py-3 text-sm">
                      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                        <p className="font-medium">{isMerge ? 'Editions merged' : 'Merge undone'}</p>
                        <time dateTime={event.occurred_at} className="text-dim">
                          {new Date(event.occurred_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                        </time>
                      </div>
                      <div className="space-y-1 break-words">
                        <p>
                          {isMerge ? 'Kept' : 'Separated from'} {editionLabel(kept)}
                        </p>
                        <p>
                          {isMerge ? 'Grouped' : 'Restored'} {groupedLabels}
                        </p>
                        <p className="text-dim">
                          {event.copy_count === null
                            ? 'Copy count unavailable'
                            : `${event.copy_count} ${event.copy_count === 1 ? 'copy' : 'copies'} affected`}
                        </p>
                      </div>
                      <ConsolidationEventDetails reviewerName={event.reviewer_name} reason={event.reason} />
                      {event.undo_available &&
                        (undo === event.operation_id ? (
                          <div className="space-y-2 border-l-2 border-brand pl-3">
                            <p>Restore the previous grouping for {groupedLabels}?</p>
                            <ConsolidationReasonField value={undoReason} onChange={setUndoReason} disabled={busy} />
                            <div className="flex gap-2">
                              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setUndo(null)}>
                                Cancel
                              </button>
                              <button type="button" className="btn-primary" disabled={busy} onClick={() => mutate('undo')}>
                                Confirm Undo
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="btn-secondary"
                            disabled={busy}
                            onClick={() => {
                              setUndoReason('');
                              setUndo(event.operation_id);
                            }}
                          >
                            Undo Edition consolidation
                          </button>
                        ))}
                    </li>
                  );
                })}
              </ol>
            </section>
          )}
        </div>
      </div>
    </dialog>
  );
}
