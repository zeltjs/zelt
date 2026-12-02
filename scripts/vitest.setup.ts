import { enableAsyncContext as enableBuiltAsyncContext } from '../packages/core/dist/async-context/index.js';
import { enableAsyncContext as enableSourceAsyncContext } from '../packages/core/src/async-context';

// Provides ALS like the Node adapters do. Each app still runs with the context
// mode it declares, so portable suites declare contextMode: 'sync' on createApp.
enableSourceAsyncContext();
enableBuiltAsyncContext();
