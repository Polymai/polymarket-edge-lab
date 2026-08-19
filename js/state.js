/* Polymarket Edge Lab — application state store.
 * Owns state shape, selectors and setters only. It never fetches, never
 * renders and never touches the DOM.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var config = app.config;
  var storage = app.storage;

  var listeners = [];

  var state = {
    /* connection telemetry */
    feed: {
      status: "idle",          // idle | connecting | polling | live | offline
      source: "",              // local-snapshot | polymarket-public
      label: "Starting feed",
      detail: "",
      latencyMs: null,
      lastUpdated: null,
      attempts: 0,
      streaming: false,
      error: null,
    },

    /* market scan */
    markets: [],
    marketsLoading: true,
    marketsError: null,

    /* selected market + its two-sided book */
    selectedId: storage.get(config.storage.selectedMarket, null),
    book: {
      loading: false,
      error: null,
      marketId: null,
      yes: null,
      no: null,
      yesStats: null,
      noStats: null,
      updatedAt: null,
    },

    /* account */
    session: null,
    profile: null,
    profileMissing: false,
    authBusy: false,
    authMode: "signin",

    /* saved data */
    watchlist: [],
    watchlistLoading: false,
    watchlistError: null,
    snapshots: [],
    snapshotsLoading: false,
    snapshotsError: null,
    alerts: [],
    triggeredAlerts: {},

    /* UI */
    view: storage.get(config.storage.view, "markets"),
    sort: storage.get(config.storage.sort, "edge"),
    filter: storage.get(config.storage.filter, "all"),
    search: storage.get(config.storage.search, ""),
    liveStream: storage.get(config.storage.liveStream, true) !== false,
    autoRefresh: storage.get(config.storage.autoRefresh, true) !== false,
    drawerOpen: false,
  };

  function notify(reason) {
    for (var i = 0; i < listeners.length; i++) {
      try {
        listeners[i](state, reason);
      } catch (err) {
        /* one broken subscriber must not stop the rest */
      }
    }
  }

  var store = {
    get: function () {
      return state;
    },

    subscribe: function (listener) {
      listeners.push(listener);
      return function () {
        listeners = listeners.filter(function (item) { return item !== listener; });
      };
    },

    /* ---------- feed ---------- */

    setFeed: function (patch, reason) {
      var next = {};
      Object.keys(state.feed).forEach(function (key) { next[key] = state.feed[key]; });
      Object.keys(patch || {}).forEach(function (key) { next[key] = patch[key]; });
      state.feed = next;
      notify(reason || "feed");
    },

    /* ---------- markets ---------- */

    setMarketsLoading: function (loading) {
      state.marketsLoading = !!loading;
      if (loading) state.marketsError = null;
      notify("markets:loading");
    },

    setMarkets: function (markets) {
      state.markets = markets || [];
      state.marketsLoading = false;
      state.marketsError = null;
      if (state.selectedId && !store.findMarket(state.selectedId)) {
        state.selectedId = null;
      }
      notify("markets");
    },

    setMarketsError: function (error) {
      state.marketsError = error || null;
      state.marketsLoading = false;
      notify("markets:error");
    },

    findMarket: function (id) {
      if (!id) return null;
      for (var i = 0; i < state.markets.length; i++) {
        if (state.markets[i].id === String(id)) return state.markets[i];
      }
      return null;
    },

    /* ---------- selection + book ---------- */

    setSelected: function (id) {
      state.selectedId = id ? String(id) : null;
      storage.set(config.storage.selectedMarket, state.selectedId);
      notify("selected");
    },

    setBookLoading: function (marketId) {
      state.book = {
        loading: true,
        error: null,
        marketId: marketId ? String(marketId) : null,
        yes: null,
        no: null,
        yesStats: null,
        noStats: null,
        updatedAt: null,
      };
      notify("book:loading");
    },

    setBook: function (marketId, yesBook, noBook) {
      var options = { levels: config.book.levels, notional: config.book.benchmarkNotional };
      state.book = {
        loading: false,
        error: null,
        marketId: marketId ? String(marketId) : null,
        yes: yesBook || null,
        no: noBook || null,
        yesStats: yesBook ? app.edge.bookStats(yesBook, options) : null,
        noStats: noBook ? app.edge.bookStats(noBook, options) : null,
        updatedAt: Date.now(),
      };
      notify("book");
    },

    setBookError: function (marketId, error) {
      state.book = {
        loading: false,
        error: error || "Book unavailable",
        marketId: marketId ? String(marketId) : null,
        yes: null,
        no: null,
        yesStats: null,
        noStats: null,
        updatedAt: null,
      };
      notify("book:error");
    },

    /* Patch a single side of the open book from a live websocket update. */
    patchBookSide: function (side, book) {
      if (!state.book || state.book.loading) return;
      if (side !== "yes" && side !== "no") return;
      var options = { levels: config.book.levels, notional: config.book.benchmarkNotional };
      var next = {};
      Object.keys(state.book).forEach(function (key) { next[key] = state.book[key]; });
      next[side] = book;
      next[side + "Stats"] = book ? app.edge.bookStats(book, options) : null;
      next.updatedAt = Date.now();
      state.book = next;
      notify("book:stream");
    },

    /* ---------- account ---------- */

    setSession: function (session) {
      state.session = session || null;
      notify("session");
    },

    setProfile: function (profile, missing) {
      state.profile = profile || null;
      state.profileMissing = !!missing;
      notify("profile");
    },

    setAuthBusy: function (busy) {
      state.authBusy = !!busy;
      notify("auth:busy");
    },

    setAuthMode: function (mode) {
      state.authMode = mode === "signup" ? "signup" : "signin";
      notify("auth:mode");
    },

    /* ---------- saved data ---------- */

    setWatchlist: function (rows) {
      state.watchlist = rows || [];
      state.watchlistLoading = false;
      state.watchlistError = null;
      notify("watchlist");
    },

    setWatchlistLoading: function (loading) {
      state.watchlistLoading = !!loading;
      notify("watchlist:loading");
    },

    setWatchlistError: function (error) {
      state.watchlistError = error || null;
      state.watchlistLoading = false;
      notify("watchlist:error");
    },

    isWatched: function (marketId) {
      var id = String(marketId || "");
      return state.watchlist.some(function (row) { return String(row.market_id) === id; });
    },

    watchEntry: function (marketId) {
      var id = String(marketId || "");
      return state.watchlist.filter(function (row) { return String(row.market_id) === id; })[0] || null;
    },

    setSnapshots: function (rows) {
      state.snapshots = rows || [];
      state.snapshotsLoading = false;
      state.snapshotsError = null;
      notify("snapshots");
    },

    setSnapshotsLoading: function (loading) {
      state.snapshotsLoading = !!loading;
      notify("snapshots:loading");
    },

    setSnapshotsError: function (error) {
      state.snapshotsError = error || null;
      state.snapshotsLoading = false;
      notify("snapshots:error");
    },

    setAlerts: function (rows) {
      state.alerts = rows || [];
      notify("alerts");
    },

    setTriggeredAlerts: function (map) {
      state.triggeredAlerts = map || {};
      notify("alerts:triggered");
    },

    /* ---------- UI ---------- */

    setView: function (view) {
      var allowed = ["markets", "watchlist", "books"];
      state.view = allowed.indexOf(view) >= 0 ? view : "markets";
      storage.set(config.storage.view, state.view);
      notify("view");
    },

    setSort: function (sort) {
      state.sort = sort || "edge";
      storage.set(config.storage.sort, state.sort);
      notify("sort");
    },

    setFilter: function (filter) {
      state.filter = filter || "all";
      storage.set(config.storage.filter, state.filter);
      notify("filter");
    },

    setSearch: function (search) {
      state.search = String(search || "");
      storage.set(config.storage.search, state.search);
      notify("search");
    },

    setLiveStream: function (enabled) {
      state.liveStream = !!enabled;
      storage.set(config.storage.liveStream, state.liveStream);
      notify("liveStream");
    },

    setAutoRefresh: function (enabled) {
      state.autoRefresh = !!enabled;
      storage.set(config.storage.autoRefresh, state.autoRefresh);
      notify("autoRefresh");
    },

    setDrawerOpen: function (open) {
      state.drawerOpen = !!open;
      notify("drawer");
    },

    /* ---------- derived ---------- */

    visibleMarkets: function () {
      var search = state.search.trim().toLowerCase();
      var filter = state.filter;
      var rows = state.markets.filter(function (market) {
        if (search) {
          var haystack = (market.question + " " + market.eventTitle + " " + market.groupTitle).toLowerCase();
          if (haystack.indexOf(search) < 0) return false;
        }
        if (filter === "tight") return market.spread !== null && market.spread <= 0.02;
        if (filter === "deep") return market.liquidity >= 50000;
        if (filter === "moving") return Math.abs(market.change24h) >= 0.05;
        if (filter === "watched") return store.isWatched(market.id);
        return true;
      });

      var sort = state.sort;
      return rows.sort(function (a, b) {
        if (sort === "spread") {
          var sa = a.spread === null ? 99 : a.spread;
          var sb = b.spread === null ? 99 : b.spread;
          return sa - sb;
        }
        if (sort === "volume") return (b.volume24h || 0) - (a.volume24h || 0);
        if (sort === "liquidity") return (b.liquidity || 0) - (a.liquidity || 0);
        if (sort === "move") return Math.abs(b.change24h || 0) - Math.abs(a.change24h || 0);
        return (b.edge ? b.edge.score : 0) - (a.edge ? a.edge.score : 0);
      });
    },

    /* Desk metrics derived from the current scan and open book. */
    metrics: function () {
      var markets = state.markets;
      var spreads = markets
        .map(function (market) { return market.spread; })
        .filter(function (value) { return typeof value === "number" && isFinite(value); })
        .sort(function (a, b) { return a - b; });
      var medianSpread = spreads.length ? spreads[Math.floor(spreads.length / 2)] : null;

      var liquidity = markets.reduce(function (sum, market) { return sum + (market.liquidity || 0); }, 0);
      var volume = markets.reduce(function (sum, market) { return sum + (market.volume24h || 0); }, 0);

      var top = null;
      for (var i = 0; i < markets.length; i++) {
        if (!markets[i].edge) continue;
        if (!top || markets[i].edge.score > top.edge.score) top = markets[i];
      }

      var overround = app.edge.eventOverround(markets);
      var widest = null;
      Object.keys(overround).forEach(function (key) {
        var entry = overround[key];
        if (!widest || Math.abs(entry.overround) > Math.abs(widest.overround)) widest = entry;
      });

      return {
        marketCount: markets.length,
        medianSpread: medianSpread,
        liquidity: liquidity,
        volume24h: volume,
        topEdge: top,
        widestEvent: widest,
        watchedCount: state.watchlist.length,
      };
    },
  };

  app.store = store;
})(window);
