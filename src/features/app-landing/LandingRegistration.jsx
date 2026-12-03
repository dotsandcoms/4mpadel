import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MotionConfig } from 'framer-motion';
import { ArrowRight, Building2, GraduationCap, MapPin, X } from 'lucide-react';
import ClubCreateWizard from '../../components/clubs/ClubCreateWizard.jsx';
import RegisterCoachForm from '../../components/RegisterCoachForm.jsx';
import RegisterOrganisationForm from '../../components/RegisterOrganisationForm.jsx';
import whatsappMark from './assets/whatsapp.svg';
import { getWhatsAppLink } from './whatsapp.js';
import './landing-registration.css';

const options = [
  {
    id: 'organisation',
    heading: 'Register as an organisation',
    description: 'Host padel tournaments and manage entries, draws and results with 4M.',
    action: 'Apply as an organisation',
    formTitle: 'Organisation registration',
    helpMessage: 'Hi, I’d like help registering my organisation on 4M Padel so we can host tournaments.',
    Icon: Building2,
  },
  {
    id: 'coach',
    heading: 'Register as a coach',
    description: 'Join the approved coach network so players can find you and see where you coach.',
    action: 'Apply as a coach',
    formTitle: 'Coach registration',
    helpMessage: 'Hi, I’d like help registering as a coach on 4M Padel.',
    Icon: GraduationCap,
  },
  {
    id: 'club',
    heading: 'Register a club',
    description: 'List your padel venue on 4M or claim an existing club profile to manage its details.',
    action: 'Register your club',
    formTitle: 'Club registration',
    helpMessage: 'Hi, I’d like help registering my club or claiming its existing profile on 4M Padel.',
    Icon: MapPin,
  },
];

const focusableControls = 'a[href], button, input, select, textarea, iframe, [tabindex]';

export default function LandingRegistration() {
  const [activeOption, setActiveOption] = useState(null);
  const triggerRef = useRef(null);
  const formBodyRef = useRef(null);
  const formTitleRef = useRef(null);

  const focusForm = useCallback(() => {
    formBodyRef.current.scrollTop = 0;
    formTitleRef.current.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!activeOption) return;

    const landing = triggerRef.current.closest('.app-landing');
    const trigger = triggerRef.current;
    const wasInert = landing.inert;
    landing.inert = true;
    focusForm();

    return () => {
      landing.inert = wasInert;
      trigger.focus({ preventScroll: true });
    };
  }, [activeOption, focusForm]);

  function closeForm() {
    setActiveOption(null);
  }

  function handleDialogKeyDown(event) {
    if (event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeForm();
      return;
    }
    if (event.key !== 'Tab') return;

    const controls = [...event.currentTarget.querySelectorAll(focusableControls)].filter(control =>
      control.tabIndex >= 0 && !control.matches(':disabled') &&
      control.getClientRects().length && getComputedStyle(control).visibility === 'visible',
    );
    const first = controls[0];
    const last = controls.at(-1);
    if (event.shiftKey && (event.target === first || event.target === formTitleRef.current)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && event.target === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  return (
    <section className="landing-wrap landing-registration" id="register" aria-labelledby="landing-registration-title" tabIndex={-1}>
      <h2 id="landing-registration-title">Get involved with 4M</h2>
      <div className="landing-registration-options">
        {options.map(option => (
          <section className="landing-registration-option" key={option.id}>
            <option.Icon className="landing-registration-icon" size={24} strokeWidth={1.65} aria-hidden="true" />
            <h3>{option.heading}</h3>
            <p>{option.description}</p>
            <div className="landing-registration-actions">
              <button
                className="landing-registration-action"
                type="button"
                aria-haspopup="dialog"
                onClick={event => {
                  triggerRef.current = event.currentTarget;
                  setActiveOption(option);
                }}
              >
                {option.action} <ArrowRight size={17} aria-hidden="true" />
              </button>
              <a
                className="landing-whatsapp landing-registration-help"
                href={getWhatsAppLink(option.helpMessage)}
                aria-label={`Need help with registration? Ask about ${option.formTitle.toLowerCase()} on WhatsApp.`}
              >
                <img src={whatsappMark} alt="" width="16" height="16" />
                Need help with registration?
              </a>
            </div>
          </section>
        ))}
      </div>

      {activeOption && createPortal(
        <div className="landing-registration-overlay">
          <div className="landing-registration-backdrop" aria-hidden="true" onClick={closeForm} />
          <div
            className="landing-registration-form"
            id="landing-registration-form"
            role="dialog"
            aria-modal="true"
            aria-labelledby="landing-registration-form-title"
            onKeyDown={handleDialogKeyDown}
          >
            <header className="landing-registration-form-header">
              <h3 id="landing-registration-form-title" tabIndex={-1} ref={formTitleRef}>{activeOption.formTitle}</h3>
              <button type="button" onClick={closeForm} aria-label="Close registration form">
                <X size={21} aria-hidden="true" />
              </button>
            </header>
            <div className="landing-registration-form-body" ref={formBodyRef}>
              <MotionConfig reducedMotion="user">
                {activeOption.id === 'organisation' && <RegisterOrganisationForm onClose={closeForm} onStepChange={focusForm} />}
                {activeOption.id === 'coach' && <RegisterCoachForm onClose={closeForm} onStepChange={focusForm} />}
                {activeOption.id === 'club' && <ClubCreateWizard mode="public" embedded onComplete={closeForm} onStepChange={focusForm} />}
              </MotionConfig>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
