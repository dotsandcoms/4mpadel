import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Minus, Moon, Plus, RotateCcw, RotateCw, Scan, Sun } from 'lucide-react';
import CourtScheduleBoard from './CourtScheduleBoard.jsx';
import CourtScheduleStory from './CourtScheduleStory.jsx';
import { courtJourney } from './courtJourney.js';
import { sampleEventName, sampleMatches } from './sampleTournament.js';
import './courtModel.css';

const motionQuery = '(prefers-reduced-motion: reduce)';
const journeyHeightQuery = '(min-height: 34rem)';
const dayStarts = 6;
const nightStarts = 18;
const minZoom = .85;
const maxZoom = 1.75;
const zoomStep = .15;
const views = [
  { id: 'court', label: 'Court view' },
  { id: 'overhead', label: 'Overhead' },
];

const frame = '#3b5148';
const cream = '#f7f1e1';
const sampleFinal = sampleMatches.at(-1);
const scheduleDescription = `${sampleEventName} sample schedule. ${sampleFinal.players.join(' versus ')} plays on Court ${sampleFinal.court} at ${sampleFinal.time}.`;

function lightingAt(time) {
  const hour = time.getHours();
  return hour >= dayStarts && hour < nightStarts ? 'day' : 'night';
}

function nextLightingChange(time) {
  const next = new Date(time);
  const hour = time.getHours();
  if (hour >= nightStarts) next.setDate(next.getDate() + 1);
  next.setHours(hour >= dayStarts && hour < nightStarts ? nightStarts : dayStarts, 0, 0, 0);
  return next - time;
}

function makeProjection(view, journeyFrame) {
  const overhead = view === 'overhead';
  const azimuth = overhead ? Math.PI / 2 : 0.66;
  const elevation = overhead ? Math.PI / 2 : 0.58;
  const width = journeyFrame ? 640 / 27.8 : overhead ? 21.4 : 20;
  const sin = Math.sin(azimuth);
  const cos = Math.cos(azimuth);
  return ([x, y, z]) => [
    (journeyFrame ? 320 : 321) + width * (cos * x - sin * z),
    (journeyFrame ? 255 : overhead ? 250 : 270) + width * (Math.sin(elevation) * (x * sin + z * cos) - Math.cos(elevation) * y),
  ].join(',');
}

function points(project, vertices) {
  return vertices.map(project).join(' ');
}

function Top({ project, bounds, height = 0, ...props }) {
  const [x1, x2, z1, z2] = bounds;
  return <polygon points={points(project, [[x1, height, z1], [x2, height, z1], [x2, height, z2], [x1, height, z2]])} {...props} />;
}

function Block({ project, bounds, bottom, top, fill, face, side = face }) {
  const [x1, x2, z1, z2] = bounds;
  return <g>
    <polygon fill={face} points={points(project, [[x1, bottom, z2], [x2, bottom, z2], [x2, top, z2], [x1, top, z2]])} />
    <polygon fill={side} points={points(project, [[x2, bottom, z1], [x2, bottom, z2], [x2, top, z2], [x2, top, z1]])} />
    <Top project={project} bounds={bounds} height={top} fill={fill} />
  </g>;
}

function Rail({ project, vertices, ...props }) {
  return <polyline fill="none" strokeLinecap="round" strokeLinejoin="round" points={points(project, vertices)} {...props} />;
}

function Barrier({ project, start, end, panels, height, glass = true, near = false, net = false }) {
  const [x1, z1] = start;
  const [x2, z2] = end;
  const at = (fraction, y) => [x1 + (x2 - x1) * fraction, y, z1 + (z2 - z1) * fraction];
  const glassHeight = glass ? 2.95 : 0;
  const floor = net ? 0.05 : 0.04;
  const divisions = Array.from({ length: panels - 1 }, (_, index) => (index + 1) / panels);
  const meshColumns = Array.from({ length: panels * 6 - 1 }, (_, index) => (index + 1) / (panels * 6));
  const meshRows = Array.from({ length: net ? 6 : Math.ceil((height - glassHeight) * 6) }, (_, index) => glassHeight + (index + 1) * (height - glassHeight) / (net ? 7 : Math.ceil((height - glassHeight) * 6) + 1));

  return <g>
    {glass && <>
      <polygon fill={near ? '#b7d5c9' : '#96b8ad'} opacity={near ? 0.23 : 0.30} points={points(project, [at(0, floor), at(1, floor), at(1, glassHeight), at(0, glassHeight)])} />
      <Rail project={project} vertices={[at(0, glassHeight), at(1, glassHeight)]} stroke={frame} strokeWidth="1.2" opacity=".8" />
      {Array.from({ length: panels }, (_, index) => <Rail key={index} project={project} vertices={[at((index + .15) / panels, .4), at((index + .67) / panels, 2.5)]} stroke="#d4ede3" strokeWidth=".7" opacity=".6" />)}
    </>}
    <g stroke={net ? '#e5e8d8' : '#3b5348'} strokeWidth=".48" opacity={net ? .52 : near ? .23 : .37}>
      {meshColumns.map(fraction => <Rail key={fraction} project={project} vertices={[at(fraction, Math.max(glassHeight, floor)), at(fraction, height)]} />)}
      {meshRows.map(y => <Rail key={y} project={project} vertices={[at(0, y), at(1, y)]} />)}
    </g>
    <Rail project={project} vertices={[at(0, floor), at(0, height), at(1, height), at(1, floor), at(0, floor)]} stroke={frame} strokeWidth={net ? 1.3 : 1.8} />
    {divisions.map(fraction => <Rail key={fraction} project={project} vertices={[at(fraction, floor), at(fraction, height)]} stroke={frame} strokeWidth={net ? .7 : 1.4} opacity={net ? .3 : .92} />)}
    {net && <Rail project={project} vertices={[at(0, height), at(.5, height - .045), at(1, height)]} stroke={cream} strokeWidth="2.6" />}
  </g>;
}

function Bench({ project, x, z }) {
  return <g>
    {[-.9, .9].map(offset => <Block key={offset} project={project} bounds={[x - .25, x + .25, z + offset - .07, z + offset + .07]} bottom={0} top={.35} fill={frame} face="#31443c" />)}
    {[-.23, -.08, .08, .23].map(offset => <Block key={offset} project={project} bounds={[x + offset - .065, x + offset + .065, z - 1.19, z + 1.19]} bottom={.33} top={.40} fill="#b6895e" face="#89664c" side="#9b7458" />)}
  </g>;
}

function Planter({ project, x, z, clay = false }) {
  const container = [x - .42, x + .42, z - .47, z + .47];
  return <g>
    <Block project={project} bounds={container} bottom={0} top={.36} fill={clay ? '#c08569' : '#647360'} face={clay ? '#9e644d' : '#495b4c'} side={clay ? '#b27258' : '#536353'} />
    <Top project={project} bounds={[x - .32, x + .32, z - .37, z + .37]} height={.366} fill="#77634e" />
    {[[-.20, -.07, .66], [.16, .02, .77], [.04, .20, .64], [0, -.24, .84]].map(([dx, dz, y], i) => {
      const [cx, cy] = project([x + dx, y, z + dz]).split(',');
      return <ellipse key={i} cx={cx} cy={cy} rx={i % 2 ? 7 : 6} ry={i % 2 ? 5 : 6.5} transform={'rotate(' + (i * 31 - 37) + ' ' + cx + ' ' + cy + ')'} fill={['#5f7957', '#668462', '#80916b', '#486b55'][i]} />;
    })}
  </g>;
}

function Floodlight({ project, x, z }) {
  const side = x < 0 ? 1 : -1;
  return <g>
    <Rail project={project} vertices={[[x, 0, z], [x, 5.04, z], [x + side * .52, 5.04, z]]} stroke="#4d6358" strokeWidth="3" />
    <Block project={project} bounds={[x + side * .52 - .18, x + side * .52 + .18, z - .27, z + .27]} bottom={4.87} top={5.13} fill="#789081" face={frame} side="#547064" />
    <Top project={project} bounds={[x + side * .52 - .18, x + side * .52 + .18, z - .24, z + .24]} height={4.86} fill={cream} />
  </g>;
}

function StillPlayer({ project, x, z, shirt, overhead }) {
  const [cx, cy] = project([x, .05, z]).split(',').map(Number);
  if (overhead) {
    return <g>
      <circle cx={cx} cy={cy} r="8" fill={shirt} stroke={frame} strokeWidth="1.4" />
      <circle cx={cx + 11} cy={cy + 6} r="4" fill={frame} />
    </g>;
  }

  return <g transform={`translate(${cx} ${cy})`}>
    <ellipse cy="1" rx="10" ry="3" fill="#3e5145" opacity=".24" />
    <path d="M-3 -13L-5 -1M3 -13L6 -1" stroke={frame} strokeWidth="4" strokeLinecap="round" />
    <path d="M4 -21L10 -15L15 -18" fill="none" stroke="#ad8063" strokeWidth="3" strokeLinecap="round" />
    <ellipse cx="17" cy="-20" rx="4.4" ry="6" fill={frame} transform="rotate(26 17 -20)" />
    <rect x="-6" y="-24" width="12" height="13" rx="4" fill={shirt} />
    <circle cy="-28" r="4.5" fill="#bb8e70" stroke={frame} strokeWidth="1" />
  </g>;
}

function CourtArtwork({ view, className, journeyFrame = false }) {
  const artId = useId();
  const project = makeProjection(view, journeyFrame);
  const court = [-5, 5, -10, 10];
  const marker = [[-4.8, .018, -9.8], [4.8, .018, -9.8], [4.8, .018, 9.8], [-4.8, .018, 9.8], [-4.8, .018, -9.8]];
  const rule = { project, stroke: cream, strokeWidth: 1.65, opacity: .9 };
  const overhead = view === 'overhead';

  return (
    <svg className={className} viewBox="0 0 640 510" aria-hidden="true">
      <defs>
        <filter id={artId} x="-30%" y="-40%" width="160%" height="190%">
          <feGaussianBlur stdDeviation="9" />
        </filter>
      </defs>
      <ellipse cx="339" cy={overhead ? 277 : 358} rx={overhead ? 260 : 250} ry={overhead ? 103 : 85} fill="#53604b" opacity=".11" filter={'url(#' + artId + ')'} />
      <Block project={project} bounds={[-7.19, 7.19, -11.99, 11.99]} bottom={-.73} top={-.37} fill="#e7dfca" face="#bdac91" side="#cec1a8" />
      <Block project={project} bounds={[-7.31, 7.31, -12.1, 12.1]} bottom={-.37} top={-.1} fill="#e9e1cb" face="#cdbfa4" side="#ded3b9" />
      <Block project={project} bounds={[-6.84, 6.84, -11.67, 11.67]} bottom={-.10} top={0} fill="#d9cdae" face="#c8b89b" side="#d3c5a8" />
      <Top project={project} bounds={[-6.63, 6.63, -11.47, 11.47]} height={.007} fill="#e6dac1" stroke="#cbbb9d" strokeWidth="1" />
      <Top project={project} bounds={[-5.21, 5.21, -10.21, 10.21]} height={.013} fill="#9a9e7e" />
      <Top project={project} bounds={court} height={.021} fill="#73978a" />
      <Top project={project} bounds={[-4.98, 4.98, -9.97, 0]} height={.024} fill="#82a296" />
      {[[-6.76, -5.35], [5.35, 6.76]].map(([x1, x2]) => <g key={x1}>
        {[-10.9, -9.55, -8.2, -6.85, -5.5, -4.15, -2.8, -1.45, 0, 1.45, 2.8, 4.15, 5.5, 6.85, 8.2, 9.55, 10.9].map(z =>
          <Rail key={z} project={project} vertices={[[x1, .012, z], [x2, .012, z]]} stroke="#bdaf91" strokeWidth=".65" />)}
      </g>)}
      <Rail {...rule} vertices={marker.map(([x, , z]) => [x, .036, z])} />
      {[-6.85, 6.85].map(z => <Rail {...rule} key={z} vertices={[[-4.8, .037, z], [4.8, .037, z]]} />)}
      <Rail {...rule} vertices={[[0, .037, -7.1], [0, .037, 7.1]]} />
      <Planter project={project} x={-6.13} z={-10.5} clay />
      <Bench project={project} x={-6.05} z={-3.25} />
      <Bench project={project} x={-6.05} z={3.25} />
      <Floodlight project={project} x={-5.28} z={-6.46} />
      <Floodlight project={project} x={-5.28} z={6.46} />
      <Barrier project={project} start={[-5, -10]} end={[5, -10]} height={4} panels={4} />
      <Barrier project={project} start={[-5, -10]} end={[-5, -5]} height={3.45} panels={2} />
      <Barrier project={project} start={[-5, -5]} end={[-5, -1]} height={3.45} panels={2} glass={false} />
      <Barrier project={project} start={[-5, 1]} end={[-5, 5]} height={3.45} panels={2} glass={false} />
      <Barrier project={project} start={[-5, 5]} end={[-5, 10]} height={3.45} panels={2} />
      <StillPlayer project={project} x={-2.25} z={-5.8} shirt="#b1745d" overhead={overhead} />
      <StillPlayer project={project} x={2.3} z={-3.2} shirt="#b1745d" overhead={overhead} />
      <Barrier project={project} start={[-5, 0]} end={[5, 0]} height={.89} panels={4} glass={false} net />
      <StillPlayer project={project} x={-2.25} z={3.1} shirt="#eadaca" overhead={overhead} />
      <StillPlayer project={project} x={2.4} z={5.8} shirt="#eadaca" overhead={overhead} />
      <Barrier project={project} start={[5, -10]} end={[5, -5]} height={3.45} panels={2} near />
      <Barrier project={project} start={[5, -5]} end={[5, -1]} height={3.45} panels={2} glass={false} near />
      <Barrier project={project} start={[5, 1]} end={[5, 5]} height={3.45} panels={2} glass={false} near />
      <Barrier project={project} start={[5, 5]} end={[5, 10]} height={3.45} panels={2} near />
      <Barrier project={project} start={[-5, 10]} end={[5, 10]} height={4} panels={4} near />
      <Floodlight project={project} x={5.28} z={-6.46} />
      <Floodlight project={project} x={5.28} z={6.46} />
      <Planter project={project} x={6.12} z={-10.5} />
      <Planter project={project} x={6.15} z={-1.76} clay />
      <Bench project={project} x={6.01} z={3.3} />
      <Planter project={project} x={6.16} z={10.4} clay />
      <Planter project={project} x={-6.16} z={10.4} />
    </svg>
  );
}

export default function CourtModel() {
  const [settings, setSettings] = useState(() => ({ view: 'court', lighting: lightingAt(new Date()), zoom: 1 }));
  const [automaticLighting, setAutomaticLighting] = useState(true);
  const [ready, setReady] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [phase, setPhase] = useState('court');
  const runwayRef = useRef(null);
  const modelRef = useRef(null);
  const hostRef = useRef(null);
  const controlsRef = useRef(null);
  const storyRef = useRef(null);
  const canvasHostRef = useRef(null);
  const sceneRef = useRef(null);
  const settingsRef = useRef(settings);
  const dragRef = useRef(null);
  const helpId = useId();

  const changeSettings = useCallback(changes => {
    const next = { ...settingsRef.current, ...changes };
    settingsRef.current = next;
    setSettings(next);
    sceneRef.current?.setOptions(next);
  }, []);

  useEffect(() => {
    if (!automaticLighting) return undefined;

    let timeout;
    function updateLighting() {
      clearTimeout(timeout);
      const now = new Date();
      const lighting = lightingAt(now);
      if (settingsRef.current.lighting !== lighting) changeSettings({ lighting });
      timeout = window.setTimeout(updateLighting, nextLightingChange(now));
    }

    updateLighting();
    document.addEventListener('visibilitychange', updateLighting);
    return () => {
      clearTimeout(timeout);
      document.removeEventListener('visibilitychange', updateLighting);
    };
  }, [automaticLighting, changeSettings]);

  useEffect(() => {
    if (!window.IntersectionObserver || !window.ResizeObserver) return undefined;

    const media = window.matchMedia(motionQuery);
    const availableHeight = window.matchMedia(journeyHeightQuery);
    const runway = runwayRef.current;
    const model = modelRef.current;
    const stage = hostRef.current;
    let mounted = true;
    let intersecting = false;
    let pending = false;
    let unavailable = false;
    let scrollFrame = 0;
    let lastProgress = 0;
    let currentPhase = 'court';
    let showCourt = true;

    const visible = () => mounted && intersecting && document.visibilityState === 'visible';
    const canMorph = () => !media.matches && availableHeight.matches;

    function setScrollPosition() {
      let progress = 0;
      if (canMorph()) {
        if (!visible()) return;
        const stickyTop = Number.parseFloat(window.getComputedStyle(model).top) || 0;
        const travel = Math.max(1, (runway.offsetHeight - model.offsetHeight) * .84);
        progress = Math.max(0, Math.min(1, (stickyTop - runway.getBoundingClientRect().top) / travel));

        const focus = document.activeElement;
        const hasControlFocus = focus?.matches(':focus-visible') &&
          (stage.contains(focus) || controlsRef.current.contains(focus));
        if (dragRef.current || hasControlFocus) progress = Math.min(progress, .16);
      }
      if (progress === lastProgress) return;

      lastProgress = progress;
      const frame = courtJourney(progress);
      showCourt = frame.dissolve < 1;
      const nextPhase = progress < .23 ? 'court' : progress < .91 ? 'transform' : 'schedule';
      if (nextPhase !== currentPhase) {
        currentPhase = nextPhase;
        setPhase(nextPhase);
      }

      model.style.setProperty('--court-progress', progress);
      model.style.setProperty('--court-rise', frame.rise);
      model.style.setProperty('--court-dissolve', frame.dissolve);
      storyRef.current?.setProgress(progress);
      sceneRef.current?.setScrollProgress(progress);
      sceneRef.current?.setActive(visible() && showCourt);
    }

    function queueScrollPosition() {
      if (scrollFrame || !visible() || !canMorph()) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        setScrollPosition();
      });
    }

    async function sync() {
      const active = visible();
      if (active || !canMorph()) setScrollPosition();
      if (sceneRef.current) {
        sceneRef.current.setReducedMotion(media.matches);
        sceneRef.current.setActive(active && showCourt);
        return;
      }
      if (!active || pending || unavailable) return;

      pending = true;
      const canvas = document.createElement('canvas');
      let context;
      try {
        context = canvas.getContext('webgl2', { alpha: true, antialias: true, powerPreference: 'low-power' });
        if (!context) {
          unavailable = true;
          return;
        }
        const { createCourtScene } = await import('./courtModelScene.js');
        if (!visible()) return;

        sceneRef.current = createCourtScene(
          canvasHostRef.current, canvas, context, settingsRef.current, media.matches, () => {
            sceneRef.current = null;
            unavailable = true;
            if (mounted) {
              setReady(false);
              setDragging(false);
            }
          },
        );
        sceneRef.current.setScrollProgress(lastProgress);
        sceneRef.current.setActive(showCourt);
        context = undefined;
        setReady(true);
      } catch {
        unavailable = true;
        canvas.remove();
      } finally {
        pending = false;
        context?.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }

    const observer = new IntersectionObserver(([entry]) => {
      intersecting = entry.isIntersecting;
      void sync();
    });
    observer.observe(stage);
    media.addEventListener('change', sync);
    availableHeight.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    model.addEventListener('focusin', queueScrollPosition);
    model.addEventListener('focusout', queueScrollPosition);
    model.addEventListener('lostpointercapture', queueScrollPosition);
    window.addEventListener('scroll', queueScrollPosition, { passive: true });
    window.addEventListener('resize', queueScrollPosition);
    return () => {
      mounted = false;
      observer.disconnect();
      media.removeEventListener('change', sync);
      availableHeight.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
      model.removeEventListener('focusin', queueScrollPosition);
      model.removeEventListener('focusout', queueScrollPosition);
      model.removeEventListener('lostpointercapture', queueScrollPosition);
      window.removeEventListener('scroll', queueScrollPosition);
      window.removeEventListener('resize', queueScrollPosition);
      cancelAnimationFrame(scrollFrame);
      sceneRef.current?.dispose();
      sceneRef.current = null;
    };
  }, []);

  function chooseLighting(lighting) {
    setAutomaticLighting(false);
    changeSettings({ lighting });
  }

  function adjustZoom(delta) {
    const zoom = Math.max(minZoom, Math.min(maxZoom, Math.round((settingsRef.current.zoom + delta) * 100) / 100));
    if (zoom !== settingsRef.current.zoom) changeSettings({ zoom });
  }

  function resetView() {
    changeSettings({ zoom: 1 });
    sceneRef.current?.resetView();
  }

  function onPointerDown(event) {
    if (!ready || phase !== 'court' || !event.isPrimary || event.button !== 0) return;
    dragRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragging(true);
  }

  function onPointerMove(event) {
    const drag = dragRef.current;
    if (!drag || drag.id !== event.pointerId) return;
    const scale = 4.8 / Math.max(event.currentTarget.clientWidth, 260);
    sceneRef.current?.orbit(
      (drag.x - event.clientX) * scale,
      event.pointerType === 'touch' ? 0 : (event.clientY - drag.y) * scale,
    );
    drag.x = event.clientX;
    drag.y = event.clientY;
  }

  function endDrag(event) {
    if (dragRef.current?.id !== event.pointerId) return;
    dragRef.current = null;
    setDragging(false);
  }

  function onStageKeyDown(event) {
    if (!ready || phase !== 'court' || event.altKey || event.ctrlKey || event.metaKey) return;
    const actions = {
      ArrowLeft: () => sceneRef.current?.orbit(-.2, 0),
      ArrowRight: () => sceneRef.current?.orbit(.2, 0),
      ArrowUp: () => sceneRef.current?.orbit(0, .15),
      ArrowDown: () => sceneRef.current?.orbit(0, -.15),
      '+': () => adjustZoom(zoomStep),
      '-': () => adjustZoom(-zoomStep),
      '0': resetView,
    };
    if (!Object.hasOwn(actions, event.key)) return;
    event.preventDefault();
    actions[event.key]();
  }

  const { view, lighting, zoom } = settings;
  const courtControls = phase === 'court';
  const showSchedule = phase === 'schedule';
  const modelDescription = view === 'court'
    ? 'Padel court with four doubles players, a net and glass walls'
    : 'Overhead plan of the padel court, showing the net and service boxes';

  return (
    <div className="fourm-court-runway" ref={runwayRef}>
      <div className="fourm-court-model" ref={modelRef} data-phase={phase}>
        <div
          className="fourm-court-model__stage"
          ref={hostRef}
          data-3d-ready={ready}
          data-view={view}
          data-lighting={lighting}
          data-dragging={dragging}
          role={ready && courtControls ? 'group' : 'img'}
          aria-label={showSchedule ? scheduleDescription : modelDescription}
          aria-describedby={ready && courtControls ? helpId : undefined}
          tabIndex={ready && courtControls ? 0 : undefined}
          onKeyDown={onStageKeyDown}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
        >
          <div className="fourm-court-model__diagram" aria-hidden="true" />
          <div className="fourm-court-model__poster fourm-court-model__poster--initial" style={{ scale: zoom }}>
            <CourtArtwork className="fourm-court-model__illustration" view={view} />
          </div>
          {!ready && <div className="fourm-court-model__poster fourm-court-model__poster--overhead">
            <CourtArtwork className="fourm-court-model__illustration" view="overhead" journeyFrame />
          </div>}
          <div className="fourm-court-model__canvas" ref={canvasHostRef} aria-hidden="true" />
          <CourtScheduleStory ref={storyRef} />
          <CourtScheduleBoard />
        </div>
        <div className="fourm-court-model__footer">
          <div className="fourm-court-model__controls" ref={controlsRef} inert={!courtControls}>
            <div className="fourm-court-model__toolbar">
              <div className="fourm-court-model__views" role="group" aria-label="Court model views">
                {views.map(({ id, label }) => (
                  <button type="button" key={id} aria-pressed={view === id} onClick={() => changeSettings({ view: id, zoom: 1 })}>
                    <span aria-hidden="true" className={'fourm-court-model__view-icon fourm-court-model__view-icon--' + id} />
                    {label}
                  </button>
                ))}
              </div>
              <div className="fourm-court-model__views" role="group" aria-label="Court lighting">
                <button type="button" aria-pressed={lighting === 'day'} onClick={() => chooseLighting('day')}>
                  <Sun size={15} aria-hidden="true" /> Day
                </button>
                <button type="button" aria-pressed={lighting === 'night'} onClick={() => chooseLighting('night')}>
                  <Moon size={15} aria-hidden="true" /> Night
                </button>
              </div>
            </div>
            <div className="fourm-court-model__navigation" role="group" aria-label="Adjust court camera">
              {ready && <>
                <button type="button" aria-label="Rotate left" title="Rotate left" onClick={() => sceneRef.current?.orbit(-.32, 0)}><RotateCcw size={16} aria-hidden="true" /></button>
                <button type="button" aria-label="Rotate right" title="Rotate right" onClick={() => sceneRef.current?.orbit(.32, 0)}><RotateCw size={16} aria-hidden="true" /></button>
              </>}
              <button type="button" aria-disabled={zoom >= maxZoom} aria-label="Zoom in" title="Zoom in" onClick={() => adjustZoom(zoomStep)}><Plus size={17} aria-hidden="true" /></button>
              <button type="button" aria-disabled={zoom <= minZoom} aria-label="Zoom out" title="Zoom out" onClick={() => adjustZoom(-zoomStep)}><Minus size={17} aria-hidden="true" /></button>
              <button type="button" aria-label="Reset view" title="Reset view" onClick={resetView}><Scan size={16} aria-hidden="true" /></button>
            </div>
            <p id={helpId} className="fourm-court-model__hint">
              {ready && <>Drag to rotate<span className="fourm-court-model__sr-only"> or use the arrow keys. Plus and minus zoom. 0 resets the current view.</span></>}
              <span className="fourm-court-model__scroll-hint">{ready ? ' · ' : ''}Scroll to see the schedule</span>
            </p>
            <div className="fourm-court-model__direct-schedule">
              <a href="#tournament-schedule">View the sample schedule</a>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
