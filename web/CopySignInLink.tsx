import { useState } from 'react';

/** The link is always available to copy, including when a browser blocks automatic tabs. */
export function CopySignInLink({ url }: { url: string }) {
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setManual(false);
    } catch {
      setCopied(false);
      setManual(true);
    }
  };

  return (
    <>
      <button type="button" className="btn sm" onClick={() => void copy()}>Copy link</button>
      {copied && <span className="tm-note" role="status">Link copied</span>}
      {manual && (
        <input
          className="sign-in-link-field"
          aria-label="Sign-in link to copy"
          value={url}
          readOnly
          autoFocus
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
    </>
  );
}
