import { useEffect, useRef, useState } from 'react';
import { Icons, mediaTypeLabel } from './AppPrimitives';

const COLLECTION_LABELS = { art: 'Art', collectible: 'Collectible', event: 'Event' };

export default function LibrarySearchDialog({ apiCall, libraryId, libraryName, onClose, onSelect }) {
  const dialogRef = useRef(null);
  const inputRef = useRef(null);
  const [input, setInput] = useState('');
  const [allLibraries, setAllLibraries] = useState(false);
  const [result, setResult] = useState(null);
  const query = input.trim();
  const current = result?.query === query && result.allLibraries === allLibraries ? result : null;
  const items = current?.items || [];
  const canSearch = query.length >= 2;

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
        const params = { search: query, scope: allLibraries ? 'accessible' : 'current', include: 'collection' };
        const payload = await apiCall('get', '/media/search/libraries', undefined, { params });
        if (currentRequest) {
          if (Number(payload?.active_library_id) !== Number(libraryId)) {
            setResult({ query, allLibraries, items: [], error: true });
            return;
          }
          const matches = payload?.items || [];
          const scopedItems = allLibraries ? matches : matches.filter((item) => Number(item.library_id) === Number(libraryId));
          setResult({ query, allLibraries, items: scopedItems, hasMore: Boolean(scopedItems.length && payload?.pagination?.hasMore) });
        }
      } catch {
        if (currentRequest) setResult({ query, allLibraries, items: [], error: true });
      }
    }, 250);
    return () => {
      currentRequest = false;
      window.clearTimeout(timer);
    };
  }, [allLibraries, apiCall, canSearch, libraryId, query]);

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
            Search library
          </h2>
          {libraryName ? <p className="truncate text-sm text-dim">{libraryName}</p> : null}
        </div>
        <button type="button" className="btn-icon h-8 w-8 shrink-0" aria-label="Close library search" onClick={dismiss}>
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
        <label className="mt-3 flex items-center justify-between gap-3 text-sm text-dim">
          <span>Search scope</span>
          <select
            className="select w-auto min-w-0"
            value={allLibraries ? 'all' : 'current'}
            onChange={(event) => setAllLibraries(event.target.value === 'all')}
          >
            <option value="current">This library</option>
            <option value="all">All accessible libraries</option>
          </select>
        </label>
        {canSearch ? (
          <div role="status" className={items.length ? 'sr-only' : 'mt-3 text-sm text-dim'}>
            {!current
              ? 'Searching…'
              : current.error
                ? 'Search failed. Try another search.'
                : items.length === 0
                  ? `No matches in ${allLibraries ? 'accessible libraries' : 'this library'}.`
                  : `${items.length} ${items.length === 1 ? 'match' : 'matches'} shown.`}
          </div>
        ) : null}
        {items.length ? (
          <ul aria-label="Library search results" className="mt-2 max-h-[min(50vh,28rem)] divide-y divide-edge overflow-y-auto">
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
                      {allLibraries && item.library_name ? ` · ${item.library_name}` : ''}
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
