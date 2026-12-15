import { notifyAttentionChanged } from './app/AttentionMenu';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CollectionPaginationFooter,
  DetailDrawerShell,
  FixedPageShell,
  SectionTabs,
  UtilityPageHeader,
  cx,
  detectBarcodeCapturePayloadFromFile,
  extractIdentifierCandidatesFromFile,
  inferBookBarcodeIdentifier,
  posterUrl,
  supportsBarcodeCapture
} from './app/AppPrimitives';
import { batchEditionEvidence, canIncludeBatchEdition } from '../lib/batchEditionEvidence';
import { captureBatchSummary } from '../lib/captureBatchSummary';
import ImportWorkspaceHeader from './ImportWorkspaceHeader';
import LibraryConsolidationDrawer from './LibraryConsolidationDrawer';

const BATCH_REVIEW_TABS = ['Overview', 'Editions', 'Technical', 'Source', 'Provenance'];
const BATCH_MATCH_LABELS = {
  exact_edition: 'Exact Edition match',
  existing_work: 'Existing Work match',
  needs_choice: 'Multiple Work matches',
  new_work: 'No library match',
  missing_identity: 'Missing identity',
  needs_review: 'Needs review',
  needs_status_mapping: 'Collection status needs review',
  excluded_source_state: 'Excluded collection status'
};

const INTAKE_TABS = [
  { id: 'captures', label: 'Captures' },
  { id: 'batches', label: 'Collection batches' },
  { id: 'files', label: 'Staged files' }
];

const STATUS_TABS = [
  { id: 'active', label: 'Active' },
  { id: 'new', label: 'New' },
  { id: 'reviewed', label: 'Reviewed' },
  { id: 'converted', label: 'Converted' },
  { id: 'discarded', label: 'Discarded' },
  { id: 'all', label: 'All' }
];

const REVIEW_TABS = [
  { id: 'all', label: 'All' },
  { id: 'needs_choice', label: 'Needs choice' },
  { id: 'ready', label: 'Ready to add' },
  { id: 'no_match', label: 'No match' },
  { id: 'missing_details', label: 'Missing details' },
  { id: 'problems', label: 'Problems' }
];

const CAPTURE_TYPES = [
  { value: 'manual_note', label: 'Note' },
  { value: 'barcode', label: 'Barcode' },
  { value: 'photo', label: 'Photo' },
  { value: 'ocr_text', label: 'OCR text' }
];

const SOURCE_FILTERS = [
  { value: 'all', label: 'All sources' },
  { value: 'scanner', label: 'Scanner app' },
  { value: 'web', label: 'Web capture' }
];

const OBJECT_TYPES = [
  { value: 'other', label: 'Other' },
  { value: 'book', label: 'Book' },
  { value: 'comic_book', label: 'Comic' },
  { value: 'movie', label: 'Movie' },
  { value: 'tv_series', label: 'TV' },
  { value: 'audio', label: 'Audio' },
  { value: 'game', label: 'Game' },
  { value: 'art', label: 'Art' },
  { value: 'collectible', label: 'Collectible' },
  { value: 'event_item', label: 'Event item' }
];

const MEDIA_IMPORT_TYPES = OBJECT_TYPES.filter((option) =>
  ['book', 'comic_book', 'movie', 'tv_series', 'audio', 'game'].includes(option.value)
);
const MEDIA_IMPORT_TYPE_VALUES = new Set(MEDIA_IMPORT_TYPES.map((option) => option.value));

const EMPTY_FORM = {
  title: '',
  capture_type: 'manual_note',
  object_type: 'other',
  barcode: '',
  symbology: '',
  image_path: '',
  image_file: null,
  ocr_text: '',
  notes: ''
};

const EMPTY_FORM_LOOKUP = {
  loading: false,
  matches: [],
  lookup: null,
  error: null,
  barcode: '',
  lookedUp: false
};

function EvidenceField({ label, value, mono = false }) {
  return (
    <div className="min-w-0">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-ghost">{label}</dt>
      <dd className={cx('mt-1 break-words text-sm text-ink', mono && 'font-mono text-xs')}>{value || 'Not supplied'}</dd>
    </div>
  );
}

function EvidenceList({ entries, emptyMessage }) {
  if (!entries.length) return <p className="text-sm text-ghost">{emptyMessage}</p>;
  return (
    <dl className="divide-y divide-edge rounded-lg border border-edge">
      {entries.map(({ label, value }) => (
        <div key={label} className="grid gap-1 px-3 py-2 sm:grid-cols-[9rem_1fr]">
          <dt className="text-xs font-medium capitalize text-ghost">{label.replaceAll('_', ' ')}</dt>
          <dd className="break-words text-sm text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function typeLabel(value, options) {
  return options.find((option) => option.value === value)?.label || value || 'Item';
}

function dateLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const BATCH_LIST_PAGE_SIZE = 25;
const BATCH_MATCH_FILTERS = [
  ['all', 'All matches'],
  ['exact_edition', 'Exact Edition'],
  ['existing_work', 'Existing Work'],
  ['needs_choice', 'Multiple Work matches'],
  ['new_work', 'No match'],
  ['unresolved', 'Other review issues']
];

function batchPlannedOutcome(item) {
  if (item.apply_error) return item.apply_error;
  if (item.match_changed) return 'The library match changed. Review it and choose Include again.';
  if (item.additional_copy_edition_id) {
    return item.additional_copy_edition_id === item.existing_edition_id
      ? 'Add one physical copy to this Edition.'
      : 'The Edition changed. Choose Include or confirm the additional copy again.';
  }
  if (item.classification === 'needs_choice' && !item.selected_media_id) return 'Choose which Work should receive this Edition.';
  if (['needs_review', 'missing_identity'].includes(item.classification)) return item.reason;
  const target =
    item.classification === 'new_work'
      ? 'Create a Work and Edition.'
      : ['existing_work', 'needs_choice'].includes(item.classification)
        ? 'Add a new Edition to the Work.'
        : '';
  return [target, item.planned_outcome].filter(Boolean).join(' ');
}

function batchEditionListEntry(item) {
  const evidence = batchEditionEvidence(item);
  const candidates = item.candidates || [];
  const match = candidates.find(({ media_id }) => media_id === item.selected_media_id) || (candidates.length === 1 ? candidates[0] : null);
  const matchedTitle = match && (match.year ? `${match.title} (${match.year})` : match.title);
  const editionName = item.existing_edition_label || evidence.edition || evidence.mediaFormat;
  const matchDetail = [matchedTitle || (candidates.length > 1 ? `${candidates.length} candidate Works` : null), editionName]
    .filter(Boolean)
    .join(' · ');
  const searchText = [
    item.title,
    evidence.releaseTitle,
    editionName,
    evidence.mediaFormat,
    evidence.blurayProductId,
    evidence.upc,
    evidence.ean,
    evidence.asin,
    ...candidates.map(({ title }) => title)
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const reviewStatus = item.status === 'converted' ? 'applied' : item.decision;
  return { item, matchDetail, searchText, reviewStatus };
}

function BatchEditionList({
  entries,
  selectedId,
  search,
  matchFilter,
  statusFilter,
  page,
  onFilters,
  onPage,
  onReview,
  onCompare,
  working
}) {
  const pageCount = Math.max(1, Math.ceil(entries.length / BATCH_LIST_PAGE_SIZE));
  const activePage = Math.min(page, pageCount);
  const visible = entries.slice((activePage - 1) * BATCH_LIST_PAGE_SIZE, activePage * BATCH_LIST_PAGE_SIZE);
  return (
    <section aria-label="Collected editions">
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto]">
        <label className="grid gap-1 text-sm text-dim">
          Search editions
          <input type="search" className="input" value={search} onChange={(event) => onFilters('search', event.target.value)} />
        </label>
        <label className="grid gap-1 text-sm text-dim">
          Library match
          <select className="input" value={matchFilter} onChange={(event) => onFilters('matchFilter', event.target.value)}>
            {BATCH_MATCH_FILTERS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm text-dim">
          Review status
          <select className="input" value={statusFilter} onChange={(event) => onFilters('statusFilter', event.target.value)}>
            <option value="unapplied">Unapplied</option>
            <option value="all">All statuses</option>
            <option value="pending">Pending</option>
            <option value="include">Included</option>
            <option value="applied">Applied</option>
            <option value="skip">Skipped</option>
          </select>
        </label>
      </div>
      <p className="my-3 text-sm text-dim" role="status">
        {entries.length} {entries.length === 1 ? 'edition' : 'editions'}
      </p>
      {visible.length ? (
        <ul className="divide-y divide-edge border-y border-edge" aria-label="Edition results">
          {visible.map(({ item, matchDetail, reviewStatus }) => {
            const selected = selectedId === item.id;
            const candidates = item.candidates || [];
            const first = candidates.find(({ media_id }) => media_id === item.selected_media_id) || candidates[0];
            const second = candidates.find(({ media_id }) => media_id !== first?.media_id);
            return (
              <li key={item.id} className={cx('grid gap-2 px-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]', selected && 'bg-raised/50')}>
                <div className="min-w-0 space-y-1">
                  <button
                    type="button"
                    className="break-words text-left font-medium text-ink underline-offset-4 hover:underline"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => onReview(item.id)}
                  >
                    {item.title || 'Untitled edition'}
                  </button>
                  <p className="text-sm text-dim">
                    {BATCH_MATCH_LABELS[item.classification] || 'Needs review'}
                    {matchDetail && ` · ${matchDetail}`}
                  </p>
                  <p className={cx('text-sm', item.match_changed || item.apply_error ? 'text-warn' : 'text-dim')}>
                    {reviewStatus === 'applied' ? 'Applied' : reviewStatus === 'skip' ? 'Skipped' : batchPlannedOutcome(item)}
                    {reviewStatus === 'include' && !item.match_changed && <span className="ml-2 text-ink">Included</span>}
                  </p>
                </div>
                {item.classification === 'needs_choice' && reviewStatus !== 'applied' && onCompare && first && second && (
                  <button
                    type="button"
                    className="btn-secondary btn-sm self-start justify-self-start"
                    disabled={working}
                    onClick={() => onCompare(item.id, { mediaId: first.media_id, candidateId: second.media_id })}
                  >
                    Compare in Library
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-sm text-dim">No editions in this view.</p>
      )}
      {pageCount > 1 && (
        <CollectionPaginationFooter
          page={activePage}
          totalPages={pageCount}
          hasMore={activePage < pageCount}
          showPageSize={false}
          onPrevious={() => onPage(activePage - 1)}
          onNext={() => onPage(activePage + 1)}
        />
      )}
    </section>
  );
}

function BatchReviewDrawer({ detail, loading, working, onClose, onDecision, onApply, onReload, onCompare, canManageContent = true }) {
  const [tab, setTab] = useState('Editions');
  const [selectionId, setSelectionId] = useState(null);
  const [showDetail, setShowDetail] = useState(false);
  const [filters, setFilters] = useState({ search: '', matchFilter: 'all', statusFilter: 'unapplied' });
  const [page, setPage] = useState(1);
  const [target, setTarget] = useState(null);
  const [comparison, setComparison] = useState(null);
  const allItems = Array.isArray(detail?.items) ? detail.items : [];
  const conflictCount = allItems.filter(
    (item) =>
      item.status !== 'converted' &&
      (item.match_changed || ['needs_choice', 'missing_identity', 'needs_review', 'needs_status_mapping'].includes(item.classification))
  ).length;
  const item = allItems.find(({ id }) => id === selectionId);
  const searchTerms = filters.search.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const visibleEntries = allItems.map(batchEditionListEntry).filter(({ item: entry, searchText, reviewStatus }) => {
    const matchFilter = filters.matchFilter;
    const matches =
      matchFilter === 'all' ||
      matchFilter === entry.classification ||
      (matchFilter === 'unresolved' && !BATCH_MATCH_FILTERS.some(([classification]) => classification === entry.classification));
    const status = filters.statusFilter;
    return (
      matches &&
      (status === 'all' || status === reviewStatus || (status === 'unapplied' && reviewStatus !== 'applied')) &&
      searchTerms.every((term) => searchText.includes(term))
    );
  });
  const cursor = visibleEntries.findIndex((entry) => entry.item.id === selectionId);
  const candidates = item?.candidates || [];
  const selectedMovie =
    target && target.itemId === item?.id && (!target.mediaId || candidates.some(({ media_id }) => media_id === target.mediaId))
      ? target.mediaId
      : item?.selected_media_id;
  const requiresMovie = item?.classification === 'needs_choice';
  const comparisonAnchor = selectedMovie || candidates[0]?.media_id;
  const alternatives = candidates.filter(({ media_id }) => media_id !== comparisonAnchor);
  const comparisonMovie =
    comparison?.itemId === item?.id && alternatives.some(({ media_id }) => media_id === comparison.mediaId)
      ? comparison.mediaId
      : alternatives[0]?.media_id;
  const evidence = batchEditionEvidence(item || {});
  const batch = detail?.batch;
  const summary = captureBatchSummary(batch);
  const traversalReady = ['ready', 'completed_with_errors'].includes(batch?.status);
  const includedCount = allItems.filter((entry) => entry.decision === 'include' && entry.status !== 'converted').length;
  return (
    <DetailDrawerShell onClose={onClose} panelClassName="max-w-2xl" testId="capture-batch-review-drawer">
      <div className="flex h-full flex-col">
        <div className="border-b border-edge px-5 py-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-ink">Blu-ray edition review</h2>
              <p className="mt-1 text-sm text-ghost">
                {batch
                  ? `${summary.countLabel} · ${includedCount} included · ${batch.applied_item_count} applied · ${summary.statusLabel}`
                  : 'Loading batch…'}
              </p>
            </div>
            <button type="button" className="btn-icon" aria-label="Close batch review" onClick={onClose}>
              ×
            </button>
          </div>
          <div className="mt-4 flex gap-4 overflow-x-auto" role="tablist" aria-label="Batch review details">
            {BATCH_REVIEW_TABS.map((name) => (
              <button
                key={name}
                type="button"
                role="tab"
                aria-selected={tab === name}
                disabled={!item && ['Technical', 'Source', 'Provenance'].includes(name)}
                className={cx('border-b-2 pb-2 text-xs', tab === name ? 'border-accent text-ink' : 'border-transparent text-ghost')}
                onClick={() => setTab(name)}
              >
                {name}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loading ? <div className="text-sm text-ghost">Loading batch review…</div> : null}
          {!loading && tab === 'Overview' ? (
            <div className="grid grid-cols-2 gap-4 text-sm">
              {summary.hasIssues ? (
                <div className="col-span-2 rounded-md border border-warn/40 bg-warn/5 p-3 text-warn">
                  <div className="font-medium">{summary.statusLabel}</div>
                  <div className="mt-1 text-xs">{summary.countLabel}. Open the browser companion and choose Retry failed editions.</div>
                </div>
              ) : null}
              <div>
                <div className="text-xs text-ghost">Traversal</div>
                <div className="mt-1 text-ink">
                  Page {batch?.current_page || 0} of {batch?.total_pages || 'unknown'}
                </div>
              </div>
              <div>
                <div className="text-xs text-ghost">Review conflicts</div>
                <div className="mt-1 text-ink">{conflictCount}</div>
              </div>
              <div>
                <div className="text-xs text-ghost">Enriched editions</div>
                <div className="mt-1 text-ink">{batch?.enriched_item_count || 0}</div>
              </div>
              <div>
                <div className="text-xs text-ghost">Need retry</div>
                <div className="mt-1 text-ink">{batch?.enrichment_failed_item_count || 0}</div>
              </div>
              {batch?.pause_reason ? (
                <div className="col-span-2 rounded-md border border-warn/40 p-3 text-warn">
                  Paused: {batch.pause_reason.replaceAll('_', ' ')}
                </div>
              ) : null}
            </div>
          ) : null}
          {!loading && tab === 'Editions' ? (
            <div>
              {showDetail && item ? (
                <div className="mb-4 flex items-center justify-between gap-3">
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setShowDetail(false)}>
                    Back to editions
                  </button>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={cursor <= 0}
                      onClick={() => setSelectionId(visibleEntries[cursor - 1].item.id)}
                      aria-label="Previous edition"
                    >
                      ←
                    </button>
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={cursor < 0 || cursor >= visibleEntries.length - 1}
                      onClick={() => setSelectionId(visibleEntries[cursor + 1].item.id)}
                      aria-label="Next edition"
                    >
                      →
                    </button>
                  </div>
                </div>
              ) : null}
              {showDetail && item ? (
                <article className="rounded-lg border border-edge p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="font-medium text-ink">{item.title || 'Untitled edition'}</h3>
                      <p className="mt-1 text-xs text-ghost">
                        {BATCH_MATCH_LABELS[item.classification] || 'Needs review'} · {item.source_status || 'status not provided'}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <span
                        className={cx(
                          'rounded-full border px-2 py-1 text-xs',
                          evidence.enrichmentStatus === 'enriched' ? 'border-ok/40 text-ok' : 'border-warn/40 text-warn'
                        )}
                      >
                        {evidence.enrichmentStatus === 'enriched' ? 'Details verified' : 'Details incomplete'}
                      </span>
                      <span className="rounded-full border border-edge px-2 py-1 text-xs text-ghost">{item.decision}</span>
                    </div>
                  </div>
                  {item.reason ? <p className="mt-3 text-sm text-dim">{item.reason}</p> : null}
                  {item.match_changed && (
                    <p className="mt-3 text-sm text-warn" role="status">
                      The library match changed. Review it and choose Include again.
                    </p>
                  )}
                  {item.planned_outcome ? (
                    <div className="mt-3 rounded-md border border-edge bg-raised/40 p-3 text-sm text-ink">
                      <span className="text-xs font-medium uppercase tracking-wide text-ghost">CollectZ outcome</span>
                      <p className="mt-1">
                        {item.additional_copy_edition_id && item.additional_copy_edition_id !== item.existing_edition_id
                          ? 'The Edition changed. Choose Include or confirm the additional copy again.'
                          : item.additional_copy_edition_id
                            ? 'Add one physical copy to this Edition.'
                            : item.planned_outcome}
                      </p>
                    </div>
                  ) : null}
                  {requiresMovie ? (
                    <label className="mt-3 block text-sm text-dim">
                      Existing movie
                      <select
                        className="input mt-1"
                        value={selectedMovie || ''}
                        disabled={working || !canManageContent || item.status === 'converted'}
                        onChange={(event) => setTarget({ itemId: item.id, mediaId: Number(event.target.value) })}
                      >
                        <option value="">Choose a movie</option>
                        {candidates.map((candidate) => (
                          <option key={candidate.media_id} value={candidate.media_id}>
                            {[candidate.title, candidate.year, ...(candidate.owned_formats || [])].filter(Boolean).join(' · ')} (#
                            {candidate.media_id})
                          </option>
                        ))}
                      </select>
                    </label>
                  ) : candidates.length ? (
                    <div className="mt-3 text-xs text-ghost">
                      {candidates.map((candidate) => `${candidate.title}${candidate.year ? ` (${candidate.year})` : ''}`).join(' · ')}
                      {item.existing_edition_label && ` · ${item.existing_edition_label}`}
                    </div>
                  ) : null}
                  {requiresMovie && onCompare && comparisonAnchor && comparisonMovie && item.status !== 'converted' && (
                    <div className="mt-3 flex flex-wrap items-end gap-3">
                      {alternatives.length > 1 && (
                        <label className="text-sm text-dim">
                          Compare with
                          <select
                            className="input mt-1"
                            value={comparisonMovie}
                            disabled={working}
                            onChange={(event) => setComparison({ itemId: item.id, mediaId: Number(event.target.value) })}
                          >
                            {alternatives.map(({ media_id, title, year, owned_formats }) => (
                              <option key={media_id} value={media_id}>
                                {[title, year, ...(owned_formats || [])].filter(Boolean).join(' · ')} (#{media_id})
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={working}
                        onClick={() => onCompare({ mediaId: comparisonAnchor, candidateId: comparisonMovie })}
                      >
                        Compare in Library
                      </button>
                    </div>
                  )}
                  <div className="mt-4 grid gap-4 sm:grid-cols-[5rem_1fr]">
                    {evidence.coverUrl ? (
                      <img
                        className="h-auto w-20 rounded border border-edge object-cover"
                        src={evidence.coverUrl}
                        alt={`Cover for ${evidence.releaseTitle || item.title}`}
                      />
                    ) : (
                      <div className="flex h-28 w-20 items-center justify-center rounded border border-dashed border-edge px-2 text-center text-[10px] text-ghost">
                        No cover supplied
                      </div>
                    )}
                    <dl className="grid grid-cols-2 gap-x-4 gap-y-3">
                      <EvidenceField label="Release title" value={evidence.releaseTitle} />
                      <EvidenceField label="Media format" value={evidence.mediaFormat} />
                      <EvidenceField label="Edition" value={evidence.edition} />
                      <EvidenceField label="Country" value={evidence.country} />
                      <EvidenceField label="Release year" value={evidence.year} />
                      <EvidenceField label="Blu-ray ID" value={evidence.blurayProductId} mono />
                      <EvidenceField label="UPC / EAN" value={evidence.upc || evidence.ean} mono />
                      <EvidenceField label="ASIN" value={evidence.asin} mono />
                    </dl>
                  </div>
                  {evidence.enrichmentStatus !== 'enriched' ? (
                    <div className="mt-4 rounded-md border border-warn/40 bg-warn/5 p-3 text-sm text-warn">
                      Detail enrichment did not complete
                      {evidence.enrichmentError ? `: ${evidence.enrichmentError.replaceAll('_', ' ')}` : ''}. This edition cannot be
                      included yet; use Retry failed editions in the browser companion.
                    </div>
                  ) : null}
                  {item.apply_error ? <div className="mt-3 text-sm text-err">{item.apply_error}</div> : null}
                  {item.disposition === 'owned' && item.existing_owned_copy_count > 0 ? (
                    <p className="mt-3 text-sm text-muted">
                      {item.existing_owned_copy_count} {item.existing_owned_copy_count === 1 ? 'copy' : 'copies'} already recorded.
                    </p>
                  ) : null}
                  <div className="mt-4 flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-secondary btn-sm"
                      disabled={
                        working ||
                        !canManageContent ||
                        item.status === 'converted' ||
                        (item.decision === 'include' &&
                          !item.match_changed &&
                          !item.additional_copy_edition_id &&
                          selectedMovie === item.selected_media_id) ||
                        (requiresMovie && !selectedMovie) ||
                        !canIncludeBatchEdition(item)
                      }
                      onClick={() => onDecision(item, 'include', null, requiresMovie ? selectedMovie : null)}
                    >
                      Include
                    </button>
                    {item.disposition === 'owned' && item.existing_edition_id && item.existing_owned_copy_count > 0 ? (
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        disabled={
                          working ||
                          !canManageContent ||
                          item.status === 'converted' ||
                          item.additional_copy_edition_id === item.existing_edition_id
                        }
                        onClick={() => onDecision(item, 'include', item.existing_edition_id)}
                      >
                        Include and add a copy
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      disabled={working || !canManageContent || item.status === 'converted'}
                      onClick={() => onDecision(item, 'skip')}
                    >
                      Skip
                    </button>
                  </div>
                </article>
              ) : (
                <>
                  {item && item.status !== 'converted' && cursor < 0 && (
                    <button type="button" className="btn-ghost btn-sm mb-3 max-w-full text-left" onClick={() => setShowDetail(true)}>
                      Review selected edition · {item.title || 'Untitled edition'}
                    </button>
                  )}
                  <BatchEditionList
                    {...filters}
                    entries={visibleEntries}
                    selectedId={selectionId}
                    page={page}
                    working={working}
                    onFilters={(name, value) => {
                      setFilters((current) => ({ ...current, [name]: value }));
                      setPage(1);
                    }}
                    onPage={setPage}
                    onReview={(id) => {
                      setSelectionId(id);
                      setShowDetail(true);
                    }}
                    onCompare={
                      onCompare &&
                      ((id, pair) => {
                        setSelectionId(id);
                        onCompare(pair);
                      })
                    }
                  />
                </>
              )}
            </div>
          ) : null}
          {!loading && tab === 'Technical' ? (
            item ? (
              <div className="space-y-5">
                <dl className="grid grid-cols-2 gap-4">
                  <EvidenceField label="Studio" value={evidence.studio} />
                  <EvidenceField label="Runtime" value={evidence.runtime} />
                  <EvidenceField label="Content rating" value={evidence.contentRating} />
                  <EvidenceField label="Release date" value={evidence.releaseDate} />
                </dl>
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ghost">Disc specifications</h3>
                  <EvidenceList entries={evidence.specs} emptyMessage="No technical specifications were supplied by the detail page." />
                </div>
                <div>
                  <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ghost">Provider ratings</h3>
                  <EvidenceList entries={evidence.ratings} emptyMessage="No provider ratings were supplied." />
                </div>
              </div>
            ) : (
              <p className="text-sm text-ghost">Choose an edition to inspect its technical evidence.</p>
            )
          ) : null}
          {!loading && tab === 'Source' ? (
            item ? (
              <div className="space-y-5">
                <dl className="grid grid-cols-2 gap-4">
                  <EvidenceField label="Blu-ray product ID" value={evidence.blurayProductId} mono />
                  <EvidenceField label="Blu-ray content ID" value={evidence.blurayContentId} mono />
                  <EvidenceField label="Global product ID" value={evidence.blurayGlobalProductId} mono />
                  <EvidenceField label="Global parent ID" value={evidence.blurayGlobalParentId} mono />
                  <EvidenceField label="Category ID" value={evidence.blurayCategoryId} mono />
                  <EvidenceField label="IMDb ID" value={evidence.imdbId} mono />
                  <EvidenceField label="UPC" value={evidence.upc} mono />
                  <EvidenceField label="EAN" value={evidence.ean} mono />
                  <EvidenceField label="ASIN" value={evidence.asin} mono />
                </dl>
                <div className="flex flex-wrap gap-3 text-sm">
                  {evidence.sourceUrl ? (
                    <a className="text-accent" href={evidence.sourceUrl} target="_blank" rel="noreferrer">
                      Open edition source
                    </a>
                  ) : null}
                  {batch?.source_url ? (
                    <a className="text-accent" href={batch.source_url} target="_blank" rel="noreferrer">
                      Open collection source
                    </a>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="text-sm text-ghost">Choose an edition to inspect its provider identifiers.</p>
            )
          ) : null}
          {!loading && tab === 'Provenance' ? (
            item ? (
              <div className="space-y-4 text-sm">
                <div className="rounded-lg border border-edge p-4">
                  <h3 className="font-medium text-ink">Evidence trail</h3>
                  <p className="mt-2 text-dim">
                    The collection page established the provider collection state and list position. The exact Blu-ray.com product page
                    supplied edition, format, identifiers, release details, cover, and technical facts before review.
                  </p>
                </div>
                <dl className="grid grid-cols-2 gap-4">
                  <EvidenceField label="Status evidence" value={evidence.ownershipBasis?.replaceAll('_', ' ')} />
                  <EvidenceField label="Detail enrichment" value={evidence.enrichmentStatus?.replaceAll('_', ' ')} />
                  <EvidenceField label="Extension version" value={evidence.extensionVersion} mono />
                  <EvidenceField label="Captured at" value={evidence.capturedAt ? dateLabel(evidence.capturedAt) : null} />
                </dl>
                <p className="text-xs text-ghost">Credentials, cookies, and raw private page HTML are not stored with this evidence.</p>
              </div>
            ) : (
              <p className="text-sm text-ghost">Choose an edition to inspect its provenance.</p>
            )
          ) : null}
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-edge px-5 py-4">
          <button type="button" className="btn-ghost btn-sm" disabled={working} onClick={onReload}>
            Refresh
          </button>
          <div className="text-right">
            {!traversalReady ? (
              <p className="mb-1 text-[11px] text-ghost">Wait for collection traversal to finish before applying.</p>
            ) : !includedCount ? (
              <p className="mb-1 text-[11px] text-ghost">Review an edition and choose Include first.</p>
            ) : null}
            <button
              type="button"
              className="btn-primary btn-sm"
              disabled={working || !traversalReady || !includedCount || !canManageContent}
              onClick={async () => {
                if (await onApply()) {
                  setTab('Editions');
                  setShowDetail(false);
                  if (filters.statusFilter === 'include') {
                    setFilters((current) => ({ ...current, statusFilter: 'unapplied' }));
                    setPage(1);
                  }
                }
              }}
            >
              {working ? 'Applying…' : 'Apply included items'}
            </button>
          </div>
        </div>
      </div>
    </DetailDrawerShell>
  );
}

function titleCase(value) {
  return String(value || '')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function displayConflictValue(value) {
  const text = String(value ?? '').trim();
  return text || 'Empty';
}

function latestReplayConflict(item = {}) {
  const conflicts = Array.isArray(item.review_decision?.capture_replay_conflicts) ? item.review_decision.capture_replay_conflicts : [];
  for (let index = conflicts.length - 1; index >= 0; index -= 1) {
    const conflict = conflicts[index];
    if (conflict?.status === 'needs_review' && Array.isArray(conflict.fields) && conflict.fields.length) {
      return conflict;
    }
  }
  return null;
}

function isScannerCapture(item = {}) {
  const source = String(item.source_context?.source || '').toLowerCase();
  const clientSource = String(item.client_source || item.source_context?.client_source || '').toLowerCase();
  return source.includes('scanner') || clientSource.includes('scanner');
}

function emptyReviewMessage(filter) {
  if (filter === 'needs_choice') return 'No captures need a choice in this view.';
  if (filter === 'ready') return 'No captures are ready to add in this view.';
  if (filter === 'no_match') return 'No captures without matches in this view.';
  if (filter === 'missing_details') return 'No captures are missing details in this view.';
  if (filter === 'problems') return 'No capture problems in this view.';
  return 'No captures match this view.';
}

function normalizedIdentifierDigits(value) {
  return String(value || '').replace(/\D+/g, '');
}

function looksLikeIsbn(value) {
  const digits = normalizedIdentifierDigits(value);
  return digits.length === 10 || (digits.length === 13 && /^(978|979)/.test(digits));
}

function isSafeExactIsbnMatch(match, barcode) {
  const mediaType = String(match?.media_type || match?.mediaTypeGuess || '').toLowerCase();
  if (mediaType !== 'book') return false;
  if (!match?.title) return false;

  const lookupDigits = normalizedIdentifierDigits(barcode);
  const matchIdentifiers = [
    match?.barcode,
    match?.upc,
    match?.typeDetails?.isbn,
    match?.type_details?.isbn,
    match?.book?.type_details?.isbn
  ]
    .map(normalizedIdentifierDigits)
    .filter(Boolean);
  const hasExactIdentifier = lookupDigits && matchIdentifiers.some((identifier) => identifier === lookupDigits);
  if (!hasExactIdentifier || !looksLikeIsbn(lookupDigits)) return false;

  const source = String(match?.source || '').toLowerCase();
  const matchType = String(match?.match_type || '').toLowerCase();
  return source === 'books:isbn-direct' || source === 'catalog' || matchType === 'existing_media';
}

function findSafeExactIsbnMatch(matches = [], barcode = '') {
  const candidates = (Array.isArray(matches) ? matches : []).filter((match) => isSafeExactIsbnMatch(match, barcode));
  return candidates.length === 1 && matches.length === 1 ? candidates[0] : null;
}

function captureReviewImportType(item = {}, overrides = {}) {
  const override = String(overrides[item.id] || '')
    .trim()
    .toLowerCase();
  if (MEDIA_IMPORT_TYPE_VALUES.has(override)) return override;
  const objectType = String(item.object_type || '')
    .trim()
    .toLowerCase();
  return MEDIA_IMPORT_TYPE_VALUES.has(objectType) ? objectType : '';
}

function CaptureFilterMenu({
  Icons,
  open,
  onToggle,
  menuRef,
  summary,
  captureType,
  setCaptureType,
  sourceFilter,
  setSourceFilter,
  reviewTabs,
  reviewFilter,
  setReviewFilter
}) {
  const FilterIcon = Icons?.Filter || Icons?.List;

  return (
    <div className="relative shrink-0" ref={menuRef}>
      <button
        type="button"
        className="btn-icon h-9 w-9"
        aria-label={`Filter captures: ${summary || 'All filters'}`}
        aria-expanded={open}
        title="Filter"
        onClick={onToggle}
      >
        {FilterIcon ? <FilterIcon /> : null}
      </button>
      {open ? (
        <div
          className="absolute right-0 z-30 mt-2 w-[min(20rem,calc(100vw-2rem))] space-y-3 rounded-lg border border-edge bg-deep p-3 shadow-deep"
          role="group"
          aria-label="Capture filters"
        >
          <label className="block">
            <span className="mb-1 block text-xs text-ghost">Capture</span>
            <select
              className="select h-9 w-full"
              value={captureType}
              onChange={(event) => setCaptureType(event.target.value)}
              aria-label="Capture type"
            >
              <option value="all">All captures</option>
              {CAPTURE_TYPES.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ghost">Source</span>
            <select
              className="select h-9 w-full"
              value={sourceFilter}
              onChange={(event) => setSourceFilter(event.target.value)}
              aria-label="Capture source"
            >
              {SOURCE_FILTERS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
          <div>
            <div className="mb-1 text-xs text-ghost">Review</div>
            <div className="grid grid-cols-2 gap-1.5" role="radiogroup" aria-label="Capture review filter">
              {reviewTabs.map((tab) => {
                const selected = tab.id === reviewFilter;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={cx(
                      'flex min-h-8 items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-left text-xs transition-colors',
                      selected
                        ? 'border-gold/70 bg-raised text-ink'
                        : 'border-edge bg-surface/60 text-dim hover:border-muted hover:text-ink'
                    )}
                    onClick={() => setReviewFilter(tab.id)}
                  >
                    <span className="min-w-0 truncate">{tab.label}</span>
                    <span
                      className={cx('h-2 w-2 shrink-0 rounded-full border', selected ? 'border-gold bg-gold' : 'border-muted')}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Field({ label, className = '', children, asLabel = true }) {
  const Component = asLabel ? 'label' : 'div';
  return (
    <Component className={cx('space-y-1', className)}>
      <span className="text-xs font-medium text-ghost">{label}</span>
      {children}
    </Component>
  );
}

function CaptureEditor({
  form,
  setForm,
  saving,
  formLookup,
  formImporting,
  batchMode,
  batchStats,
  scanRequest,
  onSave,
  onCancel,
  onToast,
  onLookupBarcode,
  onClearLookup,
  onImportMatch,
  onSaveAndScanNext,
  onStopBatch,
  Icons,
  editorRef
}) {
  const barcodeCameraInputRef = useRef(null);
  const [barcodeScanning, setBarcodeScanning] = useState(false);
  const barcodeCameraSupported = supportsBarcodeCapture();
  const lookupMatches = Array.isArray(formLookup?.matches) ? formLookup.matches : [];
  const safeExactIsbnMatch = findSafeExactIsbnMatch(lookupMatches, formLookup?.barcode || form.barcode);

  useEffect(() => {
    if (!scanRequest) return;
    window.setTimeout(() => barcodeCameraInputRef.current?.click(), 0);
  }, [scanRequest]);

  const readIsbnFromBarcodeImage = async (file, detected) => {
    const directIsbn = inferBookBarcodeIdentifier(detected?.code || '');
    const readCandidates = async (options = {}) => {
      const extracted = await extractIdentifierCandidatesFromFile(file, options);
      const candidates = [
        ...(extracted?.labeledIsbnCandidates || []),
        ...(extracted?.strictIsbnCandidates || []),
        ...(extracted?.isbnCandidates || [])
      ].filter(Boolean);
      return {
        candidates,
        rawText: extracted?.rawText || ''
      };
    };

    try {
      const bounded = await readCandidates({ boundingBox: detected?.boundingBox || null });
      const fullFrame = bounded.candidates.length ? null : await readCandidates();
      const candidates = bounded.candidates.length ? bounded.candidates : fullFrame?.candidates || [];
      return {
        isbn: candidates[0] || directIsbn || '',
        rawText: bounded.rawText || fullFrame?.rawText || ''
      };
    } catch (_) {
      return {
        isbn: directIsbn || '',
        rawText: ''
      };
    }
  };

  const handleBarcodeCameraFile = async (event) => {
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    if (!file) return;

    setBarcodeScanning(true);
    try {
      const detected = await detectBarcodeCapturePayloadFromFile(file);
      if (!detected?.code) {
        onToast?.('No barcode found in that image.', 'error');
        return;
      }
      const bookIdentifiers = await readIsbnFromBarcodeImage(file, detected);
      const capturedCode = bookIdentifiers.isbn || detected.code;
      const capturedSymbology = bookIdentifiers.isbn ? 'ISBN-13' : detected.symbology || detected.format || form.symbology || '';
      const capturedObjectType = bookIdentifiers.isbn ? 'book' : form.object_type;
      setForm((current) => ({
        ...current,
        capture_type: 'barcode',
        object_type: capturedObjectType,
        barcode: capturedCode,
        symbology: capturedSymbology,
        title: current.title || file.name || '',
        ocr_text: current.ocr_text || bookIdentifiers.rawText || ''
      }));
      onToast?.(bookIdentifiers.isbn ? `ISBN captured: ${bookIdentifiers.isbn}` : `Barcode captured: ${detected.code}`, 'success');
      await onLookupBarcode?.({
        barcode: capturedCode,
        symbology: capturedSymbology,
        mediaType: capturedObjectType
      });
    } catch (_) {
      onToast?.('No barcode found. Try a closer photo with the code filling more of the frame.', 'error');
    } finally {
      setBarcodeScanning(false);
    }
  };

  return (
    <form
      ref={editorRef}
      className="border-b border-edge/70 pb-4"
      onSubmit={(event) => {
        event.preventDefault();
        onSave?.();
      }}
    >
      {batchMode ? (
        <div
          className="mb-4 flex flex-wrap items-center justify-between gap-2 border-b border-edge/70 pb-3"
          aria-label="Batch scan session"
        >
          <div className="text-sm text-ink">
            Batch scan
            <span className="ml-2 text-xs text-ghost">
              {batchStats.imported} added · {batchStats.linked} linked · {batchStats.review} for review
              {batchStats.errors ? ` · ${batchStats.errors} failed` : ''}
            </span>
          </div>
          <button type="button" className="btn-ghost btn-sm" onClick={onStopBatch}>
            Stop batch
          </button>
        </div>
      ) : null}
      <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
        <Field label="Capture" className="md:col-span-2">
          <select
            className="select w-full"
            value={form.capture_type}
            onChange={(event) => setForm((current) => ({ ...current, capture_type: event.target.value }))}
          >
            {CAPTURE_TYPES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Type" className="md:col-span-2">
          <select
            className="select w-full"
            value={form.object_type}
            onChange={(event) => setForm((current) => ({ ...current, object_type: event.target.value }))}
          >
            {OBJECT_TYPES.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Title" className="md:col-span-5">
          <input
            className="input w-full"
            value={form.title}
            onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))}
          />
        </Field>
        <Field label="Barcode / ISBN" className="md:col-span-3" asLabel={false}>
          <div className="flex gap-2">
            <input
              className="input min-w-0 flex-1"
              value={form.barcode}
              inputMode="numeric"
              aria-label="Barcode / ISBN"
              onChange={(event) => {
                const nextBarcode = event.target.value;
                setForm((current) => ({ ...current, barcode: nextBarcode }));
                if (formLookup?.barcode && nextBarcode.trim() !== formLookup.barcode) onClearLookup?.();
              }}
            />
            <input
              ref={barcodeCameraInputRef}
              className="hidden"
              type="file"
              accept="image/*"
              capture="environment"
              aria-label="Barcode camera image"
              onChange={handleBarcodeCameraFile}
            />
            <button
              type="button"
              className="btn-ghost h-10 shrink-0 px-3"
              disabled={barcodeScanning || !barcodeCameraSupported}
              onClick={() => barcodeCameraInputRef.current?.click()}
              aria-label="Scan barcode with camera"
              title={barcodeCameraSupported ? 'Scan barcode with camera' : 'Camera barcode capture is not supported in this browser'}
            >
              {Icons?.Barcode ? <Icons.Barcode /> : null}
              <span className="hidden sm:inline">{barcodeScanning ? 'Scanning...' : 'Scan'}</span>
            </button>
          </div>
        </Field>
        <Field label="Symbology" className="md:col-span-2">
          <input
            className="input w-full"
            value={form.symbology}
            onChange={(event) => setForm((current) => ({ ...current, symbology: event.target.value }))}
            placeholder="EAN-13"
          />
        </Field>
        <Field label="Image path" className="md:col-span-4">
          <input
            className="input w-full"
            value={form.image_path}
            onChange={(event) => setForm((current) => ({ ...current, image_path: event.target.value }))}
          />
        </Field>
        <Field label="Photo upload" className="md:col-span-6">
          <input
            className="block w-full text-sm text-ghost file:mr-3 file:rounded-md file:border file:border-edge file:bg-raised file:px-3 file:py-2 file:text-sm file:font-medium file:text-ink hover:file:bg-surface"
            type="file"
            accept="image/*"
            capture="environment"
            onChange={(event) => {
              const file = event.target.files?.[0] || null;
              setForm((current) => ({
                ...current,
                image_file: file,
                capture_type: file ? 'photo' : current.capture_type,
                title: current.title || file?.name || ''
              }));
            }}
          />
          {form.image_file ? <span className="mt-1 block text-xs text-dim">{form.image_file.name}</span> : null}
        </Field>
        <Field label="OCR text" className="md:col-span-6">
          <textarea
            className="textarea min-h-[72px] w-full"
            value={form.ocr_text}
            onChange={(event) => setForm((current) => ({ ...current, ocr_text: event.target.value }))}
          />
        </Field>
        <Field label="Notes" className="md:col-span-12">
          <textarea
            className="textarea min-h-[64px] w-full"
            value={form.notes}
            onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
          />
        </Field>
      </div>
      {formLookup?.loading || formLookup?.lookedUp || formLookup?.error ? (
        <div className="mt-4 border-t border-edge/70 pt-3" aria-label="Scan lookup results">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-medium text-ink">Scan results</div>
              <div className="mt-0.5 text-xs text-ghost">
                {formLookup?.loading
                  ? 'Looking up matches...'
                  : lookupMatches.length
                    ? `${lookupMatches.length} candidate${lookupMatches.length === 1 ? '' : 's'} for ${formLookup.barcode || form.barcode}`
                    : formLookup?.error
                      ? formLookup.error
                      : `No matches found for ${formLookup.barcode || form.barcode}`}
              </div>
            </div>
            {batchMode || formLookup?.lookedUp ? (
              <button
                type="button"
                className="btn-ghost btn-sm"
                disabled={saving || formImporting || !form.barcode}
                onClick={onSaveAndScanNext}
              >
                Save and scan next
              </button>
            ) : null}
          </div>
          {lookupMatches.length ? (
            <div className="mt-3 divide-y divide-edge/70 border-y border-edge/70">
              {lookupMatches.slice(0, 6).map((match) => (
                <div
                  key={match.id || `${match.source}-${match.title}`}
                  className="grid gap-2 py-2 text-sm md:grid-cols-[1fr_auto] md:items-center"
                >
                  <div className="min-w-0">
                    <div className="truncate font-medium text-ink">{match.title || 'Untitled match'}</div>
                    <div className="mt-0.5 truncate text-xs text-ghost">
                      {[
                        match.already_imported ? 'In library' : titleCase(match.source || 'provider'),
                        typeLabel(match.media_type || match.mediaTypeGuess, OBJECT_TYPES),
                        match.year
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    className={cx('btn-sm', safeExactIsbnMatch?.id === match.id ? 'btn-secondary' : 'btn-ghost')}
                    disabled={saving || formImporting}
                    onClick={() => onImportMatch?.(match)}
                  >
                    {safeExactIsbnMatch?.id === match.id
                      ? match.already_imported
                        ? 'Link exact ISBN'
                        : 'Add exact ISBN'
                      : match.already_imported
                        ? 'Link'
                        : 'Add to library'}
                  </button>
                </div>
              ))}
            </div>
          ) : null}
          {safeExactIsbnMatch && !batchMode ? (
            <div className="mt-2 text-xs text-ghost">Exact ISBN match. Add it now, or save this capture for review.</div>
          ) : null}
          {formLookup?.lookup?.provider_error && lookupMatches.length ? (
            <div className="mt-2 text-xs text-warn">Provider warning: {formLookup.lookup.provider_error}</div>
          ) : null}
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="submit" className="btn-primary" disabled={saving}>
          {saving ? 'Saving...' : formLookup?.lookedUp ? 'Save for review' : 'Save capture'}
        </button>
        {form.barcode ? (
          <button
            type="button"
            className="btn-ghost"
            disabled={saving || formLookup?.loading}
            onClick={() =>
              onLookupBarcode?.({
                barcode: form.barcode,
                symbology: form.symbology,
                mediaType: form.object_type
              })
            }
          >
            {formLookup?.loading ? 'Finding...' : 'Find matches'}
          </button>
        ) : null}
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export default function CaptureInboxView({
  apiCall,
  onToast,
  Icons,
  Spinner,
  importWorkspace = false,
  onNavigate,
  canCompareLibrary = false,
  canManageContent = true
}) {
  const editorRef = useRef(null);
  const [intake, setIntake] = useState(() =>
    INTAKE_TABS.some(({ id }) => id === new URLSearchParams(location.search).get('kind'))
      ? new URLSearchParams(location.search).get('kind')
      : 'captures'
  );
  const [selectedCaptureId, setSelectedCaptureId] = useState(null);
  const intakeRequest = useRef(0);
  const [intakePage, setIntakePage] = useState(1);
  const [batchSearch, setBatchSearch] = useState('');
  const [stagedFiles, setStagedFiles] = useState([]);
  const [hasMoreIntake, setHasMoreIntake] = useState(false);
  const [intakePending, setIntakePending] = useState(false);
  const [intakeError, setIntakeError] = useState('');
  const goToIntake = (kind) => {
    const url = new URL(window.location.href);
    url.searchParams.set('kind', kind);
    window.history.replaceState(window.history.state, '', url);
    intakeRequest.current += 1;
    setIntake(kind);
    setIntakePage(1);
    setBatchSearch('');
  };
  const [items, setItems] = useState([]);
  const [captureBatches, setCaptureBatches] = useState([]);
  const [batchDetail, setBatchDetail] = useState(null);
  const [batchDetailLoading, setBatchDetailLoading] = useState(false);
  const [batchReviewWorking, setBatchReviewWorking] = useState(false);
  const [libraryComparison, setLibraryComparison] = useState(null);
  const [pagination, setPagination] = useState({ page: 1, limit: 50, total: 0, total_pages: 1 });
  const [status, setStatus] = useState('active');
  const [reviewFilter, setReviewFilter] = useState('all');
  const [reviewCounts, setReviewCounts] = useState({
    all: 0,
    needs_choice: 0,
    ready: 0,
    no_match: 0,
    missing_details: 0,
    problems: 0
  });
  const [sourceCounts, setSourceCounts] = useState({ scanner: 0, web: 0 });
  const [captureType, setCaptureType] = useState('all');
  const [sourceFilter, setSourceFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formLookup, setFormLookup] = useState(EMPTY_FORM_LOOKUP);
  const [error, setError] = useState(null);
  const [workingCaptureId, setWorkingCaptureId] = useState(null);
  const [reviewImportTypes, setReviewImportTypes] = useState({});
  const [formImporting, setFormImporting] = useState(false);
  const [scanRequest, setScanRequest] = useState(0);
  const [batchMode, setBatchMode] = useState(false);
  const [batchStats, setBatchStats] = useState({
    saved: 0,
    imported: 0,
    linked: 0,
    review: 0,
    needs_choice: 0,
    no_match: 0,
    errors: 0
  });
  const [batchEvents, setBatchEvents] = useState([]);
  const [lastBatchSummary, setLastBatchSummary] = useState(null);

  const [initialBatchId] = useState(() => new URLSearchParams(window.location.search).get('batch'));

  const loadCaptures = useCallback(
    async (page = 1) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams();
        params.set('status', status);
        params.set('page', String(page));
        params.set('limit', '20');
        if (reviewFilter !== 'all') params.set('review_filter', reviewFilter);
        if (captureType !== 'all') params.set('capture_type', captureType);
        if (sourceFilter !== 'all') params.set('source_filter', sourceFilter);
        if (search.trim()) params.set('search', search.trim());
        const payload = await apiCall('get', `/capture-items?${params.toString()}`);
        setItems(Array.isArray(payload?.items) ? payload.items : []);
        setReviewCounts({
          all: Number(payload?.review_counts?.all || 0),
          needs_choice: Number(payload?.review_counts?.needs_choice || 0),
          ready: Number(payload?.review_counts?.ready || 0),
          no_match: Number(payload?.review_counts?.no_match || 0),
          missing_details: Number(payload?.review_counts?.missing_details || 0),
          problems: Number(payload?.review_counts?.problems || 0)
        });
        setPagination(payload?.pagination || { page, limit: 50, total: 0, total_pages: 1 });
        setSourceCounts({
          scanner: Number(payload?.source_counts?.scanner || 0),
          web: Number(payload?.source_counts?.web || 0)
        });
      } catch (err) {
        setError(err?.message || 'Could not load capture inbox.');
      } finally {
        setLoading(false);
      }
    },
    [apiCall, captureType, reviewFilter, search, sourceFilter, status]
  );

  const loadCaptureBatches = useCallback(async () => {
    const request = ++intakeRequest.current;
    const isFile = intake === 'files';
    const params = new URLSearchParams({ status: isFile ? 'ready' : 'active', limit: '15', page: String(intakePage) });
    if (batchSearch.trim()) params.set('q', batchSearch.trim());
    setIntakePending(true);
    setIntakeError('');
    try {
      const endpoint = isFile ? '/media/import-staging' : '/capture-batches';
      const payload = await apiCall('get', `${endpoint}?${params}`);
      if (request !== intakeRequest.current) return;
      (isFile ? setStagedFiles : setCaptureBatches)(payload.batches || []);
      setHasMoreIntake(Boolean(payload.pagination?.hasMore));
    } catch {
      if (request === intakeRequest.current) setIntakeError(`Could not load ${isFile ? 'staged files' : 'collection batches'}.`);
    } finally {
      if (request === intakeRequest.current) setIntakePending(false);
    }
  }, [apiCall, batchSearch, intake, intakePage]);

  const openCaptureBatch = useCallback(
    async (batchId) => {
      setBatchDetailLoading(true);
      try {
        const payload = await apiCall('get', `/capture-batches/${batchId}`);
        setBatchDetail(payload);
      } catch (err) {
        onToast?.(err?.message || 'Could not load batch review.', 'error');
      } finally {
        setBatchDetailLoading(false);
      }
    },
    [apiCall, onToast]
  );

  const stageBatchDecision = async (item, decision, additionalCopyEditionId, selectedMediaId) => {
    if (!batchDetail?.batch?.id) return;
    setBatchReviewWorking(true);
    try {
      await apiCall('patch', `/capture-batches/${batchDetail.batch.id}/items/${item.id}`, {
        decision,
        ...(additionalCopyEditionId ? { additional_copy_edition_id: additionalCopyEditionId } : {}),
        ...(selectedMediaId ? { selected_media_id: selectedMediaId } : {})
      });
      await openCaptureBatch(batchDetail.batch.id);
    } catch (err) {
      onToast?.(err?.message || 'Could not save the edition decision.', 'error');
    } finally {
      setBatchReviewWorking(false);
    }
  };

  const applyCaptureBatch = async () => {
    if (!batchDetail?.batch?.id) return;
    setBatchReviewWorking(true);
    try {
      const response = await apiCall('post', `/capture-batches/${batchDetail.batch.id}/apply`, {});
      const failures = Array.isArray(response?.results) ? response.results.filter((result) => !result.ok).length : 0;
      onToast?.(
        failures ? `${failures} editions still need attention.` : 'Included editions added to the library.',
        failures ? 'warning' : 'success'
      );
      await Promise.all([openCaptureBatch(batchDetail.batch.id), loadCaptureBatches(), loadCaptures(pagination.page || 1)]);
      notifyAttentionChanged();
      return true;
    } catch (err) {
      onToast?.(err?.message || 'Could not apply the batch review.', 'error');
      return false;
    } finally {
      setBatchReviewWorking(false);
    }
  };

  useEffect(() => {
    loadCaptures(1);
  }, [loadCaptures]);

  useEffect(() => {
    if (importWorkspace && intake === 'captures') return;
    const request = window.setTimeout(loadCaptureBatches, 180);
    return () => window.clearTimeout(request);
  }, [importWorkspace, intake, loadCaptureBatches]);

  useEffect(() => {
    if (initialBatchId && /^[0-9a-f-]{36}$/i.test(initialBatchId)) openCaptureBatch(initialBatchId);
  }, [initialBatchId, openCaptureBatch]);

  const visibleCounts = useMemo(() => {
    const counts = { active: 0, conflicts: 0, scanner: 0, barcode: 0, photo: 0 };
    items.forEach((item) => {
      if (item.status === 'new' || item.status === 'reviewed') counts.active += 1;
      if (latestReplayConflict(item)) counts.conflicts += 1;
      if (isScannerCapture(item)) counts.scanner += 1;
      if (item.capture_type === 'barcode') counts.barcode += 1;
      if (item.capture_type === 'photo') counts.photo += 1;
    });
    return counts;
  }, [items]);

  const showScannerShortcut = sourceFilter !== 'scanner' && sourceCounts.scanner > 0;
  const showAllSourcesShortcut = sourceFilter !== 'all';

  const reviewTabs = useMemo(
    () =>
      REVIEW_TABS.map((tab) => ({
        ...tab,
        label: `${tab.label} ${reviewCounts[tab.id] || 0}`
      })),
    [reviewCounts]
  );

  const reviewDecisionFromFormLookup = (lookupSnapshot = formLookup, formSnapshot = form) => {
    if (!lookupSnapshot.lookedUp && !lookupSnapshot.error && !lookupSnapshot.matches.length) return {};
    return {
      capture_lookup_matches: lookupSnapshot.matches,
      capture_lookup_status: {
        ...(lookupSnapshot.lookup || {}),
        barcode: lookupSnapshot.barcode || formSnapshot.barcode || null,
        match_count: lookupSnapshot.matches.length,
        provider_error: lookupSnapshot.error || lookupSnapshot.lookup?.provider_error || null,
        looked_up_at: lookupSnapshot.lookup?.looked_up_at || new Date().toISOString(),
        source: 'web_capture_editor'
      }
    };
  };

  const payloadFromForm = (formSnapshot = form, lookupSnapshot = formLookup) => {
    const reviewDecision = reviewDecisionFromFormLookup(lookupSnapshot, formSnapshot);
    return {
      title: formSnapshot.title || null,
      capture_type: formSnapshot.capture_type,
      object_type: formSnapshot.object_type,
      barcode: formSnapshot.barcode || null,
      symbology: formSnapshot.symbology || null,
      image_path: formSnapshot.image_path || null,
      ocr_text: formSnapshot.ocr_text || null,
      notes: formSnapshot.notes || null,
      source_context: { source: 'web_capture_inbox' },
      ...(Object.keys(reviewDecision).length ? { review_decision: reviewDecision } : {})
    };
  };

  const uploadPayloadFromForm = () => {
    const body = new FormData();
    body.append('image', form.image_file);
    if (form.title) body.append('title', form.title);
    if (form.object_type) body.append('object_type', form.object_type);
    if (form.barcode) body.append('barcode', form.barcode);
    if (form.symbology) body.append('symbology', form.symbology);
    if (form.ocr_text) body.append('ocr_text', form.ocr_text);
    if (form.notes) body.append('notes', form.notes);
    const reviewDecision = reviewDecisionFromFormLookup();
    if (Object.keys(reviewDecision).length) body.append('review_decision', JSON.stringify(reviewDecision));
    body.append('source_context', JSON.stringify({ source: 'web_capture_inbox' }));
    return body;
  };

  const persistCapture = async (formSnapshot = form, lookupSnapshot = formLookup) => {
    if (form.image_file) {
      const response = await apiCall('post', '/capture-items/upload-image', uploadPayloadFromForm(), {
        headers: { 'Content-Type': 'multipart/form-data' }
      });
      return response?.item || null;
    }
    const response = await apiCall('post', '/capture-items', payloadFromForm(formSnapshot, lookupSnapshot));
    return response?.item || null;
  };

  const resetEditorForm = () => {
    setForm(EMPTY_FORM);
    setFormLookup(EMPTY_FORM_LOOKUP);
  };

  const requestNextScan = () => {
    setEditorOpen(true);
    setScanRequest((current) => current + 1);
  };

  const emptyBatchStats = () => ({
    saved: 0,
    imported: 0,
    linked: 0,
    review: 0,
    needs_choice: 0,
    no_match: 0,
    errors: 0
  });

  const recordBatchEvent = (event = {}) => {
    if (!batchMode) return;
    const entry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      title: event.title || form.title || form.barcode || 'Untitled capture',
      status: event.status || 'review',
      detail: event.detail || '',
      created_at: new Date().toISOString()
    };
    setBatchEvents((current) => [entry, ...current].slice(0, 8));
  };

  const buildBatchSummary = () => ({
    stats: { ...batchStats },
    events: batchEvents,
    stopped_at: new Date().toISOString()
  });

  const saveCapture = async ({ closeEditor = true, silent = false, formSnapshot = form, lookupSnapshot = formLookup } = {}) => {
    setSaving(true);
    try {
      const item = await persistCapture(formSnapshot, lookupSnapshot);
      if (!silent) onToast?.('Capture saved.', 'success');
      if (closeEditor) setEditorOpen(false);
      resetEditorForm();
      await loadCaptures(1);
      return item;
    } catch (err) {
      onToast?.(err?.message || 'Could not save capture.', 'error');
      if (batchMode) {
        setBatchStats((current) => ({ ...current, errors: current.errors + 1 }));
        recordBatchEvent({
          status: 'error',
          title: formSnapshot.title || formSnapshot.barcode || 'Capture',
          detail: err?.message || 'Could not save capture.'
        });
      }
      return null;
    } finally {
      setSaving(false);
    }
  };

  const lookupFormBarcode = async ({ barcode, symbology = '', mediaType = null } = {}) => {
    const code = String(barcode || '').trim();
    if (!code) return;
    setFormLookup({
      ...EMPTY_FORM_LOOKUP,
      loading: true,
      barcode: code,
      lookedUp: true
    });
    try {
      const response = await apiCall('post', '/media/lookup/barcode', {
        barcode: code,
        symbology: symbology || null,
        mediaType: mediaType && mediaType !== 'other' ? mediaType : null,
        limit: 6
      });
      const matches = Array.isArray(response?.matches) ? response.matches : [];
      const lookupSnapshot = {
        loading: false,
        matches,
        lookup: {
          provider: response?.provider || null,
          barcode: response?.barcode || code,
          symbology: response?.symbology || symbology || null,
          count: response?.count ?? matches.length,
          catalog_count: response?.catalog_count || 0,
          provider_count: response?.provider_count || 0,
          provider_error: response?.provider_error || null,
          looked_up_at: new Date().toISOString()
        },
        error: null,
        barcode: response?.barcode || code,
        lookedUp: true
      };
      setFormLookup(lookupSnapshot);
      onToast?.(
        matches.length
          ? `Found ${matches.length} match${matches.length === 1 ? '' : 'es'}.`
          : 'No matches found. You can save this capture for review.',
        matches.length ? 'success' : 'info'
      );
      const safeExactMatch = findSafeExactIsbnMatch(matches, response?.barcode || code);
      if (batchMode && safeExactMatch) {
        onToast?.('Exact ISBN match found. Adding it to the library.', 'info');
        await importFormLookupMatch(safeExactMatch, {
          formSnapshot: {
            ...form,
            capture_type: 'barcode',
            object_type: 'book',
            barcode: response?.barcode || code,
            symbology: response?.symbology || symbology || 'ISBN',
            title: form.title || safeExactMatch.title || ''
          },
          lookupSnapshot
        });
      }
    } catch (err) {
      const message = err?.message || 'Could not find matches.';
      setFormLookup({
        ...EMPTY_FORM_LOOKUP,
        loading: false,
        error: message,
        barcode: code,
        lookedUp: true
      });
      onToast?.(message, 'error');
    }
  };

  const importFormLookupMatch = async (match, options = {}) => {
    const currentForm = { ...form, ...(options.formSnapshot || {}) };
    const currentLookup = options.lookupSnapshot || formLookup;
    setFormImporting(true);
    try {
      const item = await saveCapture({
        closeEditor: false,
        silent: true,
        formSnapshot: currentForm,
        lookupSnapshot: currentLookup
      });
      if (!item?.id) return;
      const response = await apiCall('post', `/capture-items/${item.id}/import-match`, {
        match_id: match.id,
        match,
        barcode: currentForm.barcode || match.barcode || match.upc || null,
        symbology: currentForm.symbology || match.symbology || null,
        media_type: match.media_type || match.mediaTypeGuess || currentForm.object_type || null
      });
      const action = response?.import?.action === 'matched_existing' ? 'linked' : 'added';
      onToast?.(`Capture ${action} to library.`, 'success');
      if (batchMode) {
        setBatchStats((current) => ({
          ...current,
          imported: action === 'added' ? current.imported + 1 : current.imported,
          linked: action === 'linked' ? current.linked + 1 : current.linked
        }));
        recordBatchEvent({
          status: action,
          title: match.title || currentForm.title || currentForm.barcode || 'Exact ISBN match',
          detail: action === 'linked' ? 'Linked existing library item' : 'Added to library'
        });
      }
      resetEditorForm();
      if (batchMode) {
        requestNextScan();
      } else {
        setEditorOpen(false);
      }
      await loadCaptures(1);
    } catch (err) {
      onToast?.(err?.message || 'Could not add selected match.', 'error');
      if (batchMode) {
        setBatchStats((current) => ({ ...current, errors: current.errors + 1 }));
        recordBatchEvent({
          status: 'error',
          title: match?.title || currentForm.title || currentForm.barcode || 'Capture',
          detail: err?.message || 'Could not add selected match.'
        });
      }
    } finally {
      setFormImporting(false);
    }
  };

  const saveAndScanNext = async () => {
    const item = await saveCapture({ closeEditor: false, silent: true });
    if (!item?.id) return;
    const hadMatches = Array.isArray(formLookup.matches) && formLookup.matches.length > 0;
    setBatchStats((current) => ({
      ...current,
      saved: current.saved + 1,
      review: current.review + 1,
      needs_choice: hadMatches ? current.needs_choice + 1 : current.needs_choice,
      no_match: hadMatches ? current.no_match : current.no_match + 1
    }));
    recordBatchEvent({
      status: hadMatches ? 'needs_choice' : 'no_match',
      title: form.title || form.barcode || 'Saved capture',
      detail: hadMatches ? 'Needs candidate choice' : 'No lookup match'
    });
    onToast?.('Capture saved. Ready for the next scan.', 'success');
    resetEditorForm();
    requestNextScan();
  };

  const updateStatus = async (item, nextStatus) => {
    try {
      await apiCall('patch', `/capture-items/${item.id}`, { status: nextStatus });
      onToast?.(`Capture marked ${nextStatus}.`, 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not update capture.', 'error');
    }
  };

  const convertToWishlist = async (item) => {
    try {
      await apiCall('post', `/capture-items/${item.id}/convert-wishlist`, {});
      onToast?.('Capture added to Wishlist.', 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not convert capture.', 'error');
    }
  };

  const extractOcrCandidates = async (item) => {
    if (!item.ocr_text) {
      onToast?.('Add OCR text before extracting candidates.', 'error');
      return;
    }
    setWorkingCaptureId(item.id);
    try {
      const response = await apiCall('post', `/capture-items/${item.id}/ocr-text`, {
        ocr_text: item.ocr_text,
        source: 'web_capture_inbox'
      });
      const count = response?.candidates?.length || 0;
      onToast?.(
        count ? `Found ${count} OCR candidate${count === 1 ? '' : 's'}.` : 'No identifiers found in OCR text.',
        count ? 'success' : 'info'
      );
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not extract OCR candidates.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const readImageText = async (item) => {
    if (!item.image_path) {
      onToast?.('Capture needs an image before backend OCR can run.', 'error');
      return;
    }
    setWorkingCaptureId(item.id);
    try {
      const response = await apiCall('post', `/capture-items/${item.id}/ocr-image`, {});
      const count = response?.candidates?.length || 0;
      onToast?.(
        count ? `Found ${count} image OCR candidate${count === 1 ? '' : 's'}.` : 'Image OCR finished with no identifiers found.',
        count ? 'success' : 'info'
      );
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not read text from image.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const applyOcrCandidate = async (item, candidate) => {
    setWorkingCaptureId(item.id);
    try {
      await apiCall('post', `/capture-items/${item.id}/apply-ocr-candidate`, {
        candidate_id: candidate.id,
        candidate
      });
      onToast?.('OCR candidate applied.', 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not apply OCR candidate.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const lookupMatches = async (item) => {
    if (!item.barcode) {
      onToast?.('Apply an OCR candidate or add a barcode before finding matches.', 'error');
      return;
    }
    setWorkingCaptureId(item.id);
    try {
      const response = await apiCall('post', `/capture-items/${item.id}/lookup-matches`, {
        limit: 6
      });
      const count = response?.matches?.length || 0;
      onToast?.(
        count ? `Found ${count} capture match${count === 1 ? '' : 'es'}.` : 'No catalog or provider matches found.',
        count ? 'success' : 'info'
      );
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not find capture matches.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const importLookupMatch = async (item, match) => {
    setWorkingCaptureId(item.id);
    try {
      const response = await apiCall('post', `/capture-items/${item.id}/import-match`, {
        match_id: match.id,
        match
      });
      const action = response?.import?.action === 'matched_existing' ? 'linked' : 'imported';
      onToast?.(`Capture ${action} to library.`, 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not import capture match.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const importCaptureReview = async (item) => {
    const mediaType = captureReviewImportType(item, reviewImportTypes);
    const title = String(item.title || '').trim();
    if (!title) {
      onToast?.('Add a title before importing this capture.', 'error');
      return;
    }
    if (!mediaType) {
      onToast?.('Choose a library type before importing this capture.', 'error');
      return;
    }

    setWorkingCaptureId(item.id);
    try {
      const response = await apiCall('post', `/capture-items/${item.id}/import-match`, {
        match: {
          id: `capture-review:${item.id}`,
          source: 'capture_review',
          match_type: 'capture_review',
          title,
          normalizedTitle: title,
          searchTitle: title,
          mediaTypeGuess: mediaType,
          media_type: mediaType
        },
        media_type: mediaType
      });
      const action = response?.import?.action === 'matched_existing' ? 'linked' : 'imported';
      onToast?.(`Capture ${action} to library.`, 'success');
      setReviewImportTypes((current) => {
        const next = { ...current };
        delete next[item.id];
        return next;
      });
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not import capture.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const resolveReplayConflict = async (item, action) => {
    setWorkingCaptureId(item.id);
    try {
      await apiCall('post', `/capture-items/${item.id}/resolve-replay-conflict`, { action });
      onToast?.(action === 'apply_incoming' ? 'Replayed values applied.' : 'Replay conflict kept current values.', 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not resolve replay conflict.', 'error');
    } finally {
      setWorkingCaptureId(null);
    }
  };

  const deleteCapture = async (item) => {
    if (!window.confirm('Delete this capture?')) return;
    try {
      await apiCall('delete', `/capture-items/${item.id}`);
      onToast?.('Capture deleted.', 'success');
      await loadCaptures(pagination.page || 1);
      notifyAttentionChanged();
    } catch (err) {
      onToast?.(err?.message || 'Could not delete capture.', 'error');
    }
  };

  const openNewCapture = () => {
    resetEditorForm();
    setEditorOpen(true);
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        editorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      }, 0);
    });
  };

  const startBatchScan = () => {
    setLastBatchSummary(null);
    setBatchMode(true);
    setBatchStats(emptyBatchStats());
    setBatchEvents([]);
    resetEditorForm();
    setEditorOpen(true);
    window.requestAnimationFrame(() => {
      window.setTimeout(() => {
        editorRef.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
        requestNextScan();
      }, 0);
    });
  };

  const stopBatchScan = () => {
    setLastBatchSummary(buildBatchSummary());
    setBatchMode(false);
    onToast?.('Batch scan stopped.', 'info');
  };

  const [headerCompact, setHeaderCompact] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const filterMenuRef = useRef(null);
  const handleBodyScroll = useCallback((event) => {
    setHeaderCompact(event.currentTarget.scrollTop > 24);
  }, []);
  useEffect(() => {
    if (!filterOpen) return undefined;
    const handlePointerDown = (event) => {
      if (!filterMenuRef.current) return;
      if (filterMenuRef.current.contains(event.target)) return;
      setFilterOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    return () => document.removeEventListener('mousedown', handlePointerDown);
  }, [filterOpen]);

  const captureTypeFilterLabel = captureType === 'all' ? 'All captures' : typeLabel(captureType, CAPTURE_TYPES);
  const sourceFilterLabel = typeLabel(sourceFilter, SOURCE_FILTERS);
  const reviewFilterLabel = REVIEW_TABS.find((tab) => tab.id === reviewFilter)?.label || 'All';
  const captureFilterSummary = [captureTypeFilterLabel, sourceFilterLabel, reviewFilterLabel === 'All' ? null : reviewFilterLabel]
    .filter(Boolean)
    .join(' · ');

  const headerActions = (
    <>
      <button type="button" className="btn-icon h-9 w-9" onClick={openNewCapture} aria-label="New capture" title="New capture">
        {Icons?.Camera ? <Icons.Camera /> : null}
      </button>
      <button
        type="button"
        className="btn-icon h-9 w-9"
        onClick={batchMode ? stopBatchScan : startBatchScan}
        aria-label={batchMode ? 'Stop batch' : 'Batch scan'}
        title={batchMode ? 'Stop batch' : 'Batch scan'}
      >
        {Icons?.Barcode ? <Icons.Barcode /> : null}
      </button>
    </>
  );

  const captureControls = (
    <div className="space-y-2 border-t border-edge/60 pt-2">
      <SectionTabs
        tabs={STATUS_TABS}
        activeId={status}
        onChange={(next) => setStatus(next)}
        showDivider={false}
        className="min-w-0"
        listClassName="gap-3"
        buttonClassName="py-1.5 text-xs"
        ariaLabel="Review queue status"
        idBase="review-queue-status-tabs"
        activeClassName="border-accent text-white"
        inactiveClassName="border-transparent text-ghost hover:text-white"
      />
      <div className="flex min-w-0 items-center gap-2">
        <input
          className="input h-9 min-w-0 flex-1"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search title, barcode, OCR, note"
          aria-label="Search review queue"
        />
        <CaptureFilterMenu
          Icons={Icons}
          open={filterOpen}
          onToggle={() => setFilterOpen((current) => !current)}
          menuRef={filterMenuRef}
          summary={captureFilterSummary}
          captureType={captureType}
          setCaptureType={setCaptureType}
          sourceFilter={sourceFilter}
          setSourceFilter={setSourceFilter}
          reviewTabs={reviewTabs}
          reviewFilter={reviewFilter}
          setReviewFilter={setReviewFilter}
        />
      </div>
    </div>
  );

  const header = importWorkspace ? (
    <ImportWorkspaceHeader
      activeSection="review"
      compact={headerCompact}
      onNavigate={onNavigate}
      actions={intake === 'captures' && canManageContent ? headerActions : undefined}
    >
      <SectionTabs tabs={INTAKE_TABS} activeId={intake} onChange={goToIntake} ariaLabel="Intake type" idBase="import-intake" />
      {intake === 'captures' ? (
        captureControls
      ) : (
        <input
          className="input w-full"
          aria-label={intake === 'files' ? 'Search staged files' : 'Search collection batches'}
          value={batchSearch}
          onChange={(event) => {
            setBatchSearch(event.target.value);
            setIntakePage(1);
          }}
        />
      )}
    </ImportWorkspaceHeader>
  ) : (
    <UtilityPageHeader
      title="Capture Inbox"
      compact={headerCompact}
      titleClassName="whitespace-nowrap max-sm:sr-only"
      actions={headerActions}
      controls={captureControls}
    />
  );

  const renderCapture = (item, detailed) => {
    if (!detailed) {
      const title = item.title || item.barcode || item.ocr_text || item.notes || 'Untitled capture';
      return (
        <button
          key={item.id}
          type="button"
          className="flex w-full items-center gap-3 py-3 text-left hover:bg-panel"
          onClick={() => setSelectedCaptureId(item.id)}
        >
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-ink">{title}</span>
          <span className="text-xs text-dim">{item.status}</span>
        </button>
      );
    }
    const primary = item.title || item.barcode || item.ocr_text || item.notes || 'Untitled capture';
    const scannerCapture = isScannerCapture(item);
    const secondary = [
      typeLabel(item.capture_type, CAPTURE_TYPES),
      typeLabel(item.object_type, OBJECT_TYPES),
      scannerCapture ? 'Scanner app' : null,
      item.barcode,
      dateLabel(item.updated_at)
    ]
      .filter(Boolean)
      .join(' · ');
    const ocrCandidates = Array.isArray(item.review_decision?.ocr_candidates) ? item.review_decision.ocr_candidates : [];
    const selectedCandidateId = item.review_decision?.selected_ocr_candidate?.id || '';
    const lookupMatchesList = Array.isArray(item.review_decision?.capture_lookup_matches)
      ? item.review_decision.capture_lookup_matches
      : [];
    const lookupStatus = item.review_decision?.capture_lookup_status || {};
    const reviewReasons = Array.isArray(item.review_reasons) ? item.review_reasons : [];
    const importPreview = Array.isArray(item.import_mapping?.preview) ? item.import_mapping.preview : [];
    const reviewPlan = Array.isArray(item.import_mapping?.review_plan) ? item.import_mapping.review_plan : [];
    const importPreviewText = importPreview
      .map((entry) => [entry?.label, entry?.value].filter(Boolean).join(' '))
      .filter(Boolean)
      .join(' · ');
    const replayConflict = latestReplayConflict(item);
    const replayFields = Array.isArray(replayConflict?.fields) ? replayConflict.fields : [];
    const reviewImportType = captureReviewImportType(item, reviewImportTypes);
    const canImportTitleCapture = Boolean(
      item.status !== 'converted' && item.status !== 'discarded' && String(item.title || '').trim() && lookupMatchesList.length === 0
    );
    return (
      <div
        key={item.id}
        className={importWorkspace ? 'grid gap-3 py-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start' : 'grid gap-3 py-3 md:grid-cols-[auto_1fr_auto] md:items-center'}
      >
        {item.image_path ? (
          <img src={posterUrl(item.image_path)} alt="" className="h-16 w-12 rounded-md border border-edge object-cover" loading="lazy" />
        ) : (
          <div className={importWorkspace ? 'hidden w-12 sm:block' : 'hidden h-16 w-12 md:block'} aria-hidden="true" />
        )}
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <div className="truncate text-sm font-medium text-ink">{primary}</div>
            <span className="text-xs text-ghost">#{item.id}</span>
            <span className="text-xs text-dim">{item.status}</span>
          </div>
          <div className="mt-1 text-xs text-ghost">{secondary}</div>
          {reviewReasons.length ? (
            <div className="mt-1 text-xs text-ghost" aria-label="Capture review reasons">
              Review: {reviewReasons.map((reason) => reason.label).join(' · ')}
            </div>
          ) : null}
          {importPreviewText ? (
            <div className="mt-1 line-clamp-2 text-xs text-dim" aria-label="Import mapping preview">
              Will add: {importPreviewText}
            </div>
          ) : null}
          {reviewPlan.length ? (
            <div className="mt-2" aria-label="Reviewed collection outcome">
              <div className="text-xs font-medium text-ink">After you review and add</div>
              <ul className="mt-1 flex flex-wrap gap-1.5 text-xs text-dim">
                {reviewPlan.map((step) => (
                  <li key={`${item.id}-${step.key}`} className="rounded-md border border-edge bg-panel/60 px-2 py-1 text-pretty">
                    <span className="font-medium text-ink">{step.label}:</span> {step.value}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {item.image_path ? <div className="mt-1 truncate text-xs text-dim">{item.image_path}</div> : null}
          {item.ocr_text ? <div className="mt-1 line-clamp-2 text-xs text-dim">{item.ocr_text}</div> : null}
          {replayFields.length ? (
            <div className="mt-3 border-l-2 border-warn/60 pl-3" aria-label="Replay conflict review">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-xs font-medium text-warn">Replay conflict</span>
                <span className="text-xs text-ghost">{replayFields.map((conflict) => titleCase(conflict.field)).join(', ')}</span>
              </div>
              <div className="mt-2 grid gap-1 text-xs md:max-w-2xl">
                {replayFields.slice(0, 4).map((conflict) => (
                  <div key={`${item.id}-${conflict.field}`} className="grid gap-1 md:grid-cols-[7rem_1fr_1fr]">
                    <span className="text-ghost">{titleCase(conflict.field)}</span>
                    <span className="truncate text-dim">Current: {displayConflictValue(conflict.existing)}</span>
                    <span className="truncate text-dim">Replayed: {displayConflictValue(conflict.incoming)}</span>
                  </div>
                ))}
              </div>
              <div className={canManageContent ? 'mt-2 flex flex-wrap gap-2' : 'hidden'}>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={workingCaptureId === item.id}
                  onClick={() => resolveReplayConflict(item, 'keep_existing')}
                >
                  Keep current
                </button>
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={workingCaptureId === item.id}
                  onClick={() => resolveReplayConflict(item, 'apply_incoming')}
                >
                  Use replayed values
                </button>
              </div>
            </div>
          ) : null}
          {canManageContent && ocrCandidates.length ? (
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <span className="text-xs text-ghost">OCR candidates</span>
              {ocrCandidates.slice(0, 4).map((candidate) => (
                <button
                  key={candidate.id || candidate.value}
                  type="button"
                  className={cx('btn-ghost btn-sm h-7 px-2 text-xs', selectedCandidateId === candidate.id ? 'border-ok/50 text-ok' : '')}
                  disabled={workingCaptureId === item.id}
                  onClick={() => applyOcrCandidate(item, candidate)}
                >
                  {selectedCandidateId === candidate.id ? 'Using ' : 'Use '}
                  {candidate.label || candidate.value}
                </button>
              ))}
            </div>
          ) : null}
          {lookupMatchesList.length ? (
            <div className="mt-2 border-l-2 border-edge pl-3" aria-label="Capture lookup matches">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="text-xs font-medium text-ink">Matches</span>
                <span className="text-xs text-ghost">
                  {lookupStatus.catalog_count || 0} catalog · {lookupStatus.provider_count || 0} provider
                </span>
              </div>
              <div className="mt-2 grid gap-1 md:max-w-2xl">
                {lookupMatchesList.slice(0, 4).map((match) => (
                  <div
                    key={match.id || `${item.id}-${match.title}`}
                    className="grid items-center gap-2 text-xs md:grid-cols-[1fr_auto_auto]"
                  >
                    <span className="truncate text-dim">
                      {match.title || 'Untitled match'}
                      {match.media_type || match.mediaTypeGuess
                        ? ` · ${typeLabel(match.media_type || match.mediaTypeGuess, OBJECT_TYPES)}`
                        : ''}
                    </span>
                    <span className={cx('text-ghost', match.already_imported ? 'text-ok' : '')}>
                      {match.already_imported ? 'In library' : titleCase(match.source || 'provider')}
                    </span>
                    {canManageContent && item.status !== 'converted' ? (
                      <button
                        type="button"
                        className="btn-ghost btn-sm h-7 px-2 text-xs"
                        disabled={workingCaptureId === item.id}
                        onClick={() => importLookupMatch(item, match)}
                      >
                        {match.already_imported ? 'Link' : 'Import'}
                      </button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : lookupStatus.provider_error ? (
            <div className="mt-2 text-xs text-warn" aria-label="Capture lookup warning">
              Match lookup warning: {lookupStatus.provider_error}
            </div>
          ) : null}
          {item.notes ? <div className="mt-1 line-clamp-2 text-xs text-dim">{item.notes}</div> : null}
        </div>
        <div className={canManageContent ? `flex flex-wrap gap-2 ${importWorkspace ? 'sm:col-start-2' : 'md:justify-end'}` : 'hidden'}>
          {canImportTitleCapture ? (
            <>
              <select
                className="select h-8 min-w-32 py-1 text-sm"
                value={reviewImportType}
                aria-label={`Library type for ${primary}`}
                disabled={workingCaptureId === item.id}
                onChange={(event) => {
                  const nextType = event.target.value;
                  setReviewImportTypes((current) => ({ ...current, [item.id]: nextType }));
                }}
              >
                <option value="">Choose type</option>
                {MEDIA_IMPORT_TYPES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-secondary btn-sm"
                disabled={workingCaptureId === item.id || !reviewImportType}
                aria-label={`Add ${primary} to library`}
                onClick={() => importCaptureReview(item)}
              >
                Add to library
              </button>
            </>
          ) : null}
          {item.image_path && (
            <button type="button" className="btn-ghost btn-sm" disabled={workingCaptureId === item.id} onClick={() => readImageText(item)}>
              Read image text
            </button>
          )}
          {item.ocr_text && (
            <button
              type="button"
              className="btn-ghost btn-sm"
              disabled={workingCaptureId === item.id}
              onClick={() => extractOcrCandidates(item)}
            >
              Extract IDs
            </button>
          )}
          {item.barcode && (
            <button type="button" className="btn-ghost btn-sm" disabled={workingCaptureId === item.id} onClick={() => lookupMatches(item)}>
              Find matches
            </button>
          )}
          {item.status !== 'reviewed' && item.status !== 'converted' && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => updateStatus(item, 'reviewed')}>
              {Icons?.Check ? <Icons.Check /> : null}
              Reviewed
            </button>
          )}
          {item.status !== 'converted' && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => convertToWishlist(item)}>
              Wishlist
            </button>
          )}
          {item.status !== 'discarded' && item.status !== 'converted' && (
            <button type="button" className="btn-ghost btn-sm text-err" onClick={() => updateStatus(item, 'discarded')}>
              Discard
            </button>
          )}
          <button type="button" className="btn-ghost btn-sm text-err" onClick={() => deleteCapture(item)}>
            {Icons?.Trash ? <Icons.Trash /> : null}
          </button>
        </div>
      </div>
    );
  };
  const selectedCapture = items.find((item) => item.id === selectedCaptureId);

  return (
    <FixedPageShell
      header={header}
      headerInnerClassName={importWorkspace ? 'w-full max-w-7xl' : 'mx-auto w-full max-w-7xl'}
      bodyInnerClassName={
        importWorkspace ? 'w-full max-w-7xl space-y-4 px-4 pb-6 pt-4 sm:px-6' : 'mx-auto w-full max-w-7xl space-y-4 px-4 pb-6 pt-4 sm:px-6'
      }
      onBodyScroll={handleBodyScroll}
      headerTestId="capture-page-header"
      bodyTestId="capture-page-body"
      bodyInnerId={importWorkspace ? 'import-workspace-tabs-panel-review' : undefined}
      bodyInnerRole={importWorkspace ? 'tabpanel' : undefined}
      bodyInnerAriaLabelledBy={importWorkspace ? 'import-workspace-tabs-tab-review' : undefined}
    >
      {(!importWorkspace || intake === 'batches') && captureBatches.length ? (
        <section aria-labelledby="collection-batches-heading" className="border-y border-edge">
          <div className="flex items-center justify-between gap-3 py-3">
            <div>
              <h2 id="collection-batches-heading" className="text-sm font-medium text-ink">
                Collection batches
              </h2>
            </div>
            <span className="text-xs text-ghost">{captureBatches.length}</span>
          </div>
          <div className="divide-y divide-edge/70 border-t border-edge/70">
            {captureBatches.map((batch) => {
              const summary = captureBatchSummary(batch);
              return (
                <button
                  key={batch.id}
                  type="button"
                  className="grid w-full gap-2 py-3 text-left hover:bg-panel/50 sm:grid-cols-[1fr_auto] sm:items-center"
                  onClick={() => openCaptureBatch(batch.id)}
                >
                  <span>
                    <span className="block text-sm font-medium text-ink">Blu-ray collection</span>
                    <span className="mt-1 block text-xs text-ghost">
                      {summary.countLabel} · page {batch.current_page}
                      {batch.total_pages ? ` of ${batch.total_pages}` : ''} · {summary.statusLabel}
                    </span>
                  </span>
                  <span className="text-xs text-accent">Review batch →</span>
                </button>
              );
            })}
          </div>
        </section>
      ) : null}
      {importWorkspace && intake !== 'captures' && (
        <>
          {intakePending && (
            <p role="status" className="text-sm text-dim">
              Loading…
            </p>
          )}
          {intakeError && (
            <p role="alert" className="text-sm text-err">
              {intakeError}
            </p>
          )}
          {!intakePending && !intakeError && intake === 'batches' && !captureBatches.length && (
            <p className="text-sm text-dim">No active collection batches.</p>
          )}
          {intake === 'files' && (
            <ul className="divide-y divide-edge border-y border-edge">
              {stagedFiles.map((file) => (
                <li key={file.id}>
                  <a className="flex flex-wrap gap-3 py-3 hover:bg-panel" href={`/library/import?file=${encodeURIComponent(file.id)}`}>
                    <span className="min-w-0 flex-1 break-words text-sm font-medium text-ink">{file.filename}</span>
                    <span className="text-xs text-dim">{file.rowCount} rows</span>
                  </a>
                </li>
              ))}
            </ul>
          )}
          {!intakePending && !intakeError && intake === 'files' && !stagedFiles.length && (
            <p className="text-sm text-dim">No staged files to review.</p>
          )}
          <CollectionPaginationFooter
            page={intakePage}
            hasMore={hasMoreIntake}
            loading={intakePending}
            showPageSize={false}
            onPrevious={() => setIntakePage((page) => Math.max(1, page - 1))}
            onNext={() => setIntakePage((page) => page + 1)}
          />
        </>
      )}
      {(!importWorkspace || intake === 'captures') && (
        <>
          {lastBatchSummary ? (
            <div className="border-y border-edge py-3" aria-label="Batch scan summary">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="text-sm font-medium text-ink">Batch summary</div>
                  <div className="mt-1 text-xs text-ghost">
                    {lastBatchSummary.stats.imported} added · {lastBatchSummary.stats.linked} linked · {lastBatchSummary.stats.needs_choice}{' '}
                    need choice · {lastBatchSummary.stats.no_match} no match
                    {lastBatchSummary.stats.errors ? ` · ${lastBatchSummary.stats.errors} failed` : ''}
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {lastBatchSummary.stats.needs_choice ? (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => {
                        setStatus('active');
                        setReviewFilter('needs_choice');
                      }}
                    >
                      Review choices
                    </button>
                  ) : null}
                  {lastBatchSummary.stats.no_match ? (
                    <button
                      type="button"
                      className="btn-ghost btn-sm"
                      onClick={() => {
                        setStatus('active');
                        setReviewFilter('no_match');
                      }}
                    >
                      Review no matches
                    </button>
                  ) : null}
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setLastBatchSummary(null)}>
                    Dismiss
                  </button>
                </div>
              </div>
              {lastBatchSummary.events.length ? (
                <div className="mt-3 divide-y divide-edge/70 border-t border-edge/70">
                  {lastBatchSummary.events.slice(0, 5).map((event) => (
                    <div key={event.id} className="grid gap-1 py-2 text-xs sm:grid-cols-[7rem_1fr_auto] sm:items-center">
                      <span
                        className={cx(
                          'font-medium',
                          event.status === 'error' ? 'text-err' : event.status === 'needs_choice' ? 'text-warn' : 'text-ghost'
                        )}
                      >
                        {titleCase(event.status)}
                      </span>
                      <span className="truncate text-ink">{event.title}</span>
                      <span className="truncate text-ghost">{event.detail}</span>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          {showScannerShortcut || showAllSourcesShortcut ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-y border-edge py-3"
              aria-label="Capture source shortcuts"
            >
              <div>
                <div className="text-sm font-medium text-ink">
                  {sourceFilter === 'scanner' ? 'Scanner app captures' : 'Scanner captures waiting'}
                </div>
                <div className="mt-1 text-xs text-ghost">
                  {sourceFilter === 'scanner'
                    ? `${pagination.total || 0} scanner capture${(pagination.total || 0) === 1 ? '' : 's'} in this view`
                    : `${sourceCounts.scanner} scanner capture${sourceCounts.scanner === 1 ? '' : 's'} in the current status`}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {showScannerShortcut ? (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setStatus('active');
                      setSourceFilter('scanner');
                      setReviewFilter('all');
                    }}
                  >
                    Review scanner captures
                  </button>
                ) : null}
                {showAllSourcesShortcut ? (
                  <button type="button" className="btn-ghost btn-sm" onClick={() => setSourceFilter('all')}>
                    Show all sources
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="border-b border-edge pb-2">
              <div className="text-xs text-ghost">Active</div>
              <div className="mt-1 text-xl font-semibold text-ink">{visibleCounts.active}</div>
            </div>
            <div className="border-b border-edge pb-2">
              <div className="text-xs text-ghost">Replay conflicts</div>
              <div className="mt-1 text-xl font-semibold text-ink">{visibleCounts.conflicts}</div>
            </div>
            <div className="border-b border-edge pb-2">
              <div className="text-xs text-ghost">Scanner</div>
              <div className="mt-1 text-xl font-semibold text-ink">{visibleCounts.scanner}</div>
            </div>
            <div className="border-b border-edge pb-2">
              <div className="text-xs text-ghost">Barcode</div>
              <div className="mt-1 text-xl font-semibold text-ink">{visibleCounts.barcode}</div>
            </div>
            <div className="border-b border-edge pb-2">
              <div className="text-xs text-ghost">Photo</div>
              <div className="mt-1 text-xl font-semibold text-ink">{visibleCounts.photo}</div>
            </div>
          </div>

          {editorOpen ? (
            <CaptureEditor
              form={form}
              setForm={setForm}
              saving={saving}
              formLookup={formLookup}
              formImporting={formImporting}
              batchMode={batchMode}
              batchStats={batchStats}
              scanRequest={scanRequest}
              onSave={saveCapture}
              onToast={onToast}
              onLookupBarcode={lookupFormBarcode}
              onClearLookup={() => setFormLookup(EMPTY_FORM_LOOKUP)}
              onImportMatch={importFormLookupMatch}
              onSaveAndScanNext={saveAndScanNext}
              onStopBatch={stopBatchScan}
              Icons={Icons}
              editorRef={editorRef}
              onCancel={() => {
                setEditorOpen(false);
                resetEditorForm();
              }}
            />
          ) : null}

          {editorOpen && items.length === 0 ? null : loading ? (
            <div className="flex min-h-52 items-center justify-center text-ghost">{Spinner ? <Spinner /> : 'Loading...'}</div>
          ) : error ? (
            <div className="py-4 text-sm text-err">{error}</div>
          ) : items.length === 0 ? (
            <div className="border-b border-edge/70 py-6 text-sm text-ghost">{emptyReviewMessage(reviewFilter)}</div>
          ) : (
            <div className="divide-y divide-edge/70 border-b border-edge/70">
              {items.map((item) => renderCapture(item, !importWorkspace))}
            </div>
          )}

          <CollectionPaginationFooter
            page={pagination.page}
            totalPages={pagination.total_pages}
            hasMore={(pagination.page || 1) < (pagination.total_pages || 1)}
            loading={loading}
            pageSize={pagination.limit || 50}
            showPageSize={false}
            onPrevious={() => loadCaptures(Math.max(1, (pagination.page || 1) - 1))}
            onNext={() => loadCaptures(Math.min(pagination.total_pages || 1, (pagination.page || 1) + 1))}
            leadingContent={`${pagination.total || 0} captures`}
            className="px-0"
          />
        </>
      )}
      {importWorkspace && selectedCapture && (
        <DetailDrawerShell onClose={() => setSelectedCaptureId(null)} panelClassName="max-w-3xl" testId="capture-review-drawer">
          <div className="flex items-center justify-between border-b border-edge px-5 py-4">
            <h2 className="text-lg font-semibold text-ink">Review capture</h2>
            <button type="button" className="btn-icon" aria-label="Close capture review" onClick={() => setSelectedCaptureId(null)}>
              <Icons.X />
            </button>
          </div>
          <div className="overflow-y-auto px-5 py-3">{renderCapture(selectedCapture, true)}</div>
        </DetailDrawerShell>
      )}
      {batchDetail || batchDetailLoading ? (
        <BatchReviewDrawer
          key={batchDetail?.batch?.id || 'loading'}
          detail={batchDetail}
          loading={batchDetailLoading}
          working={batchReviewWorking}
          onClose={() => setBatchDetail(null)}
          onDecision={stageBatchDecision}
          onApply={applyCaptureBatch}
          onReload={() => batchDetail?.batch?.id && openCaptureBatch(batchDetail.batch.id)}
          onCompare={canCompareLibrary ? setLibraryComparison : null}
          canManageContent={canManageContent}
        />
      ) : null}
      {libraryComparison && (
        <LibraryConsolidationDrawer
          {...libraryComparison}
          apiCall={apiCall}
          onClose={() => {
            setLibraryComparison(null);
            if (batchDetail?.batch?.id) openCaptureBatch(batchDetail.batch.id);
          }}
        />
      )}
    </FixedPageShell>
  );
}
