const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/heic', 'image/heif']);
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|heic|heif)$/i;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_CANVAS_DIM = 1800;
const MAX_HISTORY = 12;

let editorState = null;

function createOffscreenCopy(source) {
  const c = document.createElement('canvas');
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(source, 0, 0);
  return c;
}

function getCanvasPoint(canvas, e) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / Math.max(1, rect.width);
  const scaleY = canvas.height / Math.max(1, rect.height);
  return {
    x: Math.max(0, Math.min(canvas.width, (e.clientX - rect.left) * scaleX)),
    y: Math.max(0, Math.min(canvas.height, (e.clientY - rect.top) * scaleY)),
  };
}

function getNormalizedRect(a, b) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const w = Math.abs(b.x - a.x);
  const h = Math.abs(b.y - a.y);
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function drawPreview() {
  if (!editorState) return;
  const { displayCanvas, workingCanvas, cropRect } = editorState;
  if (displayCanvas.width !== workingCanvas.width || displayCanvas.height !== workingCanvas.height) {
    displayCanvas.width = workingCanvas.width;
    displayCanvas.height = workingCanvas.height;
  }
  const ctx = displayCanvas.getContext('2d');
  ctx.clearRect(0, 0, displayCanvas.width, displayCanvas.height);
  ctx.drawImage(workingCanvas, 0, 0);

  if (cropRect && cropRect.w >= 12 && cropRect.h >= 12) {
    ctx.save();
    ctx.fillStyle = 'rgba(20, 14, 10, 0.56)';
    ctx.fillRect(0, 0, displayCanvas.width, cropRect.y);
    ctx.fillRect(0, cropRect.y + cropRect.h, displayCanvas.width, displayCanvas.height - (cropRect.y + cropRect.h));
    ctx.fillRect(0, cropRect.y, cropRect.x, cropRect.h);
    ctx.fillRect(cropRect.x + cropRect.w, cropRect.y, displayCanvas.width - (cropRect.x + cropRect.w), cropRect.h);

    const strokeW = Math.max(2, Math.round(Math.min(displayCanvas.width, displayCanvas.height) * 0.005));
    ctx.strokeStyle = '#d4af63';
    ctx.lineWidth = strokeW;
    ctx.strokeRect(cropRect.x + strokeW / 2, cropRect.y + strokeW / 2, cropRect.w - strokeW, cropRect.h - strokeW);

    // Subtle corner handles
    const corner = Math.max(14, strokeW * 5);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(3, strokeW * 1.3);
    const { x, y, w, h } = cropRect;
    ctx.beginPath();
    ctx.moveTo(x, y + corner); ctx.lineTo(x, y); ctx.lineTo(x + corner, y);
    ctx.moveTo(x + w - corner, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + corner);
    ctx.moveTo(x, y + h - corner); ctx.lineTo(x, y + h); ctx.lineTo(x + corner, y + h);
    ctx.moveTo(x + w - corner, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - corner);
    ctx.stroke();
    ctx.restore();
  }
}

function updateToolbarUI() {
  if (!editorState) return;
  const { mode, brushSize, history, cropRect, els } = editorState;
  els.cropToolBtn?.classList.toggle('active', mode === 'crop');
  els.paintToolBtn?.classList.toggle('active', mode === 'paint');
  els.brushRow?.classList.toggle('hidden', mode !== 'paint');
  els.brushBtns?.forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.brushSize) === brushSize);
  });
  if (els.undoBtn) els.undoBtn.disabled = history.length === 0;
  if (els.applyCropBtn) {
    const canCrop = Boolean(cropRect && cropRect.w >= 20 && cropRect.h >= 20);
    els.applyCropBtn.classList.toggle('hidden', !canCrop);
  }
  if (els.hint) {
    els.hint.textContent =
      mode === 'crop'
        ? (cropRect && cropRect.w >= 20 && cropRect.h >= 20
          ? 'Tap Apply Crop or Done & Scan to keep only the selected box.'
          : 'Drag on the image to crop just the payment details.')
        : 'Paint over sensitive details (UPI ID, phone, account no., balance) to hide them.';
  }
}

function pushHistory() {
  if (!editorState) return;
  editorState.history.push(createOffscreenCopy(editorState.workingCanvas));
  if (editorState.history.length > MAX_HISTORY) {
    editorState.history.shift();
  }
}

function applyCropRect() {
  if (!editorState || !editorState.cropRect) return false;
  const { x, y, w, h } = editorState.cropRect;
  if (w < 20 || h < 20) return false;
  pushHistory();
  const cropped = document.createElement('canvas');
  cropped.width = w;
  cropped.height = h;
  const ctx = cropped.getContext('2d');
  ctx.drawImage(editorState.workingCanvas, x, y, w, h, 0, 0, w, h);
  editorState.workingCanvas = cropped;
  editorState.cropRect = null;
  drawPreview();
  updateToolbarUI();
  return true;
}

function cleanup(resultFile) {
  if (!editorState) return;
  const { els, resolve, onPointerDown, onPointerMove, onPointerUp } = editorState;
  els.displayCanvas.removeEventListener('pointerdown', onPointerDown);
  els.displayCanvas.removeEventListener('pointermove', onPointerMove);
  els.displayCanvas.removeEventListener('pointerup', onPointerUp);
  els.displayCanvas.removeEventListener('pointercancel', onPointerUp);
  els.modal.classList.add('hidden');
  editorState = null;
  resolve(resultFile);
}

async function decodeImageForCanvas(file) {
  // 1. Modern fast path (most reliable on Android Chrome & PWAs)
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file);
      return { source: bmp, width: bmp.width, height: bmp.height, cleanup: () => bmp.close?.() };
    } catch {
      // Fall through to Image element fallback
    }
  }

  // 2. ObjectURL fallback
  let objectUrl = '';
  try {
    const img = await new Promise((resolve, reject) => {
      objectUrl = URL.createObjectURL(file);
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('ObjectURL decode failed'));
      el.src = objectUrl;
    });
    return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, cleanup: () => {} };
  } catch {
    // Fall through to DataURL fallback
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  // 3. DataURL fallback (handles picky mobile WebViews)
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('FileReader failed'));
    reader.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('DataURL decode failed'));
    el.src = dataUrl;
  });
  return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, cleanup: () => {} };
}

/**
 * Open the on-device screenshot editor (Crop & Paint/Hide sensitive info).
 * Resolves with:
 *   - edited File (PNG) when user taps "Done & Scan"
 *   - original File when user taps "Skip"
 *   - null when user cancels/closes
 */
export async function openImageEditor(file) {
  if (!file) return null;
  const mimeOk = file.type && ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase());
  const extOk = ALLOWED_EXT_RE.test(file.name || '');
  if (!mimeOk && !extOk) return file; // Let handleReceiptScan show its standard validation message
  if (file.size > MAX_IMAGE_BYTES) return file;

  const modal = document.getElementById('imgEditorModal');
  const displayCanvas = document.getElementById('imgEditorCanvas');
  if (!modal || !displayCanvas) return file;

  let decoded;
  try {
    decoded = await decodeImageForCanvas(file);
  } catch {
    return file;
  }

  const srcW = decoded.width;
  const srcH = decoded.height;
  if (!srcW || !srcH) {
    decoded.cleanup();
    return file;
  }

  const scale = Math.max(srcW, srcH) > MAX_CANVAS_DIM ? MAX_CANVAS_DIM / Math.max(srcW, srcH) : 1;
  const origCanvas = document.createElement('canvas');
  origCanvas.width = Math.round(srcW * scale);
  origCanvas.height = Math.round(srcH * scale);
  const origCtx = origCanvas.getContext('2d');
  origCtx.imageSmoothingEnabled = true;
  origCtx.imageSmoothingQuality = 'high';
  origCtx.drawImage(decoded.source, 0, 0, origCanvas.width, origCanvas.height);
  decoded.cleanup();

  // If another editor session was open, cancel it cleanly
  if (editorState) cleanup(null);

  const els = {
    modal,
    displayCanvas,
    cropToolBtn: document.getElementById('editorCropBtn'),
    paintToolBtn: document.getElementById('editorPaintBtn'),
    brushRow: document.getElementById('editorBrushRow'),
    brushBtns: [...document.querySelectorAll('[data-brush-size]')],
    undoBtn: document.getElementById('editorUndoBtn'),
    resetBtn: document.getElementById('editorResetBtn'),
    applyCropBtn: document.getElementById('editorApplyCropBtn'),
    skipBtn: document.getElementById('editorSkipBtn'),
    doneBtn: document.getElementById('editorDoneBtn'),
    closeBtn: document.getElementById('editorCloseBtn'),
    hint: document.getElementById('imgEditorHint'),
  };

  return new Promise((resolve) => {
    let dragging = false;
    let startPt = null;
    let lastPt = null;

    const getScaledBrushWidth = () => {
      if (!editorState) return 28;
      const factor = Math.max(0.7, Math.min(2.2, editorState.workingCanvas.width / 800));
      return Math.round(editorState.brushSize * factor);
    };

    const onPointerDown = (e) => {
      if (!editorState) return;
      e.preventDefault();
      try {
        displayCanvas.setPointerCapture(e.pointerId);
      } catch {
        // Ignore on unsupported browsers
      }
      const pt = getCanvasPoint(displayCanvas, e);
      dragging = true;
      startPt = pt;
      lastPt = pt;

      if (editorState.mode === 'paint') {
        pushHistory();
        const ctx = editorState.workingCanvas.getContext('2d');
        ctx.save();
        ctx.fillStyle = '#1c140e';
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, getScaledBrushWidth() / 2, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
        drawPreview();
        updateToolbarUI();
      } else {
        editorState.cropRect = { x: Math.round(pt.x), y: Math.round(pt.y), w: 0, h: 0 };
        drawPreview();
      }
    };

    const onPointerMove = (e) => {
      if (!dragging || !editorState) return;
      e.preventDefault();
      const pt = getCanvasPoint(displayCanvas, e);
      if (editorState.mode === 'paint') {
        const ctx = editorState.workingCanvas.getContext('2d');
        ctx.save();
        ctx.strokeStyle = '#1c140e';
        ctx.lineWidth = getScaledBrushWidth();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(lastPt.x, lastPt.y);
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
        ctx.restore();
        lastPt = pt;
        drawPreview();
      } else {
        editorState.cropRect = getNormalizedRect(startPt, pt);
        drawPreview();
        updateToolbarUI();
      }
    };

    const onPointerUp = (e) => {
      if (!dragging || !editorState) return;
      dragging = false;
      try {
        if (displayCanvas.hasPointerCapture?.(e.pointerId)) {
          displayCanvas.releasePointerCapture(e.pointerId);
        }
      } catch {
        // Ignore
      }
      if (editorState.mode === 'crop' && editorState.cropRect && (editorState.cropRect.w < 20 || editorState.cropRect.h < 20)) {
        editorState.cropRect = null;
        drawPreview();
      }
      updateToolbarUI();
    };

    editorState = {
      originalFile: file,
      originalCanvas: origCanvas,
      workingCanvas: createOffscreenCopy(origCanvas),
      history: [],
      mode: 'crop',
      brushSize: 28,
      cropRect: null,
      els,
      resolve,
      onPointerDown,
      onPointerMove,
      onPointerUp,
    };

    displayCanvas.addEventListener('pointerdown', onPointerDown);
    displayCanvas.addEventListener('pointermove', onPointerMove);
    displayCanvas.addEventListener('pointerup', onPointerUp);
    displayCanvas.addEventListener('pointercancel', onPointerUp);

    // Wire toolbar controls (overwrite onclick so repeated opens never stack listeners)
    if (els.cropToolBtn) {
      els.cropToolBtn.onclick = () => {
        if (!editorState) return;
        editorState.mode = 'crop';
        updateToolbarUI();
      };
    }
    if (els.paintToolBtn) {
      els.paintToolBtn.onclick = () => {
        if (!editorState) return;
        editorState.mode = 'paint';
        editorState.cropRect = null;
        drawPreview();
        updateToolbarUI();
      };
    }
    els.brushBtns.forEach((btn) => {
      btn.onclick = () => {
        if (!editorState) return;
        editorState.brushSize = Number(btn.dataset.brushSize) || 28;
        updateToolbarUI();
      };
    });
    if (els.undoBtn) {
      els.undoBtn.onclick = () => {
        if (!editorState || editorState.history.length === 0) return;
        editorState.workingCanvas = editorState.history.pop();
        editorState.cropRect = null;
        drawPreview();
        updateToolbarUI();
      };
    }
    if (els.resetBtn) {
      els.resetBtn.onclick = () => {
        if (!editorState) return;
        editorState.workingCanvas = createOffscreenCopy(editorState.originalCanvas);
        editorState.history = [];
        editorState.cropRect = null;
        drawPreview();
        updateToolbarUI();
      };
    }
    if (els.applyCropBtn) {
      els.applyCropBtn.onclick = () => {
        applyCropRect();
      };
    }
    if (els.skipBtn) {
      els.skipBtn.onclick = () => cleanup(file);
    }
    if (els.closeBtn) {
      els.closeBtn.onclick = () => cleanup(null);
    }
    if (els.doneBtn) {
      els.doneBtn.onclick = () => {
        if (!editorState) return;
        // Auto-apply any pending crop box before exporting
        if (editorState.cropRect && editorState.cropRect.w >= 20 && editorState.cropRect.h >= 20) {
          applyCropRect();
        }
        const exportCanvas = editorState.workingCanvas;
        els.doneBtn.disabled = true;
        exportCanvas.toBlob((blob) => {
          els.doneBtn.disabled = false;
          if (!blob) {
            cleanup(file);
            return;
          }
          const editedFile = new File([blob], 'edited-receipt.png', { type: 'image/png' });
          cleanup(editedFile);
        }, 'image/png');
      };
    }

    drawPreview();
    updateToolbarUI();
    modal.classList.remove('hidden');
  });
}

export function isImageEditorOpen() {
  return Boolean(editorState);
}

export function cancelImageEditor() {
  if (editorState) cleanup(null);
}
