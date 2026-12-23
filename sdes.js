// SPDX-License-Identifier: GPL-3.0-only
// SDES tool core: the FM-1's SDES store (see firmware/src/trkstore.c), the sample pool and song formats, WAV -> BRR,
// and the transfer client (the SDX commands of firmware/src/editor_sdes.c). No page code here: the page and the tests use it.

export const SEC = 4096, NSEC = 61, NIDX = 4, DATA = 4080, STREAMS = 10, MAXSEC = 16;
export const ID_POOL = 8, ID_SETTINGS = 9, MAX_SONGS = 8;
export const ARENA = 61440;                       // the most BRR data the sample memory holds, in bytes
const MAGIC_IDX = 0x53444958, MAGIC_SEC = 0x53445343;

// ---------------------------------------------------------------- bytes
const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16 | b[o + 3] << 24) >>> 0;
const w32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >>> 8) & 255; b[o + 2] = (v >>> 16) & 255; b[o + 3] = (v >>> 24) & 255; };
const u16 = (b, o) => b[o] | b[o + 1] << 8;
const i16 = (b, o) => (u16(b, o) << 16) >> 16;
const w16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = (v >> 8) & 255; };

const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(bytes, crc = 0) {           // zlib's; pass the result back in to carry on
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_T[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return ~c >>> 0;
}

// ---------------------------------------------------------------- the store (a port of trkstore.c's layout)
// sector 0..3: four copies of the index in turn (header at 0: magic, seq, len, crc; the index at 256); sectors 4..60: stream sectors,
// each with a 16-byte header (magic, crc of its data, length, stream id, chunk number) and up to 4080 bytes.
export function parseStore(image) {
  if (image.length !== NSEC * SEC) throw new Error("The store image must be " + NSEC * SEC + " bytes");
  let best = null;
  for (let c = 0; c < NIDX; c++) {
    const o = c * SEC;
    if (u32(image, o) !== MAGIC_IDX || u32(image, o + 8) !== 284) continue;
    const idx = image.subarray(o + 256, o + 256 + 284);
    if (crc32(idx) !== u32(image, o + 12)) continue;
    const seq = u32(image, o + 4);
    if (!best || ((seq - best.seq) | 0) > 0) best = { seq, idx, copy: c };
  }
  const out = { streams: new Map(), seq: best ? best.seq : 0, problems: [], empty: !best, usedSectors: NIDX };
  if (!best) return out;
  for (let id = 0; id < STREAMS; id++) {
    const e = 4 + id * 28, bytes = u32(best.idx, e), crc = u32(best.idx, e + 4), nsec = best.idx[e + 8];
    if (!bytes) continue;
    const data = new Uint8Array(bytes); let got = 0, ok = nsec > 0 && nsec <= MAXSEC;
    for (let j = 0; ok && j < nsec; j++) {
      const s = best.idx[e + 9 + j];
      if (s < NIDX || s >= NSEC) { ok = false; break; }
      const o = s * SEC;
      const len = u16(image, o + 8);
      if (u32(image, o) !== MAGIC_SEC || image[o + 10] !== id || image[o + 11] !== j || len > DATA || got + len > bytes) { ok = false; break; }
      const chunk = image.subarray(o + 16, o + 16 + len);
      if (crc32(chunk) !== u32(image, o + 4)) { ok = false; break; }
      data.set(chunk, got); got += len;
    }
    out.usedSectors += nsec;
    if (ok && got === bytes && crc32(data) === crc) out.streams.set(id, data);
    else out.problems.push("stream " + id + " is damaged");
  }
  return out;
}

export function buildStore(streams, seq = 1) {      // streams: Map or object id -> Uint8Array; the image of the 61 sectors
  const image = new Uint8Array(NSEC * SEC).fill(0xFF);
  const idx = new Uint8Array(284);
  let next = NIDX;
  const ids = [...(streams instanceof Map ? streams.keys() : Object.keys(streams).map(Number))].sort((a, b) => a - b);
  for (const id of ids) {
    const data = streams instanceof Map ? streams.get(id) : streams[id];
    if (!data || !data.length) continue;
    if (id < 0 || id >= STREAMS) throw new Error("bad stream id " + id);
    const nsec = Math.ceil(data.length / DATA);
    if (nsec > MAXSEC) throw new Error("stream " + id + " is too big (" + data.length + " bytes)");
    if (next + nsec > NSEC) throw new Error("the cartridge does not fit in the device's flash (" + (next + nsec - NIDX) + " sectors needed, " + (NSEC - NIDX) + " available)");
    const e = 4 + id * 28;
    w32(idx, e, data.length); w32(idx, e + 4, crc32(data)); idx[e + 8] = nsec;
    for (let j = 0; j < nsec; j++) {
      const chunk = data.subarray(j * DATA, Math.min(data.length, (j + 1) * DATA)), s = next++, o = s * SEC;
      w32(image, o, MAGIC_SEC); w32(image, o + 4, crc32(chunk)); w16(image, o + 8, chunk.length); image[o + 10] = id; image[o + 11] = j;
      image.fill(0, o + 12, o + 16); image.set(chunk, o + 16);
      idx[e + 9 + j] = s;
    }
  }
  idx[0] = next - NIDX >= NSEC - NIDX ? 0 : next - NIDX;       // the allocation hint: the next free sector, in turn
  w32(image, 0, MAGIC_IDX); w32(image, 4, seq); w32(image, 8, 284); w32(image, 12, crc32(idx)); image.set(idx, 256);
  return image;
}

// ---------------------------------------------------------------- the sample pool (stream 8, version 2) and the settings (stream 9)
export function parsePool(b) {
  if (b[0] !== 2) throw new Error(b[0] === 1 ? "This cartridge was made by an older version (its samples cannot be read). Import samples again." : "Not a sample pool");
  const n = b[1], samples = []; let pos = 2 + n * 20;
  for (let i = 0; i < n; i++) {
    const o = 2 + i * 20, len = b[o] | b[o + 1] << 8 | b[o + 2] << 16;
    let name = ""; for (let k = 0; k < 8; k++) { const c = b[o + 12 + k]; if (!c) break; name += String.fromCharCode(c); }
    samples.push({ name, len, lp: i16(b, o + 3), root: i16(b, o + 5), cents: i16(b, o + 7), ratio: b[o + 9] | b[o + 10] << 8 | b[o + 11] << 16, brr: null });
  }
  for (const s of samples) { s.brr = b.slice(pos, pos + s.len); pos += s.len; }
  if (pos !== b.length) throw new Error("The sample pool has the wrong length");
  return samples;
}
export function buildPool(samples) {
  let total = 2 + samples.length * 20; for (const s of samples) total += s.brr.length;
  if (samples.length > 32) throw new Error("At most 32 samples");
  const b = new Uint8Array(total); b[0] = 2; b[1] = samples.length;
  samples.forEach((s, i) => {
    const o = 2 + i * 20, len = s.brr.length;
    b[o] = len & 255; b[o + 1] = (len >> 8) & 255; b[o + 2] = len >> 16;
    w16(b, o + 3, s.lp); w16(b, o + 5, s.root); w16(b, o + 7, s.cents);
    b[o + 9] = s.ratio & 255; b[o + 10] = (s.ratio >> 8) & 255; b[o + 11] = s.ratio >> 16;
    const nm = cleanName(s.name); for (let k = 0; k < 8; k++) b[o + 12 + k] = k < nm.length ? nm.charCodeAt(k) : 0;
  });
  let pos = 2 + samples.length * 20; for (const s of samples) { b.set(s.brr, pos); pos += s.brr.length; }
  return b;
}
export const cleanName = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9 \-_.#!+]/g, "").trim().slice(0, 8) || "SAMPLE";
export const poolBytes = (samples) => samples.reduce((n, s) => n + s.brr.length, 0);

// ---------------------------------------------------------------- songs (a stream's bytes; version 1)
// header: ver, npat, nchain, nins; per pattern plen, prpb, pbpb; the order; 16 instruments x 7 bytes (sample first); 8 tracks x 3; 8 more; then each lane's counts and its notes (8 bytes, instrument at 5) and commands (4).
export function songInfo(b) {
  if (b[0] !== 1) throw new Error("Not a song");
  const npat = b[1], nchain = b[2];
  let pos = 4 + npat * 3 + nchain; const insAt = pos;
  const ins = []; for (let i = 0; i < 16; i++) ins.push(b[insAt + i * 7]);
  pos += 16 * 7 + 8 * 3; const bpm = b[pos + 6] | b[pos + 7] << 8; pos += 8;
  let notes = 0, cmds = 0; const used = new Set();
  for (let l = 0; l < npat * 9; l++) {
    const nn = u16(b, pos), nc = u16(b, pos + 2); pos += 4;
    for (let k = 0; k < nn; k++) used.add(b[pos + k * 8 + 5]);
    notes += nn; cmds += nc; pos += nn * 8 + nc * 4;
  }
  return { npat, nchain, notes, cmds, bpm, instrumentSamples: ins, usedInstruments: [...used].sort((a, b) => a - b), bytes: b.length, ok: pos === b.length, insAt };
}
export function songUsesSample(b, si) { const inf = songInfo(b); return inf.usedInstruments.some((i) => i < 16 && inf.instrumentSamples[i] === si); }
export function songRemapSamples(b, map) {          // map(oldIndex) -> new index, to keep the instruments on their samples when samples are taken out or moved
  const out = b.slice(), inf = songInfo(b);
  for (let i = 0; i < 16; i++) { const v = map(out[inf.insAt + i * 7]); out[inf.insAt + i * 7] = v < 0 ? 0 : v; }
  return out;
}

// ---------------------------------------------------------------- cartridge files (all the streams in one file)
export function packCartridge(streams) {
  const ids = [...streams.keys()].filter((id) => streams.get(id).length).sort((a, b) => a - b);
  let total = 16; for (const id of ids) total += 5 + streams.get(id).length;
  const b = new Uint8Array(total); b.set([...("SDESCART")].map((c) => c.charCodeAt(0)), 0); w32(b, 8, 1); w32(b, 12, ids.length);
  let o = 16; for (const id of ids) { const d = streams.get(id); b[o] = id; w32(b, o + 1, d.length); b.set(d, o + 5); o += 5 + d.length; }
  return b;
}
export function unpackCartridge(b) {
  if (String.fromCharCode(...b.subarray(0, 8)) !== "SDESCART" || u32(b, 8) !== 1) throw new Error("Not an SDES cartridge file");
  const streams = new Map(); let o = 16; const n = u32(b, 12);
  for (let i = 0; i < n; i++) { const id = b[o], len = u32(b, o + 1); if (o + 5 + len > b.length || id >= STREAMS) throw new Error("The cartridge file is damaged"); streams.set(id, b.slice(o + 5, o + 5 + len)); o += 5 + len; }
  return streams;
}
export function packSong(b) { const o = new Uint8Array(12 + b.length); o.set([...("SDESSONG")].map((c) => c.charCodeAt(0)), 0); w32(o, 8, b.length); o.set(b, 12); return o; }
export function unpackSong(b) { if (String.fromCharCode(...b.subarray(0, 8)) !== "SDESSONG") throw new Error("Not an SDES song file"); const n = u32(b, 8); const s = b.slice(12, 12 + n); songInfo(s); return s; }

// ---------------------------------------------------------------- BRR (a port of sgbt.c's decoder and encoder: the chip's own arithmetic)
const brrPred = (f, p1, p2) => f === 1 ? p1 - (p1 >> 4) : f === 2 ? p1 * 2 - ((p1 * 3) >> 5) - p2 + (p2 >> 4) : f === 3 ? p1 * 2 - ((p1 * 13) >> 6) - p2 + ((p2 * 3) >> 4) : 0;
const brrVal = (n, sh, pred) => { let x = sh > 12 ? (n < 0 ? -2048 : 0) : (n * (1 << sh)) >> 1; x += pred; return x < -32768 ? -32768 : x > 32767 ? 32767 : x; };
export function brrDecode(brr) {                    // the whole sample, once through (the loop is not repeated)
  const nb = Math.floor(brr.length / 9), out = new Int16Array(nb * 16); let p1 = 0, p2 = 0;
  for (let b = 0; b < nb; b++) {
    const h = brr[b * 9], sh = h >> 4, f = (h >> 2) & 3;
    for (let i = 0; i < 16; i++) { let n = (brr[b * 9 + 1 + (i >> 1)] >> (i & 1 ? 0 : 4)) & 15; if (n > 7) n -= 16; const x = brrVal(n, sh, brrPred(f, p1, p2)); out[b * 16 + i] = x; p2 = p1; p1 = x; }
    if (h & 1) break;
  }
  return out;
}
function brrEncBlock(inp, o, st, out, oo, force0, flags) {
  let best = -1, bf = 0, bsh = 0, bq1 = st.p1, bq2 = st.p2, bn = new Array(16).fill(0);
  for (let f = 0; f < (force0 ? 1 : 4); f++) for (let sh = 0; sh <= 12; sh++) {
    let q1 = st.p1, q2 = st.p2, err = 0, i; const nb = new Array(16);
    for (i = 0; i < 16; i++) {
      const pr = brrPred(f, q1, q2), t = inp[o + i] - pr;
      const n0 = t >= 0 ? ((t * 2 + ((1 << sh) >> 1)) >> sh) : -(((-t) * 2 + ((1 << sh) >> 1)) >> sh);
      let be = -1, bn_ = 0, bx = 0;
      for (let k = n0 - 1; k <= n0 + 1; k++) { const nn = k < -8 ? -8 : k > 7 ? 7 : k, x = brrVal(nn, sh, pr), e = (inp[o + i] - x) * (inp[o + i] - x); if (be < 0 || e < be) { be = e; bn_ = nn; bx = x; } }
      err += be; nb[i] = bn_ & 15; q2 = q1; q1 = bx;
      if (best >= 0 && err >= best) break;
    }
    if (i === 16 && (best < 0 || err < best)) { best = err; bf = f; bsh = sh; bq1 = q1; bq2 = q2; bn = nb; }
  }
  out[oo] = (bsh << 4) | (bf << 2) | (flags & 3);
  for (let i = 0; i < 8; i++) out[oo + 1 + i] = (bn[2 * i] << 4) | bn[2 * i + 1];
  st.p1 = bq1; st.p2 = bq2;
}
export function brrEncode(pcm, loopBlock = -1) {    // pcm: Int16Array (padded to whole blocks with silence); loopBlock >= 0 loops from that block
  const nb = Math.max(1, Math.ceil(pcm.length / 16)), inp = new Int16Array(nb * 16); inp.set(pcm);
  const out = new Uint8Array(nb * 9), st = { p1: 0, p2: 0 };
  for (let b = 0; b < nb; b++) brrEncBlock(inp, b * 16, st, out, b * 9, b === 0 || b === loopBlock, b === nb - 1 ? (loopBlock >= 0 ? 3 : 1) : 0);
  return out;
}

// ---------------------------------------------------------------- WAV
export function parseWav(buf) {                     // an ArrayBuffer or Uint8Array of a .wav; -> { rate, data: Float32Array (mono, -1..1) }
  const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tag = (o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);
  if (b.length < 44 || tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a WAV file");
  let fmt = null, data = null;
  for (let o = 12; o + 8 <= b.length;) {
    const id = tag(o), size = dv.getUint32(o + 4, true), body = o + 8;
    if (id === "fmt ") fmt = { tag: dv.getUint16(body, true), ch: dv.getUint16(body + 2, true), rate: dv.getUint32(body + 4, true), bits: dv.getUint16(body + 14, true), sub: size >= 26 ? dv.getUint16(body + 24, true) : 0 };
    else if (id === "data") data = { o: body, n: Math.min(size, b.length - body) };
    o = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("The WAV file has no audio");
  const kind = fmt.tag === 0xFFFE ? fmt.sub : fmt.tag, bytes = fmt.bits / 8, frames = Math.floor(data.n / (bytes * fmt.ch)), out = new Float32Array(frames);
  if (!(kind === 1 || kind === 3) || ![8, 16, 24, 32, 64].includes(fmt.bits)) throw new Error("Unsupported WAV format (use 8, 16, 24 or 32-bit PCM, or float)");
  for (let i = 0; i < frames; i++) {
    let acc = 0;
    for (let c = 0; c < fmt.ch; c++) {
      const o = data.o + (i * fmt.ch + c) * bytes; let v;
      if (kind === 3) v = fmt.bits === 32 ? dv.getFloat32(o, true) : dv.getFloat64(o, true);
      else if (fmt.bits === 8) v = (b[o] - 128) / 128;
      else if (fmt.bits === 16) v = dv.getInt16(o, true) / 32768;
      else if (fmt.bits === 24) v = (((b[o] | b[o + 1] << 8 | b[o + 2] << 16) << 8) >> 8) / 8388608;
      else v = dv.getInt32(o, true) / 2147483648;
      acc += v;
    }
    out[i] = acc / fmt.ch;
  }
  return { rate: fmt.rate, data: out };
}
export function makeWav(pcm, rate) {                // Int16Array -> a mono 16-bit .wav
  const b = new Uint8Array(44 + pcm.length * 2), dv = new DataView(b.buffer);
  const t = (o, s) => { for (let i = 0; i < 4; i++) b[o + i] = s.charCodeAt(i); };
  t(0, "RIFF"); dv.setUint32(4, 36 + pcm.length * 2, true); t(8, "WAVE"); t(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); t(36, "data"); dv.setUint32(40, pcm.length * 2, true);
  for (let i = 0; i < pcm.length; i++) dv.setInt16(44 + i * 2, pcm[i], true);
  return b;
}
export function resample(x, from, to) {             // windowed sinc (Hann, 12 taps each side); low-passes when going down
  if (from === to) return x;
  const ratio = to / from, n = Math.max(1, Math.floor(x.length * ratio)), out = new Float32Array(n), cut = Math.min(1, ratio), R = 12;
  for (let i = 0; i < n; i++) {
    const c = i / ratio, lo = Math.ceil(c - R / cut), hi = Math.floor(c + R / cut); let acc = 0, wsum = 0;
    for (let k = lo; k <= hi; k++) {
      const d = (k - c) * cut, w = d === 0 ? 1 : Math.sin(Math.PI * d) / (Math.PI * d), win = 0.5 + 0.5 * Math.cos(Math.PI * d / R), wt = w * win * cut;
      if (k >= 0 && k < x.length) acc += x[k] * wt; wsum += wt;
    }
    out[i] = wsum ? acc / wsum : 0;
  }
  return out;
}
// a WAV into a sample: opts { rate (target Hz; 0 = keep, at most 32000), normalize, loop: "none"|"all"|seconds, root (MIDI note), name }
export function importWav(buf, opts = {}) {
  const w = parseWav(buf); let rate = opts.rate || w.rate; if (rate > 32000) rate = 32000;
  let x = resample(w.data, w.rate, rate);
  const peak = x.reduce((m, v) => Math.max(m, Math.abs(v)), 0), g = opts.normalize === false ? 1 : (peak > 0 ? 0.95 / peak : 1);
  const pcm = new Int16Array(Math.max(16, Math.ceil(x.length / 16) * 16)); for (let i = 0; i < x.length; i++) pcm[i] = Math.max(-32768, Math.min(32767, Math.round(x[i] * g * 32767)));
  let lp = -1; const nb = pcm.length / 16;
  if (opts.loop === "all") lp = 0; else if (typeof opts.loop === "number" && opts.loop >= 0) lp = Math.min(nb - 1, Math.round(opts.loop * rate / 16));
  const brr = brrEncode(pcm, lp);
  return { name: cleanName(opts.name || "SAMPLE"), len: brr.length, lp, root: opts.root ?? 60, cents: 0, ratio: Math.round(rate * 65536 / 32000), brr, rate };
}
export const sampleRate = (s) => Math.round(s.ratio * 32000 / 65536);
export const sampleMs = (s) => Math.round(s.len / 9 * 16 * 1000 / sampleRate(s));
export const noteName = (n) => ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);

// ---------------------------------------------------------------- BRR from elsewhere: .brr files, .spc dumps, and games (a scan of a ROM for BRR data)
const brrRange = (h) => h >> 4;
// follows the blocks from `start` to the block with the END flag; { blocks, loop } or null if it is not a plausible sample
export function brrChain(b, start, minBlocks = 1, maxBlocks = 7000) {
  let pos = start, n = 0;
  while (pos + 9 <= b.length && n < maxBlocks) {
    const h = b[pos]; if (brrRange(h) > 12) return null;
    n++; if (h & 1) return n >= minBlocks ? { blocks: n, loop: !!(h & 2) } : null;
    pos += 9;
  }
  return null;
}
export function brrQuality(brr) {                 // how much it looks like sound: { peak, clip (0..1), rough (high-frequency content: about 1.4 for noise, low for sound) }
  const x = brrDecode(brr); let peak = 0, sum = 0, d = 0, clip = 0;
  for (let i = 0; i < x.length; i++) { const a = Math.abs(x[i]); if (a > peak) peak = a; sum += a; if (a >= 32767) clip++; if (i) d += Math.abs(x[i] - x[i - 1]); }
  return { peak, clip: x.length ? clip / x.length : 0, rough: sum > 0 ? d / sum : 2 };
}
export function parseBrrFile(bytes, name = "BRR") {   // a .brr file: blocks of 9 bytes, with or without the 2-byte loop header some tools write (the loop start in bytes)
  let o = 0, lp = -1;
  const header = bytes.length % 9 === 2;
  if (header) { o = 2; lp = u16(bytes, 0); }
  else if (bytes.length % 9 !== 0) throw new Error("This is not a BRR file (its size is not a whole number of 9-byte blocks)");
  const brr = bytes.slice(o); const nb = brr.length / 9;
  if (nb < 1) throw new Error("The BRR file is empty");
  for (let b = 0; b < nb; b++) if (brrRange(brr[b * 9]) > 12) throw new Error("This does not look like a BRR file (block " + b + " has an impossible range)");
  let loopBlock = -1;
  if (header) { if (lp % 9 === 0 && lp / 9 < nb) loopBlock = lp / 9; }
  else if (brr[(nb - 1) * 9] & 2) loopBlock = 0;         // no header: the loop flag of the last block says it loops, the start is not known: from the beginning
  for (let b = 0; b < nb; b++) brr[b * 9] &= ~3;            // the flags are set again from what we know
  brr[(nb - 1) * 9] |= loopBlock >= 0 ? 3 : 1;
  return { name: cleanName(name), brr, lp: loopBlock };
}
export function parseSpc(bytes) {                  // an .spc dump: the 64 KB of the sound chip's RAM and its registers; the directory (DIR) says where each sample is
  const sig = String.fromCharCode(...bytes.subarray(0, 27));
  if (!sig.startsWith("SNES-SPC700 Sound File Data") || bytes.length < 0x10200) throw new Error("This is not an .spc file");
  const ram = bytes.subarray(0x100, 0x10100), dir = bytes[0x10100 + 0x5D] << 8, found = [], seen = new Set();
  let misses = 0;
  for (let i = 0; i < 256 && misses < 12; i++) {                      // the directory is a short list; what follows it is other data: stop after a run of entries that are not samples
    const e = dir + i * 4; if (e + 4 > 0x10000) break;
    const start = ram[e] | ram[e + 1] << 8, loopAddr = ram[e + 2] | ram[e + 3] << 8;
    if (!start || seen.has(start) || start < dir + 4) { misses++; continue; }
    const ch = brrChain(ram, start, 1, 7000); if (!ch) { misses++; continue; } seen.add(start); misses = 0;
    const brr = ram.slice(start, start + ch.blocks * 9); let lp = -1;
    if (ch.loop) lp = loopAddr >= start && (loopAddr - start) % 9 === 0 && (loopAddr - start) / 9 < ch.blocks ? (loopAddr - start) / 9 : 0;
    for (let b = 0; b < ch.blocks; b++) brr[b * 9] &= ~3; brr[(ch.blocks - 1) * 9] |= lp >= 0 ? 3 : 1;
    const quality = brrQuality(brr); if (quality.peak < 50) { misses++; continue; }                // an empty sample is no use
    found.push({ index: i, offset: start, blocks: ch.blocks, lp, brr, quality });
  }
  return found;
}
// Scan a SNES ROM (.sfc / .smc, with or without the 512-byte copier header) for BRR data: runs of blocks whose headers are all plausible and that end with an END block.
// Games often keep their samples packed (then nothing is found); most that keep them plain are found. Candidates are guesses: listen before you keep one.
export function scanBrr(rom, { minBlocks = 16, maxBlocks = 7000, strict = true, onProgress = () => {} } = {}) {
  const base = rom.length % 1024 === 512 ? 512 : 0, out = [];
  for (let i = base; i + 9 * minBlocks <= rom.length;) {
    if (!(i & 0xFFFF)) onProgress(i, rom.length);
    const h = rom[i]; const ok = brrRange(h) <= 12 && (!strict || ((h >> 2) & 3) === 0) && !(h & 1);
    const ch = ok ? brrChain(rom, i, minBlocks, maxBlocks) : null;
    if (ch) {
      const brr = rom.slice(i, i + ch.blocks * 9), q = brrQuality(brr);
      let smooth = 0; for (let b = 1; b < ch.blocks; b++) if (Math.abs(brrRange(brr[b * 9]) - brrRange(brr[(b - 1) * 9])) <= 2) smooth++;      // real sound changes its range gently; random data does not
      if (q.peak >= 300 && q.clip < 0.05 && q.rough < 1.25 && smooth >= 0.6 * (ch.blocks - 1)) out.push({ offset: i - base, blocks: ch.blocks, lp: ch.loop ? 0 : -1, brr, quality: q });
      i += ch.blocks * 9;
    } else i++;
  }
  return out;
}
// a BRR run into a sample for the cartridge: rate in Hz (the speed it plays at, at its root note)
export function brrToSample(c, { name = "BRR", rate = 32000, root = 60 } = {}) {
  const brr = c.brr.slice(), nb = brr.length / 9, lp = c.lp >= 0 && c.lp < nb ? c.lp : -1;
  for (let b = 0; b < nb; b++) brr[b * 9] &= ~3; brr[(nb - 1) * 9] |= lp >= 0 ? 3 : 1;
  return { name: cleanName(name), len: brr.length, lp, root, cents: 0, ratio: Math.round(rate * 65536 / 32000), brr };
}

// ---------------------------------------------------------------- the transfer client: request([cmd, args]) -> reply payload (the bytes after the command), like fm1backup.js's BackupConnection
export const SDX = { INFO: 100, READ: 101, ERASE: 102, WRITE: 103, DONE: 104 };
const pack7 = (bytes) => { const a = []; for (let o = 0; o < bytes.length; o += 7) { const c = bytes.subarray(o, o + 7); a.push(c.reduce((m, v, i) => m | (v >>> 7) << i, 0), ...c.map((v) => v & 127)); } return a; };
const unpack7 = (a, size) => { const out = new Uint8Array(size); let i = 0, j = 0; while (j < size) { const n = Math.min(7, size - j), m = a[i++]; if (m == null || m >>> n) throw new Error("bad data from the FM-1"); for (let k = 0; k < n; k++) { if (a[i] == null || a[i] > 127) throw new Error("short data from the FM-1"); out[j++] = a[i++] | (m >>> k & 1) << 7; } } return out; };
const RC = { 1: "invalid request", 4: "flash write failed", 6: "the FM-1 is not in the USB transfer mode (press SAVE on it)" };
export class Sdx {
  constructor(request) { this.request = request; }
  async info() {
    const a = await this.request([SDX.INFO, []]);
    let name = "", i = 1; while (a[i]) name += String.fromCharCode(a[i++]); i++;
    if (name !== "SDES") throw new Error("This FM-1 does not run the SDES firmware (it answered " + JSON.stringify(name) + ")");
    return { protocol: a[0], on: !!a[i], sectors: a[i + 1], sectorKiB: a[i + 2] };
  }
  async readSector(s, onPiece = () => {}) {
    const out = new Uint8Array(SEC);
    for (let off = 0; off < SEC; off += 256) {
      const a = await this.request([SDX.READ, [s, off & 127, off >> 7, 0, 2]]);   // 256 = 0 + 2 * 128
      if (a[0] !== s) throw new Error("unexpected reply");
      if (a[1]) throw new Error("read sector " + s + ": " + (RC[a[1]] || "error " + a[1]));
      out.set(unpack7(a.slice(6), 256), off); onPiece();
    }
    return out;
  }
  async eraseSector(s) { const a = await this.request([SDX.ERASE, [s]], { timeout: 3000 }); if (a[1]) throw new Error("erase sector " + s + ": " + (RC[a[1]] || "error " + a[1])); }
  async writeSector(s, data, erase = true, onPiece = () => {}) {       // erase, then write the pieces that are not all 0xFF
    if (erase) await this.eraseSector(s);
    for (let off = 0; off < SEC; off += 256) {
      const piece = data.subarray(off, off + 256);
      if (piece.every((v) => v === 0xFF)) { onPiece(); continue; }
      const a = await this.request([SDX.WRITE, [s, off & 127, off >> 7, ...pack7(piece)]], { timeout: 3000 });
      if (a[3]) throw new Error("write sector " + s + ": " + (RC[a[3]] || "error " + a[3]));
      onPiece();
    }
  }
  async done() { const a = await this.request([SDX.DONE, []]); if (a[0]) throw new Error(RC[a[0]] || "error " + a[0]); }
  async readImage(progress = () => {}) {
    const image = new Uint8Array(NSEC * SEC); let n = 0;
    for (let s = 0; s < NSEC; s++) { image.set(await this.readSector(s, () => {}), s * SEC); progress(++n, NSEC); }
    return image;
  }
  // The new store goes in the safe order: the four index copies are erased first (if it is cut off now the FM-1 starts with an empty store, never a mixed one), then the data sectors that carry anything, then the index copy at sector 0 last.
  async writeImage(image, progress = () => {}) {
    const todo = []; for (let s = NIDX; s < NSEC; s++) if (image.subarray(s * SEC, (s + 1) * SEC).some((v) => v !== 0xFF)) todo.push(s);
    const total = NIDX + todo.length + 1; let n = 0;
    for (let s = 0; s < NIDX; s++) { await this.eraseSector(s); progress(++n, total); }
    for (const s of todo) { await this.writeSector(s, image.subarray(s * SEC, (s + 1) * SEC)); progress(++n, total); }
    await this.writeSector(0, image.subarray(0, SEC), false); progress(++n, total);
    const back = await this.readSector(0);                          // the index must read back as written
    if (back.some((v, i) => v !== image[i])) throw new Error("the index did not read back right");
  }
}
