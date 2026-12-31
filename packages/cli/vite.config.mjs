import { packageTasksConfig } from '../../scripts/vite-tasks.mjs';

export default packageTasksConfig({ build: 'tsdown && node ./scripts/copy-studio-ui.mjs' });
