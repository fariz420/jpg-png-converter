/* =========================================================
   PixelFlip — PNG ⇄ JPG converter (100% client-side)
   ========================================================= */

(() => {
  "use strict";

  // ---------- elements ----------
  const dropzone = document.getElementById("dropzone");
  const fileInput = document.getElementById("fileInput");
  const results = document.getElementById("results");
  const resultsHead = document.getElementById("resultsHead");
  const empty = document.getElementById("empty");
  const countBadge = document.getElementById("countBadge");
  const clearBtn = document.getElementById("clearBtn");
  const zipBtn = document.getElementById("zipBtn");
  const quality = document.getElementById("quality");
  const qualityOut = document.getElementById("qualityOut");
  const swatches = document.getElementById("swatches");
  const bgColor = document.getElementById("bgColor");
  const toastEl = document.getElementById("toast");

  // ---------- state ----------
  const items = [];
  const usedNames = new Set();
  let background = "#ffffff";
  let uidCounter = 0;
  let toastTimer = null;

  const ACCEPTED_TYPES = ["image/png", "image/jpeg"];
  const CONCURRENCY = 3;

  const queue = [];
  let active = 0;

  // =========================================================
  //  Helpers
  // =========================================================

  function uid() {
    return `img-${Date.now().toString(36)}-${(uidCounter++).toString(36)}`;
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return "—";
    if (bytes < 1024) return `${bytes} B`;
    const units = ["KB", "MB", "GB"];
    let value = bytes;
    let i = -1;
    do {
      value /= 1024;
      i++;
    } while (value >= 1024 && i < units.length - 1);
    const digits = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(digits)} ${units[i]}`;
  }

  function detectType(file) {
    if (ACCEPTED_TYPES.includes(file.type)) return file.type;
    const ext = (file.name.split(".").pop() || "").toLowerCase();
    if (ext === "png") return "image/png";
    if (ext === "jpg" || ext === "jpeg") return "image/jpeg";
    return null;
  }

  function stripExtension(name) {
    const base = name.replace(/\.[^.]+$/, "").trim();
    return base || "image";
  }

  function uniqueName(base, ext, used) {
    let candidate = `${base}.${ext}`;
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${base} (${n++}).${ext}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 3200);
  }

  // =========================================================
  //  Decoding + conversion
  // =========================================================

  async function loadSource(file) {
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        return {
          image: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => bitmap.close && bitmap.close(),
        };
      } catch (_) {
        /* fall through */
      }
      try {
        const bitmap = await createImageBitmap(file);
        return {
          image: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          close: () => bitmap.close && bitmap.close(),
        };
      } catch (_) {
        /* fall through to <img> */
      }
    }

    const url = URL.createObjectURL(file);
    const image = new Image();
    image.decoding = "async";
    try {
      await new Promise((resolve, reject) => {
        image.onload = () => resolve();
        image.onerror = () => reject(new Error("This image could not be decoded."));
        image.src = url;
      });
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }

    return {
      image,
      width: image.naturalWidth,
      height: image.naturalHeight,
      close: () => URL.revokeObjectURL(url),
    };
  }

  async function convertFile(file, options) {
    const to = options.to;
    const source = await loadSource(file);

    try {
      const { width, height } = source;
      if (!width || !height) throw new Error("The image has no readable dimensions.");

      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;

      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 2D is not available in this browser.");

      // JPEG has no alpha channel — flatten transparency onto a solid colour.
      if (to === "jpg") {
        ctx.fillStyle = options.background;
        ctx.fillRect(0, 0, width, height);
      }

      ctx.drawImage(source.image, 0, 0, width, height);

      const mime = to === "jpg" ? "image/jpeg" : "image/png";
      const blob = await new Promise((resolve, reject) => {
        canvas.toBlob(
          (result) => {
            if (result) resolve(result);
            else reject(new Error("The browser could not encode this image."));
          },
          mime,
          to === "jpg" ? options.quality / 100 : undefined
        );
      });

      return { blob, width, height };
    } finally {
      source.close();
    }
  }

  // =========================================================
  //  Queue / processing
  // =========================================================

  function enqueue(item) {
    if (item.removed || item.queued) return;
    item.queued = true;
    queue.push(item);
    pump();
  }

  function pump() {
    while (active < CONCURRENCY && queue.length > 0) {
      const item = queue.shift();
      item.queued = false;
      if (item.removed) continue;

      const generation = ++item.generation;
      active++;
      processItem(item, generation).finally(() => {
        active--;
        pump();
        updateSummary();
      });
    }
    updateSummary();
  }

  async function processItem(item, generation) {
    item.status = "working";
    syncCard(item);

    try {
      const { blob, width, height } = await convertFile(item.file, {
        to: item.to,
        quality: Number(quality.value),
        background,
      });

      // A newer conversion (or removal) superseded this one.
      if (item.removed || generation !== item.generation) return;

      if (item.outUrl) URL.revokeObjectURL(item.outUrl);
      item.outBlob = blob;
      item.outUrl = URL.createObjectURL(blob);
      item.width = width;
      item.height = height;
      item.status = "done";
      item.error = null;
    } catch (err) {
      if (item.removed || generation !== item.generation) return;
      item.status = "error";
      item.error = err && err.message ? err.message : "Conversion failed.";
    }

    syncCard(item);
  }

  function reprocessJpgs() {
    for (const item of items) {
      if (item.to === "jpg" && item.status !== "error") enqueue(item);
    }
  }

  // =========================================================
  //  Cards
  // =========================================================

  function buildCard(item) {
    const li = document.createElement("li");
    li.className = "card";
    li.dataset.id = item.id;

    // thumbnail
    const thumb = document.createElement("div");
    thumb.className = "thumb";

    const skeleton = document.createElement("div");
    skeleton.className = "thumb-skel";

    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.hidden = true;

    const formatLabel = document.createElement("span");
    formatLabel.className = "thumb-format";
    formatLabel.textContent = item.to;
    formatLabel.hidden = true;

    thumb.append(skeleton, img, formatLabel);

    // meta
    const meta = document.createElement("div");
    meta.className = "meta";

    const name = document.createElement("p");
    name.className = "name";
    name.textContent = item.name;
    name.title = `${item.file.name} → ${item.name}`;

    const dims = document.createElement("p");
    dims.className = "dims";
    dims.textContent = "";

    const sizes = document.createElement("p");
    sizes.className = "sizes";
    sizes.textContent = "Preparing…";

    const delta = document.createElement("p");
    delta.className = "delta";
    delta.hidden = true;

    meta.append(name, dims, sizes, delta);

    // actions
    const actions = document.createElement("div");
    actions.className = "actions";

    const status = document.createElement("div");
    status.className = "status";
    const spinner = document.createElement("span");
    spinner.className = "spin";
    const statusText = document.createElement("span");
    statusText.textContent = "Converting…";
    status.append(spinner, statusText);

    const download = document.createElement("a");
    download.className = "btn small primary";
    download.textContent = "Download";
    download.hidden = true;

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "icon-btn";
    remove.setAttribute("aria-label", `Remove ${item.name}`);
    remove.innerHTML =
      '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

    actions.append(status, download, remove);

    li.append(thumb, meta, actions);
    results.appendChild(li);

    item.refs = { li, thumb, skeleton, img, formatLabel, dims, sizes, delta, status, spinner, statusText, download, remove };
    return li;
  }

  function syncCard(item) {
    const r = item.refs;
    if (!r) return;

    const working = item.status === "working";
    const done = item.status === "done";
    const failed = item.status === "error";

    r.li.classList.toggle("is-error", failed);

    // status / spinner
    r.status.hidden = done;
    r.spinner.hidden = !working;
    if (working) {
      r.statusText.textContent = item.outUrl ? "Re-encoding…" : "Converting…";
      r.delta.hidden = true;
    } else if (failed) {
      r.statusText.textContent = "Failed";
      r.status.title = item.error || "Conversion failed.";
    }

    // download
    r.download.hidden = !done;
    if (done) {
      r.download.href = item.outUrl;
      r.download.download = item.name;
      r.download.setAttribute("aria-label", `Download ${item.name}`);
    }

    // preview
    if (done && item.outUrl) {
      if (r.img.src !== item.outUrl) r.img.src = item.outUrl;
      r.img.hidden = false;
      r.skeleton.hidden = true;
      r.formatLabel.hidden = false;
      r.formatLabel.textContent = item.to;
    }

    // dimensions
    if (done) {
      r.dims.textContent = `${item.width} × ${item.height} px`;
    } else if (working) {
      r.dims.textContent = item.width ? `${item.width} × ${item.height} px` : "";
    } else {
      r.dims.textContent = "";
    }

    // size line
    r.sizes.replaceChildren();
    if (done) {
      const inTag = document.createElement("span");
      inTag.className = "tag in";
      inTag.textContent = item.from;

      const inSize = document.createTextNode(` ${formatBytes(item.file.size)} `);

      const arrow = document.createElement("span");
      arrow.className = "arrow-mini";
      arrow.textContent = "→";

      const outTag = document.createElement("span");
      outTag.className = `tag out ${item.to === "jpg" ? "jpg" : ""}`.trim();
      outTag.textContent = item.to;

      const outSize = document.createTextNode(` ${formatBytes(item.outBlob.size)}`);

      r.sizes.append(inTag, inSize, arrow, outTag, outSize);

      // delta
      const ratio = item.outBlob.size / Math.max(1, item.file.size);
      r.delta.hidden = false;
      r.delta.className = "delta";
      if (ratio < 0.995) {
        r.delta.textContent = `${Math.round((1 - ratio) * 100)}% smaller`;
        r.delta.classList.add("down");
      } else if (ratio > 1.005) {
        const label = `${Math.round((ratio - 1) * 100)}% larger`;
        r.delta.textContent = item.to === "png" ? `${label} · PNG is lossless` : label;
        r.delta.classList.add("up");
      } else {
        r.delta.textContent = "Similar file size";
      }
    } else if (failed) {
      const msg = document.createElement("span");
      msg.textContent = item.error || "Something went wrong.";
      r.sizes.append(msg);
    } else {
      r.sizes.textContent = "Converting…";
    }
  }

  // =========================================================
  //  Adding / removing files
  // =========================================================

  function addFiles(fileList) {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    let rejected = 0;

    for (const file of files) {
      const type = detectType(file);
      if (!type) {
        rejected++;
        continue;
      }

      const from = type === "image/png" ? "png" : "jpg";
      const to = from === "png" ? "jpg" : "png";
      const item = {
        id: uid(),
        file,
        from,
        to,
        name: uniqueName(stripExtension(file.name), to, usedNames),
        status: "working",
        generation: 0,
        queued: false,
        removed: false,
        outBlob: null,
        outUrl: null,
        width: 0,
        height: 0,
        error: null,
        refs: null,
      };

      items.push(item);
      buildCard(item);
      enqueue(item);
    }

    if (rejected > 0) {
      showToast(
        rejected === files.length
          ? "Only PNG and JPG files are supported."
          : `${rejected} file${rejected === 1 ? "" : "s"} skipped — only PNG and JPG are supported.`
      );
    } else {
      showToast(`${files.length} file${files.length === 1 ? "" : "s"} added.`);
    }

    updateSummary();
  }

  function removeItem(item) {
    item.removed = true;
    item.generation++;
    item.queued = false;
    if (item.outUrl) URL.revokeObjectURL(item.outUrl);
    usedNames.delete(item.name.toLowerCase());
    if (item.refs) item.refs.li.remove();

    const index = items.indexOf(item);
    if (index !== -1) items.splice(index, 1);

    updateSummary();
  }

  function clearAll() {
    if (items.length === 0) return;
    for (const item of items) {
      item.removed = true;
      item.generation++;
      item.queued = false;
      if (item.outUrl) URL.revokeObjectURL(item.outUrl);
    }
    items.length = 0;
    usedNames.clear();
    results.replaceChildren();
    updateSummary();
    showToast("All files cleared.");
  }

  function updateSummary() {
    const total = items.length;
    const done = items.filter((i) => i.status === "done").length;
    const busy = items.some((i) => i.status === "working");

    resultsHead.hidden = total === 0;
    empty.hidden = total !== 0;

    if (busy) {
      countBadge.textContent = `${done}/${total} converted`;
    } else {
      countBadge.textContent = `${total} file${total === 1 ? "" : "s"}`;
    }

    zipBtn.disabled = done === 0 || busy;
    clearBtn.disabled = total === 0;
    dropzone.setAttribute("aria-busy", busy ? "true" : "false");
  }

  // =========================================================
  //  ZIP builder (stored, no compression — images are compressed)
  // =========================================================

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let c = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function makeZip(entries) {
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;

    const now = new Date();
    const dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    const dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

    for (const entry of entries) {
      const nameBytes = encoder.encode(entry.name);
      const data = new Uint8Array(entry.data);
      const crc = crc32(data);

      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true); // UTF-8 names
      local.setUint16(8, 0, true); // store
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, nameBytes.length, true);
      local.setUint16(28, 0, true);

      parts.push(local.buffer, nameBytes, data);

      const cen = new DataView(new ArrayBuffer(46));
      cen.setUint32(0, 0x02014b50, true);
      cen.setUint16(4, 20, true);
      cen.setUint16(6, 20, true);
      cen.setUint16(8, 0x0800, true);
      cen.setUint16(10, 0, true);
      cen.setUint16(12, dosTime, true);
      cen.setUint16(14, dosDate, true);
      cen.setUint32(16, crc, true);
      cen.setUint32(20, data.length, true);
      cen.setUint32(24, data.length, true);
      cen.setUint16(28, nameBytes.length, true);
      cen.setUint16(30, 0, true);
      cen.setUint16(32, 0, true);
      cen.setUint16(34, 0, true);
      cen.setUint16(36, 0, true);
      cen.setUint32(38, 0, true);
      cen.setUint32(42, offset, true);
      central.push(cen.buffer, nameBytes);

      offset += 30 + nameBytes.length + data.length;
    }

    const centralSize = central.reduce((sum, part) => sum + part.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(4, 0, true);
    end.setUint16(6, 0, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);
    end.setUint16(20, 0, true);

    return new Blob([...parts, ...central, end.buffer], { type: "application/zip" });
  }

  async function downloadZip() {
    const ready = items.filter((item) => item.status === "done" && item.outBlob);
    if (ready.length === 0) return;

    zipBtn.disabled = true;
    const original = zipBtn.innerHTML;
    zipBtn.textContent = "Building .zip…";

    try {
      const entries = await Promise.all(
        ready.map(async (item) => ({
          name: item.name,
          data: await item.outBlob.arrayBuffer(),
        }))
      );

      const zip = makeZip(entries);
      const url = URL.createObjectURL(zip);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `pixel-flip-${ready.length}-image${ready.length === 1 ? "" : "s"}.zip`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast(`Zipped ${ready.length} converted image${ready.length === 1 ? "" : "s"}.`);
    } catch (err) {
      console.error(err);
      showToast("Could not build the .zip file.");
    } finally {
      zipBtn.innerHTML = original;
      updateSummary();
    }
  }

  // =========================================================
  //  UI wiring
  // =========================================================

  function setQualityLabel() {
    const min = Number(quality.min);
    const max = Number(quality.max);
    const value = Number(quality.value);
    const fill = ((value - min) / (max - min)) * 100;
    qualityOut.textContent = `${value}%`;
    quality.style.setProperty("--fill", `${fill}%`);
  }

  let reprocessTimer = null;

  function scheduleReprocess() {
    clearTimeout(reprocessTimer);
    const hasJpgs = items.some((item) => item.to === "jpg");
    if (!hasJpgs) return;
    reprocessTimer = setTimeout(reprocessJpgs, 260);
  }

  function setBackground(color, fromCustom) {
    background = color;

    for (const swatch of swatches.querySelectorAll(".swatch[data-color]")) {
      const isMatch = swatch.dataset.color.toLowerCase() === color.toLowerCase();
      swatch.classList.toggle("is-active", isMatch);
      swatch.setAttribute("aria-pressed", isMatch ? "true" : "false");
    }

    const custom = swatches.querySelector(".swatch.custom");
    if (custom) {
      custom.classList.toggle("is-active", Boolean(fromCustom));
      custom.setAttribute("aria-pressed", fromCustom ? "true" : "false");
    }

    bgColor.value = color;
    scheduleReprocess();
  }

  // dropzone interactions
  dropzone.addEventListener("click", (event) => {
    // Ignore the bubbled click from our own programmatic input.click().
    if (event.target === fileInput) return;
    fileInput.click();
  });

  dropzone.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      fileInput.click();
    }
  });

  fileInput.addEventListener("change", () => {
    addFiles(fileInput.files);
    fileInput.value = "";
  });

  let dragDepth = 0;

  dropzone.addEventListener("dragenter", (event) => {
    event.preventDefault();
    dragDepth++;
    dropzone.classList.add("is-dragging");
  });

  dropzone.addEventListener("dragover", (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });

  dropzone.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) dropzone.classList.remove("is-dragging");
  });

  dropzone.addEventListener("drop", (event) => {
    event.preventDefault();
    dragDepth = 0;
    dropzone.classList.remove("is-dragging");
    if (event.dataTransfer) addFiles(event.dataTransfer.files);
  });

  // Prevent the browser from opening dropped files anywhere else.
  window.addEventListener("dragover", (event) => event.preventDefault());
  window.addEventListener("drop", (event) => event.preventDefault());

  // paste anywhere
  document.addEventListener("paste", (event) => {
    const files = Array.from((event.clipboardData && event.clipboardData.files) || []);
    if (files.length > 0) {
      event.preventDefault();
      addFiles(files);
    }
  });

  // quality
  quality.addEventListener("input", () => {
    setQualityLabel();
    scheduleReprocess();
  });

  // background swatches
  swatches.addEventListener("click", (event) => {
    const swatch = event.target.closest(".swatch[data-color]");
    if (!swatch) return;
    setBackground(swatch.dataset.color, false);
  });

  bgColor.addEventListener("input", () => setBackground(bgColor.value, true));

  // actions
  zipBtn.addEventListener("click", downloadZip);
  clearBtn.addEventListener("click", clearAll);

  results.addEventListener("click", (event) => {
    const removeBtn = event.target.closest(".icon-btn");
    if (!removeBtn) return;
    const card = removeBtn.closest(".card");
    if (!card) return;
    const item = items.find((entry) => entry.id === card.dataset.id);
    if (item) removeItem(item);
  });

  // keyboard shortcut: Escape clears? no. Keep simple.

  // ---------- init ----------
  setQualityLabel();
  updateSummary();
})();
