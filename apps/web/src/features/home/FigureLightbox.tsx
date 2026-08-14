/**
 * Full-screen viewer for landing-page media — an architecture figure, or the
 * product walkthrough video.
 *
 * The diagrams are 1000×660 with labels set at 7–9px. Inside the page's 1040px
 * band they render at roughly 810px wide, which puts that text near 6px — this
 * is the escape hatch that makes them readable. The walkthrough has the same
 * problem in a different key: a 5m50s screencast is unwatchable in a 466px hero
 * box.
 *
 * Pass `children` to supply your own media body (the video case); pass `src`/`alt`
 * to get the default <img> body. Everything else — Escape, backdrop dismissal,
 * focus round-trip, scroll lock — is shared, which is the whole reason the video
 * overlay reuses this instead of re-deriving those four behaviours.
 *
 * Written from scratch rather than reusing Modal.tsx or ExploreModal: both style
 * themselves from global class names in the legacy sheet, and ds.css re-skins
 * their panels but NOT their backdrops. Reusing either would paint the legacy
 * cream backdrop (rgba(40,30,15,.35)) over a cool-grey DS page, and would put
 * global classes inside DsScope, which the DS boundary forbids — see
 * ds/DsScope.tsx. So: no class names, inline DS tokens, same as HomePage.
 *
 * Deliberately not a portal. `.glamli-ds` sets no transform/filter/contain, so
 * it never becomes a containing block and `position: fixed` already resolves
 * against the viewport. A portal would move this out of the scope and leave
 * every var() below unresolved — DsScope's own docs note it keeps DS tokens off
 * portal ancestors.
 *
 * No zoom or pan: fit-to-viewport is enough to read these, and the controls
 * would be a lot of state (clamping, wheel, pinch) for a page that has three
 * static images.
 */
import { type CSSProperties, type ReactNode, useEffect, useId, useRef } from "react";

export interface FigureLightboxProps {
  /** Image source for the default <img> body. Ignored when `children` is given. */
  src?: string;
  alt?: string;
  /** Figure title — shown in the header bar and names the dialog. */
  title: string;
  /** Custom media body, replacing the default <img>. Used for the video. */
  children?: ReactNode;
  onClose: () => void;
}

/**
 * The one raw colour on the page. The DS ships no overlay/scrim token (it has a
 * single shadow and no elevation scale), so this is --ink at 58% rather than an
 * invented token.
 */
const SCRIM = "rgba(22, 35, 44, .58)";

const backdrop: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 200, // clears the page's sticky nav (10) and the legacy sheet's max (100)
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "var(--space-5)",
  background: SCRIM,
};

const panel: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  /*
   * Take the room that's there. The figures are 1000×660, so on a short, wide
   * window height is what binds — leaving the panel narrow would cap the image
   * well below the available width and barely enlarge it at all.
   *
   * `height` is definite, not `maxHeight`: the image body is a flex child that
   * sizes its <img> with height:100%, and a percentage height only resolves
   * against a parent with a definite height. With max-height alone the image
   * overflows and pushes the header bar off screen.
   */
  width: "100%",
  height: "100%",
  maxWidth: "min(1400px, 96vw)",
  background: "var(--paper)",
  border: "1px solid var(--line)",
  borderRadius: "var(--radius-md)",
  boxShadow: "var(--shadow)",
  overflow: "hidden",
};

export function FigureLightbox({ src, alt, title, children, onClose }: FigureLightboxProps) {
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  /**
   * Move focus in, and put it back where it came from on close — so keyboard
   * users land on the enlarge button they pressed rather than at the top of the
   * document. Neither existing modal in this app does this; new code should.
   *
   * No focus trap: the dialog holds exactly one focusable control, so there is
   * nothing to cycle between.
   */
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => opener?.focus?.();
  }, []);

  /**
   * Freeze the page behind the overlay. The scrolling element is the DsScope
   * wrapper, not <body> — #root is height:100vh/overflow:hidden — so the usual
   * `document.body.style.overflow` lock would silently do nothing here.
   */
  useEffect(() => {
    const scope = document.querySelector<HTMLElement>(".glamli-ds");
    if (!scope) return;
    const previous = scope.style.overflow;
    scope.style.overflow = "hidden";
    return () => {
      scope.style.overflow = previous;
    };
  }, []);

  return (
    <div
      role="presentation"
      style={backdrop}
      // mousedown rather than click, matching components/Modal.tsx: a drag that
      // starts on the image and releases over the backdrop should not close.
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby={titleId} style={panel}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "var(--space-4)",
            padding: "12px 12px 12px 20px",
            borderBottom: "1px solid var(--line)",
          }}
        >
          <p
            id={titleId}
            style={{
              margin: 0,
              fontSize: "var(--text-support-size)",
              fontWeight: "var(--weight-semibold)",
              color: "var(--ink)",
            }}
          >
            {title}
          </p>
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            onClick={onClose}
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 32,
              height: 32,
              flexShrink: 0,
              padding: 0,
              border: "1px solid var(--line)",
              borderRadius: "var(--radius-sm)",
              background: "var(--paper)",
              color: "var(--ink-muted)",
              font: "inherit",
              fontSize: 16,
              lineHeight: 1,
              cursor: "pointer",
            }}
          >
            <span aria-hidden="true">×</span>
          </button>
        </div>

        <div
          style={{
            // `minHeight: 0` lets this flex child actually shrink, so the image's
            // own max-height (100%) resolves against the panel rather than
            // overflowing it.
            flex: 1,
            minHeight: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "var(--space-4)",
            background: "var(--paper)",
          }}
        >
          {children ?? (
            <img
              src={src}
              alt={alt}
              style={{
                display: "block",
                /*
                 * Fill the box and let object-fit preserve the aspect ratio, so
                 * the diagram grows to whichever axis binds first.
                 *
                 * `width/height: auto` would stop at the SVG's own width="1000"
                 * height="660" attributes — which is smaller than the space
                 * available here, and the whole point is to get past that.
                 * Upscaling is safe: it is vector, so the 7px labels stay crisp.
                 */
                width: "100%",
                height: "100%",
                objectFit: "contain",
              }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
