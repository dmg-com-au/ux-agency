/* Site search for the static build (WordPress search needs PHP). Uses /assets/uxa/search-index.json */
(function () {
  'use strict';
  var forms = document.querySelectorAll('form[data-uxa-search]');
  if (!forms.length) return;
  var idx = null;
  var st = document.createElement('style');
  st.textContent = '.uxa-search-results{background:#0b0f1a;color:#fff;max-height:60vh;overflow:auto;margin:14px auto 0;padding:6px 0;border-radius:6px;text-align:left;max-width:720px}' +
    '.uxa-search-results a{display:block;padding:10px 16px;color:#fff;text-decoration:none;border-bottom:1px solid rgba(255,255,255,.08)}' +
    '.uxa-search-results a:hover{background:rgba(255,255,255,.07)}.uxa-search-results b{display:block;font-size:16px}' +
    '.uxa-search-results span{display:block;font-size:13px;opacity:.7;margin-top:2px}.uxa-search-empty{padding:12px 16px;opacity:.8}';
  document.head.appendChild(st);
  function load() { return idx ? Promise.resolve(idx) : fetch('/assets/uxa/search-index.json').then(function (r) { return r.json(); }).then(function (j) { return (idx = j); }); }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function run(form, q) {
    var box = form.parentNode.querySelector('.uxa-search-results');
    if (!box) { box = document.createElement('div'); box.className = 'uxa-search-results'; form.insertAdjacentElement('afterend', box); }
    q = q.trim().toLowerCase();
    if (!q) { box.innerHTML = ''; return; }
    var words = q.split(/\s+/);
    load().then(function (items) {
      var res = [];
      items.forEach(function (it) {
        var t = it.t.toLowerCase(), all = t + ' ' + it.d.toLowerCase(), score = 0, ok = true;
        words.forEach(function (w) { if (all.indexOf(w) < 0) ok = false; else score += (t.indexOf(w) >= 0 ? 5 : 1); });
        if (ok) res.push([score, it]);
      });
      res.sort(function (a, b) { return b[0] - a[0]; });
      box.innerHTML = res.length ? res.slice(0, 8).map(function (r) { return '<a href="' + esc(r[1].u) + '"><b>' + esc(r[1].t) + '</b><span>' + esc(r[1].d.slice(0, 110)) + '</span></a>'; }).join('') : '<div class="uxa-search-empty">No results for \u201c' + esc(q) + '\u201d.</div>';
    }).catch(function () { box.innerHTML = '<div class="uxa-search-empty">Search is unavailable right now.</div>'; });
  }
  Array.prototype.forEach.call(forms, function (form) {
    var input = form.querySelector('input[name="s"]'), t;
    form.addEventListener('submit', function (e) { e.preventDefault(); run(form, input.value); });
    input.addEventListener('input', function () { clearTimeout(t); t = setTimeout(function () { run(form, input.value); }, 180); });
  });
})();
