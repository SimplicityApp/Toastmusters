// Node resolve hook for the Playwright run: `cloudflare:workers` only exists
// inside workerd, so a spec that loads the Worker (zoom.meeting-polls) gets the
// same stand-in vitest aliases in worker/vitest.config.js.
const STUB = new URL('../../worker/test-stubs/cloudflare-workers.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'cloudflare:workers') return { url: STUB, shortCircuit: true };
  return nextResolve(specifier, context);
}
