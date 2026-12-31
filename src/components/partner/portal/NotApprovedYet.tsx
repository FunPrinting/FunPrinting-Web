import { Clock } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** Orders and messages open once an admin approves the shop. */
export function NotApprovedYet({ what }: { what: string }) {
  return (
    <Alert className="border-warning/30 bg-warning/5">
      <Clock className="text-warning" />
      <AlertTitle>{what} open once your shop is approved</AlertTitle>
      <AlertDescription>We check your shop details and payout account, then email you. Meanwhile you can set up your shop and install the Partner app.</AlertDescription>
    </Alert>
  );
}
