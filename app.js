// SPDX-License-Identifier: GPL-3.0-only
// The SDES tool's page. The work is in sdes.js (tested against the firmware); the installer is the community's (fm1ota.js, fm1pkg.js, GPL-3.0, from the Felucca project).
import * as S from "./sdes.js";
import { BackupConnection } from "./fm1backup.js";
import { Updater } from "./fm1ota.js";
import { productOf, logicalImage, validateStockPackage, buildFeluccaPackage, STOCK_V15_SIZE } from "./fm1pkg.js";

const $ = (id) => document.getElementById(id);
const log = (t) => { const l = $("log"); l.textContent += t + "\n"; l.scrollTop = l.scrollHeight; };
const say = (el, text, cls = "") => { el.textContent = text; el.className = (el.className.replace(/\b(ok|warn|bad|dim)\b/g, "") + " " + cls).trim(); };
const download = (name, bytes, type = "application/octet-stream") => { const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([bytes], { type })); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
const today = () => new Date().toISOString().slice(0, 10);
const pickFile = (input) => new Promise((resolve) => { input.value = ""; input.onchange = () => resolve(input.files[0] || null); input.click(); });

// ------------------------------------------------------------------------------------------------- the connection
let midi = null, dev = null;                       // dev: { conn, sdx, info, name }
const secure = window.isSecureContext && navigator.requestMIDIAccess;
if (!secure) say($("conn-status"), "This browser cannot do it: use Chrome or Edge, and open this page from localhost or https.", "bad");
async function connect() {
  say($("conn-status"), "Looking for the FM-1…");
  try { midi = await navigator.requestMIDIAccess({ sysex: true }); }
  catch (e) { say($("conn-status"), "MIDI (SysEx) access was not allowed. Allow it in the site settings (the address bar) and press Connect again.", "bad"); return; }
  if (dev) { try { dev.conn.close(); } catch (_) {} dev = null; }
  let last = "no FM-1 found: check the cable (a data cable) and close other programs that use MIDI";
  const outs = [...midi.outputs.values()];
  for (const input of midi.inputs.values()) {
    if (input.state === "disconnected" || !/fm-1|felucca|sdes|usb-midi|composite|sinco/i.test(input.name || "")) continue;
    const output = outs.find((o) => o.name === input.name && o.state !== "disconnected"); if (!output) continue;
    try { await input.open(); await output.open(); } catch (_) { continue; }
    const conn = new BackupConnection(input, output), sdx = new S.Sdx((r) => conn.request(r, { timeout: 1500 }));
    try { const info = await sdx.info(); dev = { conn, sdx, info, name: input.name }; break; }
    catch (e) { conn.close(); last = e.message.includes("timed out") ? "the FM-1 did not answer: is it running the SDES firmware? (Installing needs no connection here.)" : e.message; }
  }
  if (!dev) { say($("conn-status"), "Not connected: " + last + ".", "bad"); updateButtons(); return; }
  midi.onstatechange = (e) => { if (dev && e.port.name === dev.name && e.port.state === "disconnected") { dev = null; say($("conn-status"), "The FM-1 was disconnected.", "warn"); updateButtons(); } };
  refreshInfo(); updateButtons();
}
async function refreshInfo() {
  if (!dev) return;
  try { dev.info = await dev.sdx.info(); } catch (e) { say($("conn-status"), "Not answering: " + e.message, "bad"); return; }
  say($("conn-status"), dev.info.on ? "Connected to " + dev.name + ": the USB transfer mode is ON. Ready." : "Connected to " + dev.name + ", but it is not in the USB transfer mode: press SAVE on the FM-1, then Read.", dev.info.on ? "ok" : "warn");
}
$("connect").onclick = connect;

// ------------------------------------------------------------------------------------------------- the cartridge in the page
const cart = { songs: Array(S.MAX_SONGS).fill(null), samples: [], hasPool: false, settings: null, poolError: "", source: "" };
let busy = false;
function updateButtons() {
  const have = cart.source !== "", ready = dev && dev.info && dev.info.on && !busy;
  $("read").disabled = !ready; $("write").disabled = !(ready && have && cart.samples.length > 0); $("save-file").disabled = !have || busy;
  $("fw-go").disabled = busy || !fw.image; $("stock-go").disabled = busy || !stock || !$("stock-ok").checked;
}
function loadStreams(streams, source) {
  cart.songs = Array(S.MAX_SONGS).fill(null); for (let i = 0; i < S.MAX_SONGS; i++) if (streams.has(i)) cart.songs[i] = streams.get(i);
  cart.settings = streams.get(S.ID_SETTINGS) || null; cart.samples = []; cart.hasPool = streams.has(S.ID_POOL); cart.poolError = "";
  if (cart.hasPool) { try { cart.samples = S.parsePool(streams.get(S.ID_POOL)); } catch (e) { cart.poolError = e.message; cart.hasPool = false; } }
  cart.source = source; render();
}
function buildStreams() {
  const m = new Map(); cart.songs.forEach((s, i) => { if (s) m.set(i, s); });
  if (cart.samples.length) m.set(S.ID_POOL, S.buildPool(cart.samples)); if (cart.settings) m.set(S.ID_SETTINGS, cart.settings);
  return m;
}
const sectorsOf = (m) => [...m.values()].reduce((n, d) => n + Math.ceil(d.length / S.DATA), 0);
const noteLabel = (n) => S.noteName(n);

function render() {
  $("cart").hidden = cart.source === ""; updateButtons(); if (cart.source === "") return;
  say($("cart-msg"), cart.source + (cart.poolError ? ". " + cart.poolError : cart.hasPool ? "" : ". It has no sample pool: it uses the firmware's built-in samples; add samples below to make its own."), cart.poolError ? "warn" : "dim");
  const bytes = S.poolBytes(cart.samples), st = buildStreams(), sec = sectorsOf(st);
  $("u-samples").textContent = (bytes / 1024).toFixed(1); $("b-samples").firstChild.style.width = Math.min(100, bytes / S.ARENA * 100) + "%"; $("b-samples").classList.toggle("over", bytes > S.ARENA);
  $("u-flash").textContent = sec; $("b-flash").firstChild.style.width = Math.min(100, sec / (S.NSEC - S.NIDX) * 100) + "%"; $("b-flash").classList.toggle("over", sec > S.NSEC - S.NIDX);
  const tb = $("t-samples").tBodies[0]; tb.replaceChildren();
  cart.samples.forEach((s, i) => {
    const tr = tb.insertRow(); tr.insertCell().textContent = (i + 1).toString(16).toUpperCase().padStart(2, "0"); tr.cells[0].className = "num";
    const name = document.createElement("input"); name.type = "text"; name.value = s.name; name.size = 9; name.maxLength = 8; name.onchange = () => { s.name = S.cleanName(name.value); render(); }; tr.insertCell().append(name);
    const ms = S.sampleMs(s); tr.insertCell().textContent = ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s";
    const rate = document.createElement("input"); rate.type = "number"; rate.min = 1000; rate.max = 32000; rate.value = S.sampleRate(s); rate.style.width = "76px"; rate.title = "the speed it plays at, at its root note: this sets its pitch"; rate.onchange = () => { s.ratio = Math.round(Math.max(1000, Math.min(32000, +rate.value || 16000)) * 65536 / 32000); render(); }; tr.insertCell().append(rate);
    tr.insertCell().textContent = s.len < 1024 ? s.len + " B" : (s.len / 1024).toFixed(1) + " KB";
    tr.insertCell().textContent = s.lp < 0 ? "no" : "from " + Math.round(s.lp * 16 * 1000 / S.sampleRate(s)) + " ms";
    for (const k of [2, 4, 5]) tr.cells[k].className = "nw";
    const root = document.createElement("input"); root.type = "number"; root.min = 0; root.max = 127; root.value = s.root; root.style.width = "58px"; root.onchange = () => { s.root = Math.max(0, Math.min(127, +root.value | 0)); render(); };
    const rc = tr.insertCell(); rc.append(root, " " + noteLabel(s.root));
    const act = tr.insertCell(); act.className = "r acts nw";
    const mk = (label, fn, cls = "") => { const b = document.createElement("button"); b.textContent = label; b.className = cls; b.onclick = fn; b.title = label; act.append(b, " "); return b; };
    mk("▶", () => preview(s)); mk("↑", () => moveSample(i, -1)).disabled = i === 0; mk("↓", () => moveSample(i, 1)).disabled = i === cart.samples.length - 1;
    mk("WAV", () => exportWav(s)); mk("Replace", () => replaceSample(i)); mk("Delete", () => deleteSample(i), "danger");
  });
  const tg = $("t-songs").tBodies[0]; tg.replaceChildren();
  for (let i = 0; i < S.MAX_SONGS; i++) {
    const tr = tg.insertRow(), sg = cart.songs[i]; tr.insertCell().textContent = i + 1; tr.cells[0].className = "num";
    const c = tr.insertCell();
    if (!sg) c.append(Object.assign(document.createElement("span"), { className: "dim", textContent: "empty" }));
    else { try { const inf = S.songInfo(sg), used = [...new Set(inf.usedInstruments.map((n) => inf.instrumentSamples[n]))].map((si) => cart.samples[si] ? cart.samples[si].name : "#" + (si + 1));
      c.textContent = `${inf.npat} pattern${inf.npat > 1 ? "s" : ""}, ${inf.notes} notes, ${inf.bpm} BPM` + (used.length ? " · samples: " + used.join(", ") : ""); } catch (e) { c.textContent = "(not readable: " + e.message + ")"; c.className = "bad"; } }
    const act = tr.insertCell(); act.className = "r acts nw";
    const mk = (label, fn, cls = "") => { const b = document.createElement("button"); b.textContent = label; b.className = cls; b.onclick = fn; act.append(b, " "); return b; };
    mk("Export", () => download(`SONG${i + 1}.sdsong`, S.packSong(sg))).disabled = !sg; mk("Import…", () => importSong(i));
    mk("Move up", () => { [cart.songs[i - 1], cart.songs[i]] = [cart.songs[i], cart.songs[i - 1]]; render(); }).disabled = i === 0; mk("Delete", () => { if (confirm(`Delete song ${i + 1}?`)) { cart.songs[i] = null; render(); } }, "danger").disabled = !sg;
  }
}

// ------------------------------------------------------------------------------------------------- samples
const remapSongs = (map) => { cart.songs = cart.songs.map((s) => { if (!s) return s; try { return S.songRemapSamples(s, map); } catch (_) { return s; } }); };
function deleteSample(i) {
  const users = cart.songs.map((s, k) => (s && S.songUsesSample(s, i) ? k + 1 : 0)).filter(Boolean);
  if (!confirm(`Delete sample ${cart.samples[i].name}?` + (users.length ? `\nSong ${users.join(", ")} play it: they will play the sample that takes its place instead.` : ""))) return;
  remapSongs((k) => (k === i ? Math.min(i, cart.samples.length - 2) : k > i ? k - 1 : k)); cart.samples.splice(i, 1); render();
}
function moveSample(i, d) { const j = i + d; remapSongs((k) => (k === i ? j : k === j ? i : k)); [cart.samples[i], cart.samples[j]] = [cart.samples[j], cart.samples[i]]; render(); }
const importOptions = () => ({ rate: +$("o-rate").value, normalize: $("o-norm").checked, loop: $("o-loop").value, root: Math.max(0, Math.min(127, +$("o-root").value | 0)) });
async function wavToSample(file) { return S.importWav(await file.arrayBuffer(), { ...importOptions(), name: file.name.replace(/\.[^.]*$/, "") }); }
async function addSamples(files) {
  for (const f of files) {
    if (cart.samples.length >= 32) { alert("At most 32 samples."); break; }
    try { const s = await wavToSample(f); if (S.poolBytes([...cart.samples, s]) > S.ARENA && !confirm(`${s.name} (${(s.len / 1024).toFixed(1)} KB) makes the samples more than the FM-1's 60 KB sample memory: it will not fit. Add it anyway?`)) continue; cart.samples.push(s); log(`added ${s.name}: ${s.len} bytes, ${S.sampleRate(s)} Hz`); }
    catch (e) { alert(`${f.name}: ${e.message}`); }
  }
  render();
}
async function replaceSample(i) {
  const f = await pickFile($("add-file")); if (!f) return;
  try { const s = await wavToSample(f); s.name = cart.samples[i].name; cart.samples[i] = s; render(); } catch (e) { alert(e.message); }
}
function exportWav(s) { download(s.name.replace(/\W+/g, "_") + ".wav", S.makeWav(S.brrDecode(s.brr), S.sampleRate(s)), "audio/wav"); }
let actx = null, playing = null;
function preview(s) {
  actx = actx || new (window.AudioContext || window.webkitAudioContext)(); if (playing) { try { playing.stop(); } catch (_) {} }
  const pcm = S.brrDecode(s.brr), rate = S.sampleRate(s), loops = s.lp >= 0, len = loops ? Math.round(Math.max(1.5, pcm.length / rate) * rate) : pcm.length;
  const buf = actx.createBuffer(1, Math.max(len, 1), Math.max(8000, rate)), ch = buf.getChannelData(0); const ls = Math.min(pcm.length - 1, Math.max(0, s.lp * 16));
  for (let i = 0, k = 0; i < len; i++) { ch[i] = pcm[k] / 32768; k++; if (k >= pcm.length) k = loops ? ls : pcm.length - 1; if (!loops && i >= pcm.length - 1) ch[i] = 0; }
  const src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination); src.start(); playing = src;
}
// ---- SNES sounds: a .brr file is added at once; an .spc or a ROM gives a list to listen to and tick
const found = { list: [], source: "" };
function candidateRow(c, i) {
  const tr = document.createElement("tr"), chk = Object.assign(document.createElement("input"), { type: "checkbox", checked: false }); chk.dataset.i = i;
  tr.insertCell().append(chk);
  const name = Object.assign(document.createElement("input"), { type: "text", value: c.name, size: 9, maxLength: 8 }); name.dataset.i = i; tr.insertCell().append(name);
  tr.insertCell().textContent = c.where; const ms = Math.round(c.blocks * 16 * 1000 / 32000); tr.insertCell().textContent = c.blocks + " blocks, " + (ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(2) + " s") + " at 32 kHz";
  tr.insertCell().textContent = c.lp < 0 ? "no" : "yes";
  const q = c.quality; tr.insertCell().textContent = (q.rough < 0.5 ? "smooth sound" : q.rough < 0.9 ? "sound" : "noisy: a hat or shaker, or junk") + (c.blocks < 24 ? " · very short: maybe a click" : "");
  const play = Object.assign(document.createElement("button"), { textContent: "▶" }); play.onclick = () => preview(brrToTmp(c)); tr.insertCell().append(play);
  return tr;
}
const brrToTmp = (c) => S.brrToSample(c, { name: c.name, rate: +$("f-rate").value || 32000, root: +$("f-root").value | 0 });
function showFound(title, note, list, scanControls = false) {
  found.list = list; $("found-title").textContent = title; $("found-note").textContent = note; $("f-short-l").hidden = !scanControls;
  const tb = $("t-found").tBodies[0]; tb.replaceChildren(); list.forEach((c, i) => tb.append(candidateRow(c, i)));
  if (!$("found").open) $("found").showModal();
}
$("found-close").onclick = () => $("found").close();
$("found-add").onclick = () => {
  let n = 0;
  for (const chk of $("t-found").querySelectorAll("input[type=checkbox]:checked")) {
    const c = found.list[+chk.dataset.i], nm = $("t-found").querySelector(`input[type=text][data-i="${chk.dataset.i}"]`).value; if (cart.samples.length >= 32) { alert("At most 32 samples."); break; }
    cart.samples.push(S.brrToSample({ ...c, name: nm }, { name: nm, rate: +$("f-rate").value || 32000, root: +$("f-root").value | 0 })); n++;
  }
  log("added " + n + " samples from " + found.source); $("found").close(); render();
};
let lastRom = null;
function scanRom(minBlocks) {
  $("found-note").textContent = "Scanning…"; setTimeout(() => {
    const hits = S.scanBrr(lastRom, { minBlocks }).map((h, i) => ({ ...h, name: "ROM" + (i + 1), where: "0x" + h.offset.toString(16).toUpperCase() }));
    showFound("Samples found in " + found.source, hits.length ? `${hits.length} candidates, longest first. These are guesses: listen, tick the good ones, and trim them afterwards in the sample editor on the FM-1 if needed. Games that keep their sounds packed give nothing.` : "Nothing found. Many games keep their samples packed; try an .spc dump of the music instead (any SPC player can export one), or a shorter minimum length.", hits.sort((a, b) => b.blocks - a.blocks).slice(0, 300), true);
  }, 30);
}
$("f-min").onchange = () => { if (lastRom) scanRom(+$("f-min").value); };
$("add-snes").onclick = async () => {
  const f = await pickFile($("snes-file")); if (!f) return; const bytes = new Uint8Array(await f.arrayBuffer()), ext = (f.name.match(/\.([^.]+)$/) || [, ""])[1].toLowerCase();
  try {
    if (ext === "brr") { const c = S.parseBrrFile(bytes, f.name.replace(/\.[^.]*$/, "")); cart.samples.push(S.brrToSample(c, { name: c.name, rate: +$("o-rate").value || 32000, root: +$("o-root").value | 0 })); render(); log("added " + c.name + " (BRR file)"); }
    else if (ext === "spc") { found.source = f.name; const list = S.parseSpc(bytes).map((h) => ({ ...h, name: "SPC" + (h.index + 1).toString(16).toUpperCase(), where: "directory " + h.index })); showFound("Samples in " + f.name, list.length ? list.length + " samples from the sound chip's directory, with their loops. Tick the ones you want." : "No samples found in this .spc.", list); }
    else { found.source = f.name; lastRom = bytes; $("f-min").value = "16"; scanRom(16); }
  } catch (e) { alert(f.name + ": " + e.message); }
};
$("add").onclick = async () => { const input = $("add-file"); input.value = ""; input.onchange = () => addSamples([...input.files]); input.click(); };
$("o-root").oninput = () => { $("o-rootn").textContent = noteLabel(+$("o-root").value | 0); };

// ------------------------------------------------------------------------------------------------- songs
async function importSong(i) {
  const f = await pickFile($("song-file")); if (!f) return;
  try { cart.songs[i] = S.unpackSong(new Uint8Array(await f.arrayBuffer())); render(); } catch (e) { alert(e.message); }
}

// ------------------------------------------------------------------------------------------------- reading and writing the FM-1, files
const bar = (n, t) => { $("xbar").hidden = false; $("xbar").value = (n / t) * 100; };
$("read").onclick = async () => {
  busy = true; updateButtons();
  try { await refreshInfo(); if (!dev.info.on) throw new Error("press SAVE on the FM-1 first (the USB transfer mode)"); say($("cart-msg"), "Reading the FM-1…");
    const image = await dev.sdx.readImage(bar), p = S.parseStore(image);
    if (p.empty) { loadStreams(new Map(), "The FM-1's cartridge is empty (a new store); it uses the built-in samples and songs"); cart.source = "empty cartridge on the FM-1"; }
    else { if (p.problems.length) log("problems: " + p.problems.join("; ")); loadStreams(p.streams, "Read from the FM-1"); }
    log(`read: ${p.streams.size} streams, ${S.poolBytes(cart.samples)} bytes of samples`);
  } catch (e) { say($("cart-msg"), "Could not read: " + e.message, "bad"); log(String(e.stack || e)); }
  busy = false; $("xbar").hidden = true; updateButtons();
};
$("write").onclick = async () => {
  busy = true; updateButtons();
  try { await refreshInfo(); if (!dev.info.on) throw new Error("press SAVE on the FM-1 first (the USB transfer mode)");
    if (cart.samples.length === 0) throw new Error("the cartridge needs at least one sample");
    const streams = buildStreams(), bytes = S.poolBytes(cart.samples);
    if (bytes > S.ARENA) throw new Error(`the samples are ${(bytes / 1024).toFixed(1)} KB: the FM-1's sample memory holds 60 KB. Delete some samples or use a lower sample rate.`);
    const image = S.buildStore(streams, 1);                                  // fails here, before anything is touched, if it does not fit
    if ($("backup").checked) { say($("cart-msg"), "Saving a backup of what is on the FM-1…"); const old = S.parseStore(await dev.sdx.readImage(bar));
      if (!old.empty && old.streams.size) { download(`SDES-backup-${today()}.sdes`, S.packCartridge(old.streams)); log("backup saved"); } }
    if (!confirm("Replace everything on the FM-1's cartridge (all songs and samples) with this one?\nDo not unplug the FM-1 while it writes.")) { say($("cart-msg"), "Not written."); busy = false; updateButtons(); $("xbar").hidden = true; return; }
    say($("cart-msg"), "Writing… do not unplug.", "warn");
    await dev.sdx.writeImage(image, bar); await dev.sdx.done();
    say($("cart-msg"), "Written. The FM-1 loads the new cartridge now.", "ok"); log("written: " + image.length + " bytes of store");
    setTimeout(refreshInfo, 800);
  } catch (e) { say($("cart-msg"), "Could not write: " + e.message + (/pulled|disconnected|timed out/i.test(e.message) ? " — if it was interrupted, the FM-1 starts with its default music; write the cartridge again (or open the backup file)." : ""), "bad"); log(String(e.stack || e)); }
  busy = false; $("xbar").hidden = true; updateButtons();
};
$("open").onclick = async () => {
  const f = await pickFile($("open-file")); if (!f) return;
  try { loadStreams(S.unpackCartridge(new Uint8Array(await f.arrayBuffer())), "Opened " + f.name); } catch (e) { alert(e.message); }
};
$("save-file").onclick = () => { try { download(`SDES-cartridge-${today()}.sdes`, S.packCartridge(buildStreams())); } catch (e) { alert(e.message); } };

// ------------------------------------------------------------------------------------------------- installing the firmware (the community installer's code)
const fw = { image: null, product: null }; let stock = null, writing = false;
// A firmware put next to this page is offered at once, so the tool can always carry the latest one. In firmware/: either sdes.fwsc (a whole package), or sdes.bin (the app) together with firmware.json
// {"version": "...", "app": "sdes.bin", "product": "FM-1_900"}: then the package is made here from the official FM-1.fwsc (chosen once, kept in this browser), so no part of the official firmware is on the server.
const idb = (mode, fn) => new Promise((res, rej) => { const o = indexedDB.open("sdes-tool", 1); o.onupgradeneeded = () => o.result.createObjectStore("kv"); o.onerror = () => rej(o.error); o.onsuccess = () => { const t = o.result.transaction("kv", mode), r = fn(t.objectStore("kv")); t.oncomplete = () => res(r.result); t.onerror = () => rej(t.error); }; });
const kvGet = (k) => idb("readonly", (s) => s.get(k)).catch(() => null), kvSet = (k, v) => idb("readwrite", (s) => s.put(v, k)).catch(() => null);
let serverFw = null;
async function findServerFirmware() {
  const get = async (p) => { const r = await fetch("firmware/" + p, { cache: "no-store" }); if (!r.ok) throw new Error(p + ": " + r.status); return r; };
  let meta = null; try { meta = await (await get("firmware.json")).json(); } catch (_) {}
  try { const r = await get((meta && meta.package) || "sdes.fwsc"); const pkg = new Uint8Array(await r.arrayBuffer()), product = productOf(pkg); if (!product) throw new Error("not a package");
    fw.image = logicalImage(pkg); fw.product = product; serverFw = { version: meta && meta.version, how: "package" }; }
  catch (_) { if (!meta || !meta.app) return; try { serverFw = { version: meta.version, how: "app", app: new Uint8Array(await (await get(meta.app)).arrayBuffer()), product: meta.product || "FM-1_900" }; } catch (_2) { return; } }
  const v = serverFw.version ? " (" + serverFw.version + ")" : "";
  if (serverFw.how === "package") { $("fw-info").textContent = (fw.product || "") + v; fwSay("Ready: the latest firmware" + v + " is on this page. Press Install.", "ok"); }
  else { const saved = await kvGet("stock"); if (saved) { stock = null; await buildFromServerApp(saved); } else fwSay("The latest firmware" + v + " is on this page. Choose your official FM-1.fwsc below once (under \"Return to the official V15\"; it is only used here to build the package and is kept in this browser).", "warn"); $("stock-hint").hidden = false; if (!saved) $("stock-hint").closest("details").open = true; }
  updateButtons();
}
async function buildFromServerApp(stockBytes) {
  try { const pkg = await buildFeluccaPackage(stockBytes, serverFw.app, serverFw.product); fw.image = logicalImage(pkg); fw.product = productOf(pkg); $("fw-info").textContent = fw.product + (serverFw.version ? " (" + serverFw.version + ")" : ""); fwSay("Ready: the latest firmware" + (serverFw.version ? " (" + serverFw.version + ")" : "") + ", built from your official FM-1.fwsc. Press Install.", "ok"); }
  catch (e) { fwSay("Could not build the package: " + e.message, "bad"); }
  updateButtons();
}
const lock = (on) => { writing = on; busy = on; updateButtons(); };
window.addEventListener("beforeunload", (e) => { if (writing) { e.preventDefault(); e.returnValue = "Writing. Do not close the page."; } });
const fwSay = (t, cls = "dim") => say($("fw-status"), t, cls);
$("fw-file").onchange = async () => {
  fw.image = null; fw.product = null; updateButtons(); const f = $("fw-file").files[0]; if (!f) return;
  try { const pkg = new Uint8Array(await f.arrayBuffer()), product = productOf(pkg); if (!product) throw new Error("this is not an FM-1 firmware package");
    fw.image = logicalImage(pkg); fw.product = product; $("fw-info").textContent = `${product}, ${(f.size / 1024).toFixed(0)} KB`; fwSay("Ready: " + f.name); }
  catch (e) { fwSay("Cannot use this file: " + e.message, "bad"); }
  updateButtons();
};
const STEPS = { start: "Starting", verify: "Verifying", loader: "Switching to update mode", write: "Writing", reboot: "Restarting", done: "Done" };
const FWERR = { notfound: "FM-1 not found. Check the USB cable (a data cable), close other programs that use MIDI, and press Install again.", model: "The connected device is not the one this package is for.", lost: "The USB connection was lost. Replug it and press Install again.", stopped: "Stopped. Replug the USB cable and press Install again.", noloader: "The FM-1 in update mode was not found. Replug the USB cable and press Install again (it stays in update mode until it is finished).", noreturn: "The FM-1 did not come back. Power-cycle it.", mismatch: "Written, but the FM-1 reports another version: ", badreq: "The FM-1 asked for something outside the package." };
async function runInstall(image, product, resumeOnly) {
  lock(true);
  try {
    let m; try { m = await navigator.requestMIDIAccess({ sysex: true }); } catch (e) { fwSay("MIDI (SysEx) access was not allowed. Allow MIDI in the site settings (address bar) and press Install again.", "bad"); return; }
    if (dev) { try { dev.conn.close(); } catch (_) {} dev = null; say($("conn-status"), "Disconnected for the installation.", "dim"); }
    const up = new Updater(m, log), total = 74 + Math.ceil(image.length / 512);
    const step = (k, a) => { log(`${k} ${a ?? ""}`); if (STEPS[k]) fwSay(k === "done" ? "Done: " + (a || "") + ". Now press SAVE on the FM-1 and write your cartridge in section 2 (you can open its file first)." : STEPS[k] + "…", k === "done" ? "ok" : "dim"); if (k === "verify") $("fbar").value = (a / total) * 100; if (k === "write") $("fbar").value = ((74 + a) / total) * 100; if (k === "done") $("fbar").value = 100; };
    const ota = await up.find((id) => /^ota-/i.test(id.model));
    if (ota) { ota.link.close(); fwSay((await up.resume(image, step, product)) ? "Done." : "Stopped. Replug the USB cable and press Install again.", "dim"); }
    else if (resumeOnly) fwSay("The FM-1 is not in update mode.", "bad");
    else await up.install(image, product, step);
  } catch (e) { fwSay((e && e.code && FWERR[e.code] ? FWERR[e.code] + (e.detail || "") : "Error: " + (e && e.message)), "bad"); log(String(e && e.stack || e)); }
  lock(false);
}
$("fw-go").onclick = () => { if (fw.image && !writing && confirm("Install this firmware on the FM-1? Do not unplug it or close this page while it writes.")) runInstall(fw.image, fw.product, false); };
$("stock-file").onchange = async () => {
  stock = null; updateButtons(); const f = $("stock-file").files[0]; if (!f) return;
  try { if (f.size !== STOCK_V15_SIZE) throw new Error("this is not FM-1 V15 / FM-1.fwsc"); const raw = new Uint8Array(await f.arrayBuffer()); stock = await validateStockPackage(raw); say($("stock-info"), "Official V15 verified", "ok");
    if (serverFw && serverFw.how === "app") { await kvSet("stock", raw); await buildFromServerApp(raw); } }
  catch (e) { say($("stock-info"), "Cannot use it: " + e.message, "bad"); }
  updateButtons();
};
$("stock-ok").onchange = updateButtons;
$("stock-go").onclick = () => { if (stock && !writing && confirm("Return the FM-1 to the official V15? SDES music is not readable by it. Do not unplug it while it writes.")) runInstall(stock.image, stock.product, false); };
updateButtons();
findServerFirmware();
