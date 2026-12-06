import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  Check,
  ChevronDown,
  Keyboard,
  Loader2,
  MicOff,
  RefreshCw,
  Send,
  Trash2,
  X,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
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
import {
  detectRawTranscriptHubs,
  formatNormalizedLabel,
  normalizeTranscript,
} from '../utils/normalize';
import { ConfirmationCard } from './ConfirmationCard';
import { SourceChipList } from './SourceChipList';
import { VOICE_STATE_LABELS, VoiceOrb, type VoiceState } from './VoiceOrb';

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
  const [playbackLevel, setPlaybackLevel] = useState(0);
  const [thinkingLevel, setThinkingLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [turns, setTurns] = useState<TranscriptTurn[]>([]);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [isConfirmingAction, setIsConfirmingAction] = useState(false);

  // Docked composer & UI panel state
  const [textInput, setTextInput] = useState('');
  const [isSendingText, setIsSendingText] = useState(false);
  const [isLangMenuOpen, setIsLangMenuOpen] = useState(false);
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const langMenuRef = useRef<HTMLDivElement | null>(null);

  // Refs for real-time audio, WebSocket callbacks & session lifecycle
  const voiceStateRef = useRef<VoiceState>('idle');
  const selectedHubRef = useRef<Warehouse | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const outputAnalyserRef = useRef<AnalyserNode | null>(null);
  const outputAnalyserDataRef = useRef<Float32Array<ArrayBuffer> | null>(null);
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
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      try {
        wsRef.current.send(
          JSON.stringify({ type: 'set_reply_language', replyLanguage })
        );
      } catch {
        // Ignore socket write race
      }
    }
  }, [replyLanguage]);

  useEffect(() => {
    if (!isLangMenuOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (langMenuRef.current && !langMenuRef.current.contains(e.target as Node)) {
        setIsLangMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsLangMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [isLangMenuOpen]);

  // VAD & Latency tracking refs
  const lastVoiceActiveAtRef = useRef(0);
  const speechEndedAtRef = useRef(0);

  // Turn assembly & chat scroll refs
  const currentUserTurnIdRef = useRef<string | null>(null);
  const currentChatterTurnIdRef = useRef<string | null>(null);
  const pendingSourcesRef = useRef<SourceReference[]>([]);
  const pendingHubUsedRef = useRef<Warehouse | null>(null);
  const activeClarificationSkuRef = useRef<string | null>(null);
  const activeClarificationQueryRef = useRef<string | null>(null);
  const turnFirstAudioRecordedRef = useRef(false);
  const messageListRef = useRef<HTMLDivElement | null>(null);
  const isUserScrolledUpRef = useRef(false);
  const composerInputRef = useRef<HTMLInputElement | null>(null);

  const setLiveState = useCallback((next: VoiceState) => {
    voiceStateRef.current = next;
    setVoiceState(next);
  }, []);

  const handleTranscriptScroll = useCallback(() => {
    const el = messageListRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom <= 48;
    isUserScrolledUpRef.current = !atBottom;
    if (atBottom) {
      setHasNewMessages(false);
    }
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'smooth') => {
    const el = messageListRef.current;
    if (!el) return;
    isUserScrolledUpRef.current = false;
    setHasNewMessages(false);
    el.scrollTo({ top: el.scrollHeight, behavior });
  }, []);

  useEffect(() => {
    const el = messageListRef.current;
    if (!el) return;
    if (turns.length === 0 && !pendingAction) {
      isUserScrolledUpRef.current = false;
      setHasNewMessages(false);
      return;
    }
    if (isUserScrolledUpRef.current) {
      setHasNewMessages(true);
      return;
    }
    const isStreamingAny = turns.some((t) => t.isStreaming);
    el.scrollTo({
      top: el.scrollHeight,
      behavior: isStreamingAny ? 'auto' : 'smooth',
    });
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
    setPlaybackLevel(0);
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
    try {
      outputAnalyserRef.current?.disconnect();
    } catch {
      // Ignore
    }
    outputAnalyserRef.current = null;
    outputAnalyserDataRef.current = null;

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
    setPlaybackLevel(0);
    setThinkingLevel(0);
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
      if (outputAnalyserRef.current) {
        source.connect(outputAnalyserRef.current);
      } else {
        source.connect(ctx.destination);
      }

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
        const outputAnalyser = outputCtx.createAnalyser();
        outputAnalyser.fftSize = 256;
        outputAnalyser.smoothingTimeConstant = 0.4;
        outputAnalyser.connect(outputCtx.destination);
        outputAnalyserRef.current = outputAnalyser;
        outputAnalyserDataRef.current = new Float32Array(
          new ArrayBuffer(outputAnalyser.fftSize * 4)
        );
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
              if (isPttActiveRef.current) {
                ws.send(
                  JSON.stringify({
                    type: 'turn_start',
                    activeHub: selectedHubRef.current,
                    replyLanguage: replyLanguageRef.current,
                  })
                );
              }
            } catch {
              // Ignore socket write race
            }
            return;
          }

          if (msg.type === 'input_transcript' && msg.text) {
            lastVoiceActiveAtRef.current = performance.now();
            if (msg.detectedHub && !selectedHubRef.current) {
              updateSelectedHub(msg.detectedHub, false);
            }
            appendUserTranscript(msg.text, msg.normalizedLabel);
            return;
          }

          if (msg.type === 'hub_detected' && msg.hub) {
            if (!selectedHubRef.current) {
              updateSelectedHub(msg.hub, false);
            }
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

  // Feed playback output RMS while Speaking and slow sine (0.15-0.3) while Thinking
  useEffect(() => {
    if (voiceState === 'speaking') {
      setThinkingLevel(0);
      let rafId = 0;
      const samplePlayback = () => {
        const analyser = outputAnalyserRef.current;
        const data = outputAnalyserDataRef.current;
        if (analyser && data) {
          analyser.getFloatTimeDomainData(data);
          const rms = computeRms(data);
          setPlaybackLevel(Math.min(1, rms * 5.5));
        } else {
          setPlaybackLevel(0);
        }
        rafId = requestAnimationFrame(samplePlayback);
      };
      rafId = requestAnimationFrame(samplePlayback);
      return () => {
        cancelAnimationFrame(rafId);
        setPlaybackLevel(0);
      };
    }

    if (voiceState === 'thinking' || voiceState === 'connecting') {
      setPlaybackLevel(0);
      let rafId = 0;
      const pulseThinking = (t: number) => {
        const sineLevel = 0.225 + 0.075 * Math.sin(t * 0.003);
        setThinkingLevel(sineLevel);
        rafId = requestAnimationFrame(pulseThinking);
      };
      rafId = requestAnimationFrame(pulseThinking);
      return () => {
        cancelAnimationFrame(rafId);
        setThinkingLevel(0);
      };
    }

    setPlaybackLevel(0);
    setThinkingLevel(0);
  }, [voiceState]);

  const handlePttStart = useCallback(() => {
    if (!isActiveTabRef.current || isPttActiveRef.current) return;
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
      // Send pre-turn language & hub clientContent trigger BEFORE enabling audio frames
      try {
        wsRef.current.send(
          JSON.stringify({
            type: 'turn_start',
            activeHub: selectedHubRef.current,
            replyLanguage: replyLanguageRef.current,
          })
        );
      } catch {
        // Ignore
      }
      isPttActiveRef.current = true;
      setLiveState('listening');
      return;
    }

    isPttActiveRef.current = true;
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
    isUserScrolledUpRef.current = false;
    setHasNewMessages(false);
    if (!isolated) {
      setTextInput('');
    }

    const norm = normalizeTranscript(trimmed);
    const rawHubs = detectRawTranscriptHubs(trimmed);
    const detectedSingleHub = rawHubs.length === 1 ? rawHubs[0] : undefined;
    if (!selectedHubRef.current && detectedSingleHub) {
      updateSelectedHub(detectedSingleHub);
    }

    const effectiveHubForTurn =
      selectedHubRef.current ?? (detectedSingleHub ?? null);

    const carriedSku =
      !isolated && rawHubs.length === 1 && norm.skus.length === 0
        ? activeClarificationSkuRef.current || undefined
        : undefined;
    const carriedQuery =
      !isolated && !carriedSku && rawHubs.length === 1 && norm.skus.length === 0
        ? activeClarificationQueryRef.current || undefined
        : undefined;

    const immediateNormalizedLabel = formatNormalizedLabel(
      rawHubs.length > 0 ? rawHubs : norm.hubs,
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
    isUserScrolledUpRef.current = false;
    setHasNewMessages(false);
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

  const focusComposer = () => {
    composerInputRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    composerInputRef.current?.focus();
  };

  const handleClearTranscript = () => {
    activeClarificationSkuRef.current = null;
    activeClarificationQueryRef.current = null;
    isUserScrolledUpRef.current = false;
    setHasNewMessages(false);
    setTurns([]);
    setPendingAction((prev) => (prev && prev.status === 'pending' ? prev : null));
  };

  const chatterLatencies = turns
    .filter(
      (t) =>
        t.role === 'chatter' &&
        typeof t.latencyMs === 'number' &&
        Number.isFinite(t.latencyMs)
    )
    .map((t) => t.latencyMs as number);
  const avgLatencyMs =
    chatterLatencies.length > 0
      ? Math.round(chatterLatencies.reduce((a, b) => a + b, 0) / chatterLatencies.length)
      : null;

  const isLiveActive = isSessionConnected || voiceState !== 'idle';
  const consoleStateText = VOICE_STATE_LABELS[voiceState];

  // Derive live Session Context Card metrics from the conversation
  const sessionHubLabel =
    selectedHub || [...turns].reverse().find((t) => t.hubUsed)?.hubUsed || '—';

  const skuInFocus = (() => {
    for (let i = turns.length - 1; i >= 0; i -= 1) {
      const t = turns[i];
      if (t.hubPromptSku) return t.hubPromptSku;
      if (t.sources && t.sources.length > 0) {
        for (const src of t.sources) {
          const m = `${src.id} ${src.label}`.match(/\bSKU-\d{3}\b/i);
          if (m) return m[0].toUpperCase();
        }
      }
      const normSkus = normalizeTranscript(t.text).skus;
      if (normSkus.length > 0) return normSkus[normSkus.length - 1];
    }
    if (pendingAction && typeof pendingAction.params?.sku === 'string') {
      return pendingAction.params.sku.toUpperCase();
    }
    return '—';
  })();

  const lastActionLabel = (() => {
    if (!pendingAction) return '—';
    const actionShort =
      pendingAction.action === 'create_stock_transfer'
        ? 'Transfer'
        : pendingAction.action === 'raise_purchase_order'
          ? 'PO'
          : pendingAction.action === 'create_ticket'
            ? 'Ticket'
            : 'Ticket Upd';
    if (pendingAction.status === 'confirmed') {
      return pendingAction.resultId ? `${actionShort} · ${pendingAction.resultId}` : `${actionShort} · Done`;
    }
    if (pendingAction.status === 'cancelled') return `${actionShort} · Cancelled`;
    if (pendingAction.status === 'failed') return `${actionShort} · Failed`;
    return `${actionShort} · Pending`;
  })();

  const avgLatencyLabel = avgLatencyMs !== null ? `${avgLatencyMs} ms` : '—';
  const compactMetaLine = `Hub ${sessionHubLabel} · SKU ${skuInFocus} · ${avgLatencyMs !== null ? `${avgLatencyMs}ms` : '0ms'}`;
  const orbLevel =
    voiceState === 'listening'
      ? micLevel
      : voiceState === 'speaking'
        ? playbackLevel
        : voiceState === 'thinking' || voiceState === 'connecting'
          ? thinkingLevel
          : 0;

  return (
    <div className="w-full max-w-7xl mx-auto flex-1 lg:min-h-[calc(100dvh-4rem)] min-h-0 p-3 sm:p-4 lg:p-6 flex flex-col lg:grid lg:grid-cols-12 lg:items-stretch gap-3 sm:gap-4 lg:gap-6 lg:overflow-hidden">
      {/* LEFT PANEL (col 1-5): Enterprise Voice Console */}
      <aside className="lg:col-span-5 glass-card relative z-30 shrink-0 lg:shrink lg:h-[calc(100dvh-4rem-48px)] lg:min-h-[480px] min-h-0 flex flex-col overflow-visible lg:overflow-hidden shadow-[0_24px_64px_-24px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.09)]">
        {/* 1. Header Bar (56px desktop, 48px <760px, exact match to chat header) */}
        <header className="console-header shrink-0 h-11 lg:h-14 px-4 sm:px-5 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <h2 className="text-sm font-semibold tracking-tight text-slate-100 whitespace-nowrap">
              Voice Console
            </h2>
            <span className="inline-flex items-center gap-1.5 text-xs text-slate-400 whitespace-nowrap">
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full shrink-0 ${
                  voiceState === 'listening'
                    ? 'bg-[#34D399] animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                    : voiceState === 'speaking'
                      ? 'bg-[#22D3EE] shadow-[0_0_8px_rgba(34,211,238,0.75)]'
                      : voiceState === 'thinking' || voiceState === 'connecting'
                        ? 'bg-[#7C5CFF] animate-pulse shadow-[0_0_8px_rgba(124,92,255,0.75)]'
                        : isSessionConnected
                          ? 'bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.6)]'
                          : 'bg-slate-500'
                }`}
              />
              <span>{consoleStateText}</span>
            </span>
          </div>

          {/* Reply Language Dropdown Pill */}
          <div ref={langMenuRef} className="relative shrink-0">
            <button
              type="button"
              aria-haspopup="listbox"
              aria-expanded={isLangMenuOpen}
              onClick={() => setIsLangMenuOpen((prev) => !prev)}
              className="min-h-[34px] px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.09] hover:bg-white/[0.08] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 transition-colors duration-150 ease-out whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
            >
              <span>{replyLanguage}</span>
              <ChevronDown
                className={`w-3.5 h-3.5 text-slate-400 transition-transform duration-150 ${
                  isLangMenuOpen ? 'rotate-180' : ''
                }`}
              />
            </button>

            <AnimatePresence>
              {isLangMenuOpen && (
                <motion.div
                  role="listbox"
                  aria-label="Reply Language"
                  initial={{ opacity: 0, y: 4, scale: 0.97 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ duration: 0.15, ease: 'easeOut' }}
                  className="absolute right-0 mt-1.5 z-50 min-w-[136px] p-1 rounded-[12px] bg-[#0B0D15]/95 backdrop-blur-2xl border border-white/[0.1] shadow-[0_16px_40px_-10px_rgba(0,0,0,0.8),inset_0_1px_0_rgba(255,255,255,0.08)]"
                >
                  {REPLY_LANGUAGES.map((lang) => {
                    const isSelected = replyLanguage === lang;
                    return (
                      <button
                        key={lang}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        onClick={(e) => {
                          e.currentTarget.blur();
                          onReplyLanguageChange(lang);
                          if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                            wsRef.current.send(
                              JSON.stringify({ type: 'set_reply_language', replyLanguage: lang })
                            );
                          }
                          setIsLangMenuOpen(false);
                        }}
                        className={`w-full min-h-[34px] px-2.5 py-1.5 rounded-[8px] text-left text-xs flex items-center justify-between gap-2 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                          isSelected
                            ? 'bg-white/[0.08] text-slate-50 font-medium'
                            : 'text-slate-300 hover:bg-white/[0.05] hover:text-white'
                        }`}
                      >
                        <span>{lang}</span>
                        {isSelected && <Check className="w-3.5 h-3.5 text-[#22D3EE]" />}
                      </button>
                    );
                  })}
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </header>

        {/* 2. Context Strip (16px padding >=760px, 12px padding <760px) */}
        <div className="console-hub-strip shrink-0 px-3.5 py-2 lg:p-4 border-b border-white/[0.06] bg-white/[0.015]">
          <div className="flex items-center justify-between mb-1 lg:mb-1.5">
            <span className="text-[11px] font-medium text-slate-400">Active hub</span>
            {!selectedHub && (
              <span className="hidden xl:inline text-[11px] text-slate-500">
                Select or speak a hub
              </span>
            )}
          </div>
          <div
            role="group"
            aria-label="Active hub"
            className="console-hub-control w-full grid grid-cols-3 gap-1 p-1 rounded-full bg-[#07080C]/60 border border-white/[0.08]"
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
                  className={`console-hub-btn relative min-h-[30px] lg:min-h-[34px] px-2 py-1 rounded-full text-xs font-medium transition-colors duration-150 ease-out whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                    isSelected ? 'text-[#07080C] font-semibold' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {isSelected && (
                    <motion.span
                      layoutId="active-hub-pill"
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className="absolute inset-0 rounded-full accent-gradient-bg shadow-[0_4px_14px_-4px_rgba(34,211,238,0.45)]"
                    />
                  )}
                  <span className="relative z-10">{hub}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Stage (strict flex-col gap-3 = 12px, NO absolute positioning, scrolls internally with hidden scrollbar if too short) */}
        <div
          className="flex-1 min-h-0 px-3.5 py-2.5 lg:px-5 lg:py-3 flex flex-col items-center gap-3 overflow-y-auto no-scrollbar"
          style={{
            backgroundImage:
              'radial-gradient(circle at 50% 42%, rgba(124,92,255,0.14) 0%, rgba(34,211,238,0.07) 36%, transparent 70%), radial-gradient(rgba(255,255,255,0.07) 1px, transparent 1px)',
            backgroundSize: '100% 100%, 20px 20px',
            backgroundPosition: 'center center, center center',
          }}
        >
          <div className="shrink-0 w-full my-auto flex justify-center">
            <VoiceOrb
              voiceState={voiceState}
              level={orbLevel}
              isSessionConnected={isSessionConnected}
              compactMetaLine={compactMetaLine}
              onPressStart={handlePttStart}
              onPressEnd={handlePttEnd}
              buttonRef={orbButtonRef}
            />
          </div>

          {/* 4. Session Context Card (inside stage bottom >=760px, hidden <760px where compact mono line renders) */}
          <div className="console-context-card hidden lg:grid grid-cols-2 w-full rounded-[14px] bg-[#07080C]/55 border border-white/[0.08] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)] overflow-hidden shrink-0">
            <div className="px-3 py-1.5 border-b border-r border-white/[0.06] flex flex-col gap-0.5 min-w-0">
              <span className="text-[10.5px] leading-tight text-slate-400">Hub</span>
              <span
                className={`font-mono text-xs leading-tight tabular-nums truncate ${
                  sessionHubLabel === '—' ? 'text-slate-500' : 'text-[#22D3EE]'
                }`}
              >
                {sessionHubLabel}
              </span>
            </div>
            <div className="px-3 py-1.5 border-b border-white/[0.06] flex flex-col gap-0.5 min-w-0">
              <span className="text-[10.5px] leading-tight text-slate-400">SKU in focus</span>
              <span
                className={`font-mono text-xs leading-tight tabular-nums truncate ${
                  skuInFocus === '—' ? 'text-slate-500' : 'text-slate-100'
                }`}
              >
                {skuInFocus}
              </span>
            </div>
            <div className="px-3 py-1.5 border-r border-white/[0.06] flex flex-col gap-0.5 min-w-0">
              <span className="text-[10.5px] leading-tight text-slate-400">Last action</span>
              <span
                className={`font-mono text-xs leading-tight tabular-nums truncate ${
                  lastActionLabel === '—' ? 'text-slate-500' : 'text-slate-100'
                }`}
              >
                {lastActionLabel}
              </span>
            </div>
            <div className="px-3 py-1.5 flex flex-col gap-0.5 min-w-0">
              <span className="text-[10.5px] leading-tight text-slate-400">Avg latency</span>
              <span
                className={`font-mono text-xs leading-tight tabular-nums truncate ${
                  avgLatencyMs === null
                    ? 'text-slate-500'
                    : avgLatencyMs > 5000
                      ? 'text-[#F87171]'
                      : avgLatencyMs > 2000
                        ? 'text-[#FBBF24]'
                        : 'text-[#34D399]'
                }`}
              >
                {avgLatencyLabel}
              </span>
            </div>
          </div>
        </div>

        {/* 5. Control Dock (Footer, left Type ghost button + right End session red ghost button, single-line Data Scope bottom-left) */}
        <footer className="console-dock shrink-0 px-3.5 sm:px-5 py-2 lg:py-3 border-t border-white/[0.08] bg-white/[0.015] flex flex-col justify-center gap-1.5">
          <div className="flex items-center justify-between gap-3">
            {/* Left: "Type" ghost button */}
            <button
              type="button"
              onClick={focusComposer}
              className="min-h-[34px] lg:min-h-[36px] px-3.5 py-1.5 rounded-full bg-white/[0.04] border border-white/[0.1] hover:bg-white/[0.09] hover:border-white/[0.2] active:scale-[0.98] text-xs font-medium text-slate-200 hover:text-white inline-flex items-center gap-2 transition-all duration-150 ease-out whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
            >
              <Keyboard className="w-3.5 h-3.5 text-[#22D3EE] shrink-0" />
              <span>Type</span>
            </button>

            {/* Right: "End session" red ghost button, disabled when idle */}
            <button
              type="button"
              disabled={!isLiveActive}
              onClick={() => stopSession(true)}
              className="min-h-[34px] lg:min-h-[36px] px-3.5 py-1.5 rounded-full bg-[#F87171]/10 border border-[#F87171]/30 hover:bg-[#F87171]/20 active:scale-[0.98] text-xs font-medium text-[#F87171] disabled:opacity-35 disabled:hover:bg-[#F87171]/10 disabled:cursor-not-allowed inline-flex items-center gap-2 transition-all duration-150 ease-out whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#F87171]"
            >
              <MicOff className="w-3.5 h-3.5 shrink-0" />
              <span>End session</span>
            </button>
          </div>

          {/* Bottom-left single-line muted Data Scope */}
          <p className="console-data-scope hidden sm:block text-[10.5px] leading-tight text-slate-500 text-left tabular-nums whitespace-nowrap truncate">
            20 SKUs · 3 hubs · 8 SOPs · 15 tickets
          </p>
        </footer>
      </aside>

      {/* RIGHT PANEL (col 6-12): Conversation Glass Panel */}
      <section className="lg:col-span-7 glass-card flex-1 min-h-[340px] lg:h-[calc(100dvh-4rem-48px)] lg:min-h-[480px] flex flex-col overflow-hidden shadow-[0_24px_64px_-24px_rgba(0,0,0,0.75),inset_0_1px_0_rgba(255,255,255,0.09)]">
        {/* Chat Header matching left header exactly (56px desktop, 48px <760px, same padding & divider) */}
        <header className="console-header shrink-0 h-11 lg:h-14 px-4 sm:px-5 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span
              aria-hidden="true"
              className={`w-2 h-2 rounded-full shrink-0 ${
                voiceState === 'listening'
                  ? 'bg-[#34D399] animate-pulse shadow-[0_0_8px_rgba(52,211,153,0.75)]'
                  : voiceState === 'speaking'
                    ? 'bg-[#22D3EE] shadow-[0_0_8px_rgba(34,211,238,0.75)]'
                    : voiceState === 'thinking' || voiceState === 'connecting'
                      ? 'bg-[#7C5CFF] animate-pulse shadow-[0_0_8px_rgba(124,92,255,0.75)]'
                      : isSessionConnected
                        ? 'bg-[#34D399] shadow-[0_0_8px_rgba(52,211,153,0.65)]'
                        : 'bg-slate-500'
              }`}
            />
            <h2 className="text-sm font-semibold tracking-tight text-slate-100 truncate">
              Conversation
            </h2>

            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-medium whitespace-nowrap shrink-0 ${
                selectedHub
                  ? 'bg-[#22D3EE]/12 text-[#22D3EE]'
                  : 'bg-white/[0.05] text-slate-400'
              }`}
            >
              {selectedHub || 'All hubs unset'}
            </span>

            <span className="hidden sm:inline font-mono text-[11px] text-slate-400 tabular-nums whitespace-nowrap shrink-0">
              {avgLatencyMs !== null ? `avg ${avgLatencyMs} ms` : 'avg —'}
            </span>
          </div>

          <button
            type="button"
            disabled={turns.length === 0 && !pendingAction}
            onClick={handleClearTranscript}
            aria-label="Clear conversation"
            title="Clear conversation"
            className="w-9 h-9 rounded-[12px] text-slate-400 hover:text-slate-100 hover:bg-white/[0.06] disabled:opacity-35 disabled:hover:bg-transparent disabled:cursor-default flex items-center justify-center transition-colors duration-150 ease-out cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </header>

        {/* Connection / Mic Error Banners */}
        {(statusNotice || error) && (
          <div className="shrink-0 px-4 sm:px-5 pt-3 space-y-2">
            {statusNotice && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className="rounded-[12px] bg-[#FBBF24]/10 border border-[#FBBF24]/30 px-3.5 py-2.5 flex items-center gap-2.5 text-xs text-[#FDE68A]"
              >
                <RefreshCw className="w-4 h-4 text-[#FBBF24] animate-spin shrink-0" />
                <div className="flex-1">{statusNotice}</div>
              </motion.div>
            )}

            {error && (
              <motion.div
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                className="rounded-[12px] bg-[#F87171]/10 border border-[#F87171]/30 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-[#FCA5A5]"
              >
                <AlertTriangle className="w-4 h-4 text-[#F87171] shrink-0 mt-0.5" />
                <div className="flex-1">{error}</div>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  aria-label="Dismiss error"
                  className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/[0.08] transition-colors shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </motion.div>
            )}
          </div>
        )}

        {/* Scrollable Message List (thin 4px hover scrollbar) + Floating "↓ New messages" Pill */}
        <div className="relative flex-1 min-h-0 flex flex-col">
          <div
            ref={messageListRef}
            onScroll={handleTranscriptScroll}
            className="chat-scrollbar flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4"
          >
            {turns.length === 0 && !pendingAction ? (
              <div className="min-h-full flex flex-col justify-center w-full max-w-[480px] mx-auto text-left space-y-5 py-4">
                <div className="space-y-2">
                  {/* Small Orb Icon */}
                  <div
                    aria-hidden="true"
                    className="w-10 h-10 rounded-full flex items-center justify-center relative"
                    style={{
                      background:
                        'radial-gradient(circle at 30% 28%, rgba(255,255,255,0.36) 0%, rgba(124,92,255,0.85) 42%, rgba(34,211,238,0.7) 80%, rgba(10,12,22,0.95) 100%)',
                      boxShadow:
                        '0 8px 24px -6px rgba(124,92,255,0.55), inset 0 1px 4px rgba(255,255,255,0.45)',
                    }}
                  >
                    <span className="w-3.5 h-3.5 rounded-full bg-[#07080C]/45 border border-white/25" />
                  </div>
                  <h3 className="text-base font-semibold tracking-tight text-slate-100">
                    Ask anything about your hubs
                  </h3>
                  <p className="text-xs text-slate-400">
                    Speak or type in Tamil, Hindi, English, Tanglish, or Hinglish.
                  </p>
                </div>

                {/* Left-Aligned Suggestion List (max-w 480px); below 760px height shows 2 suggestions */}
                <div className="w-full space-y-2 text-left">
                  {SAMPLE_PROMPTS.map((item, idx) => (
                    <button
                      key={idx}
                      type="button"
                      disabled={isSendingText}
                      onClick={() => sendTextCommand(item.text, true)}
                      className={`group w-full min-h-[48px] rounded-[12px] bg-white/[0.03] border border-white/[0.08] hover:-translate-y-0.5 hover:bg-white/[0.06] hover:border-white/[0.16] px-3.5 py-2.5 transition-all duration-150 ease-out disabled:opacity-50 cursor-pointer flex items-center justify-between gap-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                        idx >= 2 ? 'console-suggestion-extra' : ''
                      }`}
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        <span className="mt-0.5 px-2 py-0.5 rounded-full bg-white/[0.06] text-[10px] font-medium text-[#22D3EE] shrink-0">
                          {item.lang}
                        </span>
                        <span className="text-xs text-slate-200 leading-relaxed">{item.text}</span>
                      </div>
                      <ArrowRight
                        aria-hidden="true"
                        className="w-4 h-4 text-[#22D3EE] shrink-0 opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-all duration-150 ease-out"
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex flex-col">
                {turns.map((turn, idx) => {
                  const isUser = turn.role === 'user';
                  const prevTurn = idx > 0 ? turns[idx - 1] : undefined;
                  const isGroupedWithPrev = Boolean(prevTurn && prevTurn.role === turn.role);

                  return (
                    <motion.div
                      key={turn.id}
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                      className={`flex items-end gap-2.5 ${
                        isUser ? 'justify-end' : 'justify-start'
                      } ${idx === 0 ? '' : isGroupedWithPrev ? 'mt-1' : 'mt-3'}`}
                    >
                      {!isUser &&
                        (isGroupedWithPrev ? (
                          <div aria-hidden="true" className="w-6 shrink-0" />
                        ) : (
                          <div
                            aria-hidden="true"
                            className="w-6 h-6 rounded-full shrink-0 mb-0.5"
                            style={{
                              background:
                                'radial-gradient(circle at 30% 28%, rgba(255,255,255,0.4) 0%, rgba(124,92,255,0.9) 42%, rgba(34,211,238,0.75) 82%, rgba(10,12,22,0.95) 100%)',
                              boxShadow: '0 4px 12px -2px rgba(124,92,255,0.55)',
                            }}
                          />
                        ))}

                      <div
                        className={`max-w-[88%] sm:max-w-[75%] flex flex-col ${
                          isUser ? 'items-end' : 'items-start'
                        }`}
                      >
                        <div
                          className={`w-full px-3.5 py-2.5 border ${
                            isUser
                              ? `bg-gradient-to-br from-[#7C5CFF]/24 to-[#22D3EE]/16 border-[#7C5CFF]/30 text-slate-50 rounded-[16px] ${
                                  isGroupedWithPrev ? 'rounded-tr-[6px] rounded-br-[6px]' : 'rounded-br-[4px]'
                                }`
                              : `bg-white/[0.04] border-white/[0.08] text-slate-100 rounded-[16px] ${
                                  isGroupedWithPrev ? 'rounded-tl-[6px] rounded-bl-[6px]' : 'rounded-bl-[4px]'
                                }`
                          }`}
                        >
                          <p className="text-[14px] leading-relaxed whitespace-pre-wrap break-words">
                            {turn.text || (turn.isStreaming ? '...' : '')}
                          </p>

                          {!isUser && turn.hubChoices && turn.hubChoices.length > 0 && (
                            <div className="mt-2.5 pt-2 border-t border-white/[0.08] flex flex-wrap gap-1.5">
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
                                  className="min-h-[32px] px-3 py-1 rounded-[12px] bg-white/[0.05] border border-white/[0.14] hover:border-[#22D3EE]/60 hover:bg-[#22D3EE]/12 text-xs font-medium text-slate-100 transition-all duration-150 ease-out disabled:opacity-45 disabled:cursor-default cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
                                >
                                  {hub}
                                </button>
                              ))}
                            </div>
                          )}

                          {!isUser && turn.sources && turn.sources.length > 0 && (
                            <SourceChipList sources={turn.sources} />
                          )}

                          {!isUser && (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-400 tabular-nums">
                              <span>{turn.timestamp}</span>
                              {turn.latencyMs !== undefined && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span
                                    className={
                                      turn.latencyMs > 5000
                                        ? 'text-[#F87171]'
                                        : turn.latencyMs > 2000
                                          ? 'text-[#FBBF24]'
                                          : 'text-[#34D399]'
                                    }
                                  >
                                    {turn.latencyMs} ms
                                  </span>
                                </>
                              )}
                              {turn.hubUsed && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span className="text-[#22D3EE]">Hub: {turn.hubUsed}</span>
                                </>
                              )}
                            </div>
                          )}
                        </div>

                        {isUser && (
                          <div className="mt-1 px-1 flex flex-wrap items-center justify-end gap-2 font-mono text-[11px] text-slate-400 tabular-nums">
                            {turn.normalizedLabel && <span>{turn.normalizedLabel}</span>}
                            {(!isGroupedWithPrev || turn.normalizedLabel) && (
                              <span>{turn.timestamp}</span>
                            )}
                          </div>
                        )}
                      </div>
                    </motion.div>
                  );
                })}

                {/* Inline Action Confirmation Card inside chat */}
                {pendingAction && (
                  <div className="mt-3 max-w-[92%] sm:max-w-[75%]">
                    <ConfirmationCard
                      action={pendingAction}
                      isSubmitting={isConfirmingAction}
                      onConfirm={(id) => handleActionDecision(id, 'confirm')}
                      onCancel={(id) => handleActionDecision(id, 'cancel')}
                    />
                  </div>
                )}
              </div>
            )}
          </div>

          <AnimatePresence>
            {hasNewMessages && (
              <motion.button
                type="button"
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 8 }}
                transition={{ duration: 0.16, ease: 'easeOut' }}
                onClick={() => scrollToBottom('smooth')}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 min-h-[34px] px-3.5 py-1.5 rounded-full accent-gradient-bg text-[#07080C] text-xs font-semibold inline-flex items-center gap-1.5 shadow-[0_8px_24px_-4px_rgba(34,211,238,0.5)] hover:brightness-110 transition-all whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE]"
              >
                <ArrowDown className="w-3.5 h-3.5" />
                <span>New messages</span>
              </motion.button>
            )}
          </AnimatePresence>
        </div>

        {/* Sticky Bottom Pill Composer (52px tall, text input + send only) */}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void sendTextCommand(textInput);
          }}
          className="sticky bottom-0 shrink-0 px-4 sm:px-5 pb-3.5 pt-2"
        >
          <div className="h-[52px] rounded-full bg-[#07080C]/75 border border-white/[0.1] focus-within:border-[#22D3EE]/60 pl-4 pr-2 flex items-center gap-2 transition-colors duration-150 ease-out">
            <input
              ref={composerInputRef}
              type="text"
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Message Chatter in Tamil, Hindi, English, Tanglish, or Hinglish..."
              className="min-w-0 flex-1 bg-transparent text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />

            <button
              type="submit"
              disabled={isSendingText || !textInput.trim()}
              aria-label="Send message"
              className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 transition-all duration-150 ease-out cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#22D3EE] ${
                textInput.trim() && !isSendingText
                  ? 'accent-gradient-bg text-[#07080C] shadow-[0_4px_14px_-2px_rgba(34,211,238,0.45)] hover:brightness-110'
                  : 'bg-white/[0.06] text-slate-500 disabled:cursor-default'
              }`}
            >
              {isSendingText ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Send className="w-4 h-4" />
              )}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
