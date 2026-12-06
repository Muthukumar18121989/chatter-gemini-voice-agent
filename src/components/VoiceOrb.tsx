import type { RefObject } from 'react';
import { Loader2, Mic, Volume2, Waves } from 'lucide-react';
import { motion } from 'motion/react';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';

interface VoiceOrbProps {
  voiceState: VoiceState;
  micLevel: number;
  isSessionConnected?: boolean;
  onPressStart: () => void;
  onPressEnd: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

const STATE_COPY: Record<VoiceState, { label: string; sub: string }> = {
  idle: {
    label: 'Hold Orb or Space',
    sub: 'Hold to speak · Release to send',
  },
  connecting: {
    label: 'Connecting...',
    sub: 'Opening Gemini Live native audio stream',
  },
  listening: {
    label: 'Listening',
    sub: 'Release orb or Space to send',
  },
  thinking: {
    label: 'Thinking',
    sub: 'Querying Forecasts, SOPs & ITSM Tickets',
  },
  speaking: {
    label: 'Speaking',
    sub: 'Hold orb or Space to interrupt',
  },
};

const WAVEFORM_WEIGHTS = [
  0.28, 0.42, 0.56, 0.72, 0.88, 0.96, 1.0, 0.92, 0.85,
  0.92, 1.0, 0.96, 0.88, 0.72, 0.56, 0.42, 0.28,
];

export function VoiceOrb({
  voiceState,
  micLevel,
  isSessionConnected = false,
  onPressStart,
  onPressEnd,
  buttonRef,
}: VoiceOrbProps) {
  const meta =
    voiceState === 'idle' && isSessionConnected
      ? { label: 'Hold to Talk', sub: 'Hold orb or Space to speak · Release to send' }
      : STATE_COPY[voiceState];
  const clampedLevel = Math.min(1, Math.max(0, micLevel));

  const orbScale =
    voiceState === 'listening'
      ? 1 + clampedLevel * 0.14
      : voiceState === 'speaking'
        ? 1.03
        : 1;

  const haloScale =
    voiceState === 'listening'
      ? 1.08 + clampedLevel * 0.34
      : voiceState === 'speaking'
        ? 1.2
        : voiceState === 'thinking'
          ? 1.16
          : 1;

  const haloOpacity =
    voiceState === 'idle'
      ? 0.34
      : voiceState === 'listening'
        ? 0.48 + clampedLevel * 0.46
        : 0.68;

  return (
    <div className="flex flex-col items-center text-center select-none">
      {/* Interactive 3D Luminous Orb Stage */}
      <div className="relative flex items-center justify-center w-52 h-52 sm:w-56 sm:h-56">
        {/* Outer atmospheric halo */}
        <motion.div
          aria-hidden="true"
          animate={{ scale: haloScale, opacity: haloOpacity }}
          transition={{ duration: 0.14, ease: 'easeOut' }}
          className="absolute inset-4 rounded-full pointer-events-none"
          style={{
            background:
              'radial-gradient(circle, rgba(124,92,255,0.45) 0%, rgba(34,211,238,0.28) 46%, transparent 72%)',
            filter: 'blur(22px)',
          }}
        />

        {/* Idle gentle breath halo */}
        {voiceState === 'idle' && (
          <div
            aria-hidden="true"
            className="absolute inset-7 rounded-full animate-orb-breathe pointer-events-none"
            style={{
              background:
                'radial-gradient(circle, rgba(124,92,255,0.22) 0%, rgba(34,211,238,0.14) 55%, transparent 75%)',
              filter: 'blur(12px)',
            }}
          />
        )}

        {/* Speaking outward ripple rings */}
        {voiceState === 'speaking' && (
          <>
            <motion.span
              aria-hidden="true"
              initial={{ scale: 0.92, opacity: 0.65 }}
              animate={{ scale: 1.52, opacity: 0 }}
              transition={{ duration: 1.5, repeat: Infinity, ease: 'easeOut' }}
              className="absolute w-36 h-36 rounded-full border border-[#22D3EE]/55 pointer-events-none"
            />
            <motion.span
              aria-hidden="true"
              initial={{ scale: 0.92, opacity: 0.55 }}
              animate={{ scale: 1.52, opacity: 0 }}
              transition={{
                duration: 1.5,
                repeat: Infinity,
                delay: 0.75,
                ease: 'easeOut',
              }}
              className="absolute w-36 h-36 rounded-full border border-[#7C5CFF]/60 pointer-events-none"
            />
          </>
        )}

        {/* Listening dynamic perimeter ring */}
        {voiceState === 'listening' && (
          <motion.span
            aria-hidden="true"
            animate={{ scale: 1 + clampedLevel * 0.24, opacity: 0.35 + clampedLevel * 0.55 }}
            transition={{ duration: 0.1, ease: 'easeOut' }}
            className="absolute w-40 h-40 rounded-full border border-cyan-300/40 pointer-events-none"
          />
        )}

        {/* 3D Glass / Plasma Sphere Button (Push-to-Talk) */}
        <motion.button
          ref={buttonRef}
          type="button"
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            e.preventDefault();
            onPressStart();
          }}
          onPointerUp={() => onPressEnd()}
          onPointerCancel={() => onPressEnd()}
          onContextMenu={(e) => e.preventDefault()}
          animate={{ scale: orbScale }}
          whileTap={{ scale: 0.95 }}
          transition={{ duration: 0.14, ease: [0.16, 1, 0.3, 1] }}
          aria-label="Hold to speak, release to send"
          className="relative z-10 w-32 h-32 sm:w-36 sm:h-36 rounded-full flex items-center justify-center overflow-hidden cursor-pointer touch-none select-none focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#22D3EE]/60"
          style={{
            background:
              'radial-gradient(circle at 30% 26%, rgba(255,255,255,0.34) 0%, rgba(124,92,255,0.88) 38%, rgba(34,211,238,0.72) 74%, rgba(10,12,22,0.96) 100%)',
            boxShadow:
              'inset 0 2px 10px rgba(255,255,255,0.5), inset 0 -16px 32px rgba(7,8,12,0.72), 0 18px 46px -10px rgba(124,92,255,0.55), 0 8px 28px -8px rgba(34,211,238,0.4)',
          }}
        >
          {/* Rotating conic shimmer */}
          <span
            aria-hidden="true"
            className={`absolute inset-[-25%] rounded-full opacity-75 mix-blend-screen pointer-events-none ${
              voiceState === 'thinking' || voiceState === 'connecting'
                ? 'animate-orb-spin-fast'
                : 'animate-orb-spin-slow'
            }`}
            style={{
              background:
                'conic-gradient(from 40deg, rgba(124,92,255,0.9), rgba(34,211,238,0.9), rgba(255,255,255,0.28), rgba(124,92,255,0.2), rgba(124,92,255,0.9))',
              filter: 'blur(10px)',
            }}
          />

          {/* Top-left spherical specular lens */}
          <span
            aria-hidden="true"
            className="absolute top-2.5 left-5 w-14 h-7 rounded-full pointer-events-none"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(255,255,255,0.55) 0%, transparent 75%)',
              transform: 'rotate(-24deg)',
            }}
          />

          {/* Inner frosted acoustic core */}
          <span className="relative z-10 w-14 h-14 rounded-full bg-[#07080C]/45 backdrop-blur-md border border-white/25 flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]">
            {voiceState === 'connecting' ? (
              <Loader2 className="w-7 h-7 text-white animate-spin" />
            ) : voiceState === 'speaking' ? (
              <Volume2 className="w-7 h-7 text-white" />
            ) : voiceState === 'thinking' ? (
              <Waves className="w-7 h-7 text-white animate-pulse" />
            ) : (
              <Mic className="w-7 h-7 text-white" />
            )}
          </span>
        </motion.button>
      </div>

      {/* State Label + One-Line Sublabel */}
      <div className="space-y-1.5">
        <div className="inline-flex items-center gap-2 text-xl font-semibold tracking-[-0.025em] text-slate-50">
          {voiceState !== 'idle' && (
            <span
              className={`w-2 h-2 rounded-full ${
                voiceState === 'listening'
                  ? 'bg-[#34D399] animate-pulse'
                  : voiceState === 'speaking'
                    ? 'bg-[#22D3EE]'
                    : 'bg-[#7C5CFF]'
              }`}
            />
          )}
          <span>{meta.label}</span>
        </div>
        <p className="text-sm text-slate-300/85 max-w-md">{meta.sub}</p>
      </div>

      {/* Live Waveform Bar while Listening */}
      {voiceState === 'listening' && (
        <div
          aria-label="Live microphone waveform"
          className="mt-4 h-8 px-4 rounded-full bg-white/[0.03] border border-white/[0.08] flex items-center justify-center gap-1.5"
        >
          {WAVEFORM_WEIGHTS.map((w, i) => {
            const energy = 0.2 + clampedLevel * 0.8 * w;
            const barScale = Math.min(1, Math.max(0.18, energy));
            return (
              <span
                key={i}
                className="w-1 h-5 rounded-full accent-gradient-bg origin-center transition-transform duration-75"
                style={{ transform: `scaleY(${barScale})` }}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
