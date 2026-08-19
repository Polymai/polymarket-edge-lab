/* Polymarket Edge Lab — display formatting helpers.
 * Pure functions only: no state, no DOM, no network.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});

  var EM_DASH = "—";

  function isNum(value) {
    return typeof value === "number" && isFinite(value);
  }

  function toNumber(value) {
    if (isNum(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      var parsed = Number(value);
      if (isFinite(parsed)) return parsed;
    }
    return null;
  }

  var format = {
    EM_DASH: EM_DASH,
    isNum: isNum,
    toNumber: toNumber,

    /* 0.6234 -> "62.3¢" */
    cents: function (price, decimals) {
      var value = toNumber(price);
      if (value === null) return EM_DASH;
      return (value * 100).toFixed(typeof decimals === "number" ? decimals : 1) + "¢";
    },

    /* 0.6234 -> "62%" */
    percent: function (ratio, decimals) {
      var value = toNumber(ratio);
      if (value === null) return EM_DASH;
      return (value * 100).toFixed(typeof decimals === "number" ? decimals : 0) + "%";
    },

    signedPercent: function (ratio, decimals) {
      var value = toNumber(ratio);
      if (value === null) return EM_DASH;
      var text = (value * 100).toFixed(typeof decimals === "number" ? decimals : 1) + "%";
      return value > 0 ? "+" + text : text;
    },

    /* spread in dollars -> "1.4¢" */
    spread: function (value) {
      var num = toNumber(value);
      if (num === null) return EM_DASH;
      return (num * 100).toFixed(num * 100 < 10 ? 1 : 0) + "¢";
    },

    signedCents: function (value) {
      var num = toNumber(value);
      if (num === null) return EM_DASH;
      var text = (num * 100).toFixed(1) + "¢";
      return num > 0 ? "+" + text : text;
    },

    money: function (value) {
      var num = toNumber(value);
      if (num === null) return EM_DASH;
      var abs = Math.abs(num);
      if (abs >= 1e9) return "$" + (num / 1e9).toFixed(1) + "B";
      if (abs >= 1e6) return "$" + (num / 1e6).toFixed(1) + "M";
      if (abs >= 1e3) return "$" + (num / 1e3).toFixed(abs >= 1e5 ? 0 : 1) + "k";
      return "$" + num.toFixed(0);
    },

    shares: function (value) {
      var num = toNumber(value);
      if (num === null) return EM_DASH;
      var abs = Math.abs(num);
      if (abs >= 1e6) return (num / 1e6).toFixed(2) + "M";
      if (abs >= 1e3) return (num / 1e3).toFixed(1) + "k";
      return num.toFixed(abs < 10 ? 1 : 0);
    },

    integer: function (value) {
      var num = toNumber(value);
      if (num === null) return EM_DASH;
      return Math.round(num).toLocaleString("en-US");
    },

    latency: function (ms) {
      var num = toNumber(ms);
      if (num === null) return "";
      if (num >= 1000) return (num / 1000).toFixed(1) + "s";
      return Math.round(num) + "ms";
    },

    /* "2026-08-24T19:00:00Z" -> "Ends 24 Aug" */
    endsOn: function (value) {
      if (!value) return "";
      var date = new Date(value);
      if (isNaN(date.getTime())) return "";
      var now = Date.now();
      var days = Math.round((date.getTime() - now) / 86400000);
      var label = date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
      if (days < 0) return "Ended " + label;
      if (days === 0) return "Ends today";
      if (days === 1) return "Ends tomorrow";
      if (days <= 14) return "Ends in " + days + "d";
      return "Ends " + label;
    },

    timeAgo: function (value) {
      if (!value) return EM_DASH;
      var then = new Date(value).getTime();
      if (isNaN(then)) return EM_DASH;
      var seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
      if (seconds < 45) return "just now";
      if (seconds < 3600) return Math.round(seconds / 60) + "m ago";
      if (seconds < 86400) return Math.round(seconds / 3600) + "h ago";
      return Math.round(seconds / 86400) + "d ago";
    },

    dateTime: function (value) {
      if (!value) return EM_DASH;
      var date = new Date(value);
      if (isNaN(date.getTime())) return EM_DASH;
      return date.toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      });
    },

    truncate: function (text, max) {
      var value = String(text == null ? "" : text);
      if (value.length <= max) return value;
      return value.slice(0, Math.max(0, max - 1)).trimEnd() + "…";
    },

    escapeHtml: function (text) {
      return String(text == null ? "" : text)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    },
  };

  app.format = format;
})(window);
