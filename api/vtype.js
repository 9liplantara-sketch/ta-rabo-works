import { withCors } from '../lib/http.js';
import { handleVtypeRequest } from '../lib/vtype-handler.js';

export default withCors(handleVtypeRequest);
