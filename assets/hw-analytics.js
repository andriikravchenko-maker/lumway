/**
 * Amplitude events of the hardware page. Loaded by sections/hw-analytics.liquid.
 * Names and properties follow "Events Tracking Plan - Notexa Card PDP"; page_name goes
 * with every event, because other pages of the store send events with the same names.
 *
 *   page_viewed       the page has rendered
 *   page_scrolled     25, 50, 75 and 100 %, once per page view
 *   nav_item_clicked  header links and the rating (links with data-nav)
 *   cta_clicked       purchase buttons (data-cta holds the position)
 *   quantity_changed  minus and plus in the buy box
 *
 * checkout_started and order_completed come from the custom pixel "CUSTOM AMP CHECKOUT"
 * in Settings > Customer events. It recognises the visitor by the cart attribute
 * amp_device_id, which is added to the buy form here.
 *
 * The SDK is loaded and started by the Amplitude app of the store, some time after the
 * page. Every event stays in the outbox until Amplitude has accepted it. When the visitor
 * leaves (to checkout or away), the rest goes out as a beacon with the same insert_id,
 * and Amplitude counts such an event once.
 */
(function () {
  'use strict';

  var config = document.currentScript && document.currentScript.dataset;
  if (!config || !config.amplitudeKey || window.hwAnalytics) return;

  /* The visitor has opted out of tracking (snippets/lum-privacy-guard.liquid). */
  if (window.lumPrivacy && window.lumPrivacy.isOptedOut()) return;

  var KEY = config.amplitudeKey;
  var PAGE_NAME = config.pageName || document.title;
  var API_URL = 'https://api2.amplitude.com/2/httpapi';
  var SDK_COOKIE = 'AMP_' + KEY.slice(0, 10);
  var SDK_CHECK_EVERY = 500;
  var SDK_WAIT = 2 * 60 * 1000;
  var SESSION_TIMEOUT = 30 * 60 * 1000;
  var ATTRIBUTION = '__lum_attr'; /* Shared with snippets/lum-amplitude-attribution.liquid. */
  var CLICK_IDS = { fbclid: 'Meta', gclid: 'Google', gbraid: 'Google', wbraid: 'Google', ttclid: 'Tiktok' };

  /* Helpers --------------------------------------------------------------- */

  /* Storage can be blocked in private mode and in some in-app browsers. */
  function read(key) {
    try {
      return JSON.parse(window.sessionStorage.getItem(key));
    } catch (error) {
      return null;
    }
  }

  function write(key, value) {
    try {
      window.sessionStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* The value lives for this page view only. */
    }
  }

  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (char) {
      var random = (Math.random() * 16) | 0;
      return (char === 'x' ? random : (random & 3) | 8).toString(16);
    });
  }

  /* Visitor ids ----------------------------------------------------------- */

  /* The SDK keeps its ids in a cookie as base64(encodeURIComponent(JSON)). */
  function readSdkCookie() {
    var match = document.cookie.match(new RegExp('(?:^|; )' + SDK_COOKIE + '=([^;]*)'));
    if (!match) return {};
    try {
      return JSON.parse(decodeURIComponent(window.atob(match[1]))) || {};
    } catch (error) {
      return {};
    }
  }

  /* Puts the id of a new visitor where the SDK looks for it on start. The SDK uses the
     widest domain that accepts cookies, so the same cookie is written here. */
  function seedSdkCookie(id) {
    var value = window.btoa(encodeURIComponent(JSON.stringify({ deviceId: id })));
    var labels = window.location.hostname.split('.');

    for (var count = 2; count <= labels.length; count += 1) {
      document.cookie =
        SDK_COOKIE + '=' + value + '; path=/; max-age=31536000; SameSite=Lax; domain=.' + labels.slice(-count).join('.');
      if (readSdkCookie().deviceId === id) return;
    }
  }

  /* The ids are known before the SDK is there, so early events, the events of the SDK
     and the checkout pixel describe the same visitor. */
  var startedAt = Date.now();
  var known = readSdkCookie();
  var hasSession = known.sessionId > 0 && startedAt - known.lastEventTime < SESSION_TIMEOUT;
  var deviceId = known.deviceId || uuid();
  var sessionId = hasSession ? known.sessionId : startedAt;

  if (!known.deviceId) seedSdkCookie(deviceId);

  function ids() {
    return {
      device: (sdk && sdk.getDeviceId()) || deviceId,
      session: (sdk && sdk.getSessionId()) || sessionId
    };
  }

  /* Puts the id into the buy form: Shopify saves it as a cart attribute. */
  function syncForm() {
    var form = document.getElementById('hw-buy-form');
    if (!form) return;

    var name = 'attributes[amp_device_id]';
    var input = form.elements[name];
    if (!input) {
      input = document.createElement('input');
      input.type = 'hidden';
      input.name = name;
      form.appendChild(input);
    }
    input.value = ids().device;
  }

  /* Sending --------------------------------------------------------------- */

  var sdk = null;
  var outbox = [];

  function track(name, properties) {
    var event = {
      id: uuid(),
      name: name,
      properties: Object.assign({ page_name: PAGE_NAME }, properties),
      time: Date.now()
    };
    outbox.push(event);
    if (sdk) sendWithSdk(event, false);
    document.dispatchEvent(
      new CustomEvent('lum:analytics', { detail: { event: name, properties: event.properties } })
    );
  }

  function sendWithSdk(event, wasWaiting) {
    var options = { insert_id: event.id };
    if (wasWaiting) options.time = event.time;

    sdk.track(event.name, event.properties, options).promise.then(function (result) {
      if (result && result.code === 200) {
        outbox = outbox.filter(function (item) {
          return item !== event;
        });
      }
    });
  }

  function sendBeacon() {
    if (!outbox.length || !navigator.sendBeacon) return;

    var current = ids();
    var body = JSON.stringify({
      api_key: KEY,
      events: outbox.map(function (event) {
        return {
          event_type: event.name,
          event_properties: event.properties,
          time: event.time,
          insert_id: event.id,
          device_id: current.device,
          session_id: current.session,
          platform: 'Web',
          language: navigator.language,
          user_agent: navigator.userAgent,
          ip: '$remote',
          library: 'hw-analytics-beacon'
        };
      })
    });

    if (navigator.sendBeacon(API_URL, body)) outbox = [];
  }

  /* window.amplitude is only a queue at first. It has an id once the SDK has started. */
  function waitForSdk() {
    var amplitude = window.amplitude;

    if (amplitude && amplitude.getDeviceId && typeof amplitude.getDeviceId() === 'string') {
      sdk = amplitude;
      syncForm();
      outbox.slice().forEach(function (event) {
        sendWithSdk(event, true);
      });
    } else if (Date.now() - startedAt < SDK_WAIT) {
      window.setTimeout(waitForSdk, SDK_CHECK_EVERY);
    }
  }

  /* page_viewed ----------------------------------------------------------- */

  function trafficSource(params, referrer) {
    var utm = (params.get('utm_source') || '').toLowerCase();
    if (utm) {
      if (/facebook|fb|meta|instagram|^(ig|an|msg)$/.test(utm)) return 'Meta';
      if (/google/.test(utm)) return 'Google';
      if (/tiktok/.test(utm)) return 'Tiktok';
      if (/applovin/.test(utm)) return 'AppLovin';
      if (/email|klaviyo/.test(utm)) return 'Email';
      return utm;
    }

    var clickId = Object.keys(CLICK_IDS).find(function (name) {
      return params.has(name);
    });
    if (clickId) return CLICK_IDS[clickId];

    if (!referrer) return 'Direct';
    if (/facebook|instagram/.test(referrer)) return 'Meta';
    if (/tiktok/.test(referrer)) return 'Tiktok';
    return 'Organic';
  }

  /* The tags are in the URL of the first visit only, so they are kept for the session. */
  function attribution() {
    var params = new URLSearchParams(window.location.search);
    var isTagged = ['utm_source', 'utm_medium', 'utm_campaign'].concat(Object.keys(CLICK_IDS)).some(function (name) {
      return params.has(name);
    });
    var source = isTagged ? null : read(ATTRIBUTION);

    if (!source) {
      source = {
        traffic_source: trafficSource(params, document.referrer),
        utm_source: params.get('utm_source'),
        utm_medium: params.get('utm_medium'),
        utm_campaign: params.get('utm_campaign'),
        referrer: document.referrer
      };
      write(ATTRIBUTION, source);
    }

    return Object.keys(source).reduce(function (filled, name) {
      if (source[name]) filled[name] = source[name];
      return filled;
    }, {});
  }

  /* page_scrolled --------------------------------------------------------- */

  var steps = [25, 50, 75, 100];
  var isAuto = false;
  var autoTimer;
  var isTicking = false;

  function endAutoScroll() {
    isAuto = false;
  }

  function keepAutoScroll(ms) {
    isAuto = true;
    window.clearTimeout(autoTimer);
    autoTimer = window.setTimeout(endAutoScroll, ms);
  }

  function checkScroll() {
    isTicking = false;
    var room = document.documentElement.scrollHeight - window.innerHeight;
    var percent = room > 0 ? Math.round((window.scrollY / room) * 100) : 100;

    while (steps.length && percent >= steps[0]) {
      track('page_scrolled', { scroll_type: isAuto ? 'auto' : 'user', percent_scrolled: steps.shift() });
    }
    if (!steps.length) window.removeEventListener('scroll', onScroll);
  }

  function onScroll() {
    if (isAuto) keepAutoScroll(200);
    if (isTicking) return;
    isTicking = true;
    window.requestAnimationFrame(checkScroll);
  }

  /* Clicks ---------------------------------------------------------------- */

  function onLinkClick(event) {
    var link = event.target.closest('a[data-nav], a[data-cta]');
    if (!link) return;

    var href = link.getAttribute('href') || '';
    var isAnchor = href.charAt(0) === '#';

    if (link.hasAttribute('data-nav')) {
      track('nav_item_clicked', { nav_text: link.dataset.nav, destination: href });
    } else {
      track('cta_clicked', {
        cta_text: link.textContent.trim(),
        cta_position: link.dataset.cta,
        cta_action: isAnchor ? 'scroll_to_product' : 'navigate_to_page'
      });
    }
    if (isAnchor) keepAutoScroll(1000);
  }

  /* <hw-buy-form> reports a purchase click before it touches the cart. */
  function onPurchase(event) {
    syncForm();
    track('cta_clicked', {
      cta_text: event.detail.text,
      cta_position: event.detail.position,
      cta_action: event.detail.action,
      quantity: event.detail.quantity
    });
    if (sdk) sdk.flush();
  }

  function onQuantity(event) {
    track('quantity_changed', { quantity: event.detail.quantity, change_method: event.detail.method });
  }

  /* Start ----------------------------------------------------------------- */

  function start() {
    syncForm();
    track('page_viewed', attribution());

    document.addEventListener('click', onLinkClick);
    document.addEventListener('hw:cta', onPurchase);
    document.addEventListener('hw:quantity', onQuantity);

    /* A page opened on an anchor scrolls by itself. The visitor's own input ends an automatic scroll. */
    if (window.location.hash) keepAutoScroll(1000);
    ['wheel', 'touchmove', 'pointerdown', 'keydown'].forEach(function (type) {
      window.addEventListener(type, endAutoScroll, { passive: true, capture: true });
    });
    window.addEventListener('scroll', onScroll, { passive: true });

    window.addEventListener('pagehide', sendBeacon);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') sendBeacon();
    });

    waitForSdk();
  }

  window.hwAnalytics = { track: track };

  if (document.prerendering) {
    document.addEventListener('prerenderingchange', start, { once: true });
  } else {
    start();
  }
})();
