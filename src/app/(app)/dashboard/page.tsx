import { redirect } from 'next/navigation';

// The status dashboard is gone: "Today" lives at the top of Discover. This stays
// so old links, bookmarks and installed-PWA start URLs keep working.
export default function DashboardPage() {
  redirect('/discover');
}
