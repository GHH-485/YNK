import { useSyncExternalStore } from 'react';

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
}

let installPrompt: InstallPrompt | null = null;
const listeners = new Set<() => void>();

function setPrompt(prompt: InstallPrompt | null) {
  installPrompt = prompt;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function setupPwa() {
  if (!import.meta.env.PROD || !window.isSecureContext) return;

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    setPrompt(event as InstallPrompt);
  });
  window.addEventListener('appinstalled', () => setPrompt(null));

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' }).catch(() => {
        // Signing in and using YNK still work if a browser blocks workers.
      });
    }, { once: true });
  }
}

export function usePwaInstall() {
  const prompt = useSyncExternalStore(subscribe, () => installPrompt);
  const standalone = matchMedia('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const safari = /Version\/[^ ]+.*Safari\//.test(navigator.userAgent);

  return {
    canInstall: !standalone && !!prompt,
    showAppleTip: import.meta.env.PROD && !standalone && appleMobile && safari,
    install: async () => {
      if (!prompt) return;
      setPrompt(null);
      await prompt.prompt().catch(() => {});
    },
  };
}
