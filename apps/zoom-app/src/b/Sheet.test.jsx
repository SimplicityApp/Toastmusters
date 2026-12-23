import '@testing-library/jest-dom';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import Sheet from './Sheet';

function Harness({ onClose = () => {}, children }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Cards
      </button>
      <Sheet
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
        title="Cards"
        description="The card the timer shows at each colour."
      >
        {children ?? (
          <>
            <button type="button">Classic</button>
            <button type="button">Modern</button>
          </>
        )}
      </Sheet>
    </>
  );
}

const openSheet = () => fireEvent.click(screen.getByRole('button', { name: 'Cards' }));

describe('Sheet', () => {
  it('renders nothing while closed', () => {
    render(<Harness />);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('is a labelled modal dialog with its description', () => {
    render(<Harness />);
    openSheet();
    const dialog = screen.getByRole('dialog', { name: 'Cards' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(screen.getByText('The card the timer shows at each colour.')).toBeInTheDocument();
  });

  it('moves focus in when it opens, and back to the opener when it closes', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Cards' });
    opener.focus();
    openSheet();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(opener).toHaveFocus();
  });

  it('closes on Escape, on the close button and on the dimmed panel', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);

    openSheet();
    fireEvent.keyDown(document, { key: 'Escape' });
    openSheet();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    openSheet();
    fireEvent.click(screen.getByTestId('sheet-backdrop'));

    expect(onClose).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps Tab inside the sheet', () => {
    render(<Harness />);
    openSheet();
    const close = screen.getByRole('button', { name: 'Close' });
    const last = screen.getByRole('button', { name: 'Modern' });

    last.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(last).toHaveFocus();
  });

  it('keeps Tab inside the sheet when its last element is a hidden file input', () => {
    // The upload buttons in the Cards and Paste agenda sheets each keep a
    // display:none file input after them. It can never take focus, so as the
    // loop's "last" control it let Tab leave the sheet.
    render(
      <Harness>
        <button type="button">Upload a photo or file</button>
        <input type="file" className="hidden" data-testid="file" />
      </Harness>
    );
    openSheet();
    const close = screen.getByRole('button', { name: 'Close' });
    const upload = screen.getByRole('button', { name: 'Upload a photo or file' });

    upload.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(upload).toHaveFocus();
  });

  it('keeps Tab inside after a press on the sheet\'s own text', () => {
    render(<Harness />);
    openSheet();
    // What the browser focuses for a press on a title: the sheet itself.
    screen.getByRole('dialog').focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'Modern' })).toHaveFocus();

    screen.getByRole('dialog').focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
  });

  it('with a second sheet on top, only that one answers the keyboard', () => {
    const closeUnder = vi.fn();
    const closeTop = vi.fn();
    const both = (top) => (
      <>
        <Sheet open onClose={closeUnder} title="Under"><button type="button">Under it</button></Sheet>
        <Sheet open={top} onClose={closeTop} title="Top"><input aria-label="Club" /><button type="button">Save</button></Sheet>
      </>
    );
    const { rerender } = render(both(false));
    rerender(both(true));

    // Tab from a control in the middle is the browser's to move.
    const club = screen.getByRole('textbox', { name: 'Club' });
    club.focus();
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(true);
    expect(club).toHaveFocus();
    // With nothing focused, it is the top sheet that takes it back.
    club.blur();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeTop).toHaveBeenCalledTimes(1);
    expect(closeUnder).not.toHaveBeenCalled();
    rerender(both(false));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closeUnder).toHaveBeenCalledTimes(1);
  });

  it('leaves Tab alone while focus is in a window of another kind on top', () => {
    render(
      <>
        <Sheet open onClose={() => {}} title="Under"><button type="button">Under it</button></Sheet>
        <div role="dialog" aria-label="Prompt"><input aria-label="Club" /></div>
      </>
    );
    const club = screen.getByRole('textbox', { name: 'Club' });
    club.focus();
    expect(fireEvent.keyDown(document, { key: 'Tab' })).toBe(true);
    expect(club).toHaveFocus();
  });

  it('does not close for a press inside the sheet', () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    openSheet();
    fireEvent.click(screen.getByRole('button', { name: 'Classic' }));
    expect(onClose).not.toHaveBeenCalled();
  });
});
