import json
from sqlalchemy.orm import Session
from app.database.models import TranscriptChunk, Summary, Meeting
from app.summarization.ollama_client import OllamaClient


def finalize_meeting_summary(
    meeting_id: int,
    db: Session,
    client: OllamaClient | None = None,
) -> Summary | None:
    """Combine all transcript chunks into one final summary with action items."""
    meeting = db.query(Meeting).filter(Meeting.id == meeting_id).first()
    if not meeting:
        return None

    chunks = (
        db.query(TranscriptChunk)
        .filter(TranscriptChunk.meeting_id == meeting_id)
        .order_by(TranscriptChunk.id)
        .all()
    )
    if not chunks:
        return None

    combined_text = " ".join(c.text for c in chunks if c.text).strip()
    if not combined_text:
        return None

    if client is None:
        client = OllamaClient()

    result = client.summarize_full_meeting(
        combined_text, meeting_context=meeting.context or ""
    )

    existing_final = (
        db.query(Summary)
        .filter(Summary.meeting_id == meeting_id, Summary.is_final == True)
        .first()
    )
    if existing_final:
        existing_final.topics = json.dumps(result.get("topics", []))
        existing_final.action_items = json.dumps(result.get("action_items", []))
        existing_final.glossary = json.dumps(result.get("glossary", []))
        existing_final.summary_text = result.get("summary_text", "")
        summary = existing_final
    else:
        summary = Summary(
            meeting_id=meeting_id,
            topics=json.dumps(result.get("topics", [])),
            action_items=json.dumps(result.get("action_items", [])),
            glossary=json.dumps(result.get("glossary", [])),
            summary_text=result.get("summary_text", ""),
            is_final=True,
        )
        db.add(summary)

    for chunk in chunks:
        chunk.is_summarized = True

    db.commit()
    db.refresh(summary)
    return summary
