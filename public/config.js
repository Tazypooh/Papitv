(function () {
  var origin = typeof window !== "undefined" && window.location ? window.location.origin : "";
  var host = typeof window !== "undefined" && window.location ? window.location.hostname : "";
  // On Netlify the edge function answers upstreams far more often than the
  // Node function, so it is listed first; the app sticks to whichever proxy
  // works and keeps the Node route as the fallback.
  var netlifyProxies = /(^|\.)netlify\.(app|com)$/.test(host) ? "," + origin + "/edge-proxy" : "";
  window.__CONFIG__ = {
    // The URL for the CORS proxy, the URL must NOT end with a slash!
    // Served by server.mjs in Docker and netlify/functions/proxy.mjs on Netlify
    VITE_CORS_PROXY_URL: netlifyProxies ? origin + "/edge-proxy," + origin + "/proxy" : origin + "/proxy",

    // The READ API key to access TMDB
    VITE_TMDB_READ_API_KEY:
      "eyJhbGciOiJIUzI1NiJ9.eyJhdWQiOiI1NzlkZWYyZDY5ZWFlNDk4ZjJiOTI4MTgyNDdjM2ViMCIsInN1YiI6IjY2MjdmMGJlNjJmMzM1MDE0YmQ4NTFmMiIsInNjb3BlcyI6WyJhcGlfcmVhZCJdLCJ2ZXJzaW9uIjoxfQ.h3KpPvkiaz8uNz1bntAKqsPrxG_4UUWaY3kYME6N6m8",

    // The DMCA email displayed in the footer, null to hide the DMCA link
    VITE_DMCA_EMAIL: null,

    // Whether to disable hash-based routing, leave this as false if you don't know what this is
    VITE_NORMAL_ROUTER: false,

    // The backend URL to communicate with
    VITE_BACKEND_URL: null,

    // A comma separated list of disallowed IDs in the case of a DMCA claim - in the format "series-<id>" and "movie-<id>"
    VITE_DISALLOWED_IDS: "",

    // Skip the onboarding screen: the proxy is built in, no extension needed
    VITE_HAS_ONBOARDING: "false",

    // Allow autoplay of the next episode
    VITE_ALLOW_AUTOPLAY: "true",

    // Monetization. Flip enabled to true once at least one slot has content.
    // Every slot takes either an ad network's HTML (their scripts run in their
    // own frame) or a sponsor/affiliate card:
    //   "home-top":     { html: "<script ...></script>", height: 90 },
    //   "home-feed":    { sponsor: { brand: "Sponsored · BC.Game", title: "...", subtitle: "...", image: "https://...", href: "https://..." } },
    //   "title-bottom": { html: "<script ...></script>", height: 250 }
    VITE_ADS: {
      enabled: false,
      slots: {},
      // The "watch a few ads, go ad-free" choice shown on the home page.
      pass: {
        hours: 24,
        views: 10,
        seconds: 15,
        // html: "<script ... rewarded ad code ...></script>",
      },
    },
  };
})();
