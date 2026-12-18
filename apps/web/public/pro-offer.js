// The Pro page's "How to get Pro" and the launch offer inside it (pro.html).
//
// Both are in the page, hidden. GET /api/promotion (worker/promotion.js) says
// whether the `pro` release flag is on for this visitor, and while it is, the
// section shows; the offer shows too when the Worker sends one, which it does
// only while the promotion in packages/shared/promotion.js is live. So the
// page is unchanged until launch day, and the offer's words live in one place.
//
// A classic deferred script from this site: the static pages' CSP runs scripts
// from 'self' only. Any failure (no Worker on the dev server, offline, an
// error) leaves the page as it was.
(function () {
  var buy = document.querySelector('[data-pro-buy]');
  if (!buy || typeof window.fetch !== 'function') return;

  function fill(root, selector, value) {
    var el = root.querySelector(selector);
    if (!el) return;
    el.textContent = value || '';
    el.hidden = !value;
  }

  // The link from the announcements is /pro#offer, and a hidden target cannot
  // be scrolled to on load: go there once it is shown.
  function scrollToHash() {
    var id = window.location.hash.slice(1);
    if (id !== 'offer' && id !== 'get-pro') return;
    var target = document.getElementById(id);
    (target && !target.hidden ? target : buy).scrollIntoView();
  }

  window
    .fetch('/api/promotion', { credentials: 'same-origin', cache: 'no-store', headers: { Accept: 'application/json' } })
    .then(function (response) {
      return response.ok ? response.json() : null;
    })
    .then(function (body) {
      if (!body || body.pro !== true) return;
      var offer = body.promotion;
      var box = buy.querySelector('[data-pro-offer]');
      if (box && offer && offer.text) {
        fill(box, '[data-pro-offer-lead]', offer.lead);
        fill(box, '[data-pro-offer-text]', offer.text);
        fill(box, '[data-pro-offer-terms]', offer.terms);
        box.setAttribute('data-promotion-id', offer.id || '');
        box.hidden = false;
        if (window.siteTrack) window.siteTrack('promotion_shown', { surface: 'pro_page', promotion_id: offer.id || null });
      }
      buy.hidden = false;
      scrollToHash();
    })
    .catch(function () {
      /* the page stays as it was */
    });
})();
