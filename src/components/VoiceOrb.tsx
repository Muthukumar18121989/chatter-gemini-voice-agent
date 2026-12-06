import { useState, type RefObject } from 'react';
import { motion } from 'motion/react';
import { VoicePoweredOrb } from './VoicePoweredOrb';

export type VoiceState = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking';

interface VoiceOrbProps {
  voiceState: VoiceState;
  level: number;
  isSessionConnected?: boolean;
  compactMetaLine?: string;
  onPressStart: () => void;
  onPressEnd: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
}

export const VOICE_STATE_LABELS: Record<VoiceState, string> = {
  idle: 'Standby',
  connecting: 'Connecting',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
};

// Hue per state: Standby 0, Listening 0, Thinking 40, Speaking -30
const STATE_HUE: Record<VoiceState, number> = {
  idle: 0,
  listening: 0,
  thinking: 40,
  connecting: 40,
  speaking: -30,
};

// 24 symmetric waveform weights for the live acoustic bar
const WAVEFORM_WEIGHTS = [
  0.22, 0.3, 0.4, 0.52, 0.64, 0.76, 0.86, 0.94, 0.98, 1.0, 0.94, 0.88,
  0.88, 0.94, 1.0, 0.98, 0.94, 0.86, 0.76, 0.64, 0.52, 0.4, 0.3, 0.22,
];

export function VoiceOrb({
  voiceState,
  level,
  isSessionConnected = false,
  compactMetaLine,
  onPressStart,
  onPressEnd,
  buttonRef,
}: VoiceOrbProps) {
  const [webglFailed, setWebglFailed] = useState(false);

  const stateTitle =
    voiceState === 'idle' && isSessionConnected ? 'Ready' : VOICE_STATE_LABELS[voiceState];
  const clampedLevel = Math.min(1, Math.max(0, level));
  const hue = STATE_HUE[voiceState];

  const orbScale =
    voiceState === 'listening'
      ? 1 + clampedLevel * 0.06
      : voiceState === 'speaking'
        ? 1 + clampedLevel * 0.04
        : 1;

  const fallbackGlowShadow =
    voiceState === 'listening'
      ? `inset 0 2px 12px rgba(255,255,255,0.5), inset 0 -16px 32px rgba(7,8,12,0.72), 0 0 ${Math.round(28 + clampedLevel * 28)}px rgba(52,211,153,${(0.38 + clampedLevel * 0.35).toFixed(2)}), 0 12px 32px -6px rgba(34,211,238,0.45)`
      : voiceState === 'speaking'
        ? 'inset 0 2px 12px rgba(255,255,255,0.52), inset 0 -16px 32px rgba(7,8,12,0.72), 0 0 38px rgba(34,211,238,0.5), 0 16px 40px -8px rgba(124,92,255,0.55)'
        : voiceState === 'thinking' || voiceState === 'connecting'
          ? 'inset 0 2px 12px rgba(255,255,255,0.48), inset 0 -16px 32px rgba(7,8,12,0.72), 0 0 34px rgba(124,92,255,0.52)'
          : 'inset 0 2px 12px rgba(255,255,255,0.46), inset 0 -16px 32px rgba(7,8,12,0.72), 0 16px 42px -12px rgba(124,92,255,0.5), 0 8px 26px -8px rgba(34,211,238,0.34)';

  return (
    <div className="flex flex-row lg:flex-col items-center justify-center gap-3.5 lg:gap-3 text-left lg:text-center select-none w-full">
      {/* Square clamp(120px, 24vh, 220px) transparent push-to-talk orb button, no icon on top */}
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
        whileTap={{ scale: 0.96 }}
        transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
        aria-label="Hold to talk"
        className={`console-orb-box relative shrink-0 cursor-pointer touch-none select-none bg-transparent border-0 p-0 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#22D3EE]/60 ${
          webglFailed ? 'rounded-full overflow-hidden' : 'rounded-full'
        }`}
      >
        {!webglFailed ? (
          <VoicePoweredOrb
            hue={hue}
            level={clampedLevel}
            enableVoiceControl
            onWebGLError={() => setWebglFailed(true)}
          />
        ) : (
          /* Fallback CSS orb if WebGL initialization fails */
          <span
            aria-hidden="true"
            className="block w-full h-full rounded-full relative overflow-hidden"
            style={{
              background:
                'radial-gradient(circle at 30% 26%, rgba(255,255,255,0.34) 0%, rgba(124,92,255,0.88) 38%, rgba(34,211,238,0.72) 74%, rgba(10,12,22,0.96) 100%)',
              boxShadow: fallbackGlowShadow,
              filter: `hue-rotate(${hue}deg)`,
              transition: 'filter 300ms ease-out',
            }}
          >
            <span
              className={`absolute inset-[-25%] rounded-full opacity-75 mix-blend-screen pointer-events-none ${
                voiceState === 'thinking' || voiceState === 'connecting'
                  ? 'animate-orb-spin-fast'
                  : 'animate-orb-spin-slow'
              }`}
              style={{
                background:
                  'conic-gradient(from 40deg, rgba(124,92,255,0.9), rgba(34,211,238,0.9), rgba(255,255,255,0.28), rgba(124,92,255,0.2), rgba(124,92,255,0.9))',
                filter: 'blur(12px)',
              }}
            />
            <span
              className="absolute top-[8%] left-[14%] w-[42%] h-[22%] rounded-full pointer-events-none"
              style={{
                background:
                  'radial-gradient(ellipse at center, rgba(255,255,255,0.55) 0%, transparent 75%)',
                transform: 'rotate(-24deg)',
              }}
            />
          </span>
        )}
      </motion.button>

      {/* Waveform + State + Hint + Compact Meta wrapper (strict flex-col with 12px gap on desktop) */}
      <div className="flex flex-col-reverse lg:flex-col items-start lg:items-center gap-1.5 lg:gap-3 min-w-0 flex-1 lg:flex-initial max-w-full">
        {/* 24-Bar Live Waveform (hidden <620px height) */}
        <div
          aria-label="Live audio waveform"
          className="console-waveform-wrap flex items-center justify-start lg:justify-center gap-[2px] lg:gap-1"
        >
          {WAVEFORM_WEIGHTS.map((w, i) => {
            const isSpeaking = voiceState === 'speaking';
            const isListening = voiceState === 'listening';
            const isThinking = voiceState === 'thinking' || voiceState === 'connecting';

            const activeScale = Math.min(1, Math.max(0.18, 0.22 + clampedLevel * 0.78 * w));
            const thinkScale = Math.min(1, 0.18 + clampedLevel * 0.65 * w);

            return (
              <span
                key={i}
                className={`console-waveform-bar w-[2px] lg:w-[3px] h-3.5 rounded-full origin-center transition-transform duration-75 ${
                  isSpeaking || isListening
                    ? 'accent-gradient-bg'
                    : isThinking
                      ? 'bg-[#7C5CFF]/70'
                      : 'bg-white/20'
                }`}
                style={{
                  transform:
                    isListening || isSpeaking
                      ? `scaleY(${activeScale})`
                      : isThinking
                        ? `scaleY(${thinkScale})`
                        : 'scaleY(0.14)',
                }}
              />
            );
          })}
        </div>

        {/* State Title + "Hold Space or press the orb" Hint + Compact Mono Line (<760px height) */}
        <div className="flex flex-col items-start lg:items-center gap-1 min-w-0 max-w-full">
          <div className="flex flex-row lg:flex-col items-center justify-start lg:justify-center gap-1.5 lg:gap-1 flex-wrap">
            <div className="console-state-title text-sm leading-tight font-semibold tracking-[-0.02em] text-slate-50">
              {stateTitle}
            </div>
            <p className="console-state-hint text-[11px] text-slate-400 flex items-center justify-start lg:justify-center gap-1.5 flex-wrap">
              <span className="hidden lg:inline">Hold</span>
              <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded-[6px] bg-white/[0.06] border border-white/[0.14] font-mono text-[10px] text-slate-200 leading-none shadow-[inset_0_-1px_0_rgba(255,255,255,0.12)]">
                Space
              </kbd>
              <span className="hidden lg:inline">or press the orb</span>
              <span className="lg:hidden">· Hold orb to speak</span>
            </p>
          </div>

          {compactMetaLine && (
            <p className="console-compact-meta font-mono text-[11px] text-slate-400 tabular-nums truncate max-w-full">
              {compactMetaLine}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
