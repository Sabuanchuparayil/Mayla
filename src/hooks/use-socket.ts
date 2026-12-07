'use client';

import { useEffect, useState } from 'react';
import { io, type Socket } from 'socket.io-client';

const LOCALHOST_APP_URL = /^https?:\/\/localhost(:\d+)?$/i;

/** Prefer explicit WS URL; skip localhost baked in at Docker build time. */
function getSocketUrl(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) {
    return process.env.NEXT_PUBLIC_WS_URL;
  }
  const appUrl = process.env.NEXT_PUBLIC_APP_URL;
  if (appUrl && !LOCALHOST_APP_URL.test(appUrl)) {
    return appUrl.replace(/^http/i, 'ws');
  }
  return window.location.origin;
}

export function useSocket() {
  const [socket, setSocket] = useState<Socket | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    // The token lives 5 minutes, so it is fetched on every handshake rather than
    // once: a reconnect after a network blip or restart must not replay a stale one.
    const instance = io(getSocketUrl(), {
      path: '/socket.io',
      auth: (cb) => {
        fetch('/api/auth/socket-token', { credentials: 'include' })
          .then((r) => r.json())
          .then((body) => cb({ token: body.success ? body.data.token : '' }))
          .catch(() => cb({ token: '' }));
      },
      transports: ['websocket', 'polling'],
    });

    // Exposed once connected, so consumers attach listeners to a live socket.
    instance.on('connect', () => {
      setSocket(instance);
      setConnected(true);
    });
    instance.on('disconnect', () => setConnected(false));
    // Socket.IO does not auto-retry a handshake the server rejected; a fresh
    // token fetch on the next attempt is what recovers it.
    let retry: ReturnType<typeof setTimeout> | undefined;
    instance.on('connect_error', () => {
      if (!instance.active) retry = setTimeout(() => instance.connect(), 5000);
    });

    return () => {
      clearTimeout(retry);
      instance.disconnect();
      setSocket(null);
      setConnected(false);
    };
  }, []);

  return { socket, connected };
}
