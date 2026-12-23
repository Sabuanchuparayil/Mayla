import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/legal-page';

export const metadata: Metadata = {
  title: 'Privacy — Mayla',
  description: 'What Mayla collects, where it is kept, and how to see or erase it.',
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy"
      intro="What we hold about you, where it lives, and how to take it back."
    >
      <section>
        <h2>What we collect</h2>
        <ul>
          <li>Account details: your name, email or phone number, and password (stored hashed).</li>
          <li>Your profile: photos, date of birth, gender, nationality, languages, city, and what you choose to add.</li>
          <li>What you do in the app: swipes, matches, messages, blocks, reports, purchases.</li>
          <li>Your location, only to show you people nearby. You can pause your profile or hide from people in your contacts.</li>
          <li>A verification selfie, used once to compare with your profile photo.</li>
        </ul>
      </section>

      <section>
        <h2>Your verification selfie</h2>
        <p>
          It is compared with your profile photo and then deleted, whether or not the check passes.
          We keep only whether you are verified. It is never shown to other members.
        </p>
      </section>

      <section>
        <h2>Where it is kept</h2>
        <p>
          Photos are stored in Amazon S3 in the United Arab Emirates (AWS Middle East – UAE
          region), so your data stays in the Gulf. The database and chat storage run on our own
          servers. Messages are protected in transit and at rest on our servers, but they are{' '}
          <strong>not</strong> end-to-end encrypted: we can read them if we must investigate a
          report.
        </p>
        <p>
          Encrypted backups of our database are also kept in a second Amazon region outside the
          Gulf, so that a regional outage or disaster cannot take your data with it. Those copies
          are a transfer of your personal data to another country, made under contract with our
          provider and protected with encryption keys we control; they are used only to restore
          the service, and they expire after 30 days.
        </p>
      </section>

      <section>
        <h2>Seeing and erasing your data</h2>
        <ul>
          <li>
            <strong>Download it:</strong> Settings → Export my data gives you a file with your account,
            profile, matches, swipes, purchases and the messages you sent.
          </li>
          <li>
            <strong>Erase it:</strong> Settings → Delete account removes your profile, matches, purchases
            records and photos from our storage, and the messages you sent. It cannot be undone.
            What you wrote to someone disappears from their chat too.
          </li>
        </ul>
        <p>
          Payments are handled by Stripe; we never see or store your card number. Stripe keeps its own
          records as the law requires.
        </p>
      </section>

      <section>
        <h2>Who we share it with</h2>
        <p>
          Other members see your profile as you filled it in. Service providers process data for us
          (hosting, payments, push notifications, face matching). We do not sell your data and we do
          not show ads.
        </p>
      </section>
    </LegalPage>
  );
}
