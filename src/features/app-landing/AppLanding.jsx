import { useEffect, useLayoutEffect, useRef } from 'react';
import { Helmet } from 'react-helmet-async';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, HardHat, MapPin, Smartphone } from 'lucide-react';
import sapaLogo from '../../assets/sapa-logo.svg';
import AppFeatureShowcase from './AppFeatureShowcase.jsx';
import CourtModel from './CourtModel.jsx';
import PrivacyPolicyDialog from './PrivacyPolicyDialog.jsx';
import LandingRegistration from './LandingRegistration.jsx';
import SampleSchedule from './SampleSchedule.jsx';
import appStoreBadge from './assets/app-store-badge.svg';
import appStoreQr from './assets/app-store-qr.png';
import brandMark from './assets/4m-padel-mark.png';
import googlePlayBadge from './assets/google-play-badge.png';
import googlePlayQr from './assets/google-play-qr.png';
import padelBallCan from './assets/padel-ball-can.webp';
import padelRacket from './assets/padel-racket.webp';
import padelTrophy from './assets/padel-trophy.webp';
import whatsappMark from './assets/whatsapp.svg';
import { getWhatsAppLink, whatsappUrl } from './whatsapp.js';
import './fonts/fonts.css';
import './app-landing.css';

const stores = [
  {
    platform: 'iPhone',
    label: 'Download on the App Store',
    url: 'https://apps.apple.com/za/app/4m-padel/id6820909181',
    badge: appStoreBadge,
    qr: appStoreQr,
  },
  {
    platform: 'Android',
    label: 'Get it on Google Play',
    url: 'https://play.google.com/store/apps/details?id=com.fourmpadel.app&hl=en&gl=ZA',
    badge: googlePlayBadge,
    qr: googlePlayQr,
  },
];

const supportEmail = 'info@4mpadel.co.za';
const tournamentEnquiryMessage = 'Hi, Id like to find out more about using 4M to run my Padel Tournaments';
const tournamentEnquiryUrl = getWhatsAppLink(tournamentEnquiryMessage);
const sapaEnquiryMessage = 'Hi, I’d like to find out more about getting my padel tournament sanctioned by SAPA.';
const sapaEnquiryUrl = getWhatsAppLink(sapaEnquiryMessage);

function followSectionLink(event, navigate) {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

  const hash = event.target.closest('a[href^="#"]')?.hash;
  if (!hash) return;

  const target = document.getElementById(hash.slice(1));
  if (!target || !event.currentTarget.contains(target)) return;

  event.preventDefault();
  if (window.location.hash !== hash) navigate({ search: window.location.search, hash });
  if (target instanceof HTMLDetailsElement) {
    target.open = true;
    target.querySelector('summary')?.focus({ preventScroll: true });
  } else {
    target.focus({ preventScroll: true });
  }
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const behavior = reduceMotion || hash === '#main-content' ? 'instant' : 'smooth';
  target.scrollIntoView({ block: 'start', behavior });
}

function Brand() {
  return (
    <a className="landing-brand" href="#top" aria-label="4M Padel home">
      <img src={brandMark} alt="" width="200" height="150" />
    </a>
  );
}

function StoreLinks() {
  return (
    <div className="landing-stores">
      {stores.map(({ platform, label, url, badge }) => (
        <a className="landing-badge" href={url} key={platform}>
          <img src={badge} alt={label} />
        </a>
      ))}
    </div>
  );
}

export default function AppLanding() {
  const navigate = useNavigate();
  const landingRef = useRef(null);

  useLayoutEffect(() => {
    function scrollToFragment() {
      const target = document.getElementById(window.location.hash.slice(1));
      if (!target || !landingRef.current?.contains(target)) {
        window.scrollTo(0, 0);
        return;
      }
      if (target instanceof HTMLDetailsElement) target.open = true;
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    }

    function revealSchedule() {
      if (window.location.hash === '#tournament-schedule') scrollToFragment();
    }

    scrollToFragment();
    window.addEventListener('hashchange', revealSchedule);
    return () => window.removeEventListener('hashchange', revealSchedule);
  }, []);

  useEffect(() => {
    const landing = landingRef.current;
    if (!landing || !window.IntersectionObserver ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const entranceSelector = '.landing-download-inner, .landing-registration-option';
    const targets = landing.querySelectorAll(entranceSelector);
    const threshold = 0.18;
    const timers = new Set();
    const settled = new WeakSet();
    const observer = new IntersectionObserver(entries => {
      for (const { intersectionRatio, target } of entries) {
        if (settled.has(target) || intersectionRatio < threshold) continue;

        settled.add(target);
        observer.unobserve(target);
        target.setAttribute('data-landing-entered', '');
        const timer = window.setTimeout(() => {
          target.removeAttribute('data-landing-entered');
          timers.delete(timer);
        }, 760);
        timers.add(timer);
      }
    }, { threshold, rootMargin: '0px 0px -12% 0px' });

    function settleOnKeyboardFocus(event) {
      if (!event.target.matches(':focus-visible')) return;
      const target = event.target.closest(entranceSelector);
      if (!target) return;

      settled.add(target);
      observer.unobserve(target);
      target.removeAttribute('data-landing-entered');
    }

    targets.forEach(target => observer.observe(target));
    landing.addEventListener('focusin', settleOnKeyboardFocus);
    return () => {
      observer.disconnect();
      timers.forEach(timer => window.clearTimeout(timer));
      targets.forEach(target => target.removeAttribute('data-landing-entered'));
      landing.removeEventListener('focusin', settleOnKeyboardFocus);
    };
  }, []);

  useEffect(() => {
    const objects = landingRef.current?.querySelectorAll('.landing-object');
    if (!objects || !window.IntersectionObserver) return;

    const threshold = .45;
    const observer = new IntersectionObserver(entries => {
      for (const { intersectionRatio, isIntersecting, target } of entries) {
        if (intersectionRatio >= threshold) target.setAttribute('data-object-in-view', '');
        else if (!isIntersecting) target.removeAttribute('data-object-in-view');
      }
    }, { threshold: [0, threshold], rootMargin: '-64px 0px -6% 0px' });

    objects.forEach(object => observer.observe(object));
    return () => {
      observer.disconnect();
      objects.forEach(object => object.removeAttribute('data-object-in-view'));
    };
  }, []);

  return (
    <div ref={landingRef} className="app-landing" id="top" tabIndex={-1} onClick={event => followSectionLink(event, navigate)}>
      <Helmet>
        <title>4M Padel | Your padel. In play.</title>
        <link rel="canonical" href="https://4mpadel.co.za/" />
      </Helmet>
      <a className="landing-skip" href="#main-content">Skip to content</a>

      <header className="landing-header">
        <div className="landing-wrap landing-header-inner">
          <Brand />
          <nav aria-label="Main navigation">
            <a href="#players">For players</a>
            <a href="#organisers">For organisers</a>
            <a href="#support">Support</a>
          </nav>
          <a className="landing-header-get" href="/app"><Smartphone size={17} aria-hidden="true" /> Get the app</a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <div className="landing-status">
          <div className="landing-wrap landing-status-inner">
            <p><HardHat size={21} strokeWidth={1.8} aria-hidden="true" /> <strong>New website under construction</strong></p>
            <nav className="landing-status-links" aria-label="4M Padel shortcuts">
              <a href="/app">4M Padel App <ArrowRight size={17} aria-hidden="true" /></a>
              <Link to="/rankings">4M Padel Rankings <ArrowRight size={17} aria-hidden="true" /></Link>
            </nav>
          </div>
        </div>
        <section className="landing-wrap landing-hero" aria-labelledby="landing-title">
          <div className="landing-hero-copy">
            <h1 id="landing-title">
              <span className="landing-hero-heading-lead">See what’s on.</span>{' '}
              <span>Get on court.</span>
            </h1>
            <p className="landing-intro">Discover tournaments, enter with your partner and follow draws and results in the 4M Padel app.</p>
            <StoreLinks />
            <div className="landing-hero-actions">
              <a className="landing-organiser-link" href="#organisers">Running a tournament?</a>
              <a className="landing-organiser-link" href="#register">Register with 4M</a>
            </div>
            <aside className="landing-sapa" aria-labelledby="landing-sapa-title">
              <img src={sapaLogo} alt="" width="56" height="56" />
              <h2 id="landing-sapa-title">4M powers SAPA, the South African Padel Association.</h2>
              <p>Eligible players can earn ranking points at qualifying events sanctioned by SAPA.</p>
              <a className="landing-enquiry" href={sapaEnquiryUrl}>Ask about SAPA sanctioning <ArrowRight size={15} aria-hidden="true" /></a>
            </aside>
          </div>
          <div className="landing-hero-model">
            <CourtModel />
          </div>
        </section>

        <section className="landing-players" id="players" aria-labelledby="landing-players-title" tabIndex={-1}>
          <div className="landing-wrap">
            <AppFeatureShowcase />
            <div className="landing-player-extras">
              <div className="landing-player-discovery">
                <MapPin size={22} strokeWidth={1.65} aria-hidden="true" />
                <div>
                  <h3>Find clubs and coaches</h3>
                  <p>Explore venues and approved coaches. Book through Playtomic where a club provides a booking link.</p>
                </div>
              </div>
              <img className="landing-object landing-object--racket" src={padelRacket} width="425" height="444" alt="" loading="lazy" decoding="async" />
              <SampleSchedule />
            </div>
          </div>
        </section>

        <section className="landing-wrap landing-organisers" id="organisers" aria-labelledby="landing-organisers-title" tabIndex={-1}>
          <div className="landing-organiser-intro">
            <h2 id="landing-organisers-title">Running a padel tournament?</h2>
            <p className="landing-copy">4M helps clubs and independent organisers run padel tournaments from entry to final results.</p>
            <div className="landing-organiser-actions">
              <a className="landing-enquiry" href={tournamentEnquiryUrl}>Talk to us about your tournament <ArrowRight size={17} aria-hidden="true" /></a>
              <Link className="landing-enquiry" to="/admin">Organiser sign-in <ArrowRight size={17} aria-hidden="true" /></Link>
            </div>
          </div>
          <img className="landing-object landing-object--trophy" src={padelTrophy} width="649" height="520" alt="" loading="lazy" decoding="async" />
        </section>

        <LandingRegistration />

        <section className="landing-download" id="download" aria-labelledby="landing-download-title" tabIndex={-1}>
          <div className="landing-wrap landing-download-inner">
            <div>
              <h2 id="landing-download-title">Get the 4M Padel app.</h2>
              <p className="landing-copy">Find your next tournament on iPhone or Android.</p>
              <StoreLinks />
            </div>

            <img className="landing-object landing-object--ball-can" src={padelBallCan} width="425" height="471" alt="" loading="lazy" decoding="async" />

            <aside className="landing-qr" aria-label="Download QR codes">
              <p>Scan with your phone</p>
              <div className="landing-qr-codes">
                {stores.map(({ platform, qr }) => (
                  <figure key={platform}>
                    <img src={qr} alt={`QR code for the 4M Padel ${platform} download`} width="128" height="128" />
                    <figcaption>{platform}</figcaption>
                  </figure>
                ))}
              </div>
            </aside>
          </div>
        </section>
      </main>

      <footer className="landing-wrap landing-footer" id="support" tabIndex={-1}>
        <Brand />
        <a href={`mailto:${supportEmail}`}>{supportEmail}</a>
        <a className="landing-whatsapp" href={whatsappUrl} aria-label="Contact 4M Padel on WhatsApp">
          <img src={whatsappMark} alt="" width="20" height="20" /> WhatsApp
        </a>
        <PrivacyPolicyDialog />
        <small>© {new Date().getFullYear()} 4M Padel</small>
      </footer>
    </div>
  );
}
