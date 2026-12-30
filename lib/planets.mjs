// Planet hunting: TESS light curves for a star and the catalogues of known planets and candidates.
// Endpoints defined here are picked up by lib/api.mjs. See the note above `raw` there for the three kinds.

/** JSON endpoints: name -> async (searchParams) => [body, maxAgeSeconds, status?]. Throw BadRequest (lib/util.mjs) for bad input. */
export const routes = {};
/** Binary endpoints: name -> async (searchParams, request) => Response. */
export const raw = {};
/** Health checks for the Sources page: id -> async () => anything; throw if the service is down. */
export const checks = {};
