import { useEffect, useLayoutEffect, useRef } from "react";
import { setMasterGain } from "./soundEngine.ts";
import { soundPreferences } from "./soundPreferences.ts";
import { INTERACTIVE_SELECTOR, pickInteractionSound, playInteractionSound, setSoundScope, unlockSoundFromGesture } from "./soundService";

/** 交互只选择语义，方案/音量/结果音策略统一交给 soundService。 */
export function GlobalInteractionSounds({ scope }: { scope: string | null }) {
  const epoch = useRef(0);
  useLayoutEffect(() => {
    setSoundScope(scope ? {key:scope,epoch:++epoch.current} : null);
    return () => setSoundScope(null);
  }, [scope]);

  useEffect(() => {
    const syncVolume = () => setMasterGain(soundPreferences.getSnapshot().volume);
    const unsubscribe = soundPreferences.subscribe(syncVolume);
    syncVolume();
    const onGesture = (event: Event) => { if (event.isTrusted) unlockSoundFromGesture(); };
    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const element = event.target.closest(INTERACTIVE_SELECTOR);
      if (!element || element.closest("[data-sound-silent], [inert], [aria-disabled='true'], [aria-busy='true']") || element.matches(":disabled")) return;
      // Radix renders these options outside the muted settings panel.
      const list = element.closest('[role="listbox"]');
      if (list && document.querySelector('.df-sound-pack')?.getAttribute('aria-controls') === list.id) return;
      void playInteractionSound(pickInteractionSound(element));
    };
    document.addEventListener("pointerdown", onGesture, true);
    document.addEventListener("keydown", onGesture, true);
    document.addEventListener("click", onClick, true);
    return () => {
      unsubscribe();
      document.removeEventListener("pointerdown", onGesture, true);
      document.removeEventListener("keydown", onGesture, true);
      document.removeEventListener("click", onClick, true);
    };
  }, []);
  return null;
}
