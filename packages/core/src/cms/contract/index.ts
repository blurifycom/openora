import { pageContract } from './page.js';
import { configurationContract } from './configuration.js';
import { imageContract } from './image.js';
import { scheduleContract } from './schedule.js';

export * from './shared.js';
export { BANNER_IMAGE_COUNT_BOUNDS } from '@openora/core/contracts';
export * from './agent-tools.js';
export * from './page.js';
export * from './image.js';
export * from './configuration.js';
export * from './schedule.js';

export const cmsContract = {
  ...pageContract,
  ...configurationContract,
  ...imageContract,
  ...scheduleContract,
};
