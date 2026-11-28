/**
 * FBviddl Shared UI Script (Vanilla JS)
 * Handles mobile menu navigation, FAQ accordions, contact form validation,
 * and initializes the media downloader widget on tool pages.
 */
(function () {
  'use strict';

  function initMobileNav() {
    const toggle = document.getElementById('mobile-menu-toggle');
    const drawer = document.getElementById('mobile-nav-drawer');
    if (!toggle || !drawer) return;

    toggle.addEventListener('click', function () {
      const isOpen = drawer.classList.toggle('open');
      toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
      toggle.setAttribute('aria-label', isOpen ? 'Close navigation menu' : 'Open navigation menu');
    });

    drawer.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        drawer.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-label', 'Open navigation menu');
      });
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && drawer.classList.contains('open')) {
        drawer.classList.remove('open');
        toggle.setAttribute('aria-expanded', 'false');
        toggle.setAttribute('aria-label', 'Open navigation menu');
        toggle.focus();
      }
    });
  }

  function initFaqAccordions() {
    const triggers = document.querySelectorAll('.faq-trigger');
    triggers.forEach(function (btn) {
      btn.addEventListener('click', function () {
        const panelId = btn.getAttribute('aria-controls');
        const panel = panelId ? document.getElementById(panelId) : null;
        if (!panel) return;

        const isExpanded = btn.getAttribute('aria-expanded') === 'true';
        btn.setAttribute('aria-expanded', isExpanded ? 'false' : 'true');
        panel.classList.toggle('hidden', isExpanded);
      });
    });
  }

  function initContactForm() {
    const form = document.getElementById('contact-form');
    const errorEl = document.getElementById('contact-form-error');
    const successEl = document.getElementById('contact-success-box');
    const resetBtn = document.getElementById('contact-reset-btn');
    const summaryEl = document.getElementById('contact-success-summary');

    if (!form || !successEl) return;

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (errorEl) {
        errorEl.classList.add('hidden');
        errorEl.textContent = '';
      }

      const name = (document.getElementById('contact-name') || {}).value || '';
      const email = (document.getElementById('contact-email') || {}).value || '';
      const topic = (document.getElementById('contact-topic') || {}).value || 'General Support';
      const message = (document.getElementById('contact-message') || {}).value || '';

      if (name.trim().length < 2) {
        if (errorEl) {
          errorEl.textContent = 'Please enter your full name.';
          errorEl.classList.remove('hidden');
        }
        return;
      }

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
        if (errorEl) {
          errorEl.textContent = 'Please enter a valid email address.';
          errorEl.classList.remove('hidden');
        }
        return;
      }

      if (message.trim().length < 12) {
        if (errorEl) {
          errorEl.textContent = 'Please provide a brief description of your inquiry.';
          errorEl.classList.remove('hidden');
        }
        return;
      }

      if (summaryEl) {
        summaryEl.textContent =
          'Thank you, ' +
          name.trim() +
          '. Your ' +
          topic.toLowerCase() +
          ' note passed validation. Connect Cloudflare Email Routing or a support Worker route to deliver submissions to your inbox in production.';
      }

      form.classList.add('hidden');
      successEl.classList.remove('hidden');
    });

    if (resetBtn) {
      resetBtn.addEventListener('click', function () {
        form.reset();
        successEl.classList.add('hidden');
        form.classList.remove('hidden');
      });
    }
  }

  document.addEventListener('DOMContentLoaded', function () {
    initMobileNav();
    initFaqAccordions();
    initContactForm();
    if (window.FBviddlDownloader && typeof window.FBviddlDownloader.init === 'function') {
      window.FBviddlDownloader.init();
    }
  });
})();
