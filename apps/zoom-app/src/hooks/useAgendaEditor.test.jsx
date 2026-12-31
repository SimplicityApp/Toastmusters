import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { DEFAULT_ROLE_RULES } from '@toastmaster-timer/shared';
import { ToastProvider } from '../context/ToastContext';
import { TimerProvider } from '../context/TimerContext';
import { trackEvent } from '../utils/posthog';
import { useAgendaEditor } from './useAgendaEditor';

// Stubbed rather than imported: the real module pulls in @zoom/appssdk, which
// hangs vitest under jsdom.
vi.mock('../utils/zoomSdk', () => ({
  applyOverlay: vi.fn(),
  removeOverlay: vi.fn(),
  getBackgroundUrl: vi.fn((color) => `/backgrounds/${color}.png`),
  isOverlayActive: vi.fn(() => false),
  getOverlayMode: vi.fn(() => 'card'),
  isVideoOverlayMode: vi.fn(() => false),
  setOverlayTimeLabel: vi.fn(),
  OVERLAY_MODE_CARD: 'card',
}));
vi.mock('../utils/posthog', () => ({ trackEvent: vi.fn() }));

function wrapper({ children }) {
  return (
    <ToastProvider>
      <TimerProvider>{children}</TimerProvider>
    </ToastProvider>
  );
}

const row = (id, name) => ({ id, name, role: 'Ice Breaker', rules: DEFAULT_ROLE_RULES['Ice Breaker'], completed: false });

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('toastmaster_agenda', JSON.stringify([row('a', 'Ana'), row('b', 'Ben')]));
  vi.clearAllMocks();
});

describe('analytics for agenda rows', () => {
  it('a reordered row sends where it moved, never whose it is', () => {
    const { result } = renderHook(() => useAgendaEditor(), { wrapper });

    act(() => result.current.handleDragEnd({ active: { id: 'a' }, over: { id: 'b' } }));

    expect(result.current.agenda.map((item) => item.name)).toEqual(['Ben', 'Ana']);
    expect(trackEvent).toHaveBeenCalledWith('agenda_reordered', { old_index: 0, new_index: 1 });
  });

  it('a loaded row sends its role, never whose it is', () => {
    const { result } = renderHook(() => useAgendaEditor(), { wrapper });

    act(() => result.current.handleSpeakerClick(result.current.agenda[0]));

    expect(trackEvent).toHaveBeenCalledWith('speaker_loaded_from_agenda', { role: 'Ice Breaker' });
  });
});
