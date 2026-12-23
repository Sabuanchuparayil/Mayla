'use client';

import { useEffect, useState } from 'react';
import QRCode from 'qrcode';

/** The ticket code as a QR. Rendered in the browser so the code never goes through a third party. */
export function TicketQr({ code, label }: { code: string; label: string }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    QRCode.toDataURL(code, { margin: 1, width: 192 }).then((url) => {
      if (active) setSrc(url);
    });
    return () => {
      active = false;
    };
  }, [code]);

  if (!src) return <div className="h-24 w-24 animate-pulse rounded bg-warm-200/50" />;
  // eslint-disable-next-line @next/next/no-img-element -- a data: URL, nothing to optimise
  return <img src={src} alt={label} className="h-24 w-24 rounded bg-white p-1" />;
}
