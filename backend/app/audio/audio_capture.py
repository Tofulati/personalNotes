import sounddevice as sd
import numpy as np
import queue
import threading

class AudioCapture:
    def __init__(self, device_id=None, sample_rate=16000, channels=1):
        self.device_id = device_id
        self.sample_rate = sample_rate
        self.channels = channels
        self.audio_queue = queue.Queue()
        self._stream = None
        self._is_running = False
        self._browser_mode = False

    def set_device_id(self, device_id):
        self.device_id = device_id

    def set_browser_mode(self, enabled: bool):
        self._browser_mode = enabled

    def feed_browser_audio(self, audio_chunk: np.ndarray):
        """Accept float32 PCM from browser WebSocket (mono, target sample_rate)."""
        if not self._is_running:
            return
        if audio_chunk.ndim > 1:
            audio_chunk = np.mean(audio_chunk, axis=1)
        self.audio_queue.put(audio_chunk.astype(np.float32, copy=False))

    def _audio_callback(self, indata, frames, time, status):
        """This is called for each audio block by sounddevice."""
        if status:
            pass # Ignore small underruns for now
        data = indata.copy()
        if data.ndim > 1 and data.shape[1] > 1:
            data = np.mean(data, axis=1, keepdims=True)
        self.audio_queue.put(data)
        
    def start(self):
        if self._is_running:
            return

        self._is_running = True
        if self._browser_mode:
            print("Started browser audio capture (waiting for WebSocket feed)")
            return

        device_info = sd.query_devices(self.device_id)
        device_channels = min(int(device_info["max_input_channels"]), 2)
        capture_channels = max(1, device_channels)

        self._stream = sd.InputStream(
            device=self.device_id,
            samplerate=self.sample_rate,
            channels=capture_channels,
            dtype='float32',
            callback=self._audio_callback
        )
        self._stream.start()
        print(f"Started audio capture on device {self.device_id} ({device_info['name']}, {capture_channels}ch)")
        
    def stop(self):
        if not self._is_running:
            return
            
        self._is_running = False
        if self._stream:
            self._stream.stop()
            self._stream.close()
        print("Stopped audio capture")
        
    def get_audio_queue(self):
        return self.audio_queue
