// Analytics for the static pages (the guides, 404): PostHog page views, and
// one `cta_clicked` event per click on any element marked data-cta. The React
// pages use apps/web/src/utils/posthog.js instead.
//
// The two placeholders below are filled in by the web build (vite.config.js,
// from VITE_PUBLIC_POSTHOG_KEY / _HOST). Unfilled — the dev server, a build
// without a key — the page view is skipped and clicks are dropped, and nothing
// else changes. Loaded as a classic deferred script; analytics must never
// break a page.
(function () {
  var KEY = '__POSTHOG_KEY__';
  var HOST = '__POSTHOG_HOST__';
  var configured = KEY && KEY.indexOf('__') !== 0 && HOST && HOST.indexOf('__') !== 0;
  var queue = [];

  // Which link brought this visitor (?source=, else utm_campaign, else
  // utm_source), kept a week so a checkout on /account can name it. The same
  // key and rules as src/utils/entrySource.js: keep the two in step. Only a
  // short slug, so a link cannot put an address or a name into analytics.
  try {
    var params = new URLSearchParams(window.location.search);
    var sourceKeys = ['source', 'utm_campaign', 'utm_source'];
    for (var i = 0; i < sourceKeys.length; i++) {
      var named = (params.get(sourceKeys[i]) || '').trim().toLowerCase();
      if (!named) continue;
      if (/^[a-z0-9][a-z0-9_.-]{0,47}$/.test(named)) {
        window.localStorage.setItem('tm_entry_source', JSON.stringify({ source: named, at: Date.now() }));
      }
      break;
    }
  } catch (e) {
    /* ignore */
  }

  function capture(name, props) {
    try {
      if (window.posthog && window.posthog.__loaded) {
        // sendBeacon: most CTAs navigate away, which would cancel a fetch.
        window.posthog.capture(name, props, { transport: 'sendBeacon' });
      } else if (configured) {
        queue.push([name, props]);
      }
    } catch (e) {
      /* ignore */
    }
  }

  // For a page's own script (the tutorials player reports plays): the same
  // capture, queued until PostHog has loaded and dropped when it is not configured.
  window.siteTrack = capture;

  // data-cta names what the button does (add_to_zoom, web_timer, marketplace);
  // data-cta-location names where on the page it sits.
  document.addEventListener('click', function (event) {
    var el = event.target && event.target.closest ? event.target.closest('[data-cta]') : null;
    if (!el) return;
    capture('cta_clicked', {
      cta: el.getAttribute('data-cta'),
      location: el.getAttribute('data-cta-location') || 'content',
      page: window.location.pathname,
    });
  });

  if (!configured) return;
  var script = document.createElement('script');
  script.src = HOST.replace(/\/$/, '') + '/static/array.js';
  script.async = true;
  script.onload = function () {
    try {
      window.posthog.init(KEY, {
        api_host: HOST,
        ui_host: 'https://us.posthog.com',
        person_profiles: 'identified_only',
        autocapture: false,
        capture_pageview: true,
        capture_pageleave: true,
        disable_session_recording: true,
        disable_surveys: true,
      });
      while (queue.length) {
        var queued = queue.shift();
        window.posthog.capture(queued[0], queued[1], { transport: 'sendBeacon' });
      }
    } catch (e) {
      /* ignore */
    }
  };
  document.head.appendChild(script);
})();
