import { useEffect, useState } from 'react';

const KEYBOARD_OFFSET_THRESHOLD_PX = 40;

export function useVisualViewportOffset(): number {
  const [bottomOffset, setBottomOffset] = useState(0);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.visualViewport) {
      return;
    }

    const viewport = window.visualViewport;
    const updateOffset = (): void => {
      const visibleBottom = viewport.height + viewport.offsetTop;
      const rawOffset = Math.max(0, Math.round(window.innerHeight - visibleBottom));
      setBottomOffset(rawOffset > KEYBOARD_OFFSET_THRESHOLD_PX ? rawOffset : 0);
    };

    updateOffset();
    viewport.addEventListener('resize', updateOffset);
    viewport.addEventListener('scroll', updateOffset);
    return () => {
      viewport.removeEventListener('resize', updateOffset);
      viewport.removeEventListener('scroll', updateOffset);
    };
  }, []);

  return bottomOffset;
}
