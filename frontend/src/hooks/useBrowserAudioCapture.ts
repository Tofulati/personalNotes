import { useRef, useCallback, useEffect } from 'react';

const TARGET_SAMPLE_RATE = 16000;
const WS_URL = 'ws://127.0.0.1:8000/ws/audio';

const LOOPBACK_DEVICE_HINTS = ['blackhole', 'loopback', 'soundflower', 'vb-audio', 'vb cable', 'virtual cable'];

function downsample(buffer: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return buffer;
  const ratio = fromRate / toRate;
  const newLength = Math.round(buffer.length / ratio);
  const result = new Float32Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const srcIndex = Math.floor(i * ratio);
    result[i] = buffer[Math.min(srcIndex, buffer.length - 1)];
  }
  return result;
}

function mixToMono(inputBuffer: AudioBuffer): Float32Array {
  const length = inputBuffer.length;
  const mono = new Float32Array(length);
  const numChannels = inputBuffer.numberOfChannels;
  for (let ch = 0; ch < numChannels; ch++) {
    const channel = inputBuffer.getChannelData(ch);
    for (let i = 0; i < length; i++) {
      mono[i] += channel[i];
    }
  }
  if (numChannels > 1) {
    for (let i = 0; i < length; i++) mono[i] /= numChannels;
  }
  return mono;
}

type CaptureStatus = 'idle' | 'connected' | 'error';
type CaptureMode = 'display' | 'loopback_device';

let hiddenVideoEl: HTMLVideoElement | null = null;

function ensureHiddenVideo(): HTMLVideoElement {
  if (!hiddenVideoEl) {
    hiddenVideoEl = document.createElement('video');
    hiddenVideoEl.muted = true;
    hiddenVideoEl.playsInline = true;
    hiddenVideoEl.style.cssText =
      'position:fixed;width:1px;height:1px;opacity:0;pointer-events:none;left:-9999px';
    document.body.appendChild(hiddenVideoEl);
  }
  return hiddenVideoEl;
}

function getDisplaySurface(stream: MediaStream): string | null {
  const videoTrack = stream.getVideoTracks()[0];
  if (!videoTrack) return null;
  try {
    const settings = videoTrack.getSettings() as MediaTrackSettings & { displaySurface?: string };
    return settings.displaySurface ?? null;
  } catch {
    return null;
  }
}

function noAudioError(surface: string | null, mode: CaptureMode): string {
  if (mode === 'loopback_device') {
    return 'Could not open the virtual audio device. Check macOS microphone permissions for your browser.';
  }
  if (surface === 'window') {
    return (
      'You shared an app window — that never includes meeting audio on macOS.\n\n' +
      'Try again and choose "Entire Screen" (not the Zoom window), then enable "Share system audio".\n\n' +
      'Or: play the recording in a Chrome tab and share that tab with "Share tab audio".'
    );
  }
  if (surface === 'browser') {
    return (
      'You shared a browser tab but tab audio is off.\n\n' +
      'Try again and check "Share tab audio" in the share dialog.'
    );
  }
  if (surface === 'monitor') {
    return (
      'Screen was shared but system audio is off.\n\n' +
      'Try again: pick "Entire Screen", then turn ON "Share system audio" (bottom of the dialog).\n\n' +
      'Tip: Play your Zoom recording in Chrome, share that tab, and enable "Share tab audio" — most reliable.'
    );
  }
  return (
    'No audio in this capture.\n\n' +
    'For Zoom recordings on macOS:\n' +
    '1. Open the recording in Chrome (zoom.us → Recordings → Play in browser)\n' +
    '2. Start meeting → share that Chrome tab → enable "Share tab audio"\n\n' +
    'OR share "Entire Screen" with "Share system audio" (not the Zoom app window).'
  );
}

function waitForAudioTrack(stream: MediaStream, timeoutMs = 4000): Promise<boolean> {
  if (stream.getAudioTracks().length > 0) return Promise.resolve(true);

  return new Promise((resolve) => {
    const deadline = setTimeout(() => resolve(false), timeoutMs);
    const onAddTrack = (event: MediaStreamTrackEvent) => {
      if (event.track.kind === 'audio') {
        clearTimeout(deadline);
        stream.removeEventListener('addtrack', onAddTrack);
        resolve(true);
      }
    };
    stream.addEventListener('addtrack', onAddTrack);
  });
}

async function tryDisplayMediaCapture(): Promise<MediaStream> {
  // Single picker — Chrome expects systemAudio inside audio, not at top level.
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: {
      systemAudio: 'include',
      suppressLocalAudioPlayback: false,
    } as MediaTrackConstraints,
  });

  const hasAudio = await waitForAudioTrack(stream);
  if (hasAudio && stream.getAudioTracks().length > 0) {
    return stream;
  }

  const surface = getDisplaySurface(stream);
  stream.getTracks().forEach((t) => t.stop());
  throw new Error(noAudioError(surface, 'display'));
}

async function tryLoopbackDeviceCapture(): Promise<MediaStream | null> {
  await navigator.mediaDevices.getUserMedia({ audio: true }).then((s) => {
    s.getTracks().forEach((t) => t.stop());
  }).catch(() => {});

  const devices = await navigator.mediaDevices.enumerateDevices();
  const loopback = devices.find(
    (d) =>
      d.kind === 'audioinput' &&
      LOOPBACK_DEVICE_HINTS.some((hint) => d.label.toLowerCase().includes(hint)),
  );

  if (!loopback) return null;

  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: { exact: loopback.deviceId },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  });
}

/**
 * Step 1 — call from the Start Meeting click (user gesture required).
 */
export async function requestDisplayAudioStream(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error('Screen capture is not supported in this browser. Use Chrome or Edge.');
  }

  captureState.mode = 'display';

  try {
    const stream = await tryDisplayMediaCapture();
    const video = ensureHiddenVideo();
    video.srcObject = stream;
    await video.play().catch(() => {});
    return stream;
  } catch (displayErr) {
    const loopbackStream = await tryLoopbackDeviceCapture();
    if (loopbackStream) {
      captureState.mode = 'loopback_device';
      return loopbackStream;
    }
    throw displayErr;
  }
}

/**
 * Step 2 — after POST /meetings succeeds.
 */
export async function connectBrowserAudioStream(stream: MediaStream): Promise<void> {
  await stopBrowserAudioCapture();

  const ws = new WebSocket(WS_URL);
  ws.binaryType = 'arraybuffer';
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Audio server connection timeout')), 8000);
    ws.onopen = () => {
      clearTimeout(timeout);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('Could not connect to audio server. Is the backend running?'));
    };
  });

  const audioCtx = new AudioContext();
  await audioCtx.resume();

  const source = audioCtx.createMediaStreamSource(stream);
  const processor = audioCtx.createScriptProcessor(4096, 2, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  processor.onaudioprocess = (event) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    const mono = mixToMono(event.inputBuffer);
    const resampled = downsample(mono, audioCtx.sampleRate, TARGET_SAMPLE_RATE);
    const payload = new ArrayBuffer(resampled.byteLength);
    new Float32Array(payload).set(resampled);
    ws.send(payload);
  };

  source.connect(processor);
  processor.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  captureState.stream = stream;
  captureState.ws = ws;
  captureState.audioCtx = audioCtx;
  captureState.processor = processor;
  captureState.source = source;
  captureState.silentGain = silentGain;
  captureState.status = 'connected';
}

export async function startBrowserAudioCapture(): Promise<void> {
  const stream = await requestDisplayAudioStream();
  await connectBrowserAudioStream(stream);
}

export async function stopBrowserAudioCapture(): Promise<void> {
  captureState.processor?.disconnect();
  captureState.source?.disconnect();
  captureState.silentGain?.disconnect();
  captureState.audioCtx?.close();
  captureState.ws?.close();
  captureState.stream?.getTracks().forEach((t) => t.stop());
  if (hiddenVideoEl) {
    hiddenVideoEl.srcObject = null;
  }
  captureState.stream = null;
  captureState.ws = null;
  captureState.audioCtx = null;
  captureState.processor = null;
  captureState.source = null;
  captureState.silentGain = null;
  captureState.status = 'idle';
  captureState.mode = 'display';
}

const captureState = {
  stream: null as MediaStream | null,
  ws: null as WebSocket | null,
  audioCtx: null as AudioContext | null,
  processor: null as ScriptProcessorNode | null,
  source: null as MediaStreamAudioSourceNode | null,
  silentGain: null as GainNode | null,
  status: 'idle' as CaptureStatus,
  mode: 'display' as CaptureMode,
};

export function useBrowserAudioCapture(enabled: boolean, _activeMeetingId: number | null) {
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const stopCapture = useCallback(() => {
    stopBrowserAudioCapture();
  }, []);

  useEffect(() => {
    if (!enabled) stopCapture();
    return () => {
      if (!enabledRef.current) stopCapture();
    };
  }, [enabled, stopCapture]);

  return { stopCapture };
}
