/* Applies the saved theme before the page paints, so there is no flash of the default colours. */
(function () {
  try {
    var s = JSON.parse(localStorage.getItem('mg:settings') || '{}');
    if (s.theme) document.documentElement.setAttribute('data-theme', s.theme);
  } catch (e) { /* default theme */ }
})();
