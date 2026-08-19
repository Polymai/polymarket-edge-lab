/* Polymarket Edge Lab — Supabase client boundary.
 * Reads the Polymai-provided runtime config, creates one app-scoped client
 * and exposes session helpers. It never renders and never owns app data.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var config = app.config;
  var runtime = config.supabase;

  var client = null;
  var initError = null;

  function isConfigured() {
    return !!(runtime && runtime.url && runtime.anonKey);
  }

  function getClient() {
    if (client || initError) return client;
    if (!isConfigured()) {
      initError = new Error("Account features are not configured for this build.");
      return null;
    }
    if (!global.supabase || typeof global.supabase.createClient !== "function") {
      initError = new Error("Account library could not be loaded.");
      return null;
    }
    try {
      client = global.supabase.createClient(runtime.url, runtime.anonKey, {
        // App-local tables live in one app schema, so runtime calls use local names.
        db: { schema: config.appSchema },
        auth: {
          // Never the library default: sibling apps share this browser origin.
          storageKey: runtime.authStorageKey,
          persistSession: true,
          autoRefreshToken: true,
          detectSessionInUrl: true,
        },
      });
    } catch (err) {
      initError = err;
      client = null;
    }
    return client;
  }

  /* Local previews must come back to the preview URL; deployed builds use the
   * configured public site URL, then the current origin plus app path. */
  function redirectBase() {
    var host = global.location.hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") {
      return global.location.origin + global.location.pathname;
    }
    if (runtime && runtime.siteUrl) return runtime.siteUrl;
    return global.location.origin + global.location.pathname;
  }

  /* Supabase account-collision errors must not disclose whether an account exists. */
  function humanizeAuthError(error) {
    if (!error) return "Something went wrong. Try again.";
    var message = String(error.message || error);
    if (/already registered|already exists|user already/i.test(message)) {
      return "This email may already work for sign-in. Sign in instead, or reset your password.";
    }
    if (/invalid login credentials/i.test(message)) {
      return "That email and password combination did not work.";
    }
    if (/email not confirmed/i.test(message)) {
      return "Check your inbox and confirm the email address first.";
    }
    if (/password/i.test(message) && /short|least|weak/i.test(message)) {
      return "Use a password of at least 8 characters.";
    }
    if (/rate limit|too many/i.test(message)) {
      return "Too many attempts. Wait a moment and try again.";
    }
    if (/failed to fetch|network/i.test(message)) {
      return "Could not reach the account service. Check your connection and try again.";
    }
    // The saved-desk tables are provisioned separately from the app build.
    if (/invalid schema|PGRST106|does not exist|schema cache/i.test(message)) {
      return "Saved-desk storage is not ready on this account yet. Market scanning and the order book still work.";
    }
    return message;
  }

  app.supabaseClient = {
    isConfigured: isConfigured,
    getClient: getClient,
    redirectBase: redirectBase,
    humanizeAuthError: humanizeAuthError,
    initError: function () {
      return initError;
    },
  };
})(window);
