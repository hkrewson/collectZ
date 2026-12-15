export const VALID_DASHBOARD_TABS = new Set([
  'dashboard',
  'help',
  'library',
  'library-movies',
  'library-tv',
  'library-books',
  'library-audio',
  'library-art',
  'library-games',
  'library-comics',
  'library-wishlist',
  'library-loans',
  'library-collectibles',
  'library-events',
  'library-other',
  'library-import',
  'dashboard-review-intake',
  'dashboard-review-file',
  'library-import-activity',
  'space-manage',
  'profile',
  'admin-merges',
  'admin-settings',
  'admin-flags',
  'admin-integrations'
]);

export const VALID_INTEGRATION_SECTIONS = new Set([
  'audio',
  'barcode',
  'bookorbit',
  'books',
  'companion',
  'cwa',
  'comics',
  'ebay',
  'games',
  'kavita',
  'logs',
  'mcp',
  'metrics',
  'plex',
  'pricecharting',
  'tmdb',
  'vision'
]);
export const DEFAULT_TAB = 'dashboard';
export const DEFAULT_INTEGRATION_SECTION = 'audio';

function normalizeDashboardTab(tab) {
  if (tab === 'library-saved-views') return 'library';
  if (tab === 'library-other') return 'library-comics';
  if (tab === 'library-import-files') return 'library-import';
  if (tab === 'library-import-sources') return 'library-import-activity';
  if (tab === 'library-capture' || tab === 'library-import-review') return 'dashboard-review-intake';
  if (tab === 'admin-feature-flags') return 'admin-flags';
  return tab;
}

const CANONICAL_TAB_ROUTES = {
  dashboard: '/dashboard',
  help: '/help',
  library: '/library',
  'library-movies': '/library/movies',
  'library-tv': '/library/tv',
  'library-books': '/library/books',
  'library-audio': '/library/audio',
  'library-art': '/library/art',
  'library-games': '/library/games',
  'library-comics': '/library/comics',
  'library-wishlist': '/library/wishlist',
  'library-loans': '/library/loans',
  'library-collectibles': '/library/collectibles',
  'library-events': '/library/events',
  'library-import': '/library/import',
  'dashboard-review-intake': '/dashboard/review/intake',
  'dashboard-review-file': '/dashboard/review/file',
  'library-import-activity': '/library/import/activity',
  profile: '/profile',
  'space-manage': '/workspace/settings',
  'admin-merges': '/workspace/review',
  'admin-settings': '/platform/settings',
  'admin-flags': '/platform/feature-flags',
  'admin-integrations': '/platform/runtime'
};

const LOCAL_ADMIN_TAB_ROUTES = {
  'admin-settings': '/settings',
  'admin-integrations': '/integrations'
};

const DIRECT_TAB_ROUTES = new Map(
  Object.entries({
    '/dashboard': 'dashboard',
    '/dashboard/review/intake': 'dashboard-review-intake',
    '/dashboard/review/file': 'dashboard-review-file',
    '/help': 'help',
    '/library': 'library',
    '/library/saved-views': 'library',
    '/profile': 'profile',
    '/workspace': 'space-manage',
    '/workspace/settings': 'space-manage',
    '/workspace/review': 'admin-merges',
    '/review': 'admin-merges',
    '/platform/settings': 'admin-settings',
    '/platform/feature-flags': 'admin-flags',
    '/settings': 'admin-settings'
  })
);

const RETIRED_PLATFORM_ROUTES = new Map(
  Object.entries({
    '/platform/support': 'help',
    '/support': 'help',
    '/platform/workspaces': DEFAULT_TAB,
    '/platform/users': DEFAULT_TAB,
    '/platform/activity': DEFAULT_TAB
  })
);

function normalizePathname(pathname) {
  const rawPath =
    String(pathname || '/')
      .split('?')[0]
      .split('#')[0] || '/';
  if (rawPath.length > 1 && rawPath.endsWith('/')) return rawPath.slice(0, -1);
  return rawPath;
}

function isLocalRouteContext(options = {}) {
  return !options?.platformBridgeEnabled || String(options?.productEdition || '').toLowerCase() === 'local';
}

function routeForTab(tab, options = {}) {
  const normalizedTab = normalizeDashboardTab(tab);
  if (isLocalRouteContext(options) && LOCAL_ADMIN_TAB_ROUTES[normalizedTab]) {
    return LOCAL_ADMIN_TAB_ROUTES[normalizedTab];
  }
  return CANONICAL_TAB_ROUTES[normalizedTab] || CANONICAL_TAB_ROUTES[DEFAULT_TAB];
}

export function readDashboardStateFromLocation(pathname, search = '') {
  const path = normalizePathname(pathname);
  const params = new URLSearchParams(search);
  const hasLegacyDashboardState = path === '/dashboard' && (params.has('tab') || params.has('integration'));
  if (
    params.has('file') &&
    (path === '/library/import' ||
      path === '/library/import/files' ||
      (path === '/dashboard' && ['library-import', 'library-import-files'].includes(params.get('tab'))))
  ) {
    return { tab: 'dashboard-review-file', integrationSection: DEFAULT_INTEGRATION_SECTION };
  }
  const directTab = DIRECT_TAB_ROUTES.get(path);
  if (directTab && !hasLegacyDashboardState) {
    return {
      tab: directTab,
      integrationSection: DEFAULT_INTEGRATION_SECTION
    };
  }
  const retiredPlatformTab = RETIRED_PLATFORM_ROUTES.get(path);
  if (retiredPlatformTab && !hasLegacyDashboardState) {
    return {
      tab: retiredPlatformTab,
      integrationSection: DEFAULT_INTEGRATION_SECTION
    };
  }

  const libMatch = path.match(
    /^\/library\/(movies|tv|books|audio|art|games|comics|wishlist|capture|loans|collectibles|events|other|import|import-review)$/
  );
  if (libMatch) {
    const slug = libMatch[1];
    return {
      tab:
        slug === 'import'
          ? 'library-import'
          : slug === 'import-review'
            ? 'dashboard-review-intake'
            : slug === 'capture'
              ? 'dashboard-review-intake'
              : slug === 'other'
                ? 'library-comics'
                : `library-${slug}`,
      integrationSection: DEFAULT_INTEGRATION_SECTION
    };
  }

  const importMatch = path.match(/^\/library\/import\/(review|activity|sources|files)$/);
  if (importMatch) {
    return {
      tab: normalizeDashboardTab(`library-import-${importMatch[1]}`),
      integrationSection: DEFAULT_INTEGRATION_SECTION
    };
  }

  const integrationMatch = path.match(/^\/(?:admin\/integrations|integrations|platform\/runtime)\/?([^/]+)?$/);
  if (integrationMatch) {
    const sec = String(integrationMatch[1] || '').toLowerCase();
    return {
      tab: 'admin-integrations',
      integrationSection: VALID_INTEGRATION_SECTIONS.has(sec) ? sec : DEFAULT_INTEGRATION_SECTION
    };
  }

  const tab = params.get('tab');
  const integration = params.get('integration');
  const normalizedTab = normalizeDashboardTab(tab);
  return {
    tab: VALID_DASHBOARD_TABS.has(normalizedTab) ? normalizedTab : DEFAULT_TAB,
    integrationSection: VALID_INTEGRATION_SECTIONS.has(integration) ? integration : DEFAULT_INTEGRATION_SECTION
  };
}

export function stagedFileReviewUrl(batchId) {
  return `/dashboard/review/file?file=${encodeURIComponent(batchId)}`;
}

export function readDashboardStateFromUrl() {
  return readDashboardStateFromLocation(window.location.pathname, window.location.search);
}

export function isDashboardRoutePath(pathname) {
  const path = normalizePathname(pathname);
  if (DIRECT_TAB_ROUTES.has(path)) return true;
  if (RETIRED_PLATFORM_ROUTES.has(path)) return true;
  if (path.startsWith('/dashboard/')) return true;
  if (
    /^\/library\/(movies|tv|books|audio|art|games|comics|wishlist|capture|loans|collectibles|events|other|import|import-review)$/.test(path)
  )
    return true;
  if (/^\/library\/import\/(review|activity|sources|files)$/.test(path)) return true;
  if (/^\/(?:admin\/integrations|integrations|platform\/runtime)\/?([^/]+)?$/.test(path)) return true;
  return false;
}

export function dashboardUrl(tab, integrationSection, options = {}) {
  const normalizedTab = normalizeDashboardTab(tab);
  const baseRoute = routeForTab(normalizedTab, options);
  if (normalizedTab === 'admin-integrations' && integrationSection && integrationSection !== DEFAULT_INTEGRATION_SECTION) {
    return `${baseRoute}/${encodeURIComponent(integrationSection)}`;
  }
  return baseRoute;
}

export function appRouteUrl(nextRoute, tab, integrationSection, options = {}) {
  if (nextRoute === 'register') return '/register';
  if (nextRoute === 'forgot') return '/forgot-password';
  if (nextRoute === 'dashboard') return dashboardUrl(tab, integrationSection, options);
  if (nextRoute === 'reset') return '/reset-password';
  if (nextRoute === 'verify') return '/verify-email';
  return '/login';
}

export function legacyDashboardUrl(tab, integrationSection) {
  const params = new URLSearchParams();
  if (tab && tab !== DEFAULT_TAB) params.set('tab', tab);
  if (tab === 'admin-integrations' && integrationSection && integrationSection !== DEFAULT_INTEGRATION_SECTION) {
    params.set('integration', integrationSection);
  }
  const query = params.toString();
  return `/dashboard${query ? `?${query}` : ''}`;
}

export function selectDashboardTabValue(
  nextValue,
  { activeIntegrationSection, dashboardRouteOptions, setActiveTab, setActiveIntegrationSection, setRoute }
) {
  if (typeof nextValue === 'function') {
    setActiveTab(nextValue);
    return;
  }
  const nextTab = String(nextValue || DEFAULT_TAB);
  const nextIntegrationSection = nextTab === 'admin-integrations' ? activeIntegrationSection : DEFAULT_INTEGRATION_SECTION;
  setActiveTab(nextTab);
  if (nextTab !== 'admin-integrations') setActiveIntegrationSection(DEFAULT_INTEGRATION_SECTION);
  const nextUrl = dashboardUrl(nextTab, nextIntegrationSection, dashboardRouteOptions);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (currentUrl !== nextUrl) window.history.pushState({}, '', nextUrl);
  setRoute('dashboard');
}
