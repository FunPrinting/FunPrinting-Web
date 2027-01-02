'use client';

import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Banknote,
  Building2,
  CheckCircle2,
  Download,
  ExternalLink,
  FileImage,
  FileText,
  File as FileIcon,
  Loader2,
  MapPin,
  Package,
  Printer,
  QrCode,
  Truck,
  User,
} from 'lucide-react';
import { formatDate, getDefaultExpectedDate } from '@/lib/dates';
import { cn } from '@/lib/utils';
import { resolvePreviewKind } from '@/lib/order/preview';
import { OrderChatCard } from '@/components/chat/OrderChatCard';
import { DocumentPreview } from '@/components/order/DocumentPreview';
import { GetThere } from '@/components/maps/GetThere';
import { fromGeoJson } from '@/lib/maps/helpers';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { OrderProgress, StatusBadge } from '@/components/orders/OrderStatus';

export interface OrderDetailViewProps {
  order: any;
  mode?: 'admin' | 'user';
  isShipping?: boolean;
  scanQr?: boolean;
  onOrderUpdated?: (updated: any) => void;
  /** Admin only: books the courier for a courier delivery. */
  onShipOrder?: () => void;
}

type ColorMode = 'color' | 'bw' | 'mixed';
type PaperSize = 'A4' | 'A3';
type SidedMode = 'single' | 'double';
interface PageColors { colorPages: number[]; bwPages: number[] }
interface OrderFile {
  url: string;
  name: string;
  type: string;
  pageSize: PaperSize;
  color: ColorMode;
  sided: SidedMode;
  copies: number;
  pages?: number;
  amount?: number;
  service?: string;
  pageColors?: PageColors;
}

const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml',
  pdf: 'application/pdf',
  doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain', rtf: 'application/rtf',
};

function guessType(url: string, name: string) {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? url.toLowerCase().match(/\.([a-z0-9]+)(\?|$)/)?.[1];
  return (ext && MIME[ext]) || 'application/octet-stream';
}

const colorLabel = (c?: string) => (c === 'color' ? 'Colour' : c === 'mixed' ? 'Mixed' : 'B&W');
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Our own streaming endpoint: checks access and only serves files from our storage. */
function viewerUrl(url: string, orderId: string, name: string) {
  return `/api/admin/pdf-viewer?url=${encodeURIComponent(url)}&orderId=${encodeURIComponent(orderId)}&filename=${encodeURIComponent(name)}`;
}

/** Normalises the legacy single-file fields and the per-file option arrays into one list. */
function filesOf(order: any): OrderFile[] {
  const urls: string[] = Array.isArray(order.fileURLs) && order.fileURLs.length ? order.fileURLs : order.fileURL ? [order.fileURL] : [];
  const opts = order.printingOptions ?? {};
  const fileOptions = Array.isArray(opts.fileOptions) ? opts.fileOptions : [];
  const pricedFiles = Array.isArray(order.pricing?.files) ? order.pricing.files : [];
  return urls.map((url, i) => {
    const name = order.originalFileNames?.[i] || (i === 0 && order.originalFileName) || `File ${i + 1}`;
    const fo = fileOptions[i] ?? {};
    const pf = pricedFiles[i];
    const legacyColors = Array.isArray(opts.pageColors) ? opts.pageColors[i] : i === 0 ? opts.pageColors : undefined;
    const rawSize = fo.pageSize || opts.pageSize;
    const rawSided = fo.sided || opts.sided;
    const rawCopies = fo.copies ?? opts.copies ?? 1;
    return {
      url,
      name,
      type: order.fileTypes?.[i] || (i === 0 && urls.length === 1 && order.fileType) || guessType(url, name),
      pageSize: rawSize === 'A3' ? 'A3' : 'A4',
      color: fo.color || opts.color || 'bw',
      sided: rawSided === 'double' ? 'double' : 'single',
      copies: Number.isFinite(Number(rawCopies)) ? Number(rawCopies) : 1,
      pages: typeof pf?.pages === 'number' ? pf.pages : urls.length === 1 && typeof opts.pageCount === 'number' ? opts.pageCount : undefined,
      amount: typeof pf?.amount === 'number' ? pf.amount : undefined,
      service: Array.isArray(opts.serviceOptions) && opts.serviceOptions.length > i ? opts.serviceOptions[i] : opts.serviceOption,
      pageColors: fo.pageColors || legacyColors,
    };
  });
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5 text-sm">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-right font-medium">{children}</dd>
    </div>
  );
}

function Section({ icon: Icon, heading, children, className }: { icon: React.ElementType; heading: string; children: React.ReactNode; className?: string }) {
  return (
    <Card className={className}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <Icon className="size-4 text-muted-foreground" aria-hidden />
          {heading}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function MixedPages({ colors, pageCount }: { colors: PageColors; pageCount?: number }) {
  const color = new Set(colors.colorPages ?? []);
  const bw = new Set(colors.bwPages ?? []);
  if (!color.size && !bw.size) return null;
  return (
    <div className="mt-2 space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
      <p className="font-medium">Mixed colour pages</p>
      <p className="text-muted-foreground">
        Colour: {color.size ? [...color].join(', ') : 'none'}
        <br />
        B&amp;W: {bw.size ? [...bw].join(', ') : 'none'}
      </p>
      {pageCount ? (
        <div className="flex max-h-32 flex-wrap gap-1 overflow-y-auto">
          {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
            <span
              key={n}
              title={`Page ${n}: ${color.has(n) ? 'colour' : bw.has(n) ? 'black & white' : 'not set'}`}
              className={cn(
                'min-w-7 rounded px-1.5 py-0.5 text-center text-xs font-medium',
                color.has(n) ? 'bg-primary text-primary-foreground' : bw.has(n) ? 'bg-foreground/15' : 'border text-muted-foreground'
              )}
            >
              {n}
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function FilePreview({ file, orderId }: { file: OrderFile; orderId: string }) {
  const src = viewerUrl(file.url, orderId, file.name);
  const kind = resolvePreviewKind({ name: file.name, mimeType: file.type, allowSvg: false });

  if (kind === 'other' || kind === 'doc') {
    return (
      <div className="flex h-80 flex-col items-center justify-center gap-3 rounded-lg border bg-muted/40 p-6 text-center">
        <FileIcon className="size-10 text-muted-foreground" aria-hidden />
        <p className="font-medium">{file.name}</p>
        <p className="text-sm text-muted-foreground">
          {kind === 'doc'
            ? 'Legacy .doc files can’t be rendered directly in the browser. Download to open locally.'
            : 'This file type can’t be previewed in the browser.'}
        </p>
        <Button asChild variant="outline"><a href={src}><Download />Download</a></Button>
      </div>
    );
  }

  return (
    <DocumentPreview
      src={src}
      fileName={file.name}
      mimeType={file.type}
      pageSize={file.pageSize}
      color={file.color}
      colorPages={file.pageColors?.colorPages}
      totalPages={file.pages}
      allowSvg={false}
      tall
    />
  );
}

const SHIP_STEPS = ['Printed', 'Shipped', 'In transit', 'Delivered'];
const SHIP_STEP: Record<string, number> = {
  SHIPPED: 1, NEW: 1, PICKUP_SCHEDULED: 1,
  'IN TRANSIT': 2, OUT_FOR_DELIVERY: 2, REACHED_AT_DESTINATION_HUB: 2,
  DELIVERED: 3,
};

function Shipping({ order, admin, isShipping, onShipOrder }: { order: any; admin: boolean; isShipping: boolean; onShipOrder?: () => void }) {
  const sr = order.shiprocket;
  if (!sr?.awbCode) {
    return (
      <Section icon={Package} heading="Shipping">
        <p className="text-sm text-muted-foreground">Not shipped yet.</p>
        {admin && onShipOrder ? (
          <div className="mt-3 space-y-2">
            <Button onClick={onShipOrder} disabled={isShipping || order.paymentStatus !== 'completed'} className="w-full">
              {isShipping ? <Loader2 className="animate-spin" /> : <Truck />}Ship via Shiprocket
            </Button>
            {order.paymentStatus !== 'completed' ? <p className="text-xs text-warning">The order must be paid before it can be shipped.</p> : null}
          </div>
        ) : null}
      </Section>
    );
  }
  const current = SHIP_STEP[sr.status || ''] ?? 1;
  return (
    <Section icon={Package} heading="Shipping">
      <dl>
        <Row label="Courier">{sr.courierName || '—'}</Row>
        <Row label="AWB"><span className="font-mono">{sr.awbCode}</span></Row>
        {sr.status ? <Row label="Status">{sr.status}</Row> : null}
        {sr.lastTrackedAt ? <Row label="Last update">{formatDate(String(sr.lastTrackedAt), 'long')}</Row> : null}
      </dl>
      <ol className="mt-4 grid grid-cols-4 gap-1.5">
        {SHIP_STEPS.map((s, i) => (
          <li key={s} className="space-y-1.5">
            <div className={cn('h-1.5 rounded-full', i <= current ? 'bg-primary' : 'bg-muted')} />
            <span className={cn('block text-[11px]', i <= current ? 'font-medium' : 'text-muted-foreground')}>{s}</span>
          </li>
        ))}
      </ol>
      <Button asChild variant="outline" className="mt-4 w-full">
        <a href={sr.trackingUrl || `https://shiprocket.co/tracking/${sr.awbCode}`} target="_blank" rel="noopener noreferrer">Track shipment<ExternalLink /></a>
      </Button>
    </Section>
  );
}

function addressText(a: any) {
  if (!a) return '';
  if (typeof a === 'string') return a;
  return [a.street, a.city, a.state, a.zipCode].filter(Boolean).join(', ');
}

export function OrderDetailView({
  order,
  mode = 'admin',
  isShipping = false,
  scanQr = false,
  onOrderUpdated,
  onShipOrder,
}: OrderDetailViewProps) {
  const files = useMemo(() => (order ? filesOf(order) : []), [order]);
  const [selected, setSelected] = useState(0);
  const [collectingQr, setCollectingQr] = useState(false);
  useEffect(() => setSelected(0), [order?._id]);

  if (!order) return null;
  const admin = mode === 'admin';
  const opts = order.printingOptions ?? {};
  const delivery = order.deliveryOption;
  const customer = order.customerInfo || order.studentInfo || {};
  const partner = order.partnerInfo;
  const file = files[selected];
  const deliveryPoint = partner?.deliveryPoints?.find((dp: any) => dp.name === delivery?.partnerDeliveryPoint);
  const services: string[] = Array.isArray(opts.serviceOptions) && opts.serviceOptions.length ? [...new Set<string>(opts.serviceOptions)] : opts.serviceOption ? [opts.serviceOption] : [];
  const hasFiles = files.length > 0;
  const isCod = order.paymentMethod === 'cod';
  const cashDue = isCod && order.paymentStatus !== 'completed';
  const cashDueLabel = `₹${Number(order.pricing?.total ?? order.amount ?? 0).toLocaleString('en-IN')}`;
  const readyAtCounter = !admin && delivery?.type === 'pickup' && ['printed', 'ready_for_pickup'].includes(order.status);
  // Customers can only confirm pickup of a paid order; COD cash is confirmed by the shop
  const canConfirmQrPickup = readyAtCounter && order.paymentStatus === 'completed';
  const awaitingShopCashConfirm = readyAtCounter && cashDue;

  const confirmQrPickup = async () => {
    if (collectingQr) return;
    setCollectingQr(true);
    try {
      const res = await fetch(`/api/orders/${encodeURIComponent(order.orderId)}/collect-qr`, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Could not confirm pickup');
      }
      if (data.order) onOrderUpdated?.(data.order);
      toast.success('Order marked Collected!');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Pickup verification failed');
    } finally {
      setCollectingQr(false);
    }
  };

  return (
    <div className="grid gap-6 lg:grid-cols-5">
      <div className="space-y-6 lg:col-span-2">
        {canConfirmQrPickup ? (
          <Card className={cn('border-primary/40 bg-accent/30', scanQr && 'ring-2 ring-primary')}>
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                <QrCode className="size-4 text-primary" aria-hidden />
                Confirm Order Pickup
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3 text-sm">
              <p className="text-muted-foreground">
                Tap below once you have your prints to mark the order Collected.
              </p>
              <Button className="w-full" onClick={confirmQrPickup} disabled={collectingQr}>
                {collectingQr ? <Loader2 className="animate-spin" /> : <CheckCircle2 />}
                Mark Order Collected
              </Button>
            </CardContent>
          </Card>
        ) : null}

        {awaitingShopCashConfirm ? (
          <Alert className={cn('border-warning/40 bg-warning/10', scanQr && 'ring-2 ring-primary')}>
            <Banknote className="text-warning" />
            <AlertTitle>Pay {cashDueLabel} cash at the counter</AlertTitle>
            <AlertDescription>
              Pay {cashDueLabel} cash at the counter; the shop will confirm your payment and mark the order Collected.
            </AlertDescription>
          </Alert>
        ) : null}

        {!admin && isCod && order.status === 'pending_cod_approval' ? (
          <Alert className="border-warning/40 bg-warning/10">
            <Banknote className="text-warning" />
            <AlertTitle>Confirm Cash on Pickup in chat</AlertTitle>
            <AlertDescription>
              To protect against unpaid print waste, the shop prints Cash on Pickup orders after you confirm in chat below.
            </AlertDescription>
          </Alert>
        ) : null}

        <Card>
          <CardHeader className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">Status</CardTitle>
              <div className="flex flex-wrap gap-1.5">
                <StatusBadge status={order.status} />
                {isCod ? (
                  <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', cashDue ? 'bg-warning/10 text-warning' : 'bg-success/10 text-success')}>
                    {cashDue ? `COD · Cash due ${cashDueLabel}` : 'COD · Cash paid'}
                  </span>
                ) : (
                  <>
                    <span className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
                      PREPAID
                    </span>
                    {admin && order.paymentStatus !== 'completed' ? (
                      <span className={cn('rounded-full px-2.5 py-0.5 text-xs font-medium', order.paymentStatus === 'failed' ? 'bg-destructive/10 text-destructive' : 'bg-warning/10 text-warning')}>
                        Payment {order.paymentStatus || 'unknown'}
                      </span>
                    ) : null}
                  </>
                )}
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <OrderProgress status={order.status} delivery={delivery?.type === 'delivery'} />
          </CardContent>
        </Card>

        <Section icon={FileText} heading={files.length > 1 && file ? `Order · File ${selected + 1} of ${files.length}` : 'Order'}>
          <dl className="divide-y">
            <Row label="Order ID"><span className="font-mono">{order.orderId}</span></Row>
            <Row label="Placed">{order.createdAt ? new Date(order.createdAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}</Row>
            <Row label="Type">{order.orderType === 'template' ? 'Template' : 'Uploaded files'}</Row>
            {files.length > 1 && file ? <Row label="Selected file"><span className="break-all">{file.name}</span></Row> : null}
            <Row label="Paper">{file?.pageSize || opts.pageSize || 'A4'}</Row>
            <Row label="Colour">{(file?.color || opts.color) === 'color' ? 'Colour' : (file?.color || opts.color) === 'mixed' ? 'Mixed' : 'Black & white'}</Row>
            <Row label="Sides">{(file?.sided || opts.sided) === 'double' ? 'Double-sided' : 'Single-sided'}</Row>
            <Row label="Copies">{file?.copies ?? opts.copies ?? 1}</Row>
            {file?.pages || opts.pageCount ? (
              <Row label="Pages">
                {file?.pages && files.length > 1 && opts.pageCount
                  ? `${file.pages} (order total ${opts.pageCount})`
                  : file?.pages ?? opts.pageCount}
              </Row>
            ) : null}
            {file?.service ? (
              <Row label="Finishing">{title(file.service)}</Row>
            ) : services.length ? (
              <Row label="Finishing">{services.map(title).join(', ')}</Row>
            ) : null}
            {files.length > 1 && typeof file?.amount === 'number' ? (
              <Row label="File print cost"><span className="tabular-nums">₹{file.amount.toLocaleString('en-IN')}</span></Row>
            ) : null}
            <Row label="Expected">
              {delivery?.scheduledSlot?.date ? (
                <span>
                  {new Date(`${String(delivery.scheduledSlot.date)}T00:00:00Z`).toLocaleDateString('en-IN', {
                    dateStyle: 'long',
                    timeZone: 'UTC',
                  })}
                  {delivery.scheduledSlot.label ? (
                    <span className="block text-xs text-muted-foreground">{delivery.scheduledSlot.label}</span>
                  ) : null}
                </span>
              ) : order.expectedDate ? (
                formatDate(String(order.expectedDate), 'long')
              ) : (
                <span className="text-muted-foreground">{formatDate(getDefaultExpectedDate(order.createdAt), 'long')} (estimate)</span>
              )}
            </Row>
            <Row label="Payment">
              {isCod
                ? cashDue
                  ? 'COD (Cash on Pickup — pay at collection)'
                  : 'COD (Cash collected)'
                : 'Prepaid (Online · Razorpay)'}
            </Row>
            <Row label="Total"><span className="text-base tabular-nums">₹{Number(order.amount || 0).toLocaleString('en-IN')}</span></Row>
          </dl>
          {file?.pageColors && file.color === 'mixed' ? <MixedPages colors={file.pageColors} pageCount={file.pages ?? opts.pageCount} /> : null}
        </Section>

        <Section icon={User} heading="Customer">
          <dl className="divide-y">
            <Row label="Name">{customer.name || '—'}</Row>
            <Row label="Phone">{customer.phone || '—'}</Row>
            <Row label="Email"><span className="break-all">{customer.email || '—'}</span></Row>
          </dl>
        </Section>

        {partner ? (
          <Section icon={Printer} heading="Print shop">
            <dl className="divide-y">
              <Row label="Shop">{partner.businessName}</Row>
              {partner.phoneNumbers?.length || partner.phone ? <Row label="Phone">{partner.phoneNumbers?.length ? partner.phoneNumbers.join(', ') : partner.phone}</Row> : null}
              {delivery?.partnerDeliveryPoint ? <Row label="Delivery point">{delivery.partnerDeliveryPoint}</Row> : null}
              {deliveryPoint?.contactNumber ? <Row label="Point contact">{deliveryPoint.contactNumber}</Row> : null}
              {partner.address ? <Row label="Address">{addressText(partner.address)}</Row> : null}
            </dl>
          </Section>
        ) : null}

        {!admin && partner && order.orderId ? (
          <OrderChatCard
            orderId={order.orderId}
            shopName={partner.businessName}
            defaultOpen={isCod && order.status === 'pending_cod_approval'}
          />
        ) : null}

        {delivery ? (
          <Section icon={delivery.type === 'delivery' ? Truck : Building2} heading={delivery.type === 'delivery' ? 'Delivery' : 'Pickup'}>
            {delivery.type === 'pickup' ? (() => {
              const pickupCoords =
                deliveryPoint?.location?.coordinates?.length === 2
                  ? deliveryPoint.location.coordinates
                  : partner?.location?.coordinates?.length === 2
                    ? partner.location.coordinates
                    : null;
              const pickupPoint = fromGeoJson(pickupCoords);
              /** A map link the shop set for this pickup location (may be a short link we cannot parse). */
              const customMapUrl = delivery.pickupLocation?.gmapLink || null;
              const pickupName = delivery.pickupLocation?.name || delivery.partnerDeliveryPoint || partner?.businessName;
              const pickupPlace =
                delivery.pickupLocation?.name ||
                delivery.partnerDeliveryPoint ||
                (partner?.businessName ? `${partner.businessName} (Main counter)` : 'In-store pickup');
              const pickupContact =
                delivery.pickupLocation?.contactPhone ||
                deliveryPoint?.contactNumber ||
                (partner?.phoneNumbers?.length ? partner.phoneNumbers.join(', ') : partner?.phone);
              const pickupAddr =
                delivery.pickupLocation?.address || (!delivery.partnerDeliveryPoint ? addressText(partner?.address) : '');
              const slotDateLabel = delivery.scheduledSlot?.date
                ? new Date(`${String(delivery.scheduledSlot.date)}T00:00:00Z`).toLocaleDateString('en-IN', {
                    dateStyle: 'long',
                    timeZone: 'UTC',
                  })
                : null;
              return (
                <>
                  <dl className="divide-y">
                    <Row label={delivery.partnerDeliveryPoint ? 'Pickup point' : 'Location'}>{pickupPlace}</Row>
                    {slotDateLabel ? (
                      <Row label="Pickup slot">
                        <span>
                          {slotDateLabel}
                          {delivery.scheduledSlot?.label ? (
                            <span className="block text-xs text-muted-foreground">{delivery.scheduledSlot.label}</span>
                          ) : null}
                        </span>
                      </Row>
                    ) : null}
                    {order.deliveryNumber ? <Row label="Delivery tag"><span className="font-mono">#{order.deliveryNumber}</span></Row> : null}
                    {pickupContact ? <Row label="Contact">{pickupContact}</Row> : null}
                    {pickupAddr ? <Row label="Address">{pickupAddr}</Row> : null}
                    {delivery.pickupLocation?.contactPerson ? <Row label="Contact person">{delivery.pickupLocation.contactPerson}</Row> : null}
                    {delivery.pickupLocation?.operatingHours ? <Row label="Hours">{delivery.pickupLocation.operatingHours}</Row> : null}
                    {order.deliveryVerifiedAt ? (
                      <Row label="Handover">Collected ({formatDate(String(order.deliveryVerifiedAt), 'short')})</Row>
                    ) : null}
                  </dl>
                  {pickupPoint || pickupAddr ? (
                    <div className="mt-3 space-y-2 rounded-lg border bg-muted/30 p-3" data-testid="get-there-row">
                      <p className="flex items-center gap-1.5 text-sm font-medium"><MapPin className="size-4 text-primary" aria-hidden />Get there</p>
                      <GetThere name={pickupName} address={pickupAddr} point={pickupPoint} />
                      {customMapUrl ? (
                        <a href={customMapUrl} target="_blank" rel="noopener noreferrer" className="inline-block text-xs font-medium text-primary underline-offset-4 hover:underline">
                          Open the shop&rsquo;s map link
                        </a>
                      ) : null}
                    </div>
                  ) : customMapUrl ? (
                    <Button asChild variant="outline" size="sm" className="mt-3">
                      <a href={customMapUrl} target="_blank" rel="noopener noreferrer"><MapPin />Open in Google Maps</a>
                    </Button>
                  ) : null}
                </>
              );
            })() : null}
            {delivery.type === 'delivery' ? (
              <div className="space-y-1 text-sm">
                {delivery.recipientName || delivery.recipientPhone ? (
                  <p className="font-medium">{[delivery.recipientName, delivery.recipientPhone].filter(Boolean).join(' · ')}</p>
                ) : null}
                <p>{[delivery.flatBuilding, delivery.address].filter(Boolean).join(', ')}</p>
                {delivery.landmark ? <p className="text-muted-foreground">Landmark: {delivery.landmark}</p> : null}
                <p>{[delivery.city, delivery.state].filter(Boolean).join(', ')}{delivery.pinCode ? ` – ${delivery.pinCode}` : ''}</p>
                {delivery.deliveryCharge ? <p className="pt-1 text-muted-foreground">Delivery charge ₹{delivery.deliveryCharge}</p> : null}
                <p className="pt-1 text-muted-foreground">{delivery.method === 'shop' ? `Delivered by the shop${delivery.distance ? ` (${delivery.distance} km)` : ''}` : 'Courier'}</p>
                {delivery.method === 'shop' && delivery.handover?.code ? (
                  <div className="mt-3 rounded-lg border border-primary/30 bg-accent/40 p-3">
                    {delivery.handover.verifiedAt ? (
                      <p>Handed over {formatDate(String(delivery.handover.verifiedAt), 'long')}.</p>
                    ) : (
                      <>
                        <p className="text-muted-foreground">{admin ? 'Customer’s delivery code' : 'Give the delivery person this code'}</p>
                        <p className="font-mono text-2xl font-semibold tracking-[0.3em]">{delivery.handover.code}</p>
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            ) : null}
          </Section>
        ) : null}

        {delivery?.type === 'delivery' ? <Shipping order={order} admin={admin} isShipping={isShipping} onShipOrder={onShipOrder} /> : null}
      </div>

      <div className="space-y-6 lg:col-span-3">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <FileText className="size-4 text-muted-foreground" aria-hidden />
              {order.orderType === 'template' ? 'Document' : files.length > 1 ? `Files (${files.length})` : 'File'}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {hasFiles ? (
              <>
                <ul className="space-y-2">
                  {files.map((f, i) => {
                    const Icon = f.type.startsWith('image/') ? FileImage : f.type === 'application/pdf' ? FileText : FileIcon;
                    return (
                      <li key={`${f.url}-${i}`}>
                        <div
                          className={cn(
                            'flex items-center gap-3 rounded-lg border p-3 transition-colors',
                            files.length > 1 && 'hover:bg-muted/50',
                            i === selected && files.length > 1 && 'border-primary bg-accent/40'
                          )}
                        >
                          <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden />
                          <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setSelected(i)} aria-pressed={i === selected}>
                            <span className="block truncate text-sm font-medium">{f.name}</span>
                            <span className="text-xs text-muted-foreground">
                              {f.pageSize} · {colorLabel(f.color)} · {f.sided === 'double' ? 'Double-sided' : 'Single-sided'}
                              {f.copies > 1 ? ` · ${f.copies} copies` : ''}
                              {f.pages ? ` · ${f.pages}p` : ''}
                              {f.service && f.service !== 'service' ? ` · ${title(f.service)}` : ''}
                            </span>
                          </button>
                          <Button asChild variant="outline" size="sm">
                            <a href={viewerUrl(f.url, order.orderId, f.name)} target="_blank" rel="noopener noreferrer" aria-label={`Open ${f.name}`}><Download />Open</a>
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {file ? <FilePreview file={file} orderId={order.orderId} /> : null}
              </>
            ) : order.orderType === 'template' && order.templateData?.generatedPDF ? (
              <>
                <div className="flex justify-end">
                  <Button asChild variant="outline" size="sm"><a href={order.templateData.generatedPDF} download><Download />Download PDF</a></Button>
                </div>
                <DocumentPreview
                  src={order.templateData.generatedPDF}
                  fileName="generated-document.pdf"
                  mimeType="application/pdf"
                  color="bw"
                  tall
                />
                {order.templateData.formData && Object.keys(order.templateData.formData).length ? (
                  <dl className="divide-y rounded-lg border px-3">
                    {Object.entries(order.templateData.formData).map(([k, v]) => <Row key={k} label={k}>{String(v)}</Row>)}
                  </dl>
                ) : null}
              </>
            ) : (
              <p className="py-10 text-center text-sm text-muted-foreground">No document to preview.</p>
            )}
          </CardContent>
        </Card>

      </div>
    </div>
  );
}
