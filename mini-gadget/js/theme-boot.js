/* Applies the saved theme before the page paints, so there is no flash of the default colours. */
(function () {
  try {
    var s = JSON.parse(localStorage.getItem('mg:settings') || '{}');
    if (s.theme) document.documentElement.setAttribute('data-theme', s.theme);
    if (s.theme === 'paper' || s.theme === 'sand') document.documentElement.setAttribute('data-light', '');
    if (s.dockTheme && s.dockTheme !== 'violet') document.documentElement.setAttribute('data-dock', s.dockTheme);
  } catch (e) { /* default theme */ }
})();
