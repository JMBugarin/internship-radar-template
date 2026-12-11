import { listings } from '../lib/routes/radar.js';
import { route } from '../lib/routes/handler.js';

export const GET = route(listings);
