import React from 'react';
import SidebarNav from '../SidebarNav';
import CollectzMark from '../CollectzMark';
import DashboardContent from './DashboardContent';
import AttentionMenu, { useAttentionSummary } from './AttentionMenu';
import LibrarySearchDialog from './LibrarySearchDialog';
import { DEFAULT_INTEGRATION_SECTION } from './dashboardRouting';
import { ImportStatusDock, Toast, Icons, Spinner, cx } from './AppPrimitives';
import { getSafeDashboardTab, isLocalProductEdition, isSupportHelpEnabled, SUPPORT_STAFF_ROLE } from './productEdition';

const SEARCH_DESTINATIONS = {
  media: 'library',
  art: 'library-art',
  collectible: 'library-collectibles',
  event: 'library-events'
};

const MOBILE_HEADER_TITLES = {
  dashboard: 'Dashboard',
  help: 'Help',
  library: 'Library',
  'library-movies': 'Movies',
  'library-tv': 'TV',
  'library-books': 'Books',
  'library-audio': 'Audio',
  'library-games': 'Games',
  'library-comics': 'Comics',
  'library-wishlist': 'Wishlist',
  'library-loans': 'Loans',
  'library-art': 'Art',
  'library-collectibles': 'Collectibles',
  'library-events': 'Events',
  'library-import': 'Import',
  'dashboard-review-intake': 'Review',
  'dashboard-review-file': 'Review',
  'library-import-activity': 'Import',
  profile: 'Profile',
  'space-manage': 'Workspace',
  'admin-merge-review': 'Merge Review',
  'admin-settings': 'Settings',
  'admin-integrations': 'Integrations',
  'admin-feature-flags': 'Feature Flags'
};

const MOBILE_HEADER_ICONS = {
  dashboard: Icons.Gauge,
  library: Icons.Library,
  'library-movies': Icons.Clapper,
  'library-tv': Icons.Tv,
  'library-books': Icons.BookOpen,
  'library-audio': Icons.MusicNote,
  'library-games': Icons.Gamepad,
  'library-comics': Icons.Speech,
  'library-wishlist': Icons.Star,
  'library-loans': Icons.Handoff,
  'library-art': Icons.Palette,
  'library-collectibles': Icons.BoxOpen,
  'library-events': Icons.Calendar,
  'library-import': Icons.Upload,
  'dashboard-review-intake': Icons.Gauge,
  'dashboard-review-file': Icons.Gauge,
  'library-import-activity': Icons.Upload,
  help: Icons.Library,
  profile: Icons.Profile,
  'space-manage': Icons.Users,
  'admin-merge-review': Icons.List,
  'admin-settings': Icons.Settings,
  'admin-integrations': Icons.Integrations,
  'admin-feature-flags': Icons.Settings
};

function getMobileHeaderTitle(activeTab, productEdition) {
  const tab = String(activeTab || '');
  if (isLocalProductEdition(productEdition) && tab === 'admin-settings') return 'Settings';
  if (isLocalProductEdition(productEdition) && tab === 'admin-integrations') return 'Integrations';
  return MOBILE_HEADER_TITLES[tab] || 'Dashboard';
}

function getMobileHeaderIcon(activeTab) {
  return MOBILE_HEADER_ICONS[String(activeTab || '')] || CollectzMark;
}

export default function DashboardShell({
  user,
  onUserUpdate,
  activeTab,
  setActiveTab,
  canManageActiveSpace,
  spaces,
  activeSpaceId,
  handleSpaceSelect,
  productEdition,
  platformBridgeEnabled = false,
  featureFlags,
  setActiveIntegrationSection,
  logout,
  collapsed,
  pinnedExpanded,
  setPinnedExpanded,
  mobileNavOpen,
  setMobileNavOpen,
  appVersion,
  libraries,
  activeLibraryId,
  activeMembershipRole,
  activeSpace,
  activeLibrary,
  apiCall,
  showToast,
  mediaItems,
  mediaLoading,
  mediaError,
  mediaPagination,
  loadMedia,
  addMedia,
  editMedia,
  deleteMedia,
  bulkDeleteMedia,
  rateMedia,
  upsertImportJob,
  importJobs,
  apiUrl,
  setUiSettings,
  activeIntegrationSection,
  libraryReviewFilter,
  setLibraryReviewFilter,
  scopeKey,
  loadAuthScope,
  dismissImportJob,
  toast,
  setToast
}) {
  const [searchSession, setSearchSession] = React.useState(null);
  const [savedSearchRevision, setSavedSearchRevision] = React.useState(0);
  const [navigationFocus, setNavigationFocus] = React.useState(null);
  if (searchSession && searchSession.scopeKey !== scopeKey) setSearchSession(null);
  if (navigationFocus && navigationFocus.scopeKey !== scopeKey) setNavigationFocus(null);
  const desktopNavExpanded = !collapsed;
  const supportHelpEnabled = isSupportHelpEnabled(productEdition);
  const supportStaffInEdition = supportHelpEnabled && ['admin', SUPPORT_STAFF_ROLE].includes(String(user?.role || ''));
  const mobileHeaderTitle = getMobileHeaderTitle(activeTab, productEdition);
  const mobileHeaderIcon = React.createElement(getMobileHeaderIcon(activeTab), {
    className: 'h-6 w-6 text-gold',
    title: ''
  });
  const canSearchLibrary = Boolean(activeLibraryId) && user?.role !== SUPPORT_STAFF_ROLE;
  const attention = useAttentionSummary(apiCall, scopeKey, canSearchLibrary, importJobs);
  const searchOpen = canSearchLibrary && searchSession?.scopeKey === scopeKey;
  const openSearch = React.useCallback(
    (savedSearch = null) => {
      setSearchSession({ scopeKey, savedSearch });
    },
    [scopeKey]
  );

  React.useEffect(() => {
    if (!canSearchLibrary) return undefined;
    const handleSearchShortcut = (event) => {
      if (event.isComposing || event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      openSearch();
    };
    window.addEventListener('keydown', handleSearchShortcut);
    return () => window.removeEventListener('keydown', handleSearchShortcut);
  }, [canSearchLibrary, openSearch]);

  return (
    <div className="flex h-dvh overflow-hidden bg-void">
      <SidebarNav
        user={user}
        activeTab={activeTab}
        attentionControl={canSearchLibrary ? <AttentionMenu result={attention} desktop /> : null}
        onLibrarySearch={canSearchLibrary ? () => openSearch() : null}
        onSelect={async (nextTab) => {
          if (nextTab === 'space-manage' && !supportStaffInEdition && !canManageActiveSpace) {
            const fallbackManageableSpace = spaces.find((space) => ['owner', 'admin'].includes(String(space?.membership_role || '')));
            if (fallbackManageableSpace && Number(fallbackManageableSpace.id) !== Number(activeSpaceId || 0)) {
              await handleSpaceSelect(fallbackManageableSpace.id, { silent: true });
            }
          }
          setLibraryReviewFilter?.(null);
          setNavigationFocus(null);
          setActiveTab(
            getSafeDashboardTab(productEdition, nextTab, {
              userRole: user?.role,
              canManageActiveSpace,
              showCollectibles: featureFlags.collectibles_enabled,
              showEvents: featureFlags.events_enabled,
              platformBridgeEnabled
            })
          );
          if (nextTab !== 'admin-integrations') setActiveIntegrationSection(DEFAULT_INTEGRATION_SECTION);
        }}
        onLogout={logout}
        collapsed={collapsed}
        pinnedExpanded={pinnedExpanded}
        onToggle={() => setPinnedExpanded((prev) => !prev)}
        mobileOpen={mobileNavOpen}
        onMobileClose={() => setMobileNavOpen(false)}
        appVersion={appVersion}
        spaces={spaces}
        activeSpaceId={activeSpaceId}
        canManageActiveSpace={canManageActiveSpace}
        activeMembershipRole={activeMembershipRole}
        showCollectibles={featureFlags.collectibles_enabled}
        showEvents={featureFlags.events_enabled}
        productEdition={productEdition}
        platformBridgeEnabled={platformBridgeEnabled}
      />

      <div className={cx('flex-1 flex min-h-0 flex-col min-w-0 transition-all duration-300', desktopNavExpanded ? 'lg:ml-56' : 'lg:ml-16')}>
        <div
          className="sticky top-0 z-30 flex items-center gap-3 border-b border-edge bg-void/95 px-4 py-2.5 backdrop-blur lg:hidden"
          data-testid="mobile-app-header"
        >
          <button
            onClick={() => setMobileNavOpen(true)}
            className="btn-icon h-10 w-10 shrink-0"
            aria-label={`Open navigation, ${mobileHeaderTitle}`}
            aria-expanded={mobileNavOpen}
            data-testid="mobile-nav-toggle"
          >
            {mobileHeaderIcon}
          </button>
          <div id="mobile-shell-toolbar-slot" className="min-w-0 flex-1" />
          {canSearchLibrary ? (
            <button type="button" className="btn-icon h-10 w-10 shrink-0" aria-label="Search" onClick={() => openSearch()}>
              <Icons.Search />
            </button>
          ) : null}
          {canSearchLibrary && <AttentionMenu result={attention} />}
          <p className="sr-only" data-testid="mobile-app-title">
            {mobileHeaderTitle}
          </p>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden">
          <DashboardContent
            savedSearchRevision={savedSearchRevision}
            onOpenSavedSearch={canSearchLibrary ? openSearch : null}
            activeTab={activeTab}
            attention={attention}
            setActiveTab={setActiveTab}
            user={user}
            onUserUpdate={onUserUpdate}
            featureFlags={featureFlags}
            apiCall={apiCall}
            showToast={showToast}
            mediaItems={mediaItems}
            mediaLoading={mediaLoading}
            mediaError={mediaError}
            mediaPagination={mediaPagination}
            loadMedia={loadMedia}
            addMedia={addMedia}
            editMedia={editMedia}
            deleteMedia={deleteMedia}
            bulkDeleteMedia={bulkDeleteMedia}
            rateMedia={rateMedia}
            upsertImportJob={upsertImportJob}
            importJobs={importJobs}
            apiUrl={apiUrl}
            Icons={Icons}
            Spinner={Spinner}
            cx={cx}
            activeLibrary={activeLibrary}
            setUiSettings={setUiSettings}
            activeIntegrationSection={activeIntegrationSection}
            setActiveIntegrationSection={setActiveIntegrationSection}
            libraryReviewFilter={libraryReviewFilter}
            setLibraryReviewFilter={setLibraryReviewFilter}
            spaces={spaces}
            activeSpace={activeSpace}
            activeSpaceId={activeSpaceId}
            activeMembershipRole={activeMembershipRole}
            canManageActiveSpace={canManageActiveSpace}
            libraries={libraries}
            activeLibraryId={activeLibraryId}
            onSpaceSelect={handleSpaceSelect}
            onScopeRefresh={loadAuthScope}
            scopeKey={scopeKey}
            navigationFocus={navigationFocus?.scopeKey === scopeKey ? navigationFocus : null}
            onNavigationFocus={(target) => setNavigationFocus({ ...target, scopeKey, createdAt: Date.now() })}
            productEdition={productEdition}
            platformBridgeEnabled={platformBridgeEnabled}
          />
        </div>
      </div>

      {toast && <Toast message={toast.message} type={toast.type} onDismiss={() => setToast(null)} />}
      {searchOpen ? (
        <LibrarySearchDialog
          apiCall={apiCall}
          libraryId={activeLibraryId}
          savedSearch={searchSession.savedSearch}
          onSavedSearchChange={() => setSavedSearchRevision((revision) => revision + 1)}
          onClose={() => setSearchSession(null)}
          onSelect={(item) => {
            setSearchSession(null);
            const tab = SEARCH_DESTINATIONS[item.entity_type];
            if (!tab || Number(item.library_id) !== Number(activeLibraryId)) return;
            setLibraryReviewFilter?.(null);
            setNavigationFocus({
              entityType: item.entity_type,
              entityId: item.id,
              title: item.title,
              scopeKey,
              createdAt: Date.now()
            });
            setActiveTab(tab);
          }}
        />
      ) : null}
      <ImportStatusDock jobs={importJobs} onDismiss={dismissImportJob} />
    </div>
  );
}
