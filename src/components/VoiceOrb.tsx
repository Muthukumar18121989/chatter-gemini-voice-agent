import type { RefObject } from 'react';
import { AudioLines, Loader2 } from 'lucide-react';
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

export const VOICE_STATE_LABELS: Record<VoiceState, string> = {
  idle: 'Standby',
  connecting: 'Connecting',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Speaking',
};

// 24 symmetric waveform weights for the live acoustic bar
const WAVEFORM_WEIGHTS = [
  0.22, 0.3, 0.4, 0.52, 0.64, 0.76, 0.86, 0.94, 0.98, 1.0, 0.94, 0.88,
  0.88, 0.94, 1.0, 0.98, 0.94, 0.86, 0.76, 0.64, 0.52, 0.4, 0.3, 0.22,
];

export function VoiceOrb({
  voiceState,
  micLevel,
  isSessionConnected = false,
  onPressStart,
  onPressEnd,
  buttonRef,
}: VoiceOrbProps) {
  const stateTitle =
    voiceState === 'idle' && isSessionConnected ? 'Ready' : VOICE_STATE_LABELS[voiceState];
  const clampedLevel = Math.min(1, Math.max(0, micLevel));
  const showStandbyGlyph = voiceState === 'idle';
  const showConnectingSpinner = voiceState === 'connecting';

  const orbScale =
    voiceState === 'listening'
      ? 1 + clampedLevel * 0.12
      : voiceState === 'speaking'
        ? 1.03
        : 1;

  const haloScale =
    voiceState === 'listening'
      ? 1.08 + clampedLevel * 0.28
      : voiceState === 'speaking'
        ? 1.18
        : voiceState === 'thinking'
          ? 1.14
          : 1;

  const haloOpacity =
    voiceState === 'idle'
      ? 0.32
      : voiceState === 'listening'
        ? 0.48 + clampedLevel * 0.44
        : 0.66;

  return (
    <div className="flex flex-row lg:flex-col items-center justify-center gap-3.5 lg:gap-0 text-left lg:text-center select-none w-full">
      {/* Interactive 3D Luminous Orb (168px on desktop) — sole push-to-talk control */}
      <div className="relative shrink-0 flex items-center justify-center w-14 h-14 lg:w-[168px] lg:h-[168px]">
        {/* Soft atmospheric halo */}
        <motion.div
          aria-hidden="true"
          animate={{ scale: haloScale, opacity: haloOpacity }}
          transition={{ duration: 0.16, ease: 'easeOut' }}
          className="absolute -inset-2 rounded-full pointer-events-none"
          style={{
            background:
              'radial-gradient(circle, rgba(124,92,255,0.44) 0%, rgba(34,211,238,0.24) 48%, transparent 72%)',
            filter: 'blur(24px)',
          }}
        />

        {/* Idle gentle breath halo */}
        {voiceState === 'idle' && (
          <div
            aria-hidden="true"
            className="absolute inset-0 rounded-full animate-orb-breathe pointer-events-none"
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
              initial={{ scale: 0.94, opacity: 0.65 }}
              animate={{ scale: 1.38, opacity: 0 }}
              transition={{ duration: 1.5, repeat: Infinity, ease: 'easeOut' }}
              className="absolute inset-0 rounded-full border border-[#22D3EE]/55 pointer-events-none"
            />
            <motion.span
              aria-hidden="true"
              initial={{ scale: 0.94, opacity: 0.55 }}
              animate={{ scale: 1.38, opacity: 0 }}
              transition={{
                duration: 1.5,
                repeat: Infinity,
                delay: 0.75,
                ease: 'easeOut',
              }}
              className="absolute inset-0 rounded-full border border-[#7C5CFF]/60 pointer-events-none"
            />
          </>
        )}

        {/* Listening dynamic perimeter ring */}
        {voiceState === 'listening' && (
          <motion.span
            aria-hidden="true"
            animate={{ scale: 1.06 + clampedLevel * 0.14, opacity: 0.35 + clampedLevel * 0.55 }}
            transition={{ duration: 0.1, ease: 'easeOut' }}
            className="absolute inset-0 rounded-full border border-cyan-300/45 pointer-events-none"
          />
        )}

        {/* 3D Glass / Plasma Sphere Button (168px on desktop, Push-to-Talk) */}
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
          aria-label="Hold to speak, release to send"
          className="relative z-10 w-14 h-14 lg:w-[168px] lg:h-[168px] rounded-full flex items-center justify-center overflow-hidden cursor-pointer touch-none select-none focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#22D3EE]/60"
          style={{
            background:
              'radial-gradient(circle at 30% 26%, rgba(255,255,255,0.34) 0%, rgba(124,92,255,0.88) 38%, rgba(34,211,238,0.72) 74%, rgba(10,12,22,0.96) 100%)',
            boxShadow:
              'inset 0 2px 12px rgba(255,255,255,0.5), inset 0 -18px 36px rgba(7,8,12,0.72), 0 20px 54px -12px rgba(124,92,255,0.55), 0 10px 32px -8px rgba(34,211,238,0.42)',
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
              filter: 'blur(12px)',
            }}
          />

          {/* Top-left spherical specular lens */}
          <span
            aria-hidden="true"
            className="absolute top-1.5 left-2.5 lg:top-3 lg:left-5 w-7 h-3 lg:w-14 lg:h-7 rounded-full pointer-events-none"
            style={{
              background:
                'radial-gradient(ellipse at center, rgba(255,255,255,0.55) 0%, transparent 75%)',
              transform: 'rotate(-24deg)',
            }}
          />

          {/* Subtle glyph only in Standby (or spinner while connecting); hidden while listening/speaking/thinking */}
          {(showStandbyGlyph || showConnectingSpinner) && (
            <span className="relative z-10 w-6 h-6 lg:w-11 lg:h-11 rounded-full bg-[#07080C]/35 backdrop-blur-md border border-white/20 flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.2)] transition-opacity duration-150">
              {showConnectingSpinner ? (
                <Loader2 className="w-3.5 h-3.5 lg:w-5 lg:h-5 text-white/90 animate-spin" />
              ) : (
                <AudioLines className="w-3.5 h-3.5 lg:w-5 lg:h-5 text-white/80" />
              )}
            </span>
          )}
        </motion.button>
      </div>

      {/* Waveform + State + Hint wrapper (side-by-side with orb on mobile, stacked below orb on desktop) */}
      <div className="flex flex-col-reverse lg:flex-col items-start lg:items-center min-w-0">
        {/* 24-Bar Live Waveform (animates while listening/speaking, flat in standby) */}
        <div
          aria-label="Live audio waveform"
          className="mt-1.5 lg:mt-4 h-4 lg:h-5 flex items-center justify-start lg:justify-center gap-[2px] lg:gap-1"
        >
          {WAVEFORM_WEIGHTS.map((w, i) => {
            const isSpeaking = voiceState === 'speaking';
            const isListening = voiceState === 'listening';
            const isThinking = voiceState === 'thinking' || voiceState === 'connecting';

            const listenScale = Math.min(1, Math.max(0.18, 0.22 + clampedLevel * 0.78 * w));
            const thinkScale = Math.min(1, 0.22 + 0.18 * w);

            return (
              <span
                key={i}
                className={`w-[2px] lg:w-[3px] h-3.5 lg:h-5 rounded-full origin-center transition-transform duration-75 ${
                  isSpeaking
                    ? 'accent-gradient-bg animate-waveform-speak'
                    : isListening
                      ? 'accent-gradient-bg'
                      : isThinking
                        ? 'bg-[#7C5CFF]/65 animate-pulse'
                        : 'bg-white/20'
                }`}
                style={
                  isSpeaking
                    ? {
                        animationDelay: `${(i % 8) * 75}ms`,
                        animationDuration: `${560 + (i % 4) * 90}ms`,
                      }
                    : {
                        transform: isListening
                          ? `scaleY(${listenScale})`
                          : isThinking
                            ? `scaleY(${thinkScale})`
                            : 'scaleY(0.14)',
                      }
                }
              />
            );
          })}
        </div>

        {/* State Title + "Hold Space or press the orb" Hint with Keycap */}
        <div className="lg:mt-4 flex flex-row lg:flex-col items-center justify-start lg:justify-center gap-1.5 lg:gap-1">
          <div className="text-sm lg:text-[18px] leading-tight font-semibold tracking-[-0.02em] text-slate-50">
            {stateTitle}
          </div>
          <p className="text-[11px] lg:text-[13px] text-slate-400 flex items-center justify-center gap-1.5 flex-wrap">
            <span className="hidden lg:inline">Hold</span>
            <kbd className="hidden lg:inline-flex items-center px-1.5 py-0.5 rounded-[6px] bg-white/[0.06] border border-white/[0.14] font-mono text-[10px] text-slate-200 leading-none shadow-[inset_0_-1px_0_rgba(255,255,255,0.12)]">
              Space
            </kbd>
            <span className="hidden lg:inline">or press the orb</span>
            <span className="lg:hidden">· Hold orb to speak</span>
          </p>
        </div>
      </div>
    </div>
  );
}
