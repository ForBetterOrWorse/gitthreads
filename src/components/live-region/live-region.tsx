import { VisuallyHidden } from '@primer/react';
import { useEffect, useState } from 'react';
import { setAnnouncer } from './announce';

export function LiveRegion() {
  const [text, setText] = useState('');

  useEffect(() => {
    let frame = 0;
    setAnnouncer((message) => {
      cancelAnimationFrame(frame);
      setText('');
      frame = requestAnimationFrame(() => setText(message));
    });
    return () => {
      cancelAnimationFrame(frame);
      setAnnouncer(null);
    };
  }, []);

  return (
    <VisuallyHidden aria-live="polite" aria-atomic="true">
      {text}
    </VisuallyHidden>
  );
}
