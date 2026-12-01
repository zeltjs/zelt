import { onCloudflareWorkers } from '@zeltjs/adapter-cloudflare-workers';
import { enableAsyncContext } from '@zeltjs/core/async-context';

import { app } from './app';

enableAsyncContext();
const cfApp = await onCloudflareWorkers(app);

export default {
  fetch: cfApp.http.fetch,
};
