/* Polymarket Edge Lab — account lifecycle.
 * Owns session handling, the app-local profile gate and loading the signed-in
 * user's saved desk data. Auth events are idempotent: a same-user refresh
 * updates the session and reloads data in the background, it never re-boots
 * the visible app.
 */
(function (global) {
  "use strict";

  var app = (global.EdgeLab = global.EdgeLab || {});
  var config = app.config;
  var storage = app.storage;
  var store = app.store;

  var activeUserId = null;
  var activeToken = null;
  var subscription = null;
  var notifyStatus = function () {};

  var PENDING_TTL_MS = 30 * 60 * 1000;

  function currentUser() {
    var session = store.get().session;
    return session && session.user ? session.user : null;
  }

  function setStatus(message, tone) {
    notifyStatus(message || "", tone || "");
  }

  function clearUserData() {
    store.setProfile(null, false);
    store.setWatchlist([]);
    store.setSnapshots([]);
    store.setAlerts([]);
    store.setTriggeredAlerts({});
  }

  function readPendingSignup() {
    var pending = storage.get(config.storage.pendingSignup, null);
    if (!pending || !pending.savedAt) return null;
    if (Date.now() - pending.savedAt > PENDING_TTL_MS) {
      storage.remove(config.storage.pendingSignup);
      return null;
    }
    return pending;
  }

  /* Loads profile + saved desk data. `background` keeps the visible app up. */
  function loadUserData(userId, background) {
    if (!userId) return Promise.resolve();
    if (!background) {
      store.setWatchlistLoading(true);
      store.setSnapshotsLoading(true);
    }

    return app.data
      .loadProfile(userId)
      .then(function (profile) {
        if (!profile) {
          store.setProfile(null, true);
          store.setWatchlist([]);
          store.setSnapshots([]);
          store.setAlerts([]);
          return null;
        }
        store.setProfile(profile, false);
        return Promise.all([
          app.data.listWatchlist(userId),
          app.data.listAlerts(userId),
          app.data.listSnapshots(userId),
        ]).then(function (results) {
          store.setWatchlist(results[0] || []);
          store.setAlerts(results[1] || []);
          store.setSnapshots(results[2] || []);
        });
      })
      .catch(function (err) {
        var message = app.supabaseClient.humanizeAuthError(err);
        store.setWatchlistError(message);
        store.setSnapshotsError(message);
      });
  }

  function handleAuthChange(event, session) {
    store.setSession(session || null);
    var user = session && session.user ? session.user : null;
    var userId = user ? user.id : null;
    var token = session ? session.access_token : null;

    if (userId && userId === activeUserId) {
      // Same signed-in user: tab focus, INITIAL_SESSION replay or token refresh.
      var tokenChanged = token !== activeToken;
      activeToken = token;
      if (event === "TOKEN_REFRESHED" || !tokenChanged) return;
      loadUserData(userId, true);
      return;
    }

    activeUserId = userId;
    activeToken = token;

    if (!userId) {
      clearUserData();
      return;
    }

    var pending = readPendingSignup();
    if (pending && pending.email && user.email && pending.email.toLowerCase() === String(user.email).toLowerCase()) {
      storage.remove(config.storage.pendingSignup);
      app.data
        .createProfile(userId, user.email, pending.displayName || null)
        .then(function () { return loadUserData(userId, false); })
        .catch(function () { return loadUserData(userId, false); });
      return;
    }

    loadUserData(userId, false);
  }

  var account = {
    init: function (options) {
      notifyStatus = (options && options.onStatus) || notifyStatus;

      if (!app.supabaseClient.isConfigured()) {
        setStatus("Account features are not configured for this build.", "error");
        return Promise.resolve();
      }
      var client = app.supabaseClient.getClient();
      if (!client) {
        var reason = app.supabaseClient.initError();
        setStatus(reason ? reason.message : "Account features are unavailable.", "error");
        return Promise.resolve();
      }

      subscription = client.auth.onAuthStateChange(function (event, session) {
        handleAuthChange(event, session);
      });

      return client.auth
        .getSession()
        .then(function (result) {
          var session = result && result.data ? result.data.session : null;
          handleAuthChange("INITIAL_SESSION", session);
        })
        .catch(function (err) {
          setStatus(app.supabaseClient.humanizeAuthError(err), "error");
        });
    },

    signIn: function (email, password) {
      var client = app.supabaseClient.getClient();
      if (!client) return Promise.reject(new Error("Account features are unavailable."));
      store.setAuthBusy(true);
      return client.auth
        .signInWithPassword({ email: email, password: password })
        .then(function (result) {
          if (result.error) throw result.error;
          setStatus("Signed in.", "ok");
          return result.data;
        })
        .finally(function () {
          store.setAuthBusy(false);
        });
    },

    signUp: function (email, password) {
      var client = app.supabaseClient.getClient();
      if (!client) return Promise.reject(new Error("Account features are unavailable."));
      store.setAuthBusy(true);

      // Only non-secret continuation metadata, with a short TTL.
      storage.set(config.storage.pendingSignup, { email: email, savedAt: Date.now() });

      return client.auth
        .signUp({
          email: email,
          password: password,
          options: { emailRedirectTo: app.supabaseClient.redirectBase() },
        })
        .then(function (result) {
          if (result.error) throw result.error;
          if (result.data && result.data.session) {
            setStatus("Account created.", "ok");
          } else {
            setStatus("Check your inbox to confirm the address, then come back here.", "ok");
          }
          return result.data;
        })
        .finally(function () {
          store.setAuthBusy(false);
        });
    },

    signOut: function () {
      var client = app.supabaseClient.getClient();
      if (!client) return Promise.resolve();
      store.setAuthBusy(true);
      storage.remove(config.storage.pendingSignup);
      return client.auth
        .signOut()
        .then(function () {
          activeUserId = null;
          activeToken = null;
          clearUserData();
          store.setSession(null);
          setStatus("Signed out.", "");
        })
        .finally(function () {
          store.setAuthBusy(false);
        });
    },

    /* Explicit app-level completion step; never runs during bootstrap. */
    completeProfile: function (displayName) {
      var user = currentUser();
      if (!user) return Promise.reject(new Error("Sign in first."));
      store.setAuthBusy(true);
      return app.data
        .createProfile(user.id, user.email, displayName)
        .then(function (profile) {
          store.setProfile(profile, false);
          return loadUserData(user.id, true);
        })
        .finally(function () {
          store.setAuthBusy(false);
        });
    },

    refresh: function () {
      var user = currentUser();
      if (!user) return Promise.resolve();
      return loadUserData(user.id, true);
    },

    currentUser: currentUser,

    dispose: function () {
      if (subscription && subscription.data && subscription.data.subscription) {
        subscription.data.subscription.unsubscribe();
      }
      subscription = null;
    },
  };

  app.account = account;
})(window);
