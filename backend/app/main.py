from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from app.audio.audio_capture import AudioCapture
from app.transcription.whisper_engine import WhisperEngine
from app.database.session import init_db, get_db
from app.database.models import Meeting, TranscriptChunk, Summary
from app.summarization.worker import SummarizationWorker
from app.summarization.finalize import finalize_meeting_summary
from app.embeddings.ollama_embed import OllamaEmbeddings
from app.database.chroma_client import chroma_db
from sqlalchemy.orm import Session
from pydantic import BaseModel
import asyncio
import time
import json as json_lib
import os
import sounddevice as sd

# ─── Settings Persistence ───
SETTINGS_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "data", "settings.json")

DEFAULT_SETTINGS = {
    "audio_device_id": 0,
    "audio_source": "microphone",  # microphone | desktop | browser  (loopback = desktop)
    "whisper_model": "base.en",
    "ollama_model": "llama3.2:3b",
    "ollama_base_url": "http://localhost:11434",
    "summarization_interval": 30,
    "web_search_enabled": True,
}

LOOPBACK_KEYWORDS = (
    "blackhole",
    "loopback",
    "soundflower",
    "vb-audio",
    "vb cable",
    "virtual cable",
    "stereo mix",
    "what u hear",
    "monitor",
)

def load_settings() -> dict:
    try:
        with open(SETTINGS_PATH, "r") as f:
            saved = json_lib.load(f)
            return {**DEFAULT_SETTINGS, **saved}
    except (FileNotFoundError, json_lib.JSONDecodeError):
        return dict(DEFAULT_SETTINGS)

def save_settings(settings: dict):
    os.makedirs(os.path.dirname(SETTINGS_PATH), exist_ok=True)
    with open(SETTINGS_PATH, "w") as f:
        json_lib.dump(settings, f, indent=2)

app_settings = load_settings()

# ─── Pydantic Models ───
class MeetingCreate(BaseModel):
    title: str = "New Meeting"
    context: str = ""

class ChatRequest(BaseModel):
    query: str

class AnalyzeRequest(BaseModel):
    meeting_id: int
    text: str

class SettingsUpdate(BaseModel):
    audio_device_id: int | None = None
    audio_source: str | None = None
    whisper_model: str | None = None
    ollama_model: str | None = None
    ollama_base_url: str | None = None
    summarization_interval: int | None = None
    web_search_enabled: bool | None = None

app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Global instances
audio_capture = AudioCapture(device_id=app_settings["audio_device_id"])
audio_capture.set_browser_mode(app_settings.get("audio_source") == "browser")
whisper_engine = WhisperEngine(audio_capture, model_size=app_settings["whisper_model"])
summarization_worker = SummarizationWorker(
    interval_seconds=app_settings["summarization_interval"],
    model=app_settings["ollama_model"],
    base_url=app_settings["ollama_base_url"]
)

active_meeting_id = None
meeting_start_time = None

# Connected websockets
connected_clients = set()

# Main event loop for threadsafe coroutines
app_loop = None

def broadcast_transcript(text: str):
    """Callback triggered by the transcription thread."""
    global active_meeting_id, meeting_start_time
    
    # Save to database if a meeting is active
    if active_meeting_id:
        try:
            from app.database.session import SessionLocal
            db = SessionLocal()
            
            # Simple relative timestamp
            ts_end = time.time() - meeting_start_time if meeting_start_time else 0.0
            ts_start = max(0.0, ts_end - 3.0) # Approx 3 seconds chunk
            
            chunk = TranscriptChunk(
                meeting_id=active_meeting_id,
                text=text,
                timestamp_start=ts_start,
                timestamp_end=ts_end
            )
            db.add(chunk)
            db.commit()
            db.close()
        except Exception as e:
            print(f"Failed to save chunk: {e}")

    # Broadcast via websocket
    global app_loop
    if app_loop is None:
        return
        
    for client in list(connected_clients):
        asyncio.run_coroutine_threadsafe(
            client.send_json({"type": "transcript", "text": text}),
            app_loop
        )

whisper_engine.register_callback(broadcast_transcript)

@app.on_event("startup")
async def startup_event():
    global app_loop
    app_loop = asyncio.get_event_loop()
    print("Starting services...")
    init_db()
    # Audio and whisper start lazily when a meeting begins
    summarization_worker.start()

@app.on_event("shutdown")
async def shutdown_event():
    print("Shutting down services...")
    summarization_worker.stop()
    if whisper_engine._is_running:
        whisper_engine.stop()
    if audio_capture._is_running:
        audio_capture.stop()

@app.get("/")
def root():
    return {"status": "running"}

def _is_loopback_device(name: str) -> bool:
    lower = name.lower()
    return any(keyword in lower for keyword in LOOPBACK_KEYWORDS)


@app.get("/audio_devices")
def list_audio_devices():
    devices = sd.query_devices()
    result = []
    for i, d in enumerate(devices):
        if d["max_input_channels"] > 0:
            is_loopback = _is_loopback_device(d["name"])
            label = d["name"]
            if is_loopback:
                label = f"🔊 System audio: {d['name']}"
            result.append({
                "id": i,
                "name": d["name"],
                "label": label,
                "channels": d["max_input_channels"],
                "sample_rate": d["default_samplerate"],
                "is_loopback": is_loopback,
            })
    return result

@app.get("/ollama_models")
def list_ollama_models():
    import requests
    try:
        res = requests.get(f"{app_settings['ollama_base_url']}/api/tags", timeout=5)
        res.raise_for_status()
        models = res.json().get("models", [])
        return [{"name": m["name"], "size": m.get("size", 0)} for m in models]
    except Exception as e:
        return []

@app.get("/settings")
def get_settings():
    return app_settings

@app.put("/settings")
def update_settings(updates: SettingsUpdate):
    global app_settings
    changed = {}
    for key, val in updates.model_dump(exclude_none=True).items():
        if app_settings.get(key) != val:
            app_settings[key] = val
            changed[key] = val
    save_settings(app_settings)
    restart_keys = {"audio_device_id", "audio_source", "whisper_model", "ollama_model", "summarization_interval"}
    if "audio_source" in changed or "audio_device_id" in changed:
        audio_capture.set_device_id(app_settings.get("audio_device_id", 0))
        audio_capture.set_browser_mode(app_settings.get("audio_source") == "browser")
    return {
        "status": "saved",
        "settings": app_settings,
        "changed": changed,
        "restart_required": bool(set(changed.keys()) & restart_keys),
    }


def _summary_to_dict(summary: Summary) -> dict:
    return {
        "id": summary.id,
        "meeting_id": summary.meeting_id,
        "topics": summary.topics,
        "action_items": summary.action_items,
        "glossary": summary.glossary,
        "summary_text": summary.summary_text or "",
        "is_final": bool(summary.is_final),
        "created_at": summary.created_at.isoformat() if summary.created_at else None,
    }


def _normalize_audio_source(source: str) -> str:
    """loopback is the legacy name for desktop-only system audio capture."""
    if source == "loopback":
        return "desktop"
    return source


def _find_loopback_device_id() -> int | None:
    devices = sd.query_devices()
    for i, d in enumerate(devices):
        if d["max_input_channels"] > 0 and _is_loopback_device(d["name"]):
            return i
    return None


def get_desktop_audio_status() -> dict:
    """Check whether native desktop audio capture is available (virtual loopback device)."""
    loopback_id = _find_loopback_device_id()
    devices = sd.query_devices()
    loopback_devices = []
    for i, d in enumerate(devices):
        if d["max_input_channels"] > 0 and _is_loopback_device(d["name"]):
            loopback_devices.append({"id": i, "name": d["name"]})

    ready = loopback_id is not None
    return {
        "ready": ready,
        "device_id": loopback_id,
        "devices": loopback_devices,
        "platform": "darwin" if os.uname().sysname == "Darwin" else os.uname().sysname.lower(),
        "setup": [
            {
                "title": "Install BlackHole (free)",
                "detail": "In Terminal: brew install blackhole-2ch",
                "link": "https://github.com/ExistentialAudio/BlackHole",
            },
            {
                "title": "Route Mac audio into BlackHole",
                "detail": (
                    "Open Audio MIDI Setup → + → Create Multi-Output Device. "
                    "Check your speakers/headphones AND BlackHole 2ch. "
                    "Set Mac sound output to that Multi-Output Device so you still hear audio while we record it."
                ),
            },
            {
                "title": "Select Desktop audio in this app",
                "detail": 'Settings → Audio Source → "Desktop audio (system)" → Save, then start a meeting.',
            },
        ],
    }


@app.get("/desktop-audio/status")
def desktop_audio_status():
    return get_desktop_audio_status()


def _apply_audio_settings() -> dict:
    """Sync capture config from settings; auto-pick loopback device when needed."""
    source = _normalize_audio_source(app_settings.get("audio_source", "microphone"))
    audio_capture.set_browser_mode(source == "browser")
    warning = None

    if source == "browser":
        return {"audio_source": source, "device_name": "browser", "warning": warning}

    device_id = app_settings.get("audio_device_id", 0)
    devices = sd.query_devices()

    if source == "desktop":
        loopback_id = _find_loopback_device_id()
        if loopback_id is None:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Desktop audio is not set up yet. Install BlackHole (brew install blackhole-2ch), "
                    "route system sound to it via a Multi-Output Device, then choose Desktop audio in Settings. "
                    "See GET /desktop-audio/status for steps."
                ),
            )
        device_id = loopback_id
        app_settings["audio_device_id"] = loopback_id
        app_settings["audio_source"] = "desktop"
        save_settings(app_settings)

    if device_id >= len(devices):
        device_id = sd.default.device[0]
    audio_capture.set_device_id(device_id)
    device_name = devices[device_id]["name"] if device_id < len(devices) else "unknown"
    return {
        "audio_source": source,
        "device_id": device_id,
        "device_name": device_name,
        "warning": warning,
        "desktop_audio": source == "desktop",
    }


def _start_capture_pipeline():
    if not audio_capture._is_running:
        audio_capture.start()
    if not whisper_engine._is_running:
        whisper_engine.start()


def _stop_capture_pipeline():
    if whisper_engine._is_running:
        whisper_engine.stop()
    if audio_capture._is_running:
        audio_capture.stop()

@app.post("/meetings")
def create_meeting(request: MeetingCreate, db: Session = Depends(get_db)):
    global active_meeting_id, meeting_start_time
    
    if active_meeting_id is not None:
        raise HTTPException(status_code=409, detail="A meeting is already in progress. End it first.")
    
    meeting = Meeting(title=request.title, context=request.context)
    db.add(meeting)
    db.commit()
    db.refresh(meeting)
    
    active_meeting_id = meeting.id
    meeting_start_time = time.time()

    audio_info = _apply_audio_settings()
    _start_capture_pipeline()

    return {
        "status": "started",
        "meeting_id": meeting.id,
        "title": meeting.title,
        "audio_source": audio_info["audio_source"],
        "audio_device": audio_info.get("device_name"),
        "warning": audio_info.get("warning"),
    }

@app.post("/meetings/end")
def end_meeting(db: Session = Depends(get_db)):
    global active_meeting_id
    ended_meeting_id = active_meeting_id
    active_meeting_id = None

    _stop_capture_pipeline()

    final_summary = None
    if ended_meeting_id:
        try:
            summarization_worker.client.model = app_settings["ollama_model"]
            summarization_worker.client.base_url = app_settings["ollama_base_url"]
            summary = finalize_meeting_summary(
                ended_meeting_id,
                db,
                client=summarization_worker.client,
            )
            if summary:
                final_summary = _summary_to_dict(summary)
        except Exception as e:
            print(f"Failed to finalize meeting summary: {e}")

    return {
        "status": "ended",
        "meeting_id": ended_meeting_id,
        "final_summary": final_summary,
    }

@app.get("/meetings/active")
def get_active_meeting():
    global active_meeting_id
    if active_meeting_id:
        return {"active": True, "meeting_id": active_meeting_id}
    return {"active": False}

@app.get("/meetings")
def get_meetings(db: Session = Depends(get_db)):
    return db.query(Meeting).order_by(Meeting.created_at.desc()).all()

@app.get("/meetings/{meeting_id}")
def get_meeting(meeting_id: int, db: Session = Depends(get_db)):
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")
    chunks = db.query(TranscriptChunk).filter(TranscriptChunk.meeting_id == meeting_id).order_by(TranscriptChunk.id).all()
    summaries = (
        db.query(Summary)
        .filter(Summary.meeting_id == meeting_id)
        .order_by(Summary.is_final.desc(), Summary.created_at.desc())
        .all()
    )
    return {
        "meeting": meeting,
        "chunks": chunks,
        "summaries": [_summary_to_dict(s) for s in summaries],
    }

def _web_search(query: str, max_results: int = 3) -> list[dict]:
    """Perform a DuckDuckGo search and return top results."""
    try:
        from duckduckgo_search import DDGS
        with DDGS() as ddgs:
            results = list(ddgs.text(query, max_results=max_results))
            return [{"title": r.get("title", ""), "body": r.get("body", ""), "href": r.get("href", "")} for r in results]
    except Exception as e:
        print(f"Web search error: {e}")
        return []

class WebSearchRequest(BaseModel):
    query: str

@app.post("/web_search")
def web_search(request: WebSearchRequest):
    results = _web_search(request.query)
    return {"results": results}

@app.post("/analyze_chunk")
def analyze_chunk(request: AnalyzeRequest, db: Session = Depends(get_db)):
    meeting = db.query(Meeting).filter(Meeting.id == request.meeting_id).first()
    context_str = f"Meeting Context/Goal: {meeting.context}\n" if meeting and meeting.context else ""
    
    recent_chunks = db.query(TranscriptChunk).filter(TranscriptChunk.meeting_id == request.meeting_id).order_by(TranscriptChunk.id.desc()).limit(5).all()
    recent_text = "\n".join([c.text for c in reversed(recent_chunks)])
    
    # Web search for additional context
    web_results = _web_search(request.text, max_results=3) if app_settings.get("web_search_enabled", True) else []
    web_context = ""
    sources = []
    if web_results:
        snippets = []
        for r in web_results:
            snippets.append(f"- {r['title']}: {r['body']}")
            sources.append({"title": r["title"], "url": r["href"]})
        web_context = "\n\n    Web Search Results (use these for accurate definitions):\n" + "\n".join(snippets)
    
    prompt = f"""Identify the key term, concept, or proper noun in this snippet. Give a concise 1-sentence definition of what it means in this specific context. If web search results are provided, use them for accuracy.

    {context_str}Recent transcript for context:
    {recent_text}
    {web_context}

    Snippet: {request.text}
    """
    import requests
    try:
        res = requests.post(f"{app_settings['ollama_base_url']}/api/generate", json={
            "model": app_settings["ollama_model"],
            "prompt": prompt,
            "stream": False
        })
        res.raise_for_status()
        analysis = res.json().get("response", "Could not analyze.")
        return {"analysis": analysis, "sources": sources}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.delete("/meetings/{meeting_id}")
def delete_meeting(meeting_id: int, db: Session = Depends(get_db)):
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        raise HTTPException(status_code=404, detail="Meeting not found")
    
    try:
        chunks = db.query(TranscriptChunk).filter(TranscriptChunk.meeting_id == meeting_id).all()
        if chunks:
            chunk_ids = [f"chunk_{c.id}" for c in chunks]
            chroma_db.collection.delete(ids=chunk_ids)
    except Exception as e:
        print("Failed to delete from chroma:", e)

    db.query(Summary).filter(Summary.meeting_id == meeting_id).delete()
    db.query(TranscriptChunk).filter(TranscriptChunk.meeting_id == meeting_id).delete()
    db.delete(meeting)
    db.commit()
    
    global active_meeting_id
    if active_meeting_id == meeting_id:
        active_meeting_id = None
        
    return {"status": "deleted"}

@app.post("/meetings/{meeting_id}/chat")
def chat_meeting(meeting_id: int, request: ChatRequest, db: Session = Depends(get_db)):
    embed_client = OllamaEmbeddings()
    query_emb = embed_client.get_embedding(request.query)
    if not query_emb:
        raise HTTPException(status_code=500, detail="Failed to generate embedding")
        
    results = chroma_db.collection.query(
        query_embeddings=[query_emb],
        n_results=5,
        where={"meeting_id": meeting_id}
    )
    
    context_texts = []
    if results and results.get('documents') and len(results['documents']) > 0:
        context_texts = results['documents'][0]
        
    combined_context = "\n".join(context_texts)
    
    import requests
    prompt = f"""You are an AI assistant answering a question about a specific meeting.
    Use the following transcript snippets to answer the question. Do not make up information.
    
    Transcript Snippets:
    {combined_context}
    
    Question: {request.query}
    
    Answer clearly and concisely."""
    
    try:
        res = requests.post(f"{app_settings['ollama_base_url']}/api/generate", json={
            "model": app_settings["ollama_model"],
            "prompt": prompt,
            "stream": False
        })
        res.raise_for_status()
        answer = res.json().get("response", "Sorry, I couldn't generate an answer.")
        return {"answer": answer, "context_used": context_texts}
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))

@app.get("/meetings/{meeting_id}/summary")
def get_summary(meeting_id: int, db: Session = Depends(get_db)):
    summaries = (
        db.query(Summary)
        .filter(Summary.meeting_id == meeting_id)
        .order_by(Summary.is_final.desc(), Summary.created_at.desc())
        .all()
    )
    if not summaries:
        return {"status": "pending", "message": "No summaries generated yet."}
    return [_summary_to_dict(s) for s in summaries]

@app.get("/search")
def search_transcripts(query: str):
    embed_client = OllamaEmbeddings()
    query_emb = embed_client.get_embedding(query)
    
    if not query_emb:
        raise HTTPException(status_code=500, detail="Failed to generate embedding for query")
        
    results = chroma_db.search(query_emb, n_results=5)
    return {"query": query, "results": results}

@app.websocket("/ws/transcript")
async def websocket_endpoint(websocket: WebSocket):
    await websocket.accept()
    connected_clients.add(websocket)
    try:
        while True:
            # We just keep the connection open and wait for disconnections
            await websocket.receive_text()
    except WebSocketDisconnect:
        connected_clients.remove(websocket)


@app.websocket("/ws/audio")
async def audio_websocket(websocket: WebSocket):
    """Receive float32 PCM chunks from the browser (16 kHz mono)."""
    import numpy as np

    await websocket.accept()
    print("Browser audio WebSocket connected")
    chunks_received = 0
    try:
        while True:
            data = await websocket.receive_bytes()
            samples = np.frombuffer(data, dtype=np.float32)
            if samples.size == 0:
                continue
            chunks_received += 1
            if chunks_received == 1:
                print(f"Receiving browser audio ({len(data)} bytes/chunk)")
            audio_capture.feed_browser_audio(samples.reshape(-1, 1))
    except WebSocketDisconnect:
        print(f"Browser audio WebSocket disconnected ({chunks_received} chunks received)")
    except Exception as e:
        print(f"Audio websocket error: {e}")