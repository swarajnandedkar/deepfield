import { handle } from '../../lib/api.mjs';

export default (request) => handle(request);
export const config = { path: '/api/*' };
