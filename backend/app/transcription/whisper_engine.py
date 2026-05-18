import numpy as np
import threading
import queue
from faster_whisper import WhisperModel

class WhisperEngine:
    def __init__(self, audio_capture, model_size="base.en", device="cpu"):
        self.audio_capture = audio_capture
        self.model_size = model_size
        self.device = device
        self.model = None
        self._is_running = False
        self._thread = None
        self.transcript_callbacks = []
        
    def register_callback(self, callback):
        self.transcript_callbacks.append(callback)
        
    def _notify_callbacks(self, text):
        for callback in self.transcript_callbacks:
            try:
                callback(text)
            except Exception as e:
                print(f"Error in callback: {e}")
            
    def _process_audio(self):
        print(f"Loading Whisper model '{self.model_size}' on {self.device}...")
        # compute_type "int8" is good for cpu to save memory and increase speed
        self.model = WhisperModel(self.model_size, device=self.device, compute_type="int8")
        print("Whisper model loaded!")
        
        audio_queue = self.audio_capture.get_audio_queue()
        sample_rate = self.audio_capture.sample_rate
        
        # Buffer to accumulate audio
        buffer = np.array([], dtype=np.float32)
        
        # How many seconds of audio to accumulate before transcribing
        CHUNK_DURATION = 3.0
        SAMPLES_PER_CHUNK = int(sample_rate * CHUNK_DURATION)
        
        while self._is_running:
            try:
                # Wait for audio data
                audio_data = audio_queue.get(timeout=1.0)
                buffer = np.concatenate((buffer, audio_data.flatten()))
                
                # If we have enough audio, transcribe it
                if len(buffer) >= SAMPLES_PER_CHUNK:
                    # Make a copy for transcription and clear buffer
                    audio_to_process = buffer.copy()
                    buffer = np.array([], dtype=np.float32)
                    
                    segments, info = self.model.transcribe(audio_to_process, beam_size=5)
                    
                    text = " ".join([segment.text for segment in segments])
                    text = text.strip()
                    if text:
                        print(f"[Transcript]: {text}")
                        self._notify_callbacks(text)
                        
            except queue.Empty:
                continue
            except Exception as e:
                print(f"Transcription error: {e}")

    def start(self):
        if self._is_running:
            return
            
        self._is_running = True
        self._thread = threading.Thread(target=self._process_audio, daemon=True)
        self._thread.start()
        print("Started transcription engine")
        
    def stop(self):
        self._is_running = False
        if self._thread:
            self._thread.join(timeout=2.0)
        print("Stopped transcription engine")
