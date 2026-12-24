/* UX Agency static build: replaces Contact Form 7 + Mailchimp for WP.
   Posts to /api/contact, /api/brief, /api/newsletter (Cloudflare Worker -> D1 database + email).
   Uses the same CSS classes as the plugins, so the look stays identical to the WordPress site. */
(function () {
  'use strict';
  var API = (window.UXA_API_BASE || '').replace(/\/$/, '');   // '' = same site. Only set it for the separate-Worker option.

  var NAME_STRIP = /[^\p{L}\p{M}' .\-]/gu;
  var NAME_OK  = /^\p{L}[\p{L}\p{M}' .\-]{1,59}$/u;
  var EMAIL_OK = /^[A-Za-z0-9._%+\-]+@[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9\-]*[A-Za-z0-9])?)*\.[A-Za-z]{2,24}$/;
  var PHONE_CHARS = /^\+?[0-9\s\-().]+$/;

  var rules = {
    name: function (v) {
      if (!v) return 'Please enter your name.';
      if (/\d/.test(v)) return 'Name cannot contain numbers.';
      if (/@/.test(v)) return 'Please enter your name, not an email address.';
      if (!NAME_OK.test(v)) return 'Name must be 2\u201360 letters (spaces, - and \' allowed).';
      return '';
    },
    email: function (v) {
      if (!v) return 'Please enter your email address.';
      if (/\s/.test(v)) return 'Email cannot contain spaces.';
      if (v.length > 254 || /\.\./.test(v) || /^\./.test(v) || /\.@/.test(v) || !EMAIL_OK.test(v)) return 'Please enter a valid email address, e.g. name@example.com.';
      return '';
    },
    phone: function (v, req) {
      if (!v) return req ? 'Please enter your phone number.' : '';
      if (/[A-Za-z@]/.test(v)) return 'Phone number can contain digits only.';
      if (!PHONE_CHARS.test(v)) return 'Use only digits, spaces and + - ( ). Example: +61 2 8888 8888';
      var d = v.replace(/\D/g, '');
      return (d.length < 8 || d.length > 15) ? 'Phone number must have 8 to 15 digits.' : '';
    },
    organization: function (v, req) { return !v && req ? 'Please enter your organisation.' : (v.length > 120 ? 'Organisation name must be 120 characters or less.' : ''); },
    message: function (v, req) { return !v && req ? 'Please enter your message.' : (v.length > 2000 ? 'Message must be 2000 characters or less.' : ''); }
  };
  // form field name -> our field
  var MAP = { 'your-name': 'name', 'your-email': 'email', 'your-phone': 'phone', 'your-organization': 'organization', 'your-message': 'message', 'EMAIL': 'email' };

  function attachFilter(el, key) {
    el.addEventListener('input', function () {
      var v = el.value;
      if (key === 'name') v = v.replace(NAME_STRIP, '').replace(/^[\s.\-']+/, '').replace(/\s{2,}/g, ' ');
      else if (key === 'email') v = v.replace(/\s+/g, '');
      else if (key === 'phone') { v = v.replace(/[^0-9+\-().\s]/g, ''); v = v.charAt(0) + v.slice(1).replace(/\+/g, ''); }
      if (v !== el.value) el.value = v;
    });
  }

  var css = document.createElement('style');
  css.textContent = '.uxa-invalid{border-color:#dc3232 !important;box-shadow:0 0 0 1px #dc3232 !important}' +
    '.wpcf7 form .wpcf7-not-valid-tip{display:block;color:#ff6b6b;font-size:.9em;margin-top:4px}' +
    '.uxa-optin{display:block;margin:10px 0 14px;font-size:14px;line-height:1.4;cursor:pointer;text-align:left}.uxa-optin input[type=checkbox]{width:auto !important;height:auto !important;display:inline-block !important;margin:0 8px 0 0 !important;vertical-align:middle;-webkit-appearance:checkbox;appearance:checkbox;opacity:1;position:static}' +
    '.mc4wp-form .mc4wp-response{margin-top:8px;font-size:.9em}.mc4wp-form .mc4wp-error p{color:#ff6b6b;margin:0}.mc4wp-form .mc4wp-success p{color:#7ed957;margin:0}';
  document.head.appendChild(css);

  function setup(form) {
    var kind = form.getAttribute('data-uxa-form');
    var isCf7 = form.classList.contains('wpcf7-form');
    var fields = {};
    Array.prototype.forEach.call(form.querySelectorAll('input[name],textarea[name]'), function (el) {
      var key = MAP[el.getAttribute('name')]; if (!key) return;
      fields[key] = { el: el, req: key === 'name' || key === 'email' || el.getAttribute('aria-required') === 'true' };
      if (key === 'name') el.setAttribute('maxlength', '60');
      if (key === 'email') el.setAttribute('maxlength', '254');
      if (key === 'phone') el.setAttribute('maxlength', '20');
      if (key === 'message') el.setAttribute('maxlength', '2000');
      attachFilter(el, key);
      el.addEventListener('blur', function () { if (el.value.trim()) check(key); });
      el.addEventListener('input', function () { if (el.classList.contains('uxa-invalid')) check(key); });
    });
    var hp = form.querySelector('[name="website_url"]');
    var submit = form.querySelector('input[type="submit"],button[type="submit"]');
    var out = form.querySelector('.wpcf7-response-output');
    var mcOut = form.querySelector('.mc4wp-response');
    var busy = false;

    function tip(key, msg) {
      var f = fields[key], wrap = f.el.closest('.wpcf7-form-control-wrap');
      if (!wrap) return;
      var t = wrap.querySelector('.wpcf7-not-valid-tip');
      if (msg) {
        if (!t) { t = document.createElement('span'); t.className = 'wpcf7-not-valid-tip'; t.setAttribute('role', 'alert'); wrap.appendChild(t); }
        t.textContent = msg;
      } else if (t) t.remove();
    }
    function check(key) {
      var f = fields[key], msg = rules[key](f.el.value.trim(), f.req);
      f.el.classList.toggle('uxa-invalid', !!msg);
      f.el.classList.toggle('wpcf7-not-valid', !!msg && isCf7);
      f.el.setAttribute('aria-invalid', msg ? 'true' : 'false');
      if (isCf7) tip(key, msg);
      return msg;
    }
    function status(st, msg) {
      if (isCf7) {
        ['init', 'submitting', 'sent', 'invalid', 'failed', 'spam', 'unaccepted', 'aborted'].forEach(function (c) { form.classList.remove(c); });
        form.classList.add(st); form.setAttribute('data-status', st);
        if (out) { out.textContent = msg || ''; out.removeAttribute('aria-hidden'); }
      } else if (mcOut) {
        var ok = st === 'sent';
        mcOut.innerHTML = '';
        if (msg) { var d = document.createElement('div'); d.className = 'mc4wp-alert ' + (ok ? 'mc4wp-success' : 'mc4wp-error'); d.setAttribute('role', 'alert'); var p = document.createElement('p'); p.textContent = msg; d.appendChild(p); mcOut.appendChild(d); }
        form.classList.toggle('mc4wp-form-success', ok);
      }
    }

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy || (hp && hp.value)) return;
      var firstBad = null;
      Object.keys(fields).forEach(function (k) { if (check(k) && !firstBad) firstBad = k; });
      if (firstBad) {
        status('invalid', isCf7 ? 'One or more fields have an error. Please check and try again.' : rules[firstBad](fields[firstBad].el.value.trim(), fields[firstBad].req));
        fields[firstBad].el.focus(); return;
      }
      var payload = { page: location.pathname, website_url: '' };
      Object.keys(fields).forEach(function (k) { payload[k] = fields[k].el.value.trim(); });
      var oi = form.querySelector('input[name="marketing_optin"]'); payload.marketing_optin = oi && oi.checked ? 'yes' : '';
      busy = true; if (submit) submit.disabled = true; status('submitting', isCf7 ? '' : 'Sending\u2026');
      fetch(API + '/api/' + kind, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j, code: r.status }; }); })
        .then(function (res) {
          if (!res.ok) throw new Error(res.j.error || ('Server error (' + res.code + '). Please try again.'));
          status('sent', kind === 'newsletter' ? 'Thank you, your sign-up request was successful!' : 'Thank you for your message. It has been sent.');
          Object.keys(fields).forEach(function (k) { fields[k].el.value = ''; fields[k].el.classList.remove('uxa-invalid', 'wpcf7-not-valid'); tip(k, ''); });
          if (oi) oi.checked = false;
        })
        .catch(function (err) { status('failed', err.message || 'There was an error trying to send your message. Please try again later.'); })
        .then(function () { busy = false; if (submit) submit.disabled = false; });
    });
  }

  function init() { Array.prototype.forEach.call(document.querySelectorAll('form[data-uxa-form]'), setup); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();

/* Footer copyright year: keeps "Copyright © UX Agency 20xx" current automatically (the static site has no PHP date()). */
(function () {
  function fixYear() {
    var y = String(new Date().getFullYear());
    var w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, null), n;
    while ((n = w.nextNode())) {
      if (/Copyright\s*\u00a9\s*UX Agency\s*\d{4}/.test(n.nodeValue)) n.nodeValue = n.nodeValue.replace(/(Copyright\s*\u00a9\s*UX Agency\s*)\d{4}/, '$1' + y);
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fixYear); else fixYear();
})();
