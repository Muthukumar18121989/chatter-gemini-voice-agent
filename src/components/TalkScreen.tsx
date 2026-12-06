import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Keyboard,
  Loader2,
  MicOff,
  RefreshCw,
  Send,
  X,
} from 'lucide-react';
import { motion } from 'motion/react';
import type {
  PendingAction,
  ReplyLanguage,
  SourceReference,
  TranscriptTurn,
  Warehouse,
} from '../types';
import {
  base64Pcm16ToFloat32,
  computeRms,
  downsampleBuffer,
  float32ToBase64Pcm16,
} from '../utils/audio';
import { formatNormalizedLabel, normalizeTranscript } from '../utils/normalize';
import { ConfirmationCard } from './ConfirmationCard';
import { SourceChipList } from './SourceChipList';
import { VoiceOrb, type VoiceState } from './VoiceOrb';

const HUBS: Warehouse[] = ['Chennai', 'Delhi', 'Pune'];

const REPLY_LANGUAGES: ReplyLanguage[] = [
  'Auto',
  'Tanglish',
  'Hinglish',
  'Tamil',
  'Hindi',
  'English',
];

const MAX_RECONNECT_ATTEMPTS = 3;

function formatMicError(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  const message = err instanceof Error ? err.message : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /denied|permission/i.test(message)) {
    return 'Microphone permission was denied. Allow mic access in your browser settings and tap the orb to retry, or use Type Fallback below.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device. Connect a microphone or use Type Fallback below.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Your microphone is busy in another app. Close other audio apps and tap the orb to retry.';
  }
  if (name === 'SecurityError') {
    return 'Microphone capture requires a secure HTTPS or localhost connection. Use Type Fallback below.';
  }
  return message || 'Unable to start live voice session. Please try again or use Type Fallback.';
}

function isNonRetryableServerError(message: string): boolean {
  return /GEMINI_API_KEY|missing|unauthorized|forbidden|invalid api key|permission/i.test(message);
}

interface TalkScreenProps {
  isActiveTab: boolean;
  defaultWarehouse: Warehouse | 'All';
  replyLanguage: ReplyLanguage;
  onReplyLanguageChange: (lang: ReplyLanguage) => void;
  onAuditUpdated: () => void;
}

const SAMPLE_PROMPTS = [
  {
    lang: 'Tanglish',
    text: 'Chennai la SKU-104 stock evlo irukku? Pune la irunthu 300 units transfer pannalama?',
  },
  {
    lang: 'Hinglish',
    text: 'Delhi mein kaunse open tickets hain aur TKT-207 ka status kya hai?',
  },
  {
    lang: 'English',
    text: 'Create a stock transfer of 300 units of SKU-104 from Pune to Chennai.',
  },
];

export function TalkScreen({
  isActiveTab,
  defaultWarehouse: _defaultWarehouse,
  replyLanguage,
  onReplyLanguageChange,
  onAuditUpdated,
}: TalkScreenProps) {
  const [selectedHub, setSelectedHub] = useState<Warehouse | null>(null);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [isSessionConnected, setIsSessionConnected] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [isConfirmingAction, setIsConfirmingAction] = useState(false);

  // Text input fallback
  const [showTextBox, setShowTextBox] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [isSendingText, setIsSendingText] = useState(false);

  // Refs for real-time audio, WebSocket callbacks & session lifecycle
  const voiceStateRef = useRef<VoiceState>('idle');
  const selectedHubRef = useRef<Warehouse | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const nextStartTimeRef = useRef(0);

  const sessionGenRef = useRef(0);
  const isStartingRef = useRef(false);
  const manualStopRef = useRef(true);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isActiveTabRef = useRef(isActiveTab);
  const replyLanguageRef = useRef(replyLanguage);

  // Push-to-Talk refs
  const isPttActiveRef = useRef(false);
  const pttFramesSentRef = useRef(0);
  const orbButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    isActiveTabRef.current = isActiveTab;
  }, [isActiveTab]);

  useEffect(() => {
    replyLanguageRef.current = replyLanguage;
  }, [replyLanguage]);

  // VAD & Latency tracking refs
  const lastVoiceActiveAtRef = useRef(0);
  const speechEndedAtRef = useRef(0);

  // Turn assembly refs
  const currentUserTurnIdRef = useRef<string | null>(null);
  const currentChatterTurnIdRef = useRef<string | null>(null);
  const pendingSourcesRef = useRef<SourceReference[]>([]);
  const pendingHubUsedRef = useRef<Warehouse | null>(null);
  const activeClarificationSkuRef = useRef<string | null>(null);
  const activeClarificationQueryRef = useRef<string | null>(null);
  const turnFirstAudioRecordedRef = useRef(false);
  const transcriptEndRef = useRef<HTMLDivElement | null>(null);

  const setLiveState = useCallback((next: VoiceState) => {
    voiceStateRef.current = next;
    setVoiceState(next);
  }, []);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [turns, pendingAction]);

  const stopPlayback = useCallback(() => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
      } catch {
        // Already stopped
      }
    });
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
  }, []);

  const updateSelectedHub = useCallback((hub: Warehouse | null, syncSocket = true) => {
    selectedHubRef.current = hub;
    setSelectedHub(hub);
    if (syncSocket && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(JSON.stringify({ type: 'set_active_hub', activeHub: hub }));
      } catch {
        // Ignore socket write race
      }
    }
  }, []);

  const cleanupMediaAndSocket = useCallback(() => {
    stopPlayback();
    try {
      processorRef.current?.disconnect();
    } catch {
      // Ignore
    }
    processorRef.current = null;

    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      mediaStreamRef.current = null;
    }
    if (inputCtxRef.current) {
      inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }
    if (outputCtxRef.current) {
      outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }
    if (wsRef.current) {
      const sock = wsRef.current;
      wsRef.current = null;
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close();
      } catch {
        // Ignore
      }
    }

    isPttActiveRef.current = false;
    pttFramesSentRef.current = 0;
    speechEndedAtRef.current = 0;
    currentUserTurnIdRef.current = null;
    currentChatterTurnIdRef.current = null;
    pendingSourcesRef.current = [];
    pendingHubUsedRef.current = null;
    activeClarificationSkuRef.current = null;
    activeClarificationQueryRef.current = null;
    turnFirstAudioRecordedRef.current = false;
    setIsSessionConnected(false);
    setMicLevel(0);
  }, [stopPlayback]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const stopSession = useCallback(
    (manual = true) => {
      if (manual) {
        manualStopRef.current = true;
        reconnectAttemptsRef.current = 0;
        setStatusNotice(null);
      }
      sessionGenRef.current += 1;
      isStartingRef.current = false;
      clearReconnectTimer();
      cleanupMediaAndSocket();
      setLiveState('idle');
    },
    [cleanupMediaAndSocket, clearReconnectTimer, setLiveState]
  );

  // Stop mic, playback, and WS cleanly whenever leaving the Talk tab
  useEffect(() => {
    if (
      !isActiveTab &&
      (wsRef.current !== null ||
        mediaStreamRef.current !== null ||
        voiceStateRef.current !== 'idle' ||
        reconnectTimerRef.current !== null)
    ) {
      stopSession(true);
    }
  }, [isActiveTab, stopSession]);

  useEffect(() => {
    return () => {
      stopSession(true);
    };
  }, [stopSession]);

  const appendUserTranscript = useCallback((chunk: string, normalizedLabel?: string) => {
    if (!chunk) return;
    setTurns((prev) => {
      const activeId = currentUserTurnIdRef.current;
      if (activeId) {
        return prev.map((t) => {
          if (t.id !== activeId) return t;
          const nextText = `${t.text}${chunk}`;
          const nextLabel = normalizedLabel ?? normalizeTranscript(nextText).displayLabel ?? t.normalizedLabel;
          return { ...t, text: nextText, normalizedLabel: nextLabel };
        });
      }
      const newId = `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      currentUserTurnIdRef.current = newId;
      const initialText = chunk.trimStart();
      const initialLabel = normalizedLabel ?? normalizeTranscript(initialText).displayLabel;
      return [
        ...prev,
        {
          id: newId,
          role: 'user',
          text: initialText,
          normalizedLabel: initialLabel,
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          isStreaming: true,
        },
      ];
    });
  }, []);

  const ensureChatterTurn = useCallback((latencyMs?: number) => {
    if (currentChatterTurnIdRef.current) {
      if (latencyMs !== undefined && Number.isFinite(latencyMs)) {
        const id = currentChatterTurnIdRef.current;
        setTurns((prev) =>
          prev.map((t) =>
            t.id === id && t.latencyMs === undefined ? { ...t, latencyMs } : t
          )
        );
      }
      return currentChatterTurnIdRef.current;
    }
    const newId = `cht-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    currentChatterTurnIdRef.current = newId;
    const initialSources = [...pendingSourcesRef.current].slice(0, 3);
    const initialHubUsed = pendingHubUsedRef.current || undefined;
    setTurns((prev) => [
      ...prev.map((t) =>
        t.id === currentUserTurnIdRef.current ? { ...t, isStreaming: false } : t
      ),
      {
        id: newId,
        role: 'chatter',
        text: '',
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        latencyMs: Number.isFinite(latencyMs) ? latencyMs : undefined,
        hubUsed: initialHubUsed,
        sources: initialSources,
        isStreaming: true,
      },
    ]);
    currentUserTurnIdRef.current = null;
    return newId;
  }, []);

  const appendChatterTranscript = useCallback(
    (chunk: string) => {
      if (!chunk) return;
      const id = ensureChatterTurn();
      setTurns((prev) =>
        prev.map((t) => (t.id === id ? { ...t, text: `${t.text}${chunk}` } : t))
      );
    },
    [ensureChatterTurn]
  );

  const attachSourcesToCurrentTurn = useCallback((sources: SourceReference[]) => {
    const capped = (sources || []).slice(0, 3);
    pendingSourcesRef.current = capped;
    const targetId = currentChatterTurnIdRef.current;
    if (targetId) {
      setTurns((prev) =>
        prev.map((t) => (t.id === targetId ? { ...t, sources: capped } : t))
      );
    }
  }, []);

  const attachHubUsedToCurrentTurn = useCallback((hub: Warehouse) => {
    pendingHubUsedRef.current = hub;
    const activeId = currentChatterTurnIdRef.current;
    setTurns((prev) => {
      let targetIndex = activeId ? prev.findIndex((t) => t.id === activeId) : -1;
      if (targetIndex === -1) return prev;
      return prev.map((t, idx) => (idx === targetIndex ? { ...t, hubUsed: hub } : t));
    });
  }, []);

  const attachHubClarification = useCallback(
    (
      sku?: string,
      query?: string,
      hubChoices: Warehouse[] = ['Chennai', 'Delhi', 'Pune']
    ) => {
      activeClarificationSkuRef.current = sku || null;
      activeClarificationQueryRef.current = !sku && query ? query : null;
      pendingHubUsedRef.current = null;
      const activeId = currentChatterTurnIdRef.current;
      setTurns((prev) => {
        let targetIndex = activeId ? prev.findIndex((t) => t.id === activeId) : -1;
        if (targetIndex === -1) {
          for (let i = prev.length - 1; i >= 0; i -= 1) {
            if (prev[i].role === 'chatter') {
              targetIndex = i;
              break;
            }
          }
        }
        if (targetIndex === -1) return prev;
        return prev.map((t, idx) =>
          idx === targetIndex
            ? {
                ...t,
                hubChoices,
                hubPromptSku: sku,
                hubPromptQuery: !sku ? query : undefined,
                hubChoiceResolved: false,
                hubUsed: undefined,
                sources: [],
              }
            : t
        );
      });
    },
    []
  );

  const playPcm24kChunk = useCallback(
    (base64Audio: string) => {
      const ctx = outputCtxRef.current;
      if (!ctx) return;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const samples = base64Pcm16ToFloat32(base64Audio);
      if (samples.length === 0) return;

      const buffer = ctx.createBuffer(1, samples.length, 24000);
      buffer.getChannelData(0).set(samples);

      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(ctx.destination);

      const now = ctx.currentTime;
      const startAt = Math.max(now + 0.01, nextStartTimeRef.current);
      nextStartTimeRef.current = startAt + buffer.duration;

      activeSourcesRef.current.add(source);
      source.onended = () => {
        activeSourcesRef.current.delete(source);
        if (
          activeSourcesRef.current.size === 0 &&
          voiceStateRef.current === 'speaking' &&
          currentChatterTurnIdRef.current === null
        ) {
          setLiveState(isPttActiveRef.current ? 'listening' : 'idle');
        }
      };
      source.start(startAt);
    },
    [setLiveState]
  );

  const startSessionRef = useRef<(isReconnect?: boolean) => Promise<void>>(async () => {});

  const scheduleReconnect = useCallback(
    (reason: string) => {
      if (manualStopRef.current || !isActiveTabRef.current) return;
      if (reconnectTimerRef.current) return;

      const nextAttempt = reconnectAttemptsRef.current + 1;
      if (nextAttempt > MAX_RECONNECT_ATTEMPTS) {
        manualStopRef.current = true;
        cleanupMediaAndSocket();
        setLiveState('idle');
        setStatusNotice(null);
        setError(`${reason} Reconnection failed after ${MAX_RECONNECT_ATTEMPTS} attempts. Tap the orb to try again.`);
        return;
      }

      reconnectAttemptsRef.current = nextAttempt;
      cleanupMediaAndSocket();
      setLiveState('connecting');
      setStatusNotice(`${reason} Reconnecting (${nextAttempt}/${MAX_RECONNECT_ATTEMPTS})...`);

      const delayMs = navigator.onLine === false ? 2500 : 1000 * nextAttempt;
      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null;
        if (!manualStopRef.current && isActiveTabRef.current) {
          void startSessionRef.current(true);
        }
      }, delayMs);
    },
    [cleanupMediaAndSocket, setLiveState]
  );

  const startSession = useCallback(
    async (isReconnect = false) => {
      if (isStartingRef.current) return;
      if (!isReconnect && wsRef.current && voiceStateRef.current !== 'idle') return;
      if (!isActiveTabRef.current) return;

      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Voice capture is unavailable in this browser context. Please use Type Fallback below.');
        stopSession(true);
        return;
      }

      clearReconnectTimer();
      isStartingRef.current = true;
      manualStopRef.current = false;
      if (!isReconnect) {
        reconnectAttemptsRef.current = 0;
        setStatusNotice(null);
      }
      setError(null);
      setLiveState('connecting');

      const gen = ++sessionGenRef.current;

      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        });

        // Abort cleanly if user tapped stop or switched tabs while waiting for mic permission
        if (sessionGenRef.current !== gen || manualStopRef.current || !isActiveTabRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          isStartingRef.current = false;
          return;
        }

        mediaStreamRef.current = stream;

        const inputCtx = new AudioContext({ sampleRate: 16000 });
        const outputCtx = new AudioContext({ sampleRate: 24000 });
        inputCtxRef.current = inputCtx;
        outputCtxRef.current = outputCtx;
        nextStartTimeRef.current = outputCtx.currentTime;

        const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const activeHubParam = selectedHubRef.current
          ? `?activeHub=${encodeURIComponent(selectedHubRef.current)}`
          : '';
        const ws = new WebSocket(`${protocol}//${window.location.host}/api/live${activeHubParam}`);
        wsRef.current = ws;

        ws.onmessage = (event) => {
          if (sessionGenRef.current !== gen) return;
          let msg: {
            type: string;
            data?: string;
            text?: string;
            normalizedLabel?: string;
            detectedHub?: Warehouse;
            hub?: Warehouse;
            sku?: string;
            query?: string;
            hubChoices?: Warehouse[];
            sources?: SourceReference[];
            action?: PendingAction;
            message?: string;
          };
          try {
            msg = JSON.parse(String(event.data));
          } catch {
            return;
          }

          if (msg.type === 'ready') {
            reconnectAttemptsRef.current = 0;
            setIsSessionConnected(true);
            setStatusNotice(null);
            setError(null);
            setLiveState(isPttActiveRef.current ? 'listening' : 'idle');
            // Explicitly re-send Reply Language & Active Hub on every session start & reconnect
            try {
              ws.send(
                JSON.stringify({
                  type: 'set_reply_language',
                  replyLanguage: replyLanguageRef.current,
                })
              );
              ws.send(
                JSON.stringify({
                  type: 'set_active_hub',
                  activeHub: selectedHubRef.current,
                })
              );
            } catch {
              // Ignore socket write race
            }
            return;
          }

          if (msg.type === 'input_transcript' && msg.text) {
            lastVoiceActiveAtRef.current = performance.now();
            if (msg.detectedHub) {
              updateSelectedHub(msg.detectedHub, false);
            }
            appendUserTranscript(msg.text, msg.normalizedLabel);
            return;
          }

          if (msg.type === 'hub_detected' && msg.hub) {
            updateSelectedHub(msg.hub, false);
            return;
          }

          if (msg.type === 'hub_used' && msg.hub) {
            attachHubUsedToCurrentTurn(msg.hub);
            return;
          }

          if (msg.type === 'hub_clarification') {
            attachHubClarification(
              msg.sku,
              msg.query,
              msg.hubChoices || ['Chennai', 'Delhi', 'Pune']
            );
            return;
          }

          if (msg.type === 'sources' && msg.sources) {
            attachSourcesToCurrentTurn(msg.sources);
            return;
          }

          if (msg.type === 'audio' && msg.data) {
            let latencyMs: number | undefined;
            if (!turnFirstAudioRecordedRef.current) {
              turnFirstAudioRecordedRef.current = true;
              const refTime = speechEndedAtRef.current || lastVoiceActiveAtRef.current;
              if (refTime > 0) {
                latencyMs = Math.max(45, Math.round(performance.now() - refTime));
              }
            }
            ensureChatterTurn(latencyMs);
            if (!isPttActiveRef.current) {
              setLiveState('speaking');
            }
            playPcm24kChunk(msg.data);
            return;
          }

          if (msg.type === 'output_transcript' && msg.text) {
            appendChatterTranscript(msg.text);
            return;
          }

          if (msg.type === 'interrupted') {
            stopPlayback();
            const activeId = currentChatterTurnIdRef.current;
            if (activeId) {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === activeId ? { ...t, isStreaming: false } : t
                )
              );
            }
            currentChatterTurnIdRef.current = null;
            turnFirstAudioRecordedRef.current = false;
            pendingSourcesRef.current = [];
            pendingHubUsedRef.current = null;
            setLiveState(isPttActiveRef.current ? 'listening' : 'idle');
            return;
          }

          if (msg.type === 'pending_action' && msg.action) {
            setPendingAction(msg.action);
            return;
          }

          if (msg.type === 'action_resolved' && msg.action) {
            setPendingAction(msg.action);
            onAuditUpdated();
            return;
          }

          if (msg.type === 'turn_complete') {
            const activeId = currentChatterTurnIdRef.current;
            const finalSources = [...pendingSourcesRef.current].slice(0, 3);
            const finalHubUsed = pendingHubUsedRef.current || undefined;
            if (activeId) {
              setTurns((prev) =>
                prev.map((t) =>
                  t.id === activeId
                    ? {
                        ...t,
                        isStreaming: false,
                        sources: finalSources.length > 0 ? finalSources : t.sources,
                        hubUsed: t.hubChoices?.length ? undefined : finalHubUsed ?? t.hubUsed,
                      }
                    : t
                )
              );
            }
            currentChatterTurnIdRef.current = null;
            currentUserTurnIdRef.current = null;
            pendingSourcesRef.current = [];
            pendingHubUsedRef.current = null;
            turnFirstAudioRecordedRef.current = false;
            speechEndedAtRef.current = 0;
            if (activeSourcesRef.current.size === 0) {
              setLiveState(isPttActiveRef.current ? 'listening' : 'idle');
            }
            return;
          }

          if (msg.type === 'session_closed') {
            isStartingRef.current = false;
            if (!manualStopRef.current && isActiveTabRef.current) {
              scheduleReconnect('Live voice session timed out.');
            }
            return;
          }

          if (msg.type === 'error') {
            isStartingRef.current = false;
            const errMsg = msg.message || 'Live voice session error.';
            if (isNonRetryableServerError(errMsg) || manualStopRef.current) {
              setError(errMsg);
              stopSession(true);
            } else {
              scheduleReconnect(errMsg);
            }
          }
        };

        ws.onerror = () => {
          if (sessionGenRef.current !== gen) return;
          isStartingRef.current = false;
          if (!manualStopRef.current && isActiveTabRef.current) {
            scheduleReconnect('Network connection to Chatter voice server dropped.');
          }
        };

        ws.onclose = () => {
          if (sessionGenRef.current !== gen) return;
          isStartingRef.current = false;
          if (!manualStopRef.current && isActiveTabRef.current) {
            scheduleReconnect('Voice session disconnected.');
          } else if (wsRef.current !== null || voiceStateRef.current !== 'idle') {
            stopSession(true);
          }
        };

        // Push-to-Talk Mic PCM capture (streams ONLY while orb or Space is held)
        const source = inputCtx.createMediaStreamSource(stream);
        const bufferSize = inputCtx.sampleRate >= 32000 ? 2048 : 1024;
        const processor = inputCtx.createScriptProcessor(bufferSize, 1, 1);
        processorRef.current = processor;

        processor.onaudioprocess = (e) => {
          if (sessionGenRef.current !== gen) return;
          if (!wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;

          if (!isPttActiveRef.current) {
            setMicLevel(0);
            return;
          }

          const rawSamples = e.inputBuffer.getChannelData(0);
          const rms = computeRms(rawSamples);
          setMicLevel(Math.min(1, rms * 10));
          lastVoiceActiveAtRef.current = performance.now();
          pttFramesSentRef.current += 1;

          const pcm16k = downsampleBuffer(rawSamples, inputCtx.sampleRate, 16000);
          const base64 = float32ToBase64Pcm16(pcm16k);
          try {
            wsRef.current.send(JSON.stringify({ type: 'audio', audio: base64 }));
          } catch {
            // Ignore transient send error; onclose/onerror handles reconnect
          }
        };

        source.connect(processor);
        processor.connect(inputCtx.destination);
        isStartingRef.current = false;
      } catch (err) {
        isStartingRef.current = false;
        isPttActiveRef.current = false;
        if (sessionGenRef.current !== gen) return;
        setError(formatMicError(err));
        stopSession(true);
      }
    },
    [
      appendChatterTranscript,
      appendUserTranscript,
      attachHubClarification,
      attachHubUsedToCurrentTurn,
      attachSourcesToCurrentTurn,
      clearReconnectTimer,
      ensureChatterTurn,
      onAuditUpdated,
      playPcm24kChunk,
      scheduleReconnect,
      setLiveState,
      stopPlayback,
      stopSession,
      updateSelectedHub,
    ]
  );

  useEffect(() => {
    startSessionRef.current = startSession;
  }, [startSession]);

  // Surface browser offline/online state gracefully for active sessions
  useEffect(() => {
    const handleOffline = () => {
      if (!manualStopRef.current && (isSessionConnected || voiceStateRef.current !== 'idle')) {
        setStatusNotice('Network offline. Waiting to reconnect...');
      }
    };
    const handleOnline = () => {
      if (!manualStopRef.current && isActiveTabRef.current && voiceStateRef.current === 'connecting') {
        clearReconnectTimer();
        void startSessionRef.current(true);
      }
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);
    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [clearReconnectTimer, isSessionConnected]);

  const handlePttStart = useCallback(() => {
    if (!isActiveTabRef.current || isPttActiveRef.current) return;
    isPttActiveRef.current = true;
    pttFramesSentRef.current = 0;

    // Barge-in immediately if Chatter is currently speaking
    stopPlayback();
    currentUserTurnIdRef.current = null;
    currentChatterTurnIdRef.current = null;
    pendingSourcesRef.current = [];
    pendingHubUsedRef.current = null;
    turnFirstAudioRecordedRef.current = false;
    speechEndedAtRef.current = 0;

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({ type: 'set_active_hub', activeHub: selectedHubRef.current })
        );
      } catch {
        // Ignore
      }
      setLiveState('listening');
      return;
    }

    if (!isStartingRef.current && voiceStateRef.current !== 'connecting') {
      void startSession(false);
    }
  }, [setLiveState, startSession, stopPlayback]);

  const handlePttEnd = useCallback(() => {
    if (!isPttActiveRef.current) return;
    isPttActiveRef.current = false;
    setMicLevel(0);

    if (
      wsRef.current &&
      wsRef.current.readyState === WebSocket.OPEN &&
      pttFramesSentRef.current > 0
    ) {
      speechEndedAtRef.current = performance.now();
      turnFirstAudioRecordedRef.current = false;
      setLiveState('thinking');
      try {
        wsRef.current.send(JSON.stringify({ type: 'audio_end' }));
      } catch {
        // Ignore
      }
    } else if (voiceStateRef.current === 'listening') {
      setLiveState('idle');
    }
  }, [setLiveState]);

  // Global Push-to-Talk listeners: Spacebar hold + pointerup/cancel/blur safety release
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTabRef.current || e.code !== 'Space' || e.repeat) return;
      const target = e.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        const isTypingField =
          tag === 'INPUT' ||
          tag === 'TEXTAREA' ||
          tag === 'SELECT' ||
          target.isContentEditable;
        if (isTypingField) return;
        if (tag === 'BUTTON' && target !== orbButtonRef.current) return;
      }
      e.preventDefault();
      handlePttStart();
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'Space') return;
      if (isPttActiveRef.current) {
        e.preventDefault();
        handlePttEnd();
      }
    };

    const onPointerRelease = () => {
      if (isPttActiveRef.current) {
        handlePttEnd();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('pointerup', onPointerRelease);
    window.addEventListener('pointercancel', onPointerRelease);
    window.addEventListener('blur', onPointerRelease);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('pointerup', onPointerRelease);
      window.removeEventListener('pointercancel', onPointerRelease);
      window.removeEventListener('blur', onPointerRelease);
    };
  }, [handlePttEnd, handlePttStart]);

  const handleActionDecision = async (
    actionId: string,
    decision: 'confirm' | 'cancel'
  ) => {
    if (isConfirmingAction) return;
    setIsConfirmingAction(true);
    setError(null);
    try {
      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
        speechEndedAtRef.current = performance.now();
        turnFirstAudioRecordedRef.current = false;
        wsRef.current.send(
          JSON.stringify({ type: 'confirm_action', actionId, decision })
        );
      } else {
        const started = performance.now();
        const res = await fetch('/api/actions/confirm', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ actionId, decision }),
        });
        const data = (await res.json()) as { action?: PendingAction; error?: string };
        if (!res.ok) throw new Error(data.error || 'Action failed');
        if (data.action) {
          setPendingAction(data.action);
          onAuditUpdated();
          const summaryMsg =
            data.action.status === 'confirmed'
              ? `Confirmed: ${data.action.readback} executed with ID ${data.action.resultId || '—'}.`
              : data.action.status === 'cancelled'
                ? `Cancelled: ${data.action.readback}.`
                : `Action failed: ${data.action.error || 'Unknown error'}.`;
          setTurns((prev) => [
            ...prev,
            {
              id: `cht-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              role: 'chatter',
              text: summaryMsg,
              timestamp: new Date().toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
              }),
              latencyMs: Math.round(performance.now() - started),
              sources: [],
            },
          ]);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to confirm action');
    } finally {
      setIsConfirmingAction(false);
    }
  };

  const sendTextCommand = async (promptText: string, isolated = false) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;
    setError(null);
    if (!isolated) {
      setTextInput('');
    }

    const norm = normalizeTranscript(trimmed);
    const detectedSingleHub = norm.hubs.length === 1 ? norm.hubs[0] : undefined;
    if (detectedSingleHub) {
      updateSelectedHub(detectedSingleHub);
    }

    const effectiveHubForTurn = detectedSingleHub ?? (isolated ? null : selectedHubRef.current);

    const carriedSku =
      !isolated && norm.hubs.length === 1 && norm.skus.length === 0
        ? activeClarificationSkuRef.current || undefined
        : undefined;
    const carriedQuery =
      !isolated && !carriedSku && norm.hubs.length === 1 && norm.skus.length === 0
        ? activeClarificationQueryRef.current || undefined
        : undefined;

    const immediateNormalizedLabel = formatNormalizedLabel(
      norm.hubs,
      norm.skus.length > 0 ? norm.skus : carriedSku ? [carriedSku] : []
    );

    if (carriedSku || carriedQuery) {
      activeClarificationSkuRef.current = null;
      activeClarificationQueryRef.current = null;
      setTurns((prev) =>
        prev.map((t) => (t.hubChoices?.length ? { ...t, hubChoiceResolved: true } : t))
      );
    }

    // If Live WebSocket is active and this is NOT an isolated Quick Floor Command, send to live session
    if (!isolated && wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      currentUserTurnIdRef.current = null;
      appendUserTranscript(trimmed, immediateNormalizedLabel);
      speechEndedAtRef.current = performance.now();
      turnFirstAudioRecordedRef.current = false;
      setLiveState('thinking');
      wsRef.current.send(
        JSON.stringify({
          type: 'text',
          text: trimmed,
          pendingSku: carriedSku,
          pendingQuery: carriedQuery,
          activeHub: effectiveHubForTurn,
        })
      );
      return;
    }

    // Otherwise run via grounded text agent endpoint
    setIsSendingText(true);
    const userTurnId = `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTurns((prev) => [
      ...prev,
      {
        id: userTurnId,
        role: 'user',
        text: trimmed,
        normalizedLabel: immediateNormalizedLabel,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);

    try {
      const res = await fetch('/api/chat/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: trimmed,
          pendingSku: carriedSku,
          pendingQuery: carriedQuery,
          activeHub: effectiveHubForTurn,
        }),
      });
      const data = (await res.json()) as {
        answer?: string;
        sources?: SourceReference[];
        normalizedQuery?: string;
        hubDetected?: Warehouse;
        hubUsed?: Warehouse;
        hubChoices?: Warehouse[];
        hubPromptSku?: string;
        hubPromptQuery?: string;
        pendingAction?: PendingAction;
        resolvedAction?: PendingAction;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Text query failed');

      if (data.hubDetected) {
        updateSelectedHub(data.hubDetected);
      }

      if (data.hubPromptSku) {
        activeClarificationSkuRef.current = data.hubPromptSku;
        activeClarificationQueryRef.current = null;
      } else if (data.hubPromptQuery) {
        activeClarificationSkuRef.current = null;
        activeClarificationQueryRef.current = data.hubPromptQuery;
      } else if (norm.hubs.length > 0 || norm.skus.length > 0) {
        activeClarificationSkuRef.current = null;
        activeClarificationQueryRef.current = null;
      }

      setTurns((prev) => [
        ...prev.map((t) =>
          t.id === userTurnId && data.normalizedQuery
            ? { ...t, normalizedLabel: data.normalizedQuery }
            : t
        ),
        {
          id: `cht-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'chatter',
          text: data.answer || '',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          latencyMs:
            typeof data.latencyMs === 'number' && Number.isFinite(data.latencyMs)
              ? data.latencyMs
              : undefined,
          hubUsed: data.hubUsed,
          sources: (data.sources || []).slice(0, 3),
          hubChoices: data.hubChoices,
          hubPromptSku: data.hubPromptSku,
          hubPromptQuery: data.hubPromptQuery,
          hubChoiceResolved: false,
        },
      ]);

      if (data.pendingAction) {
        setPendingAction(data.pendingAction);
      }
      if (data.resolvedAction) {
        setPendingAction(data.resolvedAction);
        onAuditUpdated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setIsSendingText(false);
    }
  };

  const handleHubChipTap = async (
    chatterTurnId: string,
    hub: Warehouse,
    sku?: string,
    query?: string
  ) => {
    if (isSendingText) return;
    setError(null);
    activeClarificationSkuRef.current = null;
    activeClarificationQueryRef.current = null;
    updateSelectedHub(hub);

    setTurns((prev) =>
      prev.map((t) =>
        t.id === chatterTurnId || t.hubChoices?.length
          ? { ...t, hubChoiceResolved: true }
          : t
      )
    );

    const chipNormalizedLabel = formatNormalizedLabel([hub], sku ? [sku] : []);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      currentUserTurnIdRef.current = null;
      appendUserTranscript(hub, chipNormalizedLabel);
      speechEndedAtRef.current = performance.now();
      turnFirstAudioRecordedRef.current = false;
      setLiveState('thinking');
      wsRef.current.send(
        JSON.stringify({
          type: 'text',
          text: hub,
          pendingSku: sku,
          pendingQuery: query,
          activeHub: hub,
        })
      );
      return;
    }

    setIsSendingText(true);
    const userTurnId = `usr-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setTurns((prev) => [
      ...prev,
      {
        id: userTurnId,
        role: 'user',
        text: hub,
        normalizedLabel: chipNormalizedLabel,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ]);

    try {
      const res = await fetch('/api/chat/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt: hub,
          pendingSku: sku,
          pendingQuery: query,
          activeHub: hub,
          fromChip: Boolean(sku),
        }),
      });
      const data = (await res.json()) as {
        answer?: string;
        sources?: SourceReference[];
        normalizedQuery?: string;
        hubUsed?: Warehouse;
        latencyMs?: number;
        error?: string;
      };
      if (!res.ok) throw new Error(data.error || 'Hub lookup failed');

      setTurns((prev) => [
        ...prev.map((t) =>
          t.id === userTurnId && data.normalizedQuery
            ? { ...t, normalizedLabel: data.normalizedQuery }
            : t
        ),
        {
          id: `cht-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          role: 'chatter',
          text: data.answer || '',
          timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
          latencyMs:
            typeof data.latencyMs === 'number' && Number.isFinite(data.latencyMs)
              ? data.latencyMs
              : undefined,
          hubUsed: data.hubUsed ?? hub,
          sources: (data.sources || []).slice(0, 3),
        },
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Hub lookup failed');
    } finally {
      setIsSendingText(false);
    }
  };

  return (
    <div className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 pb-28 md:pb-12">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Primary Stage: Centered Voice Orb + Confirmation Receipt + Chat Transcript */}
        <div className="lg:col-span-8 space-y-5 min-w-0">
          {/* Voice Orb Hero */}
          <section className="glass-card p-5 sm:p-8 flex flex-col items-center">
            <div className="flex items-center justify-between gap-2 w-full text-xs text-slate-400 mb-3">
              <span className="truncate min-w-0">
                Active Hub:{' '}
                <span className="text-slate-200 font-medium">
                  {selectedHub || 'None (Select or Speak)'}
                </span>
              </span>
              <span className="font-mono text-[11px] text-slate-300 tabular-nums whitespace-nowrap shrink-0">
                {isSessionConnected ? 'Push-to-Talk Ready' : 'Voice Standby'}
              </span>
            </div>

            {/* Hub Pill Selector (Chennai | Delhi | Pune; none selected by default) */}
            <div
              role="group"
              aria-label="Active Hub"
              className="mb-2.5 max-w-full p-1 rounded-full bg-white/[0.03] border border-white/[0.08] flex flex-wrap justify-center items-center gap-1"
            >
              {HUBS.map((hub) => {
                const isSelected = selectedHub === hub;
                return (
                  <button
                    key={hub}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      updateSelectedHub(isSelected ? null : hub);
                    }}
                    className={`min-h-[34px] px-3.5 py-1 rounded-full text-[11px] font-medium transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? 'accent-gradient-bg text-[#07080C] font-semibold shadow-[0_4px_14px_-4px_rgba(34,211,238,0.45)]'
                        : 'text-slate-300 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    {hub}
                  </button>
                );
              })}
            </div>

            {/* Live Reply Language Pill Toggle */}
            <div
              role="group"
              aria-label="Reply Language"
              className="mb-3 max-w-full p-1 rounded-2xl sm:rounded-full bg-white/[0.03] border border-white/[0.08] flex flex-wrap justify-center items-center gap-1"
            >
              {REPLY_LANGUAGES.map((lang) => {
                const isSelected = replyLanguage === lang;
                return (
                  <button
                    key={lang}
                    type="button"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onReplyLanguageChange(lang);
                      if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                        wsRef.current.send(
                          JSON.stringify({ type: 'set_reply_language', replyLanguage: lang })
                        );
                      }
                    }}
                    className={`min-h-[34px] px-3 py-1 rounded-full text-[11px] font-medium transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                      isSelected
                        ? 'accent-gradient-bg text-[#07080C] font-semibold shadow-[0_4px_14px_-4px_rgba(34,211,238,0.45)]'
                        : 'text-slate-300 hover:text-white hover:bg-white/[0.06]'
                    }`}
                  >
                    {lang}
                  </button>
                );
              })}
            </div>

            <VoiceOrb
              voiceState={voiceState}
              micLevel={micLevel}
              isSessionConnected={isSessionConnected}
              onPressStart={handlePttStart}
              onPressEnd={handlePttEnd}
              buttonRef={orbButtonRef}
            />

            {/* Secondary Controls Row */}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {(isSessionConnected || voiceState !== 'idle') && (
                <button
                  type="button"
                  onClick={() => stopSession(true)}
                  className="min-h-[44px] px-4 py-2 rounded-xl bg-[#F87171]/10 border border-[#F87171]/35 text-[#F87171] text-xs font-semibold inline-flex items-center gap-2 hover:bg-[#F87171]/20 transition-colors whitespace-nowrap cursor-pointer"
                >
                  <MicOff className="w-4 h-4" />
                  <span>End Session</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowTextBox((v) => !v)}
                className="min-h-[44px] px-4 py-2 rounded-xl bg-white/[0.04] border border-white/[0.09] text-slate-200 text-xs font-medium inline-flex items-center gap-2 hover:bg-white/[0.08] hover:border-white/[0.16] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Keyboard className="w-4 h-4 text-[#22D3EE]" />
                <span>{showTextBox ? 'Hide Keyboard' : 'Type Fallback'}</span>
              </button>
            </div>

            {showTextBox && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendTextCommand(textInput);
                }}
                className="mt-4 w-full flex items-center gap-2"
              >
                <input
                  type="text"
                  value={textInput}
                  onChange={(e) => setTextInput(e.target.value)}
                  placeholder="Ask in English, Tamil, Hindi, Tanglish, or Hinglish..."
                  className="min-w-0 flex-1 min-h-[48px] px-4 rounded-xl bg-[#07080C]/80 border border-white/[0.12] text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-[#22D3EE]/70 transition-colors"
                />
                <button
                  type="submit"
                  disabled={isSendingText || !textInput.trim()}
                  aria-label="Send message"
                  className="min-h-[48px] min-w-[48px] px-4 rounded-xl accent-gradient-bg text-[#07080C] font-semibold text-sm inline-flex items-center justify-center gap-1.5 hover:brightness-110 disabled:opacity-45 transition-all shrink-0 cursor-pointer"
                >
                  {isSendingText ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Send className="w-4 h-4" />
                  )}
                </button>
              </form>
            )}
          </section>

          {statusNotice && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="rounded-2xl bg-[#FBBF24]/10 border border-[#FBBF24]/35 p-4 flex items-center gap-3 text-sm text-[#FDE68A]"
            >
              <RefreshCw className="w-4 h-4 text-[#FBBF24] animate-spin shrink-0" />
              <div className="flex-1 text-xs sm:text-sm">{statusNotice}</div>
            </motion.div>
          )}

          {error && (
            <motion.div
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.2, ease: 'easeOut' }}
              className="rounded-2xl bg-[#F87171]/10 border border-[#F87171]/35 p-4 flex items-start gap-3 text-sm text-[#FCA5A5]"
            >
              <AlertTriangle className="w-5 h-5 text-[#F87171] shrink-0 mt-0.5" />
              <div className="flex-1 text-xs sm:text-sm">{error}</div>
              <button
                type="button"
                onClick={() => setError(null)}
                aria-label="Dismiss error"
                className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          )}

          {/* Action Confirmation Receipt Card */}
          {pendingAction && (
            <ConfirmationCard
              action={pendingAction}
              isSubmitting={isConfirmingAction}
              onConfirm={(id) => handleActionDecision(id, 'confirm')}
              onCancel={(id) => handleActionDecision(id, 'cancel')}
            />
          )}

          {/* Live Transcript Chat Bubbles */}
          <section className="glass-card p-5 sm:p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Live Transcript
              </h2>
              {turns.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    activeClarificationSkuRef.current = null;
                    activeClarificationQueryRef.current = null;
                    setTurns([]);
                  }}
                  className="min-h-[36px] px-2.5 text-xs text-slate-400 hover:text-slate-100 transition-colors cursor-pointer"
                >
                  Clear
                </button>
              )}
            </div>

            {turns.length === 0 ? (
              <div className="py-10 text-center space-y-2">
                <p className="text-sm text-slate-200">
                  Hold the orb or Spacebar to speak in Tamil, Hindi, English, Tanglish, or Hinglish.
                </p>
                <p className="text-xs text-slate-400">
                  Grounded replies cite warehouse Forecasts, SOPs, or ITSM Tickets.
                </p>
              </div>
            ) : (
              <div className="space-y-4">
                {turns.map((turn) => {
                  const isUser = turn.role === 'user';
                  return (
                    <motion.div
                      key={turn.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.2, ease: 'easeOut' }}
                      className={`flex items-end gap-2.5 ${
                        isUser ? 'justify-end' : 'justify-start'
                      }`}
                    >
                      {!isUser && (
                        <div
                          aria-hidden="true"
                          className="w-7 h-7 rounded-full accent-gradient-bg p-[1px] shrink-0 mb-0.5 shadow-[0_0_12px_rgba(124,92,255,0.45)]"
                        >
                          <div className="w-full h-full rounded-full bg-[#0A0C14]/70 flex items-center justify-center">
                            <span className="w-2 h-2 rounded-full accent-gradient-bg" />
                          </div>
                        </div>
                      )}

                      <div
                        className={`max-w-[88%] sm:max-w-[80%] flex flex-col ${
                          isUser ? 'items-end' : 'items-start'
                        }`}
                      >
                        <div
                          className={`w-full px-4 py-3.5 border ${
                            isUser
                              ? 'rounded-[20px] rounded-br-md bg-white/[0.06] border-white/[0.11]'
                              : 'rounded-[20px] rounded-bl-md bg-white/[0.03] border-white/[0.08]'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-3 text-[11px] mb-1.5">
                            <div className="flex flex-wrap items-center gap-2 min-w-0">
                              <span
                                className={`font-semibold ${
                                  isUser ? 'text-slate-200' : 'accent-gradient-text'
                                }`}
                              >
                                {isUser ? 'Manager' : 'Chatter'}
                              </span>
                              <span className="text-slate-500 font-mono tabular-nums">
                                {turn.timestamp}
                              </span>
                              {!isUser && turn.hubUsed && (
                                <span className="px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.1] font-mono text-[10px] font-medium text-[#22D3EE]">
                                  Hub: {turn.hubUsed}
                                </span>
                              )}
                            </div>

                            {!isUser && turn.latencyMs !== undefined && (
                              <span
                                className={`font-mono text-[11px] font-medium tabular-nums shrink-0 ${
                                  turn.latencyMs > 5000
                                    ? 'text-[#F87171]'
                                    : turn.latencyMs > 2000
                                      ? 'text-[#FBBF24]'
                                      : 'text-[#34D399]'
                                }`}
                              >
                                {turn.latencyMs} ms
                              </span>
                            )}
                          </div>

                          <p className="text-[15px] leading-relaxed text-slate-100 whitespace-pre-wrap">
                            {turn.text || (turn.isStreaming ? '...' : '')}
                          </p>

                          {!isUser && turn.hubChoices && turn.hubChoices.length > 0 && (
                            <div className="mt-3 pt-2.5 border-t border-white/[0.08] flex flex-wrap gap-2">
                              {turn.hubChoices.map((hub) => (
                                <button
                                  key={hub}
                                  type="button"
                                  disabled={Boolean(turn.hubChoiceResolved) || isSendingText}
                                  onClick={() =>
                                    handleHubChipTap(
                                      turn.id,
                                      hub,
                                      turn.hubPromptSku,
                                      turn.hubPromptQuery
                                    )
                                  }
                                  className="min-h-[36px] px-3.5 py-1.5 rounded-full bg-white/[0.05] border border-white/[0.14] hover:border-[#22D3EE]/60 hover:bg-[#22D3EE]/10 text-xs font-medium text-slate-100 transition-all disabled:opacity-45 disabled:cursor-default cursor-pointer"
                                >
                                  {hub}
                                </button>
                              ))}
                            </div>
                          )}

                          {!isUser && turn.sources && turn.sources.length > 0 && (
                            <SourceChipList sources={turn.sources} />
                          )}
                        </div>

                        {isUser && turn.normalizedLabel && (
                          <div className="mt-1 px-1.5 font-mono text-[11px] text-slate-400">
                            {turn.normalizedLabel}
                          </div>
                        )}
                      </div>
                    </motion.div>
                  );
                })}
                <div ref={transcriptEndRef} />
              </div>
            )}
          </section>
        </div>

        {/* Right Rail: Quick Commands + Data Scope */}
        <aside className="lg:col-span-4 space-y-5">
          <div className="glass-card p-5 space-y-3.5">
            <div>
              <h2 className="text-sm font-semibold tracking-tight text-slate-100">
                Quick Commands
              </h2>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Tap a prompt to test grounded lookups and confirmed actions immediately.
              </p>
            </div>
            <div className="space-y-2.5 pt-1">
              {SAMPLE_PROMPTS.map((item, idx) => (
                <button
                  key={idx}
                  type="button"
                  disabled={isSendingText}
                  onClick={() => sendTextCommand(item.text, true)}
                  className="w-full min-h-[48px] text-left rounded-2xl bg-white/[0.03] border border-white/[0.08] hover:bg-white/[0.06] hover:border-white/[0.18] hover:-translate-y-0.5 p-3.5 transition-all duration-200 ease-out disabled:opacity-50 cursor-pointer"
                >
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.09] text-[11px] font-medium text-cyan-300 mb-2">
                    {item.lang}
                  </span>
                  <div className="text-xs text-slate-200 leading-relaxed">{item.text}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="glass-card p-5 space-y-3 text-xs text-slate-300">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100">
              Data Scope
            </h2>
            <div className="divide-y divide-white/[0.07]">
              <div className="flex items-center justify-between py-2.5 first:pt-1">
                <span className="text-slate-400">Demand Forecasts</span>
                <span className="font-mono font-medium text-slate-100 tabular-nums">
                  20 SKUs × 3 Hubs
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-slate-400">Warehouse Hubs</span>
                <span className="font-mono font-medium text-slate-100">
                  Chennai · Delhi · Pune
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5">
                <span className="text-slate-400">Operating SOPs</span>
                <span className="font-mono font-medium text-slate-100 tabular-nums">
                  SOP-01 to SOP-08
                </span>
              </div>
              <div className="flex items-center justify-between py-2.5 last:pb-0">
                <span className="text-slate-400">ITSM Tickets</span>
                <span className="font-mono font-medium text-slate-100 tabular-nums">
                  15+ Live Records
                </span>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
