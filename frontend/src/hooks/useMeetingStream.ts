import { useState, useEffect, useRef } from 'react';

export function useMeetingStream(activeMeetingId: number | null) {
  const [transcript, setTranscript] = useState<{id: number, text: string}[]>([]);
  const [isConnected, setIsConnected] = useState(false);
  const [meetingId, setMeetingId] = useState<number | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const idCounter = useRef(0);

  useEffect(() => {
    if (activeMeetingId) {
      fetch(`http://127.0.0.1:8000/meetings/${activeMeetingId}`)
        .then(res => res.json())
        .then(data => {
          if (data.chunks) {
            setTranscript(data.chunks);
            const maxId = data.chunks.reduce((max: number, c: any) => Math.max(max, c.id), 0);
            idCounter.current = maxId;
          }
        })
        .catch(console.error);
    } else {
      setTranscript([]);
      idCounter.current = 0;
    }
  }, [activeMeetingId]);

  const connectWebSocket = () => {
    if (wsRef.current) return;
    
    const ws = new WebSocket('ws://127.0.0.1:8000/ws/transcript');
    
    ws.onopen = () => setIsConnected(true);
    
    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === 'transcript') {
          idCounter.current += 1;
          setTranscript(prev => [...prev, { id: idCounter.current, text: data.text }]);
        }
      } catch (e) {
        console.error('Failed to parse websocket message', e);
      }
    };
    
    ws.onclose = () => {
      setIsConnected(false);
      wsRef.current = null;
      // Optionally attempt to reconnect
      setTimeout(connectWebSocket, 3000);
    };

    wsRef.current = ws;
  };

  useEffect(() => {
    connectWebSocket();
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
      }
    };
  }, []);

  const startMeeting = async () => {
    try {
      const response = await fetch('http://127.0.0.1:8000/meetings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        }
      });
      const data = await response.json();
      setMeetingId(data.meeting_id);
      setTranscript([]); // clear old transcript
      return data.meeting_id;
    } catch (e) {
      console.error('Failed to start meeting', e);
      return null;
    }
  };

  return { transcript, isConnected, meetingId, startMeeting };
}
