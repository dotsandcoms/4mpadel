import { useId, useRef } from 'react';
import { X } from 'lucide-react';
import PrivacyPolicyContent from '../../components/PrivacyPolicyContent.jsx';

export default function PrivacyPolicyDialog() {
  const titleId = useId();
  const dialogRef = useRef(null);
  const triggerRef = useRef(null);

  function openPolicy() {
    const dialog = dialogRef.current;
    if (dialog.open) return;
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  return (
    <>
      <button className="landing-privacy-trigger" type="button" ref={triggerRef} aria-haspopup="dialog" onClick={openPolicy}>
        Privacy policy
      </button>
      <dialog
        className="landing-privacy-dialog"
        ref={dialogRef}
        aria-labelledby={titleId}
        onClose={() => triggerRef.current?.focus({ preventScroll: true })}
        onClick={event => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <header className="landing-privacy-dialog__header">
          <h2 id={titleId}>Privacy Policy</h2>
          <button type="button" aria-label="Close privacy policy" onClick={() => dialogRef.current.close()}>
            <X size={23} aria-hidden="true" />
          </button>
        </header>
        <div className="landing-privacy-dialog__copy">
          <PrivacyPolicyContent inDialog />
        </div>
      </dialog>
    </>
  );
}
