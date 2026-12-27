import { listingsOrBusiness } from '../lib/routes/business.js';
import { route } from '../lib/routes/handler.js';

export const GET = route(listingsOrBusiness);
