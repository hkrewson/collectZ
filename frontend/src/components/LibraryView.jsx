import { notifyAttentionChanged, useAttentionRevision } from './app/AttentionMenu';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Icons,
  Spinner,
  SectionTabs,
  SectionTabPanel,
  DisclosureList,
  DetailDrawerShell,
  DrawerBackdrop,
  DrawerMetadataEntry,
  DrawerMetadataList,
  DrawerOverview,
  buildObjectDrawerMetadataEditorNodes,
  buildDrawerMetadataRenderItems,
  FilterMenu,
  CollectibleTraitPills,
  CollectibleTraitReadback,
  PageHeaderSearchToolbar,
  CollectionPaginationFooter,
  cx,
  posterUrl,
  ObjectPosterCard,
  mediaTypeLabel,
  inferTmdbSearchType,
  isInteractiveTarget,
  detectBarcodeCapturePayloadFromFile,
  extractIdentifierCandidatesFromFile,
  inferBookBarcodeIdentifier,
  isLikelyRetailBookBarcode,
  normalizeIsbnCandidate,
  normalizeBarcodeInput
} from './app/AppPrimitives';
import { buildLoanMetadata, buildObjectDrawerMetadataRecords } from './app/drawerMetadata';
import SignatureManager from './app/SignatureManager';
import LibraryConsolidationDrawer from './LibraryConsolidationDrawer';
import EditionConsolidationDrawer from './EditionConsolidationDrawer';
import { getOwnedFormatLabels, getOwnedFormatOptions, normalizeOwnedFormats, sortOwnedFormats } from './app/mediaFormats';
import { compareComicIssueOrder, getComicSeriesName } from '../lib/comicIssueOrder';
import { getLibraryDisplayedTotal } from '../lib/libraryPagination';

const ENTRY_MEDIA_TABS = [
  { value: 'audio', label: 'Audio' },
  { value: 'book', label: 'Book' },
  { value: 'comic_book', label: 'Comic Book' },
  { value: 'game', label: 'Game' },
  { value: 'movie', label: 'Movie' },
  { value: 'tv_series', label: 'TV' }
];
const DEFAULT_MEDIA_FORM = {
  media_type: 'movie',
  title: '',
  original_title: '',
  release_date: '',
  year: '',
  format: 'Blu-ray',
  owned_formats: ['bluray'],
  genre: '',
  director: '',
  cast: '',
  rating: '',
  user_rating: 0,
  runtime: '',
  upc: '',
  location: '',
  notes: '',
  signed_by: '',
  signed_role: '',
  signed_on: '',
  signed_at: '',
  signed_proof_path: '',
  overview: '',
  tmdb_id: '',
  tmdb_media_type: 'movie',
  tmdb_url: '',
  trailer_url: '',
  poster_path: '',
  backdrop_path: '',
  season_number: '',
  episode_number: '',
  episode_title: '',
  network: '',
  book_author: '',
  book_isbn: '',
  book_publisher: '',
  book_edition: '',
  movie_edition: '',
  comic_series: '',
  comic_issue_number: '',
  comic_volume: '',
  comic_writer: '',
  comic_artist: '',
  comic_inker: '',
  comic_colorist: '',
  comic_cover_date: '',
  comic_provider_issue_id: '',
  comic_barcode_addon: '',
  audio_artist: '',
  audio_album: '',
  audio_track_count: '',
  game_platform: '',
  game_developer: '',
  game_region: ''
};
const OVERVIEW_MAX_LENGTH = 10000;

function ProviderCoverPreview({ label, value, compact = false }) {
  const source = posterUrl(value);
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [source]);
  return (
    <figure className="min-w-0">
      <figcaption className="mb-1 text-[11px] font-medium text-dim">{label}</figcaption>
      <div
        className={cx(
          'relative overflow-hidden rounded-md border border-edge/70 bg-surface',
          compact ? 'h-24 w-16' : 'aspect-[2/3] w-full max-w-28'
        )}
      >
        {source && !failed ? (
          <img
            src={source}
            alt={`${label} preview`}
            className="absolute inset-0 h-full w-full object-cover"
            onError={() => setFailed(true)}
          />
        ) : (
          <div className="absolute inset-0 flex items-center justify-center px-2 text-center text-[10px] leading-4 text-ghost">
            {failed ? 'Cover unavailable' : 'No cover set'}
          </div>
        )}
      </div>
    </figure>
  );
}

function hostnameMatches(hostname = '', expectedHostname = '') {
  const value = String(hostname || '')
    .trim()
    .toLowerCase();
  const expected = String(expectedHostname || '')
    .trim()
    .toLowerCase();
  return Boolean(expected) && (value === expected || value.endsWith(`.${expected}`));
}

function hostnameIncludesLabel(hostname = '', label = '') {
  const labels = String(hostname || '')
    .trim()
    .toLowerCase()
    .split('.');
  const expected = String(label || '')
    .trim()
    .toLowerCase();
  return Boolean(expected) && labels.includes(expected);
}

function normalizeReviewFilter(value) {
  const raw = typeof value === 'string' ? value : value?.type;
  const normalized = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/-/g, '_');
  if (normalized === 'missing_covers' || normalized === 'missing_cover') return 'missing_covers';
  if (normalized === 'missing_identifiers' || normalized === 'missing_identifier') return 'missing_identifiers';
  if (normalized === 'sparse_metadata' || normalized === 'missing_metadata' || normalized === 'metadata') return 'sparse_metadata';
  return '';
}

function reviewFilterLabel(value) {
  if (value === 'missing_covers') return 'Missing covers';
  if (value === 'missing_identifiers') return 'Missing identifiers';
  if (value === 'sparse_metadata') return 'Sparse metadata';
  return 'Review filter';
}

function clampOverviewText(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  return raw.slice(0, OVERVIEW_MAX_LENGTH);
}

function getOwnedFormatSummary(item = {}) {
  const labels = getOwnedFormatLabels(item.media_type || 'movie', item.owned_formats || []);
  if (labels.length > 0) return labels;
  return item.format ? [item.format] : ['—'];
}

function OwnedFormatPicker({ mediaType, value = [], onChange }) {
  const options = getOwnedFormatOptions(mediaType);
  if (!options.length) return null;
  const selected = new Set(sortOwnedFormats(mediaType, value));

  return (
    <div className="overflow-x-auto pb-1 no-scrollbar">
      <div role="group" aria-label="Owned formats" className="inline-flex min-w-full flex-nowrap gap-2 whitespace-nowrap">
        {options.map((option) => {
          const active = selected.has(option.value);
          return (
            <button
              key={option.value}
              type="button"
              className={cx(
                'inline-flex h-7 shrink-0 items-center rounded-md border px-2 text-[12px] font-medium leading-none transition-colors',
                active ? 'border-brand bg-brand/10 text-ink' : 'border-edge bg-surface text-dim hover:border-muted hover:text-ink'
              )}
              aria-pressed={active}
              onClick={() => {
                const next = active ? [...selected].filter((entry) => entry !== option.value) : [...selected, option.value];
                onChange(sortOwnedFormats(mediaType, next));
              }}
            >
              {option.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function PlexWritebackControls({ item, loading, onWriteRating, onWriteWatchState, canWriteRating = false, canWriteWatchState = false }) {
  if (!canWriteRating && !canWriteWatchState) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="plex-writeback-controls">
      {canWriteRating ? (
        <button
          type="button"
          className="btn-secondary btn-sm"
          onClick={onWriteRating}
          disabled={Boolean(loading)}
          data-testid="plex-rating-writeback-button"
        >
          {loading === 'rating' ? <Spinner size={14} /> : <Icons.Star />}
          Push rating to Plex
        </button>
      ) : null}
      {canWriteWatchState && item?.media_type !== 'tv_series' ? (
        <>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => onWriteWatchState('scrobble')}
            disabled={Boolean(loading)}
            data-testid="plex-watch-scrobble-button"
          >
            {loading === 'scrobble' ? <Spinner size={14} /> : <Icons.Check />}
            Mark watched in Plex
          </button>
          <button
            type="button"
            className="btn-secondary btn-sm"
            onClick={() => onWriteWatchState('unscrobble')}
            disabled={Boolean(loading)}
            data-testid="plex-watch-unscrobble-button"
          >
            {loading === 'unscrobble' ? <Spinner size={14} /> : <Icons.Refresh />}
            Mark unwatched in Plex
          </button>
        </>
      ) : null}
    </div>
  );
}

function normalizeDateInput(value) {
  if (!value) return '';
  const raw = String(value).trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const slashMatch = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (slashMatch) {
    const [, monthRaw, dayRaw, yearRaw] = slashMatch;
    const month = Number(monthRaw);
    const day = Number(dayRaw);
    const year = Number(yearRaw);
    const parsed = new Date(Date.UTC(year, month - 1, day));
    if (
      month >= 1 &&
      month <= 12 &&
      day >= 1 &&
      day <= 31 &&
      parsed.getUTCFullYear() === year &&
      parsed.getUTCMonth() === month - 1 &&
      parsed.getUTCDate() === day
    ) {
      return parsed.toISOString().slice(0, 10);
    }
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return parsed.toISOString().slice(0, 10);
}

function formatApiError(error, fallback = 'Save failed') {
  const data = error?.response?.data || {};
  const detail = Array.isArray(data.details) ? data.details.find((entry) => entry?.message) : null;
  if (detail?.message) {
    const field = String(detail.field || '').trim();
    return field ? `${data.error || fallback}: ${field} ${detail.message}` : `${data.error || fallback}: ${detail.message}`;
  }
  return data.error || error?.message || fallback;
}

const SAVED_LIBRARY_VIEWS_STORAGE_KEY = 'collectz_library_saved_views_v1';

function libraryViewScope(mediaType) {
  return String(mediaType || 'movie').trim() || 'movie';
}

function normalizeSavedLibraryViewRecord(record, scope) {
  if (!record || typeof record !== 'object') return null;
  if (String(record.scope || '') !== scope) return null;
  const snapshot = record.snapshot && typeof record.snapshot === 'object' ? record.snapshot : null;
  if (!snapshot || !snapshot.filters || typeof snapshot.filters !== 'object') return null;
  const id = String(record.id || '').trim();
  const name = String(record.name || '').trim();
  if (!id || !name) return null;
  return {
    id,
    name: name.slice(0, 80),
    scope,
    snapshot: {
      filters: {
        media_type: scope,
        search: String(snapshot.filters.search || ''),
        resolution: String(snapshot.filters.resolution || 'all'),
        platform: String(snapshot.filters.platform || 'all'),
        publisher: String(snapshot.filters.publisher || 'all'),
        review_filter: normalizeReviewFilter(snapshot.filters.review_filter),
        sortBy: String(snapshot.filters.sortBy || (scope === 'comic_book' ? 'comic_issue' : 'title')),
        sortDir: String(snapshot.filters.sortDir || '').toLowerCase() === 'desc' ? 'desc' : 'asc'
      },
      viewMode: snapshot.viewMode === 'list' ? 'list' : 'cards',
      collectionMode: snapshot.collectionMode === 'collections' ? 'collections' : 'all',
      comicView: ['issues', 'series', 'series_issues'].includes(snapshot.comicView) ? snapshot.comicView : 'issues',
      comicSeries: String(snapshot.comicSeries || 'all')
    },
    updatedAt: String(record.updatedAt || record.updated_at || ''),
    storage: record.storage === 'server' ? 'server' : 'local'
  };
}

function readSavedLibraryViews(scope) {
  if (typeof window === 'undefined') return [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SAVED_LIBRARY_VIEWS_STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((record) => normalizeSavedLibraryViewRecord(record, scope))
      .filter(Boolean)
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  } catch (_) {
    return [];
  }
}

function writeSavedLibraryViews(scope, scopedViews) {
  if (typeof window === 'undefined') return;
  let existing = [];
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SAVED_LIBRARY_VIEWS_STORAGE_KEY) || '[]');
    existing = Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    existing = [];
  }
  const otherScopes = existing.filter((record) => String(record?.scope || '') !== scope);
  window.localStorage.setItem(SAVED_LIBRARY_VIEWS_STORAGE_KEY, JSON.stringify([...otherScopes, ...scopedViews]));
}

function formatDate(value) {
  const normalized = normalizeDateInput(value);
  if (!normalized) return '—';
  const parsed = new Date(`${normalized}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return normalized;
  return parsed.toLocaleDateString();
}

function addDaysToIsoDate(value, days) {
  const base = normalizeDateInput(value) || new Date().toISOString().slice(0, 10);
  const parsed = new Date(`${base}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return base;
  parsed.setDate(parsed.getDate() + Number(days || 0));
  return parsed.toISOString().slice(0, 10);
}

function buildLoanFormState(item = {}) {
  const primaryFormat = getOwnedFormatSummary(item).find((entry) => entry && entry !== '—') || '';
  const today = new Date().toISOString().slice(0, 10);
  return {
    borrower_name: '',
    borrower_email: '',
    loaned_at: today,
    due_at: addDaysToIsoDate(today, 14),
    loan_format: primaryFormat,
    notes: ''
  };
}

function loanReminderLabel(loan) {
  if (!loan || loan.returned_at) return 'Not needed';
  if (loan.reminder_sent_today) return 'Sent today';
  if (loan.reminder_phase === 'overdue') return 'Overdue reminder';
  if (loan.reminder_phase === 'due_soon') return 'Due soon reminder';
  if (!loan.borrower_email) return 'Add email';
  return 'Waiting';
}

function formatReminderTimestamp(value) {
  const raw = String(value || '').trim();
  if (!raw) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return raw;
  return parsed.toLocaleString();
}

function formatReminderEventLabel(event) {
  if (!event) return 'Reminder event';
  const trigger = event.trigger_source === 'automatic' ? 'Automatic' : 'Manual';
  const phase = event.phase === 'overdue' ? 'overdue' : 'due soon';
  if (event.status === 'failed') return `${phase} reminder failed (${trigger.toLowerCase()})`;
  if (event.status === 'skipped') return `${phase} reminder skipped (${trigger.toLowerCase()})`;
  return `${phase} reminder sent (${trigger.toLowerCase()})`;
}

function ReminderHistorySummary({ events = [], className = '' }) {
  if (!Array.isArray(events) || events.length === 0) return null;
  return (
    <div className={cx('mt-4 pt-2', className)}>
      <p className="text-xs text-ghost">Reminder history</p>
      <div className="mt-2 space-y-2">
        {events.slice(0, 3).map((event) => (
          <div
            key={event.id || `${event.sent_at || 'event'}-${event.delivery_window_key || ''}`}
            className="flex items-start justify-between gap-4 text-sm"
          >
            <div className="min-w-0">
              <p className="text-ink">{formatReminderEventLabel(event)}</p>
              {event.failure_summary ? <p className="mt-1 text-xs text-dim">{event.failure_summary}</p> : null}
            </div>
            <span className="shrink-0 text-xs text-ghost">{formatReminderTimestamp(event.sent_at)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function StarRating({ value = 0, onChange, readOnly = false }) {
  const safe = Math.max(0, Math.min(5, Number(value) || 0));
  return (
    <div className="star-wrap">
      {[1, 2, 3, 4, 5].map((star) => {
        const fill = Math.max(0, Math.min(1, safe - (star - 1)));
        return (
          <button
            key={star}
            type="button"
            disabled={readOnly}
            className={cx('star-btn', !readOnly && 'hover:scale-110 transition-transform')}
            onClick={(e) => {
              if (readOnly || !onChange) return;
              const half = e.clientX - e.currentTarget.getBoundingClientRect().left < e.currentTarget.offsetWidth / 2;
              onChange(half ? star - 0.5 : star);
            }}
          >
            <span className="star-base">★</span>
            <span className="star-fill" style={{ width: `${fill * 100}%` }}>
              ★
            </span>
          </button>
        );
      })}
      <span className="ml-1.5 text-xs text-ghost font-mono">{safe.toFixed(1)}</span>
    </div>
  );
}

function userRatingToStars(value) {
  const rating = Number(value);
  if (!Number.isFinite(rating)) return 0;
  return Math.max(0, Math.min(5, rating / 2));
}

function starsToUserRating(value) {
  const stars = Number(value);
  if (!Number.isFinite(stars)) return null;
  return Number((Math.max(0, Math.min(5, stars)) * 2).toFixed(1));
}

function BookCaptureStatusCard({ state }) {
  if (!state) return null;
  const toneClasses =
    state.tone === 'warning' ? 'border-gold/30 bg-gold/5' : state.tone === 'success' ? 'border-ok/30 bg-ok/5' : 'border-edge bg-raised';
  const headingClasses = state.tone === 'warning' ? 'text-gold' : state.tone === 'success' ? 'text-ok' : 'text-ink';
  return (
    <div className={cx('rounded-xl border p-3 space-y-2', toneClasses)}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className={cx('label', headingClasses)}>{state.heading}</p>
          {state.detail ? <p className="text-sm text-dim">{state.detail}</p> : null}
        </div>
        <span className="text-[11px] uppercase tracking-[0.16em] text-ghost">{state.source}</span>
      </div>
      <div className="grid gap-2 md:grid-cols-2">
        <div className="rounded-lg border border-edge bg-surface/60 px-3 py-2">
          <p className="text-[11px] uppercase tracking-[0.16em] text-ghost">Retail Barcode</p>
          <p className="mt-1 font-mono text-sm text-ink">{state.capturedBarcode || 'Not captured'}</p>
        </div>
        <div className="rounded-lg border border-edge bg-surface/60 px-3 py-2">
          <p className="text-[11px] uppercase tracking-[0.16em] text-ghost">Recovered ISBN</p>
          <p className="mt-1 font-mono text-sm text-ink">{state.recoveredIsbn || 'Not recovered yet'}</p>
        </div>
      </div>
      {state.nextStep ? <p className="text-xs text-ghost">{state.nextStep}</p> : null}
    </div>
  );
}

function EmptyState({ icon, title, subtitle, action }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 gap-4 text-center">
      <div className="w-16 h-16 rounded-2xl bg-raised border border-edge flex items-center justify-center text-ghost">{icon}</div>
      <div>
        <p className="font-display text-2xl tracking-wider text-dim">{title}</p>
        {subtitle && <p className="text-sm text-ghost mt-1">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

function LabeledField({ label, className = '', children }) {
  return (
    <div className={cx('field', className)}>
      <label className="mb-1.5 block text-xs font-medium text-dim">{label}</label>
      {children}
    </div>
  );
}

function reviewClue(item) {
  const reasons = Array.isArray(item?.review_reasons) ? item.review_reasons.filter(Boolean) : [];
  const identifierRecommendations = Array.isArray(item?.recommended_identifiers) ? item.recommended_identifiers.filter(Boolean) : [];
  const metadataRecommendations = Array.isArray(item?.recommended_metadata) ? item.recommended_metadata.filter(Boolean) : [];
  const reason = reasons[0] || '';
  const recommendation = identifierRecommendations.length
    ? `Add ${identifierRecommendations.join(' or ')}.`
    : metadataRecommendations.length
      ? `Add ${metadataRecommendations.join(', ')}.`
      : '';
  return [reason, recommendation]
    .filter(Boolean)
    .join('. ')
    .replace(/\.{2,}/g, '.');
}

function MediaCard({
  item,
  onOpen,
  onRating,
  supportsHover,
  selected = false,
  onToggleSelect = null,
  onSelectionGesture = null,
  selectionEnabled = false,
  needsReview = false
}) {
  const onPointerUp = (e) => {
    if (e.pointerType !== 'touch') return;
    if (isInteractiveTarget(e.target)) return;
    onOpen(item);
  };
  const handleOpen = (e) => {
    if (selectionEnabled && e?.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onToggleSelect?.(item.id, e);
      return;
    }
    onOpen(item);
  };
  const handleMouseDown = (e) => {
    if (!selectionEnabled) return;
    onSelectionGesture?.(e);
  };
  const clue = reviewClue(item);

  return (
    <ObjectPosterCard
      title={item.title}
      imagePath={item.poster_path}
      fallbackIcon={<Icons.Film />}
      supportsHover={supportsHover}
      onOpen={handleOpen}
      onMouseDown={handleMouseDown}
      onPointerUp={onPointerUp}
      selected={selected}
      leftBadges={getOwnedFormatSummary(item)}
      rightBadge={
        <span className="badge badge-dim text-[10px] backdrop-blur-sm bg-void/60 border-ghost/20">{mediaTypeLabel(item.media_type)}</span>
      }
      overlayChildren={
        selectionEnabled ? (
          <button
            type="button"
            className={cx(
              'absolute left-2 top-9 z-10 inline-flex h-6 w-6 items-center justify-center rounded-md border bg-abyss/92 shadow-sm transition-colors',
              selected ? 'border-muted bg-abyss text-ink' : 'border-edge/90 text-ghost hover:border-muted hover:text-ink'
            )}
            aria-label={`Select ${item.title}`}
            aria-pressed={selected}
            onClick={(e) => {
              e.stopPropagation();
              onToggleSelect?.(item.id, e);
            }}
          >
            {selected ? <Icons.Check /> : null}
          </button>
        ) : null
      }
      subtitle={
        clue ||
        `${item.year || '—'}${item.director ? ` · ${item.director}` : ''}${item.media_type === 'tv_series' && item.tv_all_seasons_completed ? ' · Completed' : ''}`
      }
      meta={
        <>
          {/* Keep rating clicks from opening the card. */}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div onClick={(e) => e.stopPropagation()}>
            <StarRating
              value={userRatingToStars(item.user_rating)}
              readOnly={!onRating}
              onChange={onRating ? (r) => onRating(item.id, starsToUserRating(r)) : undefined}
            />
          </div>
          {needsReview && <span className="badge badge-warn text-[10px]">Needs review</span>}
        </>
      }
    />
  );
}

function CollectionCard({ item, supportsHover, onOpen }) {
  const title = item.name || item.source_title || `Collection #${item.id}`;
  const onPointerUp = (e) => {
    if (e.pointerType !== 'touch') return;
    if (isInteractiveTarget(e.target)) return;
    onOpen(item);
  };
  return (
    <ObjectPosterCard
      title={title}
      imagePath={item.poster_path}
      fallbackIcon={<Icons.Library />}
      supportsHover={supportsHover}
      onOpen={() => onOpen(item)}
      onPointerUp={onPointerUp}
      leftBadges={[item.has_digital ? 'Digital' : 'Collection']}
      rightBadge={
        <span className="badge badge-dim text-[10px] backdrop-blur-sm bg-void/60 border-ghost/20">{mediaTypeLabel(item.media_type)}</span>
      }
      subtitle={`${item.item_count || 0} item${Number(item.item_count || 0) === 1 ? '' : 's'}${Number.isFinite(Number(item.expected_item_count)) && Number(item.expected_item_count) > 0 ? ` · expected ${item.expected_item_count}` : ''}`}
    />
  );
}

function MediaListRow({
  item,
  onOpen,
  onEdit,
  onDelete,
  onRating,
  supportsHover,
  selected = false,
  onToggleSelect = null,
  onSelectionGesture = null,
  selectionEnabled = false,
  needsReview = false
}) {
  const onPointerUp = (e) => {
    if (e.pointerType !== 'touch') return;
    if (isInteractiveTarget(e.target)) return;
    onOpen(item);
  };
  const handleOpen = (e) => {
    if (selectionEnabled && e?.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onToggleSelect?.(item.id, e);
      return;
    }
    onOpen(item);
  };
  const handleMouseDown = (e) => {
    if (!selectionEnabled) return;
    onSelectionGesture?.(e);
  };
  const clue = reviewClue(item);

  return (
    // eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <article
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={onOpen ? 0 : undefined}
      onMouseDown={handleMouseDown}
      onClick={handleOpen}
      onKeyDown={(event) => {
        if (!onOpen) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleOpen(event);
        }
      }}
      onPointerUp={onPointerUp}
      className={cx(
        'group flex items-start gap-3 rounded-lg border bg-surface p-3 transition-all duration-150 animate-fade-in sm:items-center',
        selected ? 'border-brand/55' : 'border-edge hover:border-muted hover:bg-raised',
        onOpen && 'cursor-pointer'
      )}
    >
      {selectionEnabled && (
        // This wrapper prevents selection clicks from opening the row.
        // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
        <div onClick={(e) => e.stopPropagation()} className="shrink-0 pt-1 sm:pt-0">
          <button
            type="button"
            className={cx(
              'inline-flex h-6 w-6 items-center justify-center rounded-md border bg-surface shadow-sm transition-colors',
              selected
                ? 'border-muted bg-raised text-ink'
                : 'border-edge/90 text-ghost hover:border-muted hover:text-ink hover:bg-raised/70'
            )}
            aria-label={`Select ${item.title}`}
            aria-pressed={selected}
            onClick={(e) => onToggleSelect?.(item.id, e)}
          >
            {selected ? <Icons.Check /> : null}
          </button>
        </div>
      )}
      <div className="w-10 shrink-0" style={{ aspectRatio: '2/3' }}>
        <div className="poster rounded w-full h-full">
          {posterUrl(item.poster_path) ? (
            <img
              src={posterUrl(item.poster_path)}
              alt={item.title}
              className="absolute inset-0 w-full h-full object-cover"
              loading="lazy"
            />
          ) : (
            <div className="absolute inset-0 flex items-center justify-center text-ghost">
              <Icons.Film />
            </div>
          )}
        </div>
      </div>
      <div className="flex-1 min-w-0">
        <p className="font-medium truncate text-ink">{item.title}</p>
        {needsReview && <span className="badge badge-warn text-[10px]">Needs review</span>}
        <p className="text-sm text-ghost break-words">
          {[item.year, getOwnedFormatSummary(item).join(', '), mediaTypeLabel(item.media_type), item.director].filter(Boolean).join(' · ')}
        </p>
        {item.media_type === 'tv_series' && item.tv_all_seasons_completed && (
          <p className="text-xs text-ok mt-0.5 inline-flex items-center gap-1">
            <Icons.Check />
            All seasons completed
          </p>
        )}
        {clue ? <p className="mt-0.5 break-words text-xs text-dim">{clue}</p> : null}
        <CollectibleTraitPills traits={item.collectible_traits} limit={3} className="mt-1" />
        {item.genre && <p className="text-xs text-ghost/70 mt-0.5 truncate">{item.genre}</p>}
      </div>
      {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
      <div onClick={(e) => e.stopPropagation()} className="sm:shrink-0">
        <StarRating
          value={userRatingToStars(item.user_rating)}
          readOnly={!onRating}
          onChange={onRating ? (r) => onRating(item.id, starsToUserRating(r)) : undefined}
        />
      </div>
      {onEdit || onDelete ? (
        <div
          className={cx(
            'flex flex-wrap gap-2 transition-opacity duration-150 sm:shrink-0',
            supportsHover ? 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100' : 'opacity-100'
          )}
        >
          {onEdit ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onEdit(item);
              }}
              className="btn-ghost btn-sm"
            >
              <Icons.Edit />
            </button>
          ) : null}
          {onDelete ? (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete(item.id);
              }}
              className="btn-ghost btn-sm text-err hover:bg-err/10"
            >
              <Icons.Trash />
            </button>
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function MergeEvidenceSection({
  mergeDetailsLoading,
  mergeSummary,
  mergeDisclosureItems,
  openMergeEntryId,
  setOpenMergeEntryId,
  itemTitle,
  formatMergeSourceLabel,
  formatMergeTimestamp,
  formatMergeValue,
  formatMergeTechnicalLabel
}) {
  if (!(mergeDetailsLoading || (mergeSummary && Number(mergeSummary.active_merge_count || 0) > 0))) {
    return null;
  }

  return (
    <div>
      <div className="mb-3 flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="label">Match evidence</p>
          {mergeDetailsLoading ? (
            <p className="mt-1 text-sm text-ghost">Loading merge evidence…</p>
          ) : (
            <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-dim">
              <span>{`${Number(mergeSummary?.active_merge_count || 0)} ${Number(mergeSummary?.active_merge_count || 0) === 1 ? 'merge event' : 'merge events'}`}</span>
              {mergeSummary?.source_count ? <span>{`${mergeSummary.source_count} supporting sources`}</span> : null}
            </div>
          )}
        </div>
      </div>
      {!mergeDetailsLoading && mergeDisclosureItems.length > 0 ? (
        <DisclosureList
          items={mergeDisclosureItems}
          openId={openMergeEntryId}
          onToggle={setOpenMergeEntryId}
          renderSummary={(itemEntry) => {
            const entry = itemEntry.entry;
            return (
              <>
                <p className="text-sm font-medium text-ink">{entry?.match_summary || 'Merged record'}</p>
                <p className="mt-1 text-sm text-ghost">
                  {`Canonical: ${formatMergeSourceLabel(entry?.canonical)} · Matched: ${formatMergeSourceLabel(entry?.merged)}`}
                </p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ghost">
                  {entry?.confidence ? (
                    <span>{String(entry.confidence).charAt(0).toUpperCase() + String(entry.confidence).slice(1)} confidence</span>
                  ) : null}
                  {entry?.applied_at ? <span>{formatMergeTimestamp(entry.applied_at)}</span> : null}
                </div>
              </>
            );
          }}
          renderContent={(itemEntry) => {
            const entry = itemEntry.entry;
            const provenanceRows = Array.isArray(entry?.field_provenance) ? entry.field_provenance : [];
            return (
              <div className="space-y-5">
                <div className="grid gap-4 md:grid-cols-2">
                  <div>
                    <p className="text-[11px] font-medium text-ghost">Canonical record</p>
                    <p className="mt-1 text-sm text-ink">{entry?.canonical?.title || itemTitle}</p>
                    <p className="mt-1 text-xs text-ghost">Source: {formatMergeSourceLabel(entry?.canonical)}</p>
                    {entry?.technical_details?.canonical_id ? (
                      <p className="mt-1 text-xs text-ghost">Record #{entry.technical_details.canonical_id}</p>
                    ) : null}
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-ghost">Matched record</p>
                    <p className="mt-1 text-sm text-ink">{entry?.merged?.title || 'Merged record'}</p>
                    <p className="mt-1 text-xs text-ghost">Source: {formatMergeSourceLabel(entry?.merged)}</p>
                    {entry?.technical_details?.duplicate_id ? (
                      <p className="mt-1 text-xs text-ghost">Record #{entry.technical_details.duplicate_id}</p>
                    ) : null}
                  </div>
                </div>
                {provenanceRows.length > 0 ? (
                  <div>
                    <p className="text-[11px] font-medium text-ghost">Compared fields</p>
                    <div className="mt-3 overflow-hidden rounded-[10px] border border-edge/60">
                      <div className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] border-b border-edge/60 bg-panel/40 px-3 py-2 text-[11px] font-medium text-ghost">
                        <p>Matched on</p>
                        <p>This record</p>
                        <p>Matched record</p>
                      </div>
                      {provenanceRows.map((row) => (
                        <div
                          key={row.key}
                          className="grid grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)_minmax(0,1fr)] gap-3 border-t border-edge/50 px-3 py-2 text-sm text-ink first:border-t-0"
                        >
                          <p className="text-dim">{row.label}</p>
                          <p>{formatMergeValue(row.canonical_value)}</p>
                          <p>{formatMergeValue(row.merged_value)}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="grid gap-2 text-xs text-ghost sm:grid-cols-2">
                  {entry?.applied_at ? <p>Merged at: {formatMergeTimestamp(entry.applied_at)}</p> : null}
                  {entry?.confidence ? (
                    <p>Confidence: {String(entry.confidence).charAt(0).toUpperCase() + String(entry.confidence).slice(1)}</p>
                  ) : null}
                  {Array.isArray(entry?.rationale) && entry.rationale.length > 0 ? (
                    <p className="sm:col-span-2">Matched on: {entry.rationale.join(' · ')}</p>
                  ) : null}
                  {formatMergeTechnicalLabel(entry?.repair_type) ? (
                    <p>Repair type: {formatMergeTechnicalLabel(entry?.repair_type)}</p>
                  ) : null}
                </div>
              </div>
            );
          }}
        />
      ) : null}
    </div>
  );
}

function ReviewedEditionReadback({ editions = [] }) {
  const [activeTab, setActiveTab] = useState('editions');
  const [selectedId, setSelectedId] = useState(editions[0]?.id || null);
  const selected = editions.find((edition) => edition.id === selectedId) || editions[0];
  if (!selected) return null;
  const technicalFacts = selected.technical_facts && typeof selected.technical_facts === 'object' ? selected.technical_facts : {};
  const technicalLabels = {
    runtime_minutes: 'Runtime',
    resolution: 'Resolution',
    video_codec: 'Video codec',
    audio_codec: 'Audio codec',
    video: 'Video',
    audio: 'Audio',
    subtitles: 'Subtitles',
    discs: 'Discs',
    digital: 'Digital',
    packaging: 'Packaging',
    playback: 'Playback / region'
  };
  const identifiers = Array.isArray(selected.identifiers) ? selected.identifiers : [];
  const ratings =
    selected.latest_source_evidence?.ratings && typeof selected.latest_source_evidence.ratings === 'object'
      ? selected.latest_source_evidence.ratings
      : {};
  const sourceValuation = selected.latest_source_evidence?.valuation || null;
  const sourceValuationDisplay = (() => {
    if (!sourceValuation) return null;
    if (sourceValuation.display) return sourceValuation.display;
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: sourceValuation.currency || 'USD',
        maximumFractionDigits: 2
      }).format(Number(sourceValuation.amount));
    } catch (_) {
      return `${sourceValuation.currency || ''} ${sourceValuation.amount}`.trim();
    }
  })();
  const tabButton = (key, label) => (
    <button
      type="button"
      className={cx(
        'border-b-2 px-0 py-2 text-sm transition-colors',
        activeTab === key ? 'border-brand text-ink' : 'border-transparent text-dim hover:text-ink'
      )}
      onClick={() => setActiveTab(key)}
    >
      {label}
    </button>
  );
  return (
    <div className="space-y-4" data-testid="reviewed-edition-readback">
      {editions.length > 1 ? (
        <div className="flex flex-wrap gap-2">
          {editions.map((edition) => (
            <button
              key={edition.id}
              type="button"
              className={cx('btn-secondary btn-sm', edition.id === selected.id && 'border-brand text-ink')}
              onClick={() => setSelectedId(edition.id)}
            >
              {edition.edition_name || edition.release_title || `Edition ${edition.provider_item_id}`}
            </button>
          ))}
        </div>
      ) : null}
      <div className="flex gap-5 border-b border-edge/70">
        {tabButton('editions', 'Edition')}
        {tabButton('technical', 'Technical')}
        {tabButton('source', 'Source')}
      </div>
      {activeTab === 'editions' ? (
        <div className="grid gap-4 sm:grid-cols-[120px_minmax(0,1fr)]">
          {selected.cover_url ? (
            <img
              src={posterUrl(selected.cover_url)}
              alt={`${selected.release_title || selected.edition_name || 'Edition'} cover`}
              className="aspect-[2/3] w-[120px] rounded-lg border border-edge object-cover"
            />
          ) : null}
          <div className="space-y-2">
            <p className="text-base font-medium text-ink">{selected.release_title || selected.edition_name || 'Reviewed edition'}</p>
            {selected.provider === 'legacy_media' && (
              <p className="text-sm text-dim">
                Recorded format from a legacy library entry. Exact release and copy ownership are unverified.
              </p>
            )}
            {selected.release_title && selected.edition_name && selected.release_title !== selected.edition_name ? (
              <p className="text-sm text-dim">{selected.edition_name}</p>
            ) : null}
            <p className="text-sm text-ghost">
              {[selected.format_label, selected.country, selected.release_date ? String(selected.release_date).slice(0, 10) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <p className="text-sm text-ghost">
              {[
                selected.studio,
                selected.content_rating,
                selected.owned_copy_count
                  ? `${selected.owned_copy_count} owned ${selected.owned_copy_count === 1 ? 'copy' : 'copies'}`
                  : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {selected.source_url ? (
              <a
                href={selected.source_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-2 text-sm text-brand-300 hover:text-ink"
              >
                <Icons.Link /> Open edition source
              </a>
            ) : null}
          </div>
        </div>
      ) : null}
      {activeTab === 'technical' ? (
        <div className="grid gap-3 md:grid-cols-2">
          {Object.entries(technicalFacts)
            .filter(([, value]) => value !== null && value !== undefined && String(value).trim())
            .map(([key, value]) => (
              <div key={key} className="border-b border-edge/60 pb-2">
                <p className="label">{technicalLabels[key] || key.replace(/_/g, ' ')}</p>
                <p className="mt-1 text-sm text-dim">{key === 'runtime_minutes' ? `${value} min` : String(value)}</p>
              </div>
            ))}
          {Object.keys(technicalFacts).length === 0 ? <p className="text-sm text-ghost">No reviewed technical facts yet.</p> : null}
        </div>
      ) : null}
      {activeTab === 'source' ? (
        <div className="space-y-5">
          {selected.contributing_sources?.length > 0 && (
            <div>
              <p className="label mb-2">Contributing sources</p>
              <ul className="space-y-1 text-sm text-dim">
                {selected.contributing_sources.map((source) => (
                  <li key={JSON.stringify([source.provider, source.provider_item_id])}>
                    {[source.edition_name, source.provider, source.provider_item_id].filter(Boolean).join(' · ')}
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <p className="label mb-2">Reviewed identifiers</p>
            {identifiers.length > 0 ? (
              <div className="grid gap-2 md:grid-cols-2">
                {identifiers.map((identifier, index) => (
                  <div
                    key={`${identifier.target}:${identifier.scheme}:${identifier.normalized_value}:${index}`}
                    className="border-b border-edge/60 pb-2"
                  >
                    <p className="text-xs uppercase tracking-wide text-ghost">
                      {identifier.scheme} · {identifier.target}
                    </p>
                    <p className="mt-1 break-all font-mono text-sm text-ink">{identifier.value}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-sm text-ghost">No reviewed identifiers yet.</p>
            )}
          </div>
          <div>
            <p className="label mb-2">Observed price evidence</p>
            {sourceValuation ? (
              <div className="rounded-lg border border-edge/60 bg-panel/30 p-3">
                <p className="text-base font-medium text-ink">{sourceValuationDisplay}</p>
                <p className="mt-1 text-sm text-dim">
                  {[
                    sourceValuation.condition ? `${sourceValuation.condition} asking price` : 'Asking price',
                    sourceValuation.seller,
                    selected.latest_source_evidence?.source_observed_at
                      ? `observed ${new Date(selected.latest_source_evidence.source_observed_at).toLocaleString()}`
                      : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <p className="mt-2 text-xs text-ghost">
                  This is source-specific asking-price evidence from {selected.latest_source_evidence?.provider || selected.provider}, not a
                  confirmed sale or authoritative market value.
                </p>
              </div>
            ) : (
              <p className="text-sm text-ghost">No source price evidence supplied.</p>
            )}
          </div>
          <div>
            <p className="label mb-2">Provider rating evidence</p>
            {Object.keys(ratings).length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {Object.entries(ratings).map(([name, value]) => (
                  <span key={name} className="badge badge-muted">
                    {name.replace(/_/g, ' ')}: {String(value)}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-ghost">No source rating evidence supplied.</p>
            )}
            <p className="mt-2 text-xs text-ghost">
              Source ratings are evidence from {selected.latest_source_evidence?.provider || selected.provider}; they do not replace your
              rating.
            </p>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function MediaDetail({
  item,
  onClose,
  onEdit,
  onDelete,
  onRating,
  apiCall,
  onValuationUpdated,
  onMetadataApplied,
  onToast,
  onFindPossibleDuplicates,
  observationFocus: initialObservationFocus = null,
  attentionRecord = null,
  canReviewRecord = false,
  canConsolidateEditions = false,
  canWritePlex = false
}) {
  const [variants, setVariants] = useState([]);
  const [reviewedEditions, setReviewedEditions] = useState([]);
  const [editionConsolidationOpen, setEditionConsolidationOpen] = useState(false);
  const [editionRevision, setEditionRevision] = useState(0);
  const [collectionUserState, setCollectionUserState] = useState(null);
  const [variantLoading, setVariantLoading] = useState(false);
  const [mergeDetails, setMergeDetails] = useState(null);
  const [mergeDetailsLoading, setMergeDetailsLoading] = useState(false);
  const [openMergeEntryId, setOpenMergeEntryId] = useState(null);
  const [observationFocus, setObservationFocus] = useState(initialObservationFocus);
  const focus = observationFocus ?? initialObservationFocus;
  const [providerObservations, setProviderObservations] = useState([]);
  const [providerObservationTotal, setProviderObservationTotal] = useState(0);
  const [providerObservationsLoading, setProviderObservationsLoading] = useState(false);
  const focusedObservationRef = useRef(null);
  const observationId = focus?.observationId;
  const providerHistoryQuery = observationId ? `observation_id=${encodeURIComponent(observationId)}` : 'limit=10';
  const [providerReviewSaving, setProviderReviewSaving] = useState({});
  const [providerApplyPreviews, setProviderApplyPreviews] = useState({});
  const [providerApplyPreviewLoading, setProviderApplyPreviewLoading] = useState({});
  const [providerApplyConfirming, setProviderApplyConfirming] = useState({});
  const [providerApplySaving, setProviderApplySaving] = useState({});
  const [providerRematchPreviews, setProviderRematchPreviews] = useState({});
  const [providerRematchPreviewLoading, setProviderRematchPreviewLoading] = useState({});
  const [, setSeasonDrafts] = useState({});
  const [seasonSaving, setSeasonSaving] = useState({});
  const [openSeason, setOpenSeason] = useState(null);
  const [seasonDetailLoading, setSeasonDetailLoading] = useState({});
  const [seasonDetails, setSeasonDetails] = useState({});
  const [valuationRefreshing, setValuationRefreshing] = useState(false);
  const [loanHistory, setLoanHistory] = useState([]);
  const [loanLoading, setLoanLoading] = useState(false);
  const [loanSaving, setLoanSaving] = useState(false);
  const [loanReminderSending, setLoanReminderSending] = useState(false);
  const [showLoanItemDetails, setShowLoanItemDetails] = useState(false);
  const [loanFormOpen, setLoanFormOpen] = useState(false);
  const [loanForm, setLoanForm] = useState(() => buildLoanFormState(item));
  const [kavitaPreview, setKavitaPreview] = useState(null);
  const [kavitaPreviewLoading, setKavitaPreviewLoading] = useState(false);
  const [kavitaApplyLoading, setKavitaApplyLoading] = useState(false);
  const [kavitaSelectedFields, setKavitaSelectedFields] = useState([]);
  const [kavitaProgress, setKavitaProgress] = useState(null);
  const [kavitaProgressLoading, setKavitaProgressLoading] = useState(false);
  const [kavitaProgressSaving, setKavitaProgressSaving] = useState(false);
  const [kavitaProgressResetting, setKavitaProgressResetting] = useState(false);
  const [kavitaMarkReadSaving, setKavitaMarkReadSaving] = useState(false);
  const [kavitaReaderInfo, setKavitaReaderInfo] = useState(null);
  const [kavitaReaderLoading, setKavitaReaderLoading] = useState(false);
  const [kavitaReaderError, setKavitaReaderError] = useState('');
  const [kavitaReaderImageStatus, setKavitaReaderImageStatus] = useState('idle');
  const [kavitaReaderPage, setKavitaReaderPage] = useState(0);
  const [plexWritebackLoading, setPlexWritebackLoading] = useState('');
  const typeDetails = item?.type_details && typeof item.type_details === 'object' ? item.type_details : {};
  const isBook = item?.media_type === 'book';
  const isComic = item?.media_type === 'comic_book';
  const isAudio = item?.media_type === 'audio';
  const calibreExternalUrl = String(typeDetails.calibre_external_url || '').trim();
  const providerExternalUrl = String(typeDetails.provider_external_url || '').trim();
  const kavitaLaunchUrl = String(typeDetails.kavita_launch_url || '').trim();
  const kavitaLaunchLabel = String(typeDetails.kavita_launch_label || '').trim() || 'Open in Kavita';
  const calibreDownloadUrl = String(typeDetails.calibre_download_url || '').trim();
  const providerDownloadUrl = String(typeDetails.provider_download_url || '').trim();
  const externalMediaUrl = calibreExternalUrl || kavitaLaunchUrl || providerExternalUrl || item.tmdb_url || '';
  const externalMediaLabel = (() => {
    if (calibreExternalUrl) return 'Open in Calibre';
    if (
      String(typeDetails.provider_name || '')
        .trim()
        .toLowerCase() === 'kavita' ||
      kavitaLaunchUrl
    )
      return kavitaLaunchLabel;
    if (item.media_type === 'game') return 'View on IGDB';
    if (item.media_type === 'movie' || item.media_type === 'tv_series') return 'View on TMDB';
    return 'Open source';
  })();
  const reviewedEditionPanel = reviewedEditions.length > 0 && (
    <div className="space-y-4">
      {canConsolidateEditions && (reviewedEditions.length > 1 || reviewedEditions.some((edition) => edition.consolidated)) && (
        <button type="button" className="btn-secondary" onClick={() => setEditionConsolidationOpen(true)}>
          Consolidate Editions
        </button>
      )}
      <ReviewedEditionReadback editions={reviewedEditions} />
    </div>
  );
  const titleClassName = 'text-2xl font-semibold tracking-tight text-ink leading-tight';
  const bookDetailRows = isBook
    ? [
        ['Author', typeDetails.author],
        ['Publisher', typeDetails.publisher],
        ['Edition', typeDetails.edition],
        ['ISBN', typeDetails.isbn]
      ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    : [];
  const audioDetailRows = isAudio
    ? [
        ['Album', typeDetails.album || item.title],
        ['Artist', typeDetails.artist],
        ['Tracks', typeDetails.track_count],
        ['Compilation', typeDetails.compilation === true || typeDetails.compilation === 'true' ? 'Yes' : null],
        ['Track artists', typeDetails.track_artists]
      ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    : [];
  const seriesMemberships = Array.isArray(item?.series_memberships)
    ? item.series_memberships.filter((membership) => membership && typeof membership === 'object')
    : [];
  const formatSeriesMembershipPosition = (membership) => {
    const values = [
      membership.volume ? `Volume ${membership.volume}` : null,
      membership.issue_number ? `Issue ${membership.issue_number}` : null,
      membership.series_index ? `Series index ${membership.series_index}` : null
    ].filter(Boolean);
    return values.length > 0 ? values.join(' · ') : 'No position supplied';
  };
  const formatSeriesMembershipProvenance = (membership) => {
    const source =
      String(membership.source_kind || '').trim() === 'bookorbit_native'
        ? 'BookOrbit native metadata'
        : String(membership.source_kind || '')
            .trim()
            .replace(/_/g, ' ');
    const values = [
      source || null,
      membership.expected_item_count ? `${membership.expected_item_count} expected items` : null,
      membership.source_updated_at ? `Updated ${new Date(membership.source_updated_at).toLocaleString()}` : null
    ].filter(Boolean);
    return values.join(' · ');
  };
  const providerObservationSummary = (observation) => {
    const facts = observation?.facts && typeof observation.facts === 'object' ? observation.facts : {};
    const identity = facts.identity && typeof facts.identity === 'object' ? facts.identity : {};
    const identifiers = facts.providerIdentifiers && typeof facts.providerIdentifiers === 'object' ? facts.providerIdentifiers : {};
    const metadataSource = facts.metadataSource && typeof facts.metadataSource === 'object' ? facts.metadataSource : {};
    const observedSeries = Array.isArray(facts.seriesMemberships) ? facts.seriesMemberships : [];
    const cover = facts.cover && typeof facts.cover === 'object' ? facts.cover : {};
    const edition = facts.edition && typeof facts.edition === 'object' ? facts.edition : {};
    const editionGroup = facts.editionGroup && typeof facts.editionGroup === 'object' ? facts.editionGroup : null;
    const kavita = facts.kavita && typeof facts.kavita === 'object' ? facts.kavita : {};
    const metadataProviderLabels = {
      amazon: 'Amazon',
      audible: 'Audible',
      comicvine: 'ComicVine',
      goodreads: 'Goodreads',
      google: 'Google',
      hardcover: 'Hardcover',
      itunes: 'iTunes',
      kobo: 'Kobo',
      librofm: 'Libro.fm',
      lubimyczytac: 'Lubimyczytac',
      openLibrary: 'Open Library',
      ranobedb: 'RanobeDB',
      aladin: 'Aladin'
    };
    const metadataProvider = String(metadataSource.provider || '').trim();
    const metadataProviderItemId = String(metadataSource.providerItemId || '').trim();
    const values = [
      metadataProvider && metadataProviderItemId
        ? `Metadata source: ${metadataProviderLabels[metadataProvider] || metadataProvider} #${metadataProviderItemId}`
        : null,
      identity.externalId ? `Provider ID ${identity.externalId}` : null,
      observedSeries.length > 0
        ? `Series: ${observedSeries
            .slice(0, 3)
            .map((membership) => membership.name)
            .filter(Boolean)
            .join(', ')}${observedSeries.length > 3 ? ` +${observedSeries.length - 3}` : ''}`
        : null,
      cover.source ? `Cover: ${String(cover.source)}${cover.width && cover.height ? ` · ${cover.width}×${cover.height}` : ''}` : null,
      editionGroup?.providerGroupId
        ? `BookOrbit edition group #${editionGroup.providerGroupId} · ${(editionGroup.members?.length || 0) + 1} editions`
        : edition.name || edition.originalPublishedYear
          ? `Edition: ${edition.name || 'Unnamed'}${edition.originalPublishedYear ? ` · first published ${edition.originalPublishedYear}` : ''}`
          : null,
      kavita?.series?.name ? `Series ${kavita.series.name}` : null,
      kavita?.chapter?.number ? `Chapter ${kavita.chapter.number}` : null,
      ...Object.entries(identifiers)
        .filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
        .slice(0, 4)
        .map(([name, value]) => `${name.replace(/([a-z])([A-Z])/g, '$1 $2')}: ${value}`)
    ].filter(Boolean);
    return values.join(' · ');
  };
  const providerEditionLabel = (edition) => {
    const name = String(edition?.editionName || '').trim();
    if (name) return name;
    const narrator = Array.isArray(edition?.narrators) ? edition.narrators.find((value) => String(value || '').trim()) : null;
    if (narrator && edition?.mediaKind === 'audiobook') return narrator;
    const publisher = String(edition?.publisher || '').trim();
    const year = Number(edition?.publishedYear || 0) || null;
    if (publisher && year) return `${publisher} · ${year}`;
    if (publisher) return publisher;
    if (year) return String(year);
    return String(edition?.libraryName || '').trim() || 'Edition details unavailable';
  };
  const providerObservationSourceLabel = (observation) => {
    const sourceKind = String(observation?.sourceKind || '').trim();
    if (sourceKind === 'bookorbit_native') return 'BookOrbit native metadata';
    if (sourceKind === 'bookorbit_opds') return 'BookOrbit OPDS';
    if (sourceKind === 'kavita_api') return 'Kavita API';
    return sourceKind.replace(/_/g, ' ') || 'Provider metadata';
  };
  const providerObservationComparisonLabel = (comparison) => {
    if (comparison?.status === 'matches') return `${comparison.comparedFieldCount} fields match`;
    if (comparison?.status === 'differs') {
      return `${comparison.differenceCount} ${comparison.differenceCount === 1 ? 'difference' : 'differences'}`;
    }
    return 'No comparable fields';
  };
  const providerObservationControlLabel = (control) => {
    if (!control) return 'No field authority recorded';
    const authority = String(control.authority || 'unknown').replace(/_/g, ' ');
    const values = [authority, control.locked ? 'locked' : null, control.sameProvider ? 'same provider' : null].filter(Boolean);
    return values.join(' · ');
  };
  const providerObservationComparisonValue = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return 'Not set';
    return String(value);
  };
  const reviewProviderObservationField = async (observationId, fieldPath, decision) => {
    const key = `${observationId}:${fieldPath}`;
    if (providerReviewSaving[key]) return;
    setProviderReviewSaving((current) => ({ ...current, [key]: true }));
    try {
      const payload = await apiCall('post', `/media/${item.id}/provider-observations/${observationId}/reviews`, { fieldPath, decision });
      setProviderObservations((current) =>
        current.map((observation) =>
          observation.id !== observationId
            ? observation
            : {
                ...observation,
                comparison: {
                  ...observation.comparison,
                  fields: observation.comparison.fields.map((field) =>
                    field.fieldPath === fieldPath ? { ...field, review: payload.review } : field
                  )
                }
              }
        )
      );
      setProviderApplyPreviews((current) => {
        const next = { ...current };
        delete next[observationId];
        return next;
      });
      notifyAttentionChanged();
      onToast?.(`Provider difference ${decision}`);
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to save provider review', 'error');
    } finally {
      setProviderReviewSaving((current) => ({ ...current, [key]: false }));
    }
  };
  const previewProviderObservationApply = async (observationId) => {
    if (providerApplyPreviewLoading[observationId]) return;
    setProviderApplyPreviewLoading((current) => ({ ...current, [observationId]: true }));
    try {
      const payload = await apiCall('get', `/media/${item.id}/provider-observations/${observationId}/apply-preview`);
      setProviderApplyPreviews((current) => ({ ...current, [observationId]: payload }));
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to preview approved provider changes', 'error');
    } finally {
      setProviderApplyPreviewLoading((current) => ({ ...current, [observationId]: false }));
    }
  };
  const previewProviderIdentityRematch = async (observationId) => {
    if (providerRematchPreviewLoading[observationId]) return;
    setProviderRematchPreviewLoading((current) => ({ ...current, [observationId]: true }));
    try {
      const payload = await apiCall('get', `/media/${item.id}/provider-observations/${observationId}/rematch-preview?limit=5`);
      setProviderRematchPreviews((current) => ({ ...current, [observationId]: payload }));
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to check identity match candidates', 'error');
    } finally {
      setProviderRematchPreviewLoading((current) => ({ ...current, [observationId]: false }));
    }
  };
  const applyProviderObservationPreview = async (observationId) => {
    const preview = providerApplyPreviews[observationId];
    if (!preview?.mutationEnabled || providerApplySaving[observationId]) return;
    setProviderApplySaving((current) => ({ ...current, [observationId]: true }));
    try {
      const payload = await apiCall('post', `/media/${item.id}/provider-observations/${observationId}/apply`, {
        planFingerprint: preview.planFingerprint
      });
      setProviderObservations((current) =>
        current.map((observation) =>
          observation.id === observationId ? { ...observation, applies: [payload.applyEvent, ...(observation.applies || [])] } : observation
        )
      );
      setProviderApplyPreviews((current) => {
        const next = { ...current };
        delete next[observationId];
        return next;
      });
      setProviderApplyConfirming((current) => ({ ...current, [observationId]: false }));
      await onMetadataApplied?.(item.id);
      const history = await apiCall('get', `/media/${item.id}/provider-observations?${providerHistoryQuery}`);
      setProviderObservations(Array.isArray(history?.observations) ? history.observations : []);
      setProviderObservationTotal(Number(history?.pagination?.total || 0));
      onToast?.(`${payload.applyEvent.fieldCount} approved ${payload.applyEvent.fieldCount === 1 ? 'field' : 'fields'} applied`);
    } catch (error) {
      if (Number(error?.response?.status) === 409) {
        setProviderApplyPreviews((current) => {
          const next = { ...current };
          delete next[observationId];
          return next;
        });
        setProviderApplyConfirming((current) => ({ ...current, [observationId]: false }));
      }
      onToast?.(error?.response?.data?.error || 'Failed to apply approved provider changes', 'error');
    } finally {
      setProviderApplySaving((current) => ({ ...current, [observationId]: false }));
    }
  };
  const providerApplyBlockerLabel = (blocker) => {
    const labels = {
      not_reviewed: 'Not reviewed',
      review_outdated: 'Review is outdated',
      review_rejected: 'Rejected',
      review_deferred: 'Deferred',
      not_approved: 'Not approved',
      field_locked: 'Field is locked',
      unsafe_type_transition: 'Media type change is unsafe',
      field_invalid_for_media_type: 'Not valid for this media type'
    };
    return labels[blocker] || 'Blocked';
  };
  const hiddenTypeDetailKeys = new Set(
    isBook
      ? [
          'author',
          'publisher',
          'edition',
          'isbn',
          'calibre_external_url',
          'provider_external_url',
          'calibre_download_url',
          'provider_download_url',
          'kavita_cover_url',
          'kavita_cover_proxy_url',
          'kavita_cover_source',
          'kavita_cover_status',
          'kavita_series_url',
          'kavita_launch_url',
          'kavita_launch_label',
          'kavita_launch_target'
        ]
      : isComic
        ? [
            'calibre_entry_id',
            'provider_item_id',
            'calibre_external_url',
            'provider_external_url',
            'calibre_download_url',
            'provider_download_url',
            'provider_name',
            'kavita_cover_url',
            'kavita_cover_proxy_url',
            'kavita_cover_source',
            'kavita_cover_status',
            'kavita_series_url',
            'kavita_launch_url',
            'kavita_launch_label',
            'kavita_launch_target',
            'kavita_chapter_fanout',
            'kavita_parent_provider_item_id',
            'kavita_series_provider_item_id',
            'kavita_chapter_provider_item_id'
          ]
        : isAudio
          ? ['artist', 'album', 'track_count', 'compilation', 'track_artists']
          : []
  );
  const visibleTypeDetailEntries = Object.entries(typeDetails).filter(
    ([key, value]) => value !== null && value !== undefined && String(value).trim() !== '' && !hiddenTypeDetailKeys.has(key)
  );
  const defaultTypeDetailEntries = isBook ? [] : visibleTypeDetailEntries;
  const inferBookSourceLabel = (href) => {
    const value = String(href || '').trim();
    if (!value) return 'Open source';
    try {
      const host = new URL(value).hostname.toLowerCase();
      if (hostnameIncludesLabel(host, 'google')) return 'View on Google Books';
      if (hostnameIncludesLabel(host, 'openlibrary')) return 'View on Open Library';
      if (hostnameMatches(host, 'archive.org')) return 'View on Internet Archive';
      if (hostnameIncludesLabel(host, 'metron')) return 'View on Metron';
    } catch {
      // fall back to provider-aware labels below
    }
    if (
      String(typeDetails.provider_name || '')
        .trim()
        .toLowerCase() === 'googlebooks'
    ) {
      return 'View on Google Books';
    }
    if (
      String(typeDetails.provider_name || '')
        .trim()
        .toLowerCase() === 'kavita'
    ) {
      return 'Open in Kavita';
    }
    return 'Open source';
  };
  const inferDownloadLabel = (href, fallback = 'Download file') => {
    const value = String(href || '')
      .trim()
      .toLowerCase();
    if (!value) return fallback;
    if (value.includes('.epub')) return 'Download EPUB';
    if (value.includes('.pdf')) return 'Download PDF';
    if (value.includes('.cbz')) return 'Download CBZ';
    if (value.includes('.cbr')) return 'Download CBR';
    return fallback;
  };
  const inferComicSourceLabel = (href) => {
    const value = String(href || '').trim();
    if (!value) return 'Open source';
    const providerName = String(typeDetails.provider_name || '')
      .trim()
      .toLowerCase();
    try {
      const parsed = new URL(value);
      const host = parsed.hostname.toLowerCase();
      const path = parsed.pathname.toLowerCase();
      if (
        providerName.includes('cwa_opds') ||
        providerName.includes('calibre') ||
        hostnameIncludesLabel(host, 'calibre') ||
        path.includes('/opds/')
      ) {
        return path.includes('/download/') ? 'Download on Calibre' : 'View on Calibre';
      }
      if (providerName.includes('kavita') || hostnameIncludesLabel(host, 'kavita')) return 'Open in Kavita';
      if (hostnameIncludesLabel(host, 'metron')) return 'View on Metron';
      if (hostnameIncludesLabel(host, 'comicvine')) return 'View on Comic Vine';
      if (hostnameIncludesLabel(host, 'leagueofcomicgeeks')) return 'View on League of Comic Geeks';
      if (hostnameIncludesLabel(host, 'marvel')) return 'View on Marvel';
      if (hostnameMatches(host, 'dc.com')) return 'View on DC';
    } catch {
      // fall back to provider-aware labels below
    }
    if (providerName.includes('cwa_opds') || providerName.includes('calibre')) return 'View on Calibre';
    if (providerName.includes('kavita')) return 'Open in Kavita';
    if (providerName.includes('metron')) return 'View on Metron';
    if (providerName.includes('comicvine')) return 'View on Comic Vine';
    return 'Open source';
  };
  const bookSourceLinks = (() => {
    const seen = new Set();
    const candidates = [
      kavitaLaunchUrl ? [kavitaLaunchLabel, kavitaLaunchUrl] : null,
      calibreExternalUrl ? ['Read in Calibre', calibreExternalUrl] : null,
      providerExternalUrl ? [inferBookSourceLabel(providerExternalUrl), providerExternalUrl] : null,
      calibreDownloadUrl ? [inferDownloadLabel(calibreDownloadUrl, 'Download from Calibre'), calibreDownloadUrl] : null,
      providerDownloadUrl ? [inferDownloadLabel(providerDownloadUrl), providerDownloadUrl] : null,
      item.tmdb_url ? [inferBookSourceLabel(item.tmdb_url), item.tmdb_url] : null,
      item.trailer_url ? ['Watch trailer', item.trailer_url] : null
    ].filter(Boolean);
    return candidates.filter((entry) => {
      const href = String(entry[1] || '').trim();
      if (!href || seen.has(href)) return false;
      seen.add(href);
      return true;
    });
  })();
  const comicSourceLinks = (() => {
    const seen = new Set();
    const candidates = [
      kavitaLaunchUrl ? [kavitaLaunchLabel, kavitaLaunchUrl] : null,
      providerExternalUrl ? [inferComicSourceLabel(providerExternalUrl), providerExternalUrl] : null,
      calibreDownloadUrl ? [inferDownloadLabel(calibreDownloadUrl, 'Download from Calibre'), calibreDownloadUrl] : null,
      providerDownloadUrl ? [inferDownloadLabel(providerDownloadUrl, 'Download from Calibre'), providerDownloadUrl] : null,
      item.tmdb_url ? [inferComicSourceLabel(item.tmdb_url), item.tmdb_url] : null,
      item.trailer_url ? ['Watch trailer', item.trailer_url] : null
    ].filter(Boolean);
    return candidates.filter((entry) => {
      const href = String(entry[1] || '').trim();
      if (!href || seen.has(href)) return false;
      seen.add(href);
      return true;
    });
  })();
  const isKavitaLinked =
    String(typeDetails.provider_name || '')
      .trim()
      .toLowerCase() === 'kavita' || Boolean(typeDetails.kavita_series_id || typeDetails.kavita_chapter_id);
  const isPlexLinked =
    Boolean(item?.plex_linked) ||
    String(item?.import_source || '')
      .trim()
      .toLowerCase()
      .includes('plex') ||
    String(typeDetails.provider_name || '')
      .trim()
      .toLowerCase()
      .includes('plex');
  const plexWritebackPolicy =
    canWritePlex && typeof canWritePlex === 'object'
      ? {
          ratingEnabled: Boolean(canWritePlex.ratingEnabled),
          watchStateEnabled: Boolean(canWritePlex.watchStateEnabled)
        }
      : {
          ratingEnabled: Boolean(canWritePlex),
          watchStateEnabled: Boolean(canWritePlex)
        };
  const canWritePlexRating = isPlexLinked && plexWritebackPolicy.ratingEnabled;
  const canWritePlexWatchState = isPlexLinked && plexWritebackPolicy.watchStateEnabled;
  const showPlexWritebackControls = canWritePlexRating || canWritePlexWatchState;
  const isKavitaChapterBacked =
    String(typeDetails.provider_item_id || '')
      .trim()
      .toLowerCase()
      .startsWith('kavita:chapter:') ||
    String(typeDetails.kavita_chapter_provider_item_id || '')
      .trim()
      .toLowerCase()
      .startsWith('kavita:chapter:') ||
    String(typeDetails.kavita_chapter_fanout || '')
      .trim()
      .toLowerCase() === 'true';
  const formatValuation = (value) => {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    try {
      return new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency:
          String(item.valuation_currency || 'USD')
            .trim()
            .toUpperCase() || 'USD',
        maximumFractionDigits: 2
      }).format(numeric);
    } catch (_) {
      return `${
        String(item.valuation_currency || 'USD')
          .trim()
          .toUpperCase() || 'USD'
      } ${numeric.toFixed(2)}`;
    }
  };
  const valuationSummaryRows = [
    ['Low', formatValuation(item.estimated_value_low)],
    ['Mid', formatValuation(item.estimated_value_mid)],
    ['High', formatValuation(item.estimated_value_high)]
  ].filter(([, value]) => value);
  const valuationMetaRows = [
    ['Valuation source', item.valuation_source],
    ['Valuation updated', item.valuation_last_updated ? new Date(item.valuation_last_updated).toLocaleString() : null]
  ].filter(([, value]) => value);
  const hasValuationData = valuationSummaryRows.length > 0 || valuationMetaRows.length > 0;
  const formatMergeTimestamp = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    return parsed.toLocaleString();
  };
  const formatMergeSourceLabel = (record = {}) => {
    if (record?.source_label) return record.source_label;
    const parts = [record?.source_label, record?.import_source, record?.provider_name].filter(Boolean);
    return parts.length > 0 ? parts.join(' · ') : 'Library record';
  };
  const formatMergeValue = (value) => {
    if (value === null || value === undefined || String(value).trim() === '') return '—';
    return String(value);
  };
  const formatMergeTechnicalLabel = (value) => {
    const normalized = String(value || '').trim();
    if (!normalized) return null;
    if (normalized === 'duplicate_attach') return 'Duplicate attach';
    return normalized.replace(/_/g, ' ');
  };
  const mergeEntries = Array.isArray(mergeDetails?.entries) ? mergeDetails.entries : [];
  const mergeSummary = mergeDetails?.summary || null;
  const mergeDisclosureItems = mergeEntries.map((entry, index) => ({
    id: String(entry.duplicate_id || entry.applied_at || index),
    entry
  }));
  const activeLoan = loanHistory.find((entry) => !entry?.returned_at) || null;
  const showLoanFocusedView = Boolean(activeLoan) && !showLoanItemDetails;
  const metadataTraits = Array.isArray(item?.collectible_traits) ? item.collectible_traits : [];
  const loanMetadata = buildLoanMetadata({ loan: activeLoan, loading: loanLoading, formatDate });
  const drawerMetadataRecords = showLoanFocusedView
    ? []
    : buildObjectDrawerMetadataRecords({
        traits: metadataTraits,
        ownerType: 'media',
        mediaType: item?.media_type,
        includeEdition: true
      });
  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const handleDrawerMetadataSaved = useCallback(() => onValuationUpdated?.(item?.id), [item?.id, onValuationUpdated]);
  const drawerMetadataNodes = buildObjectDrawerMetadataEditorNodes({
    apiCall,
    ownerType: 'media',
    ownerId: item?.id,
    mediaType: item?.media_type,
    traits: item?.collectible_traits,
    onSaved: handleDrawerMetadataSaved,
    onToast,
    includeEdition: true
  });
  const drawerMetadataItems = buildDrawerMetadataRenderItems(drawerMetadataRecords, drawerMetadataNodes);

  // eslint-disable-next-line react-hooks/preserve-manual-memoization
  const refreshLoans = useCallback(async () => {
    if (!item?.id) return null;
    setLoanLoading(true);
    try {
      const payload = await apiCall('get', `/media/${item.id}/loans`);
      const nextHistory = Array.isArray(payload?.history) ? payload.history : [];
      setLoanHistory(nextHistory);
      return payload;
    } catch (_error) {
      setLoanHistory([]);
      return null;
    } finally {
      setLoanLoading(false);
    }
  }, [apiCall, item?.id]);

  const submitLoan = async (event) => {
    event.preventDefault();
    if (!item?.id || loanSaving) return;
    setLoanSaving(true);
    try {
      await apiCall('post', `/media/${item.id}/loans`, loanForm);
      await refreshLoans();
      setLoanForm(buildLoanFormState(item));
      setLoanFormOpen(false);
      onToast?.('Loan recorded');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to record loan', 'error');
    } finally {
      setLoanSaving(false);
    }
  };

  const markLoanReturned = async (loanId) => {
    if (!loanId || loanSaving) return;
    setLoanSaving(true);
    try {
      await apiCall('patch', `/media/loans/${loanId}/return`, {
        returned_at: new Date().toISOString().slice(0, 10)
      });
      await refreshLoans();
      onToast?.('Loan marked returned');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to mark loan returned', 'error');
    } finally {
      setLoanSaving(false);
    }
  };

  const sendLoanReminder = async (loanId) => {
    if (!loanId || loanReminderSending) return;
    setLoanReminderSending(true);
    try {
      await apiCall('post', `/media/loans/${loanId}/reminder`, {});
      await refreshLoans();
      onToast?.('Reminder sent');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to send reminder', 'error');
    } finally {
      setLoanReminderSending(false);
    }
  };

  const refreshValuation = async () => {
    if (!item?.id || valuationRefreshing) return;
    setValuationRefreshing(true);
    try {
      const payload = await apiCall('post', `/media/${item.id}/valuation-refresh`, {});
      if (payload?.queued && payload?.job_id) {
        const startedAt = Date.now();
        let finalJob = null;
        while (Date.now() - startedAt < 30000) {
          const job = await apiCall('get', `/media/sync-jobs/${payload.job_id}`);
          const status = String(job?.status || '').toLowerCase();
          if (status === 'succeeded') {
            finalJob = job;
            break;
          }
          if (status === 'failed') {
            throw new Error(job?.error || 'Valuation refresh failed');
          }
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
        if (!finalJob) {
          throw new Error('Timed out waiting for valuation refresh');
        }
      }
      await onValuationUpdated?.(item.id);
      onToast?.('Valuation refreshed');
    } catch (error) {
      onToast?.(error?.response?.data?.error || error?.message || 'Valuation refresh failed', 'error');
    } finally {
      setValuationRefreshing(false);
    }
  };

  const writePlexRating = async () => {
    if (!item?.id || plexWritebackLoading) return;
    setPlexWritebackLoading('rating');
    try {
      const numericRating = Number(item.user_rating);
      const payload = { mediaId: item.id };
      if (Number.isFinite(numericRating)) payload.rating = numericRating;
      await apiCall('post', '/media/write-plex-rating', payload);
      await onValuationUpdated?.(item.id);
      onToast?.('Plex rating updated');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to update Plex rating', 'error');
    } finally {
      setPlexWritebackLoading('');
    }
  };

  const writePlexWatchState = async (action, options = {}) => {
    if (!item?.id || plexWritebackLoading) return;
    const seasonNumber = Number(options.seasonNumber);
    const loadingKey = Number.isInteger(seasonNumber) && seasonNumber > 0 ? `${action}:season:${seasonNumber}` : action;
    setPlexWritebackLoading(loadingKey);
    try {
      const payload = {
        mediaId: item.id,
        action
      };
      if (Number.isInteger(seasonNumber) && seasonNumber > 0) payload.seasonNumber = seasonNumber;
      const response = await apiCall('post', '/media/write-plex-watch-state', payload);
      await onValuationUpdated?.(item.id);
      const episodeCount = Number(response?.episodeWriteback?.episodeCount || 0);
      const seasonLabel = Number.isInteger(seasonNumber) && seasonNumber > 0 ? ` season ${seasonNumber}` : '';
      onToast?.(
        episodeCount > 0
          ? `${episodeCount} Plex episode${episodeCount === 1 ? '' : 's'} updated for${seasonLabel || ' this series'}`
          : action === 'scrobble'
            ? 'Marked watched in Plex'
            : 'Marked unwatched in Plex'
      );
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to update Plex watched state', 'error');
    } finally {
      setPlexWritebackLoading('');
    }
  };

  const loadKavitaWritebackPreview = async () => {
    if (!item?.id || kavitaPreviewLoading) return;
    setKavitaPreviewLoading(true);
    try {
      const payload = await apiCall('post', `/media/${item.id}/kavita-writeback-preview`, { target: 'auto' });
      const preview = payload?.preview || null;
      setKavitaPreview(preview);
      setKavitaSelectedFields(Array.isArray(preview?.changedFields) ? preview.changedFields : []);
      onToast?.('Kavita preview loaded');
    } catch (error) {
      setKavitaPreview(null);
      setKavitaSelectedFields([]);
      onToast?.(error?.response?.data?.error || 'Failed to preview Kavita metadata', 'error');
    } finally {
      setKavitaPreviewLoading(false);
    }
  };

  const applyKavitaWriteback = async () => {
    if (!item?.id || kavitaApplyLoading) return;
    const changedFieldSet = new Set(Array.isArray(kavitaPreview?.changedFields) ? kavitaPreview.changedFields : []);
    const selectedFields = kavitaSelectedFields.filter((field) => changedFieldSet.has(field));
    if (selectedFields.length === 0) {
      onToast?.('Select at least one changed Kavita field to apply', 'error');
      return;
    }
    setKavitaApplyLoading(true);
    try {
      const payload = await apiCall('post', `/media/${item.id}/kavita-writeback-apply`, {
        target: kavitaPreview?.target || 'auto',
        selectedFields,
        confirm: true
      });
      const preview = payload?.preview || null;
      setKavitaPreview(preview);
      setKavitaSelectedFields(Array.isArray(preview?.changedFields) ? preview.changedFields : []);
      onToast?.(`Applied ${selectedFields.length} Kavita metadata field${selectedFields.length === 1 ? '' : 's'}`);
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to apply Kavita metadata', 'error');
    } finally {
      setKavitaApplyLoading(false);
    }
  };

  const formatKavitaPreviewValue = (value) => {
    if (value === null || value === undefined || value === '') return '—';
    if (Array.isArray(value)) return value.length ? value.map((entry) => String(entry)).join(', ') : '—';
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
  };

  const toggleKavitaSelectedField = (field) => {
    setKavitaSelectedFields((prev) => (prev.includes(field) ? prev.filter((entry) => entry !== field) : [...prev, field]));
  };

  const loadKavitaProgress = async () => {
    if (!item?.id || kavitaProgressLoading) return;
    setKavitaProgressLoading(true);
    try {
      const payload = await apiCall('get', `/media/${item.id}/kavita-progress`);
      setKavitaProgress(payload?.progress || null);
      onToast?.('Kavita progress loaded');
    } catch (error) {
      setKavitaProgress(null);
      onToast?.(error?.response?.data?.error || 'Failed to read Kavita progress', 'error');
    } finally {
      setKavitaProgressLoading(false);
    }
  };

  const loadKavitaReaderInfo = async () => {
    if (!item?.id || kavitaReaderLoading) return;
    setKavitaReaderLoading(true);
    setKavitaReaderError('');
    try {
      const payload = await apiCall('get', `/media/${item.id}/kavita-reader-info?includeDimensions=true`);
      const reader = payload?.reader || null;
      setKavitaReaderInfo(reader);
      const progressPage = Number(kavitaProgress?.pageNum);
      if (Number.isInteger(progressPage) && progressPage >= 0) {
        setKavitaReaderPage(progressPage);
      }
      onToast?.('Kavita reader page loaded');
    } catch (error) {
      setKavitaReaderInfo(null);
      const message = error?.response?.data?.error || 'Failed to load Kavita reader page';
      setKavitaReaderError(message);
      onToast?.(message, 'error');
    } finally {
      setKavitaReaderLoading(false);
    }
  };

  const saveKavitaProgress = async () => {
    if (!item?.id || kavitaProgressSaving) return;
    setKavitaProgressSaving(true);
    try {
      const payload = await apiCall('post', `/media/${item.id}/kavita-progress`, {
        pageNum: kavitaReaderPage,
        bookScrollId: kavitaProgress?.bookScrollId || null,
        confirm: true
      });
      setKavitaProgress(payload?.progress || null);
      onToast?.('Kavita progress saved');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to save Kavita progress', 'error');
    } finally {
      setKavitaProgressSaving(false);
    }
  };

  const markKavitaChapterRead = async () => {
    if (!item?.id || kavitaMarkReadSaving) return;
    setKavitaMarkReadSaving(true);
    try {
      await apiCall('post', `/media/${item.id}/kavita-read-state`, {
        generateReadingSession: false,
        confirm: true
      });
      onToast?.('Kavita chapter marked read');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to mark Kavita chapter read', 'error');
    } finally {
      setKavitaMarkReadSaving(false);
    }
  };

  const resetKavitaProgress = async () => {
    if (!item?.id || kavitaProgressResetting) return;
    setKavitaProgressResetting(true);
    try {
      const payload = await apiCall('post', `/media/${item.id}/kavita-reset-progress`, {
        confirm: true
      });
      setKavitaProgress(payload?.progress || null);
      setKavitaReaderPage(0);
      onToast?.('Kavita progress reset');
    } catch (error) {
      onToast?.(error?.response?.data?.error || 'Failed to reset Kavita progress', 'error');
    } finally {
      setKavitaProgressResetting(false);
    }
  };

  const formatKavitaProgressTimestamp = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) return raw;
    return parsed.toLocaleString();
  };

  const kavitaProgressRows = kavitaProgress
    ? [
        ['Page', kavitaProgress.pageNum],
        ['Chapter', kavitaProgress.chapterId],
        ['Series', kavitaProgress.seriesId],
        ['Volume', kavitaProgress.volumeId],
        ['Scroll', kavitaProgress.bookScrollId],
        ['Updated', formatKavitaProgressTimestamp(kavitaProgress.lastModifiedUtc)]
      ].filter(([, value]) => value !== null && value !== undefined && String(value).trim() !== '')
    : [];
  const kavitaReaderTotalPages = Number(kavitaReaderInfo?.pages || 0);
  const kavitaReaderPageUrl =
    item?.id && kavitaReaderInfo ? `/api/media/${item.id}/kavita-reader-page?page=${encodeURIComponent(String(kavitaReaderPage))}` : '';
  const kavitaReaderDisplayPage = kavitaReaderPage + 1;
  const kavitaProgressPageNumber = Number(kavitaProgress?.pageNum);
  const kavitaProgressDisplayPage =
    Number.isInteger(kavitaProgressPageNumber) && kavitaProgressPageNumber >= 0 ? kavitaProgressPageNumber + 1 : null;
  const kavitaReaderTotalLabel = kavitaReaderTotalPages > 0 ? String(kavitaReaderTotalPages) : '—';
  const setBoundedKavitaReaderPage = (nextPage) => {
    const numeric = Number(nextPage);
    if (!Number.isInteger(numeric)) return;
    const maxPage = kavitaReaderTotalPages > 0 ? Math.max(0, kavitaReaderTotalPages - 1) : numeric;
    setKavitaReaderPage(Math.max(0, Math.min(maxPage, numeric)));
  };
  const setKavitaReaderDisplayPage = (nextPage) => {
    const numeric = Number(nextPage);
    if (!Number.isInteger(numeric)) return;
    setBoundedKavitaReaderPage(numeric - 1);
  };

  useEffect(() => {
    if (!kavitaReaderPageUrl) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setKavitaReaderImageStatus('idle');
      return;
    }
    setKavitaReaderImageStatus('loading');
  }, [kavitaReaderPageUrl]);

  const markSeasonWatched = async (seasonNumber) => {
    if (!item?.id || !Number.isInteger(Number(seasonNumber))) return;
    const key = Number(seasonNumber);
    setSeasonSaving((prev) => ({ ...prev, [key]: true }));
    try {
      const payload = {
        watch_state: 'completed',
        last_watched_at: new Date().toISOString()
      };
      const result = await apiCall('patch', `/media/${item.id}/tv-seasons/${key}`, payload);
      const updated = result?.season;
      if (updated) {
        setVariants((prev) =>
          prev.map((row) => (Number(row.season_number) === key ? { ...row, ...updated, edition: `Season ${updated.season_number}` } : row))
        );
        setSeasonDrafts((prev) => ({
          ...prev,
          [key]: {
            ...(prev[key] || {}),
            watch_state: 'completed'
          }
        }));
      }
    } catch {
      // no-op toast surface here; Activity log captures errors
    } finally {
      setSeasonSaving((prev) => ({ ...prev, [key]: false }));
    }
  };

  const loadSeasonDetail = useCallback(
    async (seasonNumber, { force = false } = {}) => {
      if (!item?.id || !Number.isInteger(Number(seasonNumber))) return;
      const key = Number(seasonNumber);
      setOpenSeason(key);
      if (seasonDetails[key] && !force) return;
      setSeasonDetailLoading((prev) => ({ ...prev, [key]: true }));
      try {
        const payload = await apiCall('get', `/media/${item.id}/tv-seasons/${key}`);
        if (payload?.season) {
          setVariants((prev) =>
            prev.map((row) =>
              Number(row.season_number) === key ? { ...row, ...payload.season, edition: `Season ${payload.season.season_number}` } : row
            )
          );
        }
        setSeasonDetails((prev) => ({ ...prev, [key]: payload || null }));
      } catch {
        setSeasonDetails((prev) => ({ ...prev, [key]: null }));
      } finally {
        setSeasonDetailLoading((prev) => ({ ...prev, [key]: false }));
      }
    },
    [apiCall, item.id, seasonDetails]
  );

  useEffect(() => {
    if (!item?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setVariants([]);
      setReviewedEditions([]);
      setCollectionUserState(null);
      setVariantLoading(false);
      setMergeDetails(null);
      setMergeDetailsLoading(false);
      setOpenMergeEntryId(null);
      setSeasonDrafts({});
      setSeasonSaving({});
      setOpenSeason(null);
      setSeasonDetailLoading({});
      setSeasonDetails({});
      setLoanHistory([]);
      setLoanLoading(false);
      setLoanSaving(false);
      setLoanReminderSending(false);
      setShowLoanItemDetails(false);
      setLoanFormOpen(false);
      setLoanForm(buildLoanFormState({}));
      return;
    }
    let active = true;
    setVariantLoading(true);
    apiCall('get', `/media/${item.id}/variants`)
      .then((rows) => {
        if (!active) return;
        const nextRows = Array.isArray(rows) ? rows : [];
        setVariants(nextRows);
        if (item.media_type === 'tv_series') {
          const nextDrafts = {};
          nextRows.forEach((row) => {
            const seasonNum = Number(row.season_number);
            if (!Number.isInteger(seasonNum) || seasonNum <= 0) return;
            nextDrafts[seasonNum] = {
              watch_state: row.watch_state || 'unwatched',
              is_complete: Boolean(row.is_complete),
              watchlist: Boolean(row.watchlist)
            };
          });
          setSeasonDrafts(nextDrafts);
          const firstSeason = nextRows
            .map((row) => Number(row.season_number))
            .find((seasonNum) => Number.isInteger(seasonNum) && seasonNum > 0);
          setOpenSeason((prev) => (Number.isInteger(prev) && nextDrafts[prev] ? prev : firstSeason || null));
        }
      })
      .catch(() => {
        if (active) setVariants([]);
      })
      .finally(() => {
        if (active) setVariantLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, item?.id, item?.media_type]);

  useEffect(() => {
    if (!item?.id || !['movie', 'book', 'comic_book'].includes(item.media_type)) return;
    let active = true;
    apiCall('get', `/media/${item.id}/editions`)
      .then((payload) => {
        if (active) {
          setReviewedEditions(Array.isArray(payload?.editions) ? payload.editions : []);
          setCollectionUserState(payload?.user_state || null);
        }
      })
      .catch(() => {
        if (active) {
          setReviewedEditions([]);
          setCollectionUserState(null);
        }
      });
    return () => {
      active = false;
    };
  }, [apiCall, item?.id, item?.media_type, editionRevision]);

  useEffect(() => {
    if (!item?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setMergeDetails(null);
      setMergeDetailsLoading(false);
      setOpenMergeEntryId(null);
      return;
    }
    let active = true;
    setMergeDetailsLoading(true);
    apiCall('get', `/media/${item.id}/merge-details`)
      .then((payload) => {
        if (!active) return;
        setMergeDetails(payload || null);
      })
      .catch(() => {
        if (!active) return;
        setMergeDetails(null);
      })
      .finally(() => {
        if (active) setMergeDetailsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, item?.id]);

  useEffect(() => {
    if (!item?.id) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setProviderObservations([]);
      setProviderObservationTotal(0);
      setProviderObservationsLoading(false);
      return;
    }
    let active = true;
    setProviderObservationsLoading(true);
    apiCall('get', `/media/${item.id}/provider-observations?${providerHistoryQuery}`)
      .then((payload) => {
        if (!active) return;
        setProviderObservations(Array.isArray(payload?.observations) ? payload.observations : []);
        setProviderObservationTotal(Number(payload?.pagination?.total || 0));
      })
      .catch(() => {
        if (!active) return;
        setProviderObservations([]);
        setProviderObservationTotal(0);
      })
      .finally(() => {
        if (active) setProviderObservationsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiCall, item?.id, providerHistoryQuery]);

  useEffect(() => {
    if (!observationId || providerObservationsLoading || !focusedObservationRef.current) return;
    focusedObservationRef.current.focus({ preventScroll: true });
    focusedObservationRef.current.scrollIntoView({ block: 'start' });
  }, [observationId, providerObservationsLoading]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoanForm(buildLoanFormState(item));
    setShowLoanItemDetails(false);
    setLoanFormOpen(false);
  }, [item, item?.id]);

  useEffect(() => {
    if (!item?.id) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refreshLoans();
  }, [item?.id, refreshLoans]);

  useEffect(() => {
    if (item?.media_type !== 'tv_series' || !Number.isInteger(openSeason) || seasonDetails[openSeason] || seasonDetailLoading[openSeason])
      return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadSeasonDetail(openSeason);
  }, [item?.media_type, loadSeasonDetail, openSeason, seasonDetails, seasonDetailLoading]);

  const tvSeasonVariants = variants
    .filter((v) => Boolean(v.edition))
    .sort((a, b) => Number(a.season_number || 0) - Number(b.season_number || 0));
  const activeSeasonVariant =
    item?.media_type === 'tv_series'
      ? tvSeasonVariants.find((row) => Number(row.season_number) === openSeason) || tvSeasonVariants[0] || null
      : null;

  if (!item) return null;

  return (
    <DetailDrawerShell onClose={onClose} panelClassName={isBook ? 'max-w-2xl' : 'max-w-xl'} testId="media-detail-drawer">
      <DrawerBackdrop
        imagePath={item.backdrop_path || item.poster_path}
        className="h-48 border-b border-edge/60 bg-panel"
        imageClassName="w-full h-full object-cover"
        renderWhenEmpty
        testId="media-detail-backdrop"
      />

      <div className="flex items-start gap-4 px-4 pt-4 pb-3 shrink-0 sm:px-6 sm:pt-6 sm:pb-4">
        <div className="w-20 shrink-0 -mt-16 relative z-10 shadow-card">
          <div className="poster rounded-md">
            {posterUrl(item.poster_path) ? (
              <img src={posterUrl(item.poster_path)} alt={item.title} className="absolute inset-0 w-full h-full object-cover" />
            ) : (
              <div className="absolute inset-0 flex items-center justify-center text-ghost">
                <Icons.Film />
              </div>
            )}
          </div>
        </div>
        <div className="flex-1 min-w-0 mt-1">
          <div className="flex items-baseline gap-2">
            <h2 className={titleClassName}>{item.title}</h2>
            {!isComic ? <p className="text-sm text-ghost">#{item.id}</p> : null}
          </div>
          <p className="text-sm text-dim mt-1">{[item.year, item.director, item.cast].filter(Boolean).join(' · ')}</p>
          <div className="flex flex-wrap gap-2 mt-2">
            {getOwnedFormatSummary(item).map((formatLabel) => (
              <span key={formatLabel} className="badge badge-gold">
                {formatLabel}
              </span>
            ))}
            {item.media_type && <span className="badge badge-dim">{mediaTypeLabel(item.media_type)}</span>}
            {collectionUserState?.watch_state === 'watched' ? <span className="badge badge-dim">Watched</span> : null}
            {item.genre
              ?.split(',')
              .slice(0, 2)
              .map((g) => (
                <span key={g} className="badge badge-dim">
                  {g.trim()}
                </span>
              ))}
          </div>
          {activeLoan ? (
            <p className={cx('mt-3 text-sm', activeLoan.is_overdue ? 'text-err' : 'text-gold')}>
              {activeLoan.is_overdue ? 'Loaned out · overdue' : 'Loaned out'}
              {' · '}
              {activeLoan.borrower_name || 'Borrower'}
              {' · Due '}
              {formatDate(activeLoan.due_at)}
            </p>
          ) : null}
        </div>
        <button onClick={onClose} className="btn-icon btn-sm shrink-0">
          <Icons.X />
        </button>
      </div>

      <div className="divider" />

      <div className="flex-1 overflow-y-auto scroll-area p-6 space-y-6">
        {(attentionRecord?.proposals.length > 0 || attentionRecord?.findings.length > 0) && (
          <section aria-label="Record review" className="space-y-2 border-b border-edge px-5 py-3">
            <h3 className="text-sm font-semibold text-ink">Needs review</h3>
            <ul className="space-y-1 text-sm">
              {attentionRecord.findings.map((finding) => {
                const label = {
                  'missing-covers': 'Missing cover',
                  'missing-identifiers': 'Missing identifiers',
                  'sparse-metadata': 'Sparse metadata'
                }[finding];
                return (
                  <li key={finding}>
                    {canReviewRecord ? (
                      <a className="text-accent hover:underline" href={`/dashboard?section=review&finding=${finding}&record=${item.id}`}>
                        {label}
                      </a>
                    ) : (
                      <span className="text-dim">{label}</span>
                    )}
                  </li>
                );
              })}
              {attentionRecord.proposals.map((proposal) => (
                <li key={proposal.id}>
                  <button
                    type="button"
                    className="text-accent hover:underline"
                    onClick={() => setObservationFocus({ observationId: proposal.observationId, fieldLabel: proposal.fieldLabel })}
                  >
                    Review proposed {proposal.fieldLabel}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {!showLoanFocusedView ? <CollectibleTraitReadback traits={item.collectible_traits} /> : null}
        {!showLoanFocusedView ? <DrawerMetadataList items={drawerMetadataItems} /> : null}
        {!showLoanFocusedView && item.overview ? (
          <DrawerOverview
            text={item.overview}
            collapsedLines={4}
            className={cx(isBook || isComic ? 'max-w-3xl' : '')}
            textClassName={isBook ? 'leading-7' : ''}
          />
        ) : null}

        <DrawerMetadataEntry
          metadata={loanMetadata}
          actionLabel={loanFormOpen ? 'Cancel' : 'Loan out'}
          onAction={!activeLoan ? () => setLoanFormOpen((value) => !value) : undefined}
          actionDisabled={loanSaving}
          actions={
            activeLoan ? (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button type="button" className="btn-ghost btn-sm" onClick={() => setShowLoanItemDetails((value) => !value)}>
                  {showLoanItemDetails ? 'Hide' : 'Details'}
                </button>
                {activeLoan.reminder_eligible ? (
                  <button
                    type="button"
                    className="btn-secondary btn-sm"
                    onClick={() => sendLoanReminder(activeLoan.id)}
                    disabled={loanReminderSending}
                  >
                    <Icons.Mail />
                    {loanReminderSending ? 'Sending…' : 'Send Reminder'}
                  </button>
                ) : (
                  <div className="inline-flex h-9 items-center gap-2 px-1 text-sm text-dim">
                    <Icons.Mail />
                    <span>
                      {!activeLoan.borrower_email
                        ? 'Add email to send reminder'
                        : activeLoan.reminder_sent_today
                          ? 'Reminder sent today'
                          : loanReminderLabel(activeLoan)}
                    </span>
                  </div>
                )}
                <button
                  type="button"
                  className="btn-primary btn-sm"
                  onClick={() => markLoanReturned(activeLoan.id)}
                  disabled={loanSaving || loanLoading}
                >
                  <Icons.Check />
                  {loanSaving ? 'Returning…' : 'Mark Returned'}
                </button>
              </div>
            ) : null
          }
        >
          {loanLoading ? (
            <div className="flex items-center gap-2 text-sm text-ghost">
              <Spinner size={16} />
              Loading loans…
            </div>
          ) : null}

          {activeLoan ? (
            <div className={cx('border-t pt-3', activeLoan.is_overdue ? 'border-err/30' : 'border-edge/70')}>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cx(
                        'badge',
                        activeLoan.is_overdue ? 'border border-err/25 bg-err/10 text-err' : 'border border-edge/70 bg-abyss text-dim'
                      )}
                    >
                      {activeLoan.is_overdue ? 'Overdue' : 'Active'}
                    </span>
                    <p className="text-sm font-medium text-ink">{activeLoan.borrower_name || 'Borrower'}</p>
                  </div>
                  {activeLoan.borrower_email ? <p className="mt-1 text-sm text-dim">{activeLoan.borrower_email}</p> : null}
                </div>
                <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
                  <div>
                    <dt className="text-xs font-medium text-ghost">Loaned</dt>
                    <dd className="mt-1 text-ink">{formatDate(activeLoan.loaned_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-ghost">Due Back</dt>
                    <dd className="mt-1 text-ink">{formatDate(activeLoan.due_at)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-ghost">Format</dt>
                    <dd className="mt-1 text-ink">{activeLoan.loan_format || '—'}</dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-ghost">Reminder</dt>
                    <dd className="mt-1 text-ink">{loanReminderLabel(activeLoan)}</dd>
                    {activeLoan.reminder_last_sent_at ? (
                      <p className="mt-1 text-xs text-dim">Last sent {formatReminderTimestamp(activeLoan.reminder_last_sent_at)}</p>
                    ) : null}
                  </div>
                </dl>
              </div>
              {activeLoan.notes ? <p className="mt-3 text-sm text-dim">{activeLoan.notes}</p> : null}
              {!activeLoan.borrower_email ? <p className="mt-3 text-sm text-dim">Add borrower email to send reminders.</p> : null}
              <ReminderHistorySummary events={activeLoan.reminder_events} />
            </div>
          ) : null}

          {loanFormOpen ? (
            <form className="space-y-3" onSubmit={submitLoan}>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Borrower</span>
                  <input
                    className="input w-full"
                    value={loanForm.borrower_name}
                    onChange={(event) => setLoanForm((current) => ({ ...current, borrower_name: event.target.value }))}
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Borrower Email</span>
                  <input
                    className="input w-full"
                    type="email"
                    value={loanForm.borrower_email}
                    onChange={(event) => setLoanForm((current) => ({ ...current, borrower_email: event.target.value }))}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Loaned On</span>
                  <input
                    className="input w-full"
                    type="date"
                    value={loanForm.loaned_at}
                    onChange={(event) =>
                      setLoanForm((current) => ({
                        ...current,
                        loaned_at: event.target.value,
                        due_at:
                          current.due_at && current.due_at >= event.target.value ? current.due_at : addDaysToIsoDate(event.target.value, 14)
                      }))
                    }
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Due Back</span>
                  <input
                    className="input w-full"
                    type="date"
                    value={loanForm.due_at}
                    onChange={(event) => setLoanForm((current) => ({ ...current, due_at: event.target.value }))}
                    required
                  />
                </label>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,220px),1fr]">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Loan Format</span>
                  <input
                    className="input w-full"
                    value={loanForm.loan_format}
                    onChange={(event) => setLoanForm((current) => ({ ...current, loan_format: event.target.value }))}
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-ghost">Notes</span>
                  <input
                    className="input w-full"
                    value={loanForm.notes}
                    onChange={(event) => setLoanForm((current) => ({ ...current, notes: event.target.value }))}
                  />
                </label>
              </div>
              <div className="flex items-center justify-end gap-2">
                <button type="button" className="btn-ghost btn-sm" onClick={() => setLoanFormOpen(false)} disabled={loanSaving}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary btn-sm" disabled={loanSaving}>
                  {loanSaving ? 'Saving…' : 'Save Loan'}
                </button>
              </div>
            </form>
          ) : null}

          {!loanLoading && loanHistory.length > 0 ? (
            <div className="pt-1">
              <p className="text-sm text-dim">History</p>
              <div className="mt-3 space-y-0">
                {loanHistory.slice(0, 3).map((loan) => (
                  <div
                    key={loan.id}
                    className="flex items-start justify-between gap-3 border-t border-edge/70 py-3 first:border-t-0 first:pt-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-ink">{loan.borrower_name || 'Borrower'}</p>
                      <p className="mt-1 text-sm text-ghost">
                        {formatDate(loan.loaned_at)} to {loan.returned_at ? formatDate(loan.returned_at) : formatDate(loan.due_at)}
                      </p>
                      <ReminderHistorySummary events={loan.reminder_events} className="mt-2 pt-0" />
                    </div>
                    <span
                      className={cx(
                        'badge shrink-0',
                        loan.returned_at ? 'border border-edge/70 bg-abyss text-dim' : 'border border-gold/25 bg-gold/10 text-gold'
                      )}
                    >
                      {loan.returned_at ? 'Returned' : loan.is_overdue ? 'Overdue' : 'Out'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}
        </DrawerMetadataEntry>

        {!showLoanFocusedView ? (
          <>
            <div className="grid grid-cols-2 gap-4 text-sm">
              {[
                ['Runtime', item.runtime ? `${item.runtime} min` : null],
                ['Rating', item.rating ? `${item.rating} / 10` : null],
                ['Release', item.release_date ? String(item.release_date).slice(0, 10) : null],
                ['UPC', item.upc],
                ['Cast', item.cast],
                ['Signed by', item.signed_by],
                ['Signed as', item.signed_role],
                ['Signed on', item.signed_on ? String(item.signed_on).slice(0, 10) : null],
                ['Signed at', item.signed_at],
                ['Location', item.location]
              ]
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k}>
                    <p className="label">{k}</p>
                    <p className="text-ink">{v}</p>
                  </div>
                ))}
            </div>

            {hasValuationData && (
              <div>
                <div className="mb-2 flex items-center gap-3">
                  <p className="label">Valuation</p>
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ghost transition-colors hover:bg-raised/70 hover:text-ink disabled:cursor-default disabled:opacity-50"
                    onClick={refreshValuation}
                    disabled={valuationRefreshing}
                    aria-label="Refresh valuation"
                    title="Refresh valuation"
                  >
                    {valuationRefreshing ? <Spinner size={14} /> : <Icons.Refresh />}
                  </button>
                </div>
                {valuationSummaryRows.length > 0 ? (
                  <div className="grid grid-cols-3 gap-4 border-b border-edge/60 pb-3">
                    {valuationSummaryRows.map(([label, value]) => (
                      <div key={label} className="min-w-0">
                        <p className="text-[11px] font-medium text-ghost">{label}</p>
                        <p className="mt-1 truncate text-sm font-medium text-ink">{value}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
                {valuationMetaRows.length > 0 ? (
                  <div className="mt-3 grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                    {valuationMetaRows.map(([label, value]) => (
                      <div key={label}>
                        <p className="label">{label}</p>
                        <p className="text-ink">{value}</p>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
            {!hasValuationData && (
              <div>
                <div className="mb-2 flex items-center gap-3">
                  <p className="label">Valuation</p>
                  <button
                    type="button"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ghost transition-colors hover:bg-raised/70 hover:text-ink disabled:cursor-default disabled:opacity-50"
                    onClick={refreshValuation}
                    disabled={valuationRefreshing}
                    aria-label="Refresh valuation"
                    title="Refresh valuation"
                  >
                    {valuationRefreshing ? <Spinner size={14} /> : <Icons.Refresh />}
                  </button>
                </div>
                <p className="text-sm text-ghost">No values yet.</p>
              </div>
            )}

            {item.signed_proof_path && (
              <div>
                <p className="label mb-2">Signing proof</p>
                <a
                  href={posterUrl(item.signed_proof_path)}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-2 text-sm text-dim transition-colors hover:text-ink"
                >
                  <Icons.Link />
                  Open proof image
                </a>
              </div>
            )}

            {Array.isArray(item.signatures) && item.signatures.length > 1 && (
              <div>
                <p className="label mb-2">All signatures</p>
                <div className="space-y-2">
                  {item.signatures.map((signature) => (
                    <div key={signature.id} className="border-t border-edge/70 pt-2 first:border-t-0 first:pt-0">
                      <div className="flex items-start justify-between gap-3">
                        <p className="text-sm text-dim">
                          {[signature.signer_name, signature.signer_role, signature.signed_on, signature.signed_at]
                            .filter(Boolean)
                            .join(' · ') || 'Signed copy'}
                        </p>
                        {signature.is_primary ? <span className="badge badge-dim shrink-0">Primary</span> : null}
                      </div>
                      {signature.notes ? <p className="mt-1 text-xs text-ghost">{signature.notes}</p> : null}
                      {Array.isArray(signature.proofs) && signature.proofs.length ? (
                        <div className="mt-1 flex flex-wrap gap-2">
                          {signature.proofs.map((proof, index) => (
                            <a
                              key={proof.id || `${signature.id}:proof:${index}`}
                              href={posterUrl(proof.proof_path)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-2 text-xs text-dim transition-colors hover:text-ink"
                            >
                              <Icons.Link />
                              {proof.label || proof.proof_type || (proof.is_primary ? 'Primary proof' : `Proof ${index + 1}`)}
                            </a>
                          ))}
                        </div>
                      ) : signature.proof_path ? (
                        <a
                          href={posterUrl(signature.proof_path)}
                          target="_blank"
                          rel="noreferrer"
                          className="mt-1 inline-flex items-center gap-2 text-xs text-dim transition-colors hover:text-ink"
                        >
                          <Icons.Link />
                          Open proof image
                        </a>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isBook && bookDetailRows.length > 0 && (
              <div>
                <p className="label mb-2">Book details</p>
                <div className="grid gap-x-8 gap-y-3 text-sm md:grid-cols-2">
                  {bookDetailRows.map(([label, value]) => (
                    <div key={label} className="border-b border-edge/60 pb-3 last:border-b-0">
                      <p className="text-[11px] font-medium text-ghost">{label}</p>
                      <p className="mt-1 text-sm text-ink">{String(value)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {isAudio && audioDetailRows.length > 0 && (
              <div>
                <p className="label mb-2">Album details</p>
                <div className="grid gap-x-8 gap-y-3 text-sm md:grid-cols-2">
                  {audioDetailRows.map(([label, value]) => (
                    <div key={label} className="border-b border-edge/60 pb-3 last:border-b-0">
                      <p className="text-[11px] font-medium text-ghost">{label}</p>
                      <p className="mt-1 text-sm text-ink">{String(value)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {seriesMemberships.length > 0 && (
              <div>
                <p className="label mb-2">Series memberships</p>
                <div className="space-y-2">
                  {seriesMemberships.map((membership, index) => (
                    <div
                      key={`${membership.provider_series_id || membership.name || 'series'}:${index}`}
                      className="rounded-lg border border-edge/70 bg-panel px-3 py-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="text-sm font-medium text-ink">{membership.name || 'Unnamed series'}</p>
                        <span className="badge badge-dim">{formatSeriesMembershipPosition(membership)}</span>
                      </div>
                      {formatSeriesMembershipProvenance(membership) ? (
                        <p className="mt-1 text-xs text-ghost">{formatSeriesMembershipProvenance(membership)}</p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(observationId || providerObservationsLoading || providerObservations.length > 0) && (
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <p className="label">Provider history</p>
                  {providerObservationTotal > 0 ? (
                    <span className="text-xs text-ghost">
                      Showing {providerObservations.length} of {providerObservationTotal}
                    </span>
                  ) : null}
                </div>
                {providerObservationsLoading ? (
                  <div className="flex items-center gap-2 text-sm text-ghost">
                    <Spinner size={14} /> Loading provider history…
                  </div>
                ) : observationId && providerObservations.length === 0 ? (
                  <p role="status" className="text-sm text-dim">
                    This provider observation is unavailable.
                  </p>
                ) : (
                  <div className="space-y-2">
                    {providerObservations.map((observation) => (
                      <div
                        key={observation.id}
                        ref={observation.id === observationId ? focusedObservationRef : null}
                        tabIndex={observation.id === observationId ? -1 : undefined}
                        role={observation.id === observationId ? 'region' : undefined}
                        aria-label={observation.id === observationId ? `Provider observation for ${focus.fieldLabel}` : undefined}
                        className="rounded-lg border border-edge/70 bg-panel px-3 py-3"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-2">
                          <div>
                            <p className="text-sm font-medium text-ink">
                              {observation.providerConnection?.displayName || observation.providerConnection?.providerType || 'Provider'}
                            </p>
                            <p className="mt-1 text-xs text-ghost">
                              {providerObservationSourceLabel(observation)} · {observation.identity?.kind || 'item'}
                              {observation.identity?.active === false ? ' · inactive identity' : ''}
                            </p>
                          </div>
                          <span className="badge badge-dim">
                            {observation.observedAt ? new Date(observation.observedAt).toLocaleString() : 'Observed'}
                          </span>
                        </div>
                        {providerObservationSummary(observation) ? (
                          <p className="mt-2 break-words text-xs text-dim">{providerObservationSummary(observation)}</p>
                        ) : null}
                        {observation.proposals?.length > 0 ? (
                          <div className="mt-3 border-t border-edge/60 pt-3">
                            <p className="text-xs font-medium text-ink">MCP proposals</p>
                            <ul className="mt-2 space-y-2">
                              {observation.proposals.map((proposal) => (
                                <li key={proposal.id} className="rounded-md border border-edge/60 px-2.5 py-2 text-xs">
                                  <p className="font-medium text-ink">{proposal.comparison.label}</p>
                                  <p className="mt-1 text-ghost">
                                    {proposal.submitterName || 'Former user'} ·{' '}
                                    {proposal.credentialKind === 'service_account' ? 'Service account' : 'Personal token'} ·{' '}
                                    {new Date(proposal.createdAt).toLocaleString()} · BookOrbit #{proposal.comparison.bookOrbitId}
                                  </p>
                                  <p className="mt-1 break-words text-dim">
                                    At submission: {providerObservationComparisonValue(proposal.comparison.currentValue)}
                                  </p>
                                  <p className="mt-1 break-words text-dim">
                                    Proposed: {providerObservationComparisonValue(proposal.comparison.proposedValue)}
                                  </p>
                                  <p className="mt-1 whitespace-pre-wrap break-words text-dim">{proposal.rationale}</p>
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {observation.sourceKind === 'bookorbit_native' && observation.facts?.editionGroup ? (
                          <div className="mt-3 border-t border-edge/60 pt-3" aria-label="BookOrbit editions">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-medium text-ink">BookOrbit editions</p>
                              <span className="badge badge-dim">Observed relationship</span>
                            </div>
                            <p className="mt-1 text-[11px] text-ghost">
                              Provider group #{observation.facts.editionGroup.providerGroupId} · provenance only
                            </p>
                            <div className="mt-2 divide-y divide-edge/60 border-y border-edge/60">
                              {[observation.facts.editionGroup.current, ...(observation.facts.editionGroup.members || [])]
                                .filter(Boolean)
                                .map((edition) => (
                                  <div key={edition.externalId} className="py-2.5 first:pt-2 last:pb-2">
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                      <div className="min-w-0">
                                        <p className="break-words text-xs font-medium text-ink">{edition.title || 'Untitled edition'}</p>
                                        <p className="mt-0.5 break-words text-[11px] text-ghost">
                                          {providerEditionLabel(edition)} · {edition.externalId}
                                        </p>
                                      </div>
                                      <div className="flex flex-wrap gap-1.5">
                                        {edition.externalId === observation.facts.editionGroup.currentExternalId ? (
                                          <span className="badge badge-dim">Current record</span>
                                        ) : null}
                                        {edition.externalId === observation.facts.editionGroup.leadExternalId ? (
                                          <span className="badge badge-ok">BookOrbit lead</span>
                                        ) : null}
                                      </div>
                                    </div>
                                    {Array.isArray(edition.formats) && edition.formats.length > 0 ? (
                                      <p className="mt-1 text-[11px] text-dim">{edition.formats.join(' · ')}</p>
                                    ) : null}
                                  </div>
                                ))}
                            </div>
                          </div>
                        ) : null}
                        {observation.providerConnection?.providerType === 'bookorbit' &&
                        ['bookorbit_native', 'bookorbit_opds'].includes(observation.sourceKind) ? (
                          <div className="mt-3 border-t border-edge/60 pt-3">
                            <button
                              type="button"
                              className="btn btn-secondary px-2.5 py-1.5 text-xs"
                              disabled={Boolean(providerRematchPreviewLoading[observation.id])}
                              onClick={() => previewProviderIdentityRematch(observation.id)}
                            >
                              {providerRematchPreviewLoading[observation.id] ? 'Checking candidates…' : 'Check identity match'}
                            </button>
                            {providerRematchPreviews[observation.id] ? (
                              <div className="mt-2 border-l-2 border-sky-500/60 pl-3" aria-label="Identity match preview">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-xs font-medium text-ink">Identity match preview</p>
                                  <span className="badge badge-dim">Read-only</span>
                                </div>
                                {providerRematchPreviews[observation.id].status === 'insufficient_evidence' ? (
                                  <p className="mt-2 text-xs text-ghost">
                                    This observation does not contain enough identity evidence to search safely.
                                  </p>
                                ) : providerRematchPreviews[observation.id].status === 'no_candidates' ? (
                                  <p className="mt-2 text-xs text-ghost">No same-library records matched this observation.</p>
                                ) : providerRematchPreviews[observation.id].status === 'unsupported_source' ? (
                                  <p className="mt-2 text-xs text-ghost">Identity matching is not available for this provider source.</p>
                                ) : (
                                  <>
                                    <p className="mt-1 text-[11px] text-ghost">
                                      {providerRematchPreviews[observation.id].eligibleCount} reviewable ·{' '}
                                      {providerRematchPreviews[observation.id].blockedCount} blocked
                                    </p>
                                    <div className="mt-2 divide-y divide-edge/60 border-y border-edge/60">
                                      {providerRematchPreviews[observation.id].candidates.map((candidate) => (
                                        <div key={candidate.media.publicId} className="py-2.5 first:pt-2 last:pb-2">
                                          <div className="flex flex-wrap items-start justify-between gap-2">
                                            <div className="min-w-0">
                                              <p className="break-words text-xs font-medium text-ink">{candidate.media.title}</p>
                                              <p className="mt-0.5 text-[11px] text-ghost">
                                                {String(candidate.media.mediaType || 'item').replace(/_/g, ' ')}
                                                {candidate.media.year ? ` · ${candidate.media.year}` : ''}
                                              </p>
                                            </div>
                                            <span className={`badge ${candidate.eligible ? 'badge-ok' : 'badge-dim'}`}>
                                              {candidate.confidence} confidence
                                            </span>
                                          </div>
                                          <div className="mt-2 flex flex-wrap gap-1.5">
                                            {candidate.evidence.map((entry) => (
                                              <span key={entry.code} className="badge badge-dim">
                                                {entry.label}
                                              </span>
                                            ))}
                                          </div>
                                          {candidate.blockers.length > 0 ? (
                                            <div className="mt-2 space-y-1">
                                              {candidate.blockers.map((blocker) => (
                                                <p key={blocker.code} className="text-[11px] text-amber-500">
                                                  {blocker.label}
                                                </p>
                                              ))}
                                            </div>
                                          ) : (
                                            <p className="mt-2 text-[11px] text-sky-500">Candidate for later review; nothing has moved.</p>
                                          )}
                                        </div>
                                      ))}
                                    </div>
                                  </>
                                )}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                        {Array.isArray(observation.applies) && observation.applies.length > 0 ? (
                          <div className="mt-3 border-t border-edge/60 pt-3">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs font-medium text-ink">Applied changes</p>
                              <span className="badge badge-dim">
                                {observation.applies.length} {observation.applies.length === 1 ? 'update' : 'updates'}
                              </span>
                            </div>
                            <div className="mt-2 space-y-2">
                              {observation.applies.map((applyEvent) => (
                                <div key={applyEvent.id} className="border-l-2 border-emerald-500/60 pl-2.5">
                                  <p className="text-[11px] text-ghost">
                                    {applyEvent.appliedAt ? new Date(applyEvent.appliedAt).toLocaleString() : 'Applied'} ·{' '}
                                    {applyEvent.fieldCount} {applyEvent.fieldCount === 1 ? 'field' : 'fields'}
                                  </p>
                                  <div className="mt-1 space-y-1">
                                    {applyEvent.fields.map((field) =>
                                      field.fieldPath === 'media.poster_path' ? (
                                        <div key={`${applyEvent.id}:${field.fieldPath}`}>
                                          <p className="mb-1 text-xs font-medium text-ink">{field.label}</p>
                                          <div className="grid grid-cols-2 gap-3">
                                            <ProviderCoverPreview label="Previous cover" value={field.previousValue} compact />
                                            <ProviderCoverPreview label="Applied cover" value={field.appliedValue} compact />
                                          </div>
                                        </div>
                                      ) : (
                                        <p key={`${applyEvent.id}:${field.fieldPath}`} className="break-words text-xs text-dim">
                                          <span className="font-medium text-ink">{field.label}:</span>{' '}
                                          {providerObservationComparisonValue(field.previousValue)} →{' '}
                                          {providerObservationComparisonValue(field.appliedValue)}
                                        </p>
                                      )
                                    )}
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}
                        {observation.comparison ? (
                          <div className="mt-3 border-t border-edge/60 pt-3">
                            <p className="text-xs font-medium text-ink">{providerObservationComparisonLabel(observation.comparison)}</p>
                            {observation.comparison.fields?.length > 0 ? (
                              <div className="mt-2 space-y-2">
                                {observation.comparison.fields.map((field) => (
                                  <div key={field.fieldPath} className="rounded-md border border-edge/60 bg-surface/40 px-2.5 py-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-xs font-medium text-ink">{field.label}</p>
                                      <span className="text-[11px] text-ghost">{providerObservationControlLabel(field.control)}</span>
                                    </div>
                                    {field.fieldPath === 'media.poster_path' ? (
                                      <div className="mt-2 grid grid-cols-2 gap-3">
                                        <ProviderCoverPreview label="Current cover" value={field.currentValue} />
                                        <ProviderCoverPreview label="Observed cover" value={field.observedValue} />
                                      </div>
                                    ) : (
                                      <>
                                        <p className="mt-1 break-words text-xs text-dim">
                                          Current: {providerObservationComparisonValue(field.currentValue)}
                                        </p>
                                        <p className="mt-1 break-words text-xs text-dim">
                                          Observed: {providerObservationComparisonValue(field.observedValue)}
                                        </p>
                                      </>
                                    )}
                                    {field.review ? (
                                      <p className={`mt-2 text-[11px] ${field.review.current ? 'text-dim' : 'text-amber-500'}`}>
                                        Review: {field.review.decision}
                                        {field.review.current ? '' : ' · outdated'}
                                      </p>
                                    ) : null}
                                    <div className="mt-2 flex flex-wrap gap-1.5">
                                      {['approved', 'rejected', 'deferred'].map((decision) => {
                                        const key = `${observation.id}:${field.fieldPath}`;
                                        return (
                                          <button
                                            key={decision}
                                            type="button"
                                            className="btn btn-secondary px-2 py-1 text-[11px]"
                                            disabled={Boolean(providerReviewSaving[key])}
                                            onClick={() => reviewProviderObservationField(observation.id, field.fieldPath, decision)}
                                          >
                                            {decision === 'approved' ? 'Approve' : decision === 'rejected' ? 'Reject' : 'Defer 7 days'}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                            {observation.comparison.fields?.length > 0 ? (
                              <div className="mt-3">
                                <button
                                  type="button"
                                  className="btn btn-secondary px-2.5 py-1.5 text-xs"
                                  disabled={Boolean(providerApplyPreviewLoading[observation.id])}
                                  onClick={() => previewProviderObservationApply(observation.id)}
                                >
                                  {providerApplyPreviewLoading[observation.id] ? 'Building preview…' : 'Preview approved changes'}
                                </button>
                                {providerApplyPreviews[observation.id] ? (
                                  <div className="mt-2 rounded-md border border-edge/60 bg-surface/40 px-2.5 py-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                      <p className="text-xs font-medium text-ink">Approved update preview</p>
                                      <span className="badge badge-dim">No changes yet</span>
                                    </div>
                                    <p className="mt-1 text-[11px] text-ghost">
                                      {providerApplyPreviews[observation.id].eligibleCount} eligible ·{' '}
                                      {providerApplyPreviews[observation.id].blockedCount} blocked
                                    </p>
                                    <div className="mt-2 space-y-1.5">
                                      {providerApplyPreviews[observation.id].fields.map((previewField) => (
                                        <div key={previewField.fieldPath} className="text-[11px]">
                                          {previewField.fieldPath === 'media.poster_path' ? (
                                            <div className="mb-1 grid grid-cols-2 gap-3">
                                              <ProviderCoverPreview label="Current cover" value={previewField.currentValue} compact />
                                              <ProviderCoverPreview label="Proposed cover" value={previewField.proposedValue} compact />
                                            </div>
                                          ) : (
                                            <span className="text-dim">
                                              {previewField.label}: {providerObservationComparisonValue(previewField.currentValue)} →{' '}
                                              {providerObservationComparisonValue(previewField.proposedValue)}
                                            </span>
                                          )}
                                          <span className={previewField.eligible ? 'text-emerald-500' : 'text-amber-500'}>
                                            {previewField.eligible ? 'Eligible' : providerApplyBlockerLabel(previewField.blocker)}
                                          </span>
                                        </div>
                                      ))}
                                    </div>
                                    {providerApplyPreviews[observation.id].mutationEnabled ? (
                                      providerApplyConfirming[observation.id] ? (
                                        <div
                                          className="mt-3 border-t border-edge/60 pt-3"
                                          role="group"
                                          aria-label="Confirm approved provider update"
                                        >
                                          <p className="text-xs font-medium text-ink">
                                            Apply {providerApplyPreviews[observation.id].eligibleCount} approved{' '}
                                            {providerApplyPreviews[observation.id].eligibleCount === 1 ? 'field' : 'fields'}?
                                          </p>
                                          <p className="mt-1 text-[11px] text-dim">
                                            These values become reviewed and preserve-only. Future provider syncs will not overwrite them
                                            automatically.
                                          </p>
                                          <div className="mt-2 flex flex-wrap gap-2">
                                            <button
                                              type="button"
                                              className="btn btn-secondary px-2.5 py-1.5 text-xs"
                                              disabled={Boolean(providerApplySaving[observation.id])}
                                              onClick={() =>
                                                setProviderApplyConfirming((current) => ({ ...current, [observation.id]: false }))
                                              }
                                            >
                                              Cancel
                                            </button>
                                            <button
                                              type="button"
                                              className="btn btn-primary px-2.5 py-1.5 text-xs"
                                              disabled={Boolean(providerApplySaving[observation.id])}
                                              onClick={() => applyProviderObservationPreview(observation.id)}
                                            >
                                              {providerApplySaving[observation.id] ? <Spinner size={13} /> : null}
                                              {providerApplySaving[observation.id] ? 'Applying…' : 'Apply approved fields'}
                                            </button>
                                          </div>
                                        </div>
                                      ) : (
                                        <button
                                          type="button"
                                          className="btn btn-primary mt-3 px-2.5 py-1.5 text-xs"
                                          onClick={() => setProviderApplyConfirming((current) => ({ ...current, [observation.id]: true }))}
                                        >
                                          Continue to confirmation
                                        </button>
                                      )
                                    ) : (
                                      <p className="mt-3 border-t border-edge/60 pt-2 text-[11px] text-amber-500">
                                        Review or unlock at least one field before applying.
                                      </p>
                                    )}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {!isBook && item.type_details && typeof item.type_details === 'object' && defaultTypeDetailEntries.length > 0 && (
              <div>
                <p className="label mb-2">Type Details</p>
                <div className="grid grid-cols-2 gap-4 text-sm">
                  {defaultTypeDetailEntries.map(([k, v]) => (
                    <div key={k}>
                      <p className="label">{k.replace(/_/g, ' ')}</p>
                      <p className="text-ink">{String(v)}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <MergeEvidenceSection
              mergeDetailsLoading={mergeDetailsLoading}
              mergeSummary={mergeSummary}
              mergeDisclosureItems={mergeDisclosureItems}
              openMergeEntryId={openMergeEntryId}
              setOpenMergeEntryId={setOpenMergeEntryId}
              itemTitle={item.title}
              formatMergeSourceLabel={formatMergeSourceLabel}
              formatMergeTimestamp={formatMergeTimestamp}
              formatMergeValue={formatMergeValue}
              formatMergeTechnicalLabel={formatMergeTechnicalLabel}
            />

            {isBook && bookSourceLinks.length > 0 && (
              <div>
                <p className="label mb-2">Sources</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  {bookSourceLinks.map(([label, href]) => (
                    <a
                      key={`${label}-${href}`}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-dim transition-colors hover:text-ink"
                    >
                      <Icons.Link />
                      <span>{label}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {isComic && comicSourceLinks.length > 0 && (
              <div>
                <p className="label mb-2">Sources</p>
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                  {comicSourceLinks.map(([label, href]) => (
                    <a
                      key={`${label}-${href}`}
                      href={href}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-2 text-dim transition-colors hover:text-ink"
                    >
                      <Icons.Link />
                      <span>{label}</span>
                    </a>
                  ))}
                </div>
              </div>
            )}

            {isKavitaLinked ? (
              <div className="border-t border-edge/60 pt-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="label">Kavita Metadata</p>
                    <p className="mt-1 text-sm text-ghost">Review the diff before writing selected collectZ values to Kavita.</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={loadKavitaWritebackPreview}
                      disabled={kavitaPreviewLoading || kavitaApplyLoading}
                    >
                      {kavitaPreviewLoading ? <Spinner size={14} /> : <Icons.Refresh />}
                      {kavitaPreviewLoading ? 'Loading…' : 'Preview Diff'}
                    </button>
                    {kavitaPreview ? (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={applyKavitaWriteback}
                        disabled={kavitaApplyLoading || kavitaPreviewLoading || kavitaSelectedFields.length === 0}
                      >
                        {kavitaApplyLoading ? <Spinner size={14} /> : <Icons.Check />}
                        {kavitaApplyLoading ? 'Applying…' : 'Apply to Kavita'}
                      </button>
                    ) : null}
                  </div>
                </div>
                {kavitaPreview ? (
                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap gap-2">
                      <span className="badge badge-dim">{kavitaPreview.target}</span>
                      <span className="badge badge-dim">{(kavitaPreview.changedFields || []).length} changed</span>
                      <span className="badge badge-dim">{kavitaSelectedFields.length} selected</span>
                      {(kavitaPreview.skippedFields || []).length > 0 ? (
                        <span className="badge badge-dim">{kavitaPreview.skippedFields.length} skipped</span>
                      ) : null}
                    </div>
                    {Array.isArray(kavitaPreview.diff) && kavitaPreview.diff.length > 0 ? (
                      <div className="divide-y divide-edge/60 rounded-lg border border-edge bg-panel">
                        {kavitaPreview.diff.slice(0, 8).map((entry) => (
                          <div key={entry.field} className="grid gap-2 px-3 py-3 text-sm sm:grid-cols-[150px,1fr]">
                            <div className="flex items-center gap-2">
                              {entry.changed ? (
                                <input
                                  type="checkbox"
                                  className="h-4 w-4 rounded border-edge bg-panel text-accent"
                                  checked={kavitaSelectedFields.includes(entry.field)}
                                  onChange={() => toggleKavitaSelectedField(entry.field)}
                                  aria-label={`Apply ${entry.field} to Kavita`}
                                />
                              ) : (
                                <span className="h-4 w-4" aria-hidden="true" />
                              )}
                              <span className={cx('h-2 w-2 rounded-full', entry.changed ? 'bg-gold' : 'bg-ok')} />
                              <span className="min-w-0 break-words font-medium text-ink">{entry.field}</span>
                            </div>
                            <div className="grid gap-2 sm:grid-cols-2">
                              <div>
                                <p className="text-[11px] font-medium text-ghost">Kavita</p>
                                <p className="mt-1 break-words text-dim">{formatKavitaPreviewValue(entry.currentValue)}</p>
                              </div>
                              <div>
                                <p className="text-[11px] font-medium text-ghost">collectZ</p>
                                <p className="mt-1 break-words text-dim">{formatKavitaPreviewValue(entry.proposedValue)}</p>
                              </div>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-sm text-ghost">No writable fields have local values to preview.</p>
                    )}
                    {Array.isArray(kavitaPreview.skippedFields) && kavitaPreview.skippedFields.length > 0 ? (
                      <p className="text-xs text-ghost">
                        Skipped {kavitaPreview.skippedFields.map((entry) => `${entry.field}: ${entry.reason}`).join(', ')}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}

            {isKavitaLinked && isKavitaChapterBacked ? (
              <div className="border-t border-edge/60 pt-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="label">Kavita Reader</p>
                    <p className="mt-1 text-sm text-ghost">Chapter page, progress, and read-state controls for the linked Kavita row.</p>
                  </div>
                  <button type="button" className="btn-secondary" onClick={loadKavitaProgress} disabled={kavitaProgressLoading}>
                    {kavitaProgressLoading ? <Spinner size={14} /> : <Icons.Refresh />}
                    {kavitaProgressLoading ? 'Loading…' : 'Read Progress'}
                  </button>
                </div>
                <div className="mt-4 flex flex-wrap gap-2 text-xs">
                  <span className="badge badge-dim">Reader {kavitaReaderInfo ? 'ready' : 'not loaded'}</span>
                  <span className="badge badge-dim">
                    Page {kavitaReaderInfo ? kavitaReaderDisplayPage : '—'} / {kavitaReaderTotalLabel}
                  </span>
                  <span className="badge badge-dim">
                    Saved {kavitaProgressDisplayPage ? `page ${kavitaProgressDisplayPage}` : 'not loaded'}
                  </span>
                  {kavitaReaderImageStatus === 'error' ? (
                    <span className="badge border-err/40 bg-err/10 text-err">Page image failed</span>
                  ) : null}
                </div>
                {kavitaProgressRows.length > 0 ? (
                  <div className="mt-4 grid gap-3 sm:grid-cols-3">
                    {kavitaProgressRows.map(([label, value]) => (
                      <div key={label} className="rounded-md border border-edge bg-panel px-3 py-2">
                        <p className="text-[11px] font-medium text-ghost">{label}</p>
                        <p className="mt-1 break-words text-sm text-ink">{String(value)}</p>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-3 text-sm text-ghost">No Kavita progress has been loaded for this chapter.</p>
                )}
                <div className="mt-5 rounded-md border border-edge bg-panel/70 p-3">
                  <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                    <div>
                      <p className="text-sm font-medium text-ink">Page preview</p>
                      <p className="mt-1 text-xs text-ghost">Page images are proxied one at a time; Kavita credentials stay server-side.</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 lg:justify-end">
                      <button type="button" className="btn-secondary btn-sm" onClick={loadKavitaReaderInfo} disabled={kavitaReaderLoading}>
                        {kavitaReaderLoading ? <Spinner size={14} /> : <Icons.Eye />}
                        {kavitaReaderLoading ? 'Loading…' : 'Load Reader'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={saveKavitaProgress}
                        disabled={kavitaProgressSaving || !kavitaReaderInfo}
                      >
                        {kavitaProgressSaving ? <Spinner size={14} /> : <Icons.Check />}
                        {kavitaProgressSaving ? 'Saving…' : 'Save Progress'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={resetKavitaProgress}
                        disabled={kavitaProgressResetting}
                      >
                        {kavitaProgressResetting ? <Spinner size={14} /> : <Icons.Refresh />}
                        {kavitaProgressResetting ? 'Resetting…' : 'Reset Progress'}
                      </button>
                      <button
                        type="button"
                        className="btn-secondary btn-sm"
                        onClick={markKavitaChapterRead}
                        disabled={kavitaMarkReadSaving}
                      >
                        {kavitaMarkReadSaving ? <Spinner size={14} /> : <Icons.Check />}
                        {kavitaMarkReadSaving ? 'Marking…' : 'Mark Read in Kavita'}
                      </button>
                    </div>
                  </div>
                  {kavitaReaderError ? (
                    <p className="mt-3 rounded-md border border-err/30 bg-err/10 px-3 py-2 text-sm text-err">{kavitaReaderError}</p>
                  ) : null}
                  {kavitaReaderInfo ? (
                    <div className="mt-4 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-edge bg-raised/70 px-3 py-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-xs font-medium text-ghost">Page</span>
                          <span className="text-sm font-semibold text-ink">{kavitaReaderDisplayPage}</span>
                          <span className="text-xs text-ghost">of {kavitaReaderTotalLabel}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className="btn-icon btn-sm"
                            onClick={() => setBoundedKavitaReaderPage(kavitaReaderPage - 1)}
                            disabled={kavitaReaderPage <= 0}
                            aria-label="Previous Kavita page"
                            title="Previous page"
                          >
                            <Icons.ChevronLeft />
                          </button>
                          <label className="flex items-center gap-2 text-xs text-ghost">
                            <span>Go to</span>
                            <input
                              className="input h-8 w-20 px-2 py-1 text-sm"
                              type="number"
                              min="1"
                              max={kavitaReaderTotalPages > 0 ? kavitaReaderTotalPages : undefined}
                              value={kavitaReaderDisplayPage}
                              onChange={(event) => setKavitaReaderDisplayPage(Number(event.target.value))}
                            />
                          </label>
                          <button
                            type="button"
                            className="btn-icon btn-sm"
                            onClick={() => setBoundedKavitaReaderPage(kavitaReaderPage + 1)}
                            disabled={kavitaReaderTotalPages > 0 && kavitaReaderPage >= kavitaReaderTotalPages - 1}
                            aria-label="Next Kavita page"
                            title="Next page"
                          >
                            <Icons.ChevronRight />
                          </button>
                        </div>
                      </div>
                      <div className="relative min-h-[220px] overflow-hidden rounded-md border border-edge bg-black">
                        {kavitaReaderImageStatus === 'loading' ? (
                          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 text-sm text-white">
                            <Spinner size={18} />
                            <span className="ml-2">Loading page…</span>
                          </div>
                        ) : null}
                        {kavitaReaderImageStatus === 'error' ? (
                          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/85 px-4 text-center text-sm text-white">
                            This Kavita page could not be loaded.
                          </div>
                        ) : null}
                        {kavitaReaderPageUrl ? (
                          <img
                            src={kavitaReaderPageUrl}
                            alt={`${item.title || 'Kavita chapter'} page ${kavitaReaderDisplayPage}`}
                            className="mx-auto max-h-[72vh] w-auto max-w-full object-contain"
                            onLoad={() => setKavitaReaderImageStatus('loaded')}
                            onError={() => setKavitaReaderImageStatus('error')}
                          />
                        ) : null}
                      </div>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {!isBook && !isComic && (externalMediaUrl || item.trailer_url) && (
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
                {externalMediaUrl && (
                  <a
                    href={externalMediaUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 text-dim transition-colors hover:text-ink"
                  >
                    <Icons.Link />
                    <span>{externalMediaLabel}</span>
                  </a>
                )}
                {item.trailer_url && (
                  <a
                    href={item.trailer_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-2 text-dim transition-colors hover:text-ink"
                  >
                    <Icons.Play />
                    <span>Trailer</span>
                  </a>
                )}
              </div>
            )}

            {isBook ? (
              <div className="grid gap-6 border-t border-edge/60 pt-5 md:grid-cols-[minmax(0,1fr)_220px]">
                <div>
                  <p className="label mb-2">Editions</p>
                  {variantLoading && <p className="text-sm text-ghost">Loading variants…</p>}
                  {reviewedEditionPanel}
                  {!variantLoading && variants.length === 0 && reviewedEditions.length === 0 && (
                    <p className="text-sm text-ghost">No edition data yet</p>
                  )}
                  {!variantLoading && variants.length > 0 && (
                    <div className="space-y-2">
                      {variants
                        .filter((v) => Boolean(v.edition))
                        .map((v) => (
                          <div key={v.id} className="border-b border-edge/60 pb-2 last:border-b-0">
                            <p className="text-sm font-medium text-ink">{v.edition || 'Default edition'}</p>
                            <p className="mt-1 text-xs text-ghost">
                              {[v.resolution, v.container, v.video_codec, v.audio_codec, v.audio_channels ? `${v.audio_channels}ch` : null]
                                .filter(Boolean)
                                .join(' · ')}
                            </p>
                            {v.file_path ? <p className="mt-1 break-all font-mono text-[11px] text-ghost/80">{v.file_path}</p> : null}
                          </div>
                        ))}
                    </div>
                  )}
                </div>

                <div className="space-y-5">
                  <div>
                    <p className="label mb-2">Your Rating</p>
                    <StarRating
                      value={userRatingToStars(item.user_rating)}
                      readOnly={!onRating}
                      onChange={onRating ? (r) => onRating(item.id, starsToUserRating(r)) : undefined}
                    />
                    {showPlexWritebackControls ? (
                      <PlexWritebackControls
                        item={item}
                        loading={plexWritebackLoading}
                        onWriteRating={writePlexRating}
                        onWriteWatchState={writePlexWatchState}
                        canWriteRating={canWritePlexRating}
                        canWriteWatchState={canWritePlexWatchState}
                      />
                    ) : null}
                  </div>
                  {item.notes ? (
                    <div>
                      <p className="label mb-1">Notes</p>
                      <p className="text-sm text-dim">{item.notes}</p>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : (
              <>
                <div>
                  <p className="label mb-2">{item.media_type === 'tv_series' ? 'Seasons' : 'Editions'}</p>
                  {isComic && reviewedEditionPanel}
                  {variantLoading && <p className="text-sm text-ghost">Loading variants…</p>}
                  {!variantLoading && variants.length === 0 && reviewedEditions.length === 0 && (
                    <p className="text-sm text-ghost">{item.media_type === 'tv_series' ? 'No season data yet' : 'No edition data yet'}</p>
                  )}
                  {!variantLoading &&
                    (variants.length > 0 || (item.media_type === 'movie' && reviewedEditions.length > 0)) &&
                    (item.media_type === 'tv_series' ? (
                      <div className="space-y-4">
                        <div className="overflow-x-auto no-scrollbar border-b border-edge/70">
                          <div className="flex min-w-full gap-4 whitespace-nowrap">
                            {tvSeasonVariants.map((v) => {
                              const seasonKey = Number(v.season_number);
                              const isActive = seasonKey === (activeSeasonVariant ? Number(activeSeasonVariant.season_number) : null);
                              return (
                                <button
                                  key={v.id}
                                  type="button"
                                  className={cx(
                                    'inline-flex items-center gap-2 border-b-2 px-0 py-2 text-sm transition-colors',
                                    isActive ? 'border-brand text-ink' : 'border-transparent text-dim hover:text-ink'
                                  )}
                                  onClick={() => loadSeasonDetail(seasonKey)}
                                >
                                  <span>{`S${seasonKey}`}</span>
                                  {v.watch_state === 'completed' ? (
                                    <span className="text-ok" aria-label="Watched" title="Watched">
                                      <Icons.Check />
                                    </span>
                                  ) : null}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        {activeSeasonVariant &&
                          (() => {
                            const key = Number(activeSeasonVariant.season_number);
                            const details = seasonDetails[key];
                            const tmdbEpisodeCount = Number(details?.tmdb?.episode_count);
                            const tmdbDerivedCount = Array.isArray(details?.tmdb?.episodes) ? details.tmdb.episodes.length : null;
                            const expectedEpisodes =
                              Number.isFinite(Number(activeSeasonVariant.expected_episodes)) &&
                              Number(activeSeasonVariant.expected_episodes) > 0
                                ? Number(activeSeasonVariant.expected_episodes)
                                : Number.isFinite(tmdbEpisodeCount) && tmdbEpisodeCount > 0
                                  ? tmdbEpisodeCount
                                  : Number.isInteger(tmdbDerivedCount) && tmdbDerivedCount > 0
                                    ? tmdbDerivedCount
                                    : null;
                            const ownedEpisodes = Number.isFinite(Number(activeSeasonVariant.available_episodes))
                              ? Number(activeSeasonVariant.available_episodes)
                              : null;
                            const episodesLabel =
                              ownedEpisodes !== null
                                ? `Episodes ${ownedEpisodes}/${expectedEpisodes ?? '?'}`
                                : `Episodes ?/${expectedEpisodes ?? '?'}`;
                            return (
                              <div className="space-y-3 pt-1">
                                <div className="flex items-start justify-between gap-4">
                                  <div className="min-w-0">
                                    <p className="mt-1 text-xs text-ghost">
                                      {[
                                        episodesLabel,
                                        expectedEpisodes !== null && ownedEpisodes !== null && ownedEpisodes < expectedEpisodes
                                          ? 'Missing episodes'
                                          : null
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                    <p className="mt-1 text-xs text-ghost">
                                      {[
                                        details?.tmdb?.air_date ? `Air date: ${details.tmdb.air_date}` : null,
                                        Number.isFinite(tmdbEpisodeCount) && tmdbEpisodeCount > 0
                                          ? `TMDB episodes: ${tmdbEpisodeCount}`
                                          : null
                                      ]
                                        .filter(Boolean)
                                        .join(' · ') || 'No TMDB season metadata available'}
                                    </p>
                                  </div>
                                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                                    <button
                                      type="button"
                                      className="text-sm font-medium text-dim transition-colors hover:text-ink disabled:cursor-default disabled:opacity-50"
                                      onClick={() => markSeasonWatched(key)}
                                      disabled={Boolean(seasonSaving[key]) || activeSeasonVariant.watch_state === 'completed'}
                                    >
                                      {seasonSaving[key] ? <Spinner size={14} /> : null}
                                      {seasonSaving[key] ? 'Saving…' : 'Mark season watched'}
                                    </button>
                                    {canWritePlexWatchState ? (
                                      <>
                                        <button
                                          type="button"
                                          className="btn-secondary btn-sm"
                                          onClick={() => writePlexWatchState('scrobble', { seasonNumber: key })}
                                          disabled={Boolean(plexWritebackLoading)}
                                          data-testid="plex-season-watch-scrobble-button"
                                        >
                                          {plexWritebackLoading === `scrobble:season:${key}` ? <Spinner size={14} /> : <Icons.Check />}
                                          Plex watched
                                        </button>
                                        <button
                                          type="button"
                                          className="btn-secondary btn-sm"
                                          onClick={() => writePlexWatchState('unscrobble', { seasonNumber: key })}
                                          disabled={Boolean(plexWritebackLoading)}
                                          data-testid="plex-season-watch-unscrobble-button"
                                        >
                                          {plexWritebackLoading === `unscrobble:season:${key}` ? <Spinner size={14} /> : <Icons.Refresh />}
                                          Plex unwatched
                                        </button>
                                      </>
                                    ) : null}
                                  </div>
                                </div>
                                {seasonDetailLoading[key] && <p className="text-xs text-ghost">Loading season metadata…</p>}
                                {!seasonDetailLoading[key] && Array.isArray(details?.tmdb?.episodes) && details.tmdb.episodes.length > 0 ? (
                                  <div className="max-h-48 overflow-auto pr-1 space-y-1">
                                    {details.tmdb.episodes.map((episode) => (
                                      <div key={episode.id || `ep-${episode.episode_number}`} className="text-xs text-dim">
                                        <span className="text-ink">E{episode.episode_number}:</span> {episode.name || 'Untitled'}
                                        {episode.watched ? (
                                          <span className="text-ok"> · watched</span>
                                        ) : (
                                          <span className="text-brand-300"> · unwatched</span>
                                        )}
                                        {episode.in_library ? <span className="text-ghost"> · in library</span> : null}
                                        {episode.air_date ? <span className="text-ghost"> · {episode.air_date}</span> : null}
                                      </div>
                                    ))}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })()}
                      </div>
                    ) : item.media_type === 'movie' && reviewedEditions.length > 0 ? (
                      reviewedEditionPanel
                    ) : (
                      <div className="space-y-2">
                        {variants
                          .filter((v) => Boolean(v.edition))
                          .map((v) => (
                            <div key={v.id} className="card p-3">
                              <p className="text-sm text-ink font-medium flex items-center gap-2">
                                <span>{v.edition || (item.media_type === 'movie' ? 'Theatrical' : 'Default edition')}</span>
                              </p>
                              <p className="text-xs text-ghost mt-1">
                                {[
                                  v.resolution,
                                  v.container,
                                  v.video_codec,
                                  v.audio_codec,
                                  v.audio_channels ? `${v.audio_channels}ch` : null
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                              {v.file_path && <p className="text-xs text-ghost/80 font-mono mt-1 break-all">{v.file_path}</p>}
                            </div>
                          ))}
                      </div>
                    ))}
                </div>

                {item.notes && (
                  <div>
                    <p className="label mb-1">Notes</p>
                    <p className="max-w-3xl text-sm text-dim leading-7">{item.notes}</p>
                  </div>
                )}

                <div>
                  <p className="label mb-2">Your Rating</p>
                  <StarRating
                    value={userRatingToStars(item.user_rating)}
                    readOnly={!onRating}
                    onChange={onRating ? (r) => onRating(item.id, starsToUserRating(r)) : undefined}
                  />
                  {showPlexWritebackControls ? (
                    <PlexWritebackControls
                      item={item}
                      loading={plexWritebackLoading}
                      onWriteRating={writePlexRating}
                      onWriteWatchState={writePlexWatchState}
                      canWriteRating={canWritePlexRating}
                      canWriteWatchState={canWritePlexWatchState}
                    />
                  ) : null}
                </div>
              </>
            )}
          </>
        ) : null}
      </div>

      <div className="p-4 border-t border-edge flex gap-3 shrink-0">
        <button onClick={onClose} className="btn-ghost">
          Close
        </button>
        {onFindPossibleDuplicates ? (
          <button onClick={() => onFindPossibleDuplicates(item)} className="btn-ghost">
            <Icons.Link />
            Find possible duplicates
          </button>
        ) : null}
        {onEdit ? (
          <button onClick={() => onEdit(item)} className="btn-ghost flex-1" data-testid="media-detail-edit-button">
            <Icons.Edit />
            Edit
          </button>
        ) : null}
        {onDelete ? (
          <button
            onClick={() => {
              if (window.confirm('Delete this item?')) {
                onDelete(item.id);
                onClose();
              }
            }}
            className="btn-ghost text-err hover:bg-err/10"
            aria-label="Delete media"
            data-testid="media-detail-delete-button"
          >
            <Icons.Trash />
          </button>
        ) : null}
      </div>
      {editionConsolidationOpen && (
        <EditionConsolidationDrawer
          mediaId={item.id}
          apiCall={apiCall}
          onClose={() => setEditionConsolidationOpen(false)}
          onChanged={() => setEditionRevision((value) => value + 1)}
        />
      )}
    </DetailDrawerShell>
  );
}

function CollectionEditor({ collectionId, apiCall, onClose, onSaved }) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [data, setData] = useState(null);
  const [newItemTitle, setNewItemTitle] = useState('');
  const [searchMatches, setSearchMatches] = useState([]);
  const [searchLoading, setSearchLoading] = useState(false);
  const [selectedMatchId, setSelectedMatchId] = useState(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const payload = await apiCall('get', `/media/collections/${collectionId}`);
      setData(payload);
    } catch (err) {
      setError(err?.response?.data?.error || 'Failed to load collection');
    } finally {
      setLoading(false);
    }
  }, [apiCall, collectionId]);

  useEffect(() => {
    // Collection editor data is loaded from the external collection endpoint.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
  }, [load]);

  useEffect(() => {
    let active = true;
    const title = newItemTitle.trim();
    const mediaType = data?.collection?.media_type;
    if (!title || !mediaType) {
      // Search matches are owned by the current collection editor search query.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSearchMatches([]);
      setSelectedMatchId(null);
      return () => {
        active = false;
      };
    }
    const timer = setTimeout(async () => {
      try {
        setSearchLoading(true);
        const params = new URLSearchParams();
        params.set('media_type', String(mediaType));
        params.set('search', title);
        params.set('page', '1');
        params.set('limit', '8');
        const payload = await apiCall('get', `/media?${params.toString()}`);
        if (!active) return;
        const items = Array.isArray(payload?.items) ? payload.items : [];
        setSearchMatches(items);
        const normalized = title.toLowerCase();
        const exact = items.find(
          (row) =>
            String(row?.title || '')
              .trim()
              .toLowerCase() === normalized
        );
        setSelectedMatchId(exact?.id || null);
      } catch (_err) {
        if (active) {
          setSearchMatches([]);
          setSelectedMatchId(null);
        }
      } finally {
        if (active) setSearchLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [apiCall, data?.collection?.media_type, newItemTitle]);

  const addManualItem = async () => {
    if (!newItemTitle.trim()) return;
    setSaving(true);
    setError('');
    try {
      const payload = { contained_title: newItemTitle.trim() };
      if (Number.isFinite(Number(selectedMatchId)) && Number(selectedMatchId) > 0) {
        payload.media_id = Number(selectedMatchId);
      } else if (searchMatches.length > 0) {
        setError('Select an existing match before adding. New item creation is only used when no matches exist.');
        setSaving(false);
        return;
      }
      await apiCall('post', `/media/collections/${collectionId}/items`, payload);
      setNewItemTitle('');
      setSearchMatches([]);
      setSelectedMatchId(null);
      await load();
      onSaved?.('Collection item added');
    } catch (err) {
      setError(err?.response?.data?.error || 'Failed to add item');
    } finally {
      setSaving(false);
    }
  };

  const removeItem = async (itemId) => {
    if (!window.confirm('Remove this item from collection?')) return;
    setSaving(true);
    setError('');
    try {
      await apiCall('delete', `/media/collections/${collectionId}/items/${itemId}`);
      await load();
      onSaved?.('Collection item removed');
    } catch (err) {
      setError(err?.response?.data?.error || 'Failed to remove item');
    } finally {
      setSaving(false);
    }
  };

  const convertToIndividuals = async () => {
    if (!window.confirm('Convert this collection to individual titles and remove the collection?')) return;
    setDeleting(true);
    setError('');
    try {
      await apiCall('post', `/media/collections/${collectionId}/convert-to-individual`, {});
      onSaved?.('Collection converted to title');
      onClose();
    } catch (err) {
      setError(err?.response?.data?.error || 'Failed to convert collection');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex">
      <button type="button" className="absolute inset-0 bg-void/72" onClick={onClose} aria-label="Close collection editor" />
      <div className="relative ml-auto h-full w-full max-w-4xl bg-abyss border-l border-edge shadow-card flex flex-col animate-slide-in">
        <div className="px-5 py-4 border-b border-edge flex items-center gap-3 shrink-0">
          <h2 className="section-title !text-xl">Edit Collection</h2>
          <div className="flex-1" />
          <button className="btn-icon" onClick={onClose}>
            <Icons.X />
          </button>
        </div>
        <div className="p-5 overflow-y-auto space-y-4 flex-1">
          {error && <p className="text-sm text-err">{error}</p>}
          {loading && (
            <div className="flex items-center gap-2 text-dim">
              <Spinner size={16} />
              Loading...
            </div>
          )}
          {!loading && data?.collection && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-sm text-dim">
                <div>
                  <span className="text-ghost">Collection:</span>{' '}
                  <span className="text-ink">{data.collection.name || data.collection.source_title || `Collection #${collectionId}`}</span>
                </div>
                <div>
                  <span className="text-ghost">Media type:</span> <span className="text-ink">{data.collection.media_type || 'movie'}</span>
                </div>
                <div>
                  <span className="text-ghost">Import source:</span>{' '}
                  <span className="text-ink">{data.collection.import_source || 'manual'}</span>
                </div>
              </div>
              <div className="flex gap-2">
                <button className="btn-secondary" disabled={deleting} onClick={convertToIndividuals}>
                  Convert to Title
                </button>
              </div>

              <div className="pt-2 border-t border-edge space-y-2">
                <p className="text-sm font-medium text-ink">Collection Items</p>
                <div className="flex gap-2">
                  <input
                    className="input flex-1"
                    placeholder="Type a title (existing matches are preferred)"
                    value={newItemTitle}
                    onChange={(e) => setNewItemTitle(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') addManualItem();
                    }}
                  />
                  <button className="btn-secondary" disabled={saving || !newItemTitle.trim()} onClick={addManualItem}>
                    Add
                  </button>
                </div>
                {newItemTitle.trim() && (
                  <div className="rounded-lg border border-edge bg-surface p-2 text-xs">
                    {searchLoading && <p className="text-ghost">Searching existing titles…</p>}
                    {!searchLoading && searchMatches.length > 0 && (
                      <>
                        <p className="text-ghost mb-1">Select existing title (same media type):</p>
                        <div className="space-y-1 max-h-36 overflow-y-auto">
                          {searchMatches.map((row) => (
                            <button
                              key={row.id}
                              type="button"
                              className={cx(
                                'w-full text-left px-2 py-1 rounded border border-edge',
                                Number(selectedMatchId) === Number(row.id) ? 'bg-veil text-ink' : 'text-dim'
                              )}
                              onClick={() => setSelectedMatchId(row.id)}
                            >
                              {row.title} {row.year ? `(${row.year})` : ''} · #{row.id}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {!searchLoading && searchMatches.length === 0 && (
                      <p className="text-ghost">No existing matches found. Add will create/link from provider enrichment.</p>
                    )}
                  </div>
                )}
                <div className="space-y-2">
                  {(data.items || []).map((item) => (
                    <div key={item.id} className="p-2 rounded bg-surface border border-edge flex items-center gap-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm text-ink truncate">{item.media_title || item.contained_title || `Item #${item.id}`}</p>
                        <p className="text-xs text-ghost">
                          #{item.id} · {item.media_id ? `Media ${item.media_id}` : 'Unlinked'}
                        </p>
                      </div>
                      <button className="btn-ghost btn-sm text-err" disabled={saving} onClick={() => removeItem(item.id)}>
                        <Icons.Trash />
                      </button>
                    </div>
                  ))}
                  {!data.items?.length && <p className="text-xs text-ghost">No collection items yet.</p>}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function CollectionDetail({ collectionId, apiCall, onClose, onEdit, onConvert }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [payload, setPayload] = useState(null);

  useEffect(() => {
    let active = true;
    (async () => {
      setLoading(true);
      setError('');
      try {
        const result = await apiCall('get', `/media/collections/${collectionId}`);
        if (!active) return;
        setPayload(result);
      } catch (err) {
        if (!active) return;
        setError(err?.response?.data?.error || 'Failed to load collection details');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [apiCall, collectionId]);

  const collection = payload?.collection || {};
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const posterPath = collection.poster_path || items.find((row) => row.media_poster_path)?.media_poster_path || '';
  const title = collection.name || collection.source_title || `Collection #${collectionId}`;

  return (
    <div className="fixed inset-0 z-50 flex">
      <button type="button" className="absolute inset-0 bg-void/72" onClick={onClose} aria-label="Close collection details" />
      <div className="relative ml-auto w-full max-w-xl h-full bg-abyss border-l border-edge flex flex-col animate-slide-in">
        <div className="flex items-start gap-4 px-6 pt-6 pb-4 shrink-0">
          <div className="w-20 shrink-0 relative z-10 shadow-card">
            <div className="poster rounded-md">
              {posterUrl(posterPath) ? (
                <img src={posterUrl(posterPath)} alt={title} className="absolute inset-0 w-full h-full object-cover" />
              ) : (
                <div className="absolute inset-0 flex items-center justify-center text-ghost">
                  <Icons.Library />
                </div>
              )}
            </div>
          </div>
          <div className="flex-1 min-w-0 mt-1">
            <div className="flex items-baseline gap-2">
              <h2 className="text-2xl font-semibold tracking-tight text-ink leading-tight">{title}</h2>
              <p className="text-sm text-ghost">#{collectionId}</p>
            </div>
            <p className="text-sm text-dim mt-1">
              {mediaTypeLabel(collection.media_type)} · {items.length} item{items.length === 1 ? '' : 's'}
            </p>
            {Number.isFinite(Number(collection.expected_item_count)) && Number(collection.expected_item_count) > 0 && (
              <p className="text-xs text-ghost mt-1">Expected items: {collection.expected_item_count}</p>
            )}
          </div>
          <button onClick={onClose} className="btn-icon btn-sm shrink-0">
            <Icons.X />
          </button>
        </div>

        <div className="divider" />

        <div className="flex-1 overflow-y-auto scroll-area p-6 space-y-4">
          {loading && (
            <div className="flex items-center gap-2 text-dim">
              <Spinner size={16} />
              Loading…
            </div>
          )}
          {error && <p className="text-sm text-err">{error}</p>}
          {!loading && !error && (
            <>
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <p className="label">Collection type</p>
                  <p className="text-ink">{mediaTypeLabel(collection.media_type)}</p>
                </div>
                <div>
                  <p className="label">Import source</p>
                  <p className="text-ink">{collection.import_source || 'manual'}</p>
                </div>
              </div>
              <div>
                <p className="label mb-2">Items</p>
                <div className="space-y-2">
                  {items.map((row) => (
                    <div key={row.id} className="card p-2 flex items-center gap-3">
                      <div className="w-10 shrink-0" style={{ aspectRatio: '2/3' }}>
                        <div className="poster rounded w-full h-full">
                          {posterUrl(row.media_poster_path) ? (
                            <img
                              src={posterUrl(row.media_poster_path)}
                              alt={row.media_title || row.contained_title || ''}
                              className="absolute inset-0 w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center text-ghost">
                              <Icons.Film />
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm text-ink truncate">{row.media_title || row.contained_title || `Item #${row.id}`}</p>
                        <p className="text-xs text-ghost">
                          {row.media_year ? `${row.media_year} · ` : ''}
                          {row.media_id ? `Media #${row.media_id}` : 'Unlinked'}
                        </p>
                      </div>
                    </div>
                  ))}
                  {items.length === 0 && <p className="text-xs text-ghost">No items in this collection.</p>}
                </div>
              </div>
            </>
          )}
        </div>
        <div className="p-4 border-t border-edge flex gap-3 shrink-0">
          <button onClick={onClose} className="btn-ghost">
            Close
          </button>
          <button onClick={onEdit} className="btn-ghost flex-1">
            <Icons.Edit />
            Edit
          </button>
          <button onClick={onConvert} className="btn-ghost">
            <Icons.Film />
            Convert
          </button>
        </div>
      </div>
    </div>
  );
}

function MediaForm({ initial = DEFAULT_MEDIA_FORM, onSave, onCancel, onDelete, onConvertToCollection, title = 'Add Media', apiCall }) {
  const hasInitialLookupContext = (rawInitial) => {
    if (!rawInitial?.id) return false;
    const details = rawInitial?.type_details || {};
    return Boolean(
      rawInitial?.overview ||
      rawInitial?.genre ||
      rawInitial?.year ||
      rawInitial?.release_date ||
      rawInitial?.poster_path ||
      rawInitial?.upc ||
      details?.isbn ||
      details?.author ||
      details?.platform ||
      details?.artist ||
      details?.series ||
      details?.developer
    );
  };

  const mergeTypeDetails = (rawInitial) => {
    const details = rawInitial?.type_details || {};
    const ownedFormats = sortOwnedFormats(
      rawInitial?.media_type || 'movie',
      normalizeOwnedFormats(rawInitial?.media_type || 'movie', rawInitial?.owned_formats, rawInitial?.format)
    );
    return {
      ...rawInitial,
      release_date: normalizeDateInput(rawInitial?.release_date),
      signed_on: normalizeDateInput(rawInitial?.signed_on),
      signed_proof_path: rawInitial?.signed_proof_path || '',
      owned_formats: ownedFormats,
      cast: rawInitial?.cast || rawInitial?.cast_members || '',
      book_author: details?.author || '',
      book_isbn: details?.isbn || '',
      book_publisher: details?.publisher || '',
      book_edition: details?.edition || '',
      movie_edition: details?.edition || '',
      comic_series: details?.series || '',
      comic_issue_number: details?.issue_number || '',
      comic_volume: details?.volume || '',
      comic_writer: details?.writer || '',
      comic_artist: details?.artist || '',
      comic_inker: details?.inker || '',
      comic_colorist: details?.colorist || '',
      comic_cover_date: details?.cover_date || '',
      comic_provider_issue_id: details?.provider_issue_id || '',
      comic_barcode_addon: details?.barcode_addon || '',
      audio_artist: details?.artist || '',
      audio_album: details?.album || '',
      audio_track_count: details?.track_count ? String(details.track_count) : '',
      game_platform: details?.platform || '',
      game_developer: details?.developer || '',
      game_region: details?.region || ''
    };
  };
  const [form, setForm] = useState(mergeTypeDetails(initial));
  const [tvSeasonsText, setTvSeasonsText] = useState(Array.isArray(initial?.tv_seasons) ? initial.tv_seasons.join(', ') : '');
  const [lookupPanel, setLookupPanel] = useState(() => ({
    expanded: !hasInitialLookupContext(initial),
    matches: [],
    error: null,
    loading: false,
    appliedSummary: null
  }));
  const [lookupCaptureLoading, setLookupCaptureLoading] = useState(false);
  const [coverUploadLoading, setCoverUploadLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState('');
  const [msgType, setMsgType] = useState('ok');
  const [bookCaptureState, setBookCaptureState] = useState(null);
  const [bookIdentifierInput, setBookIdentifierInput] = useState(() =>
    normalizeBarcodeInput(initial?.type_details?.isbn || initial?.upc || '')
  );
  const [comicIdentifierInput, setComicIdentifierInput] = useState(
    () =>
      normalizeBarcodeInput(initial?.type_details?.isbn || initial?.upc || '') +
      (initial?.type_details?.barcode_addon ? ` ${normalizeBarcodeInput(initial.type_details.barcode_addon)}` : '')
  );
  const lookupCaptureInputRef = useRef(null);
  const coverImageInputRef = useRef(null);
  const lookupPanelMeasureRef = useRef(null);
  const [lookupOverlayTop, setLookupOverlayTop] = useState(null);

  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const setOwnedFormats = (nextFormats) => {
    set({ owned_formats: sortOwnedFormats(form.media_type, nextFormats) });
  };
  const patchLookupPanel = (patch) => setLookupPanel((current) => ({ ...current, ...patch }));
  const notify = (text, type = 'ok') => {
    setMsg(text);
    setMsgType(type);
  };
  const isMovieOrTv = ['movie', 'tv_series', 'tv_episode'].includes(form.media_type);
  const isBook = form.media_type === 'book';
  const isComic = form.media_type === 'comic_book';
  const isAudio = form.media_type === 'audio';
  const isGame = form.media_type === 'game';
  const canUniversalLookup = isMovieOrTv || isBook || isComic || isAudio || isGame;
  const canIdentifierLookup = isMovieOrTv || isBook || isComic || isAudio || isGame;
  const {
    expanded: lookupPanelExpanded,
    matches: lookupMatches,
    error: lookupError,
    loading: lookupLoading,
    appliedSummary: appliedLookupSummary
  } = lookupPanel;
  const canConvertToCollection = Boolean(onConvertToCollection) && ['movie', 'game'].includes(form.media_type);
  const editorTabs = useMemo(() => {
    const tabs = [{ id: 'core', label: 'Core Details' }];
    if (isMovieOrTv) tabs.push({ id: 'people', label: 'Cast & Crew' });
    tabs.push({ id: 'signatures', label: 'Signatures' });
    tabs.push({ id: 'storage', label: 'Storage & Notes' });
    return tabs;
  }, [isMovieOrTv]);
  const [activeEditorTab, setActiveEditorTab] = useState('core');
  const activeMediaTypeTab = form.media_type === 'tv_episode' ? 'tv_series' : form.media_type;

  const handleMediaTypeChange = (nextType) => {
    const nextOwnedFormats = normalizeOwnedFormats(nextType, form.owned_formats, form.format);
    const patch = { media_type: nextType, owned_formats: sortOwnedFormats(nextType, nextOwnedFormats) };
    if (!['movie', 'tv_series', 'tv_episode'].includes(nextType)) {
      patch.original_title = '';
      patch.director = '';
      patch.cast = '';
      patch.runtime = '';
      patch.rating = '';
      patch.tmdb_id = '';
      patch.tmdb_media_type = 'movie';
      patch.trailer_url = '';
      patch.backdrop_path = '';
    }
    if (nextType !== 'movie') patch.movie_edition = '';
    set(patch);
    setBookCaptureState(null);
    patchLookupPanel({
      expanded: true,
      matches: [],
      error: null,
      appliedSummary: null
    });
  };

  useEffect(() => {
    if (!editorTabs.some((tab) => tab.id === activeEditorTab)) {
      // Editor tabs are derived from the current media type.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveEditorTab('core');
    }
  }, [activeEditorTab, editorTabs]);

  useEffect(() => {
    if (!isBook) {
      // Book capture state only applies while the editor is in a book-compatible mode.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBookCaptureState(null);
    }
  }, [isBook]);

  useEffect(() => {
    if (!isBook) return;
    const next = normalizeBarcodeInput(form.book_isbn || form.upc || '');
    // Identifier input mirrors the current book identifiers while in book mode.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBookIdentifierInput((current) => (current === next ? current : next));
  }, [form.book_isbn, form.upc, isBook]);

  useEffect(() => {
    if (!isComic) return;
    const nextBase = normalizeBarcodeInput(form.book_isbn || form.upc || '');
    const nextAddon = normalizeBarcodeInput(form.comic_barcode_addon || '');
    const next = [nextBase, nextAddon].filter(Boolean).join(' ');
    // Comic identifier input mirrors the current barcode and add-on fields while in comic mode.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setComicIdentifierInput((current) => (current === next ? current : next));
  }, [form.book_isbn, form.upc, form.comic_barcode_addon, isComic]);

  useLayoutEffect(() => {
    if (!lookupPanelExpanded) {
      // The lookup overlay position mirrors measured DOM height.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setLookupOverlayTop(null);
      return undefined;
    }

    const measure = () => {
      const panel = lookupPanelMeasureRef.current;
      if (!panel) {
        setLookupOverlayTop(null);
        return;
      }
      setLookupOverlayTop(panel.offsetHeight);
    };

    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [
    lookupPanelExpanded,
    form.media_type,
    lookupCaptureLoading,
    lookupLoading,
    bookCaptureState,
    bookIdentifierInput,
    comicIdentifierInput,
    form.upc,
    form.title
  ]);

  const resolvePrimaryTitle = () => String(form.title || (isMovieOrTv ? form.original_title : '') || '').trim();
  const resolveLookupTitle = () => resolvePrimaryTitle();
  const resolveLookupYear = () => {
    const directYear = Number(String(form.year || '').trim());
    if (Number.isFinite(directYear) && directYear > 0) return directYear;
    const releaseDate = String(form.release_date || '').trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(releaseDate)) return Number(releaseDate.slice(0, 4));
    return null;
  };
  const resolveLookupIdentifier = (upcOverride = null) => {
    const normalizedOverride = typeof upcOverride === 'string' || typeof upcOverride === 'number' ? upcOverride : null;
    const preferredLookupValue = normalizedOverride ?? (isBook ? form.book_isbn || form.upc : form.upc);
    return normalizeBarcodeInput(preferredLookupValue);
  };

  const annotateLookupMatches = (matches, source) =>
    (matches || []).map((match) => ({
      ...match,
      lookupSources: [source]
    }));

  const resolveLookupThumbnailPath = (match) =>
    match?.image ||
    match?.typeEnrichment?.poster_path ||
    match?.book?.poster_path ||
    match?.tmdb?.poster_path ||
    match?.poster_path ||
    null;

  const buildLookupMatchKey = (match) => {
    if (match?.tmdb?.id) return `tmdb:${match.tmdb.tmdb_media_type || form.media_type}:${match.tmdb.id}`;
    if (match?.book?.id) return `book:${match.book.id}`;
    if (match?.typeEnrichment?.id) return `${form.media_type}:${match.typeEnrichment.id}`;
    if (match?.upc) return `upc:${match.upc}`;
    return `${String(match?.normalizedTitle || match?.title || '').toLowerCase()}|${String(match?.release_date || match?.year || '')}`;
  };

  const mergeLookupMatches = (...groups) => {
    const merged = new Map();
    for (const group of groups) {
      for (const match of group || []) {
        const key = buildLookupMatchKey(match);
        if (!merged.has(key)) {
          merged.set(key, {
            ...match,
            lookupSources: Array.from(new Set(match?.lookupSources || []))
          });
          continue;
        }
        const current = merged.get(key);
        merged.set(key, {
          ...current,
          ...match,
          tmdb: current.tmdb || match.tmdb || null,
          book: current.book || match.book || null,
          typeEnrichment: current.typeEnrichment || match.typeEnrichment || null,
          typeDetails: {
            ...(current.typeDetails || {}),
            ...(match.typeDetails || {})
          },
          lookupSources: Array.from(new Set([...(current.lookupSources || []), ...(match.lookupSources || [])]))
        });
      }
    }
    return Array.from(merged.values());
  };

  const normalizeLookupTitleForCompare = (value) =>
    String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();

  const resolveLookupMatchTitle = (match) =>
    match?.typeEnrichment?.title || match?.book?.title || match?.normalizedTitle || match?.tmdb?.title || match?.title || '';

  const resolveLookupMatchYear = (match) =>
    match?.typeEnrichment?.year ||
    match?.book?.year ||
    match?.tmdb?.release_year ||
    (match?.tmdb?.release_date ? Number(String(match.tmdb.release_date).slice(0, 4)) : null) ||
    (match?.release_date ? Number(String(match.release_date).slice(0, 4)) : null) ||
    (match?.year ? Number(match.year) : null) ||
    null;

  const mergeLookupCandidateData = (baseMatch, enrichmentMatch) => ({
    ...baseMatch,
    ...enrichmentMatch,
    upc: baseMatch?.upc || enrichmentMatch?.upc || null,
    tmdb: enrichmentMatch?.tmdb || baseMatch?.tmdb || null,
    book: enrichmentMatch?.book || baseMatch?.book || null,
    typeEnrichment: enrichmentMatch?.typeEnrichment || baseMatch?.typeEnrichment || null,
    typeDetails: {
      ...(baseMatch?.typeDetails || {}),
      ...(enrichmentMatch?.typeDetails || {})
    },
    lookupSources: Array.from(new Set([...(baseMatch?.lookupSources || []), ...(enrichmentMatch?.lookupSources || [])]))
  });

  const pickBestTitleEnrichmentMatch = (baseMatch, enrichmentMatches) => {
    if (!Array.isArray(enrichmentMatches) || enrichmentMatches.length === 0) return null;
    const baseTitle = normalizeLookupTitleForCompare(resolveLookupMatchTitle(baseMatch));
    const baseYear = resolveLookupMatchYear(baseMatch);

    const exact = enrichmentMatches.find(
      (candidate) =>
        normalizeLookupTitleForCompare(resolveLookupMatchTitle(candidate)) === baseTitle &&
        (!baseYear || !resolveLookupMatchYear(candidate) || resolveLookupMatchYear(candidate) === baseYear)
    );
    if (exact) return exact;

    const sameTitle = enrichmentMatches.find(
      (candidate) => normalizeLookupTitleForCompare(resolveLookupMatchTitle(candidate)) === baseTitle
    );
    if (sameTitle) return sameTitle;

    return enrichmentMatches[0] || null;
  };

  const formatLookupSourceLabel = (source) => {
    if (source === 'identifier') return 'Identifier';
    if (source === 'title') return 'Title';
    return source;
  };

  const resolveLookupProviderLabel = (match) => {
    if (match?.tmdb) return 'TMDB';
    if (match?.book) return 'Google Books';
    if (isComic && match?.typeEnrichment) return match.typeEnrichment.provider === 'comicvine' ? 'Comic Vine' : 'Metron';
    if (isAudio && match?.typeEnrichment) return 'Discogs';
    if (isGame && match?.typeEnrichment) return 'Game Search';
    if ((match?.lookupSources || []).includes('identifier')) return 'Identifier';
    return '';
  };

  const buildAppliedLookupSummary = (match) => ({
    title: resolveLookupMatchTitle(match) || String(form.title || '').trim() || 'Matched title',
    identifier: String(match?.upc || '').trim() || resolveLookupIdentifier(),
    sourceLabels: Array.from(new Set((match?.lookupSources || []).map(formatLookupSourceLabel))),
    provider: resolveLookupProviderLabel(match)
  });

  const clearAppliedLookupSummary = () => {
    patchLookupPanel({ appliedSummary: null, expanded: true, error: null });
  };

  const lookupByIdentifier = async (identifier) => {
    const data = await apiCall('post', '/media/lookup-upc', { upc: identifier, mediaType: form.media_type });
    return annotateLookupMatches(data.matches || [], 'identifier');
  };

  const lookupByTitle = async (title) => {
    if (isMovieOrTv) {
      const matches = await apiCall('post', '/media/search-tmdb', {
        title,
        year: resolveLookupYear(),
        mediaType: inferTmdbSearchType(form.media_type)
      });
      return annotateLookupMatches(
        (matches || []).map((row) => ({
          title: row?.title || row?.name || '',
          normalizedTitle: row?.title || row?.name || '',
          description: row?.overview || '',
          image: row?.poster_path || null,
          tmdb: row
        })),
        'title'
      );
    }

    if (isBook) {
      const data = await apiCall('post', '/media/enrich/book/search', {
        title,
        author: String(form.book_author || '').trim()
      });
      return annotateLookupMatches(
        (data?.matches || []).map((row) => ({
          mediaTypeGuess: 'book',
          title: row?.title || '',
          normalizedTitle: row?.title || '',
          description: row?.overview || '',
          image: row?.poster_path || null,
          book: row,
          typeDetails: row?.type_details || {}
        })),
        'title'
      );
    }

    if (isComic) {
      const data = await apiCall('post', '/media/enrich/comic/search', { title, ...(initial.id ? { mediaId: initial.id } : {}) });
      return annotateLookupMatches(
        (data?.matches || []).map((row) => ({
          title: row?.title || '',
          normalizedTitle: row?.title || '',
          description: row?.overview || '',
          image: row?.poster_path || null,
          typeEnrichment: row,
          typeDetails: row?.type_details || {}
        })),
        'title'
      );
    }

    if (isAudio) {
      const data = await apiCall('post', '/media/enrich/audio/search', {
        title,
        artist: String(form.audio_artist || '').trim()
      });
      return annotateLookupMatches(
        (data?.matches || []).map((row) => ({
          title: row?.title || '',
          normalizedTitle: row?.title || '',
          description: row?.overview || '',
          image: row?.poster_path || null,
          typeEnrichment: row,
          typeDetails: row?.type_details || {}
        })),
        'title'
      );
    }

    if (isGame) {
      const data = await apiCall('post', '/media/enrich/game/search', { title });
      return annotateLookupMatches(
        (data?.matches || []).map((row) => ({
          title: row?.title || '',
          normalizedTitle: row?.title || '',
          description: row?.overview || '',
          image: row?.poster_path || null,
          typeEnrichment: row,
          typeDetails: row?.type_details || {}
        })),
        'title'
      );
    }

    return [];
  };

  const enrichIdentifierSelection = async (match) => {
    const lookupSources = match?.lookupSources || [];
    if (!lookupSources.includes('identifier') || lookupSources.includes('title')) {
      return match;
    }
    if (match?.tmdb || match?.book || match?.typeEnrichment) {
      return match;
    }

    const selectedTitle = String(resolveLookupMatchTitle(match) || '').trim();
    if (!selectedTitle) return match;

    try {
      const enrichmentMatches = await lookupByTitle(selectedTitle);
      const bestMatch = pickBestTitleEnrichmentMatch(match, enrichmentMatches);
      return bestMatch ? mergeLookupCandidateData(match, bestMatch) : match;
    } catch (_error) {
      return match;
    }
  };

  const runUniversalLookup = async (options = {}) => {
    const { identifierOverride = null, forceIdentifierOnly = false, silent = false } = options;
    const title = forceIdentifierOnly ? '' : resolveLookupTitle();
    const identifier = resolveLookupIdentifier(identifierOverride);

    if (!title && !identifier) {
      if (silent) {
        patchLookupPanel({ matches: [], error: null });
      } else {
        notify('Enter a title or identifier first', 'error');
      }
      return;
    }

    if (silent && title && title.length < 2 && !identifier) {
      patchLookupPanel({ matches: [], error: null });
      return;
    }

    patchLookupPanel({
      loading: true,
      matches: [],
      error: null,
      expanded: true
    });

    try {
      const titleOnly = Boolean(title) && !identifier;
      const identifierOnly = Boolean(identifier) && (!title || forceIdentifierOnly);
      const dualSource = Boolean(title) && Boolean(identifier) && !forceIdentifierOnly;
      let matches = [];

      if (dualSource) {
        const [titleResult, identifierResult] = await Promise.allSettled([lookupByTitle(title), lookupByIdentifier(identifier)]);
        const fulfilledGroups = [titleResult, identifierResult]
          .filter((result) => result.status === 'fulfilled')
          .map((result) => result.value || []);
        const rejected = [titleResult, identifierResult].filter((result) => result.status === 'rejected').map((result) => result.reason);

        matches = mergeLookupMatches(...fulfilledGroups);
        if (rejected.length) {
          const payload = rejected[0]?.response?.data || null;
          if (payload) patchLookupPanel({ error: payload });
        }
      } else if (identifierOnly) {
        matches = await lookupByIdentifier(identifier);
      } else if (titleOnly) {
        matches = await lookupByTitle(title);
      }

      patchLookupPanel({ matches });

      if (!matches.length) {
        if (!silent) notify('No matches found', 'error');
        return;
      }

      if (dualSource) {
        if (!silent) {
          const sharedMatches = matches.filter((match) => (match.lookupSources || []).length > 1).length;
          if (sharedMatches > 0) {
            notify(`Found ${matches.length} matches across title and identifier search`);
          } else {
            notify('Showing title and identifier matches together');
          }
        }
        return;
      }

      if (!silent) notify(matches.length === 1 ? 'Found 1 match' : `Found ${matches.length} matches`);
    } catch (e) {
      const payload = e?.response?.data || null;
      patchLookupPanel({ error: payload });
      if (!silent) notify(payload?.error || payload?.detail || 'Lookup failed', 'error');
    } finally {
      patchLookupPanel({ loading: false });
    }
  };

  useEffect(() => {
    if (!canUniversalLookup || !lookupPanelExpanded) return undefined;
    const timer = window.setTimeout(() => {
      runUniversalLookup({ silent: true });
    }, 500);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    canUniversalLookup,
    lookupPanelExpanded,
    form.media_type,
    form.title,
    form.original_title,
    form.year,
    form.release_date,
    form.upc,
    bookIdentifierInput,
    comicIdentifierInput
  ]);

  const handleBookIdentifierChange = (value) => {
    const raw = String(value || '').toUpperCase();
    const normalized = normalizeBarcodeInput(raw);
    const normalizedIsbn = normalizeIsbnCandidate(raw);
    const barcodeCandidate =
      inferBookBarcodeIdentifier(normalized) || (isLikelyRetailBookBarcode(normalized) ? normalized.replace(/\D+/g, '') : '');
    setBookIdentifierInput(raw);
    set({
      book_isbn: normalizedIsbn || '',
      upc: barcodeCandidate || ''
    });
    setBookCaptureState(null);
  };

  const handleComicIdentifierChange = (value) => {
    const raw = String(value || '').toUpperCase();
    const normalizedIsbn = normalizeIsbnCandidate(raw);
    const digits = normalizeBarcodeInput(raw).replace(/\D+/g, '');
    let barcodeBase = '';
    let barcodeAddon = '';

    if (!normalizedIsbn) {
      if (digits.length >= 17) {
        barcodeBase = digits.slice(0, 12);
        barcodeAddon = digits.slice(12, 17);
      } else if (digits.length >= 14) {
        barcodeBase = digits.slice(0, 12);
        barcodeAddon = digits.slice(12, 14);
      } else if (digits.length >= 12) {
        barcodeBase = digits.slice(0, 12);
      } else {
        barcodeBase = digits;
      }
    }

    setComicIdentifierInput(raw);
    set({
      book_isbn: normalizedIsbn || '',
      upc: barcodeBase || '',
      comic_barcode_addon: barcodeAddon || ''
    });
  };

  const resolveCapturedLookupValue = async (file, detectedCode = '', barcodeBoundingBox = null) => {
    const normalizedDetected = normalizeBarcodeInput(detectedCode);
    let ocrCandidates = { isbnCandidates: [], strictIsbnCandidates: [], labeledIsbnCandidates: [], upcCandidates: [], asinCandidates: [] };
    const shouldTryOcr = isBook && !inferBookBarcodeIdentifier(normalizedDetected);

    if (shouldTryOcr) {
      try {
        ocrCandidates = await extractIdentifierCandidatesFromFile(file, { boundingBox: barcodeBoundingBox });
      } catch (_) {
        // OCR is a best-effort fallback for books, not a hard dependency.
      }
    }

    const trustedRecoveredIsbn = isBook
      ? ocrCandidates.labeledIsbnCandidates?.[0] ||
        ocrCandidates.strictIsbnCandidates?.[0] ||
        inferBookBarcodeIdentifier(normalizedDetected)
      : '';
    const inferredBookIsbn = trustedRecoveredIsbn;
    const lookupValue = inferredBookIsbn || normalizedDetected || ocrCandidates.upcCandidates?.[0] || '';
    const shouldDeferAmbiguousBookLookup = Boolean(
      isBook && normalizedDetected && isLikelyRetailBookBarcode(normalizedDetected) && !inferredBookIsbn
    );

    return {
      normalizedDetected,
      inferredBookIsbn,
      lookupValue,
      shouldDeferAmbiguousBookLookup
    };
  };

  const handleLookupCapture = async (event) => {
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    if (!file) return;
    setLookupCaptureLoading(true);
    try {
      let detected = '';
      let barcodeBoundingBox = null;
      try {
        const payload = await detectBarcodeCapturePayloadFromFile(file);
        detected = normalizeBarcodeInput(payload?.code || '');
        barcodeBoundingBox = payload?.boundingBox || null;
      } catch (error) {
        if (error?.message !== 'not-found') throw error;
      }

      const { normalizedDetected, inferredBookIsbn, lookupValue, shouldDeferAmbiguousBookLookup } = await resolveCapturedLookupValue(
        file,
        detected,
        barcodeBoundingBox
      );
      if (!lookupValue) {
        throw new Error('not-found');
      }
      set({
        upc: normalizedDetected || lookupValue,
        ...(inferredBookIsbn ? { book_isbn: inferredBookIsbn } : {})
      });
      if (isBook) {
        setBookCaptureState({
          tone: shouldDeferAmbiguousBookLookup ? 'warning' : inferredBookIsbn ? 'success' : 'info',
          source: 'Photo',
          heading: shouldDeferAmbiguousBookLookup
            ? 'Retail barcode captured'
            : inferredBookIsbn
              ? 'ISBN recovered from photo'
              : 'Barcode captured',
          detail: shouldDeferAmbiguousBookLookup
            ? 'We saw the store barcode, but not a trustworthy ISBN from the still image.'
            : inferredBookIsbn
              ? 'We recovered a book identifier from the still image and will prefer that for lookup.'
              : 'The captured identifier can be used for lookup.',
          capturedBarcode: normalizedDetected || '',
          recoveredIsbn: inferredBookIsbn || '',
          nextStep: shouldDeferAmbiguousBookLookup
            ? 'Try another photo with the ISBN line fully visible, or type the ISBN manually in the field beside the retail barcode.'
            : 'ISBN is the best match key for books. You can still adjust either field before saving.'
        });
      }
      if (shouldDeferAmbiguousBookLookup) {
        notify(
          'Captured a retail book barcode, but no ISBN was recovered from the frame. Use Photo for sharper OCR or type the ISBN to avoid ambiguous matches.',
          'error'
        );
        return;
      }
      notify(inferredBookIsbn ? `Recovered book identifier ${inferredBookIsbn}` : `Captured barcode ${lookupValue}`);
      if (canIdentifierLookup) {
        await runUniversalLookup({ identifierOverride: lookupValue, forceIdentifierOnly: true });
      }
    } catch (error) {
      const reason = error?.message;
      if (reason === 'unsupported') {
        notify('This browser could capture the image, but barcode decoding is not available yet. Enter the UPC manually instead.', 'error');
      } else if (reason === 'not-found') {
        notify('No barcode was detected in that image. Try a clearer photo or enter the UPC manually.', 'error');
      } else {
        notify('Barcode capture failed. Enter the UPC manually instead.', 'error');
      }
    } finally {
      setLookupCaptureLoading(false);
    }
  };

  const applyLookupResult = async (match) => {
    const resolvedMatch = await enrichIdentifierSelection(match);
    const notifyIfOverviewClamped = (incomingOverview, appliedOverview) => {
      if (
        typeof incomingOverview === 'string' &&
        incomingOverview.trim().length > OVERVIEW_MAX_LENGTH &&
        appliedOverview.length <= OVERVIEW_MAX_LENGTH
      ) {
        notify('Provider overview was truncated to fit the save limit');
      }
    };
    const guessedBook = resolvedMatch?.mediaTypeGuess === 'book' || Boolean(resolvedMatch?.book);
    if (guessedBook) {
      const book = resolvedMatch?.book || null;
      const bookTypeDetails = book?.type_details || {};
      const preferredCapturedIsbn = String(form.book_isbn || '').trim();
      const nextOverview = clampOverviewText(book?.overview || resolvedMatch?.description || form.overview);
      set({
        media_type: 'book',
        title: book?.title || resolvedMatch?.normalizedTitle || resolvedMatch?.title || form.title,
        release_date: book?.release_date || form.release_date,
        year: book?.year ? String(book.year) : form.year,
        overview: nextOverview,
        genre: book?.genre || form.genre,
        owned_formats: sortOwnedFormats(
          'book',
          normalizeOwnedFormats('book', form.owned_formats, resolvedMatch?.typeDetails?.format || form.format || 'paperback')
        ),
        poster_path: book?.poster_path || resolvedMatch?.image || form.poster_path,
        upc: resolvedMatch?.upc || form.upc,
        book_isbn: preferredCapturedIsbn || bookTypeDetails?.isbn || resolvedMatch?.typeDetails?.isbn || form.book_isbn,
        book_author: bookTypeDetails?.author || resolvedMatch?.typeDetails?.author || form.book_author,
        book_publisher: bookTypeDetails?.publisher || resolvedMatch?.typeDetails?.publisher || form.book_publisher,
        book_edition: bookTypeDetails?.edition || resolvedMatch?.typeDetails?.format || form.book_edition
      });
      patchLookupPanel({
        error: null,
        appliedSummary: buildAppliedLookupSummary(resolvedMatch),
        expanded: false
      });
      notifyIfOverviewClamped(book?.overview || resolvedMatch?.description || '', nextOverview);
      notify('Lookup data applied');
      return;
    }

    const typeEnrichment = resolvedMatch?.typeEnrichment || null;
    if (isComic && typeEnrichment) {
      if (initial.id && typeEnrichment.provider === 'comicvine' && typeEnrichment.comicVineIdentity?.status !== 'linked') {
        patchLookupPanel({ error: { error: 'Use title lookup on this comic to check its Comic Vine identity before applying metadata.' } });
        return;
      }
      const nextOverview = clampOverviewText(typeEnrichment.overview || resolvedMatch?.description || form.overview);
      set({
        title: typeEnrichment.title || resolvedMatch?.normalizedTitle || resolvedMatch?.title || form.title,
        year: typeEnrichment.year ? String(typeEnrichment.year) : form.year,
        release_date: typeEnrichment.release_date || form.release_date,
        genre: typeEnrichment.genre || form.genre,
        overview: nextOverview,
        poster_path: typeEnrichment.poster_path || resolvedMatch?.image || form.poster_path,
        upc: resolvedMatch?.upc || form.upc,
        book_author: typeEnrichment.type_details?.author || form.book_author,
        book_publisher: typeEnrichment.type_details?.publisher || resolvedMatch?.typeDetails?.publisher || form.book_publisher,
        book_isbn: typeEnrichment.type_details?.isbn || resolvedMatch?.typeDetails?.isbn || form.book_isbn,
        book_edition: typeEnrichment.type_details?.edition || form.book_edition,
        comic_series: typeEnrichment.type_details?.series || resolvedMatch?.typeDetails?.series || form.comic_series,
        comic_issue_number: typeEnrichment.type_details?.issue_number || form.comic_issue_number,
        comic_volume: typeEnrichment.type_details?.volume || form.comic_volume,
        comic_writer: typeEnrichment.type_details?.writer || form.comic_writer,
        comic_artist: typeEnrichment.type_details?.artist || form.comic_artist,
        comic_inker: typeEnrichment.type_details?.inker || form.comic_inker,
        comic_colorist: typeEnrichment.type_details?.colorist || form.comic_colorist,
        comic_cover_date: typeEnrichment.type_details?.cover_date || form.comic_cover_date,
        comic_provider_issue_id:
          typeEnrichment.provider === 'comicvine'
            ? form.comic_provider_issue_id
            : typeEnrichment.type_details?.provider_issue_id || typeEnrichment.id || form.comic_provider_issue_id,
        comic_barcode_addon: typeEnrichment.type_details?.barcode_addon || form.comic_barcode_addon
      });
      patchLookupPanel({
        error: null,
        appliedSummary: buildAppliedLookupSummary(resolvedMatch),
        expanded: false
      });
      notifyIfOverviewClamped(typeEnrichment.overview || resolvedMatch?.description || '', nextOverview);
      notify('Lookup data applied');
      return;
    }

    if (isAudio && typeEnrichment) {
      const nextOverview = clampOverviewText(typeEnrichment.overview || resolvedMatch?.description || form.overview);
      set({
        title: typeEnrichment.title || resolvedMatch?.normalizedTitle || resolvedMatch?.title || form.title,
        year: typeEnrichment.year ? String(typeEnrichment.year) : form.year,
        release_date: typeEnrichment.release_date || form.release_date,
        genre: typeEnrichment.genre || form.genre,
        overview: nextOverview,
        poster_path: typeEnrichment.poster_path || resolvedMatch?.image || form.poster_path,
        upc: resolvedMatch?.upc || form.upc,
        audio_artist: typeEnrichment.type_details?.artist || form.audio_artist,
        audio_album: typeEnrichment.type_details?.album || typeEnrichment.title || form.audio_album || form.title,
        audio_track_count: typeEnrichment.type_details?.track_count
          ? String(typeEnrichment.type_details.track_count)
          : form.audio_track_count
      });
      patchLookupPanel({
        error: null,
        appliedSummary: buildAppliedLookupSummary(resolvedMatch),
        expanded: false
      });
      notifyIfOverviewClamped(typeEnrichment.overview || resolvedMatch?.description || '', nextOverview);
      notify('Lookup data applied');
      return;
    }

    if (isGame && typeEnrichment) {
      const nextOverview = clampOverviewText(typeEnrichment.overview || resolvedMatch?.description || form.overview);
      set({
        title: typeEnrichment.title || resolvedMatch?.normalizedTitle || resolvedMatch?.title || form.title,
        year: typeEnrichment.year ? String(typeEnrichment.year) : form.year,
        release_date: typeEnrichment.release_date || form.release_date,
        genre: typeEnrichment.genre || form.genre,
        overview: nextOverview,
        poster_path: typeEnrichment.poster_path || resolvedMatch?.image || form.poster_path,
        upc: resolvedMatch?.upc || form.upc,
        game_platform: typeEnrichment.type_details?.platform || form.game_platform,
        game_developer: typeEnrichment.type_details?.developer || form.game_developer,
        game_region: typeEnrichment.type_details?.region || form.game_region
      });
      patchLookupPanel({
        error: null,
        appliedSummary: buildAppliedLookupSummary(resolvedMatch),
        expanded: false
      });
      notifyIfOverviewClamped(typeEnrichment.overview || resolvedMatch?.description || '', nextOverview);
      notify('Lookup data applied');
      return;
    }

    const tmdb = resolvedMatch.tmdb;
    let details = null;
    if (tmdb?.id) {
      try {
        const tmdbType = tmdb?.tmdb_media_type || inferTmdbSearchType(form.media_type);
        details = await apiCall('get', `/media/tmdb/${tmdb.id}/details?mediaType=${tmdbType}`);
      } catch (_) {
        details = null;
      }
    }
    const genres = Array.isArray(tmdb?.genre_names) ? tmdb.genre_names.join(', ') : '';
    const releaseDate = tmdb?.release_date || '';
    const tmdbType = tmdb?.tmdb_media_type || inferTmdbSearchType(form.media_type);
    const nextOverview = clampOverviewText(tmdb?.overview || resolvedMatch.description || form.overview);
    set({
      title: tmdb?.title || resolvedMatch.title || form.title,
      original_title: tmdb?.original_title || form.original_title,
      release_date: releaseDate || form.release_date,
      year: tmdb?.release_year ? String(tmdb.release_year) : releaseDate ? String(releaseDate).slice(0, 4) : form.year,
      genre: genres || form.genre,
      director: details?.director || form.director,
      cast: details?.cast || form.cast,
      overview: nextOverview,
      tmdb_id: tmdb?.id || form.tmdb_id,
      tmdb_media_type: tmdbType,
      tmdb_url: details?.tmdb_url || (tmdb?.id ? `https://www.themoviedb.org/${tmdbType}/${tmdb.id}` : form.tmdb_url),
      trailer_url: details?.trailer_url || form.trailer_url,
      poster_path: tmdb?.poster_path || resolvedMatch.image || form.poster_path,
      backdrop_path: tmdb?.backdrop_path || form.backdrop_path,
      runtime: details?.runtime || form.runtime,
      upc: resolvedMatch?.upc || form.upc
    });
    patchLookupPanel({
      error: null,
      appliedSummary: buildAppliedLookupSummary(resolvedMatch),
      expanded: false
    });
    notifyIfOverviewClamped(tmdb?.overview || resolvedMatch?.description || '', nextOverview);
    notify('Lookup data applied');
  };

  const uploadCoverImage = async (file) => {
    if (!file) return;
    setCoverUploadLoading(true);
    try {
      const body = new FormData();
      body.append('cover', file);
      const uploaded = await apiCall('post', '/media/upload-cover', body, { headers: { 'Content-Type': 'multipart/form-data' } });
      if (!uploaded?.path) throw new Error('Cover upload did not return a path');
      set({ poster_path: uploaded.path });
      notify('Cover image applied');
    } catch (e) {
      notify(e.response?.data?.error || e.message || 'Cover upload failed', 'error');
    } finally {
      setCoverUploadLoading(false);
    }
  };

  const handleCoverImageSelection = async (event) => {
    const file = event.target.files?.[0] || null;
    event.target.value = '';
    if (!file) return;
    await uploadCoverImage(file);
  };

  const applySignatureChange = ({ owner, signatures }) => {
    const media = owner || {};
    set({
      signatures: Array.isArray(signatures) ? signatures : media.signatures || [],
      signed_by: media.signed_by || '',
      signed_role: media.signed_role || '',
      signed_on: normalizeDateInput(media.signed_on),
      signed_at: media.signed_at || '',
      signed_proof_path: media.signed_proof_path || ''
    });
    notify('Signature records updated');
  };

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      const parsedTvSeasons = tvSeasonsText
        .split(',')
        .map((v) => Number(String(v).trim()))
        .filter((n) => Number.isInteger(n) && n > 0 && n <= 999);
      const typeDetails =
        form.media_type === 'book'
          ? {
              author: form.book_author || null,
              isbn: form.book_isbn || null,
              publisher: form.book_publisher || null,
              edition: form.book_edition || null
            }
          : form.media_type === 'movie'
            ? {
                edition: String(form.movie_edition || '').trim() || 'Theatrical'
              }
            : form.media_type === 'comic_book'
              ? {
                  author: form.book_author || null,
                  isbn: form.book_isbn || null,
                  publisher: form.book_publisher || null,
                  edition: form.book_edition || null,
                  series: form.comic_series || null,
                  issue_number: form.comic_issue_number || null,
                  volume: form.comic_volume || null,
                  writer: form.comic_writer || null,
                  artist: form.comic_artist || null,
                  inker: form.comic_inker || null,
                  colorist: form.comic_colorist || null,
                  cover_date: form.comic_cover_date || null,
                  provider_issue_id: form.comic_provider_issue_id || null,
                  barcode_addon: form.comic_barcode_addon || null
                }
              : form.media_type === 'audio'
                ? {
                    artist: form.audio_artist || null,
                    album: form.audio_album || null,
                    track_count: form.audio_track_count ? Number(form.audio_track_count) : null
                  }
                : form.media_type === 'game'
                  ? {
                      platform: form.game_platform || null,
                      developer: form.game_developer || null,
                      region: form.game_region || null
                    }
                  : null;
      const primaryTitle = resolvePrimaryTitle();
      const rawOriginalTitle = String(form.original_title || '').trim();
      const payload = {
        media_type: form.media_type,
        title: primaryTitle,
        original_title: isMovieOrTv && rawOriginalTitle && rawOriginalTitle !== primaryTitle ? rawOriginalTitle : null,
        release_date: normalizeDateInput(form.release_date) || null,
        year: form.year ? Number(form.year) : null,
        owned_formats: sortOwnedFormats(form.media_type, form.owned_formats || []),
        genre: String(form.genre || '').trim() || null,
        director: isMovieOrTv ? String(form.director || '').trim() || null : null,
        cast: isMovieOrTv ? String(form.cast || '').trim() || null : null,
        rating: isMovieOrTv ? (form.rating ? Number(form.rating) : null) : null,
        user_rating: form.user_rating ? Number(form.user_rating) : null,
        runtime: isMovieOrTv ? (form.runtime ? Number(form.runtime) : null) : null,
        upc: String(form.upc || '').trim() || null,
        location: String(form.location || '').trim() || null,
        notes: String(form.notes || '').trim() || null,
        overview: clampOverviewText(form.overview) || null,
        tmdb_id: isMovieOrTv ? (form.tmdb_id ? Number(form.tmdb_id) : null) : null,
        tmdb_media_type: isMovieOrTv ? form.tmdb_media_type || null : null,
        tmdb_url: form.tmdb_url ? String(form.tmdb_url).trim() || null : null,
        trailer_url: isMovieOrTv ? (form.trailer_url ? String(form.trailer_url).trim() || null : null) : null,
        poster_path: form.poster_path ? String(form.poster_path).trim() || null : null,
        backdrop_path: isMovieOrTv ? (form.backdrop_path ? String(form.backdrop_path).trim() || null : null) : null,
        signed_by: form.signed_by ? String(form.signed_by).trim() || null : null,
        signed_role: form.signed_role || null,
        signed_on: normalizeDateInput(form.signed_on) || null,
        signed_at: form.signed_at ? String(form.signed_at).trim() || null : null,
        signed_proof_path: form.signed_proof_path ? String(form.signed_proof_path).trim() || null : null,
        type_details: typeDetails
      };

      if (['tv_series', 'tv_episode'].includes(form.media_type)) {
        payload.season_number = form.season_number ? Number(form.season_number) : null;
        payload.episode_number = form.episode_number ? Number(form.episode_number) : null;
        payload.episode_title = String(form.episode_title || '').trim() || null;
        payload.network = String(form.network || '').trim() || null;
      }

      const saved = await onSave(payload);
      if (form.media_type === 'tv_series' && saved?.id && parsedTvSeasons.length > 0) {
        await apiCall('put', `/media/${saved.id}/tv-seasons`, { seasons: parsedTvSeasons });
      }
    } catch (e2) {
      notify(formatApiError(e2, 'Save failed'), 'error');
    } finally {
      setSaving(false);
    }
  };

  const lookupSummary = appliedLookupSummary || {
    title: resolveLookupTitle() || 'Search title or identifier',
    identifier: resolveLookupIdentifier(),
    sourceLabels: [],
    provider: ''
  };
  const lookupSummaryMeta = [
    ...(lookupSummary.sourceLabels || []),
    lookupSummary.provider || '',
    lookupSummary.identifier ? `ID ${lookupSummary.identifier}` : ''
  ].filter(Boolean);
  const searchActionLabel = form.id || appliedLookupSummary ? 'Search again' : 'Search';
  const showLookupOverlay = Boolean(
    canUniversalLookup && lookupPanelExpanded && lookupOverlayTop !== null && (lookupMatches.length > 0 || lookupError)
  );

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 px-6 py-4 border-b border-edge shrink-0">
        <button onClick={onCancel} className="btn-icon btn-sm">
          <Icons.ChevronLeft />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="text-xl font-semibold leading-tight text-ink truncate">{title}</h2>
        </div>
        {canConvertToCollection && (
          <button
            type="button"
            onClick={async () => {
              if (window.confirm('Convert this title to a collection? This removes the title entry and creates a collection.')) {
                try {
                  await onConvertToCollection();
                  notify('Converted to collection');
                } catch (err) {
                  notify(err?.response?.data?.error || 'Convert to collection failed', 'error');
                }
              }
            }}
            className="btn-secondary btn-sm"
          >
            Convert to Collection
          </button>
        )}
        {onDelete && (
          <button
            onClick={() => {
              if (window.confirm('Delete this item?')) onDelete();
            }}
            className="btn-danger btn-sm"
          >
            <Icons.Trash />
            Delete
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto scroll-area">
        <div className="p-6 space-y-6 pb-32">
          <SectionTabs
            tabs={editorTabs}
            activeId={activeEditorTab}
            onChange={setActiveEditorTab}
            showIndex
            stretch
            ariaLabel="Editor steps"
            idBase="media-editor-steps"
          />

          <div className="space-y-4 border-t border-edge/60 pt-3">
            <SectionTabPanel activeId={activeEditorTab} tabKey="core" idBase="media-editor-steps">
              <>
                <SectionTabs
                  tabs={ENTRY_MEDIA_TABS.map((tab) => ({ id: tab.value, label: tab.label }))}
                  activeId={activeMediaTypeTab}
                  onChange={handleMediaTypeChange}
                  ariaLabel="Media types"
                  className="pb-1"
                  listClassName="lg:max-w-[34rem]"
                  idBase="media-type-tabs"
                  semantics="buttons"
                />

                <div className="relative">
                  {canUniversalLookup && (
                    <div className="border-b border-edge/60 pb-4" ref={lookupPanelMeasureRef}>
                      {lookupPanelExpanded ? (
                        <div className="space-y-4 pt-3" aria-label="Search panel">
                          <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                            <LabeledField
                              label={isAudio ? 'Album Title' : 'Title'}
                              className={canIdentifierLookup ? 'md:col-span-7' : 'md:col-span-12'}
                            >
                              <input
                                className="input min-w-0"
                                placeholder={form.media_type === 'movie' ? 'Movie title' : isAudio ? 'Album title' : 'Title'}
                                value={form.title}
                                onChange={(e) => set({ title: e.target.value })}
                              />
                            </LabeledField>

                            {canIdentifierLookup && (
                              <LabeledField label={isBook ? 'ISBN / UPC' : isComic ? 'ISBN / UPC' : 'Identifier'} className="md:col-span-5">
                                {isBook ? (
                                  <div className="flex flex-wrap gap-2 md:flex-nowrap">
                                    <input
                                      className="input min-w-0 flex-1 font-mono"
                                      placeholder="055357275X, 9780553572755, or 012345678901"
                                      value={bookIdentifierInput}
                                      onChange={(e) => handleBookIdentifierChange(e.target.value)}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => lookupCaptureInputRef.current?.click()}
                                      disabled={lookupCaptureLoading}
                                      className="btn-secondary btn-sm shrink-0 min-w-[76px]"
                                    >
                                      {lookupCaptureLoading ? (
                                        <Spinner size={14} />
                                      ) : (
                                        <>
                                          <Icons.Camera />
                                          Scan
                                        </>
                                      )}
                                    </button>
                                  </div>
                                ) : isComic ? (
                                  <div className="flex flex-wrap gap-2 md:flex-nowrap">
                                    <input
                                      className="input min-w-0 flex-1 font-mono"
                                      placeholder="012345678901 01 or 9781565048010"
                                      value={comicIdentifierInput}
                                      onChange={(e) => handleComicIdentifierChange(e.target.value)}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => lookupCaptureInputRef.current?.click()}
                                      disabled={lookupCaptureLoading}
                                      className="btn-secondary btn-sm shrink-0 min-w-[76px]"
                                    >
                                      {lookupCaptureLoading ? (
                                        <Spinner size={14} />
                                      ) : (
                                        <>
                                          <Icons.Camera />
                                          Scan
                                        </>
                                      )}
                                    </button>
                                  </div>
                                ) : (
                                  <div className="flex flex-wrap gap-2 md:flex-nowrap">
                                    <input
                                      className="input min-w-0 flex-1 font-mono"
                                      placeholder="012345678901"
                                      value={form.upc}
                                      onChange={(e) => set({ upc: normalizeBarcodeInput(e.target.value) })}
                                    />
                                    <button
                                      type="button"
                                      onClick={() => lookupCaptureInputRef.current?.click()}
                                      disabled={lookupCaptureLoading}
                                      className="btn-secondary btn-sm shrink-0 min-w-[76px]"
                                    >
                                      {lookupCaptureLoading ? (
                                        <Spinner size={14} />
                                      ) : (
                                        <>
                                          <Icons.Camera />
                                          Scan
                                        </>
                                      )}
                                    </button>
                                  </div>
                                )}
                              </LabeledField>
                            )}
                          </div>

                          {isBook && <BookCaptureStatusCard state={bookCaptureState} />}

                          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-edge/60 pt-3">
                            <div className="text-sm text-ghost">Matches update from title or identifier.</div>
                            <div className="flex flex-wrap gap-2">
                              {appliedLookupSummary ? (
                                <button type="button" onClick={clearAppliedLookupSummary} className="btn-secondary btn-sm">
                                  Clear match
                                </button>
                              ) : null}
                            </div>
                          </div>

                          <input
                            ref={lookupCaptureInputRef}
                            type="file"
                            accept="image/*"
                            className="hidden"
                            onChange={handleLookupCapture}
                          />
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-3" aria-label="Search summary">
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium text-ink">{lookupSummary.title}</p>
                            {lookupSummaryMeta.length > 0 ? (
                              <p className="mt-1 text-xs text-ghost">{lookupSummaryMeta.join(' · ')}</p>
                            ) : null}
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {appliedLookupSummary ? (
                              <button type="button" onClick={clearAppliedLookupSummary} className="btn-secondary btn-sm">
                                Clear match
                              </button>
                            ) : null}
                            <button type="button" onClick={() => patchLookupPanel({ expanded: true })} className="btn-secondary btn-sm">
                              {searchActionLabel}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col gap-5 pt-3 lg:flex-row lg:items-start">
                    <div className="w-full shrink-0 lg:w-32 xl:w-28">
                      <div className="space-y-3">
                        <button
                          type="button"
                          onClick={() => coverImageInputRef.current?.click()}
                          disabled={coverUploadLoading}
                          className="poster relative w-full overflow-hidden rounded-md border border-edge bg-panel text-left transition-colors hover:border-muted disabled:cursor-not-allowed"
                        >
                          {posterUrl(form.poster_path) ? (
                            <img src={posterUrl(form.poster_path)} alt="poster" className="absolute inset-0 w-full h-full object-cover" />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center text-ghost">
                              <Icons.Film />
                            </div>
                          )}
                          <div className="absolute inset-x-0 bottom-0 border-t border-edge bg-panel/95 p-3">
                            <p className="text-sm font-medium text-ink">{form.poster_path ? 'Replace cover' : 'Add cover'}</p>
                            {!form.poster_path ? <p className="text-[11px] leading-4 text-dim">Photo library, camera, or file</p> : null}
                          </div>
                        </button>
                        {form.poster_path ? (
                          <button
                            type="button"
                            onClick={() => set({ poster_path: '' })}
                            disabled={coverUploadLoading}
                            className="btn-secondary btn-sm w-full text-err"
                          >
                            <Icons.Trash />
                            Remove cover
                          </button>
                        ) : null}
                      </div>
                    </div>

                    <div className="min-w-0 flex-1 space-y-4 xl:max-w-[28rem] 2xl:max-w-[30rem]">
                      {isMovieOrTv && (
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                          <LabeledField label="Original Title" className="md:col-span-12">
                            <input
                              className="input"
                              value={form.original_title}
                              onChange={(e) => set({ original_title: e.target.value })}
                            />
                          </LabeledField>
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                        {(isMovieOrTv || isBook || isComic || isAudio || isGame) && (
                          <LabeledField label="Owned Formats" className="md:col-span-12">
                            <OwnedFormatPicker mediaType={form.media_type} value={form.owned_formats || []} onChange={setOwnedFormats} />
                          </LabeledField>
                        )}
                        {!isGame && (
                          <LabeledField
                            label="Year"
                            className={cx('md:col-span-3 xl:col-span-2', isComic && 'md:col-span-2 xl:col-span-2')}
                          >
                            <input
                              className="input"
                              placeholder="2024"
                              value={form.year}
                              onChange={(e) => set({ year: e.target.value })}
                              inputMode="numeric"
                            />
                          </LabeledField>
                        )}
                        {isMovieOrTv && (
                          <LabeledField label="Runtime (min)" className="md:col-span-4 xl:col-span-3">
                            <input
                              className="input"
                              inputMode="numeric"
                              value={form.runtime}
                              onChange={(e) => set({ runtime: e.target.value })}
                            />
                          </LabeledField>
                        )}
                        {form.media_type === 'movie' && (
                          <LabeledField label="Edition" className="md:col-span-2 xl:col-span-3">
                            <input
                              className="input"
                              placeholder="Theatrical"
                              value={form.movie_edition}
                              onChange={(e) => set({ movie_edition: e.target.value })}
                            />
                          </LabeledField>
                        )}
                        {isComic && (
                          <LabeledField label="Issue #" className="md:col-span-3 xl:col-span-2">
                            <input
                              className="input"
                              inputMode="numeric"
                              value={form.comic_issue_number}
                              onChange={(e) => set({ comic_issue_number: e.target.value })}
                            />
                          </LabeledField>
                        )}
                        {isComic && (
                          <LabeledField label="Volume" className="md:col-span-3 xl:col-span-2">
                            <input
                              className="input"
                              inputMode="numeric"
                              value={form.comic_volume}
                              onChange={(e) => set({ comic_volume: e.target.value })}
                            />
                          </LabeledField>
                        )}
                      </div>

                      <input
                        ref={coverImageInputRef}
                        type="file"
                        accept="image/*"
                        onChange={handleCoverImageSelection}
                        className="hidden"
                      />
                    </div>
                  </div>

                  <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2 xl:max-w-[28rem] 2xl:max-w-[30rem]">
                    {isMovieOrTv && (
                      <>
                        <LabeledField label="Genre">
                          <input
                            className="input"
                            placeholder="Action, Drama…"
                            value={form.genre}
                            onChange={(e) => set({ genre: e.target.value })}
                          />
                        </LabeledField>
                        <LabeledField label="Release Date">
                          <input
                            className="input"
                            type="date"
                            value={form.release_date}
                            onChange={(e) => set({ release_date: e.target.value })}
                          />
                        </LabeledField>
                      </>
                    )}

                    {isBook && (
                      <>
                        <LabeledField label="Author">
                          <input className="input" value={form.book_author} onChange={(e) => set({ book_author: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Publisher">
                          <input className="input" value={form.book_publisher} onChange={(e) => set({ book_publisher: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Edition">
                          <input className="input" value={form.book_edition} onChange={(e) => set({ book_edition: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Genre">
                          <input className="input" value={form.genre} onChange={(e) => set({ genre: e.target.value })} />
                        </LabeledField>
                      </>
                    )}

                    {isComic && (
                      <>
                        <LabeledField label="Author">
                          <input className="input" value={form.book_author} onChange={(e) => set({ book_author: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Publisher">
                          <input className="input" value={form.book_publisher} onChange={(e) => set({ book_publisher: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Series">
                          <input className="input" value={form.comic_series} onChange={(e) => set({ comic_series: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Writer">
                          <input className="input" value={form.comic_writer} onChange={(e) => set({ comic_writer: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Artist">
                          <input className="input" value={form.comic_artist} onChange={(e) => set({ comic_artist: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Inker">
                          <input className="input" value={form.comic_inker} onChange={(e) => set({ comic_inker: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Colorist">
                          <input className="input" value={form.comic_colorist} onChange={(e) => set({ comic_colorist: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Cover Date">
                          <input
                            className="input"
                            type="date"
                            value={form.comic_cover_date}
                            onChange={(e) => set({ comic_cover_date: e.target.value })}
                          />
                        </LabeledField>
                      </>
                    )}

                    {isGame && (
                      <>
                        <LabeledField label="Platform">
                          <input className="input" value={form.game_platform} onChange={(e) => set({ game_platform: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Developer">
                          <input className="input" value={form.game_developer} onChange={(e) => set({ game_developer: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Genre">
                          <input className="input" value={form.genre} onChange={(e) => set({ genre: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Release Date">
                          <input
                            className="input"
                            type="date"
                            value={form.release_date}
                            onChange={(e) => set({ release_date: e.target.value })}
                          />
                        </LabeledField>
                      </>
                    )}

                    {isAudio && (
                      <>
                        <LabeledField label="Artist">
                          <input className="input" value={form.audio_artist} onChange={(e) => set({ audio_artist: e.target.value })} />
                        </LabeledField>
                        <LabeledField label="Track Count">
                          <input
                            className="input"
                            inputMode="numeric"
                            value={form.audio_track_count}
                            onChange={(e) => set({ audio_track_count: e.target.value })}
                          />
                        </LabeledField>
                        <LabeledField label="Release Date">
                          <input
                            className="input"
                            type="date"
                            value={form.release_date}
                            onChange={(e) => set({ release_date: e.target.value })}
                          />
                        </LabeledField>
                      </>
                    )}
                    {form.media_type === 'tv_episode' && (
                      <>
                        <LabeledField label="Season">
                          <input
                            className="input"
                            inputMode="numeric"
                            value={form.season_number}
                            onChange={(e) => set({ season_number: e.target.value })}
                          />
                        </LabeledField>
                        <LabeledField label="Episode">
                          <input
                            className="input"
                            inputMode="numeric"
                            value={form.episode_number}
                            onChange={(e) => set({ episode_number: e.target.value })}
                          />
                        </LabeledField>
                        <LabeledField label="Episode Title" className="md:col-span-2">
                          <input className="input" value={form.episode_title} onChange={(e) => set({ episode_title: e.target.value })} />
                        </LabeledField>
                      </>
                    )}

                    {!isMovieOrTv && (
                      <LabeledField label="Your Rating" className="md:col-span-2">
                        <StarRating
                          value={userRatingToStars(form.user_rating)}
                          onChange={(v) => set({ user_rating: starsToUserRating(v) })}
                        />
                      </LabeledField>
                    )}
                  </div>

                  {isMovieOrTv && (
                    <div
                      className={cx(
                        'mt-3 grid grid-cols-1 gap-3 xl:max-w-[28rem] 2xl:max-w-[30rem]',
                        form.media_type === 'tv_series' ? 'md:grid-cols-3' : 'md:grid-cols-2'
                      )}
                    >
                      {form.media_type === 'tv_series' && (
                        <LabeledField label="Owned Seasons">
                          <input
                            className="input"
                            placeholder="1, 2, 3"
                            value={tvSeasonsText}
                            onChange={(e) => setTvSeasonsText(e.target.value)}
                          />
                        </LabeledField>
                      )}
                      <LabeledField label="TMDB Rating">
                        <input
                          className="input"
                          inputMode="decimal"
                          placeholder="0.0 – 10.0"
                          value={form.rating}
                          onChange={(e) => set({ rating: e.target.value })}
                        />
                      </LabeledField>
                      <LabeledField label="Your Rating">
                        <StarRating
                          value={userRatingToStars(form.user_rating)}
                          onChange={(v) => set({ user_rating: starsToUserRating(v) })}
                        />
                      </LabeledField>
                    </div>
                  )}
                  {showLookupOverlay && (
                    <div
                      aria-label="Search results overlay"
                      className="absolute inset-x-0 bottom-0 z-20 overflow-hidden border-t border-edge/60 bg-abyss"
                      style={{ top: `${lookupOverlayTop}px` }}
                    >
                      <div className="h-full overflow-y-auto scroll-area px-1 py-3">
                        {lookupMatches.length > 0 ? (
                          <div>
                            {lookupMatches.map((m, i) => {
                              const title =
                                m?.typeEnrichment?.title || m?.book?.title || m?.normalizedTitle || m.tmdb?.title || m.title || 'Unknown';
                              const providerLabel = resolveLookupProviderLabel(m);
                              const supportingDetail =
                                m?.typeEnrichment?.type_details?.artist ||
                                m?.typeEnrichment?.type_details?.platform ||
                                m?.typeEnrichment?.type_details?.series ||
                                m?.book?.type_details?.author ||
                                m?.typeDetails?.author ||
                                m.description ||
                                '';
                              const thumbnailSrc = posterUrl(resolveLookupThumbnailPath(m));
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => applyLookupResult(m)}
                                  className="flex w-full items-start gap-3 border-b border-edge/60 px-3 py-2 text-left last:border-b-0 hover:bg-panel/50"
                                >
                                  <div
                                    aria-label="Search result thumbnail"
                                    className="relative mt-0.5 h-16 w-11 shrink-0 overflow-hidden rounded-[4px] border border-edge/70 bg-panel"
                                  >
                                    {thumbnailSrc ? (
                                      <img
                                        src={thumbnailSrc}
                                        alt={title}
                                        className="absolute inset-0 h-full w-full object-cover"
                                        loading="lazy"
                                      />
                                    ) : (
                                      <div className="absolute inset-0 flex items-center justify-center bg-panel text-[10px] font-medium uppercase tracking-[0.18em] text-dim">
                                        {String(title).trim().charAt(0) || '?'}
                                      </div>
                                    )}
                                  </div>
                                  <div className="min-w-0 flex-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <p className="truncate text-sm font-medium text-ink">{title}</p>
                                      {(m.lookupSources || []).map((source) => (
                                        <span key={source} className="badge badge-dim">
                                          {formatLookupSourceLabel(source)}
                                        </span>
                                      ))}
                                    </div>
                                    <p className="text-xs text-ghost">
                                      {providerLabel}
                                      {providerLabel && supportingDetail ? ' · ' : ''}
                                      {supportingDetail}
                                    </p>
                                  </div>
                                  <span className="shrink-0 pt-1 text-xs text-dim">Apply</span>
                                </button>
                              );
                            })}
                          </div>
                        ) : null}

                        {lookupError ? (
                          <div className="px-3">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-sm text-ink">{lookupError?.error || 'Search failed'}</p>
                                {lookupError?.detail ? <p className="mt-1 text-xs text-ghost">{lookupError.detail}</p> : null}
                              </div>
                              {lookupError?.stage ? <span className="badge badge-dim">{lookupError.stage}</span> : null}
                            </div>
                            {lookupError?.request ? (
                              <pre className="mt-2 overflow-x-auto border border-edge bg-panel p-2 text-xs text-ghost whitespace-pre-wrap break-all">
                                {JSON.stringify(lookupError.request, null, 2)}
                              </pre>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  )}
                </div>
              </>
            </SectionTabPanel>

            <SectionTabPanel activeId={activeEditorTab} tabKey="people" idBase="media-editor-steps">
              {isMovieOrTv ? (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <LabeledField label="Director">
                    <input className="input" value={form.director} onChange={(e) => set({ director: e.target.value })} />
                  </LabeledField>
                  <LabeledField label="Cast" className="md:col-span-2">
                    <input
                      className="input"
                      placeholder="Actor 1, Actor 2…"
                      value={form.cast}
                      onChange={(e) => set({ cast: e.target.value })}
                    />
                  </LabeledField>
                </div>
              ) : null}
            </SectionTabPanel>

            <SectionTabPanel activeId={activeEditorTab} tabKey="signatures" idBase="media-editor-steps">
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <LabeledField label="Signed by">
                  <input className="input" value={form.signed_by} onChange={(e) => set({ signed_by: e.target.value })} />
                </LabeledField>
                <LabeledField label="Signed as">
                  <select className="select" value={form.signed_role} onChange={(e) => set({ signed_role: e.target.value })}>
                    <option value="">Not signed</option>
                    <option value="author">Author</option>
                    <option value="producer">Producer</option>
                    <option value="cast">Cast</option>
                  </select>
                </LabeledField>
                <LabeledField label="Signed on">
                  <input className="input" type="date" value={form.signed_on} onChange={(e) => set({ signed_on: e.target.value })} />
                </LabeledField>
                <LabeledField label="Signed at">
                  <input className="input" value={form.signed_at} onChange={(e) => set({ signed_at: e.target.value })} />
                </LabeledField>
                <p className="md:col-span-2 text-xs leading-5 text-ghost">
                  Proof file upload and removal live on each signature record below, keeping media and Art evidence on the same workflow.
                </p>
                <SignatureManager
                  apiCall={apiCall}
                  endpointBase={form.id ? `/media/${form.id}` : ''}
                  ownerId={form.id}
                  ownerLabel="media item"
                  signatures={form.signatures || []}
                  onChange={applySignatureChange}
                />
              </div>
            </SectionTabPanel>

            <SectionTabPanel activeId={activeEditorTab} tabKey="storage" idBase="media-editor-steps">
              <div className="space-y-4">
                <LabeledField label="Storage Location">
                  <input
                    className="input"
                    placeholder="Shelf A3, Box 2…"
                    value={form.location}
                    onChange={(e) => set({ location: e.target.value })}
                  />
                </LabeledField>
                <LabeledField label="Overview">
                  <div className="space-y-1">
                    <textarea className="textarea" rows={4} value={form.overview} onChange={(e) => set({ overview: e.target.value })} />
                    <p className="text-xs text-ghost">
                      {Math.min(String(form.overview || '').trim().length, OVERVIEW_MAX_LENGTH)} / {OVERVIEW_MAX_LENGTH} characters
                    </p>
                  </div>
                </LabeledField>
                <LabeledField label="Notes">
                  <textarea className="textarea" rows={3} value={form.notes} onChange={(e) => set({ notes: e.target.value })} />
                </LabeledField>

                {isMovieOrTv && (
                  <details className="group">
                    <summary className="cursor-pointer text-xs text-ghost hover:text-dim list-none flex items-center gap-2 select-none">
                      <span className="transition-transform group-open:rotate-90">
                        <Icons.ChevronRight />
                      </span>
                      Advanced (TMDB links, poster path)
                    </summary>
                    <div className="mt-3 grid grid-cols-1 gap-3">
                      <LabeledField label="TMDB ID" className="md:max-w-[220px]">
                        <input className="input font-mono" value={form.tmdb_id} onChange={(e) => set({ tmdb_id: e.target.value })} />
                      </LabeledField>
                      <LabeledField label="TMDB Media Type" className="md:max-w-[220px]">
                        <input
                          className="input font-mono"
                          value={form.tmdb_media_type}
                          onChange={(e) => set({ tmdb_media_type: e.target.value })}
                        />
                      </LabeledField>
                      <LabeledField label="TMDB URL">
                        <input className="input" value={form.tmdb_url} onChange={(e) => set({ tmdb_url: e.target.value })} />
                      </LabeledField>
                      <LabeledField label="Trailer URL">
                        <input className="input" value={form.trailer_url} onChange={(e) => set({ trailer_url: e.target.value })} />
                      </LabeledField>
                      <LabeledField label="Poster Path">
                        <input className="input" value={form.poster_path} onChange={(e) => set({ poster_path: e.target.value })} />
                      </LabeledField>
                    </div>
                  </details>
                )}
              </div>
            </SectionTabPanel>
          </div>
        </div>
      </div>
      <div className="shrink-0 border-t border-edge bg-abyss px-6 py-4 flex items-center gap-3">
        {msg && <span className={cx('text-sm flex-1', msgType === 'error' ? 'text-err' : 'text-ok')}>{msg}</span>}
        <div className="flex gap-3 ml-auto">
          <button type="button" onClick={onCancel} className="btn-secondary">
            Cancel
          </button>
          <button type="button" onClick={submit} disabled={saving} className="btn-primary min-w-[100px]">
            {saving ? <Spinner size={16} /> : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function LibraryView({
  mediaItems,
  loading,
  error,
  pagination,
  onRefresh,
  onToast,
  onOpen,
  onEdit,
  onDelete,
  onBulkDelete,
  onRating,
  apiCall,
  forcedMediaType,
  title = 'Library',
  reviewFilter = null,
  onClearReviewFilter = null,
  focusTarget = null,
  savedSearchRevision = 0,
  onOpenSavedSearch = null,
  onFindPossibleDuplicates = null,
  canPreviewConsolidation = false,
  canWritePlex = false,
  canManageContent = true
}) {
  const PAGE_SIZE_STORAGE_KEY = 'collectz_library_page_size';
  const VIEW_MODE_STORAGE_KEY = 'collectz_library_view_mode';
  const savedViewScope = libraryViewScope(forcedMediaType || 'movie');
  const [searchInput, setSearchInput] = useState('');
  const [headerCompact, setHeaderCompact] = useState(false);
  const [resolutionInput, setResolutionInput] = useState('all');
  const [platformInput, setPlatformInput] = useState('all');
  const [publisherInput, setPublisherInput] = useState('all');
  const normalizedReviewFilter = normalizeReviewFilter(reviewFilter);
  const [filters, setFilters] = useState({
    media_type: forcedMediaType || 'movie',
    search: '',
    resolution: 'all',
    platform: 'all',
    publisher: 'all',
    review_filter: normalizedReviewFilter,
    sortBy: forcedMediaType === 'comic_book' ? 'comic_issue' : 'title',
    sortDir: 'asc'
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(() => {
    const saved = Number(window.localStorage.getItem(PAGE_SIZE_STORAGE_KEY));
    return [25, 50, 100, 200].includes(saved) ? saved : 50;
  });
  const [viewMode, setViewMode] = useState(() => {
    const saved = window.localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    return saved === 'list' ? 'list' : 'cards';
  });
  const [savedSearches, setSavedSearches] = useState([]);
  const [savedLibraryViews, setSavedLibraryViews] = useState(() => readSavedLibraryViews(savedViewScope));
  const [activeSavedViewId, setActiveSavedViewId] = useState('');
  const [savedViewsStorageMode, setSavedViewsStorageMode] = useState('local');
  const [savedViewDialogMode, setSavedViewDialogMode] = useState(null);
  const [savedViewNameDraft, setSavedViewNameDraft] = useState('');
  const handleContentScroll = useCallback((event) => {
    const nextCompact = event.currentTarget.scrollTop > 24;
    setHeaderCompact((current) => (current === nextCompact ? current : nextCompact));
  }, []);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailObservationFocus, setDetailObservationFocus] = useState(null);
  const openDetail = (item, observationFocus = null) => {
    setDetailObservationFocus(observationFocus);
    setDetail(item);
  };
  const [consolidation, setConsolidation] = useState(null);
  const [collectionMode, setCollectionMode] = useState('all');
  const [collectionRows, setCollectionRows] = useState([]);
  const [collectionLoading, setCollectionLoading] = useState(false);
  const [collectionError, setCollectionError] = useState('');
  const [collectionPagination, setCollectionPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 1, hasMore: false });
  const [settledCollectionQueryKey, setSettledCollectionQueryKey] = useState('');
  const [comicSeriesRows, setComicSeriesRows] = useState([]);
  const [comicSeriesLoading, setComicSeriesLoading] = useState(false);
  const [comicSeriesError, setComicSeriesError] = useState('');
  const [comicSeriesPagination, setComicSeriesPagination] = useState({ page: 1, limit: 50, total: 0, totalPages: 1, hasMore: false });
  const [comicSeriesIssueRows, setComicSeriesIssueRows] = useState([]);
  const [comicSeriesIssueLoading, setComicSeriesIssueLoading] = useState(false);
  const [comicSeriesIssueError, setComicSeriesIssueError] = useState('');
  const [comicSeriesIssuePagination, setComicSeriesIssuePagination] = useState({
    page: 1,
    limit: 50,
    total: 0,
    totalPages: 1,
    hasMore: false
  });
  const [editingCollectionId, setEditingCollectionId] = useState(null);
  const [viewingCollectionId, setViewingCollectionId] = useState(null);
  const [comicView, setComicView] = useState('issues');
  const [comicSeries, setComicSeries] = useState('all');
  const [debouncedSearchInput, setDebouncedSearchInput] = useState('');
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectingAllMatching, setSelectingAllMatching] = useState(false);
  const selectionAnchorIdRef = useRef(null);
  const shiftPressedRef = useRef(false);
  const selectionGestureRef = useRef(false);
  const mediaViewRequestSeqRef = useRef(0);
  const collectionRequestSeqRef = useRef(0);
  const supportsHover = useMemo(() => window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches, []);

  useEffect(() => {
    if (canManageContent) return;
    setAdding(false);
    setEditing(null);
    setEditingCollectionId(null);
    setSelectedIds([]);
  }, [canManageContent]);

  const addFormMediaType = useMemo(() => {
    if (forcedMediaType === 'tv') return 'tv_series';
    if (['movie', 'book', 'audio', 'game', 'comic_book'].includes(forcedMediaType)) return forcedMediaType;
    return 'movie';
  }, [forcedMediaType]);
  const addFormInitial = useMemo(
    () => ({
      ...DEFAULT_MEDIA_FORM,
      media_type: addFormMediaType,
      tmdb_media_type: addFormMediaType === 'tv_series' ? 'tv' : 'movie'
    }),
    [addFormMediaType]
  );

  const activeReviewFilterLabel = reviewFilterLabel(filters.review_filter);
  const isComicsLibrary = forcedMediaType === 'comic_book';
  const supportsCollections = forcedMediaType === 'movie' || forcedMediaType === 'game';
  const isCollectionMode = supportsCollections && collectionMode === 'collections';
  const useComicSeriesIssueQuery = isComicsLibrary && comicView === 'series_issues' && comicSeries !== 'all';
  const useComicFullFetch = false;
  const requestPage = useComicFullFetch ? 1 : page;
  const requestLimit = useComicFullFetch ? 5000 : pageSize;
  const quickFilterConfig = useMemo(() => {
    if (forcedMediaType === 'movie' || forcedMediaType === 'tv') {
      return {
        key: 'resolution',
        label: 'Resolution',
        value: resolutionInput,
        options: [
          { value: 'all', label: 'All resolutions' },
          { value: 'SD', label: 'SD' },
          { value: '720p', label: '720p' },
          { value: '1080p', label: '1080p' },
          { value: '4K', label: '4K' }
        ]
      };
    }
    if (forcedMediaType === 'game') {
      const platforms = [...new Set(mediaItems.map((item) => String(item?.type_details?.platform || '').trim()).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b)
      );
      return {
        key: 'platform',
        label: 'Platform',
        value: platformInput,
        options: [{ value: 'all', label: 'All platforms' }, ...platforms.map((value) => ({ value, label: value }))]
      };
    }
    if (forcedMediaType === 'comic_book') {
      const publishers = [...new Set(mediaItems.map((item) => String(item?.type_details?.publisher || '').trim()).filter(Boolean))].sort(
        (a, b) => a.localeCompare(b)
      );
      return {
        key: 'publisher',
        label: 'Publisher',
        value: publisherInput,
        options: [{ value: 'all', label: 'All publishers' }, ...publishers.map((value) => ({ value, label: value }))]
      };
    }
    return null;
  }, [forcedMediaType, mediaItems, platformInput, publisherInput, resolutionInput]);
  const quickFilterActiveCount = quickFilterConfig && quickFilterConfig.value !== 'all' ? 1 : 0;
  const reviewFilterActiveCount = filters.review_filter ? 1 : 0;
  const libraryFilterActiveCount = quickFilterActiveCount + reviewFilterActiveCount;
  const quickFilterLabel = quickFilterConfig
    ? quickFilterConfig.options.find((option) => option.value === quickFilterConfig.value)?.label || quickFilterConfig.label
    : '';
  const libraryFilterSummary =
    libraryFilterActiveCount > 1
      ? `${libraryFilterActiveCount} filters`
      : quickFilterActiveCount
        ? quickFilterLabel
        : reviewFilterActiveCount
          ? activeReviewFilterLabel
          : 'All filters';
  const activeSavedLibraryView = savedLibraryViews.find((view) => view.id === activeSavedViewId) || null;
  const canSaveCurrentLibraryView = Boolean(activeSavedViewId || searchInput.trim() || libraryFilterActiveCount > 0);
  const hasSavedViewFilterControls = savedLibraryViews.length > 0 || savedSearches.length > 0 || canSaveCurrentLibraryView;
  const savedViewFilterSummary = activeSavedLibraryView?.name || libraryFilterSummary;
  const savedViewFilterActiveCount = libraryFilterActiveCount || (activeSavedLibraryView ? 1 : 0);
  const shouldShowLibraryFilterMenu = Boolean(quickFilterConfig || filters.review_filter || hasSavedViewFilterControls);
  const suggestedSavedViewName =
    activeSavedLibraryView?.name ||
    [searchInput.trim(), quickFilterActiveCount ? quickFilterLabel : '', reviewFilterActiveCount ? activeReviewFilterLabel : '']
      .filter(Boolean)
      .join(' · ') ||
    `${title} view`;
  const openSaveLibraryViewDialog = useCallback(() => {
    setSavedViewNameDraft(suggestedSavedViewName);
    setSavedViewDialogMode('save');
  }, [suggestedSavedViewName]);
  const openDeleteSavedViewDialog = useCallback(() => {
    if (!activeSavedLibraryView) return;
    setSavedViewDialogMode('delete');
  }, [activeSavedLibraryView]);
  const closeSavedViewDialog = useCallback(() => {
    setSavedViewDialogMode(null);
    setSavedViewNameDraft('');
  }, []);
  const persistSavedLibraryViews = useCallback(
    (nextViews) => {
      const normalized = nextViews.map((record) => normalizeSavedLibraryViewRecord(record, savedViewScope)).filter(Boolean);
      setSavedLibraryViews(normalized);
      writeSavedLibraryViews(savedViewScope, normalized);
      return normalized;
    },
    [savedViewScope]
  );
  const currentSavedViewSnapshot = useCallback(
    () => ({
      filters: {
        ...filters,
        media_type: savedViewScope,
        search: searchInput.trim(),
        resolution: resolutionInput,
        platform: platformInput,
        publisher: publisherInput
      },
      viewMode,
      collectionMode,
      comicView,
      comicSeries
    }),
    [collectionMode, comicSeries, comicView, filters, platformInput, publisherInput, resolutionInput, savedViewScope, searchInput, viewMode]
  );
  const applySavedLibraryView = useCallback(
    (view) => {
      const snapshot = view?.snapshot || {};
      const nextFilters = {
        media_type: savedViewScope,
        search: String(snapshot.filters?.search || ''),
        resolution: String(snapshot.filters?.resolution || 'all'),
        platform: String(snapshot.filters?.platform || 'all'),
        publisher: String(snapshot.filters?.publisher || 'all'),
        review_filter: normalizeReviewFilter(snapshot.filters?.review_filter),
        sortBy: String(snapshot.filters?.sortBy || (savedViewScope === 'comic_book' ? 'comic_issue' : 'title')),
        sortDir: String(snapshot.filters?.sortDir || '').toLowerCase() === 'desc' ? 'desc' : 'asc'
      };
      setSearchInput(nextFilters.search);
      setDebouncedSearchInput(nextFilters.search);
      setResolutionInput(nextFilters.resolution);
      setPlatformInput(nextFilters.platform);
      setPublisherInput(nextFilters.publisher);
      setFilters(nextFilters);
      setViewMode(snapshot.viewMode === 'list' ? 'list' : 'cards');
      if (supportsCollections) setCollectionMode(snapshot.collectionMode === 'collections' ? 'collections' : 'all');
      if (savedViewScope === 'comic_book') {
        setComicView(['issues', 'series', 'series_issues'].includes(snapshot.comicView) ? snapshot.comicView : 'issues');
        setComicSeries(String(snapshot.comicSeries || 'all'));
      }
      setActiveSavedViewId(view.id);
      setPage(1);
      onToast?.(`Applied saved view: ${view.name}`);
    },
    [onToast, savedViewScope, supportsCollections]
  );
  const saveCurrentLibraryView = useCallback(
    async (name) => {
      const current = savedLibraryViews.find((view) => view.id === activeSavedViewId);
      const trimmedName = String(name || '').trim();
      if (!trimmedName) return;
      const now = new Date().toISOString();
      const snapshot = currentSavedViewSnapshot();
      if (savedViewsStorageMode === 'server' && apiCall) {
        try {
          const payload = {
            name: trimmedName,
            media_type: savedViewScope,
            snapshot
          };
          const response =
            current?.storage === 'server'
              ? await apiCall('put', `/libraries/saved-views/${current.id}`, payload)
              : await apiCall('post', '/libraries/saved-views', payload);
          const saved = normalizeSavedLibraryViewRecord(response.view, savedViewScope);
          if (saved) {
            setSavedLibraryViews((views) => [saved, ...views.filter((view) => view.id !== saved.id)].slice(0, 100));
            setActiveSavedViewId(saved.id);
            onToast?.(`${current ? 'Updated' : 'Saved'} view: ${saved.name}`);
            return;
          }
        } catch (saveError) {
          onToast?.(`${formatApiError(saveError, 'Saved view could not sync')}; saved in this browser`);
          setSavedViewsStorageMode('local');
        }
      }
      const nextRecord = {
        id: current?.id || `library-view-${Date.now().toString(36)}`,
        name: trimmedName,
        scope: savedViewScope,
        snapshot,
        updatedAt: now,
        storage: 'local'
      };
      const remaining = savedLibraryViews.filter((view) => view.id !== nextRecord.id);
      const nextViews = persistSavedLibraryViews([nextRecord, ...remaining]);
      setActiveSavedViewId(nextRecord.id);
      onToast?.(`${current ? 'Updated' : 'Saved'} view: ${nextRecord.name}`);
      if (nextViews.length > 20) {
        persistSavedLibraryViews(nextViews.slice(0, 20));
      }
    },
    [
      activeSavedViewId,
      apiCall,
      currentSavedViewSnapshot,
      persistSavedLibraryViews,
      savedLibraryViews,
      savedViewScope,
      savedViewsStorageMode,
      onToast
    ]
  );
  const deleteActiveSavedLibraryView = useCallback(async () => {
    const current = savedLibraryViews.find((view) => view.id === activeSavedViewId);
    if (!current) return;
    if (current.storage === 'server' && apiCall) {
      try {
        await apiCall('delete', `/libraries/saved-views/${current.id}`);
        setSavedLibraryViews((views) => views.filter((view) => view.id !== current.id));
        setActiveSavedViewId('');
        onToast?.(`Deleted saved view: ${current.name}`);
        return;
      } catch (deleteError) {
        onToast?.(formatApiError(deleteError, 'Delete saved view failed'));
        return;
      }
    }
    persistSavedLibraryViews(savedLibraryViews.filter((view) => view.id !== current.id));
    setActiveSavedViewId('');
    onToast?.(`Deleted saved view: ${current.name}`);
  }, [activeSavedViewId, apiCall, onToast, persistSavedLibraryViews, savedLibraryViews]);
  const submitSavedViewDialog = useCallback(
    async (event) => {
      event.preventDefault();
      await saveCurrentLibraryView(savedViewNameDraft);
      closeSavedViewDialog();
    },
    [closeSavedViewDialog, saveCurrentLibraryView, savedViewNameDraft]
  );
  const confirmDeleteSavedViewDialog = useCallback(async () => {
    await deleteActiveSavedLibraryView();
    closeSavedViewDialog();
  }, [closeSavedViewDialog, deleteActiveSavedLibraryView]);
  const clearQuickFilter = useCallback(() => {
    if (!quickFilterConfig) return;
    if (quickFilterConfig.key === 'resolution') {
      setResolutionInput('all');
      setFilters((f) => ({ ...f, resolution: 'all' }));
    } else if (quickFilterConfig.key === 'platform') {
      setPlatformInput('all');
      setFilters((f) => ({ ...f, platform: 'all' }));
    } else if (quickFilterConfig.key === 'publisher') {
      setPublisherInput('all');
      setFilters((f) => ({ ...f, publisher: 'all' }));
    }
    setPage(1);
  }, [quickFilterConfig]);

  useEffect(() => {
    let cancelled = false;
    const loadSavedViews = async () => {
      if (!apiCall) {
        if (!cancelled) {
          setSavedLibraryViews(readSavedLibraryViews(savedViewScope));
          setSavedViewsStorageMode('local');
          setActiveSavedViewId('');
        }
        return;
      }
      try {
        const payload = await apiCall('get', `/libraries/saved-views?media_type=${encodeURIComponent(savedViewScope)}`);
        const views = Array.isArray(payload?.views)
          ? payload.views.map((record) => normalizeSavedLibraryViewRecord(record, savedViewScope)).filter(Boolean)
          : [];
        if (!cancelled) {
          setSavedLibraryViews(views);
          setSavedViewsStorageMode('server');
          setActiveSavedViewId('');
        }
      } catch (_) {
        if (!cancelled) {
          setSavedLibraryViews(readSavedLibraryViews(savedViewScope));
          setSavedViewsStorageMode('local');
          setActiveSavedViewId('');
        }
      }
    };
    loadSavedViews();
    return () => {
      cancelled = true;
    };
  }, [apiCall, savedViewScope]);

  useEffect(() => {
    if (!apiCall || !onOpenSavedSearch) return undefined;
    let active = true;
    apiCall('get', '/libraries/saved-views?media_type=search')
      .then((payload) => {
        if (active) setSavedSearches(Array.isArray(payload?.views) ? payload.views : []);
      })
      .catch(() => {
        if (active) setSavedSearches([]);
      });
    return () => {
      active = false;
    };
  }, [apiCall, onOpenSavedSearch, savedSearchRevision]);

  useEffect(() => {
    if (!activeSavedViewId) return;
    const current = savedLibraryViews.find((view) => view.id === activeSavedViewId);
    if (!current) return;
    const currentSnapshot = currentSavedViewSnapshot();
    if (JSON.stringify(current.snapshot) !== JSON.stringify(currentSnapshot)) {
      // Clear the active saved-view badge when local filters diverge from the persisted snapshot.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveSavedViewId('');
    }
  }, [activeSavedViewId, currentSavedViewSnapshot, savedLibraryViews]);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      setDebouncedSearchInput(searchInput.trim());
    }, 250);
    return () => window.clearTimeout(handle);
  }, [searchInput]);

  useEffect(() => {
    // Debounced search input is derived from the user's raw search field.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFilters((f) => {
      if ((f.search || '') === debouncedSearchInput) return f;
      return { ...f, search: debouncedSearchInput };
    });
    setPage(1);
  }, [debouncedSearchInput]);

  const mediaQueryKey = useMemo(
    () =>
      JSON.stringify({
        page: requestPage,
        limit: requestLimit,
        filters
      }),
    [filters, requestLimit, requestPage]
  );
  const [settledMediaQueryKey, setSettledMediaQueryKey] = useState('');

  useEffect(() => {
    if (isCollectionMode || (isComicsLibrary && (comicView === 'series' || useComicSeriesIssueQuery))) return;
    let active = true;
    const requestSeq = ++mediaViewRequestSeqRef.current;
    (async () => {
      const applied = await onRefresh({ page: requestPage, limit: requestLimit, ...filters });
      if (active && requestSeq === mediaViewRequestSeqRef.current && applied !== false) {
        setSettledMediaQueryKey(mediaQueryKey);
      }
    })();
    return () => {
      active = false;
    };
  }, [
    comicView,
    filters,
    isCollectionMode,
    isComicsLibrary,
    mediaQueryKey,
    onRefresh,
    page,
    pageSize,
    requestLimit,
    requestPage,
    useComicSeriesIssueQuery
  ]);

  useEffect(() => {
    if (!forcedMediaType) return;
    // Route/library type changes reset the filter model and related collection/comic result state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setFilters((f) => ({
      ...f,
      media_type: forcedMediaType,
      resolution: 'all',
      platform: 'all',
      publisher: 'all',
      review_filter: normalizedReviewFilter,
      sortBy: forcedMediaType === 'comic_book' ? 'comic_issue' : 'title',
      sortDir: 'asc'
    }));
    setPage(1);
    setResolutionInput('all');
    setPlatformInput('all');
    setPublisherInput('all');
    setCollectionMode('all');
    collectionRequestSeqRef.current += 1;
    setCollectionRows([]);
    setCollectionPagination({ page: 1, limit: 50, total: 0, totalPages: 1, hasMore: false });
    setSettledCollectionQueryKey('');
    setCollectionError('');
    setComicSeriesRows([]);
    setComicSeriesError('');
    setComicSeriesIssueRows([]);
    setComicSeriesIssueError('');
    if (forcedMediaType !== 'comic_book') {
      setComicView('issues');
      setComicSeries('all');
    }
  }, [forcedMediaType, normalizedReviewFilter]);

  const refreshComicSeries = useCallback(
    async (targetPage = page) => {
      if (!isComicsLibrary) return;
      setComicSeriesLoading(true);
      setComicSeriesError('');
      try {
        const params = new URLSearchParams();
        params.set('page', String(targetPage));
        params.set('limit', String(pageSize));
        if (debouncedSearchInput) params.set('search', debouncedSearchInput);
        if (publisherInput && publisherInput !== 'all') params.set('publisher', publisherInput);
        const payload = await apiCall('get', `/media/comic-series?${params.toString()}`);
        setComicSeriesRows(Array.isArray(payload?.items) ? payload.items : []);
        const nextPagination = payload?.pagination || { page: 1, limit: pageSize, total: 0, totalPages: 1 };
        setComicSeriesPagination({
          ...nextPagination,
          hasMore: Number(nextPagination.page || 1) < Number(nextPagination.totalPages || 1)
        });
      } catch (err) {
        setComicSeriesError(err?.response?.data?.error || 'Failed to load comic series');
      } finally {
        setComicSeriesLoading(false);
      }
    },
    [apiCall, debouncedSearchInput, isComicsLibrary, page, pageSize, publisherInput]
  );

  useEffect(() => {
    if (!isComicsLibrary || comicView !== 'series') return undefined;
    let active = true;
    (async () => {
      if (!active) return;
      await refreshComicSeries(page);
    })();
    return () => {
      active = false;
    };
  }, [comicView, isComicsLibrary, page, refreshComicSeries]);

  const refreshComicSeriesIssues = useCallback(
    async (targetPage = page) => {
      if (!isComicsLibrary || comicSeries === 'all') return;
      setComicSeriesIssueLoading(true);
      setComicSeriesIssueError('');
      try {
        const params = new URLSearchParams();
        params.set('series', comicSeries);
        params.set('page', String(targetPage));
        params.set('limit', String(pageSize));
        if (debouncedSearchInput) params.set('search', debouncedSearchInput);
        if (publisherInput && publisherInput !== 'all') params.set('publisher', publisherInput);
        const payload = await apiCall('get', `/media/comic-series/issues?${params.toString()}`);
        setComicSeriesIssueRows(Array.isArray(payload?.items) ? payload.items : []);
        const nextPagination = payload?.pagination || { page: 1, limit: pageSize, total: 0, totalPages: 1 };
        setComicSeriesIssuePagination({
          ...nextPagination,
          hasMore: Number(nextPagination.page || 1) < Number(nextPagination.totalPages || 1)
        });
      } catch (err) {
        setComicSeriesIssueError(err?.response?.data?.error || 'Failed to load comic issues for series');
      } finally {
        setComicSeriesIssueLoading(false);
      }
    },
    [apiCall, comicSeries, debouncedSearchInput, isComicsLibrary, page, pageSize, publisherInput]
  );

  useEffect(() => {
    if (!useComicSeriesIssueQuery) return undefined;
    let active = true;
    (async () => {
      if (!active) return;
      await refreshComicSeriesIssues(page);
    })();
    return () => {
      active = false;
    };
  }, [page, refreshComicSeriesIssues, useComicSeriesIssueQuery]);

  const refreshCollections = useCallback(
    async (targetPage = page) => {
      if (!supportsCollections) return;
      const requestSeq = ++collectionRequestSeqRef.current;
      const queryKey = JSON.stringify({
        mediaType: forcedMediaType || 'movie',
        page: targetPage,
        limit: pageSize,
        search: debouncedSearchInput
      });
      setCollectionLoading(true);
      setCollectionError('');
      try {
        const params = new URLSearchParams();
        params.set('media_type', forcedMediaType || 'movie');
        params.set('page', String(targetPage));
        params.set('limit', String(pageSize));
        if (debouncedSearchInput) params.set('search', debouncedSearchInput);
        const payload = await apiCall('get', `/media/collections?${params.toString()}`);
        if (requestSeq !== collectionRequestSeqRef.current) return false;
        setCollectionRows(Array.isArray(payload?.items) ? payload.items : []);
        const nextPagination = payload?.pagination || { page: 1, limit: pageSize, total: 0, totalPages: 1 };
        setCollectionPagination({
          ...nextPagination,
          hasMore: Number(nextPagination.page || 1) < Number(nextPagination.totalPages || 1)
        });
        setSettledCollectionQueryKey(queryKey);
        return true;
      } catch (err) {
        if (requestSeq !== collectionRequestSeqRef.current) return false;
        setCollectionError(err?.response?.data?.error || 'Failed to load collections');
        return false;
      } finally {
        if (requestSeq === collectionRequestSeqRef.current) setCollectionLoading(false);
      }
    },
    [apiCall, debouncedSearchInput, forcedMediaType, page, pageSize, supportsCollections]
  );

  const collectionQueryKey = useMemo(
    () =>
      JSON.stringify({
        mediaType: forcedMediaType || 'movie',
        page,
        limit: pageSize,
        search: debouncedSearchInput
      }),
    [debouncedSearchInput, forcedMediaType, page, pageSize]
  );

  useEffect(() => {
    if (!supportsCollections) return undefined;
    let active = true;
    (async () => {
      if (!active) return;
      await refreshCollections(page);
    })();
    return () => {
      active = false;
    };
  }, [supportsCollections, page, refreshCollections]);

  useEffect(() => {
    window.localStorage.setItem(PAGE_SIZE_STORAGE_KEY, String(pageSize));
  }, [pageSize]);

  useEffect(() => {
    window.localStorage.setItem(VIEW_MODE_STORAGE_KEY, viewMode);
  }, [viewMode]);

  const rate = async (id, rating) => {
    await onRating(id, rating);
    setDetail((d) => (d && d.id === id ? { ...d, user_rating: rating } : d));
  };

  const refreshDetailItem = useCallback(
    async (mediaId) => {
      const fresh = await apiCall('get', `/media/${mediaId}`);
      setDetail((current) => (current && Number(current.id) === Number(mediaId) ? fresh : current));
      onRefresh({ page: requestPage, limit: requestLimit, ...filters });
      return fresh;
    },
    [apiCall, filters, onRefresh, requestLimit, requestPage]
  );

  useEffect(() => {
    if (focusTarget?.entityType !== 'media' || !focusTarget?.entityId) return undefined;
    let active = true;
    (async () => {
      try {
        const fresh = await apiCall('get', `/media/${focusTarget.entityId}`);
        if (active)
          openDetail(
            fresh,
            focusTarget.observationId
              ? {
                  observationId: focusTarget.observationId,
                  fieldLabel: focusTarget.fieldLabel
                }
              : null
          );
      } catch (_) {
        if (active && focusTarget.observationId) {
          onToast?.('This comic is unavailable.', 'error');
        } else if (active && focusTarget.title) {
          setSearchInput(String(focusTarget.title));
          setFilters((prev) => ({ ...prev, search: String(focusTarget.title) }));
          setPage(1);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [
    apiCall,
    focusTarget?.createdAt,
    focusTarget?.entityId,
    focusTarget?.entityType,
    focusTarget?.fieldLabel,
    focusTarget?.observationId,
    focusTarget?.title,
    onToast
  ]);

  const filtersPending = useMemo(() => {
    const normalizedSearchInput = searchInput.trim();
    return (
      normalizedSearchInput !== debouncedSearchInput ||
      debouncedSearchInput !== (filters.search || '') ||
      resolutionInput !== filters.resolution ||
      platformInput !== filters.platform ||
      publisherInput !== filters.publisher
    );
  }, [
    debouncedSearchInput,
    filters.platform,
    filters.publisher,
    filters.resolution,
    filters.search,
    platformInput,
    publisherInput,
    resolutionInput,
    searchInput
  ]);
  const mediaCountSettled = !loading && !filtersPending && settledMediaQueryKey === mediaQueryKey;
  const collectionCountSettled = !collectionLoading && settledCollectionQueryKey === collectionQueryKey;
  const displayedTotal = isCollectionMode
    ? getLibraryDisplayedTotal({
        collectionMode: true,
        collectionTotal: collectionPagination?.total ?? collectionRows.length,
        collectionsSettled: collectionCountSettled
      })
    : isComicsLibrary && comicView === 'series'
      ? (comicSeriesPagination?.total ?? comicSeriesRows.length)
      : useComicSeriesIssueQuery
        ? (comicSeriesIssuePagination?.total ?? comicSeriesIssueRows.length)
        : getLibraryDisplayedTotal({
            supportsCollections,
            mediaTotal: pagination?.total ?? mediaItems.length,
            collectionTotal: collectionPagination?.total ?? collectionRows.length,
            mediaSettled: mediaCountSettled,
            collectionsSettled: collectionCountSettled
          });
  const selectionScopeLabel = useMemo(() => {
    switch (forcedMediaType) {
      case 'movie':
        return 'movies';
      case 'tv':
        return 'TV titles';
      case 'book':
        return 'books';
      case 'audio':
        return 'audio titles';
      case 'game':
        return 'games';
      case 'comic_book':
        return 'comics';
      default:
        return 'titles';
    }
  }, [forcedMediaType]);
  const comicSeriesOptions = useMemo(() => {
    const map = new Map();
    for (const item of mediaItems) {
      const key = getComicSeriesName(item);
      map.set(key, (map.get(key) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count }));
  }, [mediaItems]);

  const comicSeriesSummaries = useMemo(() => {
    if (isComicsLibrary && comicView === 'series') return comicSeriesRows;
    const bySeries = new Map();
    for (const item of mediaItems) {
      const seriesName = getComicSeriesName(item);
      const entry = bySeries.get(seriesName) || { name: seriesName, count: 0, yearMin: null, yearMax: null, poster_path: null };
      entry.count += 1;
      if (Number.isFinite(Number(item.year))) {
        const year = Number(item.year);
        entry.yearMin = entry.yearMin === null ? year : Math.min(entry.yearMin, year);
        entry.yearMax = entry.yearMax === null ? year : Math.max(entry.yearMax, year);
      }
      if (!entry.poster_path && item.poster_path) entry.poster_path = item.poster_path;
      bySeries.set(seriesName, entry);
    }
    return [...bySeries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [comicSeriesRows, comicView, isComicsLibrary, mediaItems]);

  const visibleItems = useMemo(() => {
    if (!isComicsLibrary) return mediaItems;
    let items = useComicSeriesIssueQuery ? comicSeriesIssueRows : mediaItems;
    if (comicView === 'issues') {
      return items;
    }
    if (comicView === 'series_issues') {
      return useComicSeriesIssueQuery ? items : [...items].sort(compareComicIssueOrder);
    }
    return items;
  }, [comicSeriesIssueRows, comicView, isComicsLibrary, mediaItems, useComicSeriesIssueQuery]);

  useEffect(() => {
    const availableIds = new Set(mediaItems.map((item) => Number(item.id)).filter((id) => Number.isFinite(id) && id > 0));
    // Selection is pruned when the backing result set changes.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSelectedIds((prev) => prev.filter((id) => availableIds.has(Number(id))));
  }, [mediaItems]);

  useEffect(() => {
    if (isCollectionMode || (isComicsLibrary && comicView === 'series')) {
      // Selection is unavailable in collection and comic-series summary views.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedIds([]);
      selectionAnchorIdRef.current = null;
      selectionGestureRef.current = false;
    }
  }, [comicView, isCollectionMode, isComicsLibrary]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === 'Shift') shiftPressedRef.current = true;
    };
    const handleKeyUp = (event) => {
      if (event.key === 'Shift') shiftPressedRef.current = false;
    };
    const handleBlur = () => {
      shiftPressedRef.current = false;
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, []);

  const inlineCards = useMemo(() => {
    if (!supportsCollections || isCollectionMode || isComicsLibrary || viewMode !== 'cards') return null;
    const toSortTitle = (value) =>
      String(value || '')
        .trim()
        .toLowerCase();
    const mixed = [
      ...collectionRows.map((collection) => ({
        kind: 'collection',
        id: `collection-${collection.id}`,
        sortTitle: toSortTitle(collection.name || collection.source_title || ''),
        item: collection
      })),
      ...visibleItems.map((media) => ({
        kind: 'media',
        id: `media-${media.id}`,
        sortTitle: toSortTitle(media.title || ''),
        item: media
      }))
    ];
    mixed.sort((a, b) => {
      const titleCmp = a.sortTitle.localeCompare(b.sortTitle, undefined, { sensitivity: 'base' });
      if (titleCmp !== 0) return filters.sortDir === 'asc' ? titleCmp : -titleCmp;
      if (a.kind !== b.kind) return a.kind === 'collection' ? -1 : 1;
      return String(a.id).localeCompare(String(b.id));
    });
    return mixed;
  }, [collectionRows, filters.sortDir, isCollectionMode, isComicsLibrary, supportsCollections, viewMode, visibleItems]);

  const renderedCardEntries = useMemo(() => {
    if (viewMode !== 'cards' || isCollectionMode || (isComicsLibrary && comicView === 'series')) return [];
    return inlineCards || visibleItems.map((item) => ({ kind: 'media', id: `media-${item.id}`, item }));
  }, [comicView, inlineCards, isCollectionMode, isComicsLibrary, viewMode, visibleItems]);

  const comicPagedState = useMemo(() => {
    if (!isComicsLibrary || !useComicFullFetch) {
      return {
        items: visibleItems,
        cardEntries: renderedCardEntries,
        seriesSummaries: comicSeriesSummaries,
        totalPages:
          comicView === 'series'
            ? comicSeriesPagination?.totalPages || 1
            : useComicSeriesIssueQuery
              ? comicSeriesIssuePagination?.totalPages || 1
              : pagination?.totalPages || 1,
        hasMore:
          comicView === 'series'
            ? comicSeriesPagination?.hasMore || false
            : useComicSeriesIssueQuery
              ? comicSeriesIssuePagination?.hasMore || false
              : pagination?.hasMore || false
      };
    }
    const sourceLength =
      comicView === 'series' ? comicSeriesSummaries.length : viewMode === 'cards' ? renderedCardEntries.length : visibleItems.length;
    const totalPages = sourceLength > 0 ? Math.max(1, Math.ceil(sourceLength / pageSize)) : 1;
    const clampedPage = Math.min(page, totalPages);
    const start = (clampedPage - 1) * pageSize;
    const end = start + pageSize;
    return {
      items: visibleItems.slice(start, end),
      cardEntries: renderedCardEntries.slice(start, end),
      seriesSummaries: comicSeriesSummaries.slice(start, end),
      totalPages,
      hasMore: clampedPage < totalPages
    };
  }, [
    comicSeriesIssuePagination?.hasMore,
    comicSeriesIssuePagination?.totalPages,
    comicSeriesPagination?.hasMore,
    comicSeriesPagination?.totalPages,
    comicSeriesSummaries,
    comicView,
    isComicsLibrary,
    page,
    pageSize,
    pagination?.hasMore,
    pagination?.totalPages,
    renderedCardEntries,
    useComicFullFetch,
    useComicSeriesIssueQuery,
    viewMode,
    visibleItems
  ]);

  const displayedVisibleItems = isComicsLibrary ? comicPagedState.items : visibleItems;
  const attentionRevision = useAttentionRevision();
  const visibleAttentionIds = [
    ...new Set([...displayedVisibleItems.map((item) => Number(item.id)), ...(detail?.id ? [Number(detail.id)] : [])])
  ]
    .filter((id) => Number.isInteger(id) && id > 0)
    .join(',');
  const [recordAttention, setRecordAttention] = useState({});
  useEffect(() => {
    if (!visibleAttentionIds || !apiCall) return undefined;
    let active = true;
    const ids = visibleAttentionIds.split(',');
    const batches = [];
    for (let start = 0; start < ids.length; start += 100) batches.push(ids.slice(start, start + 100).join(','));
    Promise.allSettled(batches.map((batch) => apiCall('get', `/dashboard/attention?media_ids=${batch}`))).then((results) => {
      if (!active) return;
      const records = results.flatMap((result) => (result.status === 'fulfilled' ? result.value?.records || [] : []));
      setRecordAttention(Object.fromEntries(records.map((record) => [record.id, record])));
    });
    return () => {
      active = false;
    };
  }, [apiCall, attentionRevision, visibleAttentionIds]);
  const needsRecordReview = (id) => Boolean(recordAttention[id]?.findings.length || recordAttention[id]?.proposals.length);

  const displayedCardEntries = isComicsLibrary ? comicPagedState.cardEntries : renderedCardEntries;
  const displayedComicSeriesSummaries = isComicsLibrary ? comicPagedState.seriesSummaries : comicSeriesSummaries;
  const footerTotalPages = isCollectionMode
    ? collectionPagination?.totalPages || 1
    : isComicsLibrary
      ? comicPagedState.totalPages
      : pagination?.totalPages || 1;
  const footerHasMore = isCollectionMode
    ? Boolean(collectionPagination?.hasMore)
    : isComicsLibrary
      ? comicPagedState.hasMore
      : Boolean(pagination?.hasMore);
  useEffect(() => {
    if (!isComicsLibrary) return;
    if (page > comicPagedState.totalPages) {
      // Client-paged comic views clamp the current page when the derived result size shrinks.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPage(comicPagedState.totalPages);
    }
  }, [comicPagedState.totalPages, isComicsLibrary, page]);

  useEffect(() => {
    if (isComicsLibrary) return;
    const sourceSettled = isCollectionMode ? collectionCountSettled : mediaCountSettled;
    if (!sourceSettled) return;
    const totalPages = Math.max(1, Number(isCollectionMode ? collectionPagination?.totalPages : pagination?.totalPages) || 1);
    if (page > totalPages) {
      // Server-backed library views clamp after deletion or a shrinking result set.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPage(totalPages);
    }
  }, [
    collectionCountSettled,
    collectionPagination?.totalPages,
    isCollectionMode,
    isComicsLibrary,
    mediaCountSettled,
    page,
    pagination?.totalPages
  ]);

  const visibleSelectableIds = useMemo(() => {
    if (isCollectionMode || (isComicsLibrary && comicView === 'series')) return [];
    if (viewMode === 'cards') {
      return displayedCardEntries
        .filter((entry) => entry.kind === 'media')
        .map((entry) => Number(entry.item.id))
        .filter((id) => Number.isFinite(id) && id > 0);
    }
    return displayedVisibleItems.map((item) => Number(item.id)).filter((id) => Number.isFinite(id) && id > 0);
  }, [comicView, displayedCardEntries, displayedVisibleItems, isCollectionMode, isComicsLibrary, viewMode]);
  const selectedIdSet = useMemo(() => new Set(selectedIds.map((id) => Number(id))), [selectedIds]);
  const selectedVisibleCount = useMemo(
    () => visibleSelectableIds.filter((id) => selectedIdSet.has(id)).length,
    [selectedIdSet, visibleSelectableIds]
  );
  const allVisibleSelected = visibleSelectableIds.length > 0 && selectedVisibleCount === visibleSelectableIds.length;
  const selectableResultTotal = useMemo(() => {
    if (isCollectionMode || (isComicsLibrary && comicView === 'series')) return 0;
    if (useComicFullFetch) return visibleItems.length;
    return Number(pagination?.total ?? mediaItems.length ?? 0);
  }, [comicView, isCollectionMode, isComicsLibrary, mediaItems.length, pagination?.total, useComicFullFetch, visibleItems.length]);
  const allMatchingSelected = selectableResultTotal > 0 && selectedIds.length === selectableResultTotal;
  const showSelectAllMatchingPrompt = allVisibleSelected && selectableResultTotal > visibleSelectableIds.length && !allMatchingSelected;
  const canSelectVisiblePage = visibleSelectableIds.length > 0 && !allVisibleSelected;
  const showSelectionControls = canManageContent && !isCollectionMode && !(isComicsLibrary && comicView === 'series');
  const showSelectionActionRow = showSelectionControls && selectedIds.length > 0;
  const selectionControlsPending = loading || filtersPending;
  const hasResultsTabs = supportsCollections || isComicsLibrary;

  const noteSelectionGesture = useCallback((event) => {
    selectionGestureRef.current = Boolean(event?.shiftKey || shiftPressedRef.current);
  }, []);
  const comicSeriesViewActive = isComicsLibrary && comicView === 'series';
  const comicSeriesIssuesViewActive = isComicsLibrary && comicView === 'series_issues' && useComicSeriesIssueQuery;
  const activeMediaError = comicSeriesViewActive ? comicSeriesError : comicSeriesIssuesViewActive ? comicSeriesIssueError : error;
  const activeMediaLoading = comicSeriesViewActive ? comicSeriesLoading : comicSeriesIssuesViewActive ? comicSeriesIssueLoading : loading;
  const activeMediaResultCount = comicSeriesViewActive
    ? comicSeriesRows.length
    : comicSeriesIssuesViewActive
      ? comicSeriesIssueRows.length
      : mediaItems.length;

  const toggleSelectedId = useCallback(
    (idRaw, event = null) => {
      const id = Number(idRaw);
      if (!Number.isFinite(id) || id <= 0) return;
      const shiftKey = Boolean(event?.shiftKey || shiftPressedRef.current || selectionGestureRef.current);
      const anchorIdBeforeToggle = selectionAnchorIdRef.current;
      selectionGestureRef.current = false;
      setSelectedIds((prev) => {
        const prevSet = new Set(prev.map((entry) => Number(entry)));
        const anchorId = Number(anchorIdBeforeToggle);
        const anchorIndex = visibleSelectableIds.indexOf(anchorId);
        const targetIndex = visibleSelectableIds.indexOf(id);
        if (shiftKey && anchorIdBeforeToggle !== null) {
          if (anchorIndex !== -1 && targetIndex !== -1) {
            const [start, end] = anchorIndex <= targetIndex ? [anchorIndex, targetIndex] : [targetIndex, anchorIndex];
            const next = new Set(prevSet);
            visibleSelectableIds.slice(start, end + 1).forEach((entryId) => next.add(entryId));
            return [...next];
          }
        }
        if (prevSet.has(id)) prevSet.delete(id);
        else prevSet.add(id);
        return [...prevSet];
      });
      selectionAnchorIdRef.current = id;
    },
    [visibleSelectableIds]
  );

  const handleSelectAllVisible = useCallback(() => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      visibleSelectableIds.forEach((id) => next.add(id));
      return [...next];
    });
    if (visibleSelectableIds.length > 0) {
      selectionAnchorIdRef.current = visibleSelectableIds[visibleSelectableIds.length - 1];
    }
  }, [visibleSelectableIds]);

  const handleSelectAllMatching = useCallback(async () => {
    if (selectingAllMatching || selectableResultTotal <= visibleSelectableIds.length) return;
    setSelectingAllMatching(true);
    try {
      if (useComicFullFetch) {
        const allIds = visibleItems.map((item) => Number(item.id)).filter((id) => Number.isFinite(id) && id > 0);
        setSelectedIds([...new Set(allIds)]);
        selectionAnchorIdRef.current = allIds.length > 0 ? allIds[allIds.length - 1] : null;
        return;
      }

      const pageLimit = 200;
      const paramsForPage = (targetPage) => {
        const params = new URLSearchParams();
        params.set('page', String(targetPage));
        params.set('limit', String(pageLimit));
        if (filters.media_type && filters.media_type !== 'all') params.set('media_type', filters.media_type);
        if (filters.search) params.set('search', filters.search);
        if (filters.sortBy) params.set('sortBy', filters.sortBy);
        if (filters.sortDir) params.set('sortDir', filters.sortDir);
        if (filters.resolution && filters.resolution !== 'all') params.set('resolution', filters.resolution);
        if (filters.platform && filters.platform !== 'all') params.set('platform', filters.platform);
        if (filters.publisher && filters.publisher !== 'all') params.set('publisher', filters.publisher);
        if (filters.review_filter) params.set('review_filter', filters.review_filter);
        return params;
      };

      const firstPayload = await apiCall('get', `/media?${paramsForPage(1).toString()}`);
      const collectedIds = new Set(
        (Array.isArray(firstPayload?.items) ? firstPayload.items : [])
          .map((item) => Number(item.id))
          .filter((id) => Number.isFinite(id) && id > 0)
      );
      const totalPages = Math.max(1, Number(firstPayload?.pagination?.totalPages || 1));

      for (let targetPage = 2; targetPage <= totalPages; targetPage += 1) {
        const payload = await apiCall('get', `/media?${paramsForPage(targetPage).toString()}`);
        (Array.isArray(payload?.items) ? payload.items : []).forEach((item) => {
          const id = Number(item.id);
          if (Number.isFinite(id) && id > 0) collectedIds.add(id);
        });
      }

      const nextIds = [...collectedIds];
      setSelectedIds(nextIds);
      selectionAnchorIdRef.current = nextIds.length > 0 ? nextIds[nextIds.length - 1] : null;
    } catch (error) {
      onToast?.(error?.response?.data?.error || `Failed to select all ${selectionScopeLabel}`, 'error');
    } finally {
      setSelectingAllMatching(false);
    }
  }, [
    apiCall,
    filters.media_type,
    filters.platform,
    filters.publisher,
    filters.review_filter,
    filters.resolution,
    filters.search,
    filters.sortBy,
    filters.sortDir,
    onToast,
    selectableResultTotal,
    selectingAllMatching,
    selectionScopeLabel,
    useComicFullFetch,
    visibleItems,
    visibleSelectableIds.length
  ]);

  const handleClearSelection = useCallback(() => {
    setSelectedIds([]);
    selectionAnchorIdRef.current = null;
    selectionGestureRef.current = false;
    setSelectingAllMatching(false);
  }, []);

  const clearReviewFilter = useCallback(() => {
    setFilters((f) => ({ ...f, review_filter: '' }));
    onClearReviewFilter?.();
    setPage(1);
  }, [onClearReviewFilter]);
  const clearLibraryFilters = useCallback(() => {
    if (activeSavedViewId) setActiveSavedViewId('');
    if (quickFilterActiveCount) clearQuickFilter();
    if (reviewFilterActiveCount) clearReviewFilter();
  }, [activeSavedViewId, clearQuickFilter, clearReviewFilter, quickFilterActiveCount, reviewFilterActiveCount]);

  const handleBulkDelete = useCallback(async () => {
    const targetIds = [...selectedIds];
    if (!targetIds.length || !onBulkDelete) return;
    const confirmed = window.confirm(
      `Delete ${targetIds.length} selected item${targetIds.length === 1 ? '' : 's'}? This cannot be undone.`
    );
    if (!confirmed) return;
    const { deletedIds = [], failedIds = [] } = await onBulkDelete(targetIds);
    if (deletedIds.some((id) => Number(detail?.id) === Number(id))) setDetail(null);
    if (deletedIds.some((id) => Number(editing?.id) === Number(id))) setEditing(null);
    setSelectedIds(failedIds);
    selectionAnchorIdRef.current = failedIds.length > 0 ? Number(failedIds[failedIds.length - 1]) : null;
  }, [detail?.id, editing?.id, onBulkDelete, selectedIds]);

  const activeEdit = editing || null;
  const isEditingMode = Boolean(activeEdit);
  const convertCollectionToTitles = useCallback(
    async (collection) => {
      if (!collection?.id) return;
      if (!window.confirm('Convert this collection to individual titles and remove the collection?')) return;
      await apiCall('post', `/media/collections/${collection.id}/convert-to-individual`, {});
      await refreshCollections(1);
      setPage(1);
      onRefresh({ page: requestPage, limit: requestLimit, ...filters });
    },
    [apiCall, filters, onRefresh, refreshCollections, requestLimit, requestPage]
  );
  const renderMediaForm = () => (
    <MediaForm
      title={isEditingMode ? 'Edit Media' : 'Add to Library'}
      initial={
        isEditingMode
          ? {
              ...DEFAULT_MEDIA_FORM,
              ...activeEdit,
              cast: activeEdit.cast || activeEdit.cast_members || '',
              release_date: normalizeDateInput(activeEdit.release_date),
              signed_on: normalizeDateInput(activeEdit.signed_on)
            }
          : addFormInitial
      }
      apiCall={apiCall}
      onCancel={() => {
        setAdding(false);
        setEditing(null);
      }}
      onDelete={
        isEditingMode
          ? () => {
              onDelete(activeEdit.id);
              setEditing(null);
            }
          : undefined
      }
      onConvertToCollection={
        isEditingMode
          ? async () => {
              await apiCall('post', `/media/${activeEdit.id}/convert-to-collection`, {});
              setEditing(null);
              onRefresh({ page: requestPage, limit: requestLimit, ...filters });
            }
          : undefined
      }
      onSave={async (payload) => {
        if (isEditingMode) {
          const updated = await onEdit(activeEdit.id, payload);
          setEditing(null);
          return updated;
        }
        const created = await onOpen(payload);
        setAdding(false);
        return created;
      }}
    />
  );
  return (
    <div className="flex flex-col h-full">
      <PageHeaderSearchToolbar
        title={title}
        total={displayedTotal}
        searchValue={searchInput}
        onSearchChange={setSearchInput}
        searchPlaceholder="Search title, creator, or identifier…"
        filters={
          shouldShowLibraryFilterMenu ? (
            <FilterMenu
              ariaLabel={`Filter ${title}`}
              summary={savedViewFilterSummary}
              activeCount={savedViewFilterActiveCount}
              onClear={savedViewFilterActiveCount ? clearLibraryFilters : null}
              Icons={Icons}
            >
              {hasSavedViewFilterControls ? (
                <div className="space-y-1">
                  <div className="px-1 text-xs font-medium text-dim">Saved views</div>
                  {savedLibraryViews.length > 0 ? (
                    <div className="space-y-1" role="listbox" aria-label="Saved library views">
                      {savedLibraryViews.map((view) => {
                        const selected = view.id === activeSavedViewId;
                        return (
                          <button
                            key={view.id}
                            type="button"
                            className={cx(
                              'flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm transition-colors hover:bg-raised hover:text-ink',
                              selected ? 'bg-raised text-ink' : 'text-dim'
                            )}
                            role="option"
                            aria-selected={selected}
                            onClick={() => applySavedLibraryView(view)}
                          >
                            <span className="min-w-0 flex-1 truncate">{view.name}</span>
                            {selected ? <Icons.Check size={16} /> : null}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  {savedSearches.map((view) => (
                    <button
                      key={view.id}
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm text-dim hover:bg-raised hover:text-ink"
                      onClick={() => onOpenSavedSearch(view)}
                    >
                      <Icons.Search />
                      <span className="min-w-0 flex-1 truncate">{view.name}</span>
                    </button>
                  ))}
                  {canSaveCurrentLibraryView || activeSavedViewId ? (
                    <div className="space-y-1 border-t border-edge pt-2">
                      <button
                        type="button"
                        className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm text-dim transition-colors hover:bg-raised hover:text-ink"
                        onClick={openSaveLibraryViewDialog}
                      >
                        <Icons.Star />
                        <span>{activeSavedViewId ? 'Update saved view' : 'Save current view'}</span>
                      </button>
                      {activeSavedViewId ? (
                        <button
                          type="button"
                          className="flex w-full items-center gap-2 rounded px-2.5 py-2 text-left text-sm text-err/90 transition-colors hover:bg-err/10 hover:text-err"
                          onClick={openDeleteSavedViewDialog}
                        >
                          <Icons.Trash />
                          <span>Delete saved view</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}
              {quickFilterConfig ? (
                <label className="block">
                  <span className="mb-1 block text-xs text-ghost">{quickFilterConfig.label}</span>
                  <select
                    className="select h-9 w-full"
                    value={quickFilterConfig.value}
                    aria-label={quickFilterConfig.label}
                    onChange={(e) => {
                      const value = e.target.value;
                      if (quickFilterConfig.key === 'resolution') {
                        setResolutionInput(value);
                        setFilters((f) => ({ ...f, resolution: value }));
                      } else if (quickFilterConfig.key === 'platform') {
                        setPlatformInput(value);
                        setFilters((f) => ({ ...f, platform: value }));
                      } else if (quickFilterConfig.key === 'publisher') {
                        setPublisherInput(value);
                        setFilters((f) => ({ ...f, publisher: value }));
                      }
                      setPage(1);
                    }}
                  >
                    {quickFilterConfig.options.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              {filters.review_filter ? (
                <div className="rounded-md border border-edge bg-surface/60 px-3 py-2 text-xs">
                  <div className="text-ghost">Review</div>
                  <div className="mt-1 flex items-center justify-between gap-3">
                    <span className="min-w-0 truncate text-ink">{activeReviewFilterLabel}</span>
                    <button type="button" className="btn-ghost btn-sm" onClick={clearReviewFilter}>
                      Clear
                    </button>
                  </div>
                </div>
              ) : null}
            </FilterMenu>
          ) : null
        }
        viewMode={viewMode}
        onViewModeChange={setViewMode}
        viewAriaLabel="Library view mode"
        sortDirection={filters.sortDir}
        onToggleSort={() => {
          setFilters((f) => ({ ...f, sortDir: f.sortDir === 'asc' ? 'desc' : 'asc' }));
          setPage(1);
        }}
        onAdd={canManageContent ? () => setAdding(true) : null}
        addLabel="Add"
        addAriaLabel="Add media"
        Icons={Icons}
        compact={headerCompact}
        mobileShellInline
        testId="library-mobile-header"
        toolbarTestId="library-mobile-toolbar"
        searchClassName="sm:w-72"
      />
      {filters.review_filter || hasResultsTabs || showSelectionActionRow ? (
        <div className="shrink-0 border-b border-edge bg-void/95 px-3 py-2 sm:px-6">
          {filters.review_filter ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-edge bg-raised/25 px-3 py-2 text-sm">
              <div className="min-w-0">
                <span className="font-medium text-ink">{activeReviewFilterLabel}</span>
                <span className="text-ghost"> across all library types</span>
              </div>
              <button type="button" className="btn-secondary btn-sm" onClick={clearReviewFilter}>
                Clear
              </button>
            </div>
          ) : null}
          {(hasResultsTabs || showSelectionActionRow) && (
            <div className="mt-2 flex flex-col gap-2 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-3">
                {supportsCollections && (
                  <SectionTabs
                    tabs={[
                      { id: 'all', label: forcedMediaType === 'game' ? 'All Games' : 'All Movies' },
                      { id: 'collections', label: forcedMediaType === 'game' ? 'Game Collections' : 'Movie Collections' }
                    ]}
                    activeId={collectionMode}
                    onChange={(nextMode) => {
                      setCollectionMode(nextMode);
                      setPage(1);
                    }}
                    semantics="buttons"
                    ariaLabel="Collection views"
                    className="w-fit"
                  />
                )}
                {isComicsLibrary && (
                  <>
                    <SectionTabs
                      tabs={[
                        { id: 'issues', label: 'All Issues' },
                        { id: 'series', label: 'Series' },
                        { id: 'series_issues', label: 'Series Issues' }
                      ]}
                      activeId={comicView}
                      onChange={(nextView) => {
                        setComicView(nextView);
                        setPage(1);
                      }}
                      semantics="buttons"
                      ariaLabel="Comic views"
                      className="w-fit"
                    />
                    {comicView === 'series_issues' && (
                      <select
                        className="select min-w-[220px]"
                        value={comicSeries}
                        onChange={(e) => {
                          setComicSeries(e.target.value);
                          setPage(1);
                        }}
                      >
                        <option value="all">All series</option>
                        {comicSeriesOptions.map((series) => (
                          <option key={series.name} value={series.name}>
                            {series.name} ({series.count})
                          </option>
                        ))}
                      </select>
                    )}
                  </>
                )}
              </div>
              {showSelectionActionRow && (
                <div className="hidden flex-wrap items-center gap-x-3 gap-y-1 text-xs sm:flex lg:justify-end">
                  <span className="font-medium text-ink">{selectedIds.length} selected</span>
                  {canPreviewConsolidation && ['movie', 'comic_book', 'book'].includes(forcedMediaType) && selectedIds.length === 2 && (
                    <button
                      type="button"
                      onClick={() => setConsolidation({ mediaId: selectedIds[0], candidateId: selectedIds[1] })}
                      className="inline-flex items-center text-xs text-dim underline-offset-4 hover:text-ink hover:underline"
                    >
                      Compare records
                    </button>
                  )}
                  {canSelectVisiblePage ? (
                    <button
                      type="button"
                      onClick={handleSelectAllVisible}
                      disabled={selectionControlsPending}
                      className="inline-flex items-center text-xs text-dim underline-offset-4 hover:text-ink hover:underline disabled:cursor-default disabled:no-underline disabled:opacity-50"
                    >
                      {`Select page (${visibleSelectableIds.length})`}
                    </button>
                  ) : null}
                  {showSelectAllMatchingPrompt && (
                    <button
                      type="button"
                      onClick={handleSelectAllMatching}
                      disabled={selectionControlsPending || selectingAllMatching}
                      className="inline-flex items-center text-xs text-dim underline-offset-4 hover:text-ink hover:underline disabled:cursor-default disabled:no-underline disabled:opacity-50"
                    >
                      {selectingAllMatching
                        ? `Selecting ${selectionScopeLabel}…`
                        : `Select all ${selectableResultTotal} ${selectionScopeLabel}`}
                    </button>
                  )}
                  {allMatchingSelected && selectableResultTotal > visibleSelectableIds.length ? (
                    <span className="text-dim">{`All ${selectableResultTotal} ${selectionScopeLabel} selected`}</span>
                  ) : null}
                  <button
                    type="button"
                    onClick={handleClearSelection}
                    className="inline-flex items-center text-xs text-dim underline-offset-4 hover:text-ink hover:underline"
                  >
                    Clear
                  </button>
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-err/90 transition-colors hover:bg-err/10 hover:text-err"
                    aria-label={`Delete ${selectedIds.length} selected`}
                  >
                    <Icons.Trash />
                    Delete
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}

      <div className="flex-1 overflow-y-auto scroll-area p-4 sm:p-6" onScroll={handleContentScroll}>
        {isCollectionMode ? (
          <>
            {collectionError && <p className="text-sm text-err mb-4">{collectionError}</p>}
            {collectionLoading && (
              <div className="flex items-center justify-center py-20">
                <Spinner size={32} />
              </div>
            )}
            {!collectionLoading && collectionRows.length === 0 && (
              <EmptyState
                icon={<Icons.List />}
                title="No collections found"
                subtitle={searchInput.trim() ? 'Try adjusting your search' : 'No collection entries are available for this library type'}
              />
            )}
            {!collectionLoading && collectionRows.length > 0 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                {collectionRows.map((item) => (
                  <CollectionCard
                    key={item.id}
                    item={item}
                    supportsHover={supportsHover}
                    onOpen={(row) => setViewingCollectionId(row.id)}
                    onEdit={(id) => setEditingCollectionId(id)}
                    onConvert={convertCollectionToTitles}
                  />
                ))}
              </div>
            )}
          </>
        ) : (
          <>
            {activeMediaError && <p className="text-sm text-err mb-4">{activeMediaError}</p>}
            {activeMediaLoading && (
              <div className="flex items-center justify-center py-20">
                <Spinner size={32} />
              </div>
            )}
            {!activeMediaLoading && activeMediaResultCount === 0 && (
              <EmptyState
                icon={<Icons.Film />}
                title={comicSeriesViewActive ? 'No series found' : 'No items found'}
                subtitle={
                  filters.search || filters.resolution !== 'all' || filters.platform !== 'all' || filters.publisher !== 'all'
                    ? 'Try adjusting your filters'
                    : comicSeriesViewActive
                      ? 'No comic series are available for this library yet'
                      : 'Add your first title to get started'
                }
                action={
                  canManageContent &&
                  !filters.search &&
                  filters.resolution === 'all' &&
                  filters.platform === 'all' &&
                  filters.publisher === 'all' && (
                    <button onClick={() => setAdding(true)} className="btn-primary">
                      <Icons.Plus />
                      Add Media
                    </button>
                  )
                }
              />
            )}

            {!activeMediaLoading && isComicsLibrary && comicView === 'series' && displayedComicSeriesSummaries.length > 0 && (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3 xl:grid-cols-5">
                {displayedComicSeriesSummaries.map((series) => (
                  <button
                    key={series.name}
                    onClick={() => {
                      setComicSeries(series.name);
                      setComicView('series_issues');
                      setPage(1);
                    }}
                    className="text-left card p-4 hover:border-muted transition-colors"
                  >
                    <div className="space-y-3">
                      <div className="w-full" style={{ aspectRatio: '2/3' }}>
                        <div className="poster rounded-md w-full h-full">
                          {posterUrl(series.poster_path) ? (
                            <img
                              src={posterUrl(series.poster_path)}
                              alt={series.name}
                              className="absolute inset-0 w-full h-full object-cover"
                              loading="lazy"
                            />
                          ) : (
                            <div className="absolute inset-0 flex items-center justify-center text-ghost">
                              <Icons.Library />
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="min-w-0">
                        <p className="font-medium text-ink line-clamp-2">{series.name}</p>
                        <p className="text-xs text-ghost mt-1">
                          {series.count} issue{series.count === 1 ? '' : 's'}
                        </p>
                        <p className="text-xs text-ghost">
                          {series.yearMin || series.yearMax
                            ? series.yearMin === series.yearMax
                              ? series.yearMin
                              : `${series.yearMin || '—'} - ${series.yearMax || '—'}`
                            : 'Year unknown'}
                        </p>
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {!loading &&
              viewMode === 'cards' &&
              !isCollectionMode &&
              !(isComicsLibrary && comicView === 'series') &&
              displayedCardEntries.length > 0 && (
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
                  {displayedCardEntries.map((entry) =>
                    entry.kind === 'collection' ? (
                      <CollectionCard
                        key={entry.id}
                        item={entry.item}
                        supportsHover={supportsHover}
                        onOpen={(row) => setViewingCollectionId(row.id)}
                        onEdit={canManageContent ? (id) => setEditingCollectionId(id) : null}
                        onConvert={canManageContent ? convertCollectionToTitles : null}
                      />
                    ) : (
                      <MediaCard
                        key={entry.id}
                        item={entry.item}
                        needsReview={needsRecordReview(entry.item.id)}
                        onOpen={() => openDetail(entry.item)}
                        onEdit={canManageContent ? () => setEditing(entry.item) : null}
                        onDelete={
                          canManageContent
                            ? (id) => {
                                if (window.confirm('Delete this item?')) onDelete(id);
                              }
                            : null
                        }
                        onRating={canManageContent ? rate : null}
                        supportsHover={supportsHover}
                        selectionEnabled={true}
                        selected={selectedIdSet.has(Number(entry.item.id))}
                        onSelectionGesture={noteSelectionGesture}
                        onToggleSelect={toggleSelectedId}
                      />
                    )
                  )}
                </div>
              )}

            {!loading && viewMode === 'list' && displayedVisibleItems.length > 0 && !(isComicsLibrary && comicView === 'series') && (
              <div className="space-y-2.5">
                {displayedVisibleItems.map((item) => (
                  <MediaListRow
                    key={item.id}
                    item={item}
                    needsReview={needsRecordReview(item.id)}
                    onOpen={() => openDetail(item)}
                    onEdit={canManageContent ? () => setEditing(item) : null}
                    onDelete={
                      canManageContent
                        ? (id) => {
                            if (window.confirm('Delete this item?')) onDelete(id);
                          }
                        : null
                    }
                    onRating={canManageContent ? rate : null}
                    supportsHover={supportsHover}
                    selectionEnabled={true}
                    selected={selectedIdSet.has(Number(item.id))}
                    onSelectionGesture={noteSelectionGesture}
                    onToggleSelect={toggleSelectedId}
                  />
                ))}
              </div>
            )}
          </>
        )}
      </div>

      <CollectionPaginationFooter
        page={page}
        totalPages={footerTotalPages}
        hasMore={footerHasMore}
        loading={loading || collectionLoading}
        pageSize={pageSize}
        pageSizeOptions={[25, 50, 100, 200]}
        className="px-4 sm:px-6"
        onPrevious={() => setPage((p) => Math.max(1, p - 1))}
        onNext={() => setPage((p) => p + 1)}
        onPageSizeChange={(value) => {
          setPageSize(value);
          setPage(1);
        }}
      />

      {savedViewDialogMode ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4">
          <button
            type="button"
            className="absolute inset-0 bg-void/72"
            onClick={closeSavedViewDialog}
            aria-label="Close saved view dialog"
          />
          {savedViewDialogMode === 'save' ? (
            <form
              className="relative w-full max-w-sm rounded-lg border border-edge bg-deep p-4 shadow-deep"
              role="dialog"
              aria-modal="true"
              aria-labelledby="saved-view-dialog-title"
              onSubmit={submitSavedViewDialog}
            >
              <div className="mb-3 flex items-center gap-3">
                <h2 id="saved-view-dialog-title" className="text-base font-semibold text-ink">
                  {activeSavedViewId ? 'Update saved view' : 'Save current view'}
                </h2>
                <div className="flex-1" />
                <button type="button" className="btn-icon h-8 w-8" onClick={closeSavedViewDialog} aria-label="Close saved view dialog">
                  <Icons.X />
                </button>
              </div>
              <label className="block">
                <span className="mb-1 block text-xs text-ghost">Name</span>
                <input
                  className="input w-full"
                  value={savedViewNameDraft}
                  onChange={(event) => setSavedViewNameDraft(event.target.value)}
                />
              </label>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className="btn-secondary" onClick={closeSavedViewDialog}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" disabled={!savedViewNameDraft.trim()}>
                  {activeSavedViewId ? 'Update' : 'Save'}
                </button>
              </div>
            </form>
          ) : (
            <div
              className="relative w-full max-w-sm rounded-lg border border-edge bg-deep p-4 shadow-deep"
              role="dialog"
              aria-modal="true"
              aria-labelledby="delete-saved-view-title"
            >
              <div className="mb-3 flex items-center gap-3">
                <h2 id="delete-saved-view-title" className="text-base font-semibold text-ink">
                  Delete saved view
                </h2>
                <div className="flex-1" />
                <button type="button" className="btn-icon h-8 w-8" onClick={closeSavedViewDialog} aria-label="Close saved view dialog">
                  <Icons.X />
                </button>
              </div>
              <p className="text-sm text-dim">Delete {activeSavedLibraryView ? `"${activeSavedLibraryView.name}"` : 'this saved view'}?</p>
              <div className="mt-4 flex justify-end gap-2">
                <button type="button" className="btn-secondary" onClick={closeSavedViewDialog}>
                  Cancel
                </button>
                <button type="button" className="btn-danger" onClick={confirmDeleteSavedViewDialog}>
                  Delete
                </button>
              </div>
            </div>
          )}
        </div>
      ) : null}

      {detail && (
        <MediaDetail
          key={detail.id}
          item={detail}
          attentionRecord={recordAttention[detail.id]}
          canReviewRecord={canManageContent}
          observationFocus={detailObservationFocus}
          onClose={() => setDetail(null)}
          onEdit={
            canManageContent
              ? (item) => {
                  setDetail(null);
                  setEditing(item);
                }
              : null
          }
          onDelete={
            canManageContent
              ? (id) => {
                  onDelete(id);
                  setDetail(null);
                }
              : null
          }
          onRating={canManageContent ? rate : null}
          apiCall={apiCall}
          onValuationUpdated={refreshDetailItem}
          onMetadataApplied={refreshDetailItem}
          onToast={onToast}
          canConsolidateEditions={canPreviewConsolidation}
          onFindPossibleDuplicates={
            canPreviewConsolidation && ['movie', 'comic_book', 'book'].includes(detail.media_type)
              ? (item) => setConsolidation({ mediaId: item.id })
              : onFindPossibleDuplicates
                ? (item) => {
                    setDetail(null);
                    onFindPossibleDuplicates(item);
                  }
                : null
          }
          canWritePlex={canWritePlex}
        />
      )}
      {consolidation && (
        <LibraryConsolidationDrawer
          {...consolidation}
          apiCall={apiCall}
          onClose={() => setConsolidation(null)}
          onOpenMergeReview={
            onFindPossibleDuplicates &&
            ((record) => {
              setConsolidation(null);
              setDetail(null);
              onFindPossibleDuplicates(record);
            })
          }
          onChanged={() => {
            setDetail(null);
            setSelectedIds([]);
            onRefresh({ page: requestPage, limit: requestLimit, ...filters });
          }}
        />
      )}
      {viewingCollectionId && (
        <CollectionDetail
          collectionId={viewingCollectionId}
          apiCall={apiCall}
          onClose={() => setViewingCollectionId(null)}
          onEdit={
            canManageContent
              ? () => {
                  const id = viewingCollectionId;
                  setViewingCollectionId(null);
                  setEditingCollectionId(id);
                }
              : null
          }
          onConvert={
            canManageContent
              ? async () => {
                  await convertCollectionToTitles({ id: viewingCollectionId });
                  setViewingCollectionId(null);
                }
              : null
          }
        />
      )}
      {canManageContent && editingCollectionId && (
        <CollectionEditor
          collectionId={editingCollectionId}
          apiCall={apiCall}
          onClose={() => setEditingCollectionId(null)}
          onSaved={async () => {
            setPage(1);
            await refreshCollections(1);
            onRefresh({ page: requestPage, limit: requestLimit, ...filters });
          }}
        />
      )}
      {canManageContent && (adding || editing) && (
        <div className="fixed inset-0 z-50 flex">
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions */}
          <div
            className="absolute inset-0 bg-void/72"
            onClick={() => {
              setAdding(false);
              setEditing(null);
            }}
          />
          <div className="ml-auto h-full w-full max-w-[40rem] bg-abyss border-l border-edge shadow-card relative">{renderMediaForm()}</div>
        </div>
      )}
    </div>
  );
}
