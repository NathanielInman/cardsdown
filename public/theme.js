// Loaded in <head> before the page paints. "System" (no data-theme) follows the
// OS through CSS; Light or Dark is an explicit choice remembered on this device.
(function () {
  var KEY = 'cd-theme';
  var root = document.documentElement;
  function get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }
  function set(v) { try { localStorage.setItem(KEY, v); } catch (e) {} }
  function apply(t) {
    if (t === 'light' || t === 'dark') root.setAttribute('data-theme', t);
    else root.removeAttribute('data-theme');
    var segs = document.querySelectorAll('[data-theme-seg] button');
    for (var i = 0; i < segs.length; i++) {
      segs[i].setAttribute('aria-checked', String(segs[i].getAttribute('data-t') === (t === 'light' || t === 'dark' ? t : 'system')));
    }
  }
  apply(get());
  document.addEventListener('DOMContentLoaded', function () {
    apply(get());
    var segs = document.querySelectorAll('[data-theme-seg]');
    for (var i = 0; i < segs.length; i++) {
      segs[i].addEventListener('click', function (e) {
        var b = e.target.closest('button');
        if (!b) return;
        var t = b.getAttribute('data-t');
        set(t);
        apply(t);
      });
    }
  });
})();
