const video = document.getElementById('video');
const cameraSelect = document.getElementById('cameraSelect');
const flipToggle = document.getElementById('flipToggle');
const hideButton = document.getElementById('hideButton');
const controlsPanel = document.getElementById('controlsPanel');
const statusBanner = document.getElementById('statusBanner');

let activeStream = null;
let controlsHidden = false;
let isDrawing = false;
let isSegmenting = false;
let activeSegmentationTarget = null;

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

function resizeSegmentationBuffers(width, halfHeight) {
  const buffers = [
    frameTopCanvas,
    frameBottomCanvas,
    maskTopCanvas,
    maskBottomCanvas,
    cutoutTopCanvas,
    cutoutBottomCanvas,
  ];

  for (const buffer of buffers) {
    if (buffer.width !== width || buffer.height !== halfHeight) {
      buffer.width = width;
      buffer.height = halfHeight;
    }
  }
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
  ctxTop.drawImage(video, 0, 0, w, h, 0, 0, w, h);
  ctxTop.drawImage(cutoutBottomCanvas, 0, 0, w, h);
  
  ctxBottom.drawImage(video, 0, h, w, h, 0, 0, w, h);
  ctxBottom.drawImage(cutoutTopCanvas, 0, 0, w, h);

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
