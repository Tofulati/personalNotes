import React, { useState, useEffect, useRef } from 'react';
import { useMeetingStream } from './hooks/useMeetingStream';
import {
  useBrowserAudioCapture,
  requestDisplayAudioStream,
  connectBrowserAudioStream,
  stopBrowserAudioCapture,
} from './hooks/useBrowserAudioCapture';
import { ListTodo, FileText, CheckCircle2, History, MessageSquare, Trash2, X, Play, Zap, SidebarClose, Settings, ArrowDown, Loader2 } from 'lucide-react';

interface Meeting {
  id: number;
  title: string;
  context: string;
  created_at: string;
}

interface SummaryItem {
  id: number;
  topics: string;
  action_items: string;
  glossary?: string;
  summary_text?: string;
  is_final?: boolean;
}

interface ChatMessage {
  role: 'user' | 'ai';
  content: string;
}

function App() {
  // App State
  const [activeView, setActiveView] = useState<'live' | 'archive'>('live');
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [selectedArchiveId, setSelectedArchiveId] = useState<number | null>(null);
  const [activeMeetingId, setActiveMeetingId] = useState<number | null>(null);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  const { transcript, isConnected } = useMeetingStream(activeMeetingId);
  const [audioSource, setAudioSource] = useState<'microphone' | 'browser' | 'desktop' | 'loopback'>('microphone');
  const [desktopAudioStatus, setDesktopAudioStatus] = useState<{
    ready: boolean;
    devices: { id: number; name: string }[];
    setup: { title: string; detail: string; link?: string }[];
  } | null>(null);
  const [isEndingMeeting, setIsEndingMeeting] = useState(false);

  const isBrowserCapture = audioSource === 'browser';
  useBrowserAudioCapture(isBrowserCapture && activeMeetingId !== null, activeMeetingId);

  // Live State
  const [liveSummaries, setLiveSummaries] = useState<SummaryItem[]>([]);
  const [personalNotes, setPersonalNotes] = useState("");

  // Archive State
  const [archiveTranscript, setArchiveTranscript] = useState<{ id: number, text: string }[]>([]);
  const [archiveSummaries, setArchiveSummaries] = useState<SummaryItem[]>([]);
  const [chatHistory, setChatHistory] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [isChatLoading, setIsChatLoading] = useState(false);

  // Instant Analysis State
  const [analyzingChunkId, setAnalyzingChunkId] = useState<number | null>(null);
  const [chunkAnalyses, setChunkAnalyses] = useState<Record<number, {analysis: string, sources: {title: string, url: string}[]}>>({});

  // Modal State
  const [showModal, setShowModal] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newContext, setNewContext] = useState("");

  // Settings State
  const [showSettings, setShowSettings] = useState(false);
  const [settings, setSettings] = useState<any>(null);
  const [audioDevices, setAudioDevices] = useState<any[]>([]);
  const [ollamaModels, setOllamaModels] = useState<any[]>([]);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [restartNeeded, setRestartNeeded] = useState(false);

  const transcriptEndRef = useRef<HTMLDivElement>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  // Auto-scrolls (only chat, NOT transcript)
  useEffect(() => { chatEndRef.current?.scrollIntoView({ behavior: "smooth" }); }, [chatHistory]);

  const scrollTranscriptToBottom = () => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  };

  // Fetch Meetings List & Active Status
  const fetchMeetingsAndStatus = async () => {
    try {
      const res = await fetch('http://127.0.0.1:8000/meetings');
      setMeetings(await res.json());

      const activeRes = await fetch('http://127.0.0.1:8000/meetings/active');
      const activeData = await activeRes.json();
      setActiveMeetingId(activeData.active ? activeData.meeting_id : null);
    } catch (e) { console.error(e); }
  };

  useEffect(() => {
    fetchMeetingsAndStatus();
    const interval = setInterval(fetchMeetingsAndStatus, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    fetch('http://127.0.0.1:8000/settings')
      .then((res) => res.json())
      .then((data) => {
        if (data.audio_source) setAudioSource(data.audio_source);
      })
      .catch(() => {});
  }, []);

  // Poll Live Summaries
  useEffect(() => {
    if (activeView !== 'live' || !activeMeetingId) return;
    const fetchSummaries = async () => {
      try {
        const res = await fetch(`http://127.0.0.1:8000/meetings/${activeMeetingId}/summary`);
        const data = await res.json();
        if (Array.isArray(data)) setLiveSummaries(data);
      } catch (e) { }
    };
    const interval = setInterval(fetchSummaries, 15000);
    return () => clearInterval(interval);
  }, [activeMeetingId, activeView]);

  const onStartSubmit = async () => {
    const rawSource = settings?.audio_source || audioSource;
    const currentSource = rawSource === 'loopback' ? 'desktop' : rawSource;
    let pendingStream: MediaStream | null = null;

    // getDisplayMedia must run in the click handler before any await that loses the gesture.
    if (currentSource === 'browser') {
      try {
        pendingStream = await requestDisplayAudioStream();
      } catch (e) {
        alert(e instanceof Error ? e.message : 'Could not capture desktop audio.');
        return;
      }
    }

    setShowModal(false);
    try {
      const response = await fetch('http://127.0.0.1:8000/meetings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: newTitle || "New Meeting", context: newContext })
      });
      if (response.status === 409) {
        pendingStream?.getTracks().forEach((t) => t.stop());
        alert("A meeting is already in progress. Stop it first.");
        return;
      }
      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        pendingStream?.getTracks().forEach((t) => t.stop());
        alert(err.detail || 'Failed to start meeting.');
        return;
      }
      const data = await response.json();
      if (data.audio_source) setAudioSource(data.audio_source);
      if (data.warning) alert(data.warning);

      if (currentSource === 'browser' && pendingStream) {
        await connectBrowserAudioStream(pendingStream);
      }

      setNewTitle("");
      setNewContext("");
      fetchMeetingsAndStatus();
      setActiveView('live');
    } catch (e) {
      pendingStream?.getTracks().forEach((t) => t.stop());
      await stopBrowserAudioCapture();
      alert(e instanceof Error ? e.message : 'Failed to start meeting.');
    }
  };

  const onEndMeeting = async () => {
    setIsEndingMeeting(true);
    await stopBrowserAudioCapture();
    try {
      const res = await fetch('http://127.0.0.1:8000/meetings/end', { method: 'POST' });
      const data = await res.json();
      if (data.final_summary) {
        setLiveSummaries((prev) => {
          const withoutFinal = prev.filter((s) => !s.is_final);
          return [data.final_summary, ...withoutFinal];
        });
      }
      setActiveMeetingId(null);
      fetchMeetingsAndStatus();
    } catch (e) {
      console.error(e);
    }
    setIsEndingMeeting(false);
  };

  const loadArchive = async (id: number) => {
    setActiveView('archive');
    setSelectedArchiveId(id);
    setChatHistory([{ role: 'ai', content: 'Hi! Ask me any question about this meeting.' }]);
    try {
      const res = await fetch(`http://127.0.0.1:8000/meetings/${id}`);
      const data = await res.json();
      setArchiveTranscript(data.chunks);
      setArchiveSummaries(data.summaries);
    } catch (e) { console.error(e); }
  };

  const deleteMeeting = async (id: number, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      await fetch(`http://127.0.0.1:8000/meetings/${id}`, { method: 'DELETE' });
      if (selectedArchiveId === id) setActiveView('live');
      fetchMeetingsAndStatus();
    } catch (e) { }
  };

  const handleChatSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!chatInput.trim() || !selectedArchiveId) return;

    const query = chatInput;
    setChatInput("");
    setChatHistory(prev => [...prev, { role: 'user', content: query }]);
    setIsChatLoading(true);

    try {
      const res = await fetch(`http://127.0.0.1:8000/meetings/${selectedArchiveId}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query })
      });
      const data = await res.json();
      setChatHistory(prev => [...prev, { role: 'ai', content: data.answer }]);
    } catch (e) {
      setChatHistory(prev => [...prev, { role: 'ai', content: "Failed to connect to AI." }]);
    }
    setIsChatLoading(false);
  };

  const handleAnalyzeChunk = async (chunkId: number, text: string) => {
    if (chunkAnalyses[chunkId]) return;
    const mId = activeView === 'live' ? activeMeetingId : selectedArchiveId;
    if (!mId) return;
    
    setAnalyzingChunkId(chunkId);
    try {
      const res = await fetch('http://127.0.0.1:8000/analyze_chunk', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ meeting_id: mId, text })
      });
      const data = await res.json();
      setChunkAnalyses(prev => ({ ...prev, [chunkId]: { analysis: data.analysis, sources: data.sources || [] } }));
    } catch (e) {
      console.error(e);
    }
    setAnalyzingChunkId(null);
  };

  const renderWithGlossary = (text: string, glossary: any[]) => {
    if (!glossary || glossary.length === 0) return text;
    const sortedTerms = [...glossary].sort((a, b) => b.term.length - a.term.length);
    
    let result: (string | React.ReactNode)[] = [text];
    sortedTerms.forEach(item => {
      const regex = new RegExp(`(${item.term})`, 'gi');
      result = result.flatMap((part, idx) => {
        if (typeof part !== 'string') return [part];
        const pieces = part.split(regex);
        return pieces.map((piece, i) => {
          if (piece.toLowerCase() === item.term.toLowerCase()) {
            return (
              <span key={`${item.term}-${idx}-${i}`} className="group relative inline-block border-b border-dashed border-blue-400 text-blue-300 cursor-help font-medium">
                {piece}
                <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-48 p-3 bg-black/80 backdrop-blur-md text-xs text-white rounded-xl opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none z-50 shadow-2xl border border-white/20">
                  <strong className="block text-blue-300 mb-1 uppercase tracking-wider">{item.term}</strong>
                  {item.definition}
                </div>
              </span>
            );
          }
          return piece;
        });
      });
    });
    return <>{result}</>;
  };

  const renderSummaries = (data: SummaryItem[]) => {
    if (data.length === 0) return <p className="text-white/30 text-sm text-center mt-10 italic">Waiting for AI...</p>;
    const sorted = [...data].sort((a, b) => Number(b.is_final) - Number(a.is_final));

    return (
      <div className="flex flex-col gap-4">
        {sorted.map((summary) => {
          let topics = [];
          let actionItems = [];
          let glossary = [];
          try {
            topics = JSON.parse(summary.topics);
            actionItems = JSON.parse(summary.action_items);
            glossary = summary.glossary ? JSON.parse(summary.glossary) : [];
          } catch (e) { }

          return (
            <div
              key={summary.id}
              className={`p-4 rounded-xl border shadow-lg ${
                summary.is_final
                  ? 'bg-gradient-to-br from-purple-500/15 to-blue-500/10 border-purple-400/30'
                  : 'bg-white/5 border-white/10'
              }`}
            >
              {summary.is_final && (
                <div className="mb-3">
                  <span className="text-[10px] font-bold uppercase tracking-widest text-purple-300 bg-purple-500/20 px-2 py-0.5 rounded-full">
                    Final Meeting Summary
                  </span>
                </div>
              )}
              {summary.summary_text && (
                <p className="text-sm text-white/85 leading-relaxed mb-4">{summary.summary_text}</p>
              )}
              <div className="mb-4">
                <h3 className="text-xs font-semibold text-purple-300 uppercase tracking-wider mb-2">Topics</h3>
                <div className="flex flex-wrap gap-2">
                  {topics.map((topic: string, i: number) => (
                    <span key={i} className="text-xs bg-white/10 px-2 py-1 rounded-md text-white/80">
                      {renderWithGlossary(topic, glossary)}
                    </span>
                  ))}
                </div>
              </div>
              {actionItems.length > 0 && (
                <div>
                  <h3 className="text-xs font-semibold text-green-300 uppercase tracking-wider mb-2">Action Items</h3>
                  <div className="flex flex-col gap-2">
                    {actionItems.map((item: any, i: number) => (
                      <div key={i} className="flex flex-col gap-1 text-sm text-white/90 bg-black/30 p-2 rounded-lg border border-white/5">
                        <div className="flex items-start gap-2">
                          <CheckCircle2 className="w-4 h-4 text-green-400 shrink-0 mt-0.5" />
                          <span className="font-medium text-white/70 min-w-[80px]">{item.owner || 'Unassigned'}:</span>
                          <span>{renderWithGlossary(item.task, glossary)}</span>
                        </div>
                        {item.deadline && (
                          <span className="text-xs text-white/50 ml-6">Due: {item.deadline}</span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  const activeTranscript = activeView === 'live' ? transcript : archiveTranscript;
  const activeSummaryData = activeView === 'live' ? liveSummaries : archiveSummaries;

  return (
    <div className="h-screen w-screen flex flex-col p-4 gap-4 box-border glass-panel">

      {/* Top Bar */}
      <div className="flex items-center justify-between glass-card p-3 rounded-2xl shrink-0">
        <div className="flex items-center gap-3">
          <div className={`w-3 h-3 rounded-full ${isConnected ? 'bg-green-400 shadow-[0_0_10px_rgba(74,222,128,0.8)]' : 'bg-red-400'}`}></div>
          <h1 className="font-semibold text-lg tracking-wide text-white/90">Meeting Assistant</h1>
          <button
            onClick={async () => {
              setShowSettings(true);
              try {
                const [sRes, aRes, mRes, dRes] = await Promise.all([
                  fetch('http://127.0.0.1:8000/settings'),
                  fetch('http://127.0.0.1:8000/audio_devices'),
                  fetch('http://127.0.0.1:8000/ollama_models'),
                  fetch('http://127.0.0.1:8000/desktop-audio/status'),
                ]);
                const sData = await sRes.json();
                setSettings(sData);
                if (sData.audio_source) setAudioSource(sData.audio_source);
                setAudioDevices(await aRes.json());
                setOllamaModels(await mRes.json());
                setDesktopAudioStatus(await dRes.json());
              } catch (e) { console.error(e); }
            }}
            className="p-1.5 rounded-lg hover:bg-white/10 text-white/50 hover:text-white/90 transition-colors ml-1"
            title="Settings"
          >
            <Settings className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-4">
          {activeMeetingId && activeView !== 'live' && (
             <div className="flex items-center gap-2 mr-4 bg-red-500/10 px-3 py-1 rounded-full border border-red-500/20">
               <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></div>
               <span className="text-xs font-semibold text-red-400 uppercase tracking-widest">Recording Active</span>
             </div>
          )}

          {activeMeetingId && (
            <span className="text-[10px] text-white/40 uppercase tracking-wider hidden sm:inline">
              {audioSource === 'browser'
                ? 'Desktop audio (browser share)'
                : audioSource === 'desktop' || audioSource === 'loopback'
                  ? 'Desktop audio (system)'
                  : 'Microphone'}
            </span>
          )}

          {activeMeetingId ? (
            <button
              onClick={onEndMeeting}
              disabled={isEndingMeeting}
              className="glass-button h-9 px-5 text-sm !bg-red-500/20 hover:!bg-red-500/40 !border-red-500/30 !text-red-200 disabled:opacity-60"
            >
              {isEndingMeeting ? (
                <><Loader2 className="w-4 h-4 animate-spin" /> Summarizing...</>
              ) : (
                'Stop Meeting'
              )}
            </button>
          ) : (
            <button
              onClick={async () => {
                setShowModal(true);
                try {
                  const sRes = await fetch('http://127.0.0.1:8000/settings');
                  const sData = await sRes.json();
                  setSettings(sData);
                  if (sData.audio_source) setAudioSource(sData.audio_source);
                } catch { /* ignore */ }
              }}
              className="glass-button h-9 px-5 text-sm"
            >
              <Play className="w-4 h-4" /> Start New
            </button>
          )}
        </div>
      </div>

      <div className="flex gap-4 flex-1 min-h-0">

        {/* Left Sidebar: History */}
        <div className={`${isSidebarOpen ? 'w-64' : 'w-12'} glass-card rounded-2xl flex flex-col overflow-hidden border border-white/5 bg-black/20 shrink-0 transition-all duration-300`}>
          <div 
            className="p-3 border-b border-white/10 flex items-center gap-2 bg-white/5 shrink-0 cursor-pointer hover:bg-white/10 transition-colors"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            title="Toggle Past Meetings"
          >
            <History className="w-4 h-4 text-white/60 shrink-0" />
            {isSidebarOpen && <h2 className="text-sm font-medium text-white/80 whitespace-nowrap">Past Meetings</h2>}
            {isSidebarOpen && <SidebarClose className="w-4 h-4 text-white/40 ml-auto shrink-0" />}
          </div>
          <div className={`overflow-y-auto custom-scrollbar flex-1 p-2 flex flex-col gap-2 ${!isSidebarOpen && 'hidden'}`}>
            {meetings.map(m => {
              const isLive = m.id === activeMeetingId;
              const isSelected = (selectedArchiveId === m.id && activeView === 'archive') || (isLive && activeView === 'live');
              return (
                <div
                  key={m.id}
                  onClick={() => {
                    if (isLive) {
                      setActiveView('live');
                      setSelectedArchiveId(null);
                    } else {
                      loadArchive(m.id);
                    }
                  }}
                  className={`p-3 rounded-xl cursor-pointer border transition-all group ${isSelected ? 'bg-blue-500/20 border-blue-400/30' : 'bg-white/5 border-transparent hover:bg-white/10'}`}
                >
                  <div className="flex justify-between items-start mb-1">
                    <h3 className="text-sm font-medium text-white/90 truncate flex items-center gap-2">
                      {isLive && <div className="w-2 h-2 rounded-full bg-red-500 animate-pulse shrink-0"></div>}
                      {m.title}
                    </h3>
                    <button onClick={(e) => deleteMeeting(m.id, e)} className="text-white/30 hover:text-red-400 opacity-0 group-hover:opacity-100 transition-opacity shrink-0 ml-2">
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                  <p className="text-xs text-white/50 truncate">{m.context || "No context provided"}</p>
                </div>
              );
            })}
          </div>
        </div>

        {/* Middle: Transcript */}
        <div className="flex-[2] glass-card rounded-2xl flex flex-col overflow-hidden border border-white/5 bg-black/20 relative">
          <div className="p-3 border-b border-white/10 flex items-center gap-2 shrink-0 bg-white/5">
            <FileText className="w-4 h-4 text-blue-400" />
            <h2 className="text-sm font-medium text-white/80">
              {activeView === 'live' ? 'Live Transcript' : 'Archive Transcript'}
            </h2>
          </div>

          <div className="p-4 overflow-y-auto custom-scrollbar flex-1 flex flex-col gap-4">
            {activeTranscript.length === 0 ? (
              <p className="text-white/30 text-sm text-center mt-10 italic">No transcript data...</p>
            ) : (
              activeTranscript.map((t) => (
                <div key={t.id} className="group relative text-white/80 text-sm leading-relaxed p-3 hover:bg-white/5 rounded-xl transition-colors border border-transparent hover:border-white/10">
                  <div className="pr-8">{t.text}</div>
                  
                  {/* Tag/Analyze Button */}
                  <button 
                    onClick={() => handleAnalyzeChunk(t.id, t.text)}
                    className="absolute right-2 top-2 p-1.5 rounded-lg bg-blue-500/20 text-blue-300 opacity-0 group-hover:opacity-100 hover:bg-blue-500/40 transition-all border border-blue-400/30"
                    title="Instant AI Analysis"
                  >
                    <Zap className="w-4 h-4" />
                  </button>
                  
                  {/* Inline Analysis Result */}
                  {(analyzingChunkId === t.id || chunkAnalyses[t.id]) && (
                    <div className="mt-3 p-3 bg-blue-900/20 border border-blue-500/20 rounded-lg text-blue-200 text-xs">
                      <div className="font-semibold mb-1 flex items-center gap-1"><Zap className="w-3 h-3"/> AI Breakdown</div>
                      {analyzingChunkId === t.id ? (
                        <span className="text-white/50 italic">Searching the web & analyzing...</span>
                      ) : (
                        <>
                          <p className="mb-2 leading-relaxed">{chunkAnalyses[t.id].analysis}</p>
                          {chunkAnalyses[t.id].sources.length > 0 && (
                            <div className="mt-2 pt-2 border-t border-blue-500/20">
                              <span className="text-blue-400 font-semibold text-[10px] uppercase tracking-widest">Sources</span>
                              <div className="flex flex-col gap-1 mt-1">
                                {chunkAnalyses[t.id].sources.map((s, i) => (
                                  <a key={i} href={s.url} target="_blank" rel="noopener noreferrer" className="text-blue-300 hover:text-blue-100 underline underline-offset-2 truncate">
                                    {s.title}
                                  </a>
                                ))}
                              </div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              ))
            )}
            <div ref={transcriptEndRef} />
          </div>
          
          {/* Scroll to bottom button */}
          <button
            onClick={scrollTranscriptToBottom}
            className="absolute bottom-3 right-3 p-2 rounded-full bg-blue-500/30 hover:bg-blue-500/50 text-blue-200 border border-blue-400/30 transition-all shadow-lg z-10"
            title="Scroll to latest"
          >
            <ArrowDown className="w-4 h-4" />
          </button>
        </div>

        {/* Right: Intelligence & Chat/Notes */}
        <div className="flex-[2] flex flex-col gap-4 min-w-0">

          {/* Top Right: AI Action Items & Topics */}
          <div className="flex-1 glass-card rounded-2xl flex flex-col overflow-hidden border border-white/5 bg-black/20">
            <div className="p-3 border-b border-white/10 flex items-center gap-2 shrink-0 bg-white/5">
              <ListTodo className="w-4 h-4 text-purple-400" />
              <h2 className="text-sm font-medium text-white/80">AI Extraction</h2>
            </div>
            <div className="p-4 overflow-y-auto custom-scrollbar flex-1">
              {renderSummaries(activeSummaryData)}
            </div>
          </div>

          {/* Bottom Right: Contextual (Notes or Chat) */}
          {activeView === 'live' ? (
            <div className="flex-[0.8] glass-card rounded-2xl flex flex-col overflow-hidden border border-white/5 bg-black/20">
              <div className="p-3 border-b border-white/10 flex items-center gap-2 shrink-0 bg-white/5">
                <FileText className="w-4 h-4 text-amber-400" />
                <h2 className="text-sm font-medium text-white/80">Personal Notes</h2>
              </div>
              <textarea
                value={personalNotes}
                onChange={(e) => setPersonalNotes(e.target.value)}
                placeholder="Type your own notes here while the meeting happens..."
                className="glass-input flex-1 m-3 !p-3 border-0 bg-white/5 hover:bg-white/10 focus:bg-white/10"
              />
            </div>
          ) : (
            <div className="flex-[1] glass-card rounded-2xl flex flex-col overflow-hidden border border-white/5 bg-black/20">
              <div className="p-3 border-b border-white/10 flex items-center gap-2 shrink-0 bg-white/5">
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                <h2 className="text-sm font-medium text-white/80">Ask Ollama (RAG)</h2>
              </div>

              <div className="flex-1 overflow-y-auto p-3 flex flex-col gap-3 custom-scrollbar">
                {chatHistory.map((msg, i) => (
                  <div key={i} className={`p-3 rounded-xl max-w-[85%] text-sm ${msg.role === 'user' ? 'bg-blue-600/50 self-end text-white' : 'bg-white/10 self-start text-white/90'}`}>
                    {msg.content}
                  </div>
                ))}
                {isChatLoading && <div className="text-white/50 text-xs italic ml-2">Ollama is thinking...</div>}
                <div ref={chatEndRef} />
              </div>

              <form onSubmit={handleChatSubmit} className="p-3 border-t border-white/10 bg-black/20">
                <input
                  type="text"
                  value={chatInput}
                  onChange={e => setChatInput(e.target.value)}
                  placeholder="Ask a question about this meeting..."
                  className="glass-input w-full text-sm"
                  disabled={isChatLoading}
                />
              </form>
            </div>
          )}

        </div>
      </div>

      {/* Start Meeting Modal */}
      {showModal && (
        <div className="absolute inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="glass-card w-[400px] p-6 flex flex-col gap-5 border border-white/20 shadow-2xl">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-bold text-white">Start New Meeting</h2>
              <button onClick={() => setShowModal(false)}><X className="w-5 h-5 text-white/50 hover:text-white" /></button>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase">Meeting Title</label>
              <input
                type="text"
                value={newTitle} onChange={e => setNewTitle(e.target.value)}
                placeholder="e.g. Q3 Roadmap Planning"
                className="glass-input"
              />
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase">Meeting Context (For AI)</label>
              <textarea
                value={newContext} onChange={e => setNewContext(e.target.value)}
                placeholder="What is this meeting about? Who is here? What should the AI focus on?"
                className="glass-input h-24"
              />
            </div>

            {(settings?.audio_source === 'browser' || audioSource === 'browser') && (
              <div className="bg-blue-500/10 border border-blue-400/20 rounded-lg p-3 text-blue-200 text-xs leading-relaxed">
                <strong className="block mb-1">Best for Zoom recordings (Chrome)</strong>
                <ol className="list-decimal list-inside mt-2 space-y-1 text-white/80">
                  <li>Open recording at zoom.us → Recordings → Play in browser</li>
                  <li>Share that Chrome tab with <strong>Share tab audio</strong> on</li>
                </ol>
                <p className="mt-2 text-white/50">Don&apos;t share the Zoom desktop window — macOS never includes its audio.</p>
              </div>
            )}

            <button onClick={onStartSubmit} className="glass-button w-full mt-2">
              Start Listening
            </button>
          </div>
        </div>
      )}

      {/* Settings Modal */}
      {showSettings && settings && (
        <div className="absolute inset-0 bg-black/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="glass-card w-[480px] p-6 flex flex-col gap-5 border border-white/20 shadow-2xl max-h-[80vh] overflow-y-auto custom-scrollbar">
            <div className="flex justify-between items-center">
              <h2 className="text-xl font-bold text-white">Settings</h2>
              <button onClick={() => { setShowSettings(false); setRestartNeeded(false); }}>
                <X className="w-5 h-5 text-white/50 hover:text-white" />
              </button>
            </div>

            {restartNeeded && (
              <div className="bg-amber-500/20 border border-amber-400/30 rounded-lg p-3 text-amber-200 text-xs">
                ⚠️ Some changes require a backend restart to take effect. Restart the <code className="bg-black/30 px-1 rounded">uvicorn</code> server.
              </div>
            )}

            {/* Audio Source */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Audio Source</label>
              <select
                value={settings.audio_source || 'microphone'}
                onChange={e => setSettings({ ...settings, audio_source: e.target.value })}
                className="glass-input text-sm"
              >
                <option value="microphone" className="bg-gray-900 text-white">Microphone</option>
                <option value="desktop" className="bg-gray-900 text-white">Desktop audio (system) — recommended</option>
                <option value="browser" className="bg-gray-900 text-white">Desktop audio (browser share)</option>
              </select>

              {(settings.audio_source === 'desktop' || settings.audio_source === 'loopback') && desktopAudioStatus && (
                <div className={`rounded-lg p-3 text-xs leading-relaxed border ${
                  desktopAudioStatus.ready
                    ? 'bg-green-500/10 border-green-400/30 text-green-200'
                    : 'bg-amber-500/10 border-amber-400/30 text-amber-100'
                }`}>
                  {desktopAudioStatus.ready ? (
                    <p>
                      Ready — recording from <strong>{desktopAudioStatus.devices[0]?.name}</strong>.
                      Play audio on your Mac; it is captured from system output (no screen share).
                    </p>
                  ) : (
                    <div className="space-y-2">
                      <p className="font-semibold">One-time setup to record desktop audio only:</p>
                      <ol className="list-decimal list-inside space-y-2">
                        {desktopAudioStatus.setup.map((s, i) => (
                          <li key={i}>
                            <strong>{s.title}</strong> — {s.detail}
                          </li>
                        ))}
                      </ol>
                    </div>
                  )}
                </div>
              )}

              {settings.audio_source === 'browser' && (
                <p className="text-[10px] text-white/40 leading-relaxed">
                  Shares a tab or screen via Chrome. For Zoom recordings, play in a Chrome tab and use Share tab audio.
                </p>
              )}
            </div>

            {/* Audio Device */}
            {(settings.audio_source === 'microphone' || !settings.audio_source) && (
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Audio Input Device</label>
              <select
                value={settings.audio_device_id}
                onChange={e => setSettings({...settings, audio_device_id: parseInt(e.target.value)})}
                className="glass-input text-sm"
              >
                {audioDevices.map(d => (
                  <option key={d.id} value={d.id} className="bg-gray-900 text-white">
                    {d.label || d.name} (ID: {d.id}, {d.channels}ch)
                  </option>
                ))}
              </select>
            </div>
            )}

            {/* Whisper Model */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Whisper Model (Speech-to-Text)</label>
              <select
                value={settings.whisper_model}
                onChange={e => setSettings({...settings, whisper_model: e.target.value})}
                className="glass-input text-sm"
              >
                {['tiny.en', 'base.en', 'small.en', 'medium.en', 'large-v3'].map(m => (
                  <option key={m} value={m} className="bg-gray-900 text-white">{m}</option>
                ))}
              </select>
              <p className="text-[10px] text-white/40">Larger models are more accurate but slower. 'base.en' is recommended for M2.</p>
            </div>

            {/* Ollama Model */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">LLM Model (Ollama)</label>
              <select
                value={settings.ollama_model}
                onChange={e => setSettings({...settings, ollama_model: e.target.value})}
                className="glass-input text-sm"
              >
                {ollamaModels.length > 0 ? ollamaModels.map(m => (
                  <option key={m.name} value={m.name} className="bg-gray-900 text-white">
                    {m.name}
                  </option>
                )) : (
                  <option value={settings.ollama_model} className="bg-gray-900 text-white">{settings.ollama_model}</option>
                )}
              </select>
            </div>

            {/* Ollama Base URL */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Ollama Server URL</label>
              <input
                type="text"
                value={settings.ollama_base_url}
                onChange={e => setSettings({...settings, ollama_base_url: e.target.value})}
                className="glass-input text-sm"
              />
            </div>

            {/* Summarization Interval */}
            <div className="flex flex-col gap-2">
              <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Summarization Interval (seconds)</label>
              <input
                type="number"
                min={10}
                max={300}
                value={settings.summarization_interval}
                onChange={e => setSettings({...settings, summarization_interval: parseInt(e.target.value) || 30})}
                className="glass-input text-sm w-24"
              />
            </div>

            {/* Web Search Toggle */}
            <div className="flex items-center justify-between">
              <div>
                <label className="text-xs font-semibold text-white/60 uppercase tracking-wider">Web Search for Definitions</label>
                <p className="text-[10px] text-white/40 mt-0.5">Uses DuckDuckGo when you Zap a transcript chunk</p>
              </div>
              <button
                onClick={() => setSettings({...settings, web_search_enabled: !settings.web_search_enabled})}
                className={`w-12 h-6 rounded-full transition-colors relative ${settings.web_search_enabled ? 'bg-green-500/60' : 'bg-white/20'}`}
              >
                <div className={`w-5 h-5 rounded-full bg-white absolute top-0.5 transition-transform ${settings.web_search_enabled ? 'translate-x-6' : 'translate-x-0.5'}`}></div>
              </button>
            </div>

            <button
              disabled={settingsSaving}
              onClick={async () => {
                setSettingsSaving(true);
                try {
                  const res = await fetch('http://127.0.0.1:8000/settings', {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(settings)
                  });
                  const data = await res.json();
                  if (data.settings?.audio_source) setAudioSource(data.settings.audio_source);
                  if (data.restart_required) setRestartNeeded(true);
                  else { setShowSettings(false); setRestartNeeded(false); }
                } catch (e) { console.error(e); }
                setSettingsSaving(false);
              }}
              className="glass-button w-full mt-2"
            >
              {settingsSaving ? 'Saving...' : 'Save Settings'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
