import { HomeScreen } from "../screens/home/homeScreen.js";
import { PlayerScreen } from "../screens/player/playerScreen.js";
import { AccountScreen } from "../screens/account/accountScreen.js";
import { AuthQrSignInScreen } from "../screens/account/authQrSignInScreen.js";
import { AuthSignInScreen } from "../screens/account/authSignInScreen.js";
import { ServerConnectionScreen } from "../screens/account/serverConnectionScreen.js";
import { SyncCodeScreen } from "../screens/account/syncCodeScreen.js";
import { ProfileSelectionScreen } from "../../core/profile/profileSelectionScreen.js";
import { MetaDetailsScreen } from "../screens/detail/metaDetailsScreen.js";
import { LibraryScreen } from "../screens/library/libraryScreen.js";
import { CalendarScreen } from "../screens/calendar/calendarScreen.js";
import { SearchScreen } from "../screens/search/searchScreen.js";
import { DiscoverScreen } from "../screens/search/discoverScreen.js";
import { SettingsScreen } from "../screens/settings/settingsScreen.js";
import { ConsoleDebugScreen } from "../screens/debug/consoleDebugScreen.js";
import { TraktScreen } from "../screens/trakt/traktScreen.js";
import { SupportersContributorsScreen } from "../screens/supporters/supportersContributorsScreen.js";
import { ExperienceModeSelectionScreen } from "../screens/onboarding/experienceModeSelectionScreen.js";
import { EssentialAddonSetupScreen } from "../screens/onboarding/essentialAddonSetupScreen.js";
import { LicensesAttributionsScreen } from "../screens/settings/licensesAttributionsScreen.js";
import { PluginScreen } from "../screens/plugin/pluginScreen.js";
import { PluginsScreen } from "../screens/plugin/pluginsScreen.js";
import { CatalogOrderScreen } from "../screens/plugin/catalogOrderScreen.js";
import { AddonOrderScreen } from "../screens/plugin/addonOrderScreen.js";
import { StreamScreen } from "../screens/stream/streamScreen.js";
import { CastDetailScreen } from "../screens/cast/castDetailScreen.js";
import { CatalogSeeAllScreen } from "../screens/catalog/catalogSeeAllScreen.js";
import { TmdbEntityBrowseScreen } from "../screens/tmdb/tmdbEntityBrowseScreen.js";
import { FolderDetailScreen } from "../screens/collection/folderDetailScreen.js";
import { CollectionsScreen } from "../screens/collection/collectionsScreen.js";
import { CollectionEditorScreen } from "../screens/collection/collectionEditorScreen.js";
import { PartyScreen } from "../screens/party/partyScreen.js";
import { Platform } from "../../platform/index.js";
import { TizenCapabilities } from "../../platform/tizen/tizenCapabilities.js";
import { markBootTiming } from "../../core/diagnostics/bootTiming.js";
import { RouteStateStore } from "./routeStateStore.js";
import { Router } from "./routerState.js";
import { LocalStore } from "../../core/storage/localStore.js";
import { LastLocationTracker } from "../../data/local/lastLocationStore.js";

import { createRouterMethods01 } from "./routerMethods-01-get-route-state-key.js";
import { createRouterMethods02 } from "./routerMethods-02-complete-route-return-back-guard.js";
import { createRouterMethods03 } from "./routerMethods-03-back.js";
import { openPendingLaunchDeepLink } from "../../core/deeplink/launchDeepLink.js";

export {
  Router,
  HomeScreen,
  PlayerScreen,
  AccountScreen,
  AuthQrSignInScreen,
  AuthSignInScreen,
  ServerConnectionScreen,
  SyncCodeScreen,
  ProfileSelectionScreen,
  MetaDetailsScreen,
  LibraryScreen,
  CalendarScreen,
  SearchScreen,
  DiscoverScreen,
  SettingsScreen,
  ConsoleDebugScreen,
  TraktScreen,
  SupportersContributorsScreen,
  ExperienceModeSelectionScreen,
  EssentialAddonSetupScreen,
  LicensesAttributionsScreen,
  PluginScreen,
  PluginsScreen,
  CatalogOrderScreen,
  AddonOrderScreen,
  StreamScreen,
  CastDetailScreen,
  CatalogSeeAllScreen,
  TmdbEntityBrowseScreen,
  FolderDetailScreen,
  PartyScreen,
  Platform,
  TizenCapabilities,
  RouteStateStore,
  LocalStore,
  LastLocationTracker,
  ROUTER_PERF_DEBUG,
  routerPerfNow,
  logRouterPerf,
  markBootTiming,
  NON_BACKSTACK_ROUTES,
  openPendingLaunchDeepLink,
  WEBOS_RESUME_ROUTE_KEY,
  WEBOS_RESUME_ROUTE_TTL_MS,
  TIZEN_ROUTE_RETURN_BACK_GUARD_MS,
  WEBOS_NON_RESTORABLE_ROUTES,
  getStackEntryRoute,
  getStackEntryParams,
  resolvePendingHistoryReturnParams
};
const ROUTER_PERF_DEBUG = Boolean(
  globalThis.__NUVIO_DEBUG_ROUTER_PERF__ || globalThis.__NUVIO_DEBUG_HOME_PERF__
);

function routerPerfNow() {
  return typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();
}

function logRouterPerf(stage, data = {}) {
  if (!ROUTER_PERF_DEBUG) {
    return;
  }
  try {
    console.info(`[router-perf] ${stage}`, data);
  } catch (_) {}
}

const NON_BACKSTACK_ROUTES = new Set([
  "profileSelection",
  "authQrSignIn",
  "authSignIn",
  "serverConnection",
  "syncCode",
  "experienceModeSelection",
  "essentialAddonSetup"
]);
const WEBOS_RESUME_ROUTE_KEY = "webos_last_resume_route";
const WEBOS_RESUME_ROUTE_TTL_MS = 20 * 60 * 1000;
const TIZEN_ROUTE_RETURN_BACK_GUARD_MS = 700;
const WEBOS_NON_RESTORABLE_ROUTES = new Set([
  ...NON_BACKSTACK_ROUTES,
  "debugConsole",
  "plugin",
  "plugins",
  "catalogOrder",
  "addonOrder",
  "collections",
  "collectionEditor",
  "detail",
  "player",
  "stream",
  "watchParty"
]);

function getStackEntryRoute(entry) {
  return typeof entry === "string" ? entry : String(entry?.route || "");
}

function getStackEntryParams(entry) {
  return typeof entry === "string" ? {} : entry?.params || {};
}

function resolvePendingHistoryReturnParams(pending, state, stackEntry) {
  const stackParams = getStackEntryParams(stackEntry);
  const historyParams = state?.params && typeof state.params === "object" ? state.params : {};
  const pendingParams = pending?.params && typeof pending.params === "object" ? pending.params : {};

  // The pending params come from the live source route (for example the
  // player's current resume position). Browser history can still contain the
  // older params captured when that route was originally opened, so preserve
  // its untouched fields but let the explicit return params win.
  return {
    ...(stackParams && typeof stackParams === "object" ? stackParams : {}),
    ...historyParams,
    ...pendingParams
  };
}

// FASE 2: route-level lazy loading.
//
// Only Home ships in the boot scripts (see scripts/build.mjs
// computeDeferredRouteModules). Every other screen lives in app.lazyN.js and is
// requested by Router.ensureLazyRoutesLoaded() on the first navigation to a
// deferred route. Chromium 47 has no ES modules, so a deferred screen binding
// does not exist until its classic script runs. The getters below therefore
// never evaluate a deferred binding while {LAZY_STATE.loaded} is false: they
// return a placeholder that loads the chunks and then mounts the real screen.
const LAZY_STATE = { loaded: false, loading: null };
const LAZY_PLACEHOLDERS = Object.create(null);

function lazyScreen(routeName) {
  if (!LAZY_PLACEHOLDERS[routeName]) {
    LAZY_PLACEHOLDERS[routeName] = {
      __lazyRoute: routeName,
      async mount(params, context) {
        await Router.ensureLazyRoutesLoaded();
        const screen = Router.routes[routeName];
        if (!screen || screen.__lazyRoute) {
          throw new Error(`Lazy route ${routeName} did not become available`);
        }
        return screen.mount(params, context);
      },
      cleanup() {}
    };
  }
  return LAZY_PLACEHOLDERS[routeName];
}

// A function per route delays the binding reference; the routes object is built
// at boot and must not touch a screen that still lives in a lazy chunk.
const ROUTE_SCREENS = {
  home: () => HomeScreen,
  player: () => PlayerScreen,
  account: () => AccountScreen,
  authQrSignIn: () => AuthQrSignInScreen,
  authSignIn: () => AuthSignInScreen,
  serverConnection: () => ServerConnectionScreen,
  syncCode: () => SyncCodeScreen,
  profileSelection: () => ProfileSelectionScreen,
  experienceModeSelection: () => ExperienceModeSelectionScreen,
  essentialAddonSetup: () => EssentialAddonSetupScreen,
  detail: () => MetaDetailsScreen,
  library: () => LibraryScreen,
  calendar: () => CalendarScreen,
  search: () => SearchScreen,
  discover: () => DiscoverScreen,
  settings: () => SettingsScreen,
  debugConsole: () => ConsoleDebugScreen,
  trakt: () => TraktScreen,
  supportersContributors: () => SupportersContributorsScreen,
  licensesAttributions: () => LicensesAttributionsScreen,
  plugin: () => PluginScreen,
  plugins: () => PluginsScreen,
  catalogOrder: () => CatalogOrderScreen,
  addonOrder: () => AddonOrderScreen,
  stream: () => StreamScreen,
  castDetail: () => CastDetailScreen,
  catalogSeeAll: () => CatalogSeeAllScreen,
  tmdbEntityBrowse: () => TmdbEntityBrowseScreen,
  folderDetail: () => FolderDetailScreen,
  collections: () => CollectionsScreen,
  collectionEditor: () => CollectionEditorScreen,
  watchParty: () => PartyScreen
};

const ROUTES = {};
// Overrides keep the lazy getters replaceable: upstream's route loader assigns
// the resolved screen back into Router.routes[routeName] once its chunk loads,
// and tests attach the real screen directly onto the lazy route descriptor.
const ROUTE_OVERRIDES = Object.create(null);
Object.keys(ROUTE_SCREENS).forEach((routeName) => {
  Object.defineProperty(ROUTES, routeName, {
    enumerable: true,
    configurable: true,
    get() {
      if (ROUTE_OVERRIDES[routeName]) {
        return ROUTE_OVERRIDES[routeName];
      }
      if (routeName === "home" || LAZY_STATE.loaded) {
        return ROUTE_SCREENS[routeName]();
      }
      return lazyScreen(routeName);
    },
    set(screen) {
      ROUTE_OVERRIDES[routeName] = screen;
    }
  });
});

Object.assign(Router, {
  current: null,
  currentParams: {},
  stack: [],
  historyInitialized: false,
  webOsHomeBackGuardInitialized: false,
  popstateBound: false,
  suppressPopstateUntil: 0,
  skipConsumeNextPopstate: false,
  ignoreNextPopstate: false,
  routeReturnBackGuardActive: false,
  routeReturnBackGuardUntil: 0,
  routeReturnBackGuardNavigationId: 0,
  pendingHistoryReturn: null,
  pendingPostPlayNavigation: null,
  routes: ROUTES,
  async ensureLazyRoutesLoaded() {
    if (LAZY_STATE.loaded) {
      return true;
    }
    if (LAZY_STATE.loading) {
      return LAZY_STATE.loading;
    }
    const loader =
      typeof globalThis.__NUVIO_LOAD_LAZY_CHUNKS__ === "function"
        ? globalThis.__NUVIO_LOAD_LAZY_CHUNKS__
        : null;
    if (!loader) {
      // Unsplit bundle (tests, `npm run build` used without packaging): every
      // screen module is already in scope, so there is nothing to fetch.
      LAZY_STATE.loaded = true;
      return true;
    }
    LAZY_STATE.loading = Promise.resolve()
      .then(() => loader())
      .then(() => {
        LAZY_STATE.loaded = true;
        return true;
      })
      .catch((error) => {
        LAZY_STATE.loading = null;
        console.error("Failed to load lazy route chunks", error);
        throw error;
      });
    return LAZY_STATE.loading;
  },
  ...createRouterMethods01(),
  ...createRouterMethods02(),
  ...createRouterMethods03()
});
