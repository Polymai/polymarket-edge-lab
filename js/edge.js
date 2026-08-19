/* Polymarket Edge Lab — market/book parsing and edge math.
 * Pure functions only. Everything here takes official-format payloads
 * (Gamma market objects, CLOB book snapshots, CLOB market websocket frames)
 * and returns normalized app structures. No DOM, no network, no state.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var num = function (value) {
    if (typeof value === "number" && isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      var parsed = Number(value);
      if (isFinite(parsed)) return parsed;
    }
    return null;
  };

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /* Gamma encodes outcomes, outcomePrices and clobTokenIds as JSON strings. */
  function parseArrayField(value) {
    if (Array.isArray(value)) return value;
    if (typeof value !== "string") return [];
    var trimmed = value.trim();
    if (!trimmed) return [];
    try {
      var parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [];
    } catch (err) {
      return [];
    }
  }

  function firstEvent(raw) {
    var events = Array.isArray(raw && raw.events) ? raw.events : [];
    return events.length ? events[0] : null;
  }

  /* ---------- Markets ---------- */

  function parseMarket(raw) {
    if (!raw || typeof raw !== "object") return null;

    var tokenIds = parseArrayField(raw.clobTokenIds).map(String);
    var outcomes = parseArrayField(raw.outcomes).map(String);
    var prices = parseArrayField(raw.outcomePrices).map(num);

    var yesIndex = outcomes.findIndex(function (name) {
      return String(name).toLowerCase() === "yes";
    });
    if (yesIndex < 0) yesIndex = 0;
    var noIndex = yesIndex === 0 ? 1 : 0;

    var yesPrice = prices.length > yesIndex ? prices[yesIndex] : null;
    var noPrice = prices.length > noIndex ? prices[noIndex] : null;
    if (yesPrice !== null && noPrice === null) noPrice = 1 - yesPrice;

    var bestBid = num(raw.bestBid);
    var bestAsk = num(raw.bestAsk);
    var spread = num(raw.spread);
    if (spread === null && bestBid !== null && bestAsk !== null) spread = bestAsk - bestBid;

    var mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : yesPrice;
    var evt = firstEvent(raw);

    var id = String(raw.id == null ? raw.conditionId || "" : raw.id);
    if (!id) return null;

    return {
      id: id,
      conditionId: String(raw.conditionId || ""),
      slug: String(raw.slug || ""),
      question: String(raw.question || raw.groupItemTitle || "Untitled market"),
      groupTitle: String(raw.groupItemTitle || ""),
      eventId: evt ? String(evt.id || evt.slug || "") : "",
      eventTitle: evt ? String(evt.title || "") : "",
      endDate: raw.endDate || raw.endDateIso || "",
      yesTokenId: tokenIds.length > yesIndex ? tokenIds[yesIndex] : "",
      noTokenId: tokenIds.length > noIndex ? tokenIds[noIndex] : "",
      yesPrice: yesPrice,
      noPrice: noPrice,
      bestBid: bestBid,
      bestAsk: bestAsk,
      lastTradePrice: num(raw.lastTradePrice),
      spread: spread,
      mid: mid,
      volume24h: num(raw.volume24hr) || num(raw.volume24hrClob) || 0,
      volumeTotal: num(raw.volumeNum) || num(raw.volume) || 0,
      liquidity: num(raw.liquidityNum) || num(raw.liquidity) || 0,
      change24h: num(raw.oneDayPriceChange) || 0,
      change1h: num(raw.oneHourPriceChange) || 0,
      negRisk: raw.negRisk === true,
      acceptingOrders: raw.acceptingOrders !== false,
      closed: raw.closed === true,
      minTickSize: num(raw.orderPriceMinTickSize) || 0.01,
    };
  }

  function parseMarkets(payload) {
    var list = Array.isArray(payload) ? payload : payload && Array.isArray(payload.data) ? payload.data : [];
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var market = parseMarket(list[i]);
      if (!market) continue;
      if (market.closed) continue;
      if (!market.yesTokenId || !market.noTokenId) continue;
      out.push(market);
    }
    return out;
  }

  /* ---------- Order books ---------- */

  function parseLevels(levels) {
    var out = [];
    if (!Array.isArray(levels)) return out;
    for (var i = 0; i < levels.length; i++) {
      var level = levels[i];
      if (!level) continue;
      var price = num(level.price != null ? level.price : level[0]);
      var size = num(level.size != null ? level.size : level[1]);
      if (price === null || size === null || size <= 0) continue;
      out.push({ price: price, size: size });
    }
    return out;
  }

  /* The CLOB returns bids ascending and asks descending, so never trust the
   * incoming order: sort explicitly to best-first on both sides. */
  function normalizeBook(raw, fallbackTokenId) {
    var source = raw || {};
    var bids = parseLevels(source.bids || source.buys);
    var asks = parseLevels(source.asks || source.sells);
    bids.sort(function (a, b) { return b.price - a.price; });
    asks.sort(function (a, b) { return a.price - b.price; });
    return {
      tokenId: String(source.asset_id || source.assetId || source.token_id || fallbackTokenId || ""),
      market: String(source.market || ""),
      timestamp: num(source.timestamp) || Date.now(),
      bids: bids,
      asks: asks,
    };
  }

  function emptyBook(tokenId) {
    return { tokenId: String(tokenId || ""), market: "", timestamp: Date.now(), bids: [], asks: [] };
  }

  /* Apply one websocket price_change entry to a book copy. size 0 removes the level. */
  function applyPriceChange(book, change) {
    if (!book || !change) return book;
    var price = num(change.price);
    var size = num(change.size);
    if (price === null || size === null) return book;

    var side = String(change.side || "").toUpperCase();
    var isBid = side === "BUY" || side === "BID";
    var levels = (isBid ? book.bids : book.asks).slice();

    var index = -1;
    for (var i = 0; i < levels.length; i++) {
      if (Math.abs(levels[i].price - price) < 1e-9) { index = i; break; }
    }
    if (size <= 0) {
      if (index >= 0) levels.splice(index, 1);
    } else if (index >= 0) {
      levels[index] = { price: price, size: size };
    } else {
      levels.push({ price: price, size: size });
    }
    levels.sort(function (a, b) { return isBid ? b.price - a.price : a.price - b.price; });

    return {
      tokenId: book.tokenId,
      market: book.market,
      timestamp: Date.now(),
      bids: isBid ? levels : book.bids,
      asks: isBid ? book.asks : levels,
    };
  }

  function depthOf(levels, count) {
    var total = 0;
    var limit = Math.min(levels.length, count || levels.length);
    for (var i = 0; i < limit; i++) total += levels[i].size;
    return total;
  }

  function notionalOf(levels, count) {
    var total = 0;
    var limit = Math.min(levels.length, count || levels.length);
    for (var i = 0; i < limit; i++) total += levels[i].size * levels[i].price;
    return total;
  }

  /* Average price a market order of `notional` dollars would pay walking `levels`. */
  function walkBook(levels, notional) {
    var remaining = notional;
    var spent = 0;
    var shares = 0;
    for (var i = 0; i < levels.length && remaining > 0; i++) {
      var available = levels[i].size * levels[i].price;
      var take = Math.min(available, remaining);
      spent += take;
      shares += take / levels[i].price;
      remaining -= take;
    }
    if (shares <= 0) return { avgPrice: null, filled: 0, requested: notional };
    return { avgPrice: spent / shares, filled: notional - remaining, requested: notional };
  }

  function bookStats(book, options) {
    var levels = (options && options.levels) || 5;
    var notional = (options && options.notional) || 1000;
    var bids = (book && book.bids) || [];
    var asks = (book && book.asks) || [];
    var bestBid = bids.length ? bids[0].price : null;
    var bestAsk = asks.length ? asks[0].price : null;
    var mid = bestBid !== null && bestAsk !== null ? (bestBid + bestAsk) / 2 : bestBid !== null ? bestBid : bestAsk;
    var spread = bestBid !== null && bestAsk !== null ? bestAsk - bestBid : null;

    var bidDepth = depthOf(bids, levels);
    var askDepth = depthOf(asks, levels);
    var totalDepth = bidDepth + askDepth;
    var imbalance = totalDepth > 0 ? (bidDepth - askDepth) / totalDepth : null;

    var buyWalk = walkBook(asks, notional);
    var slippage = buyWalk.avgPrice !== null && mid !== null ? buyWalk.avgPrice - mid : null;

    return {
      bestBid: bestBid,
      bestAsk: bestAsk,
      mid: mid,
      spread: spread,
      bidDepth: bidDepth,
      askDepth: askDepth,
      bidNotional: notionalOf(bids, levels),
      askNotional: notionalOf(asks, levels),
      imbalance: imbalance,
      fillPrice: buyWalk.avgPrice,
      filledNotional: buyWalk.filled,
      requestedNotional: buyWalk.requested,
      slippage: slippage,
      levelCount: bids.length + asks.length,
    };
  }

  /* ---------- Websocket frames ---------- */

  function normalizeSocketEvent(raw) {
    if (!raw || typeof raw !== "object") return [];
    var type = String(raw.event_type || raw.eventType || "").toLowerCase();

    if (Array.isArray(raw.price_changes)) {
      return raw.price_changes.map(function (change) {
        return {
          kind: "price_change",
          assetId: String(change.asset_id || change.assetId || ""),
          price: num(change.price),
          size: num(change.size),
          side: String(change.side || ""),
          bestBid: num(change.best_bid),
          bestAsk: num(change.best_ask),
        };
      });
    }

    if (type === "price_change" && Array.isArray(raw.changes)) {
      var assetId = String(raw.asset_id || raw.assetId || "");
      return raw.changes.map(function (change) {
        return {
          kind: "price_change",
          assetId: String(change.asset_id || assetId),
          price: num(change.price),
          size: num(change.size),
          side: String(change.side || ""),
          bestBid: num(raw.best_bid),
          bestAsk: num(raw.best_ask),
        };
      });
    }

    if (type === "last_trade_price") {
      return [{
        kind: "last_trade",
        assetId: String(raw.asset_id || raw.assetId || ""),
        price: num(raw.price),
        side: String(raw.side || ""),
      }];
    }

    if (type === "book" || raw.bids || raw.asks || raw.buys || raw.sells) {
      return [{ kind: "book", assetId: String(raw.asset_id || raw.assetId || ""), book: normalizeBook(raw) }];
    }

    return [];
  }

  function parseSocketPayload(data) {
    var payload = data;
    if (typeof payload === "string") {
      var trimmed = payload.trim();
      if (!trimmed || trimmed.toUpperCase() === "PONG") return [];
      try {
        payload = JSON.parse(trimmed);
      } catch (err) {
        return [];
      }
    }
    var frames = Array.isArray(payload) ? payload : [payload];
    var out = [];
    for (var i = 0; i < frames.length; i++) {
      var events = normalizeSocketEvent(frames[i]);
      for (var j = 0; j < events.length; j++) out.push(events[j]);
    }
    return out;
  }

  /* ---------- Event overround ---------- */

  /* Sum of every outcome price inside one event. A fair set totals 1.00;
   * above that the quoted set carries a premium, below it they are cheap.
   * Only mutually exclusive (neg-risk) event sets are summed — outcomes that
   * can all resolve YES do not add up to one and would produce nonsense. */
  function eventOverround(markets) {
    var byEvent = {};
    for (var i = 0; i < markets.length; i++) {
      var market = markets[i];
      if (!market.eventId || !market.negRisk) continue;
      if (market.yesPrice === null) continue;
      if (!byEvent[market.eventId]) byEvent[market.eventId] = { total: 0, count: 0, title: market.eventTitle };
      byEvent[market.eventId].total += market.yesPrice;
      byEvent[market.eventId].count += 1;
    }
    var out = {};
    Object.keys(byEvent).forEach(function (key) {
      var entry = byEvent[key];
      if (entry.count < 2) return;
      // The scan holds the busiest markets, not necessarily every outcome of an
      // event. A total far from 1.00 means the set is incomplete rather than
      // mispriced, so only plausibly complete sets are reported.
      if (entry.total < 0.80 || entry.total > 1.30) return;
      out[key] = { total: entry.total, overround: entry.total - 1, count: entry.count, title: entry.title };
    });
    return out;
  }

  /* ---------- Edge score ---------- */

  /* A market is interesting when it is cheap to trade (tight quote, deep book)
   * and something has actually moved (price change, event set off 100%). */
  function scoreMarket(market, overroundByEvent) {
    var spreadScore = market.spread === null ? 0.25 : clamp(1 - market.spread / 0.05, 0, 1);
    var depthScore = market.liquidity > 0 ? clamp(Math.log10(market.liquidity / 500) / 2.2, 0, 1) : 0;
    var moveScore = clamp(Math.abs(market.change24h) / 0.12, 0, 1);

    var overround = overroundByEvent && market.eventId ? overroundByEvent[market.eventId] : null;
    var overroundScore = overround ? clamp(Math.abs(overround.overround) / 0.06, 0, 1) : 0;

    // A market pinned at 0 or 1 is already decided: a tight quote there is not
    // an opportunity, so undecided price keeps the whole score alive.
    var price = market.mid !== null && market.mid !== undefined ? market.mid : market.yesPrice;
    var undecided = typeof price === "number" && isFinite(price) ? clamp(Math.min(price, 1 - price) / 0.05, 0, 1) : 0.5;
    if (!market.acceptingOrders) undecided = Math.min(undecided, 0.25);

    var score =
      100 * undecided * (0.30 * spreadScore + 0.22 * depthScore + 0.26 * moveScore + 0.22 * overroundScore);
    var rounded = Math.round(score);

    var reasons = [];
    if (undecided < 0.35) reasons.push("all but decided");
    if (market.spread !== null && market.spread <= 0.02) reasons.push("tight quote");
    if (depthScore >= 0.6) reasons.push("deep book");
    if (Math.abs(market.change24h) >= 0.05) reasons.push((market.change24h > 0 ? "+" : "") + Math.round(market.change24h * 100) + "¢ today");
    if (overround && Math.abs(overround.overround) >= 0.02) {
      reasons.push("event set at " + Math.round(overround.total * 100) + "%");
    }

    return {
      score: rounded,
      band: rounded >= 62 ? "high" : rounded >= 38 ? "mid" : "low",
      reasons: reasons,
      overround: overround,
      parts: {
        spreadScore: spreadScore,
        depthScore: depthScore,
        moveScore: moveScore,
        overroundScore: overroundScore,
        undecided: undecided,
      },
    };
  }

  function decorateMarkets(markets) {
    var overroundByEvent = eventOverround(markets);
    return markets.map(function (market) {
      var scored = scoreMarket(market, overroundByEvent);
      var copy = {};
      Object.keys(market).forEach(function (key) { copy[key] = market[key]; });
      copy.edge = scored;
      return copy;
    });
  }

  app.edge = {
    parseArrayField: parseArrayField,
    parseMarket: parseMarket,
    parseMarkets: parseMarkets,
    normalizeBook: normalizeBook,
    emptyBook: emptyBook,
    applyPriceChange: applyPriceChange,
    bookStats: bookStats,
    walkBook: walkBook,
    parseSocketPayload: parseSocketPayload,
    eventOverround: eventOverround,
    scoreMarket: scoreMarket,
    decorateMarkets: decorateMarkets,
  };
})(window);
