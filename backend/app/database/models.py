from sqlalchemy import Column, Integer, String, Float, DateTime, Boolean, ForeignKey
from sqlalchemy.ext.declarative import declarative_base
import datetime

Base = declarative_base()

class Meeting(Base):
    __tablename__ = "meetings"

    id = Column(Integer, primary_key=True, index=True)
    title = Column(String, index=True)
    context = Column(String, default="")
    created_at = Column(DateTime, default=datetime.datetime.utcnow)

class TranscriptChunk(Base):
    __tablename__ = "transcript_chunks"

    id = Column(Integer, primary_key=True, index=True)
    meeting_id = Column(Integer, ForeignKey("meetings.id"))
    text = Column(String)
    timestamp_start = Column(Float)
    timestamp_end = Column(Float)
    is_summarized = Column(Boolean, default=False)
    is_embedded = Column(Boolean, default=False)

class Summary(Base):
    __tablename__ = "summaries"

    id = Column(Integer, primary_key=True, index=True)
    meeting_id = Column(Integer, ForeignKey("meetings.id"))
    topics = Column(String) # JSON list
    action_items = Column(String) # JSON list
    glossary = Column(String, default="[]") # JSON list
    summary_text = Column(String, default="")
    is_final = Column(Boolean, default=False)
    created_at = Column(DateTime, default=datetime.datetime.utcnow)
