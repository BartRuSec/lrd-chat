import type { LRDChatAPI } from './types';

declare global {
  interface Window {
    electron?: LRDChatAPI;
  }
}

export {};
