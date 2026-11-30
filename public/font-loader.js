(function () {
  var root = document.documentElement;
  root.classList.add('fonts-loading');

  function reveal() {
    root.classList.remove('fonts-loading');
    root.classList.add('fonts-ready');
  }

  document.addEventListener('DOMContentLoaded', function () {
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(reveal, reveal);
    } else {
      reveal();
    }
  }, { once: true });

  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || root.classList.contains('page-leaving')) return;

    var link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;

    var destination = new URL(link.href, window.location.href);
    if (!/^https?:$/.test(destination.protocol) || destination.origin !== window.location.origin) return;
    if (destination.pathname === window.location.pathname && destination.search === window.location.search) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    event.preventDefault();
    root.classList.add('page-leaving');
    window.setTimeout(function () {
      window.location.assign(destination.href);
    }, 300);
  });

  window.addEventListener('pageshow', function () {
    root.classList.remove('page-leaving');
  });
})();
