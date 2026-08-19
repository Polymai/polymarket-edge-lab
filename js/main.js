/* Polymarket Edge Lab — orchestration.
 * Boots the dashboard, wires user events, coordinates the API layer with the
 * state store, keeps the live stream attached to the selected market and asks
 * the render layer to repaint. No markup and no data-shape logic lives here.
 */
(function (global) {
  "use strict";

  var app = global.EdgeLab;
  var config = app.config;
  var store = app.store;
  var api = app.api;
  var edge = app.edge;
  var render = app.render;
  var ui = app.ui;
  var fmt = app.format;
  var doc = global.document;

  var refreshTimer = null;
  var searchTimer = null;
  var closeStream = null;
  var streamedMarketId = null;
  var bookRequestId = 0;
  var announcedAlerts = {};
  var autoSelected = false;

  /* ---------- Render scheduling ---------- */

  var repaintQueued = false;
  var pendingReasons = [];

  /* Live book frames arrive several times a second. Repainting the whole scan
   * for each one would rebuild 60 rows continuously, so book/feed-only updates
   * repaint just those regions. */
  function isLocalReason(reason) {
    return reason === "feed" || String(reason).indexOf("book") === 0;
  }

  function repaint(reason) {
    pendingReasons.push(reason || "");
    if (repaintQueued) return;
    repaintQueued = true;
    global.requestAnimationFrame(function () {
      repaintQueued = false;
      var reasons = pendingReasons;
      pendingReasons = [];
      var state = store.get();
      if (reasons.every(isLocalReason)) {
        render.book(state);
        render.feed(state);
        return;
      }
      render.all(state);
    });
  }

  /* ---------- Market scan ---------- */

  function loadMarkets(options) {
    var opts = options || {};
    var state = store.get();
    if (!opts.background && !state.markets.length) store.setMarketsLoading(true);

    store.setFeed({
      status: state.markets.length ? state.feed.status : "connecting",
      label: state.markets.length ? state.feed.label : "Connecting",
      attempts: state.feed.attempts + 1,
    });

    return api
      .fetchMarkets()
      .then(function (result) {
        store.setMarkets(edge.decorateMarkets(result.markets));
        store.setFeed({
          status: streamedMarketId ? "live" : "polling",
          source: result.source,
          label: streamedMarketId ? "Live" : "Polling",
          detail: "",
          latencyMs: result.latencyMs,
          lastUpdated: Date.now(),
          error: null,
        });
        syncAlerts();
        autoSelectTopMarket();
        syncSelection();
      })
      .catch(function (err) {
        var reason = api.describeError(err);
        store.setMarketsError(reason);
        store.setFeed({
          status: "offline",
          label: "Feed offline",
          detail: reason,
          latencyMs: null,
          error: reason,
        });
      });
  }

  /* The desk opens on the highest-ranked market so the book pane is useful on
   * first load. It only ever runs once, and never over a stored selection. */
  function autoSelectTopMarket() {
    if (autoSelected) return;
    autoSelected = true;
    var state = store.get();
    if (state.selectedId && store.findMarket(state.selectedId)) return;
    var top = state.markets[0];
    for (var i = 1; i < state.markets.length; i++) {
      if (state.markets[i].edge.score > top.edge.score) top = state.markets[i];
    }
    if (!top) return;
    store.setSelected(top.id);
    loadBook(top.id);
  }

  /* Guarded sync step: keeps the open book in step with the selection without
   * ever loading data from inside a render pass. */
  function syncSelection() {
    var state = store.get();
    if (!state.selectedId) return;
    var market = store.findMarket(state.selectedId);
    if (!market) return;
    if (state.book.marketId !== market.id && !state.book.loading) {
      loadBook(market.id);
    } else if (state.liveStream && streamedMarketId !== market.id) {
      attachStream(market);
    }
  }

  function loadBook(marketId) {
    var market = store.findMarket(marketId);
    if (!market) return Promise.resolve();

    var requestId = ++bookRequestId;
    store.setBookLoading(market.id);

    return api
      .fetchBooks(market)
      .then(function (result) {
        if (requestId !== bookRequestId) return;
        store.setBook(market.id, result.yes, result.no);
        if (store.get().liveStream) attachStream(market);
      })
      .catch(function (err) {
        if (requestId !== bookRequestId) return;
        store.setBookError(market.id, api.describeError(err));
      });
  }

  /* ---------- Live stream ---------- */

  function detachStream() {
    if (closeStream) closeStream();
    closeStream = null;
    streamedMarketId = null;
    var feed = store.get().feed;
    if (feed.status === "live") {
      store.setFeed({ status: "polling", label: "Polling", detail: "" });
    }
  }

  function attachStream(market) {
    if (streamedMarketId === market.id) return;
    detachStream();
    if (!store.get().liveStream) return;

    streamedMarketId = market.id;
    closeStream = api.openStream(market, {
      status: function (info) {
        store.setFeed({
          status: info.state,
          label: info.state === "live" ? "Live" : info.state === "connecting" ? "Connecting" : "Polling",
          detail: info.detail || "",
          source: info.source || store.get().feed.source,
          lastUpdated: info.state === "live" ? Date.now() : store.get().feed.lastUpdated,
        });
      },
      frames: function (frames) {
        applyFrames(market, frames);
      },
    });
  }

  function applyFrames(market, frames) {
    var state = store.get();
    if (state.book.marketId !== market.id) return;

    var yesBook = state.book.yes;
    var noBook = state.book.no;
    var yesChanged = false;
    var noChanged = false;

    for (var i = 0; i < frames.length; i++) {
      var frame = frames[i];
      var isYes = frame.assetId && frame.assetId === market.yesTokenId;
      var isNo = frame.assetId && frame.assetId === market.noTokenId;
      if (!isYes && !isNo) continue;

      if (frame.kind === "book") {
        if (isYes) { yesBook = frame.book; yesChanged = true; }
        else { noBook = frame.book; noChanged = true; }
      } else if (frame.kind === "price_change") {
        if (isYes && yesBook) { yesBook = edge.applyPriceChange(yesBook, frame); yesChanged = true; }
        else if (isNo && noBook) { noBook = edge.applyPriceChange(noBook, frame); noChanged = true; }
      }
    }

    if (yesChanged) store.patchBookSide("yes", yesBook);
    if (noChanged) store.patchBookSide("no", noBook);
    if (yesChanged || noChanged) {
      store.setFeed({ lastUpdated: Date.now(), status: "live", label: "Live" });
    }
  }

  /* ---------- Alerts ---------- */

  function syncAlerts() {
    var state = store.get();
    if (!state.alerts.length) {
      if (Object.keys(state.triggeredAlerts).length) store.setTriggeredAlerts({});
      return;
    }
    var triggered = app.evaluateAlerts(state.markets, state.alerts);
    store.setTriggeredAlerts(triggered);

    var user = app.account.currentUser();
    Object.keys(triggered).forEach(function (marketId) {
      var entry = triggered[marketId];
      if (announcedAlerts[entry.alert.id]) return;
      announcedAlerts[entry.alert.id] = true;
      var market = store.findMarket(marketId);
      ui.toast(
        "Alert hit — " + fmt.truncate(market ? market.question : "Tracked market", 46) + " YES at " + fmt.cents(entry.price),
        "ok"
      );
      if (user) {
        app.data.markAlertTriggered(user.id, entry.alert.id).catch(function () {
          /* the visible alert already fired; the timestamp is best effort */
        });
      }
    });
  }

  /* ---------- Auto refresh ---------- */

  function scheduleRefresh() {
    if (refreshTimer) global.clearInterval(refreshTimer);
    refreshTimer = null;
    if (!store.get().autoRefresh) return;
    refreshTimer = global.setInterval(function () {
      if (doc.hidden) return;
      loadMarkets({ background: true });
    }, config.feed.refreshMs);
  }

  /* ---------- Account actions ---------- */

  /* Market-feed failures and saved-desk failures need different plain-English
   * copy, so they do not share one describe helper. */
  function describeDataError(err) {
    return app.supabaseClient.humanizeAuthError(err);
  }

  function requireAccount(message) {
    var state = store.get();
    if (!state.session) {
      store.setDrawerOpen(true);
      ui.setAuthMessage(message || "Sign in to save this.", "");
      return null;
    }
    if (state.profileMissing) {
      store.setDrawerOpen(true);
      ui.toast("Finish setting up your lab first.", "");
      return null;
    }
    return app.account.currentUser();
  }

  function toggleWatch(marketId) {
    var market = store.findMarket(marketId);
    var state = store.get();
    var entry = store.watchEntry(marketId);
    var user = requireAccount("Sign in to keep a watchlist.");
    if (!user) return;

    if (entry) {
      var remaining = state.watchlist.filter(function (row) { return row.id !== entry.id; });
      store.setWatchlist(remaining);
      app.data.removeWatch(user.id, marketId).catch(function (err) {
        store.setWatchlist(state.watchlist);
        ui.toast("Could not remove that market: " + describeDataError(err), "error");
      });
      return;
    }

    if (!market) return;
    app.data
      .addWatch(user.id, market)
      .then(function (row) {
        store.setWatchlist([row].concat(store.get().watchlist));
        ui.toast("Tracking " + fmt.truncate(market.question, 44), "ok");
      })
      .catch(function (err) {
        ui.toast("Could not track that market: " + describeDataError(err), "error");
      });
  }

  function saveSnapshot() {
    var state = store.get();
    var market = store.findMarket(state.selectedId);
    var user = requireAccount("Sign in to save book snapshots.");
    if (!user || !market) return;

    var rows = [];
    if (state.book.yes && state.book.yesStats) {
      rows.push(snapshotRow(market, "yes", state.book.yes, state.book.yesStats));
    }
    if (state.book.no && state.book.noStats) {
      rows.push(snapshotRow(market, "no", state.book.no, state.book.noStats));
    }
    if (!rows.length) return;

    ui.showLoader("Saving both sides of the book…");
    app.data
      .saveSnapshot(user.id, rows)
      .then(function (saved) {
        store.setSnapshots((saved || []).concat(store.get().snapshots));
        ui.toast("Book snapshot saved.", "ok");
      })
      .catch(function (err) {
        ui.toast("Could not save the snapshot: " + describeDataError(err), "error");
      })
      .finally(function () {
        ui.hideLoader();
      });
  }

  function snapshotRow(market, outcome, book, stats) {
    var limit = config.book.levels;
    return {
      marketId: String(market.id),
      question: market.question,
      outcome: outcome,
      tokenId: outcome === "yes" ? market.yesTokenId : market.noTokenId,
      bestBid: stats.bestBid,
      bestAsk: stats.bestAsk,
      mid: stats.mid,
      spread: stats.spread,
      imbalance: stats.imbalance,
      fillPrice: stats.fillPrice,
      depth: {
        bids: book.bids.slice(0, limit),
        asks: book.asks.slice(0, limit),
        capturedFrom: store.get().feed.source || "polymarket-public",
      },
    };
  }

  function saveAlert(watchId, comparator) {
    var state = store.get();
    var watchRow = state.watchlist.filter(function (row) { return String(row.id) === String(watchId); })[0];
    var user = requireAccount("Sign in to set price alerts.");
    if (!user || !watchRow) return;

    var input = doc.querySelector('[data-alert-input="' + watchId + '"]');
    var threshold = input ? Number(input.value) : NaN;
    if (!isFinite(threshold) || threshold <= 0 || threshold >= 1) {
      ui.toast("Enter an alert price between 0.01 and 0.99.", "error");
      return;
    }

    app.data
      .saveAlert(user.id, watchRow, comparator, threshold)
      .then(function (alert) {
        var rest = store.get().alerts.filter(function (row) { return row.id !== alert.id; });
        store.setAlerts(rest.concat([alert]));
        delete announcedAlerts[alert.id];
        syncAlerts();
        ui.toast("Alert set at " + fmt.cents(threshold) + ".", "ok");
      })
      .catch(function (err) {
        ui.toast("Could not save that alert: " + describeDataError(err), "error");
      });
  }

  function clearAlert(alertId) {
    var user = requireAccount();
    if (!user) return;
    var remaining = store.get().alerts.filter(function (row) { return String(row.id) !== String(alertId); });
    store.setAlerts(remaining);
    delete announcedAlerts[alertId];
    syncAlerts();
    app.data.clearAlert(user.id, alertId).catch(function (err) {
      ui.toast("Could not remove that alert: " + describeDataError(err), "error");
    });
  }

  function deleteSnapshot(snapshotId) {
    var user = requireAccount();
    if (!user) return;
    var previous = store.get().snapshots;
    store.setSnapshots(previous.filter(function (row) { return String(row.id) !== String(snapshotId); }));
    app.data.deleteSnapshot(user.id, snapshotId).catch(function (err) {
      store.setSnapshots(previous);
      ui.toast("Could not delete that snapshot: " + describeDataError(err), "error");
    });
  }

  /* ---------- Routing ---------- */

  function viewFromHash() {
    var hash = String(global.location.hash || "");
    if (hash.indexOf("#/") !== 0) return null;
    var name = hash.slice(2).split("?")[0];
    return ["markets", "watchlist", "books"].indexOf(name) >= 0 ? name : null;
  }

  function setView(view, options) {
    if (store.get().view !== view) store.setView(view);
    if (!options || options.updateHash !== false) {
      var target = "#/" + view;
      if (global.location.hash !== target) global.history.replaceState(null, "", target);
    }
  }

  /* ---------- Event wiring ---------- */

  function openDrawer(open) {
    store.setDrawerOpen(open);
    if (open) {
      var focusTarget = doc.getElementById(store.get().session ? "signOutButton" : "authEmail");
      if (focusTarget) global.setTimeout(function () { focusTarget.focus(); }, 220);
    } else {
      var toggle = doc.getElementById("menuToggle");
      if (toggle) toggle.focus();
    }
  }

  function onDocumentClick(event) {
    var trigger = event.target.closest ? event.target.closest("[data-action], [data-view]") : null;
    if (!trigger) return;

    var view = trigger.getAttribute("data-view");
    if (view) {
      setView(view);
      if (store.get().drawerOpen) openDrawer(false);
      return;
    }

    var action = trigger.getAttribute("data-action");
    if (!action) return;

    if (action === "select") {
      var marketId = trigger.getAttribute("data-market-id");
      store.setSelected(marketId);
      setView("markets");
      loadBook(marketId);
      var panel = doc.getElementById("bookPanel");
      if (panel && global.innerWidth <= 1120) panel.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    if (action === "watch" || action === "unwatch-row") {
      toggleWatch(trigger.getAttribute("data-market-id"));
      return;
    }
    if (action === "save-alert") {
      saveAlert(trigger.getAttribute("data-watch-id"), trigger.getAttribute("data-comparator"));
      return;
    }
    if (action === "clear-alert") {
      clearAlert(trigger.getAttribute("data-alert-id"));
      return;
    }
    if (action === "delete-snapshot") {
      deleteSnapshot(trigger.getAttribute("data-snapshot-id"));
      return;
    }
    if (action === "retry-markets") {
      loadMarkets({});
      return;
    }
    if (action === "retry-book") {
      loadBook(store.get().selectedId);
      return;
    }
    if (action === "retry-account") {
      app.account.refresh();
      return;
    }
    if (action === "reset-filters") {
      store.setSearch("");
      store.setFilter("all");
      return;
    }
    if (action === "open-account") {
      openDrawer(true);
      return;
    }
    if (action === "go-markets") {
      setView("markets");
    }
  }

  function wireEvents() {
    doc.addEventListener("click", onDocumentClick);

    doc.getElementById("menuToggle").addEventListener("click", function () {
      openDrawer(!store.get().drawerOpen);
    });
    doc.getElementById("drawerClose").addEventListener("click", function () {
      openDrawer(false);
    });
    doc.getElementById("drawerBackdrop").addEventListener("click", function () {
      openDrawer(false);
    });
    doc.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && store.get().drawerOpen) openDrawer(false);
    });
    global.addEventListener("resize", function () {
      if (global.innerWidth > 900 && store.get().drawerOpen) store.setDrawerOpen(false);
    });

    doc.getElementById("scanButton").addEventListener("click", function () {
      setView("markets");
      loadMarkets({});
      var panel = doc.getElementById("marketsPanel");
      if (panel) panel.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    doc.getElementById("refreshButton").addEventListener("click", function () {
      loadMarkets({});
      if (store.get().selectedId) loadBook(store.get().selectedId);
    });

    doc.getElementById("marketSearch").addEventListener("input", function (event) {
      var value = event.target.value;
      if (searchTimer) global.clearTimeout(searchTimer);
      searchTimer = global.setTimeout(function () {
        store.setSearch(value);
      }, 180);
    });

    doc.getElementById("sortSelect").addEventListener("change", function (event) {
      store.setSort(event.target.value);
    });

    doc.getElementById("filterChips").addEventListener("click", function (event) {
      var chip = event.target.closest("[data-filter]");
      if (chip) store.setFilter(chip.getAttribute("data-filter"));
    });

    doc.getElementById("liveToggle").addEventListener("change", function (event) {
      store.setLiveStream(event.target.checked);
      if (!event.target.checked) {
        detachStream();
      } else {
        var market = store.findMarket(store.get().selectedId);
        if (market) attachStream(market);
      }
    });

    doc.getElementById("autoRefreshToggle").addEventListener("change", function (event) {
      store.setAutoRefresh(event.target.checked);
      scheduleRefresh();
    });

    doc.getElementById("watchSelectedButton").addEventListener("click", function () {
      toggleWatch(store.get().selectedId);
    });

    doc.getElementById("saveSnapshotButton").addEventListener("click", saveSnapshot);

    doc.getElementById("authForm").addEventListener("submit", function (event) {
      event.preventDefault();
      var email = doc.getElementById("authEmail").value.trim();
      var password = doc.getElementById("authPassword").value;
      if (!email || password.length < 8) {
        ui.setAuthMessage("Enter your email and a password of at least 8 characters.", "error");
        return;
      }
      ui.setAuthMessage("", "");
      var mode = store.get().authMode;
      var run = mode === "signup" ? app.account.signUp(email, password) : app.account.signIn(email, password);
      run.catch(function (err) {
        ui.setAuthMessage(app.supabaseClient.humanizeAuthError(err), "error");
      });
    });

    doc.getElementById("authToggleMode").addEventListener("click", function () {
      store.setAuthMode(store.get().authMode === "signup" ? "signin" : "signup");
      ui.setAuthMessage("", "");
    });

    doc.getElementById("signOutButton").addEventListener("click", function () {
      app.account.signOut().catch(function (err) {
        ui.setAuthMessage(app.supabaseClient.humanizeAuthError(err), "error");
      });
    });

    doc.getElementById("profileSave").addEventListener("click", function () {
      var name = doc.getElementById("profileName").value.trim();
      if (!name) {
        ui.setAuthMessage("Add a desk name to finish setup.", "error");
        return;
      }
      app.account
        .completeProfile(name)
        .then(function () {
          ui.setAuthMessage("Setup complete.", "ok");
          ui.toast("Your lab is ready.", "ok");
        })
        .catch(function (err) {
          ui.setAuthMessage(app.supabaseClient.humanizeAuthError(err), "error");
        });
    });

    global.addEventListener("hashchange", function () {
      var view = viewFromHash();
      if (view) setView(view, { updateHash: false });
    });

    doc.addEventListener("visibilitychange", function () {
      if (!doc.hidden && store.get().autoRefresh) loadMarkets({ background: true });
    });

    global.addEventListener("beforeunload", detachStream);
  }

  /* ---------- Boot ---------- */

  function boot() {
    store.subscribe(function (state, reason) {
      repaint(reason);
      if (reason === "watchlist" || reason === "alerts") syncAlerts();
    });

    wireEvents();

    var routed = viewFromHash();
    setView(routed || store.get().view, { updateHash: true });

    render.all(store.get());
    scheduleRefresh();

    loadMarkets({});

    app.account
      .init({
        onStatus: function (message, tone) {
          ui.setAuthMessage(message, tone);
        },
      })
      .catch(function () {
        /* the market scan works without an account */
      });
  }

  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})(window);
