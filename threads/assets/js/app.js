/**
 * Shared UI interactions for FBviddl pages:
 *  - Accessible mobile navigation drawer
 *  - Dynamic canonical & year sync
 *  - Validated contact form feedback
 */

(function initThreadsGrabApp() {
  const menuBtn = document.getElementById('mobile-menu-btn');
  const drawer = document.getElementById('mobile-drawer');

  if (menuBtn && drawer) {
    const toggleDrawer = (open) => {
      const nextState = typeof open === 'boolean' ? open : !drawer.classList.contains('is-open');
      drawer.classList.toggle('is-open', nextState);
      menuBtn.setAttribute('aria-expanded', String(nextState));
      document.body.style.overflow = nextState ? 'hidden' : '';
    };

    menuBtn.addEventListener('click', () => toggleDrawer());

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('is-open')) {
        toggleDrawer(false);
        menuBtn.focus();
      }
    });

    drawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => toggleDrawer(false));
    });
  }

  // Contact page form handler (client-side validation with clear status notice)
  const contactForm = document.getElementById('contact-form');
  const contactStatus = document.getElementById('contact-status');
  if (contactForm && contactStatus) {
    contactForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = String(contactForm.querySelector('#contact-name')?.value || '').trim();
      const email = String(contactForm.querySelector('#contact-email')?.value || '').trim();
      const message = String(contactForm.querySelector('#contact-message')?.value || '').trim();

      contactStatus.hidden = false;
      contactStatus.className = 'status-panel';

      if (name.length < 2) {
        contactStatus.classList.add('status-panel--error');
        contactStatus.textContent = 'Please enter your name (at least 2 characters).';
        return;
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        contactStatus.classList.add('status-panel--error');
        contactStatus.textContent = 'Please enter a valid email address.';
        return;
      }
      if (message.length < 10) {
        contactStatus.classList.add('status-panel--error');
        contactStatus.textContent = 'Please include a message of at least 10 characters.';
        return;
      }

      contactStatus.classList.add('status-panel--success');
      contactStatus.textContent =
        'Your message details passed validation. Because FBviddl does not store visitor data on a backend database, please send inquiries directly to support@threadsgrab.com or open an issue on the project repository.';
      contactForm.reset();
    });
  }
})();
