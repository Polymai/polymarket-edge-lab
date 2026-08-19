/* Polymarket Edge Lab — market data access.
 * Owns the network boundary only: same-origin snapshot service first, public
 * Polymarket endpoints as fallback, plus the live book websocket. Every call
 * has an explicit timeout, a bounded retry and a reported failure reason.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var config = app.config;
  var edge = app.edge;

  function delay(ms) {
    return new Promise(function (resolve) { global.setTimeout(resolve, ms); });
  }

  function backoffMs(attempt) {
    var value = config.feed.retryBaseMs * Math.pow(2, Math.max(0, attempt - 1));
    return Math.min(config.feed.retryMaxMs, value);
  }

  function describeError(err) {
    if (!err) return "Unknown error";
    if (err.name === "AbortError") return "Request timed out";
    if (err.httpStatus) return "HTTP " + err.httpStatus;
    if (err.message === "Failed to fetch") return "Network or CORS request blocked";
    return err.message || String(err);
  }

  function fetchJson(url, timeoutMs) {
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = global.setTimeout(function () {
      if (controller) controller.abort();
    }, timeoutMs);

    return global
      .fetch(url, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: controller ? controller.signal : undefined,
        cache: "no-store",
      })
      .then(function (response) {
        if (!response.ok) {
          var error = new Error("HTTP " + response.status);
          error.httpStatus = response.status;
          throw error;
        }
        return response.json();
      })
      .finally(function () {
        global.clearTimeout(timer);
      });
  }

  function buildGammaUrl() {
    var url = new URL(config.polymarket.gammaMarketsUrl);
    url.searchParams.set("closed", "false");
    url.searchParams.set("active", "true");
    url.searchParams.set("archived", "false");
    url.searchParams.set("order", "volume24hr");
    url.searchParams.set("ascending", "false");
    url.searchParams.set("limit", String(config.polymarket.scanLimit));
    return url.toString();
  }

  function buildLocalSnapshotUrl() {
    var url = new URL(config.local.snapshotUrl);
    url.searchParams.set("limit", String(config.polymarket.scanLimit));
    return url.toString();
  }

  function buildBookUrl(base, tokenId) {
    var url = new URL(base);
    url.searchParams.set("token_id", tokenId);
    return url.toString();
  }

  /* Fallback chain for the market scan: local snapshot service, then the
   * public Gamma market API. Both answer in the same official market shape. */
  function fetchMarkets() {
    var started = Date.now();
    var attempts = [];

    return fetchJson(buildLocalSnapshotUrl(), config.local.timeoutMs)
      .then(function (payload) {
        var markets = edge.parseMarkets(payload && payload.markets ? payload.markets : payload);
        if (!markets.length) throw new Error("Local snapshot returned no open markets");
        return { markets: markets, source: "local-snapshot", latencyMs: Date.now() - started, attempts: attempts };
      })
      .catch(function (localError) {
        attempts.push("local snapshot: " + describeError(localError));
        var publicStarted = Date.now();
        return fetchWithRetry(buildGammaUrl(), config.polymarket.timeoutMs, config.feed.maxRetries).then(function (payload) {
          var markets = edge.parseMarkets(payload);
          if (!markets.length) {
            var error = new Error("Market feed returned no open markets");
            error.attempts = attempts;
            throw error;
          }
          return {
            markets: markets,
            source: "polymarket-public",
            latencyMs: Date.now() - publicStarted,
            attempts: attempts,
          };
        });
      });
  }

  function fetchWithRetry(url, timeoutMs, maxRetries) {
    var attempt = 0;
    function run() {
      attempt += 1;
      return fetchJson(url, timeoutMs).catch(function (err) {
        if (attempt >= maxRetries) {
          var wrapped = new Error(describeError(err));
          wrapped.cause = err;
          throw wrapped;
        }
        return delay(backoffMs(attempt)).then(run);
      });
    }
    return run();
  }

  /* Both sides of a binary market: the YES token book and the NO token book. */
  function fetchBooks(market) {
    if (!market || !market.yesTokenId || !market.noTokenId) {
      return Promise.reject(new Error("This market has no tradable order book"));
    }

    function loadPair(base, timeoutMs, source) {
      return Promise.all([
        fetchJson(buildBookUrl(base, market.yesTokenId), timeoutMs),
        fetchJson(buildBookUrl(base, market.noTokenId), timeoutMs),
      ]).then(function (pair) {
        var yes = edge.normalizeBook(pair[0], market.yesTokenId);
        var no = edge.normalizeBook(pair[1], market.noTokenId);
        if (!yes.bids.length && !yes.asks.length && !no.bids.length && !no.asks.length) {
          throw new Error("Both sides of this book are currently empty");
        }
        return { yes: yes, no: no, source: source };
      });
    }

    return loadPair(config.local.bookUrl, config.local.timeoutMs, "local-snapshot").catch(function () {
      return loadPair(config.polymarket.clobBookUrl, config.polymarket.timeoutMs, "polymarket-public");
    });
  }

  /* ---------- Live book stream ---------- */

  /* Opens the dashboard websocket for one market's two token ids.
   * Tries the same-origin dashboard stream first, then the public CLOB market
   * channel. Reconnects with backoff and reports every state change. */
  function openStream(market, handlers) {
    var callbacks = handlers || {};
    var closed = false;
    var socket = null;
    var idleTimer = null;
    var retryTimer = null;
    var attempt = 0;
    var endpointIndex = 0;

    var endpoints = [];
    if (config.local.socketUrl) endpoints.push({ url: config.local.socketUrl, source: "local-snapshot" });
    endpoints.push({ url: config.polymarket.marketSocketUrl, source: "polymarket-public" });

    var assetIds = [market.yesTokenId, market.noTokenId];

    function emit(name, payload) {
      if (typeof callbacks[name] === "function") callbacks[name](payload);
    }

    function clearIdle() {
      if (idleTimer) {
        global.clearTimeout(idleTimer);
        idleTimer = null;
      }
    }

    function armIdle() {
      clearIdle();
      idleTimer = global.setTimeout(function () {
        emit("status", { state: "connecting", detail: "Stream went quiet, reconnecting" });
        reconnect();
      }, config.feed.socketIdleMs);
    }

    function reconnect() {
      if (closed) return;
      if (socket) {
        try { socket.onclose = null; socket.close(); } catch (err) { /* already gone */ }
        socket = null;
      }
      attempt += 1;
      endpointIndex = (endpointIndex + 1) % endpoints.length;
      if (attempt > config.feed.maxRetries * endpoints.length) {
        emit("status", { state: "polling", detail: "Live stream unavailable, using timed refresh" });
        return;
      }
      retryTimer = global.setTimeout(connect, backoffMs(attempt));
    }

    function connect() {
      if (closed) return;
      var endpoint = endpoints[endpointIndex];
      emit("status", { state: "connecting", detail: "Opening live book stream" });

      try {
        socket = new global.WebSocket(endpoint.url);
      } catch (err) {
        reconnect();
        return;
      }

      socket.onopen = function () {
        if (closed) return;
        attempt = 0;
        try {
          socket.send(JSON.stringify({ assets_ids: assetIds, type: "market" }));
        } catch (err) {
          /* the local dashboard stream may not need a subscribe frame */
        }
        emit("status", { state: "live", detail: "Streaming live book updates", source: endpoint.source });
        armIdle();
      };

      socket.onmessage = function (event) {
        if (closed) return;
        armIdle();
        var frames = edge.parseSocketPayload(event.data);
        if (!frames.length) return;
        emit("frames", frames);
      };

      socket.onerror = function () {
        if (closed) return;
        emit("status", { state: "connecting", detail: "Stream error, retrying" });
      };

      socket.onclose = function () {
        if (closed) return;
        clearIdle();
        reconnect();
      };
    }

    connect();

    return function closeStream() {
      closed = true;
      clearIdle();
      if (retryTimer) global.clearTimeout(retryTimer);
      if (socket) {
        try { socket.onclose = null; socket.close(); } catch (err) { /* already gone */ }
        socket = null;
      }
    };
  }

  app.api = {
    fetchMarkets: fetchMarkets,
    fetchBooks: fetchBooks,
    openStream: openStream,
    describeError: describeError,
  };
})(window);
