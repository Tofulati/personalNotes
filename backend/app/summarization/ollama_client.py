import requests
import json

class OllamaClient:
    def __init__(self, base_url="http://localhost:11434", model="llama3.2:3b"):
        self.base_url = base_url
        self.model = model

    def summarize(self, text: str, meeting_context: str = ""):
        context_str = f"Meeting Context/Goal: {meeting_context}\n" if meeting_context else ""
        prompt = f"""You are an AI meeting assistant.
Analyze the following meeting transcript chunk and provide a summary.
Extract the main topics discussed, any actionable items (tasks, deadlines, assigned owners), and a glossary of any technical terms, jargon, or important proper nouns with brief 1-sentence definitions based on the context.

{context_str}
Transcript:
{text}

Return ONLY a valid JSON object with the following format. Do NOT wrap it in markdown block quotes (```json).
{{
    "topics": ["list of main topics", "string array"],
    "action_items": [
        {{"task": "description of task", "owner": "assigned person"}}
    ],
    "glossary": [
        {{"term": "Technical Term or Name", "definition": "Brief definition based on context"}}
    ]
}}
"""
        try:
            response = requests.post(
                f"{self.base_url}/api/generate",
                json={
                    "model": self.model,
                    "prompt": prompt,
                    "stream": False,
                    "format": "json" # Force JSON output if supported, else rely on prompt
                },
                timeout=120
            )
            response.raise_for_status()
            result_text = response.json().get("response", "{}")
            
            # Simple clean up just in case the model wraps in markdown
            if result_text.startswith("```json"):
                result_text = result_text.replace("```json", "", 1)
            if result_text.endswith("```"):
                result_text = result_text[::-1].replace("```", "", 1)[::-1]
                
            return json.loads(result_text.strip())
        except Exception as e:
            print(f"Failed to summarize: {e}")
            return {"topics": [], "action_items": []}

    def summarize_full_meeting(self, text: str, meeting_context: str = ""):
        context_str = f"Meeting Context/Goal: {meeting_context}\n" if meeting_context else ""
        prompt = f"""You are an AI meeting assistant.
Analyze the COMPLETE meeting transcript below and produce a final meeting report.

{context_str}
Full Transcript:
{text}

Return ONLY a valid JSON object. Do NOT wrap it in markdown block quotes (```json).
{{
    "summary_text": "2-4 sentence narrative summary of the entire meeting",
    "topics": ["main topics discussed across the full meeting"],
    "action_items": [
        {{"task": "specific actionable task", "owner": "person or team if mentioned, else Unassigned", "deadline": "date or timeframe if mentioned, else null"}}
    ],
    "glossary": [
        {{"term": "Technical Term or Name", "definition": "Brief definition based on context"}}
    ]
}}

Rules:
- Deduplicate overlapping action items from different parts of the meeting.
- Only include action items that were explicitly discussed or clearly implied.
- Be concise but complete.
"""
        try:
            response = requests.post(
                f"{self.base_url}/api/generate",
                json={
                    "model": self.model,
                    "prompt": prompt,
                    "stream": False,
                    "format": "json",
                },
                timeout=180,
            )
            response.raise_for_status()
            result_text = response.json().get("response", "{}")

            if result_text.startswith("```json"):
                result_text = result_text.replace("```json", "", 1)
            if result_text.endswith("```"):
                result_text = result_text[::-1].replace("```", "", 1)[::-1]

            parsed = json.loads(result_text.strip())
            parsed.setdefault("summary_text", "")
            parsed.setdefault("topics", [])
            parsed.setdefault("action_items", [])
            parsed.setdefault("glossary", [])
            return parsed
        except Exception as e:
            print(f"Failed to summarize full meeting: {e}")
            return {
                "summary_text": "",
                "topics": [],
                "action_items": [],
                "glossary": [],
            }
