import { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowRight, CalendarDays, Check, ChevronRight, Globe2, Heart, MapPin,
  MessageCircle, RotateCcw, Send, UserRound,
} from 'lucide-react';
import brandMark from './assets/4m-padel-mark.png';
import { sampleEventName } from './sampleTournament.js';
import './app-feature-showcase.css';

function RegistrationPreview() {
  return (
    <>
      <div className="app-demo-event">
        <CalendarDays size={23} strokeWidth={1.65} />
        <div><p>Tournament</p><strong>{sampleEventName}</strong></div>
      </div>
      <dl className="app-demo-entry">
        <div><dt>Division</dt><dd>Mixed Open</dd></div>
        <div><dt>Partner</dt><dd>Player B</dd></div>
      </dl>
      <div className="app-demo-action">
        <span className="app-demo-before">Enter tournament <ArrowRight size={17} /></span>
        <span className="app-demo-after"><Check size={18} /> Entry confirmed</span>
      </div>
    </>
  );
}

function MessagingPreview() {
  return (
    <>
      <div className="app-demo-thread-header">
        <span className="app-demo-person"><UserRound size={18} /></span>
        <div><strong>Player B</strong><p>Doubles partner</p></div>
      </div>
      <div className="app-demo-thread">
        <p className="app-demo-message">Are we entering the {sampleEventName}?</p>
        <p className="app-demo-message app-demo-sent">Yes, let’s enter Mixed Open.</p>
        <p className="app-demo-message app-demo-reply">See you on court!</p>
      </div>
      <div className="app-demo-composer">
        <div className="app-demo-message-draft">
          <span className="app-demo-placeholder">Message</span>
          <span className="app-demo-draft">Yes, let’s enter Mixed Open.</span>
        </div>
        <span className="app-demo-send"><Send size={15} /></span>
      </div>
    </>
  );
}

const examplePlayers = [
  { name: 'Player A', tour: 'South Africa', Icon: MapPin },
  { name: 'Player B', tour: 'International pro', Icon: Globe2 },
];

function FollowingPreview() {
  return (
    <>
      <div className="app-demo-directory">
        <strong>Discover players</strong>
        <p>Local and international padel</p>
      </div>
      <ul className="app-demo-players">
        {examplePlayers.map(player => (
          <li key={player.name}>
            <span className="app-demo-person"><player.Icon size={18} /></span>
            <div><strong>{player.name}</strong><p>{player.tour}</p></div>
            <span className="app-demo-action">
              <span className="app-demo-before"><Heart size={14} /> Follow</span>
              <span className="app-demo-after"><Check size={15} /> Following</span>
            </span>
          </li>
        ))}
      </ul>
    </>
  );
}

const features = [
  {
    key: 'registration', title: 'Event registration', screenTitle: 'Tournament entry', Icon: CalendarDays,
    copy: 'Browse the calendar, choose your division and enter with your partner.',
    Preview: RegistrationPreview,
  },
  {
    key: 'messaging', title: 'In-app messaging', screenTitle: 'Messages', Icon: MessageCircle,
    copy: 'Message your doubles partner and make plans for the next match.',
    Preview: MessagingPreview,
  },
  {
    key: 'following', title: 'Follow players', screenTitle: 'Players', Icon: Heart,
    copy: 'Follow South African players and international pros. Keep up with draws, results and rankings.',
    Preview: FollowingPreview,
  },
];

export default function AppFeatureShowcase() {
  const stageRef = useRef(null);
  const stageId = useId();
  const [selected, setSelected] = useState(0);
  const [playback, setPlayback] = useState(0);
  const { key, title, copy, screenTitle, Preview } = features[selected];

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || !window.IntersectionObserver) return;

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.intersectionRatio < .35) return;
      setPlayback(current => Math.max(1, current));
      observer.disconnect();
    }, { threshold: .35 });

    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  function replay() {
    setPlayback(current => current + 1);
  }

  return (
    <div className="landing-showcase">
      <div className="landing-showcase-copy">
        <h2 id="landing-players-title">From first entry to final score.</h2>
        <p className="landing-copy">Find your next match and keep up with the players you follow, all in the 4M Padel app.</p>
        <div className="landing-showcase-options" role="group" aria-label="App features">
          {features.map((feature, index) => (
            <button
              type="button"
              key={feature.key}
              aria-pressed={selected === index}
              aria-controls={stageId}
              onClick={() => { setSelected(index); replay(); }}
            >
              <feature.Icon size={21} strokeWidth={1.7} aria-hidden="true" />
              <span><strong>{feature.title}</strong><span>{feature.copy}</span></span>
              <ChevronRight className="landing-showcase-arrow" size={18} aria-hidden="true" />
            </button>
          ))}
        </div>
        <p className="landing-showcase-selection">{copy}</p>
      </div>
      <section ref={stageRef} className="landing-showcase-stage" id={stageId} aria-label={`${title} app preview`}>
        <div className="landing-showcase-toolbar">
          <span><img src={brandMark} alt="" width="30" height="23" /> App preview</span>
          <button className="landing-showcase-replay" type="button" aria-label={`Replay ${title.toLowerCase()} demo`} onClick={replay}>
            <RotateCcw size={15} aria-hidden="true" /> Replay
          </button>
        </div>
        <div className="app-demo-screen" aria-hidden="true">
          <p className="app-demo-screen-title">{screenTitle}</p>
          <div key={`${key}-${playback}`} className={`app-demo app-demo--${key}`} data-playing={playback > 0 ? '' : undefined}>
            <Preview />
          </div>
        </div>
      </section>
    </div>
  );
}
