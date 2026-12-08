/**
 * Until design B becomes everyone's panel, today's panel is the default even
 * with `new_look` on, and design B draws only on a device that chose it ("Try
 * the new look", apps/zoom-app/src/components/OldLookBanner.jsx). Specs that
 * test design B make that choice up front, as a device that tried it would.
 *
 * Only while the device has made no choice, so a test that goes back to the
 * old look keeps it across a reload.
 */
export function chooseNewLook(page) {
  return page.addInitScript(() => {
    if (!localStorage.getItem('toastmaster_new_look_choice')) {
      localStorage.setItem('toastmaster_new_look_choice', 'new');
    }
  });
}
