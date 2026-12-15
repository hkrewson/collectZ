import { useEffect, useRef, useState } from 'react';
import { Icons, mediaTypeLabel } from './AppPrimitives';

const COLLECTION_LABELS = { art: 'Art', collectible: 'Collectible', event: 'Event' };
const PROVIDER_LABELS = { bookorbit: 'BookOrbit', bluray: 'Blu-ray.com' };

export default function LibrarySearchDialog({ apiCall, libraryId, savedSearch, onSavedSearchChange, onClose, onSelect }) {
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const [input, setInput] = useState(savedSearch?.snapshot?.filters?.search || '');
  const [saved, setSaved] = useState(savedSearch || null);
  const [action, setAction] = useState(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);
  const query = input.trim();
  const current = result?.query === query ? result : null;
  const items = current?.items || [];
  const canSearch = query.length >= 2;

  const saveSearch = async (event) => {
    event.preventDefault();
    if (!canSearch || !name.trim()) return;
    setBusy(true);
    try {
      const payload = { name: name.trim(), media_type: 'search', snapshot: { filters: { search: query } } };
      const response = saved
        ? await apiCall('put', `/libraries/saved-views/${saved.id}`, payload)
        : await apiCall('post', '/libraries/saved-views', payload);
      setSaved(response.view);
      setAction(null);
      setMessage('Search saved');
      onSavedSearchChange();
    } catch {
      setMessage('Could not save this search');
    } finally {
      setBusy(false);
    }
  };

  const deleteSearch = async () => {
    setBusy(true);
    try {
      await apiCall('delete', `/libraries/saved-views/${saved.id}`);
      setSaved(null);
      setAction(null);
      setMessage('Saved search deleted');
      onSavedSearchChange();
    } catch {
      setMessage('Could not delete this search');
    } finally {
      setBusy(false);
    }
  };

  const dismiss = () => {
    dialogRef.current.close();
    onClose();
  };

  const select = (item) => {
    dialogRef.current.close();
    onSelect(item);
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    dialog.showModal();
    inputRef.current.focus();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    if (!canSearch) return undefined;
    let currentRequest = true;
    const timer = window.setTimeout(async () => {
      try {
        const params = { search: query, scope: 'current', include: 'collection' };
        const payload = await apiCall('get', '/media/search/libraries', undefined, { params });
        if (currentRequest) {
          if (Number(payload?.active_library_id) !== Number(libraryId)) {
            setResult({ query, items: [], error: true });
            return;
          }
          const matches = payload?.items || [];
          const scopedItems = matches.filter((item) => Number(item.library_id) === Number(libraryId));
          setResult({ query, items: scopedItems, hasMore: Boolean(scopedItems.length && payload?.pagination?.hasMore) });
        }
      } catch {
        if (currentRequest) setResult({ query, items: [], error: true });
      }
    }, 250);
    return () => {
      currentRequest = false;
      window.clearTimeout(timer);
    };
  }, [apiCall, canSearch, libraryId, query]);

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="library-search-title"
      className="mx-auto mt-[min(12vh,6rem)] w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-lg border border-edge bg-panel p-0 text-ink shadow-xl backdrop:bg-black/60"
      onCancel={(event) => {
        event.preventDefault();
        dismiss();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <div className="flex items-start justify-between gap-3 border-b border-edge p-4">
        <div className="min-w-0">
          <h2 id="library-search-title" className="text-base font-semibold text-ink">
            Search
          </h2>
        </div>
        <button type="button" className="btn-icon h-8 w-8 shrink-0" aria-label="Close search" onClick={dismiss}>
          ×
        </button>
      </div>
      <div className="p-4">
        <input
          ref={inputRef}
          type="search"
          className="input w-full"
          aria-label="Search by title or identifier"
          placeholder="Title, ISBN, UPC, or provider ID"
          maxLength={160}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && items.length) {
              event.preventDefault();
              select(items[0]);
            }
          }}
        />
        {(canSearch || saved) && (
          <div className="mt-2 space-y-2">
            {!action && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="btn-ghost btn-sm"
                  disabled={!canSearch}
                  onClick={() => {
                    setName(saved?.name || query.slice(0, 80));
                    setMessage('');
                    setAction('save');
                  }}
                >
                  <Icons.Star /> {saved ? 'Update saved search' : 'Save search'}
                </button>
                {saved && (
                  <button
                    type="button"
                    className="btn-ghost btn-sm"
                    onClick={() => {
                      setMessage('');
                      setAction('delete');
                    }}
                  >
                    Delete saved search
                  </button>
                )}
              </div>
            )}
            {action === 'save' && (
              <form className="flex flex-wrap items-end gap-2" onSubmit={saveSearch}>
                <label className="min-w-40 flex-1 text-xs text-dim">
                  Search name
                  <input className="input mt-1 w-full" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
                </label>
                <button type="submit" className="btn-primary btn-sm" disabled={busy || !canSearch || !name.trim()}>
                  Save
                </button>
                <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setAction(null)}>
                  Cancel
                </button>
              </form>
            )}
            {action === 'delete' && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">Delete {saved.name}?</span>
                <button type="button" className="btn-ghost btn-sm text-err" disabled={busy} onClick={deleteSearch}>
                  Delete
                </button>
                <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setAction(null)}>
                  Cancel
                </button>
              </div>
            )}
            {message && (
              <p role="status" className="text-xs text-dim">
                {message}
              </p>
            )}
          </div>
        )}
        {canSearch ? (
          <div role="status" className={items.length ? 'sr-only' : 'mt-3 text-sm text-dim'}>
            {!current
              ? 'Searching…'
              : current.error
                ? 'Search failed. Try another search.'
                : items.length === 0
                  ? 'No matches.'
                  : `${items.length} ${items.length === 1 ? 'match' : 'matches'} shown.`}
          </div>
        ) : null}
        {items.length ? (
          <ul aria-label="Search results" className="mt-2 max-h-[min(50vh,28rem)] divide-y divide-edge overflow-y-auto">
            {items.map((item) => (
              <li key={`${item.entity_type}:${item.id}`}>
                <button
                  type="button"
                  className="flex w-full items-center justify-between gap-3 px-2 py-2.5 text-left hover:bg-raised focus-visible:bg-raised"
                  onClick={() => select(item)}
                >
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium">{item.title}</span>
                    <span className="block text-xs text-dim">
                      {COLLECTION_LABELS[item.entity_type] ||
                        (item.media_type === 'tv_episode' ? 'TV Episode' : mediaTypeLabel(item.media_type))}
                      {item.year ? ` · ${item.year}` : ''}
                      {item.provider_id_matches?.map((provider) => ` · ${PROVIDER_LABELS[provider]} ID match`)}
                    </span>
                  </span>
                  <span aria-hidden="true" className="shrink-0 text-dim">
                    <Icons.ChevronRight />
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {current?.hasMore ? <p className="mt-3 text-xs text-dim">Refine your search to see more matches.</p> : null}
      </div>
    </dialog>
  );
}
