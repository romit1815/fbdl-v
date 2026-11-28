/**
 * FBviddl Main UI Controller
 * Wires tool selector tabs, URL form, Paste/Clear controls, mobile menu,
 * bitrate selector, local MP4-to-MP3 conversion, and contact form validation.
 */

(function () {
  function initMobileNav() {
    const toggle = document.querySelector('[data-nav-toggle]');
    const mobileNav = document.querySelector('[data-mobile-nav]');
    if (!toggle || !mobileNav) return;

    toggle.addEventListener('click', () => {
      const isOpen = mobileNav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(isOpen));
    });
  }

  function initDownloaderWidget() {
    const widget = document.querySelector('[data-downloader-widget]');
    if (!widget || !window.InstaGrabDownloader) return;

    const dl = window.InstaGrabDownloader;
    const tabs = Array.from(widget.querySelectorAll('[data-tool-tab]'));
    const form = widget.querySelector('[data-downloader-form]');
    const input = widget.querySelector('[data-url-input]');
    const pasteBtn = widget.querySelector('[data-paste-btn]');
    const clearBtn = widget.querySelector('[data-clear-btn]');
    const submitBtn = widget.querySelector('[data-submit-btn]');
    const hintEl = widget.querySelector('[data-form-hint]');
    const resultEl = widget.querySelector('[data-result-region]');
    const bitrateRow = widget.querySelector('[data-bitrate-row]');
    const bitrateBtns = Array.from(widget.querySelectorAll('[data-bitrate]'));
    const localAudioPanel = widget.querySelector('[data-local-audio-panel]');
    const localFileInput = widget.querySelector('[data-local-audio-input]');

    let activeTool = widget.getAttribute('data-default-tool') || 'all';
    let selectedBitrate = 192;

    function syncClearVisibility() {
      if (!clearBtn || !input) return;
      clearBtn.hidden = input.value.trim().length === 0;
    }

    function applyToolState(toolId, shouldClearResult = false) {
      const cfg = dl.TOOL_CONFIG[toolId] || dl.TOOL_CONFIG.all;
      activeTool = cfg.id;

      tabs.forEach((btn) => {
        const isCurrent = btn.getAttribute('data-tool-tab') === activeTool;
        btn.classList.toggle('is-active', isCurrent);
        btn.setAttribute('aria-selected', String(isCurrent));
      });

      if (input) {
        input.placeholder = cfg.placeholder;
      }
      if (hintEl) {
        hintEl.textContent = cfg.hint;
      }
      if (submitBtn) {
        submitBtn.textContent = cfg.buttonText;
      }
      if (bitrateRow) {
        bitrateRow.hidden = activeTool !== 'mp3';
      }
      if (localAudioPanel) {
        localAudioPanel.hidden = activeTool !== 'mp3';
      }
      if (shouldClearResult && resultEl) {
        resultEl.replaceChildren();
      }
    }

    tabs.forEach((btn, idx) => {
      btn.addEventListener('click', () => {
        const nextTool = btn.getAttribute('data-tool-tab');
        if (nextTool && nextTool !== activeTool) {
          applyToolState(nextTool, true);
          if (input) input.focus();
        }
      });

      btn.addEventListener('keydown', (event) => {
        let targetIdx = null;
        if (event.key === 'ArrowRight') targetIdx = (idx + 1) % tabs.length;
        else if (event.key === 'ArrowLeft') targetIdx = (idx - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') targetIdx = 0;
        else if (event.key === 'End') targetIdx = tabs.length - 1;
        if (targetIdx === null) return;

        event.preventDefault();
        const targetTab = tabs[targetIdx];
        const nextTool = targetTab.getAttribute('data-tool-tab');
        if (nextTool) {
          applyToolState(nextTool, true);
          targetTab.focus();
        }
      });
    });

    bitrateBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const val = Number(btn.getAttribute('data-bitrate'));
        if (!Number.isFinite(val)) return;
        selectedBitrate = val;
        bitrateBtns.forEach((b) => {
          const active = Number(b.getAttribute('data-bitrate')) === selectedBitrate;
          b.classList.toggle('is-active', active);
          b.setAttribute('aria-pressed', String(active));
        });
      });
    });

    if (input) {
      input.addEventListener('input', syncClearVisibility);
      syncClearVisibility();
    }

    if (pasteBtn && input) {
      pasteBtn.addEventListener('click', async () => {
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          input.focus();
          return;
        }
        try {
          const text = await navigator.clipboard.readText();
          if (text) {
            input.value = text.trim();
            syncClearVisibility();
            input.focus();
          }
        } catch {
          input.focus();
        }
      });
    }

    if (clearBtn && input) {
      clearBtn.addEventListener('click', () => {
        input.value = '';
        syncClearVisibility();
        if (resultEl) resultEl.replaceChildren();
        input.focus();
      });
    }

    if (form && input && resultEl) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const check = dl.validateClientInput(activeTool, input.value);
        if (!check.valid) {
          dl.renderError(resultEl, { code: 'INVALID_INPUT', message: check.message });
          if (check.suggestedTool && dl.TOOL_CONFIG[check.suggestedTool]) {
            const targetCfg = dl.TOOL_CONFIG[check.suggestedTool];
            const switchWrap = dl.el('div', 'media-actions');
            switchWrap.style.marginTop = '12px';
            const switchBtn = dl.el('button', 'btn-secondary', `Switch to ${targetCfg.label} & Continue`);
            switchBtn.type = 'button';
            switchBtn.addEventListener('click', () => {
              applyToolState(check.suggestedTool, true);
              form.requestSubmit();
            });
            switchWrap.appendChild(switchBtn);
            if (resultEl.firstElementChild) {
              resultEl.firstElementChild.appendChild(switchWrap);
            }
          }
          return;
        }

        if (submitBtn) submitBtn.disabled = true;
        dl.renderLoading(
          resultEl,
          activeTool === 'mp3'
            ? 'Finding Reel audio stream...'
            : 'Validating link and retrieving publicly accessible Instagram media...'
        );

        try {
          const data = await dl.resolveMedia(activeTool, check.value);
          if (data.type === 'video') {
            dl.renderReelOrStoryVideo(resultEl, data);
          } else if (data.type === 'image') {
            if (activeTool === 'video') {
              dl.renderError(resultEl, {
                code: 'VIDEO_NOT_FOUND',
                message: 'This Instagram post contains photos rather than a video. Use the Instagram Image Downloader for this link.',
              });
            } else {
              dl.renderImagesResult(resultEl, data);
            }
          } else if (data.type === 'profile') {
            dl.renderProfileResult(resultEl, data);
          } else if (data.type === 'audio_prepare') {
            await dl.extractAndRenderDirectMp3(resultEl, data, selectedBitrate);
          } else {
            dl.renderError(resultEl, {
              code: 'UNSUPPORTED_RESPONSE',
              message: 'This media type is not supported.',
            });
          }
        } catch (err) {
          dl.renderError(resultEl, err);
        } finally {
          if (submitBtn) submitBtn.disabled = false;
        }
      });
    }

    // Local MP4/video file -> genuine browser MP3 conversion
    if (localFileInput && resultEl && window.InstaGrabAudio) {
      localFileInput.addEventListener('change', async () => {
        const file = localFileInput.files && localFileInput.files[0];
        if (!file) return;

        const baseName = file.name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9._-]/g, '_') || 'instagrab-audio';

        const progPanel = dl.el('div', 'status-panel status-panel--loading');
        progPanel.style.flexDirection = 'column';
        progPanel.style.alignItems = 'stretch';
        const progLabel = dl.el('p', 'status-message', `Reading ${file.name}...`);
        const track = dl.el('div', 'progress-track');
        const fill = dl.el('div', 'progress-fill');
        track.appendChild(fill);
        progPanel.appendChild(progLabel);
        progPanel.appendChild(track);
        resultEl.replaceChildren(progPanel);

        try {
          const mp3Result = await window.InstaGrabAudio.convertLocalFileToMp3(file, {
            bitrate: selectedBitrate,
            onProgress(pct, msg) {
              fill.style.width = `${pct}%`;
              progLabel.textContent = msg;
            },
          });
          dl.renderMp3ResultPanel(resultEl, mp3Result, baseName, file.name);
        } catch (err) {
          dl.renderError(resultEl, {
            code: 'CONVERSION_FAILED',
            message: err.message || 'Unable to convert this file to MP3.',
          });
        } finally {
          localFileInput.value = '';
        }
      });
    }

    applyToolState(activeTool, false);
  }

  function initContactForm() {
    const form = document.querySelector('[data-contact-form]');
    const statusBox = document.querySelector('[data-contact-status]');
    if (!form || !statusBox) return;

    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = String(form.elements.name?.value || '').trim();
      const email = String(form.elements.email?.value || '').trim();
      const topic = String(form.elements.topic?.value || '').trim();
      const message = String(form.elements.message?.value || '').trim();

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (name.length < 2) {
        statusBox.className = 'status-panel status-panel--error';
        statusBox.textContent = 'Please enter your name (at least 2 characters).';
        statusBox.hidden = false;
        return;
      }
      if (!emailRegex.test(email)) {
        statusBox.className = 'status-panel status-panel--error';
        statusBox.textContent = 'Please enter a valid email address.';
        statusBox.hidden = false;
        return;
      }
      if (message.length < 15) {
        statusBox.className = 'status-panel status-panel--error';
        statusBox.textContent = 'Please include a message with at least 15 characters.';
        statusBox.hidden = false;
        return;
      }

      const mailSubject = encodeURIComponent(`[FBviddl ${topic || 'Support'}] Message from ${name}`);
      const mailBody = encodeURIComponent(`From: ${name} (${email})\nTopic: ${topic}\n\n${message}`);
      const mailtoLink = `mailto:?subject=${mailSubject}&body=${mailBody}`;

      statusBox.className = 'status-panel status-panel--success';
      statusBox.replaceChildren();
      const msgText = document.createElement('p');
      msgText.className = 'status-message';
      msgText.textContent =
        'Your message details passed validation. Because FBviddl runs as a stateless static site without storing user submissions, click below to send via your email client: ';
      const link = document.createElement('a');
      link.href = mailtoLink;
      link.textContent = 'Open prepared email draft';
      msgText.appendChild(link);
      statusBox.appendChild(msgText);
      statusBox.hidden = false;
      form.reset();
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    initMobileNav();
    initDownloaderWidget();
    initContactForm();
  });
})();
