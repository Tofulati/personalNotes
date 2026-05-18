import chromadb
import os

# Ensure the data directory exists
os.makedirs("../data/chroma", exist_ok=True)

class ChromaClient:
    def __init__(self, path="../data/chroma", collection_name="meeting_chunks"):
        self.client = chromadb.PersistentClient(path=path)
        self.collection = self.client.get_or_create_collection(name=collection_name)

    def add_chunk(self, chunk_id: str, embedding: list, text: str, metadata: dict):
        if not embedding:
            return
        
        self.collection.add(
            ids=[chunk_id],
            embeddings=[embedding],
            documents=[text],
            metadatas=[metadata]
        )
        
    def search(self, query_embedding: list, n_results: int = 5):
        if not query_embedding:
            return []
            
        results = self.collection.query(
            query_embeddings=[query_embedding],
            n_results=n_results
        )
        
        # Format the results into a cleaner list of dicts
        formatted_results = []
        if results and results.get('ids') and len(results['ids']) > 0:
            for i in range(len(results['ids'][0])):
                formatted_results.append({
                    "chunk_id": results['ids'][0][i],
                    "text": results['documents'][0][i],
                    "metadata": results['metadatas'][0][i],
                    "distance": results['distances'][0][i] if 'distances' in results and results['distances'] else None
                })
                
        return formatted_results

# Singleton instance
chroma_db = ChromaClient()
