const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/heic', 'image/heif']);
const ALLOWED_EXT_RE = /\.(png|jpe?g|webp|heic|heif)$/i;
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_CANVAS_DIM = 1800;
const MAX_HISTORY = 12;
const MIN_CROP_SIZE = 32;

let editorState = null;

function createOffscreenCopy(source) {
  const c = document.createElement('canvas');
  c.width = source.width;
  c.height = source.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(source, 0, 0);
  return c;
}

function makeDefaultCropRect(w, h) {
  const mx = Math.round(w * 0.015);
  const my = Math.round(h * 0.015);
  return {
    x: mx,
    y: my,
    w: Math.max(MIN_CROP_SIZE, w - mx * 2),
    h: Math.max(MIN_CROP_SIZE, h - my * 2),
  };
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

function getHitTolerance(canvas) {
  const rect = canvas.getBoundingClientRect();
  const pxScale = canvas.width / Math.max(1, rect.width);
  // ~28 CSS px radius so corner/edge handles are effortless to grab with a thumb
  return Math.max(20, 28 * pxScale);
}

function hitTestCrop(crop, pt, tol) {
  if (!crop) return 'new';
  const { x, y, w, h } = crop;
  const nearL = Math.abs(pt.x - x) <= tol;
  const nearR = Math.abs(pt.x - (x + w)) <= tol;
  const nearT = Math.abs(pt.y - y) <= tol;
  const nearB = Math.abs(pt.y - (y + h)) <= tol;
  const inX = pt.x >= x - tol && pt.x <= x + w + tol;
  const inY = pt.y >= y - tol && pt.y <= y + h + tol;

  if (nearL && nearT) return 'nw';
  if (nearR && nearT) return 'ne';
  if (nearL && nearB) return 'sw';
  if (nearR && nearB) return 'se';
  if (nearT && inX) return 'n';
  if (nearB && inX) return 's';
  if (nearL && inY) return 'w';
  if (nearR && inY) return 'e';
  if (pt.x > x && pt.x < x + w && pt.y > y && pt.y < y + h) return 'move';
  return 'new';
}

function cursorForHandle(handle) {
  switch (handle) {
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
    case 'n':
    case 's':
      return 'ns-resize';
    case 'w':
    case 'e':
      return 'ew-resize';
    case 'move':
      return 'move';
    default:
      return 'crosshair';
  }
}

function clampRect(r, maxW, maxH) {
  let x = Math.max(0, Math.min(maxW - MIN_CROP_SIZE, r.x));
  let y = Math.max(0, Math.min(maxH - MIN_CROP_SIZE, r.y));
  let w = Math.max(MIN_CROP_SIZE, Math.min(maxW - x, r.w));
  let h = Math.max(MIN_CROP_SIZE, Math.min(maxH - y, r.h));
  return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

function fitCanvasDisplay() {
  if (!editorState) return;
  const { workingCanvas, els } = editorState;
  const displayCanvas = els.displayCanvas;
  const stage = displayCanvas.parentElement;
  const availW = Math.max(200, (stage?.clientWidth || window.innerWidth - 48) - 16);
  const availH = Math.max(200, Math.min(440, Math.round(window.innerHeight * 0.52)));
  const ratio = workingCanvas.width / Math.max(1, workingCanvas.height);

  let cssW = availW;
  let cssH = cssW / ratio;
  if (cssH > availH) {
    cssH = availH;
    cssW = cssH * ratio;
  }
  displayCanvas.style.width = `${Math.max(1, Math.round(cssW))}px`;
  displayCanvas.style.height = `${Math.max(1, Math.round(cssH))}px`;
  if (els.hint && !editorState.renderedOnce) {
    editorState.renderedOnce = true;
  }
}

function drawPreview() {
  if (!editorState) return;
  const { workingCanvas, cropRect, mode, els } = editorState;
  const displayCanvas = els.displayCanvas;
  if (displayCanvas.width !== workingCanvas.width || displayCanvas.height !== workingCanvas.height) {
    displayCanvas.width = workingCanvas.width;
    displayCanvas.height = workingCanvas.height;
  }
  fitCanvasDisplay();
  const ctx = displayCanvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, displayCanvas.width, displayCanvas.height);
  ctx.drawImage(workingCanvas, 0, 0);

  if (mode === 'crop' && cropRect && cropRect.w >= 12 && cropRect.h >= 12) {
    const { x, y, w, h } = cropRect;
    const rect = displayCanvas.getBoundingClientRect();
    const cssScale = displayCanvas.width / Math.max(1, rect.width || displayCanvas.width);
    const strokeW = Math.max(2, Math.round(2.5 * cssScale));
    const cornerLen = Math.max(18, Math.round(22 * cssScale));
    const cornerW = Math.max(4, Math.round(5 * cssScale));
    const edgeLen = Math.max(18, Math.round(24 * cssScale));

    ctx.save();
    // Dim outside area
    ctx.fillStyle = 'rgba(20, 14, 10, 0.58)';
    ctx.fillRect(0, 0, displayCanvas.width, y);
    ctx.fillRect(0, y + h, displayCanvas.width, displayCanvas.height - (y + h));
    ctx.fillRect(0, y, x, h);
    ctx.fillRect(x + w, y, displayCanvas.width - (x + w), h);

    // Subtle rule-of-thirds grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.35)';
    ctx.lineWidth = Math.max(1, Math.round(cssScale));
    ctx.beginPath();
    ctx.moveTo(x + w / 3, y); ctx.lineTo(x + w / 3, y + h);
    ctx.moveTo(x + (2 * w) / 3, y); ctx.lineTo(x + (2 * w) / 3, y + h);
    ctx.moveTo(x, y + h / 3); ctx.lineTo(x + w, y + h / 3);
    ctx.moveTo(x, y + (2 * h) / 3); ctx.lineTo(x + w, y + (2 * h) / 3);
    ctx.stroke();

    // Gold border
    ctx.strokeStyle = '#d4af63';
    ctx.lineWidth = strokeW;
    ctx.strokeRect(x + strokeW / 2, y + strokeW / 2, w - strokeW, h - strokeW);

    // Crisp white L-shaped corner handles + edge bars
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = cornerW;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const cl = Math.min(cornerLen, w * 0.3, h * 0.3);
    ctx.moveTo(x, y + cl); ctx.lineTo(x, y); ctx.lineTo(x + cl, y);
    ctx.moveTo(x + w - cl, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y + cl);
    ctx.moveTo(x, y + h - cl); ctx.lineTo(x, y + h); ctx.lineTo(x + cl, y + h);
    ctx.moveTo(x + w - cl, y + h); ctx.lineTo(x + w, y + h); ctx.lineTo(x + w, y + h - cl);
    // Mid-edge grab bars
    const el = Math.min(edgeLen, w * 0.25, h * 0.25);
    ctx.moveTo(x + w / 2 - el / 2, y); ctx.lineTo(x + w / 2 + el / 2, y);
    ctx.moveTo(x + w / 2 - el / 2, y + h); ctx.lineTo(x + w / 2 + el / 2, y + h);
    ctx.moveTo(x, y + h / 2 - el / 2); ctx.lineTo(x, y + h / 2 + el / 2);
    ctx.moveTo(x + w, y + h / 2 - el / 2); ctx.lineTo(x + w, y + h / 2 + el / 2);
    ctx.stroke();
    ctx.restore();
  }
}

function isCropSmallerThanCanvas(crop, canvas) {
  if (!crop || !canvas) return false;
  return crop.w < canvas.width - 4 || crop.h < canvas.height - 4;
}

function updateToolbarUI() {
  if (!editorState) return;
  const { mode, brushSize, history, cropRect, workingCanvas, els } = editorState;
  els.cropToolBtn?.classList.toggle('active', mode === 'crop');
  els.paintToolBtn?.classList.toggle('active', mode === 'paint');
  els.brushRow?.classList.toggle('hidden', mode !== 'paint');
  els.brushBtns?.forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.brushSize) === brushSize);
  });
  if (els.undoBtn) els.undoBtn.disabled = history.length === 0;
  if (els.applyCropBtn) {
    const canCrop = mode === 'crop' && editorState.cropTouched && isCropSmallerThanCanvas(cropRect, workingCanvas);
    els.applyCropBtn.classList.toggle('hidden', !canCrop);
  }
  if (els.hint) {
    els.hint.textContent =
      mode === 'crop'
        ? 'Drag corners or edges to resize crop box, or drag inside to move it.'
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
  if (w < MIN_CROP_SIZE || h < MIN_CROP_SIZE) return false;
  if (!isCropSmallerThanCanvas(editorState.cropRect, editorState.workingCanvas)) return false;

  pushHistory();
  const cropped = document.createElement('canvas');
  cropped.width = w;
  cropped.height = h;
  const ctx = cropped.getContext('2d');
  ctx.drawImage(editorState.workingCanvas, x, y, w, h, 0, 0, w, h);
  editorState.workingCanvas = cropped;
  editorState.cropRect = makeDefaultCropRect(cropped.width, cropped.height);
  editorState.cropTouched = false;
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
  // 1. Standard HTMLImageElement + ObjectURL (revoke ONLY inside cleanup() AFTER drawImage!)
  let objectUrl = '';
  try {
    const url = URL.createObjectURL(file);
    objectUrl = url;
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('ObjectURL decode failed'));
      el.src = url;
    });
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => {});
    }
    if ((img.naturalWidth || img.width) > 0) {
      return {
        source: img,
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
        cleanup: () => URL.revokeObjectURL(url),
      };
    }
    URL.revokeObjectURL(url);
    objectUrl = '';
  } catch {
    if (objectUrl) {
      URL.revokeObjectURL(objectUrl);
      objectUrl = '';
    }
  }

  // 2. DataURL fallback (handles picky Android WebViews / content:// URIs)
  try {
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
    if (typeof img.decode === 'function') {
      await img.decode().catch(() => {});
    }
    if ((img.naturalWidth || img.width) > 0) {
      return { source: img, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height, cleanup: () => {} };
    }
  } catch {
    // Fall through to createImageBitmap fallback
  }

  // 3. createImageBitmap fallback
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(file);
    return { source: bmp, width: bmp.width, height: bmp.height, cleanup: () => bmp.close?.() };
  }
  throw new Error('Could not decode image');
}

/**
 * Open the on-device screenshot editor (Crop with draggable handles & Paint/Hide sensitive info).
 * Resolves with:
 *   - edited File (PNG) when user taps "Done & Scan"
 *   - original File when user taps "Skip"
 *   - null when user cancels/closes
 */
export async function openImageEditor(file) {
  if (!file) return null;
  const mimeOk = file.type && ALLOWED_IMAGE_TYPES.has(file.type.toLowerCase());
  const extOk = ALLOWED_EXT_RE.test(file.name || '');
  if (!mimeOk && !extOk) return file;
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
    let activeHandle = null;
    let startPt = null;
    let startRect = null;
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
        const tol = getHitTolerance(displayCanvas);
        activeHandle = hitTestCrop(editorState.cropRect, pt, tol);
        startRect = editorState.cropRect ? { ...editorState.cropRect } : null;
        if (activeHandle === 'new') {
          editorState.cropRect = { x: Math.round(pt.x), y: Math.round(pt.y), w: 0, h: 0 };
        }
        drawPreview();
      }
    };

    const onPointerMove = (e) => {
      if (!editorState) return;
      const pt = getCanvasPoint(displayCanvas, e);

      if (!dragging) {
        if (editorState.mode === 'crop') {
          const hover = hitTestCrop(editorState.cropRect, pt, getHitTolerance(displayCanvas));
          displayCanvas.style.cursor = cursorForHandle(hover);
        } else {
          displayCanvas.style.cursor = 'crosshair';
        }
        return;
      }

      e.preventDefault();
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
        return;
      }

      const maxW = editorState.workingCanvas.width;
      const maxH = editorState.workingCanvas.height;
      const dx = pt.x - startPt.x;
      const dy = pt.y - startPt.y;

      if (activeHandle === 'new') {
        const nx = Math.min(startPt.x, pt.x);
        const ny = Math.min(startPt.y, pt.y);
        const nw = Math.abs(pt.x - startPt.x);
        const nh = Math.abs(pt.y - startPt.y);
        editorState.cropTouched = true;
        editorState.cropRect = {
          x: Math.round(nx),
          y: Math.round(ny),
          w: Math.round(nw),
          h: Math.round(nh),
        };
      } else if (activeHandle === 'move' && startRect) {
        editorState.cropTouched = true;
        editorState.cropRect = clampRect({ x: startRect.x + dx, y: startRect.y + dy, w: startRect.w, h: startRect.h }, maxW, maxH);
      } else if (startRect) {
        editorState.cropTouched = true;
        let left = startRect.x;
        let top = startRect.y;
        let right = startRect.x + startRect.w;
        let bottom = startRect.y + startRect.h;

        if (activeHandle.includes('w')) left = Math.max(0, Math.min(right - MIN_CROP_SIZE, startRect.x + dx));
        if (activeHandle.includes('e')) right = Math.min(maxW, Math.max(left + MIN_CROP_SIZE, startRect.x + startRect.w + dx));
        if (activeHandle.includes('n')) top = Math.max(0, Math.min(bottom - MIN_CROP_SIZE, startRect.y + dy));
        if (activeHandle.includes('s')) bottom = Math.min(maxH, Math.max(top + MIN_CROP_SIZE, startRect.y + startRect.h + dy));

        editorState.cropRect = {
          x: Math.round(left),
          y: Math.round(top),
          w: Math.round(right - left),
          h: Math.round(bottom - top),
        };
      }

      drawPreview();
      updateToolbarUI();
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
      if (editorState.mode === 'crop' && editorState.cropRect) {
        if (editorState.cropRect.w < MIN_CROP_SIZE || editorState.cropRect.h < MIN_CROP_SIZE) {
          // Restore previous crop box if user only accidentally tapped
          editorState.cropRect = startRect || makeDefaultCropRect(editorState.workingCanvas.width, editorState.workingCanvas.height);
        }
      }
      activeHandle = null;
      startRect = null;
      drawPreview();
      updateToolbarUI();
    };

    editorState = {
      originalFile: file,
      originalCanvas: origCanvas,
      workingCanvas: createOffscreenCopy(origCanvas),
      history: [],
      mode: 'crop',
      brushSize: 28,
      cropRect: makeDefaultCropRect(origCanvas.width, origCanvas.height),
      cropTouched: false,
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

    if (els.cropToolBtn) {
      els.cropToolBtn.onclick = () => {
        if (!editorState) return;
        editorState.mode = 'crop';
        if (!editorState.cropRect) {
          editorState.cropRect = makeDefaultCropRect(editorState.workingCanvas.width, editorState.workingCanvas.height);
        }
        drawPreview();
        updateToolbarUI();
      };
    }
    if (els.paintToolBtn) {
      els.paintToolBtn.onclick = () => {
        if (!editorState) return;
        editorState.mode = 'paint';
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
        editorState.cropRect = makeDefaultCropRect(editorState.workingCanvas.width, editorState.workingCanvas.height);
        drawPreview();
        updateToolbarUI();
      };
    }
    if (els.resetBtn) {
      els.resetBtn.onclick = () => {
        if (!editorState) return;
        editorState.workingCanvas = createOffscreenCopy(editorState.originalCanvas);
        editorState.history = [];
        editorState.cropRect = makeDefaultCropRect(editorState.workingCanvas.width, editorState.workingCanvas.height);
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
        if (editorState.mode === 'crop' && editorState.cropTouched && isCropSmallerThanCanvas(editorState.cropRect, editorState.workingCanvas)) {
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

    // Show modal first so getBoundingClientRect() has real dimensions for crisp handle sizing!
    modal.classList.remove('hidden');
    drawPreview();
    updateToolbarUI();
    requestAnimationFrame(() => {
      drawPreview();
      updateToolbarUI();
    });
  });
}

export function isImageEditorOpen() {
  return Boolean(editorState);
}

export function cancelImageEditor() {
  if (editorState) cleanup(null);
}
