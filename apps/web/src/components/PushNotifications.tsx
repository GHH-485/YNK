import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { webPush } from '../lib/api';
import { usePwaInstall } from '../lib/pwa';
import { Button } from './ui';

const results = {
  sent: 'Test notification sent to this device.',
  expired: 'This subscription expired. Enable web push again to reconnect.',
  missing: 'This device is no longer registered. Enable web push to reconnect.',
  failed: 'The push provider could not accept this notification. Try again later.',
  disabled: 'Your server administrator needs to configure web push.',
};

export function PushNotifications() {
  const { showAppleTip } = usePwaInstall();
  const supported = window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  const [permission, setPermission] = useState(supported ? Notification.permission : 'default');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const device = useQuery({
    queryKey: ['web-push-device'],
    enabled: supported,
    queryFn: async () => {
      const [config, registration] = await Promise.all([webPush.key(), navigator.serviceWorker.getRegistration()]);
      const subscription = await registration?.pushManager.getSubscription() ?? null;
      const status = subscription ? await webPush.status(subscription.endpoint) : { subscribed: false };
      return { publicKey: config.publicKey, subscription, registered: status.subscribed };
    },
  });
  const { publicKey, subscription, registered } = device.data ?? {};

  useEffect(() => {
    if (!supported) return;
    const refresh = () => setPermission(Notification.permission);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [supported]);

  async function operate(action: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Could not update web push. Try again.'); }
    finally { await device.refetch(); setBusy(false); }
  }

  async function enable() {
    if (!publicKey) return;
    const allowed = await Notification.requestPermission();
    setPermission(allowed);
    if (allowed !== 'granted') return;
    const registration = await navigator.serviceWorker.getRegistration();
    if (!registration?.active) throw new Error('YNK is still getting ready. Reload the app and try again.');
    const applicationServerKey = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    let current = await registration.pushManager.getSubscription();
    const previous = current?.options.applicationServerKey;
    if (current && previous && new Uint8Array(previous).some((byte, index) => byte !== applicationServerKey[index])) {
      await webPush.remove(current.endpoint);
      await current.unsubscribe();
      current = null;
    }
    const next = current ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
    try { await webPush.save(next); }
    catch (err) {
      if (!current) await next.unsubscribe().catch(() => {});
      throw err;
    }
    setMessage('Web push is enabled on this device.');
  }

  async function disable() {
    if (!subscription) return;
    await webPush.remove(subscription.endpoint);
    await subscription.unsubscribe();
    setMessage('Web push is disabled on this device.');
  }

  async function test() {
    if (!subscription) return;
    const { result } = await webPush.test(subscription.endpoint);
    if (result === 'expired' || result === 'missing') await subscription.unsubscribe().catch(() => {});
    setMessage(results[result]);
  }

  return <section className="space-y-2 rounded-xl border border-line bg-surface p-3" aria-label="Web push notifications">
    <h2 className="text-sm font-semibold">Web push</h2>
    <p className="text-xs text-muted">Get workspace notifications on this device even when YNK is closed.</p>
    {showAppleTip && <p className="text-xs text-muted">On iPhone or iPad, tap Share, then Add to Home Screen. Open YNK from the Home Screen to enable web push.</p>}
    {!supported ? <p className="text-xs text-muted">Web push is unavailable in this browser view. Use a supported browser over HTTPS or localhost.</p> : <>
      <p className="text-xs text-muted">Browser permission {permission === 'default' ? 'not requested' : permission} · {device.isPending ? 'Checking device…' : registered ? 'Device registered' : 'Device not registered'}</p>
      {device.isError && <p role="status" className="text-xs text-muted">Could not check web push status. <button className="text-brand" onClick={() => void device.refetch()}>Try again</button></p>}
      {device.isSuccess && !publicKey && <p className="text-xs text-muted">{results.disabled}</p>}
      {permission === 'denied' && <p className="text-xs text-muted">Allow notifications in your browser’s site settings, then return here.</p>}
      <div className="flex flex-wrap gap-2">
        {subscription && <Button disabled={busy} onClick={() => void operate(disable)}>Disable web push</Button>}
        {!registered && publicKey && <Button variant="primary" disabled={busy || permission === 'denied'} onClick={() => void operate(enable)}>Enable web push</Button>}
        {registered && publicKey && <Button disabled={busy || permission !== 'granted'} onClick={() => void operate(test)}>Send test notification</Button>}
      </div>
    </>}
    {message && <p className="text-xs text-muted" role="status">{message}</p>}
  </section>;
}
