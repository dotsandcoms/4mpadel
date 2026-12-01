import { useCallback, useImperativeHandle, useLayoutEffect, useRef } from 'react';
import { courtJourney } from './courtJourney.js';
import './courtScheduleStory.css';

const strokes = [
  { name: 'top', court: [95, 145, 545, 145], schedule: [24, 158, 616, 158] },
  { name: 'right', court: [545, 145, 545, 365], schedule: [616, 74, 616, 436], perimeter: true },
  { name: 'bottom', court: [95, 365, 545, 365], schedule: [40, 452, 600, 452], perimeter: true },
  { name: 'left', court: [95, 145, 95, 365], schedule: [24, 74, 24, 436], perimeter: true },
  { name: 'net', court: [320, 145, 320, 365], schedule: [320, 158, 320, 452] },
  { name: 'near-service', court: [162, 145, 162, 365], schedule: [124, 158, 124, 452] },
  { name: 'far-service', court: [478, 145, 478, 365], schedule: [24, 204, 616, 204] },
  { name: 'centre-service', court: [162, 255, 478, 255], schedule: [24, 310, 616, 310] },
];
const sheet = { court: [95, 145, 450, 220], schedule: [24, 58, 592, 394] };

function interpolate({ court, schedule }, progress) {
  return court.map((value, index) => value + (schedule[index] - value) * progress);
}

function strokePath([x1, y1, x2, y2]) {
  return 'M' + x1 + ' ' + y1 + 'L' + x2 + ' ' + y2;
}

function blendColor(from, to, progress) {
  return from.map((value, index) => Math.round(value + (to[index] - value) * progress));
}

function rgb(channels) {
  return 'rgb(' + channels.join(' ') + ')';
}

export default function CourtScheduleStory({ ref }) {
  const svgRef = useRef(null);
  const backdropRef = useRef(null);
  const strokeRefs = useRef([]);

  const setProgress = useCallback(progress => {
    const { dissolve, reshape, details } = courtJourney(progress);
    const svg = svgRef.current;
    if (!svg) return;

    const courtInk = blendColor([244, 238, 216], [163, 183, 166], Math.max(reshape, dissolve * .7));
    svg.style.setProperty('--schedule-ink', rgb(blendColor(courtInk, [213, 223, 212], details)));
    svg.style.setProperty('--schedule-sheet', rgb(blendColor([224, 235, 226], [253, 254, 250], reshape)));
    svg.style.setProperty('--schedule-stroke', 2.9 - reshape * 1.6);
    svg.style.setProperty('--schedule-perimeter', 1 - reshape);
    svg.style.setProperty('--schedule-frame', reshape);
    const [x, y, width, height] = interpolate(sheet, reshape);
    const backdrop = backdropRef.current;
    backdrop.setAttribute('x', x);
    backdrop.setAttribute('y', y);
    backdrop.setAttribute('width', width);
    backdrop.setAttribute('height', height);
    backdrop.setAttribute('rx', reshape * 16);
    backdrop.setAttribute('opacity', dissolve * (.4 + .6 * reshape));

    strokes.forEach((stroke, index) => {
      strokeRefs.current[index].setAttribute('d', strokePath(interpolate(stroke, reshape)));
    });

  }, []);

  useImperativeHandle(ref, () => ({ setProgress }), [setProgress]);

  useLayoutEffect(() => {
    const priorProgress = getComputedStyle(svgRef.current).getPropertyValue('--court-progress');
    setProgress(Number.parseFloat(priorProgress) || 0);
  }, [setProgress]);

  return (
    <svg
      aria-hidden="true"
      focusable="false"
      ref={svgRef}
      className="fourm-court-schedule-story"
      viewBox="0 0 640 510"
      preserveAspectRatio="xMidYMid meet"
    >
      <rect ref={backdropRef} opacity="0" className="fourm-court-schedule-story__sheet" />
      <g className="fourm-court-schedule-story__lines">
        {strokes.map((stroke, index) => (
          <path
            key={stroke.name}
            ref={node => { strokeRefs.current[index] = node; }}
            d={strokePath(stroke.court)}
            data-court-line={stroke.name}
            data-perimeter={stroke.perimeter}
          />
        ))}
      </g>
    </svg>
  );
}
