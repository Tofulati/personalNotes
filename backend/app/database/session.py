from sqlalchemy import create_engine, text
from sqlalchemy.orm import sessionmaker
from .models import Base
import os

# Ensure the data directory exists
os.makedirs("../data", exist_ok=True)

SQLALCHEMY_DATABASE_URL = "sqlite:///../data/meetings.db"

engine = create_engine(
    SQLALCHEMY_DATABASE_URL, connect_args={"check_same_thread": False}
)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)

def _migrate_summaries_table():
    """Add new summary columns for existing SQLite databases."""
    with engine.connect() as conn:
        rows = conn.execute(text("PRAGMA table_info(summaries)")).fetchall()
        columns = {row[1] for row in rows}
        if "summary_text" not in columns:
            conn.execute(text("ALTER TABLE summaries ADD COLUMN summary_text VARCHAR DEFAULT ''"))
        if "is_final" not in columns:
            conn.execute(text("ALTER TABLE summaries ADD COLUMN is_final BOOLEAN DEFAULT 0"))
        conn.commit()


def init_db():
    Base.metadata.create_all(bind=engine)
    _migrate_summaries_table()

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()
