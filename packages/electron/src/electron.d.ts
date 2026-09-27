import type { LRDChatAPI } from './preload';

declare global {
  interface Window {
    electron?: LRDChatAPI;
  }
}

export {};
