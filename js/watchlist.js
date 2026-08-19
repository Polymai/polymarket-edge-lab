/* Polymarket Edge Lab — saved-desk data access.
 * Owns every Supabase read/write for the app-local tables: profiles,
 * watchlist_markets, edge_alerts and book_snapshots. No rendering here.
 * The client is scoped to the app schema, so local table names are used.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});

  function client() {
    var instance = app.supabaseClient.getClient();
    if (!instance) {
      var reason = app.supabaseClient.initError();
      throw new Error(reason ? reason.message : "Account features are unavailable.");
    }
    return instance;
  }

  function unwrap(result) {
    if (result && result.error) throw result.error;
    return result ? result.data : null;
  }

  var data = {
    /* ---------- profiles ---------- */

    loadProfile: function (userId) {
      return client()
        .from("profiles")
        .select("id, email, display_name, benchmark_notional, created_at")
        .eq("id", userId)
        .maybeSingle()
        .then(unwrap);
    },

    /* Created only after an explicit app-level action, never during bootstrap. */
    createProfile: function (userId, email, displayName) {
      return client()
        .from("profiles")
        .upsert(
          {
            id: userId,
            email: email || null,
            display_name: displayName || null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "id" }
        )
        .select("id, email, display_name, benchmark_notional, created_at")
        .single()
        .then(unwrap);
    },

    /* ---------- watchlist ---------- */

    listWatchlist: function (userId) {
      return client()
        .from("watchlist_markets")
        .select("id, market_id, condition_id, question, slug, yes_token_id, no_token_id, note, created_at")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .then(unwrap);
    },

    addWatch: function (userId, market) {
      return client()
        .from("watchlist_markets")
        .upsert(
          {
            user_id: userId,
            market_id: String(market.id),
            condition_id: market.conditionId || null,
            question: market.question,
            slug: market.slug || null,
            yes_token_id: market.yesTokenId || null,
            no_token_id: market.noTokenId || null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,market_id" }
        )
        .select("id, market_id, condition_id, question, slug, yes_token_id, no_token_id, note, created_at")
        .single()
        .then(unwrap);
    },

    removeWatch: function (userId, marketId) {
      return client()
        .from("watchlist_markets")
        .delete()
        .eq("user_id", userId)
        .eq("market_id", String(marketId))
        .then(unwrap);
    },

    /* ---------- alerts ---------- */

    listAlerts: function (userId) {
      return client()
        .from("edge_alerts")
        .select("id, watchlist_market_id, market_id, metric, comparator, threshold, is_active, last_triggered_at, created_at")
        .eq("user_id", userId)
        .eq("is_active", true)
        .then(unwrap);
    },

    saveAlert: function (userId, watchRow, comparator, threshold) {
      return client()
        .from("edge_alerts")
        .upsert(
          {
            user_id: userId,
            watchlist_market_id: watchRow.id,
            market_id: String(watchRow.market_id),
            metric: "yes_mid",
            comparator: comparator === "below" ? "below" : "above",
            threshold: threshold,
            is_active: true,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "user_id,watchlist_market_id,metric" }
        )
        .select("id, watchlist_market_id, market_id, metric, comparator, threshold, is_active, last_triggered_at, created_at")
        .single()
        .then(unwrap);
    },

    clearAlert: function (userId, alertId) {
      return client()
        .from("edge_alerts")
        .delete()
        .eq("user_id", userId)
        .eq("id", alertId)
        .then(unwrap);
    },

    markAlertTriggered: function (userId, alertId) {
      return client()
        .from("edge_alerts")
        .update({ last_triggered_at: new Date().toISOString() })
        .eq("user_id", userId)
        .eq("id", alertId)
        .then(unwrap);
    },

    /* ---------- book snapshots ---------- */

    listSnapshots: function (userId) {
      return client()
        .from("book_snapshots")
        .select("id, market_id, question, outcome, token_id, best_bid, best_ask, mid_price, spread, imbalance, fill_price, depth, captured_at")
        .eq("user_id", userId)
        .order("captured_at", { ascending: false })
        .limit(40)
        .then(unwrap);
    },

    saveSnapshot: function (userId, rows) {
      return client()
        .from("book_snapshots")
        .insert(
          rows.map(function (row) {
            return {
              user_id: userId,
              market_id: row.marketId,
              question: row.question,
              outcome: row.outcome,
              token_id: row.tokenId,
              best_bid: row.bestBid,
              best_ask: row.bestAsk,
              mid_price: row.mid,
              spread: row.spread,
              imbalance: row.imbalance,
              fill_price: row.fillPrice,
              depth: row.depth,
              captured_at: new Date().toISOString(),
            };
          })
        )
        .select("id, market_id, question, outcome, token_id, best_bid, best_ask, mid_price, spread, imbalance, fill_price, depth, captured_at")
        .then(unwrap);
    },

    deleteSnapshot: function (userId, snapshotId) {
      return client()
        .from("book_snapshots")
        .delete()
        .eq("user_id", userId)
        .eq("id", snapshotId)
        .then(unwrap);
    },
  };

  /* Pure helper: which active alerts the current scan has crossed. */
  function evaluateAlerts(markets, alerts) {
    var byId = {};
    markets.forEach(function (market) { byId[market.id] = market; });

    var triggered = {};
    (alerts || []).forEach(function (alert) {
      var market = byId[String(alert.market_id)];
      if (!market) return;
      var price = market.mid !== null && market.mid !== undefined ? market.mid : market.yesPrice;
      if (typeof price !== "number" || !isFinite(price)) return;
      var threshold = Number(alert.threshold);
      if (!isFinite(threshold)) return;
      var hit = alert.comparator === "below" ? price <= threshold : price >= threshold;
      if (hit) triggered[String(alert.market_id)] = { alert: alert, price: price };
    });
    return triggered;
  }

  app.data = data;
  app.evaluateAlerts = evaluateAlerts;
})(window);
