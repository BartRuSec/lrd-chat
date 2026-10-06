// Test double for `utils/eventsChannel`. The module is mocked globally in
// `setup.ts`; a test installs the backend API surface it needs with
// `setEventsChannel({...})` instead of touching `window.electron`.
let channel: object = {};

export const setEventsChannel = (api: object): void => {
  channel = api;
};

export const currentEventsChannel = (): never => channel as never;
