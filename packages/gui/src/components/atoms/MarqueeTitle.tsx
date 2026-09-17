import React, { useEffect, useRef, useState } from 'react';
import { Box, Typography } from '@mui/material';

interface MarqueeTitleProps {
  name: string;
  isHovered: boolean;
}

/**
 * Session-title span that marquee-scrolls while hovered and the text overflows
 * its container. Measures overflow with a ResizeObserver; when
 * `ResizeObserver` is undefined (some test environments) it renders the
 * static title without animation. Owns the `lrd-chat-marquee` keyframes —
 * a name-based global animation, safe to define per component.
 */
const MarqueeTitle: React.FC<MarqueeTitleProps> = ({ name, isHovered }) => {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [scrollPx, setScrollPx] = useState(0);
  useEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text || typeof ResizeObserver === 'undefined') return;
    const measure = () => setScrollPx(Math.max(0, text.scrollWidth - container.clientWidth));
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    return () => ro.disconnect();
  }, [name]);
  return (
    <Box
      component="span"
      ref={containerRef}
      sx={{ display: 'block', width: '100%', overflow: 'hidden' }}
    >
      <Typography
        component="span"
        ref={textRef}
        variant="body2"
        className="marquee-title"
        sx={{
          display: 'inline-block',
          whiteSpace: 'nowrap',
          '--marquee-end': `${-scrollPx}px`,
          animation:
            isHovered && scrollPx > 0
              ? `lrd-chat-marquee ${Math.max(2, Math.min(14, scrollPx / 12))}s linear infinite`
              : 'none',
        }}
      >
        {name}
      </Typography>
      <style>{`
        @keyframes lrd-chat-marquee {
          0% { transform: translateX(0); }
          88% { transform: translateX(var(--marquee-end)); }
          100% { transform: translateX(var(--marquee-end)); }
        }
      `}</style>
    </Box>
  );
};

export default MarqueeTitle;
