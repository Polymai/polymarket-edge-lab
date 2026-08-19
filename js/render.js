/* Polymarket Edge Lab — rendering.
 * Reads state and writes DOM. Render functions never mutate state, never
 * fetch and never route. Also owns the reusable app-level loader and toasts.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var fmt = app.format;
  var esc = fmt.escapeHtml;
  var doc = global.document;

  var nodes = {};

  function el(id) {
    if (!nodes[id]) nodes[id] = doc.getElementById(id);
    return nodes[id];
  }

  function setText(id, text) {
    var node = el(id);
    if (node && node.textContent !== text) node.textContent = text;
  }

  function setStateBox(id, options) {
    var node = el(id);
    if (!node) return;
    if (!options) {
      node.setAttribute("data-visible", "false");
      node.innerHTML = "";
      return;
    }
    node.className = "statebox" + (options.tone === "error" ? " statebox--error" : "");
    node.setAttribute("data-visible", "true");
    node.innerHTML =
      (options.loading ? '<span class="spinner" aria-hidden="true"></span>' : "") +
      '<p class="statebox__title">' + esc(options.title) + "</p>" +
      (options.body ? '<p class="statebox__body">' + esc(options.body) + "</p>" : "") +
      (options.action || "");
  }

  /* ---------- Feed telemetry ---------- */

  function renderFeed(state) {
    var feed = state.feed;
    var pill = el("feedPill");
    if (pill) pill.setAttribute("data-state", feed.status);
    setText("feedLabel", feed.label);
    setText("feedLatency", feed.latencyMs ? fmt.latency(feed.latencyMs) : "");

    var sourceLabel =
      feed.source === "local-snapshot"
        ? "Local snapshot service"
        : feed.source === "polymarket-public"
        ? "Public Polymarket feed"
        : "Not connected";
    var updated = feed.lastUpdated ? " · updated " + fmt.timeAgo(feed.lastUpdated) : "";
    setText("feedSourceNote", "Source: " + sourceLabel + updated);
  }

  /* ---------- Desk metrics ---------- */

  function metricCard(label, value, hint, tone) {
    return (
      '<article class="metric' + (tone ? " metric--" + tone : "") + '">' +
      '<p class="metric__label">' + esc(label) + "</p>" +
      '<p class="metric__value">' + esc(value) + "</p>" +
      '<p class="metric__hint">' + esc(hint) + "</p>" +
      "</article>"
    );
  }

  function renderMetrics(state) {
    var host = el("metricsStrip");
    if (!host) return;

    if (state.marketsLoading && !state.markets.length) {
      host.innerHTML =
        metricCard("Open markets", "—", "Loading scan…") +
        metricCard("Median spread", "—", "Loading scan…") +
        metricCard("Top edge score", "—", "Loading scan…") +
        metricCard("Resting liquidity", "—", "Loading scan…") +
        metricCard("Watching", "—", "Loading scan…");
      return;
    }

    var m = app.store.metrics();
    var topHint = m.topEdge ? fmt.truncate(m.topEdge.question, 46) : "No market ranked yet";
    var eventHint = m.widestEvent
      ? fmt.truncate(m.widestEvent.title || "Multi-outcome event", 40) + " at " + fmt.percent(m.widestEvent.total)
      : "No multi-outcome event in view";

    host.innerHTML =
      metricCard("Open markets", fmt.integer(m.marketCount), "In the current scan") +
      metricCard("Median spread", fmt.spread(m.medianSpread), "Across scanned books", "yes") +
      metricCard("Top edge score", m.topEdge ? String(m.topEdge.edge.score) : "—", topHint, "accent") +
      metricCard("Widest event set", m.widestEvent ? fmt.signedPercent(m.widestEvent.overround, 1) : "—", eventHint, "warn") +
      metricCard("Watching", fmt.integer(m.watchedCount), state.session ? "Synced to your account" : "Sign in to keep a list");
  }

  /* ---------- Market rows ---------- */

  function marketRow(state, market, options) {
    var watched = app.store.isWatched(market.id);
    var selected = state.selectedId === market.id;
    var triggered = state.triggeredAlerts[market.id];
    var reasons = market.edge && market.edge.reasons.length ? market.edge.reasons.join(" · ") : "";
    var meta = [fmt.endsOn(market.endDate), reasons].filter(Boolean).join(" · ");
    var change = market.change24h;

    var alertRow = "";
    if (triggered) {
      alertRow =
        '<p class="market-row__alert">Alert hit: YES at ' +
        esc(fmt.cents(triggered.price)) +
        " (" +
        esc(triggered.alert.comparator) +
        " " +
        esc(fmt.cents(triggered.alert.threshold)) +
        ")</p>";
    } else if (options && options.alert) {
      alertRow =
        '<p class="market-row__alert">Alert set: YES ' +
        esc(options.alert.comparator) +
        " " +
        esc(fmt.cents(options.alert.threshold)) +
        '<button type="button" class="btn btn--sm btn--ghost" data-action="clear-alert" data-alert-id="' +
        esc(options.alert.id) +
        '">Remove alert</button></p>';
    }

    return (
      '<article class="market-row' + (selected ? " is-selected" : "") + '" data-market-id="' + esc(market.id) + '">' +
      '<div class="market-row__q">' +
      '<button type="button" class="market-row__select" data-action="select" data-market-id="' + esc(market.id) + '">' +
      esc(market.question) +
      "</button>" +
      (meta ? '<span class="market-row__meta">' + esc(meta) + "</span>" : "") +
      "</div>" +
      '<div class="market-row__cells">' +
      '<div class="cell cell--yes" data-label="YES">' +
      esc(fmt.cents(market.yesPrice)) +
      (change ? '<span class="cell__sub">' + esc(fmt.signedCents(change)) + "</span>" : "") +
      "</div>" +
      '<div class="cell cell--no" data-label="NO">' + esc(fmt.cents(market.noPrice)) + "</div>" +
      '<div class="cell cell--dim" data-label="Spread">' + esc(fmt.spread(market.spread)) + "</div>" +
      '<div class="cell cell--dim cell--vol" data-label="24h vol">' + esc(fmt.money(market.volume24h)) + "</div>" +
      '<div class="cell" data-label="Edge"><span class="edge-chip" data-band="' +
      esc(market.edge ? market.edge.band : "low") +
      '">' +
      esc(market.edge ? String(market.edge.score) : "—") +
      "</span></div>" +
      "</div>" +
      '<button type="button" class="market-row__watch" data-action="watch" data-market-id="' +
      esc(market.id) +
      '" aria-pressed="' +
      (watched ? "true" : "false") +
      '" aria-label="' +
      esc((watched ? "Remove from watchlist: " : "Add to watchlist: ") + fmt.truncate(market.question, 60)) +
      '">' +
      (watched ? "★" : "☆") +
      "</button>" +
      alertRow +
      "</article>"
    );
  }

  function renderMarkets(state) {
    var host = el("marketList");
    if (!host) return;

    if (state.marketsLoading && !state.markets.length) {
      host.innerHTML = "";
      setText("marketsCount", "Loading markets…");
      setStateBox("marketListStatus", {
        loading: true,
        title: "Reading the live market feed",
        body: "Pulling open markets and their quoted books.",
      });
      return;
    }

    if (state.marketsError) {
      host.innerHTML = "";
      setText("marketsCount", "Feed unavailable");
      setStateBox("marketListStatus", {
        tone: "error",
        title: "Could not load the market feed",
        body: state.marketsError,
        action: '<button type="button" class="btn btn--primary" data-action="retry-markets">Try again</button>',
      });
      return;
    }

    var rows = app.store.visibleMarkets();
    setText(
      "marketsCount",
      rows.length + " of " + state.markets.length + " open markets" + (state.search ? ' matching "' + state.search + '"' : "")
    );

    if (!rows.length) {
      host.innerHTML = "";
      setStateBox("marketListStatus", {
        title: "No markets match this view",
        body: "Clear the search box or switch back to All open to see the full scan.",
        action: '<button type="button" class="btn btn--ghost" data-action="reset-filters">Reset filters</button>',
      });
      return;
    }

    setStateBox("marketListStatus", null);
    // Rebuilding the list resets its scroll box; put the reader back where they were.
    var scrollTop = host.scrollTop;
    host.innerHTML = rows
      .map(function (market) {
        return marketRow(state, market, null);
      })
      .join("");
    if (scrollTop) host.scrollTop = scrollTop;
  }

  /* ---------- Watchlist view ---------- */

  function alertControl(row, alert) {
    var value = alert ? Number(alert.threshold) : "";
    return (
      '<div class="market-row__alert">' +
      '<label class="sr-only" for="alert-' + esc(row.id) + '">Alert price for ' + esc(fmt.truncate(row.question, 40)) + "</label>" +
      '<input class="field__input" id="alert-' + esc(row.id) + '" type="number" min="0.01" max="0.99" step="0.01" ' +
      'style="max-width:110px" placeholder="0.65" value="' + esc(value === "" ? "" : String(value)) + '" data-alert-input="' + esc(row.id) + '" />' +
      '<button type="button" class="btn btn--sm btn--ghost" data-action="save-alert" data-watch-id="' + esc(row.id) + '" data-comparator="above">Alert above</button>' +
      '<button type="button" class="btn btn--sm btn--ghost" data-action="save-alert" data-watch-id="' + esc(row.id) + '" data-comparator="below">Alert below</button>' +
      (alert
        ? '<button type="button" class="btn btn--sm btn--ghost" data-action="clear-alert" data-alert-id="' + esc(alert.id) + '">Remove</button>'
        : "") +
      "</div>"
    );
  }

  function renderWatchlist(state) {
    var host = el("watchlistList");
    if (!host) return;

    if (!state.session) {
      host.innerHTML = "";
      setText("watchlistCount", "Keep a list of the markets you actually trade.");
      setStateBox("watchlistStatus", {
        title: "Sign in to keep a watchlist",
        body: "Your tracked markets, price alerts and saved books stay on your account across devices.",
        action: '<button type="button" class="btn btn--primary" data-action="open-account">Sign in</button>',
      });
      return;
    }

    if (state.profileMissing) {
      host.innerHTML = "";
      setStateBox("watchlistStatus", {
        title: "Finish setting up your lab",
        body: "Add a desk name in the account panel to start saving markets.",
        action: '<button type="button" class="btn btn--primary" data-action="open-account">Open account panel</button>',
      });
      return;
    }

    if (state.watchlistLoading) {
      host.innerHTML = "";
      setStateBox("watchlistStatus", { loading: true, title: "Loading your watchlist" });
      return;
    }

    if (state.watchlistError) {
      host.innerHTML = "";
      setStateBox("watchlistStatus", {
        tone: "error",
        title: "Could not load your watchlist",
        body: state.watchlistError,
        action: '<button type="button" class="btn btn--primary" data-action="retry-account">Try again</button>',
      });
      return;
    }

    if (!state.watchlist.length) {
      host.innerHTML = "";
      setText("watchlistCount", "Nothing tracked yet.");
      setStateBox("watchlistStatus", {
        title: "No markets tracked yet",
        body: "Star any market in the live scan and it shows up here with live prices and an optional price alert.",
        action: '<button type="button" class="btn btn--primary" data-action="go-markets">Open the live scan</button>',
      });
      return;
    }

    setStateBox("watchlistStatus", null);
    setText("watchlistCount", state.watchlist.length + " tracked market" + (state.watchlist.length === 1 ? "" : "s"));

    var alertsByWatch = {};
    state.alerts.forEach(function (alert) {
      alertsByWatch[String(alert.watchlist_market_id)] = alert;
    });

    host.innerHTML = state.watchlist
      .map(function (row) {
        var market = app.store.findMarket(row.market_id);
        var alert = alertsByWatch[String(row.id)] || null;
        if (market) {
          return marketRow(state, market, null).replace(
            "</article>",
            alertControl(row, alert) + "</article>"
          );
        }
        return (
          '<article class="market-row" data-market-id="' + esc(row.market_id) + '">' +
          '<div class="market-row__q">' +
          '<button type="button" class="market-row__select" data-action="select" data-market-id="' + esc(row.market_id) + '">' +
          esc(row.question) +
          "</button>" +
          '<span class="market-row__meta">Not in the current scan — prices update when it returns</span>' +
          "</div>" +
          '<button type="button" class="market-row__watch" data-action="unwatch-row" data-market-id="' +
          esc(row.market_id) +
          '" aria-pressed="true" aria-label="Remove from watchlist: ' +
          esc(fmt.truncate(row.question, 60)) +
          '">★</button>' +
          alertControl(row, alert) +
          "</article>"
        );
      })
      .join("");
  }

  /* ---------- Two-sided L2 book ---------- */

  function levelRows(levels, side, maxSize, limit) {
    if (!levels.length) {
      return '<p class="level"><span class="level__size">No resting orders</span></p>';
    }
    return levels
      .slice(0, limit)
      .map(function (level, index) {
        var depth = maxSize > 0 ? Math.max(4, Math.round((level.size / maxSize) * 100)) : 0;
        return (
          '<p class="level level--' + side + (index === 0 ? " is-best" : "") + '" style="--depth:' + depth + '%">' +
          '<span class="level__fill" aria-hidden="true"></span>' +
          '<span class="level__price">' + esc(fmt.cents(level.price, 1)) + "</span>" +
          '<span class="level__size">' + esc(fmt.shares(level.size)) + "</span>" +
          "</p>"
        );
      })
      .join("");
  }

  function bookBlock(title, tone, book, stats, limit) {
    if (!book) return "";
    var sizes = book.bids.concat(book.asks).map(function (level) { return level.size; });
    var maxSize = sizes.length ? Math.max.apply(null, sizes) : 0;
    return (
      '<div class="book book--' + tone + '">' +
      '<div class="book__head">' +
      '<h3 class="book__title">' + esc(title) + "</h3>" +
      '<span class="book__mid">Mid ' + esc(fmt.cents(stats ? stats.mid : null)) + " · " + esc(fmt.spread(stats ? stats.spread : null)) + " wide</span>" +
      "</div>" +
      '<div class="book__cols">' +
      '<div class="book__side">' +
      '<div class="book__sidelabel"><span>Bids</span><span>Size</span></div>' +
      levelRows(book.bids, "bid", maxSize, limit) +
      "</div>" +
      '<div class="book__side">' +
      '<div class="book__sidelabel"><span>Asks</span><span>Size</span></div>' +
      levelRows(book.asks, "ask", maxSize, limit) +
      "</div>" +
      "</div>" +
      "</div>"
    );
  }

  function bookStat(label, value, tone) {
    return (
      '<div class="bookstat' + (tone ? " bookstat--" + tone : "") + '">' +
      '<p class="bookstat__label">' + esc(label) + "</p>" +
      '<p class="bookstat__value">' + esc(value) + "</p>" +
      "</div>"
    );
  }

  function renderBook(state) {
    var yesHost = el("bookYes");
    var noHost = el("bookNo");
    var statsHost = el("bookStats");
    if (!yesHost || !noHost || !statsHost) return;

    var market = app.store.findMarket(state.selectedId);
    var book = state.book;
    var watchBtn = el("watchSelectedButton");
    var saveBtn = el("saveSnapshotButton");

    var hasBook = !!(book.yes || book.no);
    if (watchBtn) {
      watchBtn.disabled = !market;
      watchBtn.textContent = market && app.store.isWatched(market.id) ? "Remove from watchlist" : "Add to watchlist";
    }
    if (saveBtn) saveBtn.disabled = !hasBook;

    if (!market) {
      yesHost.innerHTML = "";
      noHost.innerHTML = "";
      statsHost.innerHTML = "";
      setText("bookTitle", "Pick a market to load its two-sided book.");
      setText("bookMeta", "");
      setStateBox("bookStatus", {
        title: "No market open",
        body: "Choose any row in the live scan to load the YES and NO order books side by side.",
      });
      return;
    }

    setText("bookTitle", market.question);

    if (book.loading) {
      yesHost.innerHTML = "";
      noHost.innerHTML = "";
      statsHost.innerHTML = "";
      setText("bookMeta", "");
      setStateBox("bookStatus", { loading: true, title: "Loading both sides of the book" });
      return;
    }

    if (book.error) {
      yesHost.innerHTML = "";
      noHost.innerHTML = "";
      statsHost.innerHTML = "";
      setText("bookMeta", "");
      setStateBox("bookStatus", {
        tone: "error",
        title: "Order book unavailable",
        body: book.error,
        action: '<button type="button" class="btn btn--primary" data-action="retry-book">Try again</button>',
      });
      return;
    }

    if (!hasBook) {
      yesHost.innerHTML = "";
      noHost.innerHTML = "";
      statsHost.innerHTML = "";
      setStateBox("bookStatus", { title: "No resting orders", body: "This market has an empty book right now." });
      return;
    }

    setStateBox("bookStatus", null);

    var yesStats = book.yesStats;
    var meta = [
      fmt.endsOn(market.endDate),
      market.eventTitle ? fmt.truncate(market.eventTitle, 46) : "",
      "24h " + fmt.money(market.volume24h),
      book.updatedAt ? "book " + fmt.timeAgo(book.updatedAt) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    setText("bookMeta", meta);

    statsHost.innerHTML =
      bookStat("YES mid", fmt.cents(yesStats ? yesStats.mid : null), "yes") +
      bookStat("Spread", fmt.spread(yesStats ? yesStats.spread : null)) +
      bookStat("Imbalance", yesStats && yesStats.imbalance !== null ? fmt.signedPercent(yesStats.imbalance, 0) : fmt.EM_DASH, "accent") +
      bookStat(
        "$1k fill",
        yesStats && yesStats.fillPrice !== null ? fmt.cents(yesStats.fillPrice) : fmt.EM_DASH,
        "warn"
      ) +
      bookStat("Slippage", yesStats && yesStats.slippage !== null ? fmt.signedCents(yesStats.slippage) : fmt.EM_DASH) +
      bookStat("Bid depth", yesStats ? fmt.shares(yesStats.bidDepth) : fmt.EM_DASH);

    var limit = app.config.book.levels;
    yesHost.innerHTML = bookBlock("YES book", "yes", book.yes, book.yesStats, limit);
    noHost.innerHTML = bookBlock("NO book", "no", book.no, book.noStats, limit);
  }

  /* ---------- Saved books ---------- */

  function renderSnapshots(state) {
    var host = el("snapshotList");
    if (!host) return;

    if (!state.session) {
      host.innerHTML = "";
      setStateBox("snapshotStatus", {
        title: "Sign in to save books",
        body: "Pin the state of any order book and compare it against the live book later.",
        action: '<button type="button" class="btn btn--primary" data-action="open-account">Sign in</button>',
      });
      return;
    }

    if (state.snapshotsLoading) {
      host.innerHTML = "";
      setStateBox("snapshotStatus", { loading: true, title: "Loading saved books" });
      return;
    }

    if (state.snapshotsError) {
      host.innerHTML = "";
      setStateBox("snapshotStatus", {
        tone: "error",
        title: "Could not load saved books",
        body: state.snapshotsError,
        action: '<button type="button" class="btn btn--primary" data-action="retry-account">Try again</button>',
      });
      return;
    }

    if (!state.snapshots.length) {
      host.innerHTML = "";
      setStateBox("snapshotStatus", {
        title: "No saved books yet",
        body: "Open a market, then use Save snapshot to pin both sides of the book with its mid, spread and imbalance.",
        action: '<button type="button" class="btn btn--primary" data-action="go-markets">Open the live scan</button>',
      });
      return;
    }

    setStateBox("snapshotStatus", null);
    setText("snapshotCount", state.snapshots.length + " saved book" + (state.snapshots.length === 1 ? "" : "s") + ", newest first");

    host.innerHTML = state.snapshots
      .map(function (row) {
        return (
          '<article class="snapcard">' +
          '<p class="snapcard__q">' + esc(fmt.truncate(row.question, 96)) + "</p>" +
          '<p class="snapcard__meta">' + esc(String(row.outcome).toUpperCase()) + " · " + esc(fmt.dateTime(row.captured_at)) + "</p>" +
          '<div class="snapcard__grid">' +
          '<p class="snapcard__stat"><span>Mid</span>' + esc(fmt.cents(row.mid_price)) + "</p>" +
          '<p class="snapcard__stat"><span>Spread</span>' + esc(fmt.spread(row.spread)) + "</p>" +
          '<p class="snapcard__stat"><span>Imbalance</span>' + esc(row.imbalance === null ? fmt.EM_DASH : fmt.signedPercent(row.imbalance, 0)) + "</p>" +
          '<p class="snapcard__stat"><span>$1k fill</span>' + esc(fmt.cents(row.fill_price)) + "</p>" +
          "</div>" +
          '<div class="snapcard__actions">' +
          '<button type="button" class="btn btn--sm btn--ghost" data-action="select" data-market-id="' + esc(row.market_id) + '">Open live book</button>' +
          '<button type="button" class="btn btn--sm btn--ghost" data-action="delete-snapshot" data-snapshot-id="' + esc(row.id) + '">Delete</button>' +
          "</div>" +
          "</article>"
        );
      })
      .join("");
  }

  /* ---------- Account panel ---------- */

  function renderAccount(state) {
    var signedIn = !!state.session;
    var authPanel = el("authPanel");
    var sessionBlock = el("sessionBlock");
    var profileGate = el("profileGate");

    if (authPanel) authPanel.hidden = signedIn;
    if (sessionBlock) sessionBlock.hidden = !signedIn;
    if (profileGate) profileGate.hidden = !(signedIn && state.profileMissing);

    if (signedIn) {
      var user = state.session.user || {};
      setText("sessionEmail", user.email || "Signed in");
      setText(
        "sessionSummary",
        state.profileMissing
          ? "Finish setup below to start saving markets."
          : state.watchlist.length + " tracked · " + state.snapshots.length + " saved book" + (state.snapshots.length === 1 ? "" : "s")
      );
      setText("menuToggleLabel", state.profile && state.profile.display_name ? fmt.truncate(state.profile.display_name, 14) : "Account");
    } else {
      setText("menuToggleLabel", "Account");
    }

    var signup = state.authMode === "signup";
    setText("authHeading", signup ? "Create your lab account" : "Sign in to save your work");
    setText("authSubmit", state.authBusy ? "Working…" : signup ? "Create account" : "Sign in");
    setText("authToggleMode", signup ? "Already have an account? Sign in" : "New here? Create an account");
    var submit = el("authSubmit");
    if (submit) submit.disabled = state.authBusy;
    var profileSave = el("profileSave");
    if (profileSave) {
      profileSave.disabled = state.authBusy;
      profileSave.textContent = state.authBusy ? "Saving…" : "Finish setup";
    }
    var password = el("authPassword");
    if (password) password.setAttribute("autocomplete", signup ? "new-password" : "current-password");
  }

  /* ---------- Controls + views ---------- */

  function renderControls(state) {
    var search = el("marketSearch");
    if (search && doc.activeElement !== search && search.value !== state.search) search.value = state.search;

    var sort = el("sortSelect");
    if (sort && sort.value !== state.sort) sort.value = state.sort;

    var chips = doc.querySelectorAll("#filterChips .chip");
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle("is-active", chips[i].getAttribute("data-filter") === state.filter);
    }

    var navItems = doc.querySelectorAll(".viewnav__item");
    for (var j = 0; j < navItems.length; j++) {
      var active = navItems[j].getAttribute("data-view") === state.view;
      navItems[j].classList.toggle("is-active", active);
      if (active) navItems[j].setAttribute("aria-current", "page");
      else navItems[j].removeAttribute("aria-current");
    }

    var live = el("liveToggle");
    if (live && live.checked !== state.liveStream) live.checked = state.liveStream;
    var auto = el("autoRefreshToggle");
    if (auto && auto.checked !== state.autoRefresh) auto.checked = state.autoRefresh;

    var drawer = el("appDrawer");
    var backdrop = el("drawerBackdrop");
    var toggle = el("menuToggle");
    if (drawer) {
      drawer.classList.toggle("is-open", state.drawerOpen);
      drawer.setAttribute("aria-hidden", state.drawerOpen ? "false" : "true");
    }
    if (backdrop) backdrop.hidden = !state.drawerOpen;
    if (toggle) toggle.setAttribute("aria-expanded", state.drawerOpen ? "true" : "false");
  }

  function renderViews(state) {
    var map = { markets: "viewMarkets", watchlist: "viewWatchlist", books: "viewBooks" };
    Object.keys(map).forEach(function (key) {
      var node = el(map[key]);
      if (node) node.hidden = state.view !== key;
    });
  }

  /* ---------- App loader + toasts ---------- */

  var loaderDepth = 0;

  var ui = {
    showLoader: function (text) {
      loaderDepth += 1;
      var node = el("appLoader");
      if (!node) return;
      setText("appLoaderText", text || "Working…");
      node.hidden = false;
      node.setAttribute("aria-busy", "true");
    },
    hideLoader: function () {
      loaderDepth = Math.max(0, loaderDepth - 1);
      if (loaderDepth > 0) return;
      var node = el("appLoader");
      if (!node) return;
      node.hidden = true;
      node.setAttribute("aria-busy", "false");
    },
    toast: function (message, tone) {
      var host = el("toastRegion");
      if (!host) return;
      var node = doc.createElement("p");
      node.className = "toast";
      node.setAttribute("data-tone", tone || "");
      node.textContent = message;
      host.appendChild(node);
      global.setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 4200);
    },
    setAuthMessage: function (message, tone) {
      var node = el("authMessage");
      if (!node) return;
      node.textContent = message || "";
      node.setAttribute("data-tone", tone || "");
    },
  };

  function renderAll(state) {
    renderFeed(state);
    renderMetrics(state);
    renderControls(state);
    renderViews(state);
    renderMarkets(state);
    renderBook(state);
    renderWatchlist(state);
    renderSnapshots(state);
    renderAccount(state);
  }

  app.render = {
    all: renderAll,
    feed: renderFeed,
    metrics: renderMetrics,
    markets: renderMarkets,
    book: renderBook,
    watchlist: renderWatchlist,
    snapshots: renderSnapshots,
    account: renderAccount,
    controls: renderControls,
    views: renderViews,
  };
  app.ui = ui;
})(window);
