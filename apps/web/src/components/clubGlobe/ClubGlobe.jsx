import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { byName, clubPlace, clubUnit } from '../../data/clubs';
import { FAN_FROM_PX, clusterClubs, sharedPlace } from './globe';
import { RADIUS, createGlobeView } from './globeView';

/**
 * The globe itself, loaded only when the homepage's club section comes near
 * the viewport (ClubsSection.jsx). It fills the square it is put in.
 *
 * It is hidden from assistive tech and never takes focus: everything on it is
 * also in the section's list of clubs, which is what a keyboard or a screen
 * reader gets.
 *
 * @param {Object} props
 * @param {Object[]} props.clubs
 * @param {boolean} props.held - paused by the visitor, or by focus in the section
 * @param {boolean} props.still - never turns or pops (prefers-reduced-motion)
 * @param {(action: string) => void} props.onInteract
 * @param {(clubs: Object[]) => void} props.onShown - clubs named on screen
 * @param {() => void} props.onFail - this browser can't draw it
 */
export default function ClubGlobe({ clubs, held, still, onInteract, onShown, onFail }) {
  const stage = useRef(null);
  const canvas = useRef(null);
  const labels = useRef(new Map());
  const view = useRef(null);
  const [size, setSize] = useState(0);
  const [chosen, setOpen] = useState(null);
  const clusters = useMemo(() => (size ? clusterClubs(clubs, size * RADIUS) : []), [clubs, size]);
  // Turning a phone regroups the clubs, and the group that was open may be gone.
  const open = clusters.some(({ id }) => id === chosen?.id) ? chosen : null;

  // The view outlives renders, so it reaches the current callbacks through here.
  const callbacks = useRef({});
  callbacks.current = { onInteract, onShown, onFail };

  useEffect(() => {
    view.current = createGlobeView({
      stage: stage.current,
      canvas: canvas.current,
      labelOf: (id) => labels.current.get(id),
      onOpen: setOpen,
      onInteract: (action) => callbacks.current.onInteract(action),
      onShown: (shown) => callbacks.current.onShown(shown),
    });
    if (!view.current) {
      callbacks.current.onFail();
      return undefined;
    }
    const measure = () => setSize(stage.current.clientWidth);
    const watcher = new ResizeObserver(measure);
    watcher.observe(stage.current);
    measure();
    return () => {
      watcher.disconnect();
      view.current.destroy();
      view.current = null;
    };
  }, []);

  // Before paint: the labels are measured here, in the shape React just gave them.
  useLayoutEffect(() => {
    view.current?.update({ size, clusters, open, held, still });
  }, [size, clusters, open, held, still]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => { if (event.key === 'Escape') setOpen(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <div
      ref={stage}
      aria-hidden="true"
      data-testid="club-globe"
      className={`absolute inset-0 touch-pan-y touch-pinch-zoom select-none overflow-hidden ${open ? 'cursor-pointer' : 'cursor-grab active:cursor-grabbing'}`}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      {clusters.map(({ id, clubs: here }) => (
        <Label
          key={id}
          clubs={here}
          fan={here.length > 1 && size >= FAN_FROM_PX}
          attach={(element) => { if (element) labels.current.set(id, element); else labels.current.delete(id); }}
          data-label={id}
        />
      ))}
    </div>
  );
}

const CARD = 'rounded-xl border border-stone-200 bg-white/95 shadow-md';
const LABEL = 'pointer-events-none absolute left-0 top-0 w-max transition-opacity duration-200 motion-reduce:transition-none';

/**
 * One marker's label. Clubs that share a marker are all named, without having
 * to point at it: a card each, fanned out beside the marker (globeView.js draws
 * the lines), or one list where the stage is too narrow for that.
 */
function Label({ clubs, fan, attach, ...rest }) {
  if (fan) {
    return (
      <div ref={attach} {...rest} style={{ opacity: 0 }} className={`${LABEL} flex max-w-[13.5rem] flex-col gap-1.5`}>
        {byName(clubs).map((club) => (
          <div key={club.number} data-card className={`${CARD} px-2.5 py-1.5`}>
            <ClubLines club={club} />
          </div>
        ))}
      </div>
    );
  }
  return (
    <div ref={attach} {...rest} style={{ opacity: 0 }} className={`${LABEL} ${CARD} max-w-[12.5rem] max-[359px]:max-w-[11rem] px-3 py-2 text-center [text-wrap:balance] sm:max-w-[15rem]`}>
      {clubs.length === 1 ? <ClubLines club={clubs[0]} /> : (
        <>
          <p className="text-sm font-semibold leading-tight text-ink">{clubs.length} clubs</p>
          <p className="mt-0.5 text-xs text-stone-600">{sharedPlace(clubs)}</p>
          <ul className="mt-1.5 space-y-1 border-t border-stone-200 pt-1.5 text-left text-xs leading-tight text-ink [text-wrap:wrap]">
            {byName(clubs).map((club) => (
              <li key={club.number}>{club.name}</li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function ClubLines({ club }) {
  return (
    <>
      <p className="text-[13px] font-semibold leading-tight text-ink">{club.name}</p>
      <p className="mt-0.5 text-[11px] leading-snug text-stone-600">{clubPlace(club)}</p>
      <p className="text-[11px] leading-snug text-stone-600">{clubUnit(club, { short: true })}</p>
    </>
  );
}
