import { registerNotifySubscribers } from './notifySubscribers.js';
import { registerSheetsSubscribers } from './sheetsSubscribers.js';

export function registerRoutes() {
  registerNotifySubscribers();
  registerSheetsSubscribers();
}

export default registerRoutes;
