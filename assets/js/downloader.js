/**
 * FBviddl Vanilla JS Downloader Module
 * - Client-side URL validation & automatic Facebook media detection
 * - Connects to Cloudflare Worker API (/api/video/resolve, /api/reels/resolve,
 *   /api/image/resolve, /api/profile/resolve, /api/download)
 * - Safe DOM construction (no innerHTML with untrusted API values)
 * - Verified streaming downloads (only confirms start after server 200/206 check)
 */
(function () {
  'use strict';

  const ALLOWED_FB_HOSTS = new Set([
    'facebook.com',
    'www.facebook.com',
    'm.facebook.com',
    'mbasic.facebook.com',
    'web.facebook.com',
    'fb.watch',
    'www.fb.watch',
    'fb.com',
    'www.fb.com',
  ]);

  const RESERVED_SLUGS = new Set([
    'watch', 'reel', 'reels', 'photo', 'photo.php', 'photos',
    'video.php', 'videos', 'share', 'login', 'login.php',
    'groups', 'marketplace', 'help', 'privacy', 'terms', 'settings',
  ]);

  const ENDPOINTS = {
    video: '/api/video/resolve',
    reels: '/api/reels/resolve',
    image: '/api/image/resolve',
    profile: '/api/profile/resolve',
  };

  const MODE_LABELS = {
    video: 'Facebook Video',
    reels: 'Facebook Reel',
    image: 'Facebook Image',
    profile: 'Profile Picture (DP)',
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createSvgIcon(type) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const paths = {
      download: ['M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4', 'M7 10l5 5 5-5', 'M12 15V3'],
      alert: ['M12 8v4', 'M12 16h.01'],
      check: ['M22 11.08V12a10 10 0 1 1-5.93-9.14', 'M22 4L12 14.01l-3-3'],
      external: ['M15 3h6v6', 'M10 14L21 3', 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'],
    };

    if (type === 'alert') {
      const circle = document.createElementNS(ns, 'circle');
      circle.setAttribute('cx', '12');
      circle.setAttribute('cy', '12');
      circle.setAttribute('r', '10');
      svg.appendChild(circle);
    }

    (paths[type] || []).forEach(function (d) {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });

    return svg;
  }

  function isSafeRelativeDownloadPath(path) {
    return typeof path === 'string' && path.startsWith('/api/download?');
  }

  function isSafeExternalFacebookUrl(url) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'https:' && ALLOWED_FB_HOSTS.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }

  function formatBytes(bytes) {
    if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return null;
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return (val >= 10 ? val.toFixed(1) : val.toFixed(2)) + ' ' + units[idx];
  }

  function detectMediaMode(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;

    if (
      !trimmed.includes('/') &&
      !trimmed.includes(' ') &&
      !trimmed.toLowerCase().includes('facebook.com') &&
      !trimmed.toLowerCase().includes('fb.watch')
    ) {
      const clean = trimmed.replace(/^@+/, '');
      if (/^[a-zA-Z0-9.]{3,50}$/.test(clean) && !RESERVED_SLUGS.has(clean.toLowerCase())) {
        return 'profile';
      }
      return null;
    }

    let candidate = trimmed;
    if (/^http:\/\//i.test(candidate)) {
      candidate = 'https://' + candidate.slice(7);
    } else if (/^(www\.|m\.|mbasic\.|web\.)?facebook\.com\//i.test(candidate) || /^(www\.)?fb\.watch\//i.test(candidate)) {
      candidate = 'https://' + candidate;
    }

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return null;
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_FB_HOSTS.has(host)) return null;

    const path = parsed.pathname.toLowerCase();
    if (host === 'fb.watch' || host === 'www.fb.watch') {
      return path.length >= 3 ? 'video' : null;
    }

    if (/^\/reels?\/[a-z0-9._-]+/i.test(parsed.pathname) || /^\/share\/r\/[a-z0-9._-]+/i.test(parsed.pathname)) {
      return 'reels';
    }

    if (
      path.startsWith('/watch') ||
      path.startsWith('/share/v/') ||
      /\/videos\//.test(path) ||
      path === '/video.php' ||
      (path === '/story.php' && parsed.searchParams.has('story_fbid'))
    ) {
      return 'video';
    }

    if (
      path === '/photo' ||
      path === '/photo/' ||
      path === '/photo.php' ||
      path.startsWith('/photo/') ||
      path.includes('/photos/') ||
      path.startsWith('/share/p/') ||
      path.startsWith('/media/set/')
    ) {
      return 'image';
    }

    const trimmedPath = parsed.pathname.replace(/\/+$/, '');
    const segments = trimmedPath.split('/').filter(Boolean);
    const isProfilePhp =
      trimmedPath.toLowerCase() === '/profile.php' &&
      /^\d{5,25}$/.test(parsed.searchParams.get('id') || '');
    const isPeople = /^\/people\/[^/]+\/\d{5,25}$/i.test(trimmedPath);
    const isShare = /^\/share\/[a-zA-Z0-9._-]+$/i.test(trimmedPath);
    const isSingle = segments.length === 1 && !RESERVED_SLUGS.has(segments[0].toLowerCase());
    const isPage = segments.length >= 2 && segments[0].toLowerCase() === 'p';

    if (isProfilePhp || isPeople || isShare || isSingle || isPage) {
      return 'profile';
    }

    return null;
  }

  function validateInput(raw, mode) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
      return {
        valid: false,
        error:
          mode === 'all'
            ? 'Please paste any public Facebook video, Reel, photo, or profile URL (or a public username).'
            : mode === 'profile'
            ? 'Please enter a public Facebook profile URL or username.'
            : 'Please paste a public Facebook URL first.',
      };
    }

    if (trimmed.length > 2048) {
      return { valid: false, error: 'The URL exceeds the maximum allowed length.' };
    }

    if (mode === 'all') {
      const detected = detectMediaMode(trimmed);
      if (!detected) {
        return {
          valid: false,
          error:
            'Could not recognize a supported public Facebook URL or username. Paste a Facebook video, Reel, photo, or profile link.',
        };
      }
      const nested = validateInput(trimmed, detected);
      nested.detectedMode = detected;
      return nested;
    }

    if (
      mode === 'profile' &&
      !trimmed.includes('/') &&
      !trimmed.includes(' ') &&
      !trimmed.toLowerCase().includes('facebook.com')
    ) {
      const cleanUser = trimmed.replace(/^@+/, '');
      if (!/^[a-zA-Z0-9.]{3,50}$/.test(cleanUser) || RESERVED_SLUGS.has(cleanUser.toLowerCase())) {
        return {
          valid: false,
          error: 'Enter a valid public Facebook username or paste a full facebook.com profile URL.',
        };
      }
      return { valid: true, normalized: cleanUser, detectedMode: 'profile' };
    }

    let candidate = trimmed;
    if (/^http:\/\//i.test(candidate)) {
      candidate = 'https://' + candidate.slice(7);
    } else if (/^(www\.|m\.|mbasic\.|web\.)?facebook\.com\//i.test(candidate) || /^(www\.)?fb\.watch\//i.test(candidate)) {
      candidate = 'https://' + candidate;
    }

    let parsed;
    try {
      parsed = new URL(candidate);
    } catch {
      return {
        valid: false,
        error: 'Please enter a valid Facebook URL starting with https://www.facebook.com/ or https://fb.watch/.',
      };
    }

    if (parsed.protocol !== 'https:') {
      return { valid: false, error: 'Only HTTPS Facebook URLs are supported.' };
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_FB_HOSTS.has(host)) {
      return {
        valid: false,
        error: 'Unsupported domain. Please paste a link from facebook.com, m.facebook.com, or fb.watch.',
      };
    }

    const detected = detectMediaMode(parsed.toString());
    if (mode === 'video' && detected !== 'video' && detected !== 'reels') {
      return {
        valid: false,
        error: 'This does not match a Facebook video URL pattern (/watch/, /reel/, /share/v/, /videos/, or fb.watch/).',
      };
    }
    if (mode === 'reels' && detected !== 'reels' && host !== 'fb.watch' && host !== 'www.fb.watch' && !parsed.pathname.toLowerCase().startsWith('/watch')) {
      return {
        valid: false,
        error: 'Please paste a Facebook Reel URL such as facebook.com/reel/<id> or facebook.com/share/r/<id>.',
      };
    }
    if (mode === 'image' && detected !== 'image') {
      return {
        valid: false,
        error: 'Please paste a Facebook photo URL such as facebook.com/photo/?fbid=... or facebook.com/<page>/photos/....',
      };
    }
    if (mode === 'profile' && detected !== 'profile') {
      return {
        valid: false,
        error: 'Please paste a direct public Facebook profile or Page URL (e.g., https://www.facebook.com/username).',
      };
    }

    return { valid: true, normalized: parsed.toString(), detectedMode: mode };
  }

  async function triggerVerifiedDownload(downloadUrl, filename, kind) {
    if (!isSafeRelativeDownloadPath(downloadUrl)) {
      return { ok: false, errorMessage: 'Invalid download URL.' };
    }

    try {
      if (kind === 'video') {
        const probe = await fetch(downloadUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
        });
        if (!probe.ok && probe.status !== 206) {
          const err = await probe.json().catch(function () { return null; });
          return {
            ok: false,
            errorMessage: (err && err.error && err.error.message) || 'Video link expired. Please resolve the URL again.',
          };
        }
        try {
          if (probe.body) await probe.body.cancel();
        } catch {
          // ignore
        }

        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = filename;
        a.rel = 'noopener noreferrer';
        document.body.appendChild(a);
        a.click();
        a.remove();
        return { ok: true };
      }

      const res = await fetch(downloadUrl, { method: 'GET' });
      if (!res.ok) {
        const err = await res.json().catch(function () { return null; });
        return {
          ok: false,
          errorMessage: (err && err.error && err.error.message) || 'Image link expired. Please resolve the URL again.',
        };
      }

      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      a.rel = 'noopener noreferrer';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(objUrl); }, 10000);
      return { ok: true };
    } catch {
      return { ok: false, errorMessage: 'Download could not be started due to a network error.' };
    }
  }

  function renderLoading(container) {
    container.replaceChildren();
    const card = el('div', 'loading-card');
    card.setAttribute('aria-live', 'polite');
    card.appendChild(el('div', 'spinner'));

    const textWrap = el('div');
    textWrap.appendChild(el('p', 'loading-title', 'Validating URL and checking public Facebook metadata'));
    textWrap.appendChild(el('p', 'loading-sub', 'Resolving approved redirects and verifying live headers from Facebook CDN.'));
    card.appendChild(textWrap);
    container.appendChild(card);
  }

  function renderError(container, errorObj) {
    container.replaceChildren();
    const card = el('div', 'error-card');
    card.setAttribute('role', 'alert');

    const icon = createSvgIcon('alert');
    icon.classList.add('error-icon');
    icon.setAttribute('width', '20');
    icon.setAttribute('height', '20');
    card.appendChild(icon);

    const body = el('div');
    const code = (errorObj && errorObj.code) || 'ERROR';
    const headingMap = {
      AUTH_REQUIRED: 'Facebook Login Required',
      MEDIA_EXPIRED: 'Media Link Expired',
      RATE_LIMITED: 'Temporarily Rate Limited',
      UPSTREAM_RATE_LIMITED: 'Temporarily Rate Limited',
      NOT_FOUND: 'Content Not Found',
    };
    body.appendChild(el('h2', null, headingMap[code] || 'Public Media Unavailable'));
    body.appendChild(el('p', null, (errorObj && errorObj.message) || 'Unable to resolve public media for this URL.'));

    if (errorObj && errorObj.details && errorObj.details.detectedTitle) {
      body.appendChild(el('p', 'meta-note', 'Page title detected: ' + errorObj.details.detectedTitle));
    }
    if (errorObj && errorObj.details && errorObj.details.metaApiNote) {
      body.appendChild(el('p', 'meta-note', 'Platform note: ' + errorObj.details.metaApiNote));
    }

    card.appendChild(body);
    container.appendChild(card);
  }

  function bindDownloadButton(btn, feedbackSlot, downloadUrl, filename, kind, idleLabel) {
    btn.addEventListener('click', async function () {
      btn.disabled = true;
      btn.textContent = 'Starting...';
      feedbackSlot.replaceChildren();
      feedbackSlot.className = 'dl-feedback hidden';

      const outcome = await triggerVerifiedDownload(downloadUrl, filename, kind);
      btn.disabled = false;
      btn.replaceChildren(createSvgIcon('download'), el('span', null, idleLabel));

      if (outcome.ok) {
        feedbackSlot.className = 'dl-feedback success';
        feedbackSlot.replaceChildren(
          createSvgIcon('check'),
          el('span', null, 'Download started (' + filename + ')')
        );
      } else {
        feedbackSlot.className = 'dl-feedback error';
        feedbackSlot.textContent = outcome.errorMessage || 'Download failed.';
      }
    });
  }

  function buildSourceAnchor(sourceUrl, label) {
    if (!isSafeExternalFacebookUrl(sourceUrl)) return null;
    const a = el('a', 'source-link');
    a.href = sourceUrl;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.appendChild(el('span', null, label));
    a.appendChild(createSvgIcon('external'));
    return a;
  }

  function renderVideoResult(container, data) {
    container.replaceChildren();
    const card = el('div', 'result-card');
    const split = el('div', 'result-split');

    const stage = el('div', 'media-stage-video');
    const firstStream = data.media && data.media[0];
    if (firstStream && isSafeRelativeDownloadPath(firstStream.previewUrl)) {
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'metadata';
      video.playsInline = true;
      video.src = firstStream.previewUrl;
      if (isSafeRelativeDownloadPath(data.thumbnailPreviewUrl)) {
        video.poster = data.thumbnailPreviewUrl;
      }
      stage.appendChild(video);
    } else {
      stage.appendChild(el('div', 'media-fallback', 'Video preview unavailable'));
    }

    const body = el('div', 'result-body');
    const top = el('div');

    const kicker = el('div', 'result-kicker tabular-nums');
    kicker.appendChild(el('span', null, data.subtype === 'reel' ? 'Facebook Reel' : 'Facebook Video'));
    kicker.appendChild(el('span', null, '·'));
    const count = (data.media || []).length;
    kicker.appendChild(el('span', null, count + (count === 1 ? ' stream found' : ' streams found')));
    top.appendChild(kicker);
    top.appendChild(el('h2', 'result-title', data.title || 'Public Facebook Video'));

    const list = el('div', 'stream-list');
    (data.media || []).forEach(function (item) {
      const row = el('div', 'stream-row');
      const info = el('div');
      info.appendChild(el('div', 'stream-quality', item.quality || 'Available'));

      const meta = el('div', 'stream-meta tabular-nums');
      meta.appendChild(el('span', 'fmt', item.format || 'mp4'));
      const sizeStr = formatBytes(item.sizeBytes);
      if (sizeStr) {
        meta.appendChild(el('span', null, '·'));
        meta.appendChild(el('span', null, sizeStr));
      }
      info.appendChild(meta);

      const feedback = el('div', 'dl-feedback hidden');
      info.appendChild(feedback);

      const btnLabel = 'Download ' + String(item.format || 'mp4').toUpperCase();
      const btn = el('button', 'btn-download');
      btn.type = 'button';
      btn.appendChild(createSvgIcon('download'));
      btn.appendChild(el('span', null, btnLabel));
      bindDownloadButton(btn, feedback, item.downloadUrl, item.filename, 'video', btnLabel);

      row.appendChild(info);
      row.appendChild(btn);
      list.appendChild(row);
    });
    top.appendChild(list);

    const footer = el('div', 'result-footer');
    footer.appendChild(el('span', null, 'Streamed directly from verified Facebook CDN'));
    const srcLink = buildSourceAnchor(data.sourceUrl, 'Source link');
    if (srcLink) footer.appendChild(srcLink);

    body.appendChild(top);
    body.appendChild(footer);
    split.appendChild(stage);
    split.appendChild(body);
    card.appendChild(split);
    container.appendChild(card);
  }

  function renderImageResult(container, data) {
    container.replaceChildren();
    const card = el('div', 'result-card');
    const wrap = el('div', 'image-result-wrap');

    const header = el('div', 'image-result-header');
    const headLeft = el('div');
    const kicker = el('div', 'result-kicker tabular-nums');
    const count = (data.media || []).length;
    kicker.appendChild(el('span', null, 'Public Facebook Photo'));
    kicker.appendChild(el('span', null, '·'));
    kicker.appendChild(el('span', null, count + (count === 1 ? ' image verified' : ' images verified')));
    headLeft.appendChild(kicker);
    headLeft.appendChild(el('h2', 'result-title', data.title || 'Public Facebook Image'));
    header.appendChild(headLeft);

    const srcLink = buildSourceAnchor(data.sourceUrl, 'Open source');
    if (srcLink) header.appendChild(srcLink);
    wrap.appendChild(header);

    const grid = el('div', 'image-grid');
    (data.media || []).forEach(function (img, idx) {
      const tile = el('div', 'image-tile');
      const preview = el('div', 'image-tile-preview');
      if (isSafeRelativeDownloadPath(img.previewUrl)) {
        const imgEl = document.createElement('img');
        imgEl.src = img.previewUrl;
        imgEl.alt = (data.title || 'Facebook image') + ' preview ' + (idx + 1);
        imgEl.referrerPolicy = 'no-referrer';
        imgEl.addEventListener('error', function () {
          preview.replaceChildren(el('div', 'media-fallback', 'Preview unavailable'));
        });
        preview.appendChild(imgEl);
      } else {
        preview.appendChild(el('div', 'media-fallback', 'Preview unavailable'));
      }

      const foot = el('div', 'image-tile-footer');
      const meta = el('div', 'stream-meta tabular-nums');
      meta.appendChild(el('span', 'fmt', img.format || 'jpg'));
      if (img.width && img.height) {
        meta.appendChild(el('span', null, '·'));
        meta.appendChild(el('span', null, img.width + ' × ' + img.height + ' px'));
      }
      const sizeStr = formatBytes(img.sizeBytes);
      if (sizeStr) {
        meta.appendChild(el('span', null, '·'));
        meta.appendChild(el('span', null, sizeStr));
      }
      foot.appendChild(meta);

      const btn = el('button', 'btn-download full-width');
      btn.type = 'button';
      btn.appendChild(createSvgIcon('download'));
      btn.appendChild(el('span', null, 'Download Image'));

      const feedback = el('div', 'dl-feedback hidden');
      bindDownloadButton(btn, feedback, img.downloadUrl, img.filename, 'image', 'Download Image');

      foot.appendChild(btn);
      foot.appendChild(feedback);
      tile.appendChild(preview);
      tile.appendChild(foot);
      grid.appendChild(tile);
    });

    wrap.appendChild(grid);
    card.appendChild(wrap);
    container.appendChild(card);
  }

  function renderProfileResult(container, data) {
    container.replaceChildren();
    const img = data.image;
    const card = el('div', 'result-card');
    const split = el('div', 'result-split');

    const stage = el('div', 'media-stage-dp');
    if (img && isSafeRelativeDownloadPath(img.previewUrl)) {
      const imgEl = document.createElement('img');
      imgEl.src = img.previewUrl;
      imgEl.alt = data.profileName ? data.profileName + ' Facebook profile picture' : 'Public Facebook profile picture';
      imgEl.referrerPolicy = 'no-referrer';
      imgEl.addEventListener('error', function () {
        stage.replaceChildren(el('div', 'media-fallback', 'Preview unavailable'));
      });
      stage.appendChild(imgEl);
    } else {
      stage.appendChild(el('div', 'media-fallback', 'Preview unavailable'));
    }

    const body = el('div', 'result-body');
    const top = el('div');
    top.appendChild(el('div', 'result-kicker', 'Public Facebook Profile Picture'));
    top.appendChild(el('h2', 'result-title', data.profileName || 'Public Profile Image'));

    const dl = el('dl', 'spec-grid tabular-nums');
    const specs = [
      ['Dimensions', img.width && img.height ? img.width + ' × ' + img.height : 'Original'],
      ['Format', String(img.format || 'jpg').toUpperCase()],
      ['File Size', formatBytes(img.sizeBytes) || 'Verified'],
    ];
    specs.forEach(function (pair) {
      const item = el('div');
      item.appendChild(el('dt', null, pair[0]));
      item.appendChild(el('dd', null, pair[1]));
      dl.appendChild(item);
    });
    top.appendChild(dl);

    const actions = el('div');
    const btn = el('button', 'btn-download');
    btn.type = 'button';
    btn.appendChild(createSvgIcon('download'));
    btn.appendChild(el('span', null, 'Download Profile Picture'));

    const feedback = el('div', 'dl-feedback hidden');
    bindDownloadButton(btn, feedback, img.downloadUrl, img.filename, 'image', 'Download Profile Picture');
    actions.appendChild(btn);
    actions.appendChild(feedback);

    const footer = el('div', 'result-footer');
    footer.style.marginTop = '14px';
    footer.appendChild(el('span', null, 'Best available public resolution'));
    const srcLink = buildSourceAnchor(data.sourceUrl, 'Profile source');
    if (srcLink) footer.appendChild(srcLink);
    actions.appendChild(footer);

    body.appendChild(top);
    body.appendChild(actions);
    split.appendChild(stage);
    split.appendChild(body);
    card.appendChild(split);
    container.appendChild(card);
  }

  function initDownloader() {
    const root = document.querySelector('[data-fbviddl-tool]');
    if (!root) return;

    let activeMode = root.getAttribute('data-mode') || 'all';
    const form = root.querySelector('#fbviddl-form');
    const input = root.querySelector('#fbviddl-url-input');
    const pasteBtn = root.querySelector('#fbviddl-paste-btn');
    const clearBtn = root.querySelector('#fbviddl-clear-btn');
    const submitBtn = root.querySelector('#fbviddl-submit-btn');
    const clientAlert = root.querySelector('#fbviddl-client-error');
    const clientAlertText = root.querySelector('#fbviddl-client-error-text');
    const clipboardNote = root.querySelector('#fbviddl-clipboard-note');
    const detectedHint = root.querySelector('#fbviddl-detected-hint');
    const detectedLabel = root.querySelector('#fbviddl-detected-label');
    const resultRegion = root.querySelector('#fbviddl-result');
    const homeTabs = root.querySelectorAll('[data-home-tab]');

    let activeController = null;

    const MODE_PLACEHOLDERS = {
      all: 'Paste any Facebook video, Reel, photo, or profile URL (or username)...',
      video: 'https://www.facebook.com/watch/?v=123456789012345',
      reels: 'https://www.facebook.com/reel/123456789012345',
      image: 'https://www.facebook.com/photo/?fbid=123456789012345',
      profile: 'https://www.facebook.com/NASA or NASA',
    };

    function syncInputButtons() {
      const hasVal = input.value.length > 0;
      if (clearBtn) clearBtn.classList.toggle('hidden', !hasVal);
      if (pasteBtn) pasteBtn.classList.toggle('hidden', hasVal);

      if (detectedHint && detectedLabel) {
        if (activeMode === 'all' && input.value.trim().length > 0) {
          const detected = detectMediaMode(input.value);
          if (detected) {
            detectedLabel.textContent = MODE_LABELS[detected];
            detectedHint.classList.remove('hidden');
          } else {
            detectedHint.classList.add('hidden');
          }
        } else {
          detectedHint.classList.add('hidden');
        }
      }
    }

    function showClientError(msg) {
      if (!clientAlert || !clientAlertText) return;
      if (msg) {
        clientAlertText.textContent = msg;
        clientAlert.classList.remove('hidden');
      } else {
        clientAlert.classList.add('hidden');
      }
    }

    function showClipboardNote(msg) {
      if (!clipboardNote) return;
      if (msg) {
        clipboardNote.textContent = msg;
        clipboardNote.classList.remove('hidden');
      } else {
        clipboardNote.classList.add('hidden');
      }
    }

    homeTabs.forEach(function (tab) {
      tab.addEventListener('click', function () {
        const nextMode = tab.getAttribute('data-home-tab');
        if (!nextMode) return;
        activeMode = nextMode;
        homeTabs.forEach(function (t) {
          const isSelected = t === tab;
          t.classList.toggle('active', isSelected);
          t.setAttribute('aria-selected', isSelected ? 'true' : 'false');
        });
        input.placeholder = MODE_PLACEHOLDERS[nextMode] || MODE_PLACEHOLDERS.all;
        showClientError(null);
        showClipboardNote(null);
        if (resultRegion) resultRegion.replaceChildren();
        syncInputButtons();
      });
    });

    input.addEventListener('input', function () {
      showClientError(null);
      showClipboardNote(null);
      syncInputButtons();
    });

    if (pasteBtn) {
      pasteBtn.addEventListener('click', async function () {
        showClientError(null);
        showClipboardNote(null);
        if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
          showClipboardNote('Clipboard access is unavailable here. Press Ctrl+V or Cmd+V inside the box.');
          input.focus();
          return;
        }
        try {
          const text = await navigator.clipboard.readText();
          if (text && text.trim()) {
            input.value = text.trim();
            syncInputButtons();
          } else {
            showClipboardNote('Your clipboard is empty.');
          }
        } catch {
          showClipboardNote('Clipboard permission was denied. Press Ctrl+V or Cmd+V in the box.');
          input.focus();
        }
      });
    }

    if (clearBtn) {
      clearBtn.addEventListener('click', function () {
        if (activeController) activeController.abort();
        input.value = '';
        showClientError(null);
        showClipboardNote(null);
        if (resultRegion) resultRegion.replaceChildren();
        syncInputButtons();
        input.focus();
      });
    }

    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      showClientError(null);
      showClipboardNote(null);

      const check = validateInput(input.value, activeMode);
      if (!check.valid) {
        showClientError(check.error);
        if (resultRegion) resultRegion.replaceChildren();
        return;
      }

      const targetMode = activeMode === 'all' ? check.detectedMode || 'video' : activeMode;
      const endpoint = ENDPOINTS[targetMode];

      if (activeController) activeController.abort();
      activeController = new AbortController();

      submitBtn.disabled = true;
      submitBtn.textContent = 'Resolving...';
      if (resultRegion) renderLoading(resultRegion);

      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ url: check.normalized }),
          signal: activeController.signal,
        });

        const data = await res.json().catch(function () { return null; });
        if (!data || typeof data !== 'object') {
          renderError(resultRegion, {
            code: 'INVALID_RESPONSE',
            message: 'The server returned an unexpected response (HTTP ' + res.status + ').',
          });
        } else if (!data.success) {
          const error = data.error || {};
          if (error.code === 'RATE_LIMITED') {
            const retryAfter = Number(res.headers.get('Retry-After'));
            if (Number.isFinite(retryAfter) && retryAfter > 0) {
              error.message = (error.message || 'Too many requests from your network.') +
                ' Please try again in ' + retryAfter + ' second' + (retryAfter === 1 ? '' : 's') + '.';
            }
          }
          renderError(resultRegion, error);
        } else if (data.type === 'video') {
          renderVideoResult(resultRegion, data);
        } else if (data.type === 'image') {
          renderImageResult(resultRegion, data);
        } else if (data.type === 'profile_picture') {
          renderProfileResult(resultRegion, data);
        } else {
          renderError(resultRegion, { code: 'UNKNOWN_TYPE', message: 'Unsupported response format.' });
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        renderError(resultRegion, {
          code: 'NETWORK_ERROR',
          message: 'Could not reach the FBviddl API. Please check your connection and try again.',
        });
      } finally {
        submitBtn.disabled = false;
        submitBtn.replaceChildren(createSvgIcon('download'), el('span', null, 'Download'));
      }
    });

    syncInputButtons();
  }

  window.FBviddlDownloader = { init: initDownloader };
})();
