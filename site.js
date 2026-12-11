/* VISUTRA store pages — small helpers (no outside services).
   Floating WhatsApp button: the header already has a WhatsApp button, so the floating one stays hidden at the
   top of the page and slides in once you scroll down. On phones it is a small round chat icon (styles.css). */
(function () {
  var btn = document.querySelector('.float');
  if (!btn) return;
  var root = document.documentElement;
  function update() {
    var past = (window.scrollY || window.pageYOffset || 0) > window.innerHeight * 0.4;
    root.classList.toggle('float-wait', !past);
  }
  update();
  window.addEventListener('scroll', update, { passive: true });
  window.addEventListener('resize', update);
})();
