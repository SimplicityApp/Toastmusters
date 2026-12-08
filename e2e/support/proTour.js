/**
 * The Pro tour starts by itself, once, on a device that has Pro and has opened
 * the app before (apps/zoom-app/src/hooks/useProTourAutoStart.js), and dims
 * the panel while it runs. Specs that test something else on a Pro device mark
 * it as already seen, so it never lands on the controls they click.
 * e2e/zoom.pro-help.spec.js tests the tour itself.
 */
export function skipProTour(page) {
  return page.addInitScript(() => {
    localStorage.setItem('toastmaster_pro_tour_started', '1');
  });
}
