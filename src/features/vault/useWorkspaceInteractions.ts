import { useEffect, useRef } from "react";
import { touchPinRefreshGrant } from "../../crypto/deviceUnlock";

const ACTIVITY_EVENTS = ["pointermove", "pointerdown", "keydown", "input", "touchstart", "scroll"] as const;

export function useWorkspaceAutoLock(options: {
  minutes: number | undefined;
  userId: string;
  endpointId: string;
  onLock: () => void;
}) {
  const lockFunction = useRef(options.onLock);
  lockFunction.current = options.onLock;

  useEffect(() => {
    if (!options.minutes) return;
    const timeoutMs = options.minutes * 60 * 1000;
    let timer = 0;
    let lastArm = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => lockFunction.current(), timeoutMs);
    };
    const activity = () => {
      const now = Date.now();
      if (now - lastArm < 1000) return;
      lastArm = now;
      touchPinRefreshGrant(options.userId, options.endpointId);
      arm();
    };
    for (const eventName of ACTIVITY_EVENTS) window.addEventListener(eventName, activity, { passive: true });
    arm();
    return () => {
      window.clearTimeout(timer);
      for (const eventName of ACTIVITY_EVENTS) window.removeEventListener(eventName, activity);
    };
  }, [options.endpointId, options.minutes, options.userId]);
}
