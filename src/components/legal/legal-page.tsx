import Link from 'next/link';
import { MaylaIcon } from '@/components/ui/mayla-icon';

/** Shared frame for the public policy pages: readable width, a way home, a way to the sibling page. */
export function LegalPage({ title, intro, children }: { title: string; intro: string; children: React.ReactNode }) {
  return (
    <div className="min-h-screen" style={{ background: 'var(--gradient-warm)' }}>
      <header className="border-b border-card-border">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between px-5">
          <Link href="/" className="flex items-center gap-2">
            <MaylaIcon className="h-8 w-8 text-primary" />
            <span className="font-[family-name:var(--font-amaranth)] text-xl font-bold gradient-text">mayla</span>
          </Link>
          <nav aria-label="Policies" className="flex gap-4 text-sm text-muted-foreground">
            <Link href="/safety" className="hover:text-foreground">Safety</Link>
            <Link href="/privacy" className="hover:text-foreground">Privacy</Link>
          </nav>
        </div>
      </header>
      <main id="main-content" className="mx-auto max-w-3xl px-5 py-10">
        <h1 className="font-[family-name:var(--font-playfair)] text-3xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-3 text-muted-foreground">{intro}</p>
        <div className="mt-8 space-y-8 [&_h2]:font-[family-name:var(--font-playfair)] [&_h2]:text-xl [&_h2]:font-semibold [&_li]:mt-2 [&_p]:mt-2 [&_p]:leading-relaxed [&_ul]:mt-2 [&_ul]:list-disc [&_ul]:pl-5">
          {children}
        </div>
      </main>
    </div>
  );
}
