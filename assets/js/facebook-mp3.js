(function () {
  'use strict';

  const MAX_BYTES = 100 * 1024 * 1024;
  const form = document.getElementById('fbviddl-audio-form');
  const input = document.getElementById('fbviddl-audio-input');
  const submit = document.getElementById('fbviddl-audio-submit');
  const paste = document.getElementById('fbviddl-audio-paste');
  const clear = document.getElementById('fbviddl-audio-clear');
  const localInput = document.getElementById('fbviddl-local-audio');
  const result = document.getElementById('fbviddl-audio-result');
  if (!form || !input || !result || !window.InstaGrabAudio) return;

  let selectedBitrate = 192;
  let activeBlobUrl = null;
  let busy = false;

  function make(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text);
    return node;
  }

  function updateClear() {
    clear.classList.toggle('hidden', !input.value.trim());
  }

  function setProgress(percent, message) {
    result.replaceChildren();
    const panel = make('div', 'audio-progress-panel');
    panel.setAttribute('role', 'status');
    panel.setAttribute('aria-live', 'polite');
    panel.appendChild(make('p', 'audio-progress-message', message || 'Preparing audio…'));
    const track = make('div', 'audio-progress-track');
    const fill = make('div', 'audio-progress-fill');
    fill.style.width = Math.max(3, Math.min(100, Number(percent) || 0)) + '%';
    track.appendChild(fill);
    panel.appendChild(track);
    result.appendChild(panel);
  }

  function showError(message) {
    result.replaceChildren();
    const box = make('div', 'error-card');
    box.setAttribute('role', 'alert');
    box.appendChild(make('h2', null, 'Could not create the MP3'));
    box.appendChild(make('p', null, message || 'Check the link and try again.'));
    result.appendChild(box);
  }

  function cleanBaseName(value) {
    const cleaned = String(value || 'facebook-audio')
      .replace(/\.[a-z0-9]{1,5}$/i, '')
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 72);
    return cleaned || 'facebook-audio';
  }

  function formatBytes(bytes) {
    const value = Number(bytes);
    if (!Number.isFinite(value) || value <= 0) return null;
    if (value < 1024 * 1024) return Math.round(value / 1024) + ' KB';
    return (value / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function formatDuration(seconds) {
    const total = Math.round(Number(seconds) || 0);
    if (total <= 0) return null;
    return Math.floor(total / 60) + ':' + String(total % 60).padStart(2, '0');
  }

  function renderMp3(mp3, baseName) {
    if (!mp3 || mp3.format !== 'mp3' || !mp3.blob) {
      throw new Error('This browser could not encode the source audio as MP3. Try a current browser or convert a different video file.');
    }
    if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
    activeBlobUrl = URL.createObjectURL(mp3.blob);

    const panel = make('div', 'audio-result-card');
    panel.appendChild(make('h2', null, 'Your MP3 is ready'));
    const details = make('p', 'audio-result-meta');
    const bits = ['MP3', mp3.bitrate ? mp3.bitrate + ' kbps' : null, formatDuration(mp3.durationSeconds), formatBytes(mp3.sizeBytes)].filter(Boolean);
    details.textContent = bits.join(' · ');
    panel.appendChild(details);
    const player = document.createElement('audio');
    player.className = 'audio-result-player';
    player.controls = true;
    player.preload = 'metadata';
    player.src = activeBlobUrl;
    player.setAttribute('aria-label', 'Preview extracted MP3 audio');
    panel.appendChild(player);

    const download = make('a', 'btn-primary audio-download-button', 'Download MP3');
    download.href = activeBlobUrl;
    download.download = cleanBaseName(baseName) + '.mp3';
    panel.appendChild(download);
    result.replaceChildren(panel);
  }

  function getBitrate() {
    const selected = form.querySelector('input[name="audio-bitrate"]:checked');
    return Number(selected && selected.value) || 192;
  }

  async function resolveVideoUrl(rawUrl) {
    const response = await fetch('/api/video/resolve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: rawUrl }),
    });
    const data = await response.json().catch(function () { return null; });
    if (!response.ok || !data || !data.success) {
      const message = data && data.error && data.error.message;
      throw new Error(message || 'Facebook did not return a video stream for that link.');
    }
    return data;
  }

  function getSafeDownloadUrl(path) {
    try {
      const url = new URL(path, window.location.origin);
      if (url.origin !== window.location.origin || url.pathname !== '/api/download') return null;
      return url.href;
    } catch {
      return null;
    }
  }

  async function extractFromLink(rawUrl) {
    const data = await resolveVideoUrl(rawUrl);
    const stream = Array.isArray(data.media) ? data.media[0] : null;
    if (!stream) throw new Error('Facebook did not provide a downloadable video stream for this post.');
    if (Number(stream.sizeBytes) > MAX_BYTES) {
      throw new Error('This video is over the 100 MB browser conversion limit. Use a shorter video or a smaller file.');
    }
    const streamUrl = getSafeDownloadUrl(stream.downloadUrl);
    if (!streamUrl) throw new Error('The video link could not be prepared safely. Please paste the Facebook link again.');

    setProgress(8, 'Loading the video stream…');
    const mp3 = await window.InstaGrabAudio.extractAndEncodeFromStream(streamUrl, {
      bitrate: selectedBitrate,
      maxBytes: MAX_BYTES,
      onProgress(percent, message) {
        setProgress(percent, message);
      },
    });
    renderMp3(mp3, data.title || stream.filename || 'facebook-audio');
  }

  async function convertLocalFile(file) {
    if (!file || busy) return;
    if (file.size > MAX_BYTES) {
      showError('This file is over the 100 MB browser conversion limit. Choose a smaller file.');
      localInput.value = '';
      return;
    }
    setBusy(true);
    setProgress(5, 'Reading ' + file.name + '…');
    try {
      const mp3 = await window.InstaGrabAudio.convertLocalFileToMp3(file, {
        bitrate: selectedBitrate,
        onProgress(percent, message) {
          setProgress(percent, message);
        },
      });
      renderMp3(mp3, file.name);
    } catch (error) {
      showError(error.message || 'This file could not be converted.');
    } finally {
      localInput.value = '';
      setBusy(false);
    }
  }

  function setBusy(value) {
    busy = value;
    submit.disabled = value;
    if (localInput) localInput.disabled = value;
    submit.querySelector('span').textContent = value ? 'Working…' : 'Extract MP3';
  }

  form.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (busy) return;
    const url = input.value.trim();
    if (!url) {
      showError('Paste a Facebook video or Reel link first.');
      input.focus();
      return;
    }
    if (url.length > 2048) {
      showError('That link is too long. Copy the video link from Facebook and try again.');
      return;
    }

    setBusy(true);
    setProgress(3, 'Checking the Facebook link…');
    try {
      await extractFromLink(url);
    } catch (error) {
      showError(error.message || 'The audio could not be extracted from this video.');
    } finally {
      setBusy(false);
    }
  });

  input.addEventListener('input', updateClear);
  updateClear();
  form.addEventListener('change', function (event) {
    if (event.target && event.target.name === 'audio-bitrate') {
      selectedBitrate = getBitrate();
    }
  });

  paste.addEventListener('click', async function () {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        input.value = text.trim();
        updateClear();
        input.focus();
      }
    } catch {
      input.focus();
    }
  });

  clear.addEventListener('click', function () {
    input.value = '';
    result.replaceChildren();
    updateClear();
    input.focus();
  });

  if (localInput) {
    localInput.addEventListener('change', function () {
      convertLocalFile(localInput.files && localInput.files[0]);
    });
  }

  window.addEventListener('beforeunload', function () {
    if (activeBlobUrl) URL.revokeObjectURL(activeBlobUrl);
  });
})();
