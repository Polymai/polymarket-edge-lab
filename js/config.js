/* Polymarket Edge Lab — runtime configuration.
 * Owns same-origin API paths, the public Polymarket fallback endpoints,
 * feed timings and every app720-scoped browser storage key.
 * No secrets live here: only public endpoints and public identifiers.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var supabaseConfig = global.__POLYMAI_SUPABASE_CONFIG__ || global.__SUPABASE_CONFIG__ || null;

  // Every app-owned browser key is namespaced so sibling Polymai apps on the
  // same origin cannot read or clobber each other's UI state.
  var storagePrefix = (supabaseConfig && supabaseConfig.appStoragePrefix) || "polymai:app720:";

  function scopedKey(name) {
    return storagePrefix + name;
  }

  // Same-origin paths stay relative so the app also works from a project
  // subpath such as https://user.github.io/polymarket-edge-lab/.
  function sameOrigin(pathname) {
    try {
      return new URL(pathname, document.baseURI).toString();
    } catch (err) {
      return pathname;
    }
  }

  function sameOriginSocket(pathname) {
    try {
      var url = new URL(pathname, document.baseURI);
      url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
      return url.toString();
    } catch (err) {
      return "";
    }
  }

  app.config = {
    appId: "app720",
    appName: "Polymarket Edge Lab",
    appSchema: "app720_edgelab",

    // Tier 1: an optional local snapshot service on the same origin.
    local: {
      snapshotUrl: sameOrigin("api/edge/snapshot"),
      bookUrl: sameOrigin("api/edge/book"),
      socketUrl: sameOriginSocket("api/edge/stream"),
      timeoutMs: 2500,
    },

    // Tier 2: the public Polymarket endpoints. These exact hosts are the
    // official public read APIs and must not be swapped for mirrors.
    polymarket: {
      gammaMarketsUrl: "https://gamma-api.polymarket.com/markets",
      clobBookUrl: "https://clob.polymarket.com/book",
      marketSocketUrl: "wss://ws-subscriptions-clob.polymarket.com/ws/market",
      timeoutMs: 12000,
      scanLimit: 60,
    },

    feed: {
      refreshMs: 30000,
      retryBaseMs: 1500,
      retryMaxMs: 20000,
      socketIdleMs: 45000,
      maxRetries: 3,
    },

    book: {
      levels: 9,
      benchmarkNotional: 1000,
    },

    // Storage keys, all app-scoped.
    storage: {
      prefix: storagePrefix,
      view: scopedKey("ui:view"),
      sort: scopedKey("ui:sort"),
      filter: scopedKey("ui:filter"),
      search: scopedKey("ui:search"),
      selectedMarket: scopedKey("ui:selectedMarket"),
      liveStream: scopedKey("ui:liveStream"),
      autoRefresh: scopedKey("ui:autoRefresh"),
      pendingSignup: scopedKey("auth:pendingSignup"),
    },

    supabase: supabaseConfig,
  };

  // Small guarded wrapper: private-mode browsers can throw on storage access.
  app.storage = {
    get: function (key, fallback) {
      try {
        var raw = global.localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
      } catch (err) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        global.localStorage.setItem(key, JSON.stringify(value));
        return true;
      } catch (err) {
        return false;
      }
    },
    remove: function (key) {
      try {
        global.localStorage.removeItem(key);
      } catch (err) {
        /* storage unavailable; UI state simply does not persist */
      }
    },
  };
})(window);
