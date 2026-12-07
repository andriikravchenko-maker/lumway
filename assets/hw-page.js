/**
 * Hardware page scripts. Loaded only by layout/theme.hardware.liquid.
 * Every widget is a custom element, so it also starts on its own when the
 * theme editor re-renders a section (no shopify:section:load wiring needed).
 *
 *   <hw-gallery>   product gallery: scroll-snap track, arrows, dots
 *   <hw-qty>       quantity stepper
 *   <hw-buy-form>  product form: variant change and straight-to-checkout, also for
 *                  the purchase buttons outside of it (form="hw-buy-form")
 *   <hw-tabs>      tabs (role=tablist / tab / tabpanel)
 *   <hw-carousel>  horizontal scroll-snap list with prev / next buttons
 *
 * Purchase clicks and quantity changes are announced on document as hw:cta and
 * hw:quantity. assets/hw-analytics.js turns them into Amplitude events.
 */
(function () {
  'use strict';

  if (window.customElements.get('hw-gallery')) return;

  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function scrollBehavior() {
    return reduceMotion.matches ? 'auto' : 'smooth';
  }

  function onFrame(callback) {
    var scheduled = false;
    return function () {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(function () {
        scheduled = false;
        callback();
      });
    };
  }

  function announce(name, detail) {
    document.dispatchEvent(new CustomEvent(name, { detail: detail }));
  }

  /* Gallery --------------------------------------------------------------- */

  class HwGallery extends HTMLElement {
    connectedCallback() {
      this.track = this.querySelector('[data-track]');
      if (!this.track) return;

      this.slides = Array.from(this.querySelectorAll('[data-slide]'));
      this.dots = Array.from(this.querySelectorAll('[data-dot]'));
      this.index = 0;

      this.onScroll = onFrame(this.update.bind(this));
      this.onClick = this.handleClick.bind(this);

      this.track.addEventListener('scroll', this.onScroll, { passive: true });
      this.addEventListener('click', this.onClick);
    }

    disconnectedCallback() {
      if (!this.track) return;
      this.track.removeEventListener('scroll', this.onScroll);
      this.removeEventListener('click', this.onClick);
    }

    handleClick(event) {
      var dot = event.target.closest('[data-dot]');
      if (dot) {
        this.goTo(this.dots.indexOf(dot));
        return;
      }
      if (event.target.closest('[data-prev]')) {
        this.goTo(this.index === 0 ? this.slides.length - 1 : this.index - 1);
      } else if (event.target.closest('[data-next]')) {
        this.goTo(this.index === this.slides.length - 1 ? 0 : this.index + 1);
      }
    }

    goTo(index) {
      if (index < 0 || index >= this.slides.length) return;
      this.track.scrollTo({ left: this.slides[index].offsetLeft - this.track.offsetLeft, behavior: scrollBehavior() });
    }

    goToMedia(mediaId) {
      var index = this.slides.findIndex(function (slide) {
        return slide.dataset.mediaId === String(mediaId);
      });
      if (index > -1) this.goTo(index);
    }

    update() {
      var width = this.track.clientWidth;
      if (!width) return;
      var index = Math.round(this.track.scrollLeft / width);
      index = Math.max(0, Math.min(this.slides.length - 1, index));
      if (index === this.index) return;
      this.index = index;
      this.dots.forEach(function (dot, i) {
        if (i === index) {
          dot.setAttribute('aria-current', 'true');
        } else {
          dot.removeAttribute('aria-current');
        }
      });
    }
  }

  /* Quantity stepper ------------------------------------------------------ */

  class HwQty extends HTMLElement {
    connectedCallback() {
      this.input = this.querySelector('input');
      if (!this.input) return;

      this.onClick = this.handleClick.bind(this);
      this.onChange = this.normalize.bind(this);

      this.addEventListener('click', this.onClick);
      this.input.addEventListener('change', this.onChange);
      this.normalize();
    }

    disconnectedCallback() {
      if (!this.input) return;
      this.removeEventListener('click', this.onClick);
      this.input.removeEventListener('change', this.onChange);
    }

    get min() {
      return parseInt(this.input.min, 10) || 1;
    }

    get max() {
      return parseInt(this.input.max, 10) || 99;
    }

    handleClick(event) {
      var button = event.target.closest('[data-step]');
      if (!button) return;
      var step = parseInt(button.dataset.step, 10);
      var before = parseInt(this.input.value, 10) || this.min;
      this.input.value = before + step;
      this.normalize();

      var after = parseInt(this.input.value, 10);
      if (after !== before) announce('hw:quantity', { quantity: after, method: step > 0 ? 'increase' : 'decrease' });
    }

    normalize() {
      var value = parseInt(this.input.value, 10);
      if (isNaN(value)) value = this.min;
      value = Math.max(this.min, Math.min(this.max, value));
      this.input.value = value;

      var self = this;
      this.querySelectorAll('[data-step]').forEach(function (button) {
        var step = parseInt(button.dataset.step, 10);
        button.disabled = step < 0 ? value <= self.min : value >= self.max;
      });
    }
  }

  /* Product form ---------------------------------------------------------- */

  class HwBuyForm extends HTMLElement {
    connectedCallback() {
      this.form = this.querySelector('form');
      if (!this.form) return;

      this.button = this.form.querySelector('[data-submit]');
      this.buttonLabel = this.form.querySelector('[data-submit-label]');
      this.error = this.form.querySelector('[data-error]');
      this.idInput = this.form.querySelector('[data-variant-id]');
      this.quantity = this.form.querySelector('[name="quantity"]');
      this.root = this.dataset.root || '/';
      this.busyButton = null;

      var data = this.querySelector('[data-variants]');
      this.variants = data ? JSON.parse(data.textContent) : [];

      this.onSubmit = this.handleSubmit.bind(this);
      this.onChange = this.handleChange.bind(this);
      this.onKeydown = this.handleKeydown.bind(this);
      this.onPageShow = this.handlePageShow.bind(this);

      this.form.addEventListener('submit', this.onSubmit);
      this.form.addEventListener('change', this.onChange);
      this.form.addEventListener('keydown', this.onKeydown);
      window.addEventListener('pageshow', this.onPageShow);
      this.watchButton();
    }

    disconnectedCallback() {
      if (!this.form) return;
      this.form.removeEventListener('submit', this.onSubmit);
      this.form.removeEventListener('change', this.onChange);
      this.form.removeEventListener('keydown', this.onKeydown);
      window.removeEventListener('pageshow', this.onPageShow);
      if (this.observer) this.observer.disconnect();
      document.body.classList.remove('hw-past-buy');
    }

    /* When the main button has scrolled away under the header, the header button and
       the bar on phones take over (.hw-past-buy in the CSS). */
    watchButton() {
      if (!('IntersectionObserver' in window)) return;
      var headerHeight = parseInt(window.getComputedStyle(document.body).getPropertyValue('--hw-header-height'), 10) || 0;

      this.observer = new IntersectionObserver(
        function (entries) {
          var entry = entries[entries.length - 1];
          var isPast = !entry.isIntersecting && entry.boundingClientRect.top < headerHeight;
          document.body.classList.toggle('hw-past-buy', isPast);
        },
        { rootMargin: '-' + headerHeight + 'px 0px 0px 0px' }
      );
      this.observer.observe(this.button);
    }

    /* Enter in the quantity field presses the first button linked to the form, which is
       the one in the header. The visitor means the button right below the field. */
    handleKeydown(event) {
      if (event.key !== 'Enter' || event.target !== this.quantity) return;
      event.preventDefault();
      this.button.click();
    }

    /* A page restored from the back/forward cache must not keep the busy button. */
    handlePageShow(event) {
      if (event.persisted) this.setBusy(null);
    }

    handleChange(event) {
      if (!event.target.matches('[data-option-index]')) return;

      var selected = Array.from(this.form.querySelectorAll('[data-option-index]')).map(function (select) {
        return select.value;
      });
      var variant = this.variants.find(function (item) {
        return item.options.every(function (value, i) {
          return selected[i] === undefined || value === selected[i];
        });
      });
      if (!variant) return;

      this.idInput.value = variant.id;
      this.renderVariant(variant);

      var url = new URL(window.location.href);
      url.searchParams.set('variant', variant.id);
      window.history.replaceState({}, '', url.toString());

      var gallery = document.querySelector('hw-gallery');
      if (gallery && variant.media && gallery.goToMedia) gallery.goToMedia(variant.media);
    }

    renderVariant(variant) {
      var current = this.form.querySelector('[data-price-current]');
      var was = this.form.querySelector('[data-price-was]');
      var compare = this.form.querySelector('[data-price-compare]');
      var badge = this.form.querySelector('[data-price-badge]');

      if (current) current.textContent = variant.price;
      if (was) was.hidden = !variant.compare;
      if (compare) compare.textContent = variant.compare || '';
      if (badge) badge.textContent = variant.compare ? (this.dataset.labelSave + ' ' + variant.percent + '%').trim() : '';

      Array.from(this.form.elements).forEach(function (control) {
        if (control.type === 'submit') control.disabled = !variant.available;
      });
      this.buttonLabel.textContent = variant.available ? this.dataset.labelBuy : this.dataset.labelSoldOut;
    }

    /* Takes the pressed button, or null when the form is free again. */
    setBusy(button) {
      if (this.busyButton) {
        this.busyButton.classList.remove('is-loading');
        this.busyButton.removeAttribute('aria-disabled');
      }
      if (button) {
        button.classList.add('is-loading');
        button.setAttribute('aria-disabled', 'true');
      }
      this.busyButton = button;
    }

    showError(message, button) {
      if (!this.error) return;
      this.error.textContent = message || '';
      this.error.hidden = !message;
      /* The message sits under the main button: bring it into view for the other buttons. */
      if (message && button !== this.button) this.error.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
    }

    /* Straight to checkout: the cart is replaced with this product. Without JS the
       form still posts to /cart/add and Shopify redirects with return_to. */
    handleSubmit(event) {
      var self = this;
      var button = event.submitter || this.button;
      var isDirect = this.dataset.direct === 'true';
      var headers = { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' };

      if (isDirect) event.preventDefault();
      if (this.busyButton) return;

      /* Phones keep the field focused: leaving it applies the limits to a typed number. */
      this.quantity.blur();

      announce('hw:cta', {
        text: button.textContent.trim(),
        position: button.dataset.cta,
        action: isDirect ? 'navigate_to_checkout' : 'navigate_to_cart',
        quantity: parseInt(this.quantity.value, 10) || 1
      });
      if (!isDirect) return;

      this.showError('');
      this.setBusy(button);

      fetch(this.root + 'cart/clear.js', { method: 'POST', headers: headers })
        .then(function () {
          return fetch(self.root + 'cart/add.js', { method: 'POST', headers: headers, body: new FormData(self.form) });
        })
        .then(function (response) {
          return response.json().then(function (data) {
            if (!response.ok) {
              var problem = new Error(data.description || data.message || '');
              problem.fromCart = true;
              throw problem;
            }
            window.location.assign(self.root + 'checkout');
          });
        })
        .catch(function (error) {
          self.setBusy(null);
          if (error && error.fromCart && error.message) {
            /* The cart refused the product (sold out, quantity limit): show why. */
            self.showError(error.message, button);
          } else {
            /* Network or parsing problem: let the browser post the form the plain way. */
            self.form.submit();
          }
        });
    }
  }

  /* Tabs ------------------------------------------------------------------ */

  class HwTabs extends HTMLElement {
    connectedCallback() {
      this.tabs = Array.from(this.querySelectorAll('[role="tab"]'));
      if (!this.tabs.length) return;

      this.onClick = this.handleClick.bind(this);
      this.onKeydown = this.handleKeydown.bind(this);
      this.onBlockSelect = this.handleBlockSelect.bind(this);

      this.addEventListener('click', this.onClick);
      this.addEventListener('keydown', this.onKeydown);
      this.addEventListener('shopify:block:select', this.onBlockSelect);
    }

    disconnectedCallback() {
      this.removeEventListener('click', this.onClick);
      this.removeEventListener('keydown', this.onKeydown);
      this.removeEventListener('shopify:block:select', this.onBlockSelect);
    }

    panelOf(tab) {
      return document.getElementById(tab.getAttribute('aria-controls'));
    }

    select(tab, focus) {
      var self = this;
      this.tabs.forEach(function (item) {
        var active = item === tab;
        var panel = self.panelOf(item);
        item.setAttribute('aria-selected', active ? 'true' : 'false');
        item.tabIndex = active ? 0 : -1;
        if (panel) panel.hidden = !active;
      });
      if (focus) tab.focus();
      if (tab.scrollIntoView) tab.scrollIntoView({ behavior: scrollBehavior(), block: 'nearest', inline: 'nearest' });
    }

    handleClick(event) {
      var tab = event.target.closest('[role="tab"]');
      if (tab && this.tabs.indexOf(tab) > -1) this.select(tab, false);
    }

    handleKeydown(event) {
      var index = this.tabs.indexOf(event.target.closest('[role="tab"]'));
      if (index === -1) return;

      var next = -1;
      if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (index + 1) % this.tabs.length;
      if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (index - 1 + this.tabs.length) % this.tabs.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = this.tabs.length - 1;
      if (next === -1) return;

      event.preventDefault();
      this.select(this.tabs[next], true);
    }

    /* Theme editor: picking a block shows its tab. */
    handleBlockSelect(event) {
      var self = this;
      var tab = this.tabs.find(function (item) {
        var panel = self.panelOf(item);
        return item === event.target || item.contains(event.target) || (panel && (panel === event.target || panel.contains(event.target)));
      });
      if (tab) this.select(tab, false);
    }
  }

  /* Carousel -------------------------------------------------------------- */

  class HwCarousel extends HTMLElement {
    connectedCallback() {
      this.track = this.querySelector('[data-track]');
      if (!this.track) return;

      this.prev = this.querySelector('[data-prev]');
      this.next = this.querySelector('[data-next]');

      this.onScroll = onFrame(this.update.bind(this));
      this.onClick = this.handleClick.bind(this);
      this.onBlockSelect = this.handleBlockSelect.bind(this);

      this.track.addEventListener('scroll', this.onScroll, { passive: true });
      this.addEventListener('click', this.onClick);
      this.addEventListener('shopify:block:select', this.onBlockSelect);
      window.addEventListener('resize', this.onScroll);
      this.update();
    }

    disconnectedCallback() {
      if (!this.track) return;
      this.track.removeEventListener('scroll', this.onScroll);
      this.removeEventListener('click', this.onClick);
      this.removeEventListener('shopify:block:select', this.onBlockSelect);
      window.removeEventListener('resize', this.onScroll);
    }

    step() {
      var item = this.track.firstElementChild;
      if (!item) return this.track.clientWidth;
      var gap = parseFloat(window.getComputedStyle(this.track).columnGap) || 0;
      return item.getBoundingClientRect().width + gap;
    }

    handleClick(event) {
      var direction = 0;
      if (event.target.closest('[data-prev]')) direction = -1;
      if (event.target.closest('[data-next]')) direction = 1;
      if (!direction) return;
      this.track.scrollBy({ left: direction * this.step(), behavior: scrollBehavior() });
    }

    handleBlockSelect(event) {
      var item = event.target.closest('[data-track] > *');
      if (!item) return;
      this.track.scrollTo({ left: item.offsetLeft - this.track.offsetLeft, behavior: scrollBehavior() });
    }

    update() {
      var max = this.track.scrollWidth - this.track.clientWidth;
      var left = this.track.scrollLeft;
      if (this.prev) this.prev.disabled = left <= 1;
      if (this.next) this.next.disabled = left >= max - 1;
      this.classList.toggle('is-static', max <= 1);
    }
  }

  window.customElements.define('hw-gallery', HwGallery);
  window.customElements.define('hw-qty', HwQty);
  window.customElements.define('hw-buy-form', HwBuyForm);
  window.customElements.define('hw-tabs', HwTabs);
  window.customElements.define('hw-carousel', HwCarousel);

  /* Theme editor: picking an accordion block opens it. */
  document.addEventListener('shopify:block:select', function (event) {
    var details = event.target.closest('details');
    if (details) details.open = true;
  });

  /* Theme editor: the buy bar is visible while its section is selected. */
  ['shopify:section:select', 'shopify:section:deselect'].forEach(function (type) {
    document.addEventListener(type, function (event) {
      var bar = event.target.querySelector('.hw-sticky');
      if (bar) bar.classList.toggle('is-selected', type === 'shopify:section:select');
    });
  });
})();
