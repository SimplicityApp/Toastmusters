import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ToastProvider } from '../context/ToastContext';
import { removeOwnBackground } from '../utils/zoomSdk';
import OwnBackgroundPicker from './OwnBackgroundPicker';

vi.mock('../utils/zoomSdk', () => ({
  notifyOwnBackgroundChanged: vi.fn(),
  applyOwnBackground: vi.fn(),
  removeOwnBackground: vi.fn(),
}));

vi.mock('@toastmaster-timer/shared', () => ({
  fileToCardBlob: vi.fn(),
  hasOwnBackground: () => true,
  getOwnBackgroundUrl: () => 'blob:own-background',
  saveOwnBackground: vi.fn(),
  clearOwnBackground: vi.fn().mockResolvedValue(undefined),
  initCardImages: vi.fn().mockResolvedValue(undefined),
}));

describe('OwnBackgroundPicker', () => {
  beforeEach(() => vi.clearAllMocks());

  // Zoom asks before a background comes off, so the setting can be gone while
  // the video still shows it.
  it.each([
    ['removed', /your video is back to your camera/],
    ['declined', /needs your confirmation/],
    ['unanswered', /still waiting for your answer/],
  ])('says what became of the video when the removal is %s', async (outcome, message) => {
    removeOwnBackground.mockResolvedValue(outcome);
    render(<ToastProvider><OwnBackgroundPicker /></ToastProvider>);

    fireEvent.click(await screen.findByRole('button', { name: 'Remove my background' }));

    expect(await screen.findByText(message)).toBeTruthy();
  });
});
