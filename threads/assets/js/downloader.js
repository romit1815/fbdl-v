/**
 * FBviddl Client Downloader Engine (Vanilla JS)
 *
 * - Client-side HTTPS + threads.com / threads.net pre-validation
 * - Real API resolution against Cloudflare Worker resolve endpoints
 * - Safe DOM rendering (zero innerHTML for untrusted metadata)
 * - Real browser downloads that confirm server response BEFORE displaying success
 * - Zero-dependency CRC32 + STORE ZIP archive builder for multi-image carousels
 */

(function initThreadsGrabDownloader() {
  const ALLOWED_HOSTS = new Set([
    'threads.com',
    'www.threads.com',
    'threads.net',
    'www.threads.net',
  ]);

  const ENDPOINTS = {
    auto: '/api/auto/resolve',
    video: '/api/video/resolve',
    reels: '/api/reels/resolve',
    images: '/api/images/resolve',
    profile: '/api/profile/resolve',
    gif: '/api/gif/resolve',
  };

  // Optional API base override for split Cloudflare Pages + Workers deployments
  const API_BASE =
    (typeof window !== 'undefined' && window.THREADSGRAB_API_BASE) ||
    document.documentElement.dataset.apiBase ||
    '';

  const form = document.getElementById('downloader-form');
  if (!form) return;

  const urlInput = document.getElementById('threads-url-input');
  const pasteBtn = document.getElementById('paste-btn');
  const clearBtn = document.getElementById('clear-btn');
  const submitBtn = document.getElementById('submit-btn');
  const resultRegion = document.getElementById('result-region');
  let currentTool = form.dataset.tool || 'auto';
  let activeController = null;

  const DEFAULT_PLACEHOLDER = 'Paste your Threads link here (threads.com or threads.net)';
  const PROFILE_PLACEHOLDER = 'Enter Threads username (@username or username) or profile URL';
  const USERNAME_RE = /^[a-zA-Z0-9._]{1,30}$/;

  function syncInputForTool(tool) {
    if (!urlInput) return;
    if (tool === 'profile') {
      urlInput.placeholder = PROFILE_PLACEHOLDER;
      urlInput.setAttribute('inputmode', 'text');
    } else {
      urlInput.placeholder = DEFAULT_PLACEHOLDER;
      urlInput.setAttribute('inputmode', 'url');
    }
  }

  function updateClearVisibility() {
    if (!clearBtn || !urlInput) return;
    clearBtn.hidden = urlInput.value.length === 0;
  }

  urlInput.addEventListener('input', updateClearVisibility);

  if (clearBtn) {
    clearBtn.addEventListener('click', () => {
      urlInput.value = '';
      updateClearVisibility();
      resultRegion.hidden = true;
      resultRegion.replaceChildren();
      urlInput.focus();
    });
  }

  if (pasteBtn) {
    pasteBtn.addEventListener('click', async () => {
      if (!navigator.clipboard || !navigator.clipboard.readText) {
        renderError(
          'Clipboard access unavailable',
          'Your browser restricts clipboard reading on this context. Paste the link manually with Ctrl+V or Cmd+V.'
        );
        urlInput.focus();
        return;
      }
      try {
        const text = (await navigator.clipboard.readText()).trim();
        if (!text) {
          renderError('Clipboard is empty', 'Copy a public Threads link or username first, then click Paste.');
          return;
        }
        urlInput.value = text;
        updateClearVisibility();
        urlInput.focus();
      } catch {
        renderError(
          'Clipboard permission declined',
          'Allow clipboard access or paste directly into the input field.'
        );
        urlInput.focus();
      }
    });
  }

  /**
   * Checks if input is a valid bare Threads username ("zuck" or "@zuck").
   */
  function isValidBareUsername(trimmed, requireAtPrefix) {
    if (!trimmed || trimmed.length > 35) return false;
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) || trimmed.includes('/')) return false;
    if (/[\s/:?#@\\]/.test(trimmed.slice(1))) return false;
    const hasAt = trimmed.startsWith('@');
    if (requireAtPrefix && !hasAt) return false;
    const candidate = hasAt ? trimmed.slice(1) : trimmed;
    if (!USERNAME_RE.test(candidate)) return false;
    if (candidate.startsWith('.') || candidate.endsWith('.') || candidate.includes('..')) return false;
    if (/^\d+(?:\.\d+)*$/.test(candidate)) return false;
    return true;
  }

  /**
   * Client-side pre-validation matching Worker domain & username rules.
   */
  function preValidateUrl(raw) {
    const trimmed = String(raw || '').trim();
    const isProfileMode = currentTool === 'profile';

    if (!trimmed) {
      return {
        ok: false,
        message: isProfileMode
          ? 'Enter a Threads username (e.g. @username or username) or profile URL before clicking Download.'
          : 'Paste a Threads link before clicking Download.',
      };
    }
    if (/\s/.test(trimmed)) {
      return {
        ok: false,
        message: isProfileMode
          ? 'Input contains spaces. Enter a single username or Threads profile URL.'
          : 'The input contains spaces. Paste only the Threads URL.',
      };
    }

    if (isProfileMode && isValidBareUsername(trimmed, false)) {
      return { ok: true, url: trimmed };
    }
    if (currentTool === 'auto' && isValidBareUsername(trimmed, true)) {
      return { ok: true, url: trimmed };
    }

    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      return {
        ok: false,
        message: isProfileMode
          ? 'Enter a valid Threads username (like zuck or @zuck) or a full HTTPS profile URL.'
          : 'Enter a full HTTPS URL starting with https://threads.com or https://threads.net.',
      };
    }
    if (parsed.protocol !== 'https:') {
      return { ok: false, message: 'Only HTTPS Threads URLs are supported.' };
    }
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!ALLOWED_HOSTS.has(host)) {
      return {
        ok: false,
        message: 'Unsupported domain. Only threads.com and threads.net links are accepted.',
      };
    }
    if (!parsed.pathname || parsed.pathname === '/') {
      return {
        ok: false,
        message: 'Paste a specific Threads post, /share/ link, /t/ link, or @username profile URL.',
      };
    }
    return { ok: true, url: trimmed };
  }

  /**
   * Resolves relative /api/... paths against optional API_BASE safely.
   */
  function apiUrl(path) {
    if (!path || typeof path !== 'string') return '';
    if (path.startsWith('/api/')) {
      return `${API_BASE}${path}`;
    }
    return '';
  }

  /**
   * Helper to build SVG icon nodes safely without raw HTML injection.
   */
  function createSvgIcon(paths, size = 18) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    paths.forEach((d) => {
      const p = document.createElementNS(ns, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    });
    return svg;
  }

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if (v === null || v === undefined || v === false) return;
      if (k === 'className') node.className = v;
      else if (k === 'textContent') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else {
        node.setAttribute(k, String(v));
      }
    });
    children.forEach((c) => {
      if (typeof c === 'string') node.appendChild(document.createTextNode(c));
      else if (c instanceof Node) node.appendChild(c);
    });
    return node;
  }

  function renderLoading(message) {
    resultRegion.hidden = false;
    const panel = el('div', { className: 'status-panel', role: 'status', 'aria-live': 'polite' }, [
      el('div', { className: 'spinner', 'aria-hidden': 'true' }),
      el('div', {}, [
        el('p', { className: 'status-title', textContent: 'Resolving Threads link' }),
        el('p', { className: 'status-text', textContent: message }),
      ]),
    ]);
    resultRegion.replaceChildren(panel);
  }

  function renderError(title, message) {
    resultRegion.hidden = false;
    const icon = createSvgIcon(['M12 9v4', 'M12 17h.01', 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z'], 18);
    icon.classList.add('status-icon');
    const panel = el('div', { className: 'status-panel status-panel--error', role: 'alert' }, [
      icon,
      el('div', {}, [
        el('p', { className: 'status-title', textContent: title }),
        el('p', { className: 'status-text', textContent: message }),
      ]),
    ]);
    resultRegion.replaceChildren(panel);
  }

  /**
   * Initiates a verified real browser file download.
   * For images/GIFs (smaller files), fetches blob to confirm 200 OK before saving.
   * For videos (potentially large), verifies token via lightweight Range: bytes=0-0 check
   * first, then triggers native browser streaming download so large videos are not buffered in JS RAM.
   */
  async function triggerRealDownload(downloadPath, filename, isLargeVideo, feedbackEl, buttonEl) {
    const resolvedUrl = apiUrl(downloadPath);
    if (!resolvedUrl) {
      feedbackEl.className = 'download-feedback download-feedback--err';
      feedbackEl.textContent = 'Invalid download link. Please resolve the Threads URL again.';
      return;
    }

    const originalLabel = buttonEl.textContent;
    buttonEl.disabled = true;
    feedbackEl.className = 'download-feedback';
    feedbackEl.textContent = 'Preparing download...';

    try {
      if (isLargeVideo) {
        // Verify the signed token & upstream media are still valid before starting native stream download
        const probe = await fetch(resolvedUrl, {
          method: 'GET',
          headers: { Range: 'bytes=0-0' },
        });
        if (!probe.ok && probe.status !== 206) {
          let errMsg = 'Unable to start download. The media link may have expired.';
          try {
            const j = await probe.json();
            if (j?.error?.message) errMsg = j.error.message;
          } catch {
            // ignore
          }
          throw new Error(errMsg);
        }

        // Trigger native streaming download handled by browser + Content-Disposition: attachment
        const anchor = document.createElement('a');
        anchor.href = resolvedUrl;
        anchor.download = filename || 'threadsgrab-video.mp4';
        anchor.rel = 'noopener noreferrer';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();

        feedbackEl.className = 'download-feedback download-feedback--ok';
        feedbackEl.textContent = `Download started: ${filename}`;
      } else {
        const res = await fetch(resolvedUrl);
        if (!res.ok) {
          let errMsg = 'Media download failed. Please resolve the link again.';
          try {
            const j = await res.json();
            if (j?.error?.message) errMsg = j.error.message;
          } catch {
            // ignore
          }
          throw new Error(errMsg);
        }
        const blob = await res.blob();
        const blobUrl = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = blobUrl;
        anchor.download = filename || 'threadsgrab-media';
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);

        feedbackEl.className = 'download-feedback download-feedback--ok';
        feedbackEl.textContent = `Download started: ${filename}`;
      }
    } catch (err) {
      feedbackEl.className = 'download-feedback download-feedback--err';
      feedbackEl.textContent = err?.message || 'Download could not be started.';
    } finally {
      buttonEl.disabled = false;
      if (originalLabel) buttonEl.textContent = originalLabel;
    }
  }

  /* ---------- Pure-JS Uncompressed ZIP Builder (CRC32 + STORE) ---------- */
  const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      t[i] = c >>> 0;
    }
    return t;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function buildZipBlob(files) {
    const encoder = new TextEncoder();
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    files.forEach(({ name, data }) => {
      const nameBytes = encoder.encode(name);
      const checksum = crc32(data);
      const size = data.length;

      const localHeader = new ArrayBuffer(30 + nameBytes.length);
      const lv = new DataView(localHeader);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0, true);
      lv.setUint16(8, 0, true); // STORE (no compression needed for JPG/PNG/WEBP)
      lv.setUint16(10, 0, true);
      lv.setUint16(12, 0, true);
      lv.setUint32(14, checksum, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      new Uint8Array(localHeader, 30).set(nameBytes);

      localParts.push(new Uint8Array(localHeader), data);

      const centralHeader = new ArrayBuffer(46 + nameBytes.length);
      const cv = new DataView(centralHeader);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, 0, true);
      cv.setUint16(14, 0, true);
      cv.setUint32(16, checksum, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint16(30, 0, true);
      cv.setUint16(32, 0, true);
      cv.setUint16(34, 0, true);
      cv.setUint16(36, 0, true);
      cv.setUint32(38, 0, true);
      cv.setUint32(42, offset, true);
      new Uint8Array(centralHeader, 46).set(nameBytes);

      centralParts.push(new Uint8Array(centralHeader));
      offset += 30 + nameBytes.length + size;
    });

    const centralSize = centralParts.reduce((sum, p) => sum + p.length, 0);
    const eocd = new ArrayBuffer(22);
    const ev = new DataView(eocd);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(4, 0, true);
    ev.setUint16(6, 0, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);
    ev.setUint16(20, 0, true);

    return new Blob([...localParts, ...centralParts, new Uint8Array(eocd)], {
      type: 'application/zip',
    });
  }

  /* ---------- Result Renderers ---------- */
  function buildAuthorHeader(author, metaParts) {
    const username = author?.username ? `@${author.username}` : 'Threads User';
    const avatarFallbackText = (author?.username || 'T').slice(0, 1).toUpperCase();
    const avatarNode = el('div', { className: 'author-avatar-fallback', textContent: avatarFallbackText });

    const nameLine = el('div', { className: 'author-name-line' }, [
      el('span', { textContent: username }),
    ]);

    if (author?.isVerified) {
      const check = createSvgIcon(['M20 6 9 17l-5-5'], 14);
      check.setAttribute('aria-label', 'Verified');
      nameLine.appendChild(check);
    }

    const authorBlock = el('div', { className: 'author-block' }, [
      avatarNode,
      el('div', { className: 'author-names' }, [nameLine]),
    ]);

    const metaLine = el('div', { className: 'result-meta-line' });
    metaParts.filter(Boolean).forEach((part, idx) => {
      if (idx > 0) {
        metaLine.appendChild(el('span', { textContent: '·', 'aria-hidden': 'true' }));
      }
      metaLine.appendChild(el('span', { textContent: part }));
    });

    return el('div', { className: 'result-header' }, [authorBlock, metaLine]);
  }

  function buildVideoItemBlock(item, labelPrefix, feedback) {
    let activeVariant = item.primary;

    const videoEl = el('video', {
      className: 'preview-video',
      controls: 'true',
      playsinline: 'true',
      preload: 'metadata',
      poster: item.posterUrl ? apiUrl(item.posterUrl) : null,
      src: apiUrl(activeVariant.previewUrl),
    });

    const dlBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary btn-sm',
      textContent: labelPrefix ? `Download ${labelPrefix} (${activeVariant.format})` : `Download ${activeVariant.format} Video`,
    });

    dlBtn.addEventListener('click', () => {
      triggerRealDownload(activeVariant.downloadUrl, activeVariant.filename, true, feedback, dlBtn);
    });

    const controlsChildren = [];
    if (item.variants.length > 1) {
      const select = el('select', {
        className: 'quality-select',
        'aria-label': 'Select video quality',
      });
      item.variants.forEach((v, idx) => {
        const opt = el('option', {
          value: String(idx),
          textContent: `${v.qualityLabel} · ${v.format}`,
        });
        select.appendChild(opt);
      });
      select.addEventListener('change', () => {
        const next = item.variants[Number(select.value)];
        if (!next) return;
        activeVariant = next;
        videoEl.src = apiUrl(activeVariant.previewUrl);
        dlBtn.textContent = labelPrefix
          ? `Download ${labelPrefix} (${activeVariant.format})`
          : `Download ${activeVariant.format} Video`;
      });
      controlsChildren.push(select);
    } else {
      const dims =
        activeVariant.width && activeVariant.height
          ? `${activeVariant.width} × ${activeVariant.height}`
          : null;
      const audioLabel =
        item.hasAudio === true ? 'Audio' : item.hasAudio === false ? 'Silent' : null;
      const parts = [dims, activeVariant.format, audioLabel, activeVariant.filename].filter(Boolean);
      controlsChildren.push(
        el('span', {
          className: 'result-meta-line',
          textContent: parts.join(' · '),
        })
      );
    }
    controlsChildren.push(dlBtn);

    return el('div', { className: 'mixed-media-entry' }, [
      el('div', { className: 'media-stage' }, [videoEl]),
      el('div', { className: 'media-controls-bar' }, controlsChildren),
    ]);
  }

  function renderVideoResult(data) {
    const first = data.items[0];
    const primary = first.primary;
    const dims = primary.width && primary.height ? `${primary.width} × ${primary.height}` : null;
    const audioLabel =
      first.hasAudio === true ? 'Audio included' : first.hasAudio === false ? 'Silent video' : null;

    const card = el('article', { className: 'result-card' });
    card.appendChild(
      buildAuthorHeader(data.author, [
        data.items.length > 1
          ? `${data.items.length} Videos`
          : data.tool === 'reels'
            ? 'Reel Video'
            : 'Video',
        primary.format,
        data.items.length === 1 ? dims : null,
        data.items.length === 1 ? audioLabel : null,
      ])
    );

    const feedback = el('div', { className: 'download-feedback', role: 'status', 'aria-live': 'polite' });

    if (data.items.length === 1) {
      card.appendChild(buildVideoItemBlock(first, '', feedback));
    } else {
      const list = el('div', { className: 'mixed-media-list' });
      data.items.forEach((item, idx) => {
        list.appendChild(buildVideoItemBlock(item, `Video ${idx + 1}`, feedback));
      });
      card.appendChild(list);
    }

    card.appendChild(feedback);

    resultRegion.hidden = false;
    resultRegion.replaceChildren(card);
  }

  function renderMixedCarouselResult(data) {
    const card = el('article', { className: 'result-card' });
    const imgLabel = `${data.imageCount} ${data.imageCount === 1 ? 'Image' : 'Images'}`;
    const vidLabel = `${data.videoCount} ${data.videoCount === 1 ? 'Video' : 'Videos'}`;

    card.appendChild(buildAuthorHeader(data.author, ['Mixed Post', imgLabel, vidLabel]));

    const feedback = el('div', { className: 'download-feedback', role: 'status', 'aria-live': 'polite' });
    const imageItems = data.items.filter((i) => i.type === 'image');

    const toolbarChildren = [
      el('span', {
        className: 'result-meta-line',
        textContent: `${data.totalCount} items in original order · ${imgLabel} · ${vidLabel}`,
      }),
    ];

    if (imageItems.length > 1) {
      const zipBtn = el('button', {
        type: 'button',
        className: 'btn btn-secondary btn-sm',
        textContent: `Download All Images (${imageItems.length}) as ZIP`,
      });
      zipBtn.addEventListener('click', async () => {
        zipBtn.disabled = true;
        feedback.className = 'download-feedback';
        feedback.textContent = `Fetching ${imageItems.length} images to build ZIP archive...`;
        try {
          const collected = [];
          for (let i = 0; i < imageItems.length; i++) {
            const img = imageItems[i];
            feedback.textContent = `Packaging image ${i + 1} of ${imageItems.length}...`;
            const res = await fetch(apiUrl(img.downloadUrl));
            if (!res.ok) throw new Error(`Image ${i + 1} could not be fetched (HTTP ${res.status}).`);
            collected.push({ name: img.filename, data: new Uint8Array(await res.arrayBuffer()) });
          }
          const zipBlob = buildZipBlob(collected);
          const zipName = `threadsgrab-images-${data.author?.username || 'threads'}-${data.postId || 'post'}.zip`;
          const blobUrl = URL.createObjectURL(zipBlob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = zipName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);
          feedback.className = 'download-feedback download-feedback--ok';
          feedback.textContent = `ZIP download started: ${zipName}`;
        } catch (err) {
          feedback.className = 'download-feedback download-feedback--err';
          feedback.textContent = err?.message || 'Could not create ZIP archive.';
        } finally {
          zipBtn.disabled = false;
        }
      });
      toolbarChildren.push(zipBtn);
    }

    card.appendChild(el('div', { className: 'carousel-toolbar' }, toolbarChildren));

    const list = el('div', { className: 'mixed-media-list' });
    data.items.forEach((item, idx) => {
      const slideNum = idx + 1;
      if (item.type === 'video') {
        const block = buildVideoItemBlock(item, `Slide ${slideNum} Video`, feedback);
        const header = el('div', {
          className: 'mixed-slide-label',
          textContent: `Slide ${slideNum} · Video · ${item.primary.format}${
            item.primary.width && item.primary.height ? ` · ${item.primary.width} × ${item.primary.height}` : ''
          }`,
        });
        block.prepend(header);
        list.appendChild(block);
      } else {
        const previewImg = el('img', {
          className: 'preview-image',
          src: apiUrl(item.previewUrl),
          alt: item.alt || `Slide ${slideNum} image`,
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        });
        const dlBtn = el('button', {
          type: 'button',
          className: 'btn btn-primary btn-sm',
          textContent: `Download Slide ${slideNum} Image (${item.format})`,
        });
        dlBtn.addEventListener('click', () => {
          triggerRealDownload(item.downloadUrl, item.filename, false, feedback, dlBtn);
        });
        const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;
        const header = el('div', {
          className: 'mixed-slide-label',
          textContent: `Slide ${slideNum} · Image · ${item.format}${dims ? ` · ${dims}` : ''}`,
        });
        list.appendChild(
          el('div', { className: 'mixed-media-entry' }, [
            header,
            el('div', { className: 'media-stage media-stage--light' }, [previewImg]),
            el('div', { className: 'media-controls-bar' }, [
              el('span', { className: 'result-meta-line', textContent: item.filename }),
              dlBtn,
            ]),
          ])
        );
      }
    });

    card.appendChild(list);
    card.appendChild(feedback);

    resultRegion.hidden = false;
    resultRegion.replaceChildren(card);
  }

  function renderImagesResult(data) {
    const card = el('article', { className: 'result-card' });
    const countLabel = data.isCarousel ? `${data.imageCount} Carousel Images` : 'Image';
    const first = data.items[0];
    const dims = first.width && first.height ? `${first.width} × ${first.height}` : null;

    card.appendChild(
      buildAuthorHeader(data.author, [countLabel, first.format, !data.isCarousel ? dims : null])
    );

    const globalFeedback = el('div', {
      className: 'download-feedback',
      role: 'status',
      'aria-live': 'polite',
    });

    if (data.isCarousel) {
      const zipBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary btn-sm',
        textContent: `Download All (${data.imageCount}) as ZIP`,
      });

      zipBtn.addEventListener('click', async () => {
        zipBtn.disabled = true;
        globalFeedback.className = 'download-feedback';
        globalFeedback.textContent = `Fetching ${data.imageCount} images to build ZIP archive...`;
        try {
          const collected = [];
          for (let i = 0; i < data.items.length; i++) {
            const img = data.items[i];
            globalFeedback.textContent = `Packaging image ${i + 1} of ${data.items.length}...`;
            const res = await fetch(apiUrl(img.downloadUrl));
            if (!res.ok) {
              throw new Error(`Image ${i + 1} could not be fetched (HTTP ${res.status}).`);
            }
            const buf = new Uint8Array(await res.arrayBuffer());
            collected.push({ name: img.filename, data: buf });
          }
          const zipBlob = buildZipBlob(collected);
          const zipName = `threadsgrab-carousel-${data.author?.username || 'threads'}-${data.postId || 'post'}.zip`;
          const blobUrl = URL.createObjectURL(zipBlob);
          const a = document.createElement('a');
          a.href = blobUrl;
          a.download = zipName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(blobUrl), 60_000);

          globalFeedback.className = 'download-feedback download-feedback--ok';
          globalFeedback.textContent = `ZIP download started: ${zipName}`;
        } catch (err) {
          globalFeedback.className = 'download-feedback download-feedback--err';
          globalFeedback.textContent = err?.message || 'Could not create ZIP archive.';
        } finally {
          zipBtn.disabled = false;
        }
      });

      card.appendChild(
        el('div', { className: 'carousel-toolbar' }, [
          el('span', {
            className: 'result-meta-line',
            textContent: `Carousel post · ${data.imageCount} accessible images`,
          }),
          zipBtn,
        ])
      );

      const grid = el('div', { className: 'carousel-grid' });
      data.items.forEach((img) => {
        const itemBtn = el('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          textContent: `Download Image ${img.index}`,
        });
        itemBtn.addEventListener('click', () => {
          triggerRealDownload(img.downloadUrl, img.filename, false, globalFeedback, itemBtn);
        });

        const dimText = img.width && img.height ? `${img.width} × ${img.height} · ${img.format}` : img.format;
        const previewImg = el('img', {
          className: 'carousel-thumb',
          src: apiUrl(img.previewUrl),
          alt: img.alt,
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        });

        grid.appendChild(
          el('div', { className: 'carousel-item' }, [
            el('div', { className: 'carousel-thumb-frame' }, [previewImg]),
            el('div', { className: 'carousel-meta', textContent: dimText }),
            itemBtn,
          ])
        );
      });

      card.appendChild(grid);
    } else {
      const previewImg = el('img', {
        className: 'preview-image',
        src: apiUrl(first.previewUrl),
        alt: first.alt,
        referrerpolicy: 'no-referrer',
      });
      card.appendChild(el('div', { className: 'media-stage media-stage--light' }, [previewImg]));

      const dlBtn = el('button', {
        type: 'button',
        className: 'btn btn-primary',
        textContent: `Download ${first.format} Image`,
      });
      dlBtn.addEventListener('click', () => {
        triggerRealDownload(first.downloadUrl, first.filename, false, globalFeedback, dlBtn);
      });

      card.appendChild(
        el('div', { className: 'media-controls-bar' }, [
          el('span', {
            className: 'result-meta-line',
            textContent: `${dims ? `${dims} · ` : ''}${first.format} · ${first.filename}`,
          }),
          dlBtn,
        ])
      );
    }

    card.appendChild(globalFeedback);
    resultRegion.hidden = false;
    resultRegion.replaceChildren(card);
  }

  function renderProfileResult(data) {
    let activeVariant = data.primary;
    const card = el('article', { className: 'result-card' });

    const dims =
      activeVariant.width && activeVariant.height
        ? `${activeVariant.width} × ${activeVariant.height}`
        : null;

    card.appendChild(
      buildAuthorHeader(
        {
          username: data.profile.username,
          isVerified: data.profile.isVerified,
        },
        ['Profile Picture', activeVariant.format, dims]
      )
    );

    const previewImg = el('img', {
      className: 'dp-preview-img',
      src: apiUrl(activeVariant.previewUrl),
      alt: `Profile picture for @${data.profile.username || 'threads'}`,
      referrerpolicy: 'no-referrer',
    });

    const feedback = el('div', { className: 'download-feedback', role: 'status', 'aria-live': 'polite' });
    const dlBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      textContent: `Download Profile Picture (${activeVariant.format})`,
    });
    dlBtn.addEventListener('click', () => {
      triggerRealDownload(activeVariant.downloadUrl, activeVariant.filename, false, feedback, dlBtn);
    });

    const infoChildren = [];
    if (data.variants.length > 1) {
      const select = el('select', {
        className: 'quality-select',
        'aria-label': 'Select profile picture size',
      });
      data.variants.forEach((v, idx) => {
        select.appendChild(el('option', { value: String(idx), textContent: v.label }));
      });
      select.addEventListener('change', () => {
        const next = data.variants[Number(select.value)];
        if (!next) return;
        activeVariant = next;
        previewImg.src = apiUrl(activeVariant.previewUrl);
        dlBtn.textContent = `Download Profile Picture (${activeVariant.format})`;
      });
      infoChildren.push(el('div', { className: 'media-controls-bar' }, [select, dlBtn]));
    } else {
      infoChildren.push(el('div', { className: 'media-controls-bar' }, [dlBtn]));
    }
    infoChildren.push(feedback);

    const wrap = el('div', { className: 'dp-preview-wrap' }, [
      previewImg,
      el('div', {}, infoChildren),
    ]);

    card.appendChild(wrap);
    resultRegion.hidden = false;
    resultRegion.replaceChildren(card);
  }

  function renderGifResult(data) {
    const active = data.primary;
    const card = el('article', { className: 'result-card' });

    const dims = active.width && active.height ? `${active.width} × ${active.height}` : null;
    const typeLabel = active.isTrueGif ? 'Animated GIF' : `Animated Media (${active.format})`;

    card.appendChild(buildAuthorHeader(data.author, [typeLabel, active.format, dims]));

    if (data.formatNotice) {
      card.appendChild(el('p', { className: 'format-notice', textContent: data.formatNotice }));
    }

    const mediaNode =
      active.renderAs === 'video'
        ? el('video', {
            className: 'preview-video',
            autoplay: 'true',
            loop: 'true',
            muted: 'true',
            controls: 'true',
            playsinline: 'true',
            poster: data.posterUrl ? apiUrl(data.posterUrl) : null,
            src: apiUrl(active.previewUrl),
          })
        : el('img', {
            className: 'preview-image',
            src: apiUrl(active.previewUrl),
            alt: 'Threads animated GIF preview',
            referrerpolicy: 'no-referrer',
          });

    card.appendChild(
      el('div', { className: active.renderAs === 'video' ? 'media-stage' : 'media-stage media-stage--light' }, [
        mediaNode,
      ])
    );

    const feedback = el('div', { className: 'download-feedback', role: 'status', 'aria-live': 'polite' });
    const dlBtn = el('button', {
      type: 'button',
      className: 'btn btn-primary',
      textContent: active.isTrueGif ? 'Download Original GIF' : `Download Original ${active.format}`,
    });

    dlBtn.addEventListener('click', () => {
      triggerRealDownload(
        active.downloadUrl,
        active.filename,
        active.renderAs === 'video',
        feedback,
        dlBtn
      );
    });

    card.appendChild(
      el('div', { className: 'media-controls-bar' }, [
        el('span', {
          className: 'result-meta-line',
          textContent: `${active.mimeType}${dims ? ` · ${dims}` : ''} · ${active.filename}`,
        }),
        dlBtn,
      ])
    );
    card.appendChild(feedback);

    resultRegion.hidden = false;
    resultRegion.replaceChildren(card);
  }

  /* ---------- Submit Handler ---------- */
  form.addEventListener('submit', async (e) => {
    e.preventDefault();

    const check = preValidateUrl(urlInput.value);
    if (!check.ok) {
      renderError('Invalid Threads link', check.message);
      return;
    }

    if (activeController) {
      activeController.abort();
    }
    activeController = new AbortController();

    submitBtn.disabled = true;
    renderLoading('Validating domain, following approved redirects, and checking public media...');

    const endpoint = ENDPOINTS[currentTool] || ENDPOINTS.auto;

    try {
      const response = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: check.url }),
        signal: activeController.signal,
      });

      const payload = await response.json().catch(() => null);

      if (!response.ok || !payload || !payload.ok) {
        const msg =
          payload?.error?.message ||
          `Unable to resolve media (HTTP ${response.status}). Make sure the link is public.`;
        renderError('Could not resolve media', msg);
        return;
      }

      const data = payload.data;
      if (data.contentType === 'mixed_carousel') {
        renderMixedCarouselResult(data);
      } else if (data.contentType === 'video') {
        renderVideoResult(data);
      } else if (data.contentType === 'image' || data.contentType === 'carousel') {
        renderImagesResult(data);
      } else if (data.contentType === 'profile_picture') {
        renderProfileResult(data);
      } else if (data.contentType === 'gif' || data.contentType === 'animated_video') {
        renderGifResult(data);
      } else {
        renderError('Unsupported media type', 'FBviddl could not recognize a downloadable media format for this link.');
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;
      renderError(
        'Network error',
        'Could not reach the FBviddl API. Check your connection and try again.'
      );
    } finally {
      submitBtn.disabled = false;
    }
  });
})();
