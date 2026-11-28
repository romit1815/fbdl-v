/**
 * FBviddl API Client, Per-Tool Input Validation, and Real Download Engine.
 * All DOM updates use safe element creation and textContent (no raw HTML injection).
 */

(function () {
  const TOOL_CONFIG = {
    all: {
      id: 'all',
      label: 'All',
      endpoint: '/api/resolve',
      placeholder: 'Paste an Instagram Reel, photo, or public profile URL',
      hint: 'Checks public Reels, photo posts, carousel images, and profile pictures. Login-only media is unavailable.',
      buttonText: 'Download',
    },
    reels: {
      id: 'reels',
      label: 'Reels',
      endpoint: '/api/reels/resolve',
      placeholder: 'Paste Instagram Reel URL (e.g. https://www.instagram.com/reel/...)',
      hint: 'Supports public instagram.com/reel/, /reels/, and /share/reel/ links.',
      buttonText: 'Download Reel',
    },
    video: {
      id: 'video',
      label: 'Video',
      endpoint: '/api/resolve',
      placeholder: 'Paste an Instagram video post or Reel link',
      hint: 'Checks public video posts and Reels. Instagram must make the video available without sign-in.',
      buttonText: 'Download Video',
    },
    images: {
      id: 'images',
      label: 'Photos',
      endpoint: '/api/images/resolve',
      placeholder: 'Paste Instagram Photo URL (e.g. https://www.instagram.com/p/...)',
      hint: 'Supports public instagram.com/p/ and /share/p/ photo or carousel posts.',
      buttonText: 'Download Photo',
    },
    profile: {
      id: 'profile',
      label: 'Profile Picture',
      endpoint: '/api/profile/resolve',
      placeholder: 'Paste Instagram Profile URL or @username (e.g. instagram.com/username/)',
      hint: 'Supports public Instagram profile URLs and usernames. Private accounts are not bypassed.',
      buttonText: 'Get Profile Picture',
    },
    stories: {
      id: 'stories',
      label: 'Stories',
      endpoint: '/api/stories/resolve',
      placeholder: 'Paste Public Story URL (e.g. https://www.instagram.com/stories/username/...)',
      hint: 'Only publicly accessible Stories are supported. Login-gated, private, or expired Stories cannot be retrieved.',
      buttonText: 'Check Story',
    },
    mp3: {
      id: 'mp3',
      label: 'MP3',
      endpoint: '/api/audio/prepare',
      placeholder: 'Paste an Instagram Reel or video post link',
      hint: 'Converts accessible Reel or video-post audio to MP3 in your browser. Private, removed, or login-only media may not load.',
      buttonText: 'Extract MP3',
    },
  };

  function getApiBase() {
    if (window.INSTAGRAB_CONFIG && typeof window.INSTAGRAB_CONFIG.apiBaseUrl === 'string') {
      return window.INSTAGRAB_CONFIG.apiBaseUrl.replace(/\/+$/, '');
    }
    return '';
  }

  function resolveApiUrl(path) {
    if (!path) return '';
    if (/^https?:\/\//i.test(path)) return path;
    const base = getApiBase();
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
  }

  function isSafeHref(url) {
    if (typeof url !== 'string' || !url.trim()) return false;
    if (url.startsWith('/api/') || url.startsWith('blob:')) return true;
    try {
      const parsed = new URL(url, window.location.origin);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:';
    } catch {
      return false;
    }
  }

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return null;
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${(n / (1024 * 1024)).toFixed(2)} MB`;
  }

  function formatDuration(seconds) {
    const s = Math.round(Number(seconds) || 0);
    if (s <= 0) return null;
    const mins = Math.floor(s / 60);
    const rem = s % 60;
    return `${mins}:${String(rem).padStart(2, '0')}`;
  }

  function extractEmbeddedUrl(rawValue) {
    const str = String(rawValue || '').trim();
    const match = str.match(
      /(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/[^\s<>"']+/i
    );
    if (!match) return str;
    return match[0].replace(/[),.;!?]+$/, '');
  }

  /**
   * Client-side URL validation tailored to each tool before making a network request.
   */
  function validateClientInput(toolId, rawValue) {
    const value = extractEmbeddedUrl(rawValue).trim();
    if (!value) {
      return { valid: false, message: 'Please paste an Instagram URL first.' };
    }

    if (toolId === 'profile' || toolId === 'all') {
      // Allow @username or plain username (excluding bare domain strings)
      const lower = value.toLowerCase();
      const isBareDomain = /^(www\.|m\.)?(instagram\.com|instagr\.am)$/.test(lower);
      if (!value.includes('/') && !value.includes(' ') && !isBareDomain) {
        const handle = value.replace(/^@/, '');
        if (/^[a-zA-Z0-9._]{1,30}$/.test(handle) && !handle.startsWith('.') && !handle.endsWith('.')) {
          return { valid: true, value };
        }
        if (toolId === 'profile') {
          return {
            valid: false,
            message: 'Enter a valid Instagram username or profile URL (https://www.instagram.com/username/).',
          };
        }
      }
    }

    let normalized = value;
    if (/^(www\.|m\.)?(instagram\.com|instagr\.am)\//i.test(normalized)) {
      normalized = `https://${normalized}`;
    } else if (/^http:\/\//i.test(normalized)) {
      normalized = normalized.replace(/^http:\/\//i, 'https://');
    }

    let parsed;
    try {
      parsed = new URL(normalized);
    } catch {
      return {
        valid: false,
        message: 'That does not look like a valid Instagram URL. Copy the link directly from Instagram and paste it here.',
      };
    }

    const host = parsed.hostname.toLowerCase();
    const allowedHosts = ['instagram.com', 'www.instagram.com', 'm.instagram.com', 'instagr.am', 'www.instagr.am'];
    if (!allowedHosts.includes(host)) {
      return {
        valid: false,
        message: 'Only official instagram.com and instagr.am URLs are supported.',
      };
    }

    const segs = parsed.pathname.split('/').filter(Boolean);
    const reservedRoots = ['accounts', 'explore', 'direct', 'legal', 'about', 'reel', 'reels', 'p', 'tv', 'stories', 'share'];
    const detectedTool =
      (segs.length >= 2 && (segs[0] === 'reel' || segs[0] === 'reels' || segs[0] === 'tv')) ||
      (segs.length >= 3 && segs[0] === 'share' && segs[1] === 'reel') ||
      (segs.length >= 3 && (segs[1] === 'reel' || segs[1] === 'reels' || segs[1] === 'tv'))
        ? 'reels'
        : (segs.length >= 2 && segs[0] === 'p') ||
            (segs.length >= 3 && segs[0] === 'share' && segs[1] === 'p') ||
            (segs.length >= 3 && segs[1] === 'p')
          ? 'images'
          : segs.length >= 2 && segs[0] === 'stories'
            ? 'stories'
            : !reservedRoots.includes((segs[0] || '').toLowerCase()) &&
                (segs.length === 1 || (segs.length === 2 && ['reels', 'tagged', 'channel'].includes(segs[1].toLowerCase())))
              ? 'profile'
              : null;

    if (toolId === 'all') {
      if (detectedTool === 'stories') {
        return {
          valid: false,
          message: 'The Instagram downloader supports Reels, photos, carousel posts, and profile pictures. Story links are not supported here.',
        };
      }
      const isSupportedAny =
        detectedTool !== null || (segs.length >= 2 && segs[0] === 'share');
      if (!isSupportedAny) {
        return {
          valid: false,
          message:
            'Please enter an Instagram Reel, photo post, or profile URL (or @username).',
        };
      }
    } else if (toolId === 'mp3') {
      const isAudioCandidate =
        detectedTool === 'reels' ||
        detectedTool === 'images' ||
        (segs.length >= 2 && segs[0] === 'share');
      if (!isAudioCandidate) {
        return {
          valid: false,
          suggestedTool: detectedTool && detectedTool !== toolId ? detectedTool : null,
          message:
            detectedTool === 'profile'
              ? 'Profile links do not contain audio. Paste an Instagram Reel or video post link to extract MP3.'
              : 'Please paste an Instagram Reel or video post URL (instagram.com/reel/... or /p/...).',
        };
      }
    } else if (toolId === 'video') {
      const isVideoCandidate =
        detectedTool === 'reels' ||
        detectedTool === 'images' ||
        (segs.length >= 2 && segs[0] === 'share' && segs[1] !== 'p');
      if (!isVideoCandidate) {
        return {
          valid: false,
          message:
            detectedTool === 'profile'
              ? 'This is an Instagram profile link. Use the Profile Picture Downloader instead.'
              : detectedTool === 'stories'
                ? 'Instagram Story links are not supported by this video downloader.'
                : 'Paste a link to an Instagram video post or Reel, such as a /p/, /reel/, /reels/, or /tv/ URL.',
        };
      }
    } else if (toolId === 'reels') {
      const isReel =
        detectedTool === 'reels' ||
        (segs.length >= 2 && segs[0] === 'share' && segs[1] !== 'p');
      if (!isReel) {
        return {
          valid: false,
          suggestedTool: detectedTool && detectedTool !== toolId ? detectedTool : null,
          message:
            detectedTool === 'images'
              ? 'This is an Instagram photo/post link (/p/). Switch to the Photos tab to download it.'
              : detectedTool === 'profile'
                ? 'This is an Instagram profile link. Switch to the Profile Picture tab to download the avatar.'
                : detectedTool === 'stories'
                  ? 'This is an Instagram Story link. Switch to the Stories tab to check it.'
                  : 'Please paste an Instagram Reel link (instagram.com/reel/... or /share/reel/...).',
        };
      }
    } else if (toolId === 'images') {
      const isPost =
        detectedTool === 'images' ||
        (segs.length >= 2 && segs[0] === 'share' && segs[1] !== 'reel');
      if (!isPost) {
        return {
          valid: false,
          suggestedTool: detectedTool && detectedTool !== toolId ? detectedTool : null,
          message:
            detectedTool === 'reels'
              ? 'This is an Instagram Reel link (/reel/). Switch to the Reels tab to download it.'
              : detectedTool === 'profile'
                ? 'This is an Instagram profile link. Switch to the Profile Picture tab to download the avatar.'
                : detectedTool === 'stories'
                  ? 'This is an Instagram Story link. Switch to the Stories tab to check it.'
                  : 'Please paste an Instagram photo or post link (instagram.com/p/... or /share/p/...).',
        };
      }
    } else if (toolId === 'stories') {
      if (detectedTool !== 'stories') {
        return {
          valid: false,
          suggestedTool: detectedTool && detectedTool !== toolId ? detectedTool : null,
          message: 'Please paste an Instagram Story link (instagram.com/stories/username/...).',
        };
      }
    } else if (toolId === 'profile') {
      if (detectedTool !== 'profile') {
        return {
          valid: false,
          suggestedTool: detectedTool && detectedTool !== toolId ? detectedTool : null,
          message: 'Please paste a public Instagram profile link (instagram.com/username/) or @username.',
        };
      }
    }

    return { valid: true, value: normalized };
  }

  /**
   * Calls the Worker endpoint for the active tool.
   */
  async function resolveMedia(toolId, inputValue) {
    const config = TOOL_CONFIG[toolId];
    if (!config) {
      throw new Error('Unknown downloader tool selected.');
    }

    const bodyPayload = toolId === 'profile' ? { url: inputValue } : { url: inputValue };
    const response = await fetch(resolveApiUrl(config.endpoint), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    });

    let data;
    try {
      data = await response.json();
    } catch {
      throw {
        code: 'INVALID_RESPONSE',
        message: 'The server returned an unexpected response. Please try again.',
        status: response.status,
      };
    }

    if (!response.ok || !data.success) {
      throw {
        code: data?.error?.code || 'REQUEST_FAILED',
        message: data?.error?.message || `Unable to resolve this URL (HTTP ${response.status}).`,
        status: response.status,
        details: data?.error?.details || null,
      };
    }

    return data;
  }

  /**
   * Triggers a real browser file download using a signed FBviddl streaming endpoint
   * or an in-browser generated Blob URL (for MP3 downloads).
   * Performs a lightweight HEAD preflight check on Worker download links so expired
   * CDN URLs or expired tokens surface an inline UI message instead of raw JSON.
   */
  async function triggerFileDownload(url, filename, feedbackContainer) {
    if (!isSafeHref(url)) return;
    const resolvedUrl = url.startsWith('blob:') ? url : resolveApiUrl(url);

    if (!resolvedUrl.startsWith('blob:')) {
      try {
        const probe = await fetch(resolvedUrl, { method: 'HEAD', credentials: 'omit' });
        if (!probe.ok) {
          const code =
            probe.status === 410
              ? 'MEDIA_EXPIRED'
              : probe.status === 429
                ? 'RATE_LIMITED'
                : 'DOWNLOAD_FAILED';
          const message =
            probe.status === 410
              ? 'This download link has expired. Submit the Instagram URL again to generate a fresh link.'
              : probe.status === 429
                ? 'Rate limit reached. Please wait a few seconds and try downloading again.'
                : `Download could not be started (HTTP ${probe.status}). Please re-resolve the link and try again.`;
          if (feedbackContainer) {
            renderError(feedbackContainer, { code, message });
          }
          return;
        }
      } catch {
        // Proceed with direct download attempt if HEAD is blocked by network environment
      }
    }

    const anchor = document.createElement('a');
    anchor.href = resolvedUrl;
    anchor.download = filename || 'instagrab-media';
    anchor.rel = 'noopener noreferrer';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function createMetaLine(parts) {
    const clean = parts.filter(Boolean);
    const wrap = el('div', 'meta-inline');
    clean.forEach((part, idx) => {
      if (idx > 0) {
        const sep = el('span', 'meta-sep', '·');
        sep.setAttribute('aria-hidden', 'true');
        wrap.appendChild(sep);
      }
      wrap.appendChild(el('span', '', part));
    });
    return wrap;
  }

  function createDownloadIconSvg() {
    const svgNS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(svgNS, 'svg');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2.2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');

    const path1 = document.createElementNS(svgNS, 'path');
    path1.setAttribute('d', 'M12 3v12m0 0l-4-4m4 4l4-4');
    const path2 = document.createElementNS(svgNS, 'path');
    path2.setAttribute('d', 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2');

    svg.appendChild(path1);
    svg.appendChild(path2);
    return svg;
  }

  function renderLoading(container, message) {
    container.replaceChildren();
    const panel = el('div', 'status-panel status-panel--loading');
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.appendChild(el('div', 'spinner'));
    const textWrap = el('div');
    textWrap.appendChild(el('p', 'status-title', 'Resolving Instagram media'));
    textWrap.appendChild(el('p', 'status-message', message || 'Validating URL and checking permitted public access...'));
    panel.appendChild(textWrap);
    container.appendChild(panel);
  }

  function renderError(container, err) {
    container.replaceChildren();
    const isRestriction = [
      'AUTH_REQUIRED',
      'STORY_AUTH_REQUIRED',
      'STORY_UNAVAILABLE',
      'UNSUPPORTED_OR_RESTRICTED',
      'VIDEO_UNAVAILABLE',
      'IMAGE_UNAVAILABLE',
      'AUDIO_SOURCE_UNAVAILABLE',
    ].includes(err.code);

    const panel = el('div', `status-panel ${isRestriction ? 'status-panel--info' : 'status-panel--error'}`);
    panel.setAttribute('role', 'alert');

    const titleMap = {
      AUTH_REQUIRED: 'Login required by Instagram',
      STORY_AUTH_REQUIRED: 'Instagram Story requires login',
      STORY_UNAVAILABLE: 'Story media is not publicly accessible',
      UNSUPPORTED_OR_RESTRICTED: 'Public media not exposed',
      VIDEO_UNAVAILABLE: 'Public video stream unavailable',
      IMAGE_UNAVAILABLE: 'Public photo unavailable',
      AUDIO_SOURCE_UNAVAILABLE: 'Reel video unavailable for audio extraction',
      MEDIA_EXPIRED: 'Media link expired',
      RATE_LIMITED: 'Rate limit reached',
      NOT_FOUND: 'Content not found',
    };

    const heading = titleMap[err.code] || 'Could not process this URL';
    panel.appendChild(el('p', 'status-title', heading));
    panel.appendChild(el('p', 'status-message', err.message || 'Please check the link and try again.'));
    container.appendChild(panel);
  }

  function renderReelOrStoryVideo(container, data) {
    container.replaceChildren();
    const primary = data.media[0];
    const card = el('div', 'result-card');

    const header = el('div', 'result-header');
    header.appendChild(el('h2', 'result-heading', data.title || 'Instagram Video'));
    const dims = primary.width && primary.height ? `${primary.width} × ${primary.height}` : null;
    header.appendChild(
      createMetaLine([
        (primary.format || 'mp4').toUpperCase(),
        primary.quality,
        dims,
        formatBytes(primary.sizeBytes),
      ])
    );
    card.appendChild(header);

    const layout = el('div', 'media-layout media-layout--split');
    const previewFrame = el('div', 'media-preview-frame');
    const video = document.createElement('video');
    video.controls = true;
    video.playsInline = true;
    video.preload = 'metadata';
    if (data.thumbnail && isSafeHref(data.thumbnail)) {
      video.poster = resolveApiUrl(data.thumbnail);
    }
    if (isSafeHref(primary.previewUrl)) {
      video.src = resolveApiUrl(primary.previewUrl);
    }
    previewFrame.appendChild(video);
    layout.appendChild(previewFrame);

    const details = el('div', 'media-details');
    if (data.author) {
      details.appendChild(el('p', 'status-message', `Creator: @${data.author}`));
    }
    details.appendChild(
      el(
        'p',
        'status-message',
        'Ready to download directly from Instagram CDN via our signed streaming relay. Download only content you own or have permission to use.'
      )
    );

    const actions = el('div', 'media-actions');
    data.media.forEach((item, index) => {
      const btn = el('button', 'btn-primary');
      btn.type = 'button';
      btn.appendChild(createDownloadIconSvg());
      const label =
        data.media.length > 1
          ? `Download Video ${index + 1} (${(item.format || 'mp4').toUpperCase()})`
          : `Download ${(item.format || 'mp4').toUpperCase()} (${item.quality || 'Original'})`;
      btn.appendChild(document.createTextNode(label));
      btn.addEventListener('click', () => {
        triggerFileDownload(item.downloadUrl, item.filename, container);
      });
      actions.appendChild(btn);
    });

    const audioExtractSlot = el('div');

    if (primary.audioStreamUrl && window.InstaGrabAudio) {
      const mp3Btn = el('button', 'btn-secondary');
      mp3Btn.type = 'button';
      mp3Btn.textContent = 'Extract MP3 Audio';
      mp3Btn.addEventListener('click', async () => {
        mp3Btn.disabled = true;
        try {
          await extractAndRenderDirectMp3(
            audioExtractSlot,
            {
              title: data.title || 'Instagram Reel Audio',
              author: data.author || null,
              audio: {
                streamUrl: primary.audioStreamUrl,
                filenameBase: primary.filenameBase || 'instagrab-audio',
                sourceBytes: primary.sizeBytes || null,
              },
            },
            192
          );
        } finally {
          mp3Btn.disabled = false;
        }
      });
      actions.appendChild(mp3Btn);
    }

    details.appendChild(actions);
    details.appendChild(audioExtractSlot);
    layout.appendChild(details);
    card.appendChild(layout);
    container.appendChild(card);
  }

  function renderImagesResult(container, data) {
    container.replaceChildren();
    const card = el('div', 'result-card');

    const header = el('div', 'result-header');
    const countText = data.media.length > 1 ? `${data.media.length} images found` : '1 image found';
    header.appendChild(el('h2', 'result-heading', data.title || 'Instagram Photo'));
    header.appendChild(createMetaLine([countText, data.author ? `@${data.author}` : null]));
    card.appendChild(header);

    if (data.media.length > 1) {
      const topActions = el('div', 'media-actions');
      topActions.style.marginBottom = '16px';
      const downloadAllBtn = el('button', 'btn-primary');
      downloadAllBtn.type = 'button';
      downloadAllBtn.appendChild(createDownloadIconSvg());
      downloadAllBtn.appendChild(document.createTextNode(`Download All (${data.media.length} Images)`));
      downloadAllBtn.addEventListener('click', () => {
        data.media.forEach((item, idx) => {
          setTimeout(() => {
            triggerFileDownload(item.downloadUrl, item.filename, container);
          }, idx * 450);
        });
      });
      topActions.appendChild(downloadAllBtn);
      card.appendChild(topActions);

      const grid = el('div', 'carousel-grid');
      data.media.forEach((item, idx) => {
        const cell = el('div', 'carousel-item');
        const img = document.createElement('img');
        img.src = resolveApiUrl(item.previewUrl);
        img.alt = `Instagram photo ${idx + 1}`;
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        cell.appendChild(img);

        const footer = el('div', 'carousel-item-footer');
        const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;
        footer.appendChild(
          createMetaLine([`Slide ${idx + 1}`, (item.format || 'jpg').toUpperCase(), dims, formatBytes(item.sizeBytes)])
        );

        const dlBtn = el('button', 'btn-secondary');
        dlBtn.type = 'button';
        dlBtn.appendChild(createDownloadIconSvg());
        dlBtn.appendChild(document.createTextNode(`Download Image ${idx + 1}`));
        dlBtn.addEventListener('click', () => triggerFileDownload(item.downloadUrl, item.filename, container));
        footer.appendChild(dlBtn);

        cell.appendChild(footer);
        grid.appendChild(cell);
      });
      card.appendChild(grid);
    } else {
      const item = data.media[0];
      const layout = el('div', 'media-layout media-layout--split');
      const previewFrame = el('div', 'media-preview-frame');
      const img = document.createElement('img');
      img.src = resolveApiUrl(item.previewUrl);
      img.alt = data.title || 'Instagram photo preview';
      img.referrerPolicy = 'no-referrer';
      previewFrame.appendChild(img);
      layout.appendChild(previewFrame);

      const details = el('div', 'media-details');
      const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;
      details.appendChild(
        createMetaLine([(item.format || 'jpg').toUpperCase(), dims || item.quality, formatBytes(item.sizeBytes)])
      );
      details.appendChild(
        el('p', 'status-message', 'Highest publicly accessible resolution retrieved from Instagram.')
      );

      const actions = el('div', 'media-actions');
      const dlBtn = el('button', 'btn-primary');
      dlBtn.type = 'button';
      dlBtn.appendChild(createDownloadIconSvg());
      dlBtn.appendChild(document.createTextNode(`Download ${(item.format || 'jpg').toUpperCase()}`));
      dlBtn.addEventListener('click', () => triggerFileDownload(item.downloadUrl, item.filename, container));
      actions.appendChild(dlBtn);
      details.appendChild(actions);

      layout.appendChild(details);
      card.appendChild(layout);
    }

    container.appendChild(card);
  }

  function renderProfileResult(container, data) {
    container.replaceChildren();
    const item = data.image;
    const card = el('div', 'result-card');

    const header = el('div', 'result-header');
    header.appendChild(el('h2', 'result-heading', `${data.displayName || data.username} (@${data.username})`));
    const dims = item.width && item.height ? `${item.width} × ${item.height}` : null;
    header.appendChild(
      createMetaLine([(item.format || 'jpg').toUpperCase(), dims || item.quality, formatBytes(item.sizeBytes)])
    );
    card.appendChild(header);

    const layout = el('div', 'media-layout media-layout--split');
    const previewFrame = el('div', 'media-preview-frame media-preview-frame--avatar');
    const img = document.createElement('img');
    img.src = resolveApiUrl(item.previewUrl);
    img.alt = `Profile picture for @${data.username}`;
    img.referrerPolicy = 'no-referrer';
    previewFrame.appendChild(img);
    layout.appendChild(previewFrame);

    const details = el('div', 'media-details');
    details.appendChild(
      el(
        'p',
        'status-message',
        'Publicly accessible profile picture retrieved at the highest resolution exposed by Instagram.'
      )
    );

    const actions = el('div', 'media-actions');
    const dlBtn = el('button', 'btn-primary');
    dlBtn.type = 'button';
    dlBtn.appendChild(createDownloadIconSvg());
    dlBtn.appendChild(document.createTextNode(`Download Profile Picture (${(item.format || 'jpg').toUpperCase()})`));
    dlBtn.addEventListener('click', () => triggerFileDownload(item.downloadUrl, item.filename, container));
    actions.appendChild(dlBtn);
    details.appendChild(actions);

    layout.appendChild(details);
    card.appendChild(layout);
    container.appendChild(card);
  }

  /**
   * Renders the audio-only MP3 result panel (no <video> player) with instant bitrate re-encoding.
   */
  let activeAudioBlobUrl = null;

  function revokeActiveAudioBlob() {
    if (activeAudioBlobUrl) {
      URL.revokeObjectURL(activeAudioBlobUrl);
      activeAudioBlobUrl = null;
    }
  }

  function renderMp3ResultPanel(container, mp3Result, filenameBase, title, extra = {}) {
    revokeActiveAudioBlob();
    activeAudioBlobUrl = URL.createObjectURL(mp3Result.blob);

    const outBox = el('div', 'status-panel status-panel--success');
    const safeBase = filenameBase || 'instagrab-audio';
    const isAacFallback = mp3Result.format === 'aac';
    const filename = isAacFallback
      ? `${safeBase}.aac`
      : `${safeBase}-${mp3Result.bitrate}kbps.mp3`;

    outBox.appendChild(
      el('p', 'status-title', `${isAacFallback ? 'Audio ready (AAC)' : 'MP3 ready'}: ${title || filename}`)
    );
    outBox.appendChild(
      createMetaLine([
        extra.author ? `@${extra.author}` : null,
        isAacFallback ? 'AAC (audio/aac)' : 'MP3 (audio/mpeg)',
        mp3Result.bitrate ? `${mp3Result.bitrate} kbps` : 'Original stream',
        formatDuration(mp3Result.durationSeconds),
        formatBytes(mp3Result.sizeBytes),
        mp3Result.sampleRate ? `${mp3Result.sampleRate} Hz` : null,
      ])
    );

    if (mp3Result.note) {
      const noteEl = el('p', 'status-message', mp3Result.note);
      noteEl.style.marginTop = '8px';
      outBox.appendChild(noteEl);
    }

    const player = document.createElement('audio');
    player.className = 'audio-player';
    player.controls = true;
    player.src = activeAudioBlobUrl;
    outBox.appendChild(player);

    const actions = el('div', 'media-actions');
    actions.style.marginTop = '12px';

    const dlBtn = el('button', 'btn-primary');
    dlBtn.type = 'button';
    dlBtn.appendChild(createDownloadIconSvg());
    dlBtn.appendChild(
      document.createTextNode(
        isAacFallback ? 'Download Audio (.aac)' : `Download MP3 (${mp3Result.bitrate} kbps)`
      )
    );
    dlBtn.addEventListener('click', () => {
      triggerFileDownload(activeAudioBlobUrl, filename);
    });
    actions.appendChild(dlBtn);
    outBox.appendChild(actions);

    // Instant local re-encoding across 128/192/256/320 kbps using cached decoded PCM (zero re-fetch)
    if (mp3Result.decoded && window.InstaGrabAudio && typeof window.InstaGrabAudio.encodePcmToMp3 === 'function') {
      const switchBar = el('div', 'mp3-bitrate-switcher');
      switchBar.appendChild(el('span', 'bitrate-label', 'Switch bitrate:'));
      const btnGroup = el('div', 'bitrate-options');
      const supported = window.InstaGrabAudio.SUPPORTED_BITRATES || [128, 192, 256, 320];

      supported.forEach((kbps) => {
        const b = el('button', `bitrate-btn${kbps === mp3Result.bitrate ? ' is-active' : ''}`, `${kbps} kbps`);
        b.type = 'button';
        b.setAttribute('aria-pressed', String(kbps === mp3Result.bitrate));
        b.disabled = kbps === mp3Result.bitrate;
        b.addEventListener('click', async () => {
          btnGroup.querySelectorAll('button').forEach((btnNode) => {
            btnNode.disabled = true;
          });
          dlBtn.disabled = true;
          dlBtn.textContent = `Encoding ${kbps} kbps...`;
          try {
            const reEncoded = await window.InstaGrabAudio.encodePcmToMp3(mp3Result.decoded, {
              bitrate: kbps,
            });
            renderMp3ResultPanel(container, reEncoded, safeBase, title, extra);
          } catch (err) {
            renderError(container, {
              code: 'CONVERSION_FAILED',
              message: err.message || `Could not encode MP3 at ${kbps} kbps.`,
            });
          }
        });
        btnGroup.appendChild(b);
      });

      switchBar.appendChild(btnGroup);
      outBox.appendChild(switchBar);
    }

    container.replaceChildren(outBox);
  }

  /**
   * Direct MP3 extraction pipeline: fetches the signed audio stream directly
   * and encodes MP3 in-browser WITHOUT rendering or loading any Reel <video> player.
   */
  async function extractAndRenderDirectMp3(container, data, initialBitrate) {
    if (!window.InstaGrabAudio || typeof window.InstaGrabAudio.extractAndEncodeFromStream !== 'function') {
      renderError(container, {
        code: 'ENCODER_UNAVAILABLE',
        message: 'The browser MP3 encoder is not loaded on this page. Please refresh and try again.',
      });
      return;
    }

    const bitrate = Number(initialBitrate) || 192;
    const progPanel = el('div', 'status-panel status-panel--loading');
    progPanel.style.flexDirection = 'column';
    progPanel.style.alignItems = 'stretch';
    progPanel.setAttribute('role', 'status');
    progPanel.setAttribute('aria-live', 'polite');

    const titleText = data.title ? `Extracting MP3: ${data.title}` : 'Extracting MP3 audio';
    progPanel.appendChild(el('p', 'status-title', titleText));
    const progLabel = el('p', 'status-message', `Downloading audio track for ${bitrate} kbps MP3 encoding...`);
    const track = el('div', 'progress-track');
    const fill = el('div', 'progress-fill');
    fill.style.width = '8%';
    track.appendChild(fill);
    progPanel.appendChild(progLabel);
    progPanel.appendChild(track);
    container.replaceChildren(progPanel);

    try {
      const mp3Result = await window.InstaGrabAudio.extractAndEncodeFromStream(
        resolveApiUrl(data.audio.streamUrl),
        {
          bitrate,
          onProgress(pct, msg) {
            fill.style.width = `${pct}%`;
            progLabel.textContent = msg;
          },
        }
      );
      renderMp3ResultPanel(container, mp3Result, data.audio.filenameBase, data.title, {
        author: data.author || null,
      });
    } catch (err) {
      renderError(container, {
        code: 'CONVERSION_FAILED',
        message: err.message || 'Could not extract and encode audio from this Reel.',
      });
    }
  }

  window.InstaGrabDownloader = {
    TOOL_CONFIG,
    validateClientInput,
    resolveMedia,
    renderLoading,
    renderError,
    renderReelOrStoryVideo,
    renderImagesResult,
    renderProfileResult,
    extractAndRenderDirectMp3,
    renderMp3ResultPanel,
    el,
  };
})();
