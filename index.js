const video = document.getElementById('video');
const cameraSelect = document.getElementById('cameraSelect');
const flipToggle = document.getElementById('flipToggle');
const maskEffectSelect = document.getElementById('maskEffectSelect');
const effectStrengthInput = document.getElementById('effectStrength');
const effectStrengthLabel = document.getElementById('effectStrengthLabel');
const hideButton = document.getElementById('hideButton');
const controlsPanel = document.getElementById('controlsPanel');
const statusBanner = document.getElementById('statusBanner');

let activeStream = null;
let controlsHidden = false;
let isDrawing = false;
let isSegmenting = false;
let activeSegmentationTarget = null;
let maskEffectMode = 'smooth';
let effectStrength = Number(effectStrengthInput?.value || 10);
const effectDisplayNames = {
  smooth: 'Smooth cutout',
  pixelate: 'Pixelated',
  ascii: 'ASCII',
  duotone: 'Duotone tint',
};

let w, h;

function setStatus(message) {
  statusBanner.textContent = message;
}

function syncVideoAndCanvasSize() {
  const w = video.videoWidth;
  const h = video.videoHeight;
  const halfH = Math.floor(h / 2);

  if (!w || !h) {
    return;
  }

  // Keep element dimensions aligned to the active camera stream.
  video.width = w;
  video.height = h;

  canvasTop.width = w;
  canvasTop.height = halfH;
  canvasBottom.width = w;
  canvasBottom.height = halfH;

  resizeSegmentationBuffers(w, halfH);
}

function stopActiveStream() {
  if (!activeStream) {
    return;
  }

  for (const track of activeStream.getTracks()) {
    track.stop();
  }

  activeStream = null;
}

async function loadCameraList() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cameras = devices.filter((device) => device.kind === 'videoinput');

  cameraSelect.innerHTML = '';

  cameras.forEach((camera, index) => {
    const option = document.createElement('option');
    option.value = camera.deviceId;
    option.textContent = camera.label || `Camera ${index + 1}`;
    cameraSelect.appendChild(option);
  });

  cameraSelect.disabled = cameras.length === 0;

  return cameras;
}

async function startCamera(deviceId) {
  stopActiveStream();

  const constraints = {
    video: deviceId ? { deviceId: { exact: deviceId } } : true,
    audio: false,
  };

  try {
    setStatus('Starting camera...');
    activeStream = await navigator.mediaDevices.getUserMedia(constraints);
    video.srcObject = activeStream;
    await video.play();
    syncVideoAndCanvasSize();

    const activeTrack = activeStream.getVideoTracks()[0];
    const activeDeviceId = activeTrack?.getSettings?.().deviceId;
    if (activeDeviceId) {
      cameraSelect.value = activeDeviceId;
    }

    setStatus('Camera ready. Use the menu to switch feeds or flip the preview.');
  } catch (error) {
    console.error(error);
    setStatus('Unable to open the selected camera. Grant access and try again.');
  }
}

function syncFlipState() {
  document.body.classList.toggle('flipped', flipToggle.checked);
}

function setControlsVisibility(hidden) {
  controlsHidden = hidden;
  document.body.classList.toggle('controls-hidden', hidden);
  hideButton.textContent = hidden ? 'S' : 'H';
  hideButton.setAttribute('aria-label', hidden ? 'Show controls' : 'Hide controls');
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return;
    }

    await document.documentElement.requestFullscreen();
  } catch (error) {
    console.error(error);
    setStatus('Fullscreen is not available in this browser or context.');
  }
}

// Display canvases (rendered to screen)
const canvasTop = document.getElementById('canvas-top');
const ctxTop = canvasTop.getContext('2d');
const canvasBottom = document.getElementById('canvas-bottom');  
const ctxBottom = canvasBottom.getContext('2d');

// Hidden buffers for segmentation pipeline
const frameTopCanvas = document.createElement('canvas');
const frameTopCtx = frameTopCanvas.getContext('2d');
const frameBottomCanvas = document.createElement('canvas');
const frameBottomCtx = frameBottomCanvas.getContext('2d');

const maskTopCanvas = document.createElement('canvas');
const maskTopCtx = maskTopCanvas.getContext('2d');
const maskBottomCanvas = document.createElement('canvas');
const maskBottomCtx = maskBottomCanvas.getContext('2d');

// Cutout buffers (subject-only, no background)
const cutoutTopCanvas = document.createElement('canvas');
const cutoutTopCtx = cutoutTopCanvas.getContext('2d');
const cutoutBottomCanvas = document.createElement('canvas');
const cutoutBottomCtx = cutoutBottomCanvas.getContext('2d');

// Effect buffers that are composited into the final output.
const effectTopCanvas = document.createElement('canvas');
const effectTopCtx = effectTopCanvas.getContext('2d');
const effectBottomCanvas = document.createElement('canvas');
const effectBottomCtx = effectBottomCanvas.getContext('2d');
const asciiSampleCanvas = document.createElement('canvas');
const asciiSampleCtx = asciiSampleCanvas.getContext('2d');

function resizeSegmentationBuffers(width, halfHeight) {
  const buffers = [
    frameTopCanvas,
    frameBottomCanvas,
    maskTopCanvas,
    maskBottomCanvas,
    cutoutTopCanvas,
    cutoutBottomCanvas,
    effectTopCanvas,
    effectBottomCanvas,
    asciiSampleCanvas,
  ];

  for (const buffer of buffers) {
    if (buffer.width !== width || buffer.height !== halfHeight) {
      buffer.width = width;
      buffer.height = halfHeight;
    }
  }
}

function updateEffectStrengthLabel() {
  if (!effectStrengthLabel || !effectStrengthInput) {
    return;
  }

  const value = Number(effectStrengthInput.value);
  if (maskEffectMode === 'ascii') {
    effectStrengthLabel.textContent = `ASCII cell size (${value})`;
    return;
  }

  if (maskEffectMode === 'pixelate') {
    effectStrengthLabel.textContent = `Pixel block size (${value})`;
    return;
  }

  if (maskEffectMode === 'duotone') {
    effectStrengthLabel.textContent = `Tint intensity (${value})`;
    return;
  }

  effectStrengthLabel.textContent = `Effect strength (${value})`;
}

function applyPixelateEffect(sourceCanvas, targetCtx, width, height, blockSize) {
  const downsampleW = Math.max(1, Math.floor(width / blockSize));
  const downsampleH = Math.max(1, Math.floor(height / blockSize));

  asciiSampleCtx.clearRect(0, 0, width, height);
  asciiSampleCtx.imageSmoothingEnabled = false;
  asciiSampleCtx.drawImage(sourceCanvas, 0, 0, downsampleW, downsampleH);
  asciiSampleCtx.drawImage(asciiSampleCanvas, 0, 0, downsampleW, downsampleH, 0, 0, width, height);
  asciiSampleCtx.imageSmoothingEnabled = true;

  const imageData = asciiSampleCtx.getImageData(0, 0, width, height);
  const data = imageData.data;

  // Add color quantization so the pixelation is clearly visible.
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) {
      continue;
    }

    data[i] = Math.round(data[i] / 32) * 32;
    data[i + 1] = Math.round(data[i + 1] / 32) * 32;
    data[i + 2] = Math.round(data[i + 2] / 32) * 32;
  }

  asciiSampleCtx.putImageData(imageData, 0, 0);

  targetCtx.clearRect(0, 0, width, height);
  targetCtx.drawImage(asciiSampleCanvas, 0, 0, width, height);
}

function applyAsciiEffect(sourceCanvas, targetCtx, width, height, cellSize) {
  const glyphs = ' .,:;ox%#@';
  asciiSampleCtx.clearRect(0, 0, width, height);
  asciiSampleCtx.drawImage(sourceCanvas, 0, 0, width, height);
  const sourceData = asciiSampleCtx.getImageData(0, 0, width, height).data;

  targetCtx.clearRect(0, 0, width, height);
  targetCtx.fillStyle = 'rgba(0, 0, 0, 0.28)';
  targetCtx.fillRect(0, 0, width, height);
  targetCtx.textAlign = 'center';
  targetCtx.textBaseline = 'middle';
  targetCtx.font = `${cellSize}px monospace`;

  for (let y = 0; y < height; y += cellSize) {
    for (let x = 0; x < width; x += cellSize) {
      const px = Math.min(width - 1, x + Math.floor(cellSize / 2));
      const py = Math.min(height - 1, y + Math.floor(cellSize / 2));
      const idx = (py * width + px) * 4;

      const alpha = sourceData[idx + 3];
      if (alpha < 20) {
        continue;
      }

      const r = sourceData[idx];
      const g = sourceData[idx + 1];
      const b = sourceData[idx + 2];
      const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const glyphIndex = Math.min(glyphs.length - 1, Math.floor(luma * glyphs.length));
      const glyph = glyphs[glyphIndex];

      targetCtx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.max(0.45, alpha / 255)})`;
      targetCtx.fillText(glyph, px, py);
    }
  }
}

function applyDuotoneEffect(sourceCanvas, targetCtx, width, height, strength) {
  targetCtx.clearRect(0, 0, width, height);
  targetCtx.drawImage(sourceCanvas, 0, 0, width, height);

  const imageData = targetCtx.getImageData(0, 0, width, height);
  const data = imageData.data;
  const blend = Math.min(1, Math.max(0, strength / 32));

  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    if (alpha === 0) {
      continue;
    }

    const gray = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
    const t = gray / 255;

    const darkR = 28;
    const darkG = 15;
    const darkB = 44;
    const lightR = 78;
    const lightG = 239;
    const lightB = 255;

    const tintR = darkR + (lightR - darkR) * t;
    const tintG = darkG + (lightG - darkG) * t;
    const tintB = darkB + (lightB - darkB) * t;

    data[i] = Math.round(data[i] * (1 - blend) + tintR * blend);
    data[i + 1] = Math.round(data[i + 1] * (1 - blend) + tintG * blend);
    data[i + 2] = Math.round(data[i + 2] * (1 - blend) + tintB * blend);
  }

  targetCtx.putImageData(imageData, 0, 0);
}

function renderMaskEffect(sourceCanvas, targetCtx) {
  if (!w || !h) {
    return;
  }

  targetCtx.clearRect(0, 0, w, h);

  if (maskEffectMode === 'smooth') {
    targetCtx.drawImage(sourceCanvas, 0, 0, w, h);
    return;
  }

  if (maskEffectMode === 'pixelate') {
    applyPixelateEffect(sourceCanvas, targetCtx, w, h, Math.max(4, effectStrength * 2));
    return;
  }

  if (maskEffectMode === 'ascii') {
    applyAsciiEffect(sourceCanvas, targetCtx, w, h, Math.max(10, effectStrength * 2));
    return;
  }

  if (maskEffectMode === 'duotone') {
    applyDuotoneEffect(sourceCanvas, targetCtx, w, h, effectStrength);
    return;
  }

  targetCtx.drawImage(sourceCanvas, 0, 0, w, h);
}

function updateTopCutout() {
  if (!w || !h) {
    return;
  }

  cutoutTopCtx.clearRect(0, 0, w, h);
  cutoutTopCtx.drawImage(frameTopCanvas, 0, 0, w, h);
  cutoutTopCtx.globalCompositeOperation = 'destination-in';
  cutoutTopCtx.drawImage(maskTopCanvas, 0, 0, w, h);
  cutoutTopCtx.globalCompositeOperation = 'source-over';
}

function updateBottomCutout() {
  if (!w || !h) {
    return;
  }

  cutoutBottomCtx.clearRect(0, 0, w, h);
  cutoutBottomCtx.drawImage(frameBottomCanvas, 0, 0, w, h);
  cutoutBottomCtx.globalCompositeOperation = 'destination-in';
  cutoutBottomCtx.drawImage(maskBottomCanvas, 0, 0, w, h);
  cutoutBottomCtx.globalCompositeOperation = 'source-over';
}

const selfieSegmentation = new SelfieSegmentation({
  locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`,
});

selfieSegmentation.setOptions({ modelSelection: 1 });

selfieSegmentation.onResults((results) => {
  if (!w || !h) {
    return;
  }

  if (activeSegmentationTarget === 'top') {
    maskTopCtx.clearRect(0, 0, w, h);
    maskTopCtx.drawImage(results.segmentationMask, 0, 0, w, h);

    updateTopCutout();
    return;
  }

  if (activeSegmentationTarget === 'bottom') {
    maskBottomCtx.clearRect(0, 0, w, h);
    maskBottomCtx.drawImage(results.segmentationMask, 0, 0, w, h);

    updateBottomCutout();
  }
});

async function segmentHalves() {
  if (isSegmenting || !w || !h) {
    return;
  }

  isSegmenting = true;

  try {
    frameTopCtx.drawImage(video, 0, 0, w, h, 0, 0, w, h);
    activeSegmentationTarget = 'top';
    await selfieSegmentation.send({ image: frameTopCanvas });

    frameBottomCtx.drawImage(video, 0, h, w, h, 0, 0, w, h);
    activeSegmentationTarget = 'bottom';
    await selfieSegmentation.send({ image: frameBottomCanvas });
  } finally {
    activeSegmentationTarget = null;
    isSegmenting = false;
  }
}

function draw() {
  if (video.readyState < 2) {
    requestAnimationFrame(draw);
    return;
  }

  syncVideoAndCanvasSize();

  w = video.videoWidth;
  h = Math.floor(video.videoHeight / 2);

  // Composite display: base video + opposite half's segmented subject.
  renderMaskEffect(cutoutBottomCanvas, effectBottomCtx);
  ctxTop.drawImage(video, 0, 0, w, h, 0, 0, w, h);
  ctxTop.drawImage(effectBottomCanvas, 0, 0, w, h);
  
  renderMaskEffect(cutoutTopCanvas, effectTopCtx);
  ctxBottom.drawImage(video, 0, h, w, h, 0, 0, w, h);
  ctxBottom.drawImage(effectTopCanvas, 0, 0, w, h);

  void segmentHalves();

  requestAnimationFrame(draw);
}

async function initialize() {
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('This browser does not support camera access.');
    cameraSelect.disabled = true;
    flipToggle.disabled = true;
    hideButton.disabled = true;
    return;
  }

  try {
    await startCamera();
    await loadCameraList();

    if (!isDrawing) {
      isDrawing = true;
      draw();
    }
  } catch (error) {
    console.error(error);
    setStatus('Camera initialization failed. Check browser permissions.');
  }
}

cameraSelect.addEventListener('change', () => {
  startCamera(cameraSelect.value);
});

flipToggle.addEventListener('change', syncFlipState);

maskEffectSelect.addEventListener('change', () => {
  maskEffectMode = maskEffectSelect.value;
  updateEffectStrengthLabel();
  setStatus(`Mask effect: ${effectDisplayNames[maskEffectMode] || maskEffectMode}`);
});

effectStrengthInput.addEventListener('input', () => {
  effectStrength = Number(effectStrengthInput.value);
  updateEffectStrengthLabel();
});

hideButton.addEventListener('click', () => {
  setControlsVisibility(!controlsHidden);
});

document.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() === 'h' && !event.repeat) {
    setControlsVisibility(!controlsHidden);
    return;
  }

  if (event.key.toLowerCase() === 'f' && !event.repeat) {
    void toggleFullscreen();
  }
});

navigator.mediaDevices?.addEventListener?.('devicechange', async () => {
  const currentDeviceId = cameraSelect.value;
  const cameras = await loadCameraList();
  if (cameras.length > 0 && cameras.some((camera) => camera.deviceId === currentDeviceId)) {
    cameraSelect.value = currentDeviceId;
  } else if (cameras.length > 0) {
    cameraSelect.value = cameras[0].deviceId;
    await startCamera(cameraSelect.value);
  }
});

initialize();
updateEffectStrengthLabel();
