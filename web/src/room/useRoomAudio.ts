import { useEffect, useRef, useState } from 'react';
import type { AlarmLevel } from '../data/model.ts';

/** Synthesized ambience only. Audio always starts off and requires a button click. */
export function useRoomAudio(level: AlarmLevel) {
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState('');
  const audio = useRef<{ context: AudioContext; alarm: GainNode } | null>(null);
  useEffect(() => {
    if (audio.current) audio.current.alarm.gain.setTargetAtTime(level === 'critical' ? 0.025 : 0, audio.current.context.currentTime, 0.15);
  }, [level, enabled]);
  useEffect(() => () => { void audio.current?.context.close(); }, []);
  async function stop() {
    const active = audio.current;
    audio.current = null;
    setEnabled(false);
    if (active && active.context.state !== 'closed') await active.context.close();
  }
  async function toggle() {
    if (audio.current) { await stop(); return; }
    try {
      const context = new AudioContext();
      await context.resume();
      const humGain = context.createGain(); humGain.gain.value = 0.018; humGain.connect(context.destination);
      for (const frequency of [49, 50.4, 99]) { const oscillator = context.createOscillator(); oscillator.type = 'sine'; oscillator.frequency.value = frequency; oscillator.connect(humGain); oscillator.start(); }
      const alarm = context.createGain(); alarm.gain.value = 0; alarm.connect(context.destination);
      const oscillator = context.createOscillator(); oscillator.type = 'sine'; oscillator.frequency.value = 520; oscillator.connect(alarm); oscillator.start();
      const modulation = context.createOscillator(); modulation.frequency.value = 0.8; const depth = context.createGain(); depth.gain.value = 90; modulation.connect(depth); depth.connect(oscillator.frequency); modulation.start();
      audio.current = { context, alarm }; setEnabled(true); setError('');
    } catch { setError('Audio is unavailable. Visual alarms remain active.'); }
  }
  return { enabled, toggle, stop, error, clearError: () => setError('') };
}
