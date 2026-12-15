import { stagedFileReviewUrl } from './dashboardRouting';
import React from 'react';
import ImportViewComponent from '../ImportView';
import ImportActivity from '../ImportActivity';
import ProfileViewComponent from '../ProfileView';
import LibraryReviewWorkspace from '../LibraryReviewWorkspace';
import AdminSettingsView from '../AdminSettingsView';
import AdminIntegrationsView from '../AdminIntegrationsView';
import DashboardCommandCenterView from '../DashboardCommandCenterView';
import LibraryView from '../LibraryView';
import LibraryLoansView from '../LibraryLoansView';
import WishlistView from '../WishlistView';
import CaptureInboxView from '../CaptureInboxView';
import EventsView from '../EventsView';
import CollectiblesView from '../CollectiblesView';
import ArtView from '../ArtView';
import ForbiddenView from '../ForbiddenView';
import SpaceManagerView from '../SpaceManagerView';
import HelpView from '../HelpView';
import { canManageWorkspaceContent, isLocalProductEdition, SUPPORT_STAFF_ROLE } from './productEdition';

const forcedMediaTypeByTab = {
  'library-movies': 'movie',
  'library-tv': 'tv',
  'library-books': 'book',
  'library-audio': 'audio',
  'library-games': 'game',
  'library-comics': 'comic_book'
};

const libraryTitleByTab = {
  library: 'Library',
  'library-movies': 'Movies',
  'library-tv': 'TV',
  'library-books': 'Books',
  'library-audio': 'Audio',
  'library-games': 'Games',
  'library-comics': 'Comics'
};

const savedViewLibraryTabByMediaType = {
  movie: 'library-movies',
  tv: 'library-tv',
  tv_series: 'library-tv',
  book: 'library-books',
  audio: 'library-audio',
  game: 'library-games',
  comic_book: 'library-comics'
};

export default function DashboardContent({
  activeTab,
  savedSearchRevision,
  onOpenSavedSearch,
  setActiveTab,
  user,
  onUserUpdate,
  featureFlags,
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
  Icons,
  Spinner,
  cx,
  activeLibrary,
  setUiSettings,
  activeIntegrationSection,
  attention,
  setActiveIntegrationSection,
  libraryReviewFilter,
  setLibraryReviewFilter,
  spaces,
  activeSpace,
  activeSpaceId,
  activeMembershipRole,
  canManageActiveSpace,
  libraries,
  activeLibraryId,
  onSpaceSelect,
  onScopeRefresh,
  scopeKey,
  navigationFocus: timelineFocus,
  onNavigationFocus,
  productEdition = 'platform',
  platformBridgeEnabled = false
}) {
  const [mergeReviewSeed, setMergeReviewSeed] = React.useState(null);
  const [plexWritebackSettings, setPlexWritebackSettings] = React.useState({ ratingEnabled: false, watchStateEnabled: false });
  const isAdminTab = String(activeTab || '').startsWith('admin-');
  const localRuntime = isLocalProductEdition(productEdition);
  const coreRuntime = localRuntime || !platformBridgeEnabled;
  const integrationSpaceId = Number(activeSpaceId || activeLibrary?.space_id || 0) || null;
  const canManageContent = canManageWorkspaceContent({
    productEdition,
    userRole: user?.role,
    membershipRole: activeMembershipRole
  });
  const supportAdminAllowedTabs = new Set(['help', 'profile']);

  React.useEffect(() => {
    let active = true;
    if (user?.role !== 'admin') {
      // Role changes revoke the admin-only Plex writeback projection immediately.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPlexWritebackSettings({ ratingEnabled: false, watchStateEnabled: false });
      return () => {
        active = false;
      };
    }
    if (!integrationSpaceId) {
      setPlexWritebackSettings({ ratingEnabled: false, watchStateEnabled: false });
      return () => {
        active = false;
      };
    }
    apiCall('get', `/spaces/${integrationSpaceId}/integrations`)
      .then((data) => {
        if (!active) return;
        setPlexWritebackSettings({
          ratingEnabled: Boolean(data?.plexWritebackSettings?.ratingEnabled),
          watchStateEnabled: Boolean(data?.plexWritebackSettings?.watchStateEnabled)
        });
      })
      .catch(() => {
        if (active) setPlexWritebackSettings({ ratingEnabled: false, watchStateEnabled: false });
      });
    return () => {
      active = false;
    };
  }, [apiCall, integrationSpaceId, scopeKey, user?.role]);

  if (isAdminTab && user?.role !== 'admin') {
    return <ForbiddenView detail="Admin permissions are required to access this view." />;
  }

  if (user?.role === SUPPORT_STAFF_ROLE && !supportAdminAllowedTabs.has(String(activeTab || ''))) {
    return (
      <ForbiddenView detail="Support admins stay in the support surface by default and cannot browse tenant library data without a later approved support workflow." />
    );
  }

  const handleTimelineNavigate = (target = {}) => {
    if (target.integrationSection) setActiveIntegrationSection?.(target.integrationSection);
    if (target.focus) onNavigationFocus(target.focus);
    if (target.tab) setActiveTab(target.tab);
  };

  const navigateImportTab = (tab) => {
    const paths = {
      'library-import': '/library/import',
      'library-import-activity': '/library/import/activity'
    };
    if (paths[tab] && tab !== activeTab) window.history.pushState({}, '', paths[tab]);
    setActiveTab(tab);
  };

  switch (activeTab) {
    case 'dashboard':
      return (
        <DashboardCommandCenterView
          key={`dashboard:${scopeKey}`}
          apiCall={apiCall}
          onToast={showToast}
          setActiveTab={setActiveTab}
          setActiveIntegrationSection={setActiveIntegrationSection}
          setLibraryReviewFilter={setLibraryReviewFilter}
          attentionSummary={attention?.summary}
          canOpenLibraryReview={user?.role === 'admin'}
          activeSpace={activeSpace}
          activeLibrary={activeLibrary}
          Icons={Icons}
          Spinner={Spinner}
        />
      );
    case 'help':
      return <HelpView apiCall={apiCall} onToast={showToast} Spinner={Spinner} Icons={Icons} initialTab="guidance" />;
    case 'library':
    case 'library-movies':
    case 'library-tv':
    case 'library-books':
    case 'library-audio':
    case 'library-games':
    case 'library-comics':
    case 'library-wishlist':
    case 'library-loans':
    case 'library-art':
    case 'library-collectibles':
    case 'library-events': {
      if ((activeTab === 'library-collectibles' || activeTab === 'library-art') && !featureFlags.collectibles_enabled) {
        return <ForbiddenView detail="Collectibles is currently disabled by feature flag." />;
      }
      if (activeTab === 'library-events' && !featureFlags.events_enabled) {
        return <ForbiddenView detail="Events is currently disabled by feature flag." />;
      }
      if (activeTab === 'library-art') {
        return (
          <ArtView
            key={`art:${scopeKey}`}
            apiCall={apiCall}
            onToast={showToast}
            focusTarget={timelineFocus?.entityType === 'art' ? timelineFocus : null}
          />
        );
      }
      if (activeTab === 'library-collectibles') {
        return (
          <CollectiblesView
            key={`collectibles:${scopeKey}`}
            apiCall={apiCall}
            onToast={showToast}
            focusTarget={timelineFocus?.entityType === 'collectible' ? timelineFocus : null}
          />
        );
      }
      if (activeTab === 'library-events') {
        return (
          <EventsView
            key={`events:${scopeKey}`}
            apiCall={apiCall}
            onToast={showToast}
            currentUser={user}
            focusTarget={timelineFocus?.entityType === 'event' ? timelineFocus : null}
          />
        );
      }
      if (activeTab === 'library-loans') {
        return (
          <LibraryLoansView
            key={`library-loans:${scopeKey}`}
            apiCall={apiCall}
            onToast={showToast}
            activeLibrary={activeLibrary}
            Icons={Icons}
            Spinner={Spinner}
          />
        );
      }
      if (activeTab === 'library-wishlist') {
        return (
          <WishlistView
            key={`library-wishlist:${scopeKey}`}
            apiCall={apiCall}
            onToast={showToast}
            activeLibrary={activeLibrary}
            Icons={Icons}
            Spinner={Spinner}
          />
        );
      }
      return (
        <LibraryView
          key={`library:${activeTab}:${scopeKey}:${libraryReviewFilter?.type || 'none'}:${libraryReviewFilter?.createdAt || 0}`}
          mediaItems={mediaItems}
          loading={mediaLoading}
          error={mediaError}
          pagination={mediaPagination}
          onRefresh={loadMedia}
          onToast={showToast}
          onOpen={addMedia}
          onEdit={editMedia}
          onDelete={deleteMedia}
          onBulkDelete={bulkDeleteMedia}
          onRating={rateMedia}
          apiCall={apiCall}
          forcedMediaType={activeTab === 'library' ? 'all' : forcedMediaTypeByTab[activeTab] || 'movie'}
          title={libraryTitleByTab[activeTab] || 'Library'}
          reviewFilter={activeTab === 'library' ? libraryReviewFilter : null}
          onClearReviewFilter={() => setLibraryReviewFilter?.(null)}
          focusTarget={timelineFocus?.entityType === 'media' ? timelineFocus : null}
          savedSearchRevision={savedSearchRevision}
          onOpenSavedSearch={onOpenSavedSearch}
          canPreviewConsolidation={['admin', 'support_admin'].includes(user?.role)}
          onFindPossibleDuplicates={
            user?.role === 'admin'
              ? (item) => {
                  setMergeReviewSeed({
                    mediaId: Number(item?.id || 0) || null,
                    title: item?.title || 'Selected record'
                  });
                  setActiveTab('admin-merges');
                }
              : null
          }
          canWritePlex={user?.role === 'admin' ? plexWritebackSettings : false}
          canManageContent={canManageContent}
        />
      );
    }
    case 'library-import':
    case 'dashboard-review-file':
      return (
        <ImportViewComponent
          key={`import:${scopeKey}`}
          apiCall={apiCall}
          onToast={showToast}
          onImported={loadMedia}
          apiUrl={apiUrl}
          Icons={Icons}
          Spinner={Spinner}
          cx={cx}
          activeLibrary={activeLibrary}
          onNavigate={navigateImportTab}
          reviewingFile={activeTab === 'dashboard-review-file'}
          onOpenStagedFile={(id) => {
            window.history.pushState({}, '', stagedFileReviewUrl(id));
            setActiveTab(() => 'dashboard-review-file');
          }}
          canManageContent={canManageContent}
        />
      );
    case 'dashboard-review-intake':
      return (
        <CaptureInboxView
          key={`review-intake:${scopeKey}`}
          apiCall={apiCall}
          onToast={showToast}
          Icons={Icons}
          Spinner={Spinner}
          canCompareLibrary={['admin', 'support_admin'].includes(user?.role)}
          canManageContent={canManageContent}
        />
      );
    case 'library-import-activity':
      return (
        <ImportActivity
          key={scopeKey}
          apiCall={apiCall}
          importJobs={importJobs}
          onNavigate={navigateImportTab}
          canManageIntegrations={canManageActiveSpace || user?.role === 'admin'}
          Spinner={Spinner}
        />
      );
    case 'profile':
      return <ProfileViewComponent user={user} apiCall={apiCall} onToast={showToast} Spinner={Spinner} onUserUpdate={onUserUpdate} />;
    case 'space-manage':
      if (!activeMembershipRole && !canManageActiveSpace) {
        return (
          <ForbiddenView detail="An active workspace membership or approved support session is required to open this workspace surface." />
        );
      }
      return (
        <SpaceManagerView
          key={`space-manage:${scopeKey}`}
          user={user}
          apiCall={apiCall}
          onToast={showToast}
          spaces={spaces}
          activeSpace={activeSpace}
          activeSpaceId={activeSpaceId}
          activeMembershipRole={activeMembershipRole}
          libraries={libraries}
          activeLibraryId={activeLibraryId}
          onSpaceSelect={onSpaceSelect}
          onScopeRefresh={onScopeRefresh}
          onSettingsChange={setUiSettings}
          Icons={Icons}
          Spinner={Spinner}
          cx={cx}
          onTimelineNavigate={handleTimelineNavigate}
        />
      );
    case 'admin-merges':
      return (
        <LibraryReviewWorkspace
          key={`review:${scopeKey}`}
          apiCall={apiCall}
          onToast={showToast}
          Spinner={Spinner}
          activeSpace={activeSpace}
          activeLibrary={activeLibrary}
          seededDiscovery={mergeReviewSeed}
          onDiscoverySeedConsumed={() => setMergeReviewSeed(null)}
          onOpenProposal={(proposal) => {
            setLibraryReviewFilter?.(null);
            onNavigationFocus({
              entityType: 'media',
              entityId: proposal.mediaId,
              observationId: proposal.observationId,
              fieldLabel: proposal.fieldLabel
            });
            setActiveTab(savedViewLibraryTabByMediaType[proposal.mediaType]);
          }}
        />
      );
    case 'admin-settings':
      return (
        <AdminSettingsView
          apiCall={apiCall}
          onToast={showToast}
          onSettingsChange={setUiSettings}
          Spinner={Spinner}
          title="Settings"
          description="Configure local app defaults, available library features, and backup/export readback for this install."
          themeLabel="Theme"
          themeDescription="Choose the default appearance for this install."
          visibleFlagKeys={coreRuntime ? undefined : ['self_registration_enabled']}
          emptyFeatureFlagsMessage={null}
          portabilityEndpoint="/admin/settings/portability"
        />
      );
    case 'admin-flags':
      return <AdminSettingsView apiCall={apiCall} onToast={showToast} onSettingsChange={setUiSettings} Spinner={Spinner} />;
    case 'admin-integrations':
      return (
        <AdminIntegrationsView
          apiCall={apiCall}
          onToast={showToast}
          onQueueJob={upsertImportJob}
          Spinner={Spinner}
          cx={cx}
          section={activeIntegrationSection}
          onSectionChange={setActiveIntegrationSection}
          activeLibraryId={activeLibraryId}
          endpointBase={coreRuntime ? `/spaces/${integrationSpaceId}/integrations` : '/admin/settings/integrations'}
          title="Integrations"
          includeRuntimeSections={!coreRuntime}
          includeValuationSections={coreRuntime}
          visibleSections={
            coreRuntime
              ? [
                  'companion',
                  'mcp',
                  'audio',
                  'barcode',
                  'bookorbit',
                  'books',
                  'cwa',
                  'comics',
                  'ebay',
                  'games',
                  'kavita',
                  'plex',
                  'pricecharting',
                  'tmdb',
                  'vision'
                ]
              : ['companion', 'mcp', 'logs', 'metrics']
          }
        />
      );
    default:
      return null;
  }
}
