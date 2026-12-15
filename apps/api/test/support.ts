import { captureLogger as capture } from '@peepo/testkit';

export { freePort, integrationEnv, startProcess, tcpProxy, waitFor } from '@peepo/testkit';

export const APP_ORIGIN = 'http://localhost:3000';

export const captureLogger = () => capture('api-test');
