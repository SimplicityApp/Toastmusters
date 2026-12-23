import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Pause, Play } from 'lucide-react';
import clubs from '../data/clubs.json';
import { byName, clubPlace, clubUnit, countriesOf } from '../data/clubs';
import { trackEvent } from '../utils/posthog';

const CLUBS = byName(clubs);

// Filled in so the reply has what clubs.json needs, and a clear yes to being shown.
const SUGGEST_URL = `mailto:hello@toastmusters.com?subject=${encodeURIComponent('Our club on the Toastmusters globe')}&body=${encodeURIComponent(
  [
    'Club name:',
    'Club number, if you know it:',
    'City and country:',
    '',
    'You may show my club\'s name, city and country, and its district, area and club number, on www.toastmusters.com.',
    '(To correct or remove a club that is already there, delete that line and tell us what to change.)',
  ].join('\n'),
)}`;

// The page may be gone before PostHog's next batch, so these events go out at
// once, in the one kind of request that outlives it.
const LAST_WORD = { transport: 'sendBeacon', send_instantly: true };

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

function useReducedMotion() {
  const [reduced, setReduced] = useState(() => Boolean(window.matchMedia?.(REDUCED_MOTION).matches));
  useEffect(() => {
    const query = window.matchMedia?.(REDUCED_MOTION);
    if (!query?.addEventListener) return undefined;
    const onChange = () => setReduced(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

/**
 * The clubs whose members use the timer or have signed up for it: a slowly
 * turning globe, and the same clubs as a list, each with its district, area and
 * club number.
 *
 * The list is the real content. It is what a screen reader, a keyboard, a
 * browser without canvas and a visitor who asked for less motion get, and
 * index.html carries it too for no JavaScript at all. The globe is the picture
 * of it, so its code loads only once the section is near the viewport, into a
 * square that is already there: nothing on the page moves when it arrives.
 *
 * Which clubs, and how to change them: src/data/README.md.
 */
export default function ClubsSection() {
  const still = useReducedMotion();
  const top = useRef(null);
  const [Globe, setGlobe] = useState(null);
  const [failed, setFailed] = useState(() => typeof IntersectionObserver === 'undefined');
  const [paused, setPaused] = useState(false);
  const [focused, setFocused] = useState(false);
  // Open or shut by the visitor; until then, open when the list is all there is to read.
  const [listOpen, setListOpen] = useState(null);

  const fail = useCallback(() => setFailed(true), []);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const watcher = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        watcher.disconnect();
        import('./clubGlobe/ClubGlobe').then((module) => setGlobe(() => module.default), fail);
      },
      { rootMargin: '400px 0px' },
    );
    watcher.observe(top.current);
    return () => watcher.disconnect();
  }, [fail]);

  const { onInteract, onShown } = useGlobeAnalytics(top);

  // A keyboard passing through the section stops the globe. A click doesn't, and
  // ends the keyboard's hold: focus stays on what was clicked long after it.
  const onFocus = (event) => {
    if (!event.target.closest('[data-globe-pause]') && event.target.matches(':focus-visible')) setFocused(true);
  };

  const togglePause = () => {
    setPaused(!paused);
    if (!paused) onInteract('pause');
  };

  return (
    <section
      id="clubs"
      aria-label="Clubs around the world"
      onFocus={onFocus}
      onBlur={() => setFocused(false)}
      onPointerDown={() => setFocused(false)}
      className="scroll-mt-24 py-14"
    >
      <div ref={top} className={`grid items-center gap-8 ${failed ? '' : 'lg:grid-cols-[5fr_6fr] lg:gap-12'}`}>
        <div className={`text-center ${failed ? '' : 'lg:text-left'}`}>
          <h2 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight">
            Timing speeches in clubs around the world
          </h2>
          <p className="mt-4 text-lg text-stone-600">
            {CLUBS.length} clubs in {countriesOf(CLUBS).length} countries whose members use Toastmusters Timer
            or have signed up for it. There are more we haven&apos;t heard from.
          </p>
          <p className="mt-4 text-sm text-stone-600">
            <a
              href={SUGGEST_URL}
              onClick={() => trackEvent('cta_clicked', { cta: 'suggest_club', location: 'clubs', page: '/' })}
              className="inline-flex min-h-[44px] items-center font-medium text-ink underline underline-offset-4 decoration-stone-300 hover:decoration-ink transition-colors"
            >
              Add, correct or remove your club
            </a>
          </p>
        </div>
        {!failed && (
          <div className="relative mx-auto aspect-square w-full max-w-[540px]">
            {/* The ball is plain CSS, so it is there before the globe's code and
                is not painted again for every frame. */}
            <div
              aria-hidden="true"
              className="absolute inset-[8%] rounded-full shadow-[inset_0_0_0_1px_rgba(168,162,158,0.35),0_24px_48px_-24px_rgba(28,27,26,0.35)]"
              style={{ background: 'radial-gradient(circle at 36% 30%, #ffffff 0%, #fbf9f6 45%, #ece6dc 85%, #e2dacd 100%)' }}
            />
            {Globe && (
              <>
                <Globe clubs={CLUBS} held={paused || focused} still={still} onInteract={onInteract} onShown={onShown} onFail={fail} />
                {!still && (
                  <button
                    type="button"
                    data-globe-pause
                    onClick={togglePause}
                    aria-label={paused ? 'Turn the globe' : 'Pause the globe'}
                    className="absolute bottom-0 right-0 inline-flex h-11 w-11 items-center justify-center rounded-full border border-stone-300 bg-white text-ink hover:border-stone-400 hover:bg-stone-50 transition-colors"
                  >
                    {paused ? <Play className="h-4 w-4 fill-current" aria-hidden /> : <Pause className="h-4 w-4 fill-current" aria-hidden />}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <details
        open={listOpen ?? (still || failed)}
        onToggle={(event) => setListOpen(event.currentTarget.open)}
        className="group mt-8 rounded-3xl border border-stone-200 bg-white px-6 shadow-sm"
      >
        <summary
          onClick={() => { if (!(listOpen ?? (still || failed))) onInteract('list_open'); }}
          className="flex min-h-[56px] cursor-pointer list-none items-center justify-center gap-2 text-base font-semibold [&::-webkit-details-marker]:hidden"
        >
          See all {CLUBS.length} clubs as a list
          <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180 motion-reduce:transition-none" aria-hidden />
        </summary>
        <ul className="grid gap-x-8 gap-y-4 border-t border-stone-200 py-6 sm:grid-cols-2 lg:grid-cols-3">
          {CLUBS.map((club) => (
            <li key={club.number}>
              <p className="text-sm font-medium">{club.name}</p>
              <p className="text-sm text-stone-600">{clubPlace(club)}</p>
              <p className="text-sm text-stone-600">{clubUnit(club)}</p>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}

/**
 * What the section tells PostHog, none of it about the visitor:
 *
 * - `club_globe_viewed`, once, when at least 40% of it has been on screen;
 * - `club_globe_interacted` {action}, once for each action on a page view;
 * - `club_globe_labels_shown` {clubs, countries, count}, the clubs whose names
 *   the globe showed, sent together when the visitor moves on. A club counts
 *   once on a page view.
 */
function useGlobeAnalytics(top) {
  const actions = useRef(new Set());
  const waiting = useRef(new Map());
  const reported = useRef(new Set());

  const onInteract = useCallback((action) => {
    if (actions.current.has(action)) return;
    actions.current.add(action);
    trackEvent('club_globe_interacted', { action });
  }, []);

  const onShown = useCallback((shown) => {
    for (const club of shown) if (!reported.current.has(club.number)) waiting.current.set(club.number, club);
  }, []);

  useEffect(() => {
    const report = (options) => {
      const shown = [...waiting.current.values()];
      if (!shown.length) return;
      waiting.current.clear();
      shown.forEach((club) => reported.current.add(club.number));
      trackEvent('club_globe_labels_shown', { clubs: shown.map((club) => club.name), countries: countriesOf(shown), count: shown.length }, options);
    };
    const onHide = () => { if (document.hidden) report(LAST_WORD); };
    const onLeave = () => report(LAST_WORD);
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onLeave);

    let viewed = false;
    const watcher = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) report();
        else if (!viewed && entry.intersectionRatio >= 0.4) {
          viewed = true;
          trackEvent('club_globe_viewed', { clubs: CLUBS.length });
        }
      },
      { threshold: [0, 0.4] },
    );
    watcher?.observe(top.current);

    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onLeave);
      watcher?.disconnect();
      report();
    };
  }, [top]);

  return { onInteract, onShown };
}
