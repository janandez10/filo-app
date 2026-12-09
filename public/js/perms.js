/** Microphone, camera, location and storage permissions — native Android prompts in the app, browser prompts on the web. */
const bridge = () => window.LudoApp;
export const inApp = () => typeof bridge()?.permissionStatus === 'function';
/** The installed app is older than the one that can ask for permissions. */
export const appNeedsUpdate = () => !!bridge() && !inApp();

export const KINDS = [
  { id: 'mic', icon: '🎤', name: 'Microphone', why: 'Voice and video messages' },
  { id: 'camera', icon: '📷', name: 'Camera', why: 'Take photos and record video messages' },
  { id: 'location', icon: '📍', name: 'Location', why: 'Share where you are in a chat' },
  { id: 'storage', icon: '🗂️', name: 'Photos, videos & files', why: 'Send pictures, videos and audio from your phone' },
];

export async function status() {
  if (inApp()) { try { return JSON.parse(bridge().permissionStatus()); } catch { /* fall through */ } }
  const out = { mic: null, camera: null, location: null, storage: true };
  const map = { mic: 'microphone', camera: 'camera', location: 'geolocation' };
  for (const [k, name] of Object.entries(map)) {
    try { out[k] = (await navigator.permissions.query({ name })).state === 'granted'; } catch { out[k] = null; }
  }
  return out;
}

export function ask(kind) {
  if (inApp()) {
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(false), 90_000);
      window.__llPerm = (k, ok) => { if (k === kind) { clearTimeout(t); resolve(!!ok); } };
      bridge().requestPermission(kind);
    });
  }
  return (async () => {
    try {
      if (kind === 'mic' || kind === 'camera') {
        const s = await navigator.mediaDevices.getUserMedia(kind === 'mic' ? { audio: true } : { video: true });
        s.getTracks().forEach((t) => t.stop());
        return true;
      }
      if (kind === 'location') {
        return await new Promise((res) => navigator.geolocation.getCurrentPosition(() => res(true), () => res(false), { timeout: 15000 }));
      }
      return true; // storage: the file picker needs no permission in a browser
    } catch { return false; }
  })();
}

export const openSettings = () => bridge()?.openAppSettings?.();
