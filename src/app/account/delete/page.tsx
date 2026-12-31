import type { Metadata } from 'next';
import Link from 'next/link';
import { ContactBlock, LegalPage, LegalSection } from '@/components/legal/LegalPage';
import { generateMetadata as generateSEOMetadata } from '@/lib/seo';

export const metadata: Metadata = generateSEOMetadata({
  title: 'Delete your account - Fun Printing',
  description: 'How to delete your Fun Printing account or print shop, what is deleted and what is kept.',
  keywords: 'delete account, account deletion, fun printing',
  url: '/account/delete',
});

const SECTIONS = [
  { id: 'app', title: 'In the app' },
  { id: 'web', title: 'On the website' },
  { id: 'deleted', title: 'What is deleted' },
  { id: 'kept', title: 'What is kept' },
  { id: 'shops', title: 'Print shops' },
  { id: 'help', title: 'Help' },
];

/** Public page required by Google Play's account deletion policy (docs/ACCOUNT_DELETION.md). No sign-in needed. */
export default function DeleteAccountPage() {
  return (
    <LegalPage title="Delete your account" intro="You can delete your Fun Printing account at any time, in the app or on the website. Deletion is permanent and happens at once." sections={SECTIONS}>
      <LegalSection id="app" n={1} title="In the app">
        <ul>
          <li><strong>FunPrinting app:</strong> open <em>Profile</em>, tap <em>Delete account</em>, type DELETE and confirm.</li>
          <li><strong>FunPrinting Partner app:</strong> open <em>Settings</em>, go to <em>Danger zone</em>. Choose <em>Delete shop</em> (keeps your account) or <em>Delete my whole account</em>.</li>
        </ul>
      </LegalSection>
      <LegalSection id="web" n={2} title="On the website">
        <p>Sign in, open your <Link href="/profile">profile</Link>, choose <em>Delete my account</em>, type DELETE and confirm. Shop owners can also do it from <em>Settings</em> on the <Link href="/partner/dashboard">partner dashboard</Link>.</p>
        <p>If you have a paid order that is still being printed or delivered, finish it first (or ask the shop to cancel and refund it).</p>
      </LegalSection>
      <LegalSection id="deleted" n={3} title="What is deleted">
        <ul>
          <li>your account: name, email, phone number, password and profile picture;</li>
          <li>all sign-ins and app sessions on every device, and notification tokens;</li>
          <li>your chats with print shops;</li>
          <li>templates you created, and payout details (UPI ID, bank account);</li>
          <li>files you uploaded for finished orders.</li>
        </ul>
      </LegalSection>
      <LegalSection id="kept" n={4} title="What is kept">
        <p>Indian tax law (GST) requires us to keep invoices and payment records for 6 years (72 months). We keep your past orders and payments for that time with your name, email, phone number and delivery address removed. What stays is the order number, date, items, amounts, payment reference and the shop.</p>
        <p>Short technical logs (without your email) may be kept for up to 90 days for security.</p>
        <p>Documents made from templates are deleted automatically about a day after they are made, or after your print order is finished.</p>
      </LegalSection>
      <LegalSection id="shops" n={5} title="Print shops">
        <p>Deleting a shop closes it for good: it stops taking orders, its QR codes stop working, every partner device is signed out and the team loses access. The owner’s name, phone numbers, address and payout details are removed. The shop name stays on past orders. A deleted shop cannot be restored, but you can register a new one later with the same account.</p>
        <p>Team members can leave a shop from the <em>Team</em> card, or delete their whole account.</p>
      </LegalSection>
      <LegalSection id="help" n={6} title="Help">
        <p>If you can’t sign in or need help deleting your account, contact us from the email address on your account:</p>
        <ContactBlock />
      </LegalSection>
    </LegalPage>
  );
}
