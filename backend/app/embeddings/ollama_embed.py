import requests

class OllamaEmbeddings:
    def __init__(self, base_url="http://localhost:11434", model="mxbai-embed-large:latest"):
        self.base_url = base_url
        self.model = model

    def get_embedding(self, text: str):
        try:
            response = requests.post(
                f"{self.base_url}/api/embeddings",
                json={
                    "model": self.model,
                    "prompt": text
                },
                timeout=30
            )
            response.raise_for_status()
            # Ollama returns {"embedding": [0.1, 0.2, ...]}
            return response.json().get("embedding", [])
        except Exception as e:
            print(f"Failed to get embedding: {e}")
            return []
