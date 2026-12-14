import { useEffect, useRef, useState } from 'react';
import { ConsolidationEventDetails, ConsolidationReasonField } from './ConsolidationReasonField';
import { posterUrl } from './app/AppPrimitives';
import { getOwnedFormatLabels } from './app/mediaFormats';

const suggestionNotices = {
  reject: 'Marked as not duplicates.',
  defer: 'Suggestion deferred.',
  restore: 'Suggestion restored.'
};

function SavedSuggestions({ id, title, suggestions, disabled, onRestore }) {
  if (!suggestions?.length) return null;
  return (
    <section aria-labelledby={id} className="space-y-2">
      <h3 id={id} className="font-medium">
        {title}
      </h3>
      <ul className="divide-y divide-edge border-y border-edge">
        {suggestions.map((suggestion) => (
          <li key={suggestion.feedback_id} className="flex flex-wrap items-start justify-between gap-3 px-2 py-3">
            <div className="min-w-0 space-y-1 break-words">
              <p>{suggestion.title}</p>
              <p className="text-sm text-dim">{[suggestion.year, suggestion.format].filter(Boolean).join(' · ')}</p>
              <p className="text-sm text-dim">
                {suggestion.reviewer_name || 'Reviewer unavailable'}
                {suggestion.created_at && (
                  <>
                    {' · '}
                    <time dateTime={suggestion.created_at}>{new Date(suggestion.created_at).toLocaleDateString()}</time>
                  </>
                )}
              </p>
              {(suggestion.reason || suggestion.reason_code) && (
                <p className="text-sm">{suggestion.reason || suggestion.reason_code.replaceAll('_', ' ')}</p>
              )}
            </div>
            <button
              type="button"
              className="btn-secondary"
              disabled={disabled}
              onClick={() => onRestore(suggestion.compared_id, suggestion.feedback_id)}
            >
              Restore suggestion
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RecordSummary({ record, label }) {
  const cover = posterUrl(record.poster_path);
  const formats = getOwnedFormatLabels(record.media_type || 'movie', record.owned_formats?.length ? record.owned_formats : [record.format]);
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
          <p className="text-sm text-dim">{[record.author, record.year, ...formats].filter(Boolean).join(' · ')}</p>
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

const WORK_METADATA_LABELS = { original_title: 'Original title', overview: 'Overview' };
const RELATIONSHIP_OUTCOMES = {
  self_link: 'Would link the surviving record to itself',
  collision: 'The surviving record already has this link',
  requires_move: 'Moves to the surviving record on Apply'
};

function RelationshipReview({ review }) {
  if (!review || (!review.links.length && !review.unavailable_count)) return null;
  return (
    <section className="space-y-2 border-y border-edge py-3" aria-label="Relationships to review">
      <h3 className="font-medium text-ink">Relationships to review</h3>
      {review.links.length > 0 && (
        <ul className="divide-y divide-edge text-sm">
          {review.links.map((link) => (
            <li key={link.id} className="space-y-1 py-2">
              <p className="break-words text-ink">{link.counterpart_title}</p>
              <p className="break-words text-dim">
                {link.direction === 'incoming' ? 'Incoming' : 'Outgoing'} · {link.kind.replaceAll('_', ' ')}
                {link.label && ` · ${link.label}`}
              </p>
              <p className="text-dim">{RELATIONSHIP_OUTCOMES[link.outcome]}</p>
            </li>
          ))}
        </ul>
      )}
      {review.unavailable_count > 0 && (
        <p className="text-sm text-dim">
          {review.unavailable_count === 1
            ? 'One archived or out-of-library relationship requires separate review.'
            : `${review.unavailable_count} archived or out-of-library relationships require separate review.`}
        </p>
      )}
    </section>
  );
}

function EditionHierarchy({ plan, adoptLegacy, onAdoptLegacy, metadataFields, onMetadataChange, disabled }) {
  const choices = plan.metadata_choices || [];
  const otherFields = plan.fields_to_review.filter(({ key }) => !choices.some((choice) => choice.key === key));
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
        {plan.survivor_title} · {plan.edition_count + Number(adoptLegacy)} Editions · {plan.owned_copy_count} Owned Copies
      </p>
      {choices.length > 0 && (
        <fieldset className="space-y-3 border-y border-edge py-3">
          <legend className="pr-2 text-sm font-medium text-ink">Work metadata</legend>
          {choices.map(({ key, survivor, comparison, selectable }) => (
            <div key={key} className="space-y-2 text-sm">
              <h4 className="font-medium text-ink">{WORK_METADATA_LABELS[key]}</h4>
              <dl className="grid gap-2 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-dim">Surviving record</dt>
                  <dd className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-ink">{survivor || 'Empty'}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-dim">Compared record</dt>
                  <dd className="max-h-24 overflow-auto whitespace-pre-wrap break-words text-ink">{comparison}</dd>
                </div>
              </dl>
              {selectable ? (
                <label className="flex items-center gap-2 text-ink">
                  <input
                    type="checkbox"
                    checked={metadataFields.includes(key)}
                    disabled={disabled}
                    onChange={(event) => onMetadataChange(key, event.target.checked)}
                  />
                  Use compared {WORK_METADATA_LABELS[key].toLowerCase()}
                </label>
              ) : (
                <p className="text-dim">Field controls require a separate review.</p>
              )}
            </div>
          ))}
        </fieldset>
      )}
      {otherFields.length > 0 && (
        <details className="text-sm text-dim">
          <summary className="cursor-pointer font-medium text-ink">Work fields to review</summary>
          <ul className="mt-2 space-y-1">
            {otherFields.map(({ key, survivor, comparison, action }) => (
              <li key={key}>
                {key.replaceAll('_', ' ')} ·{' '}
                {action === 'fill'
                  ? `Keep ${comparison} in the compared record’s history`
                  : `Keep ${survivor} · compared value ${comparison}`}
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
                edition.provider === 'legacy_media'
                  ? 'Legacy format · exact release unknown'
                  : edition.provider_item_id && `${edition.provider} ${edition.provider_item_id}`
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
      {plan.legacy_adoption ? (
        <div className="space-y-1">
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={adoptLegacy} disabled={disabled} onChange={(event) => onAdoptLegacy(event.target.checked)} />
            Create a legacy {plan.legacy_adoption.format_label} Edition
          </label>
          <p className="text-sm text-dim">
            From the legacy {plan.legacy_adoption.title} record’s format. Exact release and copy ownership are unknown.
          </p>
        </div>
      ) : (
        plan.legacy_record_ids.length > 0 && (
          <p className="text-sm text-dim">Legacy formats need review before they can become Editions or Owned Copies.</p>
        )
      )}
    </section>
  );
}

export default function LibraryConsolidationDrawer({ mediaId, candidateId, apiCall, onClose, onChanged, onOpenMergeReview }) {
  const dialog = useRef(null);
  const [pair, setPair] = useState({ survivor: mediaId, candidate: candidateId });
  const [response, setResponse] = useState(null);
  const [revision, setRevision] = useState(0);
  const [confirmation, setConfirmation] = useState(null);
  const [saving, setSaving] = useState(false);
  const [adoptedPreview, setAdoptedPreview] = useState(null);
  const [metadataReview, setMetadataReview] = useState(null);
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [decisionNote, setDecisionNote] = useState(null);
  const endpoint = `/media/${pair.survivor}/consolidation${pair.candidate ? `?candidate_id=${pair.candidate}` : ''}`;
  const current = response?.endpoint === endpoint && response.revision === revision ? response : null;
  const reason = decisionNote?.endpoint === endpoint ? decisionNote.text : '';
  const fingerprint = current?.data?.plan?.fingerprint;
  const metadataFields = fingerprint && metadataReview?.fingerprint === fingerprint ? metadataReview.fields : [];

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
        if (active) setResponse({ endpoint, revision, data });
      })
      .catch((error) => {
        if (active) setResponse({ endpoint, revision, error: error.message || 'Could not load the comparison.' });
      });
    return () => {
      active = false;
    };
  }, [apiCall, endpoint, revision]);

  async function confirmChange() {
    if (!confirmation || saving) return;
    const { action, comparedId, proof, survivorId = pair.survivor, reason: eventReason = '' } = confirmation;
    setSaving(true);
    setActionError('');
    try {
      await apiCall(
        'post',
        `/media/${survivorId}/consolidation/${action}`,
        action === 'apply'
          ? {
              compared_id: comparedId,
              fingerprint: proof,
              adopt_legacy_edition: confirmation.adoptLegacy,
              use_compared_fields: confirmation.metadataFields,
              reason: eventReason.trim()
            }
          : { compared_id: comparedId, operation_id: proof, reason: eventReason.trim() },
        { requireRecentReauthentication: true, reauthenticationReason: 'Confirm your password to change this Work consolidation.' }
      );
      setNotice(action === 'apply' ? 'Work consolidated.' : 'Work consolidation undone.');
      setPair({ survivor: pair.survivor, candidate: null });
      setRevision((value) => value + 1);
      onChanged?.(pair.survivor);
    } catch (error) {
      setActionError(error.response?.data?.error || error.message || 'Could not update the consolidation.');
      setRevision((value) => value + 1);
    } finally {
      setConfirmation(null);
      setAdoptedPreview(null);
      setSaving(false);
    }
  }

  async function decideSuggestion(decision, comparedId, feedbackId) {
    setSaving(true);
    setActionError('');
    setNotice('');
    try {
      const saved = await apiCall('post', `/media/${pair.survivor}/consolidation/suggestion`, {
        compared_id: comparedId,
        decision,
        ...(feedbackId ? { feedback_id: feedbackId } : { reason: reason.trim() })
      });
      setNotice(
        saved?.remaining_outcome === 'deferred'
          ? 'Dismissal removed. The suggestion is still deferred.'
          : saved?.remaining_outcome === 'rejected'
            ? 'Deferral removed. The suggestion is still marked as not duplicates.'
            : suggestionNotices[decision]
      );
      setDecisionNote(null);
      setPair({ survivor: pair.survivor, candidate: null });
      setAdoptedPreview(null);
    } catch (error) {
      setActionError(error.response?.data?.error || error.message || 'Could not update the suggestion.');
    } finally {
      setRevision((value) => value + 1);
      setSaving(false);
    }
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="library-consolidation-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!saving) onClose();
      }}
      className="fixed inset-y-0 left-auto right-0 m-0 h-dvh max-h-none w-full max-w-3xl border-l border-edge bg-abyss text-ink backdrop:bg-void/72"
    >
      <div className="flex h-full flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-edge p-4 sm:px-6">
          <h2 id="library-consolidation-title" className="text-xl font-semibold">
            Library Consolidation
          </h2>
          <button type="button" className="btn-ghost" disabled={saving} onClick={onClose}>
            Close
          </button>
        </header>
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-4 sm:p-6">
          {notice && (
            <p role="status" className="text-sm text-dim">
              {notice}
            </p>
          )}
          {actionError && (
            <p role="alert" className="text-sm text-err">
              {actionError}
            </p>
          )}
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
              <RecordSummary
                record={current.data.record}
                label={{ comic_book: 'Selected comic', book: 'Selected book' }[current.data.record.media_type] || 'Selected movie'}
              />
              {current.data.history?.length > 0 && (
                <section aria-labelledby="work-consolidation-history" className="space-y-2 border-t border-edge pt-4">
                  <h3 id="work-consolidation-history" className="font-medium">
                    Consolidation history
                  </h3>
                  <ol className="divide-y divide-edge">
                    {current.data.history.map((event) => {
                      const merged = event.action === 'merge';
                      return (
                        <li key={`${event.operation_id}:${event.action}`} className="space-y-2 py-3 text-sm">
                          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                            <p className="font-medium">{merged ? 'Works merged' : 'Merge undone'}</p>
                            <time dateTime={event.occurred_at} className="text-dim">
                              {new Date(event.occurred_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
                            </time>
                          </div>
                          <p className="break-words">
                            {merged ? 'Kept' : 'Separated from'} {event.survivor_title} · #{event.survivor_id}
                          </p>
                          <p className="break-words">
                            {merged ? 'Merged' : 'Restored'} {event.compared_title} · #{event.compared_id}
                          </p>
                          <p className="text-dim">
                            {event.edition_count} {event.edition_count === 1 ? 'Edition' : 'Editions'} affected ·{' '}
                            {event.copy_count === null
                              ? 'Copy count unavailable'
                              : `${event.copy_count} Owned ${event.copy_count === 1 ? 'Copy' : 'Copies'} affected`}
                          </p>
                          {event.editions?.length > 0 && (
                            <ul className="list-disc space-y-1 pl-4 text-dim">
                              {event.editions.map((edition) => (
                                <li key={edition.id}>{edition.name}</li>
                              ))}
                            </ul>
                          )}
                          {event.legacy_edition && (
                            <p className="text-dim">
                              {merged ? 'Provisional Edition added' : 'Provisional Edition removed'} · {event.legacy_edition}
                            </p>
                          )}
                          <ConsolidationEventDetails reviewerName={event.reviewer_name} reason={event.reason} />
                          {event.undo_available && (
                            <button
                              type="button"
                              className="btn-secondary"
                              disabled={saving || Boolean(confirmation)}
                              onClick={() =>
                                setConfirmation({
                                  action: 'undo',
                                  survivorId: event.survivor_id,
                                  comparedId: event.compared_id,
                                  proof: event.operation_id,
                                  title: event.compared_title,
                                  adoptLegacy: Boolean(event.legacy_edition)
                                })
                              }
                            >
                              Undo consolidation
                            </button>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                </section>
              )}
              <h3 className="font-medium">Possible duplicates</h3>
              {current.data.candidates.length === 0 && <p className="text-sm text-dim">No likely duplicates in this library.</p>}
              {['book', 'comic_book'].includes(current.data.record.media_type) && onOpenMergeReview && (
                <button type="button" className="btn-ghost" onClick={() => onOpenMergeReview(current.data.record)}>
                  Open Workspace Merge Review
                </button>
              )}
              <ul className="divide-y divide-edge border-y border-edge">
                {current.data.candidates.map((candidate) => (
                  <li key={candidate.id}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-3 px-2 py-3 text-left hover:bg-panel"
                      onClick={() => {
                        setConfirmation(null);
                        setPair({ survivor: pair.survivor, candidate: candidate.id });
                      }}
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
              <SavedSuggestions
                id="deferred-suggestions-title"
                title="Deferred suggestions"
                suggestions={current.data.deferred_suggestions}
                disabled={saving || Boolean(confirmation)}
                onRestore={(comparedId, feedbackId) => decideSuggestion('restore', comparedId, feedbackId)}
              />
              <SavedSuggestions
                id="dismissed-suggestions-title"
                title="Dismissed suggestions"
                suggestions={current.data.dismissed_suggestions}
                disabled={saving || Boolean(confirmation)}
                onRestore={(comparedId, feedbackId) => decideSuggestion('restore', comparedId, feedbackId)}
              />
            </>
          )}
          {current?.data?.plan && (
            <>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    if (!saving) {
                      setConfirmation(null);
                      setPair({ survivor: mediaId, candidate: null });
                    }
                  }}
                >
                  Possible duplicates
                </button>
                <button
                  type="button"
                  className="btn-ghost"
                  onClick={() => {
                    if (!saving) {
                      setConfirmation(null);
                      setPair({ survivor: pair.candidate, candidate: pair.survivor });
                    }
                  }}
                >
                  Keep the other record
                </button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <RecordSummary record={current.data.survivor} label="Proposed surviving record" />
                <RecordSummary record={current.data.comparison} label="Compared record" />
              </div>
              <EditionHierarchy
                plan={current.data.plan}
                adoptLegacy={adoptedPreview === current.data.plan.fingerprint}
                onAdoptLegacy={(checked) => setAdoptedPreview(checked ? current.data.plan.fingerprint : null)}
                metadataFields={metadataFields}
                onMetadataChange={(key, checked) =>
                  setMetadataReview({
                    fingerprint,
                    fields: checked ? [...metadataFields, key] : metadataFields.filter((field) => field !== key)
                  })
                }
                disabled={saving || Boolean(confirmation) || current.data.plan.blockers?.length > 0}
              />
              <RelationshipReview review={current.data.plan.relationship_review} />
              {current.data.plan.blockers?.length > 0 && (
                <ul aria-label="Apply blockers" className="space-y-1 border-l-2 border-warn pl-3 text-sm text-warn">
                  {current.data.plan.blockers.map((blocker) => (
                    <li key={blocker}>{blocker}</li>
                  ))}
                </ul>
              )}
              {!confirmation && (
                <ConsolidationReasonField value={reason} disabled={saving} onChange={(text) => setDecisionNote({ endpoint, text })} />
              )}
              <div className="flex flex-wrap gap-2">
                {current.data.plan.fingerprint && !current.data.plan.blockers?.length && (
                  <button
                    type="button"
                    className="btn-primary"
                    disabled={saving || Boolean(confirmation)}
                    onClick={() =>
                      setConfirmation({
                        action: 'apply',
                        comparedId: pair.candidate,
                        proof: current.data.plan.fingerprint,
                        title: current.data.plan.survivor_title,
                        adoptLegacy: adoptedPreview === current.data.plan.fingerprint,
                        metadataFields,
                        relationshipCount: current.data.plan.relationship_review?.links.length || 0,
                        editions: current.data.plan.edition_count + Number(adoptedPreview === current.data.plan.fingerprint),
                        copies: current.data.plan.owned_copy_count
                      })
                    }
                  >
                    Apply consolidation
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={saving || Boolean(confirmation)}
                  onClick={() => decideSuggestion('reject', pair.candidate)}
                >
                  Not duplicates
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  disabled={saving || Boolean(confirmation)}
                  onClick={() => decideSuggestion('defer', pair.candidate)}
                >
                  Defer
                </button>
              </div>
            </>
          )}
        </div>
        {confirmation && (
          <footer className="space-y-3 border-t border-edge p-4 sm:px-6">
            <p className="text-sm text-ink">
              {confirmation.action === 'apply'
                ? `Keep ${confirmation.title} with ${confirmation.editions} Editions and ${confirmation.copies} Owned ${confirmation.copies === 1 ? 'Copy' : 'Copies'}?`
                : `Restore ${confirmation.title} and return its moved Editions and links?`}
            </p>
            {confirmation.metadataFields?.length > 0 && (
              <p className="text-sm text-dim">
                Use the compared record’s {confirmation.metadataFields.map((key) => WORK_METADATA_LABELS[key].toLowerCase()).join(' and ')}.
              </p>
            )}
            {confirmation.relationshipCount > 0 && (
              <p className="text-sm text-dim">
                Move {confirmation.relationshipCount === 1 ? 'one relationship' : `${confirmation.relationshipCount} relationships`} to the
                surviving record.
              </p>
            )}
            {confirmation.action === 'undo' && confirmation.adoptLegacy && (
              <p className="text-sm text-dim">
                Undo also removes the provisional legacy Edition if it still has no edits or linked records.
              </p>
            )}
            <ConsolidationReasonField
              value={confirmation.reason || ''}
              disabled={saving}
              onChange={(text) => setConfirmation({ ...confirmation, reason: text })}
            />
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-ghost" disabled={saving} onClick={() => setConfirmation(null)}>
                Cancel
              </button>
              <button type="button" className="btn-primary" disabled={saving} onClick={confirmChange}>
                {saving ? 'Saving…' : confirmation.action === 'apply' ? 'Confirm Apply' : 'Confirm Undo'}
              </button>
            </div>
          </footer>
        )}
        {pair.candidate && current?.error && (
          <footer className="border-t border-edge p-4">
            <button
              type="button"
              className="btn-ghost"
              onClick={() => {
                if (!saving) {
                  setConfirmation(null);
                  setPair({ survivor: mediaId, candidate: null });
                }
              }}
            >
              Find possible duplicates
            </button>
          </footer>
        )}
      </div>
    </dialog>
  );
}
