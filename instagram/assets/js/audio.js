/**
 * FBviddl Client-Side Audio Extraction & Genuine MP3 Encoder
 *
 * Fetches the signed Reel stream directly (without loading any <video> player),
 * demuxes the audio track directly from the MP4 container in pure JavaScript,
 * decodes PCM via WebCodecs AudioDecoder / ADTS AAC Web Audio API (3-tier fallback),
 * and encodes genuine MPEG-1 Layer III (.mp3) using the bundled LAME encoder
 * (window.InstaGrabLame.Mp3Encoder) at 128, 192, 256, or 320 kbps.
 */

(function () {
  const SUPPORTED_BITRATES = [128, 192, 256, 320];

  const ADTS_SAMPLE_RATES = [
    96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350,
  ];

  function floatTo16BitPCM(float32Array) {
    const out = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i += 1) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // Pure-JS ISO-BMFF (MP4 / fMP4) Audio Track Demuxer & ADTS AAC Builder
  // ---------------------------------------------------------------------------

  function readAscii(bytes, offset, length) {
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += String.fromCharCode(bytes[offset + i]);
    }
    return out;
  }

  function findMp4Boxes(dv, bytes, start, end) {
    const boxes = [];
    let offset = start;
    while (offset + 8 <= end) {
      let size = dv.getUint32(offset);
      const type = readAscii(bytes, offset + 4, 4);
      let headerSize = 8;
      if (size === 1 && offset + 16 <= end) {
        const hi = dv.getUint32(offset + 8);
        const lo = dv.getUint32(offset + 12);
        size = hi * 4294967296 + lo;
        headerSize = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < headerSize || offset + size > end) break;
      boxes.push({
        type,
        start: offset,
        dataStart: offset + headerSize,
        end: offset + size,
      });
      offset += size;
    }
    return boxes;
  }

  function readUint64(dv, offset) {
    const hi = dv.getUint32(offset);
    const lo = dv.getUint32(offset + 4);
    return hi * 4294967296 + lo;
  }

  function readEsdsDescriptorLength(bytes, pos, end) {
    let len = 0;
    let p = pos;
    let count = 0;
    while (p < end && count < 4) {
      const b = bytes[p];
      p += 1;
      count += 1;
      len = (len << 7) | (b & 0x7f);
      if ((b & 0x80) === 0) break;
    }
    return { length: len, nextPos: p };
  }

  function extractAudioSpecificConfigFromEsds(bytes, dataStart, end) {
    // esds is a FullBox: 4 bytes version/flags, then ES_Descriptor (tag 0x03)
    let p = dataStart + 4;
    while (p + 2 < end) {
      const tag = bytes[p];
      p += 1;
      const { length, nextPos } = readEsdsDescriptorLength(bytes, p, end);
      p = nextPos;
      const descEnd = Math.min(end, p + length);

      if (tag === 0x03) {
        // ES_Descriptor: 2 bytes ES_ID + 1 byte flags
        if (p + 3 > descEnd) break;
        const flags = bytes[p + 2];
        p += 3;
        if (flags & 0x80) p += 2; // dependsOn_ES_ID
        if (flags & 0x40) {
          const urlLen = bytes[p] || 0;
          p += 1 + urlLen;
        }
        if (flags & 0x20) p += 2; // OCR_ES_Id
        // Continue scanning sub-descriptors inside ES_Descriptor
      } else if (tag === 0x04) {
        // DecoderConfigDescriptor: 13 bytes fixed header before DecoderSpecificInfo (tag 0x05)
        if (p + 13 > descEnd) break;
        p += 13;
        // Continue scanning sub-descriptors inside DecoderConfigDescriptor
      } else if (tag === 0x05) {
        // DecoderSpecificInfo = AudioSpecificConfig
        return bytes.slice(p, descEnd);
      } else {
        p = descEnd;
      }
    }
    return null;
  }

  function createBitReader(bytes) {
    let bitPos = 0;
    const totalBits = bytes.length * 8;
    return {
      read(n) {
        if (bitPos + n > totalBits) return 0;
        let val = 0;
        for (let i = 0; i < n; i += 1) {
          const byteIdx = bitPos >> 3;
          const bitIdx = 7 - (bitPos & 7);
          val = (val << 1) | ((bytes[byteIdx] >> bitIdx) & 1);
          bitPos += 1;
        }
        return val;
      },
      remaining() {
        return totalBits - bitPos;
      },
    };
  }

  function parseAudioSpecificConfig(ascBytes, fallbackSampleRate, fallbackChannels) {
    if (!ascBytes || ascBytes.length < 2) {
      const sr = fallbackSampleRate || 44100;
      const ch = fallbackChannels || 2;
      const srIdx = Math.max(0, ADTS_SAMPLE_RATES.indexOf(sr));
      return {
        audioObjectType: 2,
        coreAudioObjectType: 2,
        coreSamplingFreqIndex: srIdx,
        coreSampleRate: ADTS_SAMPLE_RATES[srIdx] || sr,
        outputSampleRate: sr,
        coreChannelConfig: Math.min(2, Math.max(1, ch)),
        outputChannels: Math.min(2, Math.max(1, ch)),
        codecString: 'mp4a.40.2',
      };
    }

    const br = createBitReader(ascBytes);
    let aot = br.read(5);
    if (aot === 31) {
      aot = 32 + br.read(6);
    }

    const srIdx = br.read(4);
    const coreSampleRate = srIdx === 15 ? br.read(24) : ADTS_SAMPLE_RATES[srIdx] || fallbackSampleRate || 44100;
    const chanCfg = br.read(4) || fallbackChannels || 2;

    let outputSampleRate = coreSampleRate;
    let coreAot = aot;
    let outputChannels = chanCfg;

    // HE-AAC v1 (SBR = 5) or HE-AAC v2 (PS = 29)
    if ((aot === 5 || aot === 29) && br.remaining() >= 9) {
      const extSrIdx = br.read(4);
      const extSampleRate = extSrIdx === 15 ? br.read(24) : ADTS_SAMPLE_RATES[extSrIdx] || coreSampleRate * 2;
      outputSampleRate = extSampleRate;
      let innerAot = br.read(5);
      if (innerAot === 31) innerAot = 32 + br.read(6);
      if (innerAot > 0) coreAot = innerAot;
      if (aot === 29 && outputChannels === 1) {
        outputChannels = 2; // Parametric Stereo outputs stereo from mono core
      }
    }

    let safeSrIdx = srIdx;
    if (safeSrIdx === 15 || safeSrIdx >= ADTS_SAMPLE_RATES.length) {
      const exactIdx = ADTS_SAMPLE_RATES.indexOf(coreSampleRate);
      safeSrIdx = exactIdx !== -1 ? exactIdx : 4; // fallback 44100 Hz
    }

    return {
      audioObjectType: aot,
      coreAudioObjectType: coreAot,
      coreSamplingFreqIndex: safeSrIdx,
      coreSampleRate,
      outputSampleRate: outputSampleRate || fallbackSampleRate || 44100,
      coreChannelConfig: Math.min(7, Math.max(1, chanCfg)),
      outputChannels: Math.min(2, Math.max(1, outputChannels || fallbackChannels || 2)),
      codecString: `mp4a.40.${aot}`,
    };
  }

  function extractSamplesFromStbl(dv, bytes, stblChildren) {
    const stsz = stblChildren.find((b) => b.type === 'stsz');
    const stsc = stblChildren.find((b) => b.type === 'stsc');
    const stco = stblChildren.find((b) => b.type === 'stco');
    const co64 = stblChildren.find((b) => b.type === 'co64');
    const stts = stblChildren.find((b) => b.type === 'stts');

    if (!stsz || !stsc || (!stco && !co64)) {
      return [];
    }

    const defaultSampleSize = dv.getUint32(stsz.dataStart + 4);
    const sampleCount = dv.getUint32(stsz.dataStart + 8);
    if (sampleCount === 0) return [];

    const sampleSizes = new Uint32Array(sampleCount);
    if (defaultSampleSize > 0) {
      sampleSizes.fill(defaultSampleSize);
    } else {
      for (let i = 0; i < sampleCount; i += 1) {
        sampleSizes[i] = dv.getUint32(stsz.dataStart + 12 + i * 4);
      }
    }

    // Parse chunk offsets (32-bit stco or 64-bit co64)
    const chunkOffsets = [];
    if (stco) {
      const chunkCount = dv.getUint32(stco.dataStart + 4);
      for (let i = 0; i < chunkCount; i += 1) {
        chunkOffsets.push(dv.getUint32(stco.dataStart + 8 + i * 4));
      }
    } else if (co64) {
      const chunkCount = dv.getUint32(co64.dataStart + 4);
      for (let i = 0; i < chunkCount; i += 1) {
        chunkOffsets.push(readUint64(dv, co64.dataStart + 8 + i * 8));
      }
    }

    // Parse sample-to-chunk table
    const stscCount = dv.getUint32(stsc.dataStart + 4);
    const stscEntries = [];
    for (let i = 0; i < stscCount; i += 1) {
      const base = stsc.dataStart + 8 + i * 12;
      stscEntries.push({
        firstChunk: dv.getUint32(base),
        samplesPerChunk: dv.getUint32(base + 4),
      });
    }

    // Parse sample durations from stts
    const sampleDurations = new Uint32Array(sampleCount);
    sampleDurations.fill(1024);
    if (stts) {
      const sttsCount = dv.getUint32(stts.dataStart + 4);
      let sIdx = 0;
      for (let i = 0; i < sttsCount && sIdx < sampleCount; i += 1) {
        const base = stts.dataStart + 8 + i * 8;
        const count = dv.getUint32(base);
        const delta = dv.getUint32(base + 4);
        for (let k = 0; k < count && sIdx < sampleCount; k += 1) {
          sampleDurations[sIdx] = delta || 1024;
          sIdx += 1;
        }
      }
    }

    const samples = [];
    let sampleIndex = 0;
    let dts = 0;

    for (let chunkIdx = 0; chunkIdx < chunkOffsets.length && sampleIndex < sampleCount; chunkIdx += 1) {
      const oneBasedChunk = chunkIdx + 1;
      let samplesInThisChunk = 1;
      for (let e = 0; e < stscEntries.length; e += 1) {
        if (stscEntries[e].firstChunk <= oneBasedChunk) {
          samplesInThisChunk = stscEntries[e].samplesPerChunk;
        } else {
          break;
        }
      }

      let offset = chunkOffsets[chunkIdx];
      for (let s = 0; s < samplesInThisChunk && sampleIndex < sampleCount; s += 1) {
        const size = sampleSizes[sampleIndex];
        const duration = sampleDurations[sampleIndex];
        if (size > 0 && offset + size <= bytes.length) {
          samples.push({ offset, size, dts, duration });
        }
        offset += size;
        dts += duration;
        sampleIndex += 1;
      }
    }

    return samples;
  }

  function extractSamplesFromFragments(dv, bytes, topBoxes, targetTrackId) {
    const samples = [];
    let dts = 0;

    for (const box of topBoxes) {
      if (box.type !== 'moof') continue;
      const moofChildren = findMp4Boxes(dv, bytes, box.dataStart, box.end);
      for (const traf of moofChildren) {
        if (traf.type !== 'traf') continue;
        const trafChildren = findMp4Boxes(dv, bytes, traf.dataStart, traf.end);
        const tfhd = trafChildren.find((b) => b.type === 'tfhd');
        if (!tfhd) continue;

        const tfhdFlags = dv.getUint32(tfhd.dataStart) & 0xffffff;
        const trackId = dv.getUint32(tfhd.dataStart + 4);
        if (trackId !== targetTrackId) continue;

        let p = tfhd.dataStart + 8;
        let baseDataOffset = box.start;
        let defaultDuration = 1024;
        let defaultSize = 0;

        if (tfhdFlags & 0x000001) {
          baseDataOffset = readUint64(dv, p);
          p += 8;
        }
        if (tfhdFlags & 0x000002) p += 4; // sample_description_index
        if (tfhdFlags & 0x000008) {
          defaultDuration = dv.getUint32(p);
          p += 4;
        }
        if (tfhdFlags & 0x000010) {
          defaultSize = dv.getUint32(p);
          p += 4;
        }

        const truns = trafChildren.filter((b) => b.type === 'trun');
        let runningOffset = baseDataOffset;
        for (const trun of truns) {
          const trunFlags = dv.getUint32(trun.dataStart) & 0xffffff;
          const sampleCount = dv.getUint32(trun.dataStart + 4);
          let tp = trun.dataStart + 8;
          if (trunFlags & 0x000001) {
            const dataOffset = dv.getInt32(tp);
            runningOffset = baseDataOffset + dataOffset;
            tp += 4;
          }
          if (trunFlags & 0x000004) tp += 4; // first_sample_flags

          for (let i = 0; i < sampleCount; i += 1) {
            let duration = defaultDuration;
            let size = defaultSize;
            if (trunFlags & 0x000100) {
              duration = dv.getUint32(tp);
              tp += 4;
            }
            if (trunFlags & 0x000200) {
              size = dv.getUint32(tp);
              tp += 4;
            }
            if (trunFlags & 0x000400) tp += 4; // sample_flags
            if (trunFlags & 0x000800) tp += 4; // composition_time_offset

            if (size > 0 && runningOffset >= 0 && runningOffset + size <= bytes.length) {
              samples.push({ offset: runningOffset, size, dts, duration });
            }
            runningOffset += size;
            dts += duration;
          }
        }
      }
    }

    return samples;
  }

  /**
   * Parses an ISO-BMFF MP4 ArrayBuffer and extracts the audio track descriptor + raw sample locations.
   * Returns { isMp4: false } for non-MP4 files (e.g. WAV/MP3/WebM),
   * { isMp4: true, hasAudioTrack: false } for silent MP4 videos,
   * or { isMp4: true, hasAudioTrack: true, ... } with extracted audio metadata and samples.
   */
  function parseMp4AudioTrack(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    if (bytes.length < 16) return { isMp4: false };
    const dv = new DataView(arrayBuffer);

    const topBoxes = findMp4Boxes(dv, bytes, 0, bytes.length);
    const hasFtyp = topBoxes.some((b) => b.type === 'ftyp');
    const moov = topBoxes.find((b) => b.type === 'moov');
    if (!hasFtyp || !moov) {
      return { isMp4: false };
    }

    const moovChildren = findMp4Boxes(dv, bytes, moov.dataStart, moov.end);
    const traks = moovChildren.filter((b) => b.type === 'trak');

    for (const trak of traks) {
      const trakChildren = findMp4Boxes(dv, bytes, trak.dataStart, trak.end);
      const tkhd = trakChildren.find((b) => b.type === 'tkhd');
      const mdia = trakChildren.find((b) => b.type === 'mdia');
      if (!mdia) continue;

      const mdiaChildren = findMp4Boxes(dv, bytes, mdia.dataStart, mdia.end);
      const hdlr = mdiaChildren.find((b) => b.type === 'hdlr');
      if (!hdlr || hdlr.dataStart + 12 > hdlr.end) continue;

      const handlerType = readAscii(bytes, hdlr.dataStart + 8, 4);
      if (handlerType !== 'soun') continue;

      let trackId = 1;
      if (tkhd) {
        const tkhdVer = bytes[tkhd.dataStart];
        trackId = tkhdVer === 1 ? dv.getUint32(tkhd.dataStart + 20) : dv.getUint32(tkhd.dataStart + 12);
      }

      let timescale = 44100;
      const mdhd = mdiaChildren.find((b) => b.type === 'mdhd');
      if (mdhd) {
        const mdhdVer = bytes[mdhd.dataStart];
        timescale = mdhdVer === 1 ? dv.getUint32(mdhd.dataStart + 20) : dv.getUint32(mdhd.dataStart + 12);
      }

      const minf = mdiaChildren.find((b) => b.type === 'minf');
      if (!minf) continue;
      const stbl = findMp4Boxes(dv, bytes, minf.dataStart, minf.end).find((b) => b.type === 'stbl');
      if (!stbl) continue;

      const stblChildren = findMp4Boxes(dv, bytes, stbl.dataStart, stbl.end);
      const stsd = stblChildren.find((b) => b.type === 'stsd');
      if (!stsd || stsd.dataStart + 16 > stsd.end) continue;

      const entryStart = stsd.dataStart + 8;
      const entrySize = dv.getUint32(entryStart);
      const entryEnd = Math.min(stsd.end, entryStart + entrySize);
      const codecFourcc = readAscii(bytes, entryStart + 4, 4);

      const entryVersion = dv.getUint16(entryStart + 16);
      const stsdChannels = dv.getUint16(entryStart + 24) || 2;
      const stsdSampleRate = (dv.getUint32(entryStart + 32) >>> 16) || timescale || 44100;
      const audioHeaderLen = entryVersion === 1 ? 52 : entryVersion === 2 ? 72 : 36;

      let ascBytes = null;
      if (entryStart + audioHeaderLen < entryEnd) {
        const codecChildren = findMp4Boxes(dv, bytes, entryStart + audioHeaderLen, entryEnd);
        const esds = codecChildren.find((b) => b.type === 'esds');
        if (esds) {
          ascBytes = extractAudioSpecificConfigFromEsds(bytes, esds.dataStart, esds.end);
        }
      }

      let samples = extractSamplesFromStbl(dv, bytes, stblChildren);
      if (samples.length === 0) {
        samples = extractSamplesFromFragments(dv, bytes, topBoxes, trackId);
      }

      if (samples.length === 0) {
        continue;
      }

      const ascInfo =
        codecFourcc === 'mp4a'
          ? parseAudioSpecificConfig(ascBytes, stsdSampleRate, stsdChannels)
          : {
              audioObjectType: 0,
              coreAudioObjectType: 0,
              coreSamplingFreqIndex: 4,
              coreSampleRate: stsdSampleRate,
              outputSampleRate: stsdSampleRate,
              coreChannelConfig: stsdChannels,
              outputChannels: Math.min(2, Math.max(1, stsdChannels)),
              codecString: codecFourcc === 'Opus' ? 'opus' : codecFourcc,
            };

      return {
        isMp4: true,
        hasAudioTrack: true,
        codecFourcc,
        timescale: timescale || ascInfo.outputSampleRate || 44100,
        audioSpecificConfig: ascBytes,
        ...ascInfo,
        samples,
        bytes,
      };
    }

    return { isMp4: true, hasAudioTrack: false };
  }

  /**
   * Wraps raw MP4 AAC samples in standard 7-byte ADTS headers, producing a standalone
   * pure-audio .aac ArrayBuffer completely free of any video track.
   */
  function buildAdtsFromMp4Track(track) {
    if (!track || track.codecFourcc !== 'mp4a' || !track.samples || track.samples.length === 0) {
      return null;
    }

    let totalBytes = 0;
    for (let i = 0; i < track.samples.length; i += 1) {
      totalBytes += track.samples[i].size + 7;
    }

    const out = new Uint8Array(totalBytes);
    // ADTS 2-bit profile: 0=Main, 1=AAC-LC (used for AAC-LC & HE-AAC SBR/PS), 2=SSR, 3=LTP
    const coreAot = track.coreAudioObjectType >= 1 && track.coreAudioObjectType <= 4 ? track.coreAudioObjectType : 2;
    const adtsProfile = (coreAot - 1) & 0x03;
    const freqIdx = track.coreSamplingFreqIndex & 0x0f;
    const chanCfg = track.coreChannelConfig & 0x07;

    let pos = 0;
    for (let i = 0; i < track.samples.length; i += 1) {
      const sample = track.samples[i];
      const frameLen = sample.size + 7;

      out[pos] = 0xff;
      out[pos + 1] = 0xf1; // MPEG-4, layer 0, no CRC
      out[pos + 2] = (adtsProfile << 6) | (freqIdx << 2) | ((chanCfg >> 2) & 0x01);
      out[pos + 3] = ((chanCfg & 0x03) << 6) | ((frameLen >> 11) & 0x03);
      out[pos + 4] = (frameLen >> 3) & 0xff;
      out[pos + 5] = ((frameLen & 0x07) << 5) | 0x1f;
      out[pos + 6] = 0xfc;

      out.set(track.bytes.subarray(sample.offset, sample.offset + sample.size), pos + 7);
      pos += frameLen;
    }

    return out.buffer;
  }

  // ---------------------------------------------------------------------------
  // 3-Tier Pure-Browser Audio Decoder (Zero <video> Elements)
  // ---------------------------------------------------------------------------

  function extractChannelFloatsFromAudioData(audioData) {
    const frames = audioData.numberOfFrames;
    const channels = Math.min(2, audioData.numberOfChannels || 1);
    const fmt = audioData.format || 'f32-planar';

    const left = new Float32Array(frames);
    const right = channels === 2 ? new Float32Array(frames) : null;

    if (fmt === 'f32-planar') {
      audioData.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
      if (right) audioData.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
      return { left, right, channels, sampleRate: audioData.sampleRate };
    }

    if (fmt === 'f32') {
      const interleaved = new Float32Array(frames * audioData.numberOfChannels);
      audioData.copyTo(interleaved, { planeIndex: 0 });
      const stride = audioData.numberOfChannels;
      for (let i = 0; i < frames; i += 1) {
        left[i] = interleaved[i * stride];
        if (right) right[i] = interleaved[i * stride + 1];
      }
      return { left, right, channels, sampleRate: audioData.sampleRate };
    }

    if (fmt === 's16-planar') {
      const l16 = new Int16Array(frames);
      audioData.copyTo(l16, { planeIndex: 0 });
      for (let i = 0; i < frames; i += 1) left[i] = l16[i] / 32768;
      if (right) {
        const r16 = new Int16Array(frames);
        audioData.copyTo(r16, { planeIndex: 1 });
        for (let i = 0; i < frames; i += 1) right[i] = r16[i] / 32768;
      }
      return { left, right, channels, sampleRate: audioData.sampleRate };
    }

    if (fmt === 's16') {
      const interleaved = new Int16Array(frames * audioData.numberOfChannels);
      audioData.copyTo(interleaved, { planeIndex: 0 });
      const stride = audioData.numberOfChannels;
      for (let i = 0; i < frames; i += 1) {
        left[i] = interleaved[i * stride] / 32768;
        if (right) right[i] = interleaved[i * stride + 1] / 32768;
      }
      return { left, right, channels, sampleRate: audioData.sampleRate };
    }

    // Request f32-planar conversion for any other sample format (s32, u8, etc.)
    audioData.copyTo(left, { planeIndex: 0, format: 'f32-planar' });
    if (right) audioData.copyTo(right, { planeIndex: 1, format: 'f32-planar' });
    return { left, right, channels, sampleRate: audioData.sampleRate };
  }

  /**
   * Tier 1: Direct WebCodecs AudioDecoder for MP4 AAC / HE-AAC / Opus samples.
   * Decodes full SBR stereo fidelity in milliseconds without touching AudioContext.decodeAudioData.
   */
  async function decodeWithWebCodecs(track) {
    if (typeof window.AudioDecoder !== 'function' || typeof window.EncodedAudioChunk !== 'function') {
      return null;
    }

    const candidateConfigs = [];
    const baseConfig = {
      codec: track.codecString,
      sampleRate: track.outputSampleRate || track.coreSampleRate || 44100,
      numberOfChannels: track.outputChannels || 2,
    };
    if (track.audioSpecificConfig && track.audioSpecificConfig.length > 0) {
      candidateConfigs.push({ ...baseConfig, description: track.audioSpecificConfig });
    }
    candidateConfigs.push(baseConfig);
    if (track.codecFourcc === 'mp4a' && track.codecString !== 'mp4a.40.2') {
      candidateConfigs.push({
        codec: 'mp4a.40.2',
        sampleRate: track.coreSampleRate || 44100,
        numberOfChannels: track.coreChannelConfig || 2,
        ...(track.audioSpecificConfig ? { description: track.audioSpecificConfig } : {}),
      });
    }

    let chosenConfig = null;
    for (const cfg of candidateConfigs) {
      try {
        const support = await window.AudioDecoder.isConfigSupported(cfg);
        if (support && support.supported) {
          chosenConfig = support.config || cfg;
          break;
        }
      } catch {
        // Try next candidate config
      }
    }

    if (!chosenConfig) return null;

    const leftChunks = [];
    const rightChunks = [];
    let totalFrames = 0;
    let outChannels = 1;
    let outSampleRate = chosenConfig.sampleRate || 44100;
    let decodeError = null;

    const decoder = new window.AudioDecoder({
      output(audioData) {
        try {
          const extracted = extractChannelFloatsFromAudioData(audioData);
          outChannels = Math.max(outChannels, extracted.channels);
          outSampleRate = extracted.sampleRate || outSampleRate;
          leftChunks.push(extracted.left);
          if (extracted.right) rightChunks.push(extracted.right);
          totalFrames += extracted.left.length;
        } catch (err) {
          decodeError = err;
        } finally {
          audioData.close();
        }
      },
      error(err) {
        decodeError = err;
      },
    });

    try {
      decoder.configure(chosenConfig);
      const scaleToMicros = 1_000_000 / (track.timescale || outSampleRate || 44100);

      for (let i = 0; i < track.samples.length; i += 1) {
        if (decodeError) break;
        const s = track.samples[i];
        const chunkData = track.bytes.subarray(s.offset, s.offset + s.size);
        decoder.decode(
          new window.EncodedAudioChunk({
            type: 'key',
            timestamp: Math.round(s.dts * scaleToMicros),
            duration: Math.round(s.duration * scaleToMicros),
            data: chunkData,
          })
        );
      }

      await decoder.flush();
    } catch {
      try {
        decoder.close();
      } catch {
        // Ignore
      }
      return null;
    }

    try {
      decoder.close();
    } catch {
      // Ignore
    }

    if (decodeError || totalFrames === 0) return null;

    const mergedLeft = new Float32Array(totalFrames);
    let offset = 0;
    for (let i = 0; i < leftChunks.length; i += 1) {
      mergedLeft.set(leftChunks[i], offset);
      offset += leftChunks[i].length;
    }

    let mergedRight = null;
    if (outChannels === 2 && rightChunks.length === leftChunks.length) {
      mergedRight = new Float32Array(totalFrames);
      let rOff = 0;
      for (let i = 0; i < rightChunks.length; i += 1) {
        mergedRight.set(rightChunks[i], rOff);
        rOff += rightChunks[i].length;
      }
    } else {
      outChannels = 1;
    }

    return {
      channels: outChannels,
      sampleRate: outSampleRate,
      durationSeconds: totalFrames / outSampleRate,
      leftPcm: floatTo16BitPCM(mergedLeft),
      rightPcm: mergedRight ? floatTo16BitPCM(mergedRight) : null,
    };
  }

  function resampleInt16Linear(pcm, fromRate, toRate) {
    if (!pcm || fromRate === toRate) return pcm;
    const ratio = fromRate / toRate;
    const outLen = Math.max(1, Math.round(pcm.length / ratio));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const srcPos = i * ratio;
      const idx = Math.floor(srcPos);
      const frac = srcPos - idx;
      const s0 = pcm[idx] || 0;
      const s1 = pcm[Math.min(idx + 1, pcm.length - 1)] || s0;
      out[i] = Math.round(s0 + (s1 - s0) * frac);
    }
    return out;
  }

  function ensureMpeg1SampleRate(decoded) {
    // MPEG-1 Layer III supports 32000, 44100, and 48000 Hz (required for 192/256/320 kbps).
    if (!decoded || decoded.sampleRate >= 32000) return decoded;
    const targetRate = 44100;
    return {
      ...decoded,
      sampleRate: targetRate,
      leftPcm: resampleInt16Linear(decoded.leftPcm, decoded.sampleRate, targetRate),
      rightPcm: decoded.rightPcm ? resampleInt16Linear(decoded.rightPcm, decoded.sampleRate, targetRate) : null,
    };
  }

  /**
   * Helper: Decode an ArrayBuffer via Web Audio API AudioContext.decodeAudioData.
   */
  async function decodeWithWebAudio(arrayBuffer) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;

    let audioCtx;
    try {
      audioCtx = new AudioCtx({ sampleRate: 44100 });
    } catch {
      audioCtx = new AudioCtx();
    }

    try {
      const bufferCopy = arrayBuffer.slice(0);
      const audioBuffer = await audioCtx.decodeAudioData(bufferCopy);
      const channels = Math.min(2, audioBuffer.numberOfChannels || 1);
      const sampleRate = audioBuffer.sampleRate || 44100;
      const leftPcm = floatTo16BitPCM(audioBuffer.getChannelData(0));
      const rightPcm = channels === 2 ? floatTo16BitPCM(audioBuffer.getChannelData(1)) : null;

      return ensureMpeg1SampleRate({
        channels,
        sampleRate,
        durationSeconds: audioBuffer.duration,
        leftPcm,
        rightPcm,
      });
    } catch {
      return null;
    } finally {
      try {
        await audioCtx.close();
      } catch {
        // Ignore close error
      }
    }
  }

  /**
   * Decodes an MP4 or audio ArrayBuffer into raw 16-bit PCM channels using a 3-tier pure-audio pipeline:
   * 1. Pure-JS MP4 audio demux -> WebCodecs AudioDecoder (full HE-AAC/AAC-LC/Opus quality)
   * 2. Pure-JS MP4 audio demux -> standalone ADTS .aac -> AudioContext.decodeAudioData
   * 3. Direct AudioContext.decodeAudioData (for WAV/MP3/OGG/WebM/etc.)
   * 4. If all browser decoders lack AAC codec support, returns the demuxed pure ADTS .aac track directly.
   */
  async function decodeOrFallbackAudio(arrayBuffer, onProgress = () => {}) {
    onProgress(40, 'Extracting audio track...');

    const mp4Track = parseMp4AudioTrack(arrayBuffer);

    if (mp4Track.isMp4 && !mp4Track.hasAudioTrack) {
      throw new Error('This Instagram Reel does not contain an audio track (it was uploaded without sound).');
    }

    let adtsBuffer = null;

    if (mp4Track.isMp4 && mp4Track.hasAudioTrack) {
      onProgress(44, 'Decoding audio track...');

      // Tier 1: WebCodecs AudioDecoder (handles HE-AAC v1/v2, AAC-LC, Opus directly from MP4 samples)
      const webCodecsDecoded = await decodeWithWebCodecs(mp4Track);
      if (webCodecsDecoded) {
        return { kind: 'pcm', decoded: ensureMpeg1SampleRate(webCodecsDecoded) };
      }

      // Tier 2: Pure audio ADTS .aac stream -> AudioContext.decodeAudioData (zero video track interference)
      adtsBuffer = buildAdtsFromMp4Track(mp4Track);
      if (adtsBuffer) {
        const adtsDecoded = await decodeWithWebAudio(adtsBuffer);
        if (adtsDecoded) {
          return { kind: 'pcm', decoded: adtsDecoded };
        }
      }
    }

    // Tier 3: Direct Web Audio decode (for local MP3/WAV/OGG/WebM or fallback)
    onProgress(46, 'Decoding audio track...');
    const directDecoded = await decodeWithWebAudio(arrayBuffer);
    if (directDecoded) {
      return { kind: 'pcm', decoded: directDecoded };
    }

    // Tier 4: Browser lacks AAC codec (e.g. open-source Chromium without proprietary codecs) —
    // still deliver the demuxed pure-audio ADTS .aac track directly without video!
    if (adtsBuffer && mp4Track && mp4Track.hasAudioTrack) {
      onProgress(100, 'Extracted original AAC audio track.');
      const totalTicks = mp4Track.samples.reduce((sum, s) => sum + (s.duration || 1024), 0);
      const durationSeconds = totalTicks > 0 ? totalTicks / (mp4Track.timescale || 44100) : null;
      const blob = new Blob([adtsBuffer], { type: 'audio/aac' });
      return {
        kind: 'aac_fallback',
        result: {
          blob,
          sizeBytes: blob.size,
          durationSeconds,
          sampleRate: mp4Track.outputSampleRate || 44100,
          channels: mp4Track.outputChannels || 2,
          bitrate: null,
          format: 'aac',
          extension: 'aac',
          mimeType: 'audio/aac',
          note: 'Your browser does not include a built-in AAC decoder for MP3 transcoding, so FBviddl extracted the pure original AAC audio track directly without video.',
          decoded: null,
        },
      };
    }

    throw new Error(
      'Could not decode the audio codec in this Reel inside your current browser. Try Chrome, Edge, or Safari, or download the Reel MP4 directly.'
    );
  }

  /**
   * Encodes pre-decoded 16-bit PCM channels into a genuine MP3 Blob at the chosen bitrate.
   */
  async function encodePcmToMp3(decoded, options = {}) {
    const requestedBitrate = Number(options.bitrate) || 192;
    const bitrate = SUPPORTED_BITRATES.includes(requestedBitrate) ? requestedBitrate : 192;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};

    if (!window.InstaGrabLame || typeof window.InstaGrabLame.Mp3Encoder !== 'function') {
      throw new Error('The browser MP3 encoder failed to load. Please refresh the page and try again.');
    }

    const { channels, sampleRate, durationSeconds, leftPcm, rightPcm } = decoded;
    onProgress(50, `Encoding MP3 at ${bitrate} kbps...`);

    const encoder = new window.InstaGrabLame.Mp3Encoder(channels, sampleRate, bitrate);
    const blockSize = 1152;
    const mp3Chunks = [];
    const totalSamples = leftPcm.length;

    for (let offset = 0; offset < totalSamples; offset += blockSize) {
      const leftSlice = leftPcm.subarray(offset, offset + blockSize);
      const mp3Buf =
        channels === 2 && rightPcm
          ? encoder.encodeBuffer(leftSlice, rightPcm.subarray(offset, offset + blockSize))
          : encoder.encodeBuffer(leftSlice);

      if (mp3Buf && mp3Buf.length > 0) {
        mp3Chunks.push(new Uint8Array(mp3Buf.buffer, mp3Buf.byteOffset, mp3Buf.byteLength));
      }

      if ((offset / blockSize) % 80 === 0) {
        const pct = 50 + Math.round((offset / totalSamples) * 46);
        onProgress(Math.min(96, pct), `Encoding MP3 at ${bitrate} kbps (${Math.min(96, pct)}%)...`);
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }

    const endBuf = encoder.flush();
    if (endBuf && endBuf.length > 0) {
      mp3Chunks.push(new Uint8Array(endBuf.buffer, endBuf.byteOffset, endBuf.byteLength));
    }

    onProgress(100, 'MP3 ready for download.');

    const blob = new Blob(mp3Chunks, { type: 'audio/mpeg' });
    return {
      blob,
      sizeBytes: blob.size,
      durationSeconds,
      sampleRate,
      channels,
      bitrate,
      format: 'mp3',
      extension: 'mp3',
      mimeType: 'audio/mpeg',
      decoded,
    };
  }

  /**
   * Streams the signed Reel audio source with real download progress reporting.
   */
  async function fetchStreamArrayBuffer(
    streamUrl,
    onProgress = () => {},
    maxBytes = 100 * 1024 * 1024
  ) {
    onProgress(10, 'Fetching video for audio extraction...');

    const response = await fetch(streamUrl, {
      method: 'GET',
      credentials: 'omit',
    });

    if (!response.ok) {
      let errMsg = `Failed to fetch Reel audio stream (HTTP ${response.status}).`;
      try {
        const errJson = await response.json();
        if (errJson && errJson.error && errJson.error.message) {
          errMsg = errJson.error.message;
        }
      } catch {
        // Fallback message
      }
      throw new Error(errMsg);
    }

    const totalBytes = Number.parseInt(response.headers.get('Content-Length') || '', 10) || 0;
    if (totalBytes > maxBytes) {
      try {
        await response.body?.cancel();
      } catch {
        // ignore
      }
      throw new Error('This video is over the 100 MB in-browser conversion limit.');
    }
    if (!response.body || typeof response.body.getReader !== 'function') {
      const buf = await response.arrayBuffer();
      if (!buf || buf.byteLength === 0) throw new Error('The returned media stream was empty.');
      if (buf.byteLength > maxBytes) {
        throw new Error('This video is over the 100 MB in-browser conversion limit.');
      }
      return buf;
    }

    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        received += value.byteLength;
        if (received > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore
          }
          throw new Error('This video is over the 100 MB in-browser conversion limit.');
        }
        chunks.push(value);
        if (totalBytes > 0) {
          const dlPct = 10 + Math.round((received / totalBytes) * 28);
          const mbRecv = (received / (1024 * 1024)).toFixed(1);
          const mbTot = (totalBytes / (1024 * 1024)).toFixed(1);
          onProgress(Math.min(38, dlPct), `Downloading audio data (${mbRecv} / ${mbTot} MB)...`);
        }
      }
    }

    if (received === 0) {
      throw new Error('The returned media stream was empty.');
    }

    const merged = new Uint8Array(received);
    let pos = 0;
    for (const chunk of chunks) {
      merged.set(chunk, pos);
      pos += chunk.byteLength;
    }
    return merged.buffer;
  }

  /**
   * Fetches a signed CORS-enabled Reel stream directly and converts it straight to MP3.
   */
  async function extractAndEncodeFromStream(streamUrl, options = {}) {
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    const maxBytes =
      Number.isFinite(options.maxBytes) && options.maxBytes > 0
        ? Math.min(options.maxBytes, 100 * 1024 * 1024)
        : 100 * 1024 * 1024;
    const arrayBuffer = await fetchStreamArrayBuffer(streamUrl, onProgress, maxBytes);
    const outcome = await decodeOrFallbackAudio(arrayBuffer, onProgress);
    if (outcome.kind === 'aac_fallback') {
      return outcome.result;
    }
    return encodePcmToMp3(outcome.decoded, options);
  }

  /**
   * Converts a user-selected local MP4/M4A/WAV/WebM Reel file directly into MP3 in the browser.
   */
  async function convertLocalFileToMp3(file, options = {}) {
    if (!file) {
      throw new Error('Please choose a video or audio file first.');
    }
    const maxBytes = 100 * 1024 * 1024;
    if (file.size > maxBytes) {
      throw new Error('File exceeds the 100 MB in-browser conversion limit.');
    }
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    onProgress(15, `Reading ${file.name}...`);
    const arrayBuffer = await file.arrayBuffer();
    const outcome = await decodeOrFallbackAudio(arrayBuffer, onProgress);
    if (outcome.kind === 'aac_fallback') {
      return outcome.result;
    }
    return encodePcmToMp3(outcome.decoded, options);
  }

  window.InstaGrabAudio = {
    SUPPORTED_BITRATES,
    parseMp4AudioTrack,
    buildAdtsFromMp4Track,
    encodePcmToMp3,
    extractAndEncodeFromStream,
    convertLocalFileToMp3,
  };
})();
