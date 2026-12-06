// Applies the saved language and theme before first paint to avoid a flash.
// A separate file (not inline) so the production Content-Security-Policy can stay strict.
(function () {
  var root = document.documentElement;
  var lang = null;
  try {
    lang = localStorage.getItem('wt.lang');
    var theme = localStorage.getItem('wt.theme');
    if (theme === 'light' || theme === 'dark') root.dataset.theme = theme;
  } catch (e) {}
  if (lang !== 'ar' && lang !== 'en') lang = (navigator.language || '').indexOf('ar') === 0 ? 'ar' : 'en';
  root.lang = lang;
  root.dir = lang === 'ar' ? 'rtl' : 'ltr';
})();
