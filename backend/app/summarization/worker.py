import threading
import time
import json
from app.database.session import SessionLocal
from app.database.models import TranscriptChunk, Summary, Meeting
from app.summarization.ollama_client import OllamaClient
from app.embeddings.ollama_embed import OllamaEmbeddings
from app.database.chroma_client import chroma_db

class SummarizationWorker:
    def __init__(self, interval_seconds=30, model="llama3.2:3b", base_url="http://localhost:11434"):
        self.interval_seconds = interval_seconds
        self._is_running = False
        self._thread = None
        self.client = OllamaClient(model=model, base_url=base_url)
        self.embed_client = OllamaEmbeddings()

    def _run(self):
        print("Summarization worker started.")
        while self._is_running:
            try:
                db = SessionLocal()
                
                # 1. Handle Embeddings
                unembedded_chunks = db.query(TranscriptChunk).filter(TranscriptChunk.is_embedded == False).all()
                for chunk in unembedded_chunks:
                    try:
                        emb = self.embed_client.get_embedding(chunk.text)
                        if emb:
                            chroma_db.add_chunk(
                                chunk_id=f"chunk_{chunk.id}",
                                embedding=emb,
                                text=chunk.text,
                                metadata={"meeting_id": chunk.meeting_id, "start": chunk.timestamp_start}
                            )
                        chunk.is_embedded = True
                        db.commit()
                    except Exception as e:
                        print(f"Embedding error on chunk {chunk.id}: {e}")

                # 2. Handle Summarization
                unsummarized_chunks = db.query(TranscriptChunk).filter(TranscriptChunk.is_summarized == False).all()
                
                # Group chunks by meeting
                meeting_chunks = {}
                for chunk in unsummarized_chunks:
                    if chunk.meeting_id not in meeting_chunks:
                        meeting_chunks[chunk.meeting_id] = []
                    meeting_chunks[chunk.meeting_id].append(chunk)

                for meeting_id, chunks in meeting_chunks.items():
                    # Get meeting context
                    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
                    meeting_context = meeting.context if meeting else ""

                    # Only summarize if we have a decent amount of text or it's been waiting
                    combined_text = " ".join([c.text for c in chunks])
                    if len(combined_text.split()) > 50: # Basic threshold
                        print(f"Summarizing {len(combined_text.split())} words for meeting {meeting_id}...")
                        result = self.client.summarize(combined_text, meeting_context=meeting_context)
                        
                        summary = Summary(
                            meeting_id=meeting_id,
                            topics=json.dumps(result.get("topics", [])),
                            action_items=json.dumps(result.get("action_items", [])),
                            glossary=json.dumps(result.get("glossary", [])),
                            summary_text=result.get("summary_text", ""),
                            is_final=False,
                        )
                        db.add(summary)
                        
                        # Mark chunks as summarized
                        for chunk in chunks:
                            chunk.is_summarized = True
                            
                        db.commit()
                        print(f"Created summary for meeting {meeting_id}")
                
                db.close()
            except Exception as e:
                print(f"Error in summarization worker: {e}")
                
            time.sleep(self.interval_seconds)

    def start(self):
        if self._is_running:
            return
        self._is_running = True
        self._thread = threading.Thread(target=self._run, daemon=True)
        self._thread.start()

    def stop(self):
        self._is_running = False
        if self._thread:
            self._thread.join(timeout=2.0)
        print("Summarization worker stopped.")
