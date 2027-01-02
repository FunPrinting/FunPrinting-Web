'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { ArrowRight, Banknote, CalendarClock, FileText, Loader2, Lock, MapPin, QrCode, ShoppingCart, Store, Truck } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import InlineAuthModal from '@/components/InlineAuthModal';
import InlinePhoneModal from '@/components/InlinePhoneModal';
import { DeliveryChooser, type DeliveryAddress, type DeliverySpeedChoice } from '@/components/order/DeliveryChooser';
import { ShopPicker, type ShopChoice } from '@/components/order/ShopPicker';
import { GetThere } from '@/components/maps/GetThere';
import { fromGeoJson } from '@/lib/maps/helpers';
import { hasDestination } from '@/lib/maps/directions';
import { PayChoiceCards, rupeesExact, type CheckoutQuote } from '@/components/order/PayChoiceCards';
import { discountBadge } from '@/lib/order/discountBadge';
import { rememberGuestOrder } from '@/lib/guest/deviceOrders';
import type { GuestDetails } from '@/lib/guest/validation';
import { SchedulePicker } from '@/components/order/SchedulePicker';
import type { ScheduledSlotSelection } from '@/lib/scheduling';
import { FileCard } from '@/components/order/FileCard';
import { FileDropzone } from '@/components/order/FileDropzone';
import { SmartFileRow } from '@/components/order/SmartFileRow';
import { classifyImages, defaultChips, documentSuggestions, imageChoices, shopCapabilities, type ImageChoice, type Suggestion, type SuggestionId } from '@/lib/order/smartDefaults';
import { detectColorPages } from '@/lib/order/colorPages';
import { PhotoSheetBuilder, type PhotoSheetReady } from '@/components/photo/PhotoSheetBuilder';
import { ScanShopDialog } from '@/components/order/ScanShopDialog';
import { StepProgress, StepSection, stepHeadingId, type StepStatus } from '@/components/order/OrderSteps';
import { isPhotoProductId, type PhotoProductId } from '@/lib/photo/layout';
import { countPages, PageCountError, readImageSize, uploadFile } from '@/lib/order/client';
import { colorPagesOf, DEFAULT_OPTIONS, describeOptions, fileKind, fileProblem, MAX_FILES, parcelWeight, splitFileName, totals, type Finishing, type OrderFile, type PrintOptions } from '@/lib/order/files';
import { saveOrderDraft, takeOrderDraft } from '@/lib/orderStatePersistence';
import { EMPTY_SELECTION, finishingOptions, presetForNewFiles, selectService } from '@/lib/order/serviceStep';
import { useShopProducts, type ShopProductsSeed } from '@/lib/order/useShopProducts';
import { clampStep, completedSteps, filesLine, furthestStep, initialStep, nextStep, offeredPhotoProducts, optionsLine, paperSizesFor, parseStep, photoProductFromParam, pickupLine, shopLine, shopPriceLine, STEPS, stepIndex, stepInfo, type StepId, type StepState } from '@/lib/order/steps';
import { addToCart, dataUrlToFile, fileToDataUrl, generateCartId, getCart, getCartItem, removeFromCart, updateCartItem, type CartItem } from '@/lib/cartUtils';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Separator } from '@/components/ui/separator';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

interface Customer {
  name: string;
  email: string;
  phone: string;
}
/** What step 2 found out about a file (kept beside the files, not in their options). */
interface FileSmart {
  /** Colour pages found in a PDF: undefined while checking, null if not checked. */
  colorPages?: number[] | null;
  dismissed: SuggestionId[];
  /** Photos: what to print it as, and the batch it was added with (ID card front and back go together). */
  image?: { choice: ImageChoice; batch: string };
}
const ALL_PHOTOS: PhotoProductId[] = ['id_card_copy', 'passport_photo', 'mini_prints'];

interface PriceChange {
  orderId: string;
  total: number;
  paymentUrl: string;
}

function makeFile(file: File, pages: number, options: Partial<PrintOptions> = {}, estimatedPages?: boolean): OrderFile {
  return { ...DEFAULT_OPTIONS, ...options, id: newId(), file, pages, estimatedPages, previewUrl: URL.createObjectURL(file) };
}

/** Cart items keep their own options; turn one into an order file. */
function fromCartItem(item: CartItem): OrderFile {
  const o = item.printingOptions;
  return makeFile(dataUrlToFile(item.fileDataUrl, item.fileName, item.fileType), item.pageCount, {
    pageSize: o.pageSize,
    color: o.color,
    sided: o.sided,
    copies: o.copies,
    finishing: (['service', 'file', 'binding'].includes(o.serviceOption) ? o.serviceOption : 'service') as Finishing,
    colorInput: o.color === 'mixed' ? (o.pageColors?.colorPages ?? []).join(', ') : '',
  });
}

function cartOptions(f: OrderFile): CartItem['printingOptions'] {
  const colorPages = colorPagesOf(f);
  return {
    pageSize: f.pageSize,
    color: f.color,
    sided: f.sided,
    copies: f.copies,
    serviceOption: f.finishing,
    pageColors: f.color === 'mixed' ? { colorPages, bwPages: Array.from({ length: f.pages }, (_, i) => i + 1).filter((p) => !colorPages.includes(p)) } : undefined,
  };
}

/** Why "Pay" can't go ahead yet (the first problem), or null. */
function blocker(
  files: OrderFile[],
  shop: ShopChoice | undefined,
  delivery: DeliveryAddress,
  deliveryCharge: number | null,
  price: number | null,
  scheduledSlot: ScheduledSlotSelection | null
): string | null {
  if (!files.length) return 'Add a document to print';
  const bad = files.find((f) => fileProblem(f));
  if (bad) return `${bad.file.name}: ${fileProblem(bad)}`;
  if (!shop) return 'Choose a print shop';
  if (price === null) return 'Getting the price from the shop…';
  if (delivery.type === 'pickup' && !scheduledSlot) return 'Choose a pickup date and time slot';
  if (delivery.type === 'delivery') {
    const d = delivery;
    if (!d.recipientName || !d.recipientPhone || !d.flatBuilding || !d.address || !d.city || !d.state) return 'Complete the delivery address';
    if (!/^[1-9]\d{5}$/.test(d.pinCode || '')) return 'Enter a 6-digit pincode';
    if (deliveryCharge === null) return 'Choose how the order should be delivered';
  }
  return null;
}

function OrderPageContent() {
  const router = useRouter();
  const search = useSearchParams();
  const { user, isAuthenticated, isLoading: authLoading } = useAuth();

  const [files, setFiles] = useState<OrderFile[]>([]);
  const [counting, setCounting] = useState(false);
  const [shop, setShop] = useState<ShopChoice | undefined>();
  // Step 1: other shops are listed only when the customer asks to change
  const [shopListOpen, setShopListOpen] = useState(false);
  const [printingPrice, setPrintingPrice] = useState<number | null>(null);
  const [delivery, setDelivery] = useState<DeliveryAddress>({ type: 'pickup' });
  const [speed, setSpeed] = useState<DeliverySpeedChoice>('standard');
  const [deliveryCharge, setDeliveryCharge] = useState<number | null>(0);
  const [scheduledSlot, setScheduledSlot] = useState<ScheduledSlotSelection | null>(null);
  const [paymentMethod, setPaymentMethod] = useState<'online' | 'cod'>('online');
  const [codInfo, setCodInfo] = useState<{ eligible: boolean; reason?: string; maxOrderAmount?: number; cashFee: number } | null>(null);
  const [customer, setCustomer] = useState<Customer>({ name: '', email: '', phone: '' });
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [phoneOpen, setPhoneOpen] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payingAs, setPayingAs] = useState<'account' | 'guest' | null>(null);
  const [quote, setQuote] = useState<CheckoutQuote | null>(null);
  const [addingToCart, setAddingToCart] = useState(false);
  const [priceChange, setPriceChange] = useState<PriceChange | null>(null);
  const [editingCartId, setEditingCartId] = useState<string | null>(null);
  const [cartCount, setCartCount] = useState(0);
  // Arriving from a shop's QR link (/s/<code> redirects to /order?shop=<code>&step=2[&product=<id>]): that shop is chosen
  // A scanned or typed shop code (ServiceStep) asks again with a new n
  const shopCode = search.get('shop');
  const [shopRequest, setShopRequest] = useState(() => (shopCode ? { code: shopCode, n: 0 } : null));
  const [shopFromLink, setShopFromLink] = useState<'loading' | 'pinned' | 'off'>(shopCode ? 'loading' : 'off');
  const [shopSeed, setShopSeed] = useState<ShopProductsSeed | null>(null);
  // Binding types, lamination and plastic files the chosen shop offers, shown on each document
  const shopProducts = useShopProducts(shop, shopSeed);
  const finishing = useMemo(() => finishingOptions(shopProducts), [shopProducts]);
  // A shop link's ?product= presets the options of new documents (paper size, finishing)
  const [service] = useState(() => selectService(EMPTY_SELECTION, search.get('product')));
  const productPreset = useMemo(() => presetForNewFiles(service), [service]);
  const paperSizes = useMemo(() => paperSizesFor(shopProducts), [shopProducts]);
  const offeredPhotos = useMemo(() => offeredPhotoProducts(shopProducts), [shopProducts]);
  const offeredPhotosRef = useRef(offeredPhotos);
  offeredPhotosRef.current = offeredPhotos;
  // Step 2's smart defaults: colour pages found, dismissed suggestions, what each photo is
  const [smart, setSmart] = useState<Record<string, FileSmart>>({});
  const patchSmart = useCallback((id: string, patch: Partial<FileSmart>) => setSmart((m) => (m[id] ? { ...m, [id]: { ...m[id], ...patch } } : m)), []);
  const fileInput = useRef<HTMLInputElement>(null);
  const [scanOpen, setScanOpen] = useState(false);

  // ── Steps: one page, one step open at a time; ?step= follows the open step ──
  const [active, setActive] = useState<StepId>(() =>
    initialStep({ shop: shopCode, product: search.get('product'), step: search.get('step'), editCartItem: search.get('editCartItem'), checkout: search.get('checkout') })
  );
  const activeRef = useRef(active);
  activeRef.current = active;
  const focusStep = useRef(false);
  const setStepInUrl = useCallback((id: StepId, push: boolean) => {
    const qs = new URLSearchParams(window.location.search);
    const n = String(stepInfo(id).n);
    if (qs.get('step') === n) return;
    qs.set('step', n);
    window.history[push ? 'pushState' : 'replaceState'](null, '', `${window.location.pathname}?${qs}`);
  }, []);
  /** Open a step, move focus to its heading, and add a history entry (browser back returns here). */
  const goTo = useCallback(
    (id: StepId, { push = true }: { push?: boolean } = {}) => {
      activeRef.current = id;
      focusStep.current = true;
      setActive(id);
      setStepInUrl(id, push);
    },
    [setStepInUrl]
  );
  useEffect(() => {
    if (!focusStep.current) return;
    focusStep.current = false;
    const raf = requestAnimationFrame(() => {
      const heading = document.getElementById(stepHeadingId(active));
      heading?.focus({ preventScroll: true });
      heading?.closest('section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);
  // Cart items loaded by "Checkout": removed from the cart once payment starts
  const fromCart = useRef<string[]>([]);
  const receipts = useRef(new Map<string, string>());
  const checkoutKey = useRef<string>(newId());
  const filesRef = useRef(files);
  filesRef.current = files;
  const uploadAbortControllers = useRef(new Map<string, AbortController>());
  const uploadPromises = useRef(new Map<string, Promise<{ receipt: string; pageCount?: number }>>());

  // ── Background file upload & page count preprocessing ──────────────
  const uploadSingleFile = useCallback(
    (fileId: string, file: File): Promise<{ receipt: string; pageCount?: number }> => {
      const existingReceipt = receipts.current.get(fileId);
      if (existingReceipt) {
        setFiles((prev) =>
          prev.map((f) =>
            f.id === fileId ? { ...f, uploadStatus: 'uploaded', uploadProgress: 100, receipt: existingReceipt } : f
          )
        );
        return Promise.resolve({ receipt: existingReceipt });
      }

      const existingPromise = uploadPromises.current.get(fileId);
      if (existingPromise) return existingPromise;

      const prevController = uploadAbortControllers.current.get(fileId);
      if (prevController) prevController.abort();

      const controller = new AbortController();
      uploadAbortControllers.current.set(fileId, controller);

      setFiles((prev) =>
        prev.map((f) =>
          f.id === fileId ? { ...f, uploadStatus: 'uploading', uploadProgress: 0, uploadError: undefined } : f
        )
      );

      const promise = (async () => {
        try {
          const result = await uploadFile(
            file,
            (fraction) => {
              const pct = Math.round(fraction * 100);
              setFiles((prev) =>
                prev.map((f) => (f.id === fileId ? { ...f, uploadProgress: pct } : f))
              );
            },
            controller.signal
          );

          receipts.current.set(fileId, result.receipt);

          setFiles((prev) =>
            prev.map((f) =>
              f.id === fileId
                ? {
                    ...f,
                    uploadStatus: 'uploaded',
                    uploadProgress: 100,
                    receipt: result.receipt,
                    pages: result.pageCount && result.pageCount > 0 ? result.pageCount : f.pages,
                    estimatedPages: false,
                  }
                : f
            )
          );

          return result;
        } catch (err: any) {
          if (controller.signal.aborted) {
            setFiles((prev) =>
              prev.map((f) =>
                f.id === fileId && f.uploadStatus === 'uploading'
                  ? { ...f, uploadStatus: 'idle', uploadProgress: 0 }
                  : f
              )
            );
            throw err;
          }
          const msg = err instanceof Error ? err.message : 'Upload failed';
          setFiles((prev) =>
            prev.map((f) => (f.id === fileId ? { ...f, uploadStatus: 'error', uploadError: msg } : f))
          );
          throw err;
        } finally {
          uploadAbortControllers.current.delete(fileId);
          uploadPromises.current.delete(fileId);
        }
      })();

      uploadPromises.current.set(fileId, promise);
      return promise;
    },
    []
  );

  // Auto-start upload for any pending documents when the user signs in
  useEffect(() => {
    if (isAuthenticated) {
      const list = filesRef.current;
      for (const f of list) {
        if (!receipts.current.has(f.id) && f.uploadStatus !== 'uploading') {
          uploadSingleFile(f.id, f.file).catch(() => {});
        }
      }
    }
  }, [isAuthenticated, uploadSingleFile]);

  // ── Customer details ───────────────────────────────────────────────
  useEffect(() => {
    if (!isAuthenticated || !user) return;
    setCustomer((c) => ({ ...c, name: user.name || c.name, email: user.email || c.email }));
    fetch('/api/user/profile')
      .then((r) => r.json())
      .then((data) => {
        const phone = data?.profile?.phone;
        if (phone) setCustomer((c) => ({ ...c, phone: c.phone || phone }));
        else if (data?.success) setPhoneOpen(true);
      })
      .catch(() => undefined);
  }, [isAuthenticated, user]);

  // ── Adding documents ───────────────────────────────��───────────────
  const addFiles = useCallback(async (list: File[], explicit?: Partial<PrintOptions>) => {
    const options = explicit ?? productPreset;
    const room = MAX_FILES - filesRef.current.length;
    if (room <= 0) return toast.error(`You can add up to ${MAX_FILES} documents per order.`);
    if (list.length > room) toast.error(`Only the first ${room} documents were added (${MAX_FILES} per order).`);
    setCounting(true);
    const added: OrderFile[] = [];
    for (const file of list.slice(0, room)) {
      if (file.size > 50 * 1024 * 1024) {
        toast.error(`“${file.name}” is larger than the 50 MB limit. Compress or split it first.`);
        continue;
      }
      try {
        const { pages, estimated } = await countPages(file);
        const doc = makeFile(file, pages, options, estimated);
        if (isAuthenticated) {
          doc.uploadStatus = 'uploading';
          doc.uploadProgress = 0;
        } else {
          doc.uploadStatus = 'idle';
        }
        added.push(doc);
      } catch (e) {
        toast.error(e instanceof PageCountError ? e.message : `We couldn’t add “${file.name}”.`);
      }
    }
    // Photos: what they probably are, from their shape (the batch decides ID card front/back, mini prints)
    const images = added.filter((d) => fileKind(d.file) === 'image' && !d.product);
    const sizes = await Promise.all(images.map((d) => readImageSize(d.file)));
    const choices = classifyImages(sizes, offeredPhotosRef.current ?? ALL_PHOTOS);
    const batch = newId();
    setSmart((m) => {
      const next = { ...m };
      added.forEach((d) => (next[d.id] = { dismissed: [], colorPages: fileKind(d.file) === 'pdf' ? undefined : null }));
      images.forEach((d, i) => (next[d.id].image = { choice: choices[i], batch }));
      return next;
    });
    setFiles((prev) => [...prev, ...added]);
    setCounting(false);
    // Stay on "What to print": the defaults and suggestions show here; Continue moves on

    // Colour pages of PDFs, one file at a time in the background
    void (async () => {
      for (const d of added) {
        if (fileKind(d.file) !== 'pdf') continue;
        const colorPages = await detectColorPages(d.file);
        patchSmart(d.id, { colorPages });
      }
    })();

    // Immediately preprocess & upload documents in the background
    if (isAuthenticated) {
      for (const doc of added) {
        uploadSingleFile(doc.id, doc.file).catch(() => {});
      }
    }
  }, [isAuthenticated, uploadSingleFile, productPreset, patchSmart]);

  // Photo sheets are a finished PDF: only the number of sheets (copies) can change
  const updateFile = (id: string, patch: Partial<PrintOptions>) =>
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...(isPhotoProductId(f.product) ? (patch.copies !== undefined ? { copies: patch.copies } : {}) : patch) } : f)));

  // ── Photo sheets (passport photos, ID card copies, mini prints) ─────
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoChoice, setPhotoChoice] = useState<{ product?: PhotoProductId; products?: PhotoProductId[]; files?: File[]; sourceIds?: string[] }>({});
  const addPhotoSheet = (sheet: PhotoSheetReady) => {
    if (filesRef.current.length >= MAX_FILES) return toast.error(`You can add up to ${MAX_FILES} documents per order.`);
    // The card shows the server's preview; checkout uses the receipt of the generated PDF
    const preview = dataUrlToFile(sheet.preview, sheet.fileName.replace(/\.pdf$/i, '.jpg'), 'image/jpeg');
    const doc: OrderFile = { ...makeFile(preview, sheet.pages, sheet.options), uploadStatus: 'uploaded', uploadProgress: 100, receipt: sheet.receipt };
    receipts.current.set(doc.id, sheet.receipt);
    // Photos from step 2 are replaced by the sheet made from them
    photoChoice.sourceIds?.forEach((id) => removeFile(id));
    setFiles((prev) => [...prev, doc]);
    setPhotoOpen(false);
    goTo('options');
  };
  const openPhotoSheet = (product?: PhotoProductId, products?: PhotoProductId[], from?: OrderFile[]) => {
    setPhotoChoice({ product, products, files: from?.map((f) => f.file), sourceIds: from?.map((f) => f.id) });
    if (!isAuthenticated) {
      setAuthMode('signin');
      setAuthOpen(true);
      return;
    }
    setPhotoOpen(true);
  };

  const removeFile = (id: string) => {
    const controller = uploadAbortControllers.current.get(id);
    if (controller) controller.abort();
    uploadAbortControllers.current.delete(id);
    uploadPromises.current.delete(id);

    setFiles((prev) => {
      const gone = prev.find((f) => f.id === id);
      if (gone) URL.revokeObjectURL(gone.previewUrl);
      return prev.filter((f) => f.id !== id);
    });
    receipts.current.delete(id);
    setSmart((m) => {
      const rest = { ...m };
      delete rest[id];
      return rest;
    });
  };

  /** A scanned or typed shop code: open that shop, then move on from "Where to print". */
  const openShopCode = (code: string) => {
    setShopFromLink('loading');
    setShopRequest((r) => ({ code, n: (r?.n ?? 0) + 1 }));
    const qs = new URLSearchParams(window.location.search);
    qs.set('shop', code);
    window.history.replaceState(null, '', `${window.location.pathname}?${qs}`);
  };

  useEffect(() => () => {
    uploadAbortControllers.current.forEach((c) => c.abort());
    uploadAbortControllers.current.clear();
    uploadPromises.current.clear();
    filesRef.current.forEach((f) => URL.revokeObjectURL(f.previewUrl));
  }, []);

  // ── Arriving from a shop's QR link ──────────────────────────────────
  useEffect(() => {
    if (!shopRequest) return;
    let stale = false;
    fetch(`/api/shops/${encodeURIComponent(shopRequest.code)}`)
      .then((r) => r.json())
      .then((data) => {
        if (stale) return;
        if (!data?.success) throw new Error(data?.error);
        const s = data.shop;
        setShop({ id: s.partnerId, shopId: s.id, code: s.code, name: s.name, address: [s.address?.street, s.address?.city].filter(Boolean).join(', ') || undefined, point: fromGeoJson(s.location?.coordinates) ?? undefined });
        if (Array.isArray(data.products)) setShopSeed({ code: s.code, products: data.products });
        setShopFromLink('pinned');
        if (shopRequest.n > 0 && activeRef.current === 'shop') goTo(filesRef.current.length ? 'options' : 'files');
      })
      .catch(() => {
        if (stale) return;
        toast.error('We could not find that shop. Choose a shop near you instead.');
        setShopFromLink('off');
        goTo('shop', { push: false });
      });
    return () => {
      stale = true;
    };
  }, [shopRequest, goTo]);

  // ── Arriving from elsewhere: Google sign-in, cart, a template ───────
  useEffect(() => {
    setCartCount(getCart().length);

    const draft = takeOrderDraft<DeliveryAddress>();
    if (draft) {
      setFiles(draft.files.map(({ file, pages, estimatedPages, ...options }) => makeFile(file, pages, options, estimatedPages)));
      setDelivery(draft.delivery);
      if (draft.files.length) goTo('options', { push: false });
      return;
    }

    const editId = search.get('editCartItem');
    if (editId) {
      const item = getCartItem(editId);
      if (!item) {
        toast.error('That cart item no longer exists.');
        router.replace('/order');
      }
      else {
        setFiles([fromCartItem(item)]);
        setEditingCartId(editId);
      }
      return;
    }

    if (search.get('checkout') === 'true') {
      const items = getCart();
      if (items.length) {
        setFiles(items.map(fromCartItem));
        fromCart.current = items.map((i) => i.id);
      }
      return;
    }

    // From the templates flow: the filled document is waiting in sessionStorage
    const pending = sessionStorage.getItem('pendingTemplateDocument');
    if (pending) {
      sessionStorage.removeItem('pendingTemplateDocument');
      (async () => {
        try {
          const t = JSON.parse(pending) as { pdfUrl?: string; wordUrl?: string; templateName?: string };
          const base = (t.templateName || 'document').replace(/[^\w\- ]/g, '').trim().replace(/\s+/g, '-') || 'document';
          for (const [url, ext, type] of [
            [t.pdfUrl, 'pdf', 'application/pdf'],
            [t.wordUrl, 'docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
          ] as const) {
            if (!url) continue;
            const res = await fetch(url).catch(() => null);
            if (!res?.ok) continue;
            await addFiles([new File([await res.blob()], `${base}.${ext}`, { type })]);
            return;
          }
          toast.error('We couldn’t load your document. Download it from the template page and upload it here.');
        } catch {
          toast.error('We couldn’t load your document from the template.');
        }
      })();
    }
    // Runs once on arrival
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── Price & COD eligibility ────────────────────────────────────────
  const shownDelivery = delivery.type === 'delivery' ? deliveryCharge ?? 0 : 0;
  const sums = printingPrice === null ? null : totals(printingPrice, shownDelivery);
  const problem = blocker(files, shop, delivery, deliveryCharge, printingPrice, scheduledSlot);
  const weightKg = useMemo(() => parcelWeight(files), [files]);

  const stepState: StepState = {
    hasShop: Boolean(shop) || shopFromLink === 'loading',
    fileCount: files.length,
    filesOk: files.every((f) => !fileProblem(f)),
    readyToPay: !problem,
  };
  const stepStateRef = useRef(stepState);
  stepStateRef.current = stepState;
  const completed = completedSteps(stepState);
  const furthest = furthestStep(stepState);
  const canOpen = (id: StepId) => stepIndex(id) <= stepIndex(furthest);
  const statusOf = (id: StepId): StepStatus => (id === active ? 'active' : completed[id] ? 'done' : 'upcoming');

  // The URL always names the open step, so browser back/forward moves between steps
  useEffect(() => {
    if (!search.get('editCartItem')) setStepInUrl(activeRef.current, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once on arrival
  }, []);
  const urlStep = search.get('step');
  const editParam = search.get('editCartItem');
  useEffect(() => {
    const want = parseStep(urlStep);
    if (!want || want === activeRef.current || editParam) return;
    focusStep.current = true;
    setActive(clampStep(want, stepStateRef.current));
  }, [urlStep, editParam]);
  // Browser back/forward between steps (also covered by useSearchParams; popstate makes it independent of the router)
  useEffect(() => {
    const onPop = () => {
      if (new URLSearchParams(window.location.search).get('editCartItem')) return;
      const want = parseStep(new URLSearchParams(window.location.search).get('step'));
      if (!want || want === activeRef.current) return;
      const next = clampStep(want, stepStateRef.current);
      activeRef.current = next;
      focusStep.current = true;
      setActive(next);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  // A step that can no longer be open (the last document was removed, the QR shop failed) gives way
  const clamped = clampStep(active, stepState);
  useEffect(() => {
    if (!editParam && clamped !== active) goTo(clamped, { push: false });
  }, [clamped, active, editParam, goTo]);

  // A shop link for a photo product (?product=passport_photo) opens the photo builder on "What to print"
  const photoParam = photoProductFromParam(search.get('product'));
  const photoOpened = useRef(false);
  useEffect(() => {
    if (!photoParam || photoOpened.current || active !== 'files' || authLoading || shopFromLink === 'loading' || shopProducts === undefined) return;
    photoOpened.current = true;
    const offered = offeredPhotos;
    if (offered && !offered.includes(photoParam)) {
      if (!offered.length) return void toast.error('This shop doesn’t print photos. Upload documents instead.');
      openPhotoSheet(offered[0], offered);
      return;
    }
    openPhotoSheet(photoParam, offered?.length ? offered : undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- openPhotoSheet only reads state
  }, [photoParam, active, authLoading, shopFromLink, shopProducts, offeredPhotos]);

  useEffect(() => {
    if (delivery.type !== 'pickup' || !shop?.id || printingPrice === null) {
      setCodInfo(null);
      setPaymentMethod('online');
      return;
    }
    let stale = false;
    const qs = new URLSearchParams({
      partnerId: shop.id,
      deliveryType: delivery.type,
      subtotal: String(printingPrice),
    });
    if (shop.deliveryPoint) qs.set('pickupPoint', shop.deliveryPoint);
    fetch(`/api/cod/eligibility?${qs.toString()}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (stale || !data?.success) return;
        setCodInfo({
          eligible: Boolean(data.eligible),
          reason: data.reason,
          maxOrderAmount: data.maxOrderAmount,
          cashFee: Number(data.cashFee || 0),
        });
        if (!data.eligible) setPaymentMethod('online');
      })
      .catch(() => {
        if (!stale) setCodInfo(null);
      });
    return () => {
      stale = true;
    };
  }, [delivery.type, shop?.id, shop?.deliveryPoint, printingPrice, isAuthenticated]);

  const usingCod = paymentMethod === 'cod' && Boolean(codInfo?.eligible) && delivery.type === 'pickup' && printingPrice !== null;
  // Guest and signed-in totals from the server (first-order discount), refreshed after sign-in
  const printingPaise = printingPrice === null ? null : Math.round(printingPrice * 100);
  const deliveryPaise = Math.round(shownDelivery * 100);
  const deliveryByShop = delivery.type === 'delivery' && speed === 'shop';
  useEffect(() => {
    if (printingPaise === null || authLoading) {
      setQuote(null);
      return;
    }
    let stale = false;
    const qs = new URLSearchParams({ printing: String(printingPaise), delivery: String(deliveryPaise), deliveryByShop: deliveryByShop ? '1' : '0', paymentMethod: usingCod ? 'cod' : 'online' });
    fetch(`/api/checkout/quote?${qs}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((data) => {
        if (!stale) setQuote(data?.success ? data : null);
      })
      .catch(() => {
        if (!stale) setQuote(null);
      });
    return () => {
      stale = true;
    };
  }, [printingPaise, deliveryPaise, deliveryByShop, usingCod, isAuthenticated, authLoading]);
  const discountPaise = isAuthenticated && !usingCod && quote?.signedIn.eligible === true ? quote.signedIn.discountPaise : 0;
  const discountActive = discountPaise > 0;
  const shownFee = usingCod ? codInfo!.cashFee : discountActive ? quote!.signedIn.fee / 100 : (sums?.fee ?? 0);
  const shownTotal = usingCod ? Math.round((printingPrice! + codInfo!.cashFee) * 100) / 100 : discountActive ? quote!.signedIn.total / 100 : (sums?.total ?? null);
  const fullTotal = sums?.total ?? null;

  // ── Cart ───────────────────────────────────────────────────────────
  const addAllToCart = async () => {
    const bad = files.find((f) => fileProblem(f));
    if (bad) return toast.error(`${bad.file.name}: ${fileProblem(bad)}`);
    if (files.some((f) => isPhotoProductId(f.product))) return toast.error('Photo sheets can’t be saved to the cart yet. Order them now instead.');
    setAddingToCart(true);
    try {
      for (const f of files) {
        addToCart({ id: generateCartId(), fileName: f.file.name, fileSize: f.file.size, pageCount: f.pages, printingOptions: cartOptions(f), fileDataUrl: await fileToDataUrl(f.file), fileType: f.file.type, addedAt: Date.now() });
      }
      files.forEach((f) => URL.revokeObjectURL(f.previewUrl));
      setFiles([]);
      receipts.current.clear();
      setCartCount(getCart().length);
      toast.success('Added to your cart');
    } catch {
      toast.error('Your browser couldn’t store these files (the cart holds about 5 MB). Order them now instead.');
    } finally {
      setAddingToCart(false);
    }
  };

  const saveCartEdit = () => {
    const f = files[0];
    if (!editingCartId || !f) return;
    const issue = fileProblem(f);
    if (issue) return toast.error(issue);
    updateCartItem(editingCartId, { printingOptions: cartOptions(f) });
    toast.success('Cart item updated');
    router.push('/cart');
  };

  // ── Pay ────────────────────────────────────────────────────────────
  const goToPayment = (url: string) => {
    fromCart.current.forEach((id) => removeFromCart(id));
    checkoutKey.current = newId();
    window.location.assign(url);
  };

  const openSignIn = () => {
    setAuthMode('signin');
    setAuthOpen(true);
  };
  /** Pay signed in, or (signed out) as a guest with name and phone. */
  const pay = async (guest?: GuestDetails) => {
    const asGuest = !isAuthenticated && Boolean(guest);
    if (!isAuthenticated && !asGuest) return openSignIn();
    if (problem) return toast.error(problem);
    if (asGuest && usingCod) return openSignIn();
    if (!asGuest && (!customer.phone || customer.phone.replace(/\D/g, '').length < 10)) {
      setPhoneOpen(true);
      return;
    }
    setPaying(true);
    setPayingAs(asGuest ? 'guest' : 'account');
    try {
      // Signed out: one guest upload id for all files (httpOnly cookie)
      if (asGuest) await fetch('/api/guest/session', { method: 'POST' }).catch(() => undefined);
      const list = filesRef.current;

      // 1. Check if any file failed to upload
      const failed = list.find((f) => f.uploadStatus === 'error' && !receipts.current.has(f.id));
      if (failed) {
        throw new Error(`“${failed.file.name}” failed to upload. Click Retry on the document card.`);
      }

      // 2. Complete any pending or in-flight uploads
      const pending = list.filter((f) => !receipts.current.has(f.id));
      if (pending.length > 0) {
        for (const f of pending) {
          if (!uploadPromises.current.has(f.id)) {
            uploadSingleFile(f.id, f.file).catch(() => {});
          }
        }
        await Promise.all(
          pending.map((f) => {
            const p = uploadPromises.current.get(f.id);
            return p || uploadSingleFile(f.id, f.file);
          })
        );
      }

      // 3. Double check all receipts are ready
      const missing = filesRef.current.find((f) => !receipts.current.has(f.id));
      if (missing) {
        throw new Error(`Could not complete upload for “${missing.file.name}”. Please try again.`);
      }

      // 4. Checkout: the server prices the order and creates the payment link
      const res = await fetch('/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          idempotencyKey: checkoutKey.current,
          ...(asGuest ? { guest } : { customerInfo: customer }),
          files: list.map((f) => ({
            receipt: receipts.current.get(f.id),
            pageSize: f.pageSize,
            color: f.color,
            sided: f.sided,
            copies: f.copies,
            colorPages: f.color === 'mixed' ? colorPagesOf(f) : undefined,
            service: f.finishing,
            product: f.product,
            bindingType: f.finishing === 'binding' ? f.bindingType : undefined,
            lamination: f.lamination || undefined,
            plasticFile: f.plasticFile || undefined,
            perSheet: f.perSheet,
          })),
          delivery: {
            ...delivery,
            type: delivery.type,
            partnerId: shop!.id,
            shopId: shop!.deliveryPoint ? undefined : shop!.shopId,
            partnerDeliveryPoint: shop!.deliveryPoint,
            speed: delivery.type === 'delivery' ? speed : undefined,
            ...(delivery.type === 'pickup' && scheduledSlot ? { scheduledSlot } : {}),
          },
          expectedDate: scheduledSlot ? scheduledSlot.date : new Date(Date.now() + 5 * 86_400_000).toISOString().slice(0, 10),
          paymentMethod: usingCod && !asGuest ? 'cod' : 'online',
        }),
      });
      const data = await res.json().catch(() => ({ success: false, error: 'Unexpected response from the server' }));
      if (!res.ok || !data.success || (!data.paymentUrl && !data.isCod)) {
        if (res.status !== 409) checkoutKey.current = newId();
        throw new Error(data.error || 'Could not start the payment. Please try again.');
      }

      if (data.isCod) {
        fromCart.current.forEach((id) => removeFromCart(id));
        checkoutKey.current = newId();
        toast.success('COD order placed! Confirm in chat with the shop to start printing.');
        router.push(data.redirectUrl || `/orders/${encodeURIComponent(data.orderId)}`);
        return;
      }

      // Guest: keep the private order link on this device (shown in My orders)
      if (data.guestToken && data.orderId) rememberGuestOrder(data.orderId, data.guestToken);
      // 5. The server's price is final; ask again if it differs from what was shown
      const total = (data.amounts?.total ?? 0) / 100;
      const expected = asGuest ? (quote ? quote.guest.total / 100 : sums?.total) : shownTotal;
      if (expected !== null && expected !== undefined && Math.abs(total - expected) >= 1) {
        setPriceChange({ orderId: data.orderId, total, paymentUrl: data.paymentUrl });
        return;
      }
      goToPayment(data.paymentUrl);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setPaying(false);
      setPayingAs(null);
    }
  };

  const isAnyUploading = files.some((f) => f.uploadStatus === 'uploading');
  const payLabel = !isAuthenticated
    ? 'Sign in to pay'
    : paying
    ? isAnyUploading
      ? 'Uploading documents…'
      : usingCod
      ? 'Placing COD order…'
      : 'Preparing payment…'
    : shownTotal !== null
    ? usingCod
      ? `Place COD Order (${rupees(shownTotal)})`
      : `Pay ${rupees(shownTotal)}`
    : 'Pay';
  // ── Layout ─────────────────────────────────────────────────────────
  const shopName = shop ? (shop.deliveryPoint ? `${shop.deliveryPoint} (${shop.name})` : shop.name) : null;
  /** Where the customer collects the order ("Shop address" / "Pickup Point · …" are list placeholders, not addresses). */
  const pickupPlace = shop
    ? {
        name: shop.deliveryPoint || shop.name,
        address: shop.deliveryPoint || !shop.address || shop.address === 'Shop address' ? undefined : shop.address,
        point: shop.point ?? null,
      }
    : null;
  const priceLine = shopPriceLine(shopProducts, shop?.colorRate);
  const chatHref = shop?.code ? `/chat?shop=${encodeURIComponent(shop.code)}` : '/chat';
  const totalText = shownTotal !== null ? rupees(shownTotal) : null;

  const continueFromShop = () => {
    if (!shop) return toast.error('Choose a print shop first');
    goTo(nextStep('shop', stepState));
  };
  const continueFromOptions = () => {
    const bad = files.find((f) => fileProblem(f));
    if (bad) return toast.error(`${bad.file.name}: ${fileProblem(bad)}`);
    if (!files.length) return goTo('files');
    goTo('pickup');
  };

  const fileCards = files.map((f, i) => (
    <FileCard
      key={f.id}
      file={f}
      index={i}
      finishing={finishing}
      paperSizes={paperSizes}
      onChange={(patch) => updateFile(f.id, patch)}
      onRemove={() => removeFile(f.id)}
      onRetryUpload={() => {
        void uploadSingleFile(f.id, f.file).catch((err) => {
          toast.error(err instanceof Error ? err.message : 'Upload failed');
        });
      }}
    />
  ));

  // ── Step 2: defaults as chips, suggestions, what each photo is ─────
  const suggestionsFor = (f: OrderFile): Suggestion[] => {
    const sm = smart[f.id];
    return documentSuggestions({ pages: f.pages, options: f, colorPages: sm?.colorPages ?? undefined }, shopCapabilities(shopProducts, f.pageSize), shop?.pricing).filter(
      (x) => !sm?.dismissed.includes(x.id)
    );
  };
  const photoChoiceOf = (f: OrderFile): PhotoProductId | null => {
    const c = smart[f.id]?.image?.choice;
    return c && c !== 'document' ? c : null;
  };
  /** The photos to make one sheet from: this one and the others added with it that have the same choice. */
  const makeSheetFrom = (f: OrderFile) => {
    const product = photoChoiceOf(f);
    if (!product) return;
    const batch = smart[f.id]?.image?.batch;
    const group = files.filter((x) => smart[x.id]?.image?.batch === batch && photoChoiceOf(x) === product);
    openPhotoSheet(product, offeredPhotos?.length ? offeredPhotos : undefined, group);
  };
  const pendingPhoto = files.find((f) => photoChoiceOf(f));
  const filesReady = files.length > 0 && !counting && stepState.filesOk;
  const continueFromFiles = () => {
    if (!filesReady) return;
    // Photos chosen as ID card / passport / mini prints are made into a sheet first
    if (pendingPhoto) return makeSheetFrom(pendingPhoto);
    goTo('options');
  };
  const smartRows = files.length ? (
    <ul className="space-y-2" aria-label="Your files">
      {files.map((f) => {
        const im = smart[f.id]?.image;
        return (
          <SmartFileRow
            key={f.id}
            file={f}
            chips={defaultChips(f)}
            suggestions={suggestionsFor(f)}
            image={
              im
                ? {
                    choice: im.choice,
                    choices: imageChoices(offeredPhotos ?? ALL_PHOTOS),
                    onChoose: (choice) => patchSmart(f.id, { image: { ...im, choice } }),
                    onMakeSheet: () => makeSheetFrom(f),
                  }
                : undefined
            }
            onApply={(x) => updateFile(f.id, x.patch)}
            onDismiss={(x) => patchSmart(f.id, { dismissed: [...(smart[f.id]?.dismissed ?? []), x.id] })}
            onRemove={() => removeFile(f.id)}
          />
        );
      })}
    </ul>
  ) : null;

  const breakdown = (
    <dl className="space-y-1.5 text-sm">
      <div className="flex items-center justify-between gap-2">
        <dt className="text-muted-foreground">Printing</dt>
        <dd className="tabular-nums font-medium">
          {printingPrice !== null ? rupees(printingPrice) : <span className="text-xs font-normal text-muted-foreground">{files.length ? 'Calculating…' : 'Add a document'}</span>}
        </dd>
      </div>
      <div className="flex items-center justify-between gap-2">
        <dt className="flex items-center gap-1.5 text-muted-foreground"><Truck className="size-4" aria-hidden />{delivery.type === 'delivery' ? 'Delivery' : 'Pickup'}</dt>
        <dd className="tabular-nums">{delivery.type === 'pickup' ? 'Free' : deliveryCharge === null ? 'Choose' : rupees(deliveryCharge)}</dd>
      </div>
      {discountActive ? (
        <div className="flex items-center justify-between gap-2 text-emerald-700 dark:text-emerald-400" data-testid="discount-row">
          <dt>First-order discount</dt>
          <dd className="tabular-nums">−{rupees(discountPaise / 100)}</dd>
        </div>
      ) : null}
      {sums && (!usingCod || shownFee > 0) ? (
        <div className="flex items-center justify-between gap-2">
          <dt className="text-muted-foreground">{usingCod ? 'Cash handling fee' : 'Processing fee (3%)'}</dt>
          <dd className="tabular-nums">{rupees(shownFee)}</dd>
        </div>
      ) : null}
    </dl>
  );

  const paymentChoice = (
    <div className="space-y-3">
      <h3 className="text-sm font-semibold" id="payment-method-label">Payment method</h3>
      {delivery.type === 'pickup' ? (
        <>
          <div role="radiogroup" aria-labelledby="payment-method-label" className="grid gap-3 sm:grid-cols-2">
            <button
              type="button"
              role="radio"
              aria-checked={!usingCod}
              onClick={() => setPaymentMethod('online')}
              className={cn(
                'rounded-xl border p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring',
                !usingCod ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'bg-background hover:bg-muted/50'
              )}
            >
              <span className="flex items-center gap-2 font-medium"><Lock className="size-4 text-primary" aria-hidden />Razorpay</span>
              <span className="mt-1 block text-xs text-muted-foreground">UPI · Cards · NetBanking</span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={usingCod}
              disabled={!codInfo?.eligible}
              onClick={() => codInfo?.eligible && setPaymentMethod('cod')}
              className={cn(
                'rounded-xl border p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
                usingCod ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'bg-background hover:bg-muted/50'
              )}
            >
              <span className="flex items-center gap-2 font-medium"><Banknote className="size-4 text-primary" aria-hidden />Cash on Pickup</span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {codInfo?.eligible ? (codInfo.cashFee > 0 ? `+${rupees(codInfo.cashFee)} cash fee` : 'Approved in chat') : 'Unavailable'}
              </span>
            </button>
          </div>
          {codInfo && !codInfo.eligible && codInfo.reason ? (
            <p className="text-xs text-muted-foreground">{codInfo.reason}</p>
          ) : usingCod ? (
            <p className="text-xs text-muted-foreground">Shop approves in chat before printing. Pay cash at the counter when collecting; the shop confirms it.</p>
          ) : null}
        </>
      ) : (
        <p className="flex items-center gap-2 rounded-xl border bg-muted/30 p-4 text-sm">
          <Lock className="size-4 text-primary" aria-hidden />
          Pay online with Razorpay (UPI, cards, NetBanking). Cash is only for pickup orders.
        </p>
      )}
    </div>
  );

  const payButton = (
    <Button size="lg" className="h-12 w-full text-base" onClick={() => pay()} disabled={paying || (isAuthenticated && Boolean(problem))}>
      {paying ? <Loader2 className="animate-spin" /> : <Lock />}
      {payLabel}
    </Button>
  );

  const continueButton = (onClick: () => void, disabled?: boolean, label = 'Continue') => (
    <Button size="lg" className="h-12 w-full text-base sm:w-auto sm:min-w-48" onClick={onClick} disabled={disabled}>
      {label}
      <ArrowRight aria-hidden />
    </Button>
  );

  // The current step's main button, for the phone's bottom bar
  const mobileAction =
    active === 'shop' ? (
      <Button onClick={continueFromShop} disabled={!shop}>Continue<ArrowRight aria-hidden /></Button>
    ) : active === 'files' ? (
      files.length ? <Button onClick={continueFromFiles} disabled={!filesReady}>Continue<ArrowRight aria-hidden /></Button> : null
    ) : active === 'options' ? (
      <Button onClick={continueFromOptions} disabled={!stepState.filesOk || !files.length}>Continue<ArrowRight aria-hidden /></Button>
    ) : (
      isAuthenticated ? (
        <Button onClick={() => pay()} disabled={paying || Boolean(problem)}>{paying ? <Loader2 className="animate-spin" /> : null}{payLabel}</Button>
      ) : (
        // Signed out: the two ways to pay are in step 4 (sign in, or pay as a guest)
        <Button onClick={() => (usingCod ? openSignIn() : document.getElementById('pay-options')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))} disabled={paying}>
          {paying ? <Loader2 className="animate-spin" /> : null}{usingCod ? 'Sign in for cash' : 'Choose how to pay'}
        </Button>
      )
    );
  const mobileHint =
    active === 'shop'
      ? shop ? shopName : 'Finding the nearest shop…'
      : active === 'files'
      ? files.length ? filesLine(files) : 'Add a document to continue'
      : active === 'options'
      ? files.find((f) => fileProblem(f)) ? fileProblem(files.find((f) => fileProblem(f))!) : 'Total'
      : problem && isAuthenticated ? problem : 'Total';

  const summary = (
    <Card>
      <CardHeader><CardTitle>Your order</CardTitle></CardHeader>
      <CardContent className="space-y-4 text-sm">
        {!editingCartId ? (
          <div className="flex items-start gap-2.5">
            <Store className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
            <div className="min-w-0">
              {shop ? (
                <>
                  <p className="truncate font-medium" title={shopName ?? undefined}>{shopName}</p>
                  {shop.distance !== undefined ? <p className="text-xs text-muted-foreground">{shop.distance.toFixed(1)} km away</p> : null}
                </>
              ) : (
                <p className="flex items-center gap-1 text-xs text-muted-foreground"><Loader2 className="size-3 animate-spin" aria-hidden />Finding the nearest shop…</p>
              )}
            </div>
          </div>
        ) : null}
        {files.length ? (
          <ul className="space-y-2.5">
            {files.map((f) => {
              const { base, ext } = splitFileName(f.file.name);
              return (
                <li key={f.id} className="flex min-w-0 items-start gap-2.5">
                  <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate font-medium" title={f.file.name}>{base}</span>
                      {ext ? <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-semibold uppercase text-muted-foreground">{ext}</span> : null}
                    </div>
                    <span className="block truncate text-xs text-muted-foreground">
                      {f.pages} {f.pages === 1 ? 'page' : 'pages'}{f.estimatedPages ? ' (est)' : ''} · {describeOptions(f)}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="flex items-center gap-2.5 text-xs text-muted-foreground"><FileText className="size-4 opacity-60" aria-hidden />No documents added yet.</p>
        )}
        {!editingCartId ? (
          <>
            <div className="flex items-start gap-2.5">
              <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
              <p className="min-w-0 text-xs text-muted-foreground">
                {pickupLine({ type: delivery.type, deliveryPoint: shop?.deliveryPoint, shopName: shop?.name, city: delivery.type === 'delivery' ? delivery.city : undefined, slot: scheduledSlot })}
              </p>
            </div>
            <Separator />
            {breakdown}
            <Separator />
            <div className="flex items-baseline justify-between">
              <span className="font-medium">Total</span>
              {totalText ? (
                <span className="text-2xl font-semibold tabular-nums">{totalText}</span>
              ) : (
                <span className="text-sm text-muted-foreground">{files.length ? (shop ? 'Calculating…' : 'Choose a shop') : 'Add a document'}</span>
              )}
            </div>
            {files.length ? (
              <Button variant="outline" className="w-full" onClick={addAllToCart} disabled={addingToCart || paying}>
                {addingToCart ? <Loader2 className="animate-spin" /> : <ShoppingCart />}Save to cart for later
              </Button>
            ) : null}
          </>
        ) : (
          <div className="space-y-2">
            <Button className="w-full" onClick={saveCartEdit} disabled={!files.length}>Save changes</Button>
            <Button variant="outline" className="w-full" asChild><Link href="/cart">Cancel</Link></Button>
          </div>
        )}
        {isAnyUploading ? (
          <div className="flex items-center gap-2 rounded-lg border bg-muted/40 p-2.5 text-xs text-muted-foreground" role="status">
            <div className="size-2 shrink-0 animate-ping rounded-full bg-primary" />
            <span className="truncate">Uploading documents in background…</span>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-32 pt-8 sm:px-6 sm:pt-10 lg:pb-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">{editingCartId ? 'Edit cart item' : 'Order prints'}</h1>
          <p className="mt-1 text-muted-foreground">
            {editingCartId ? 'Change the print options, then save.' : 'Four quick steps: choose a shop, add your files, set the options, then pick up and pay.'}
          </p>
        </div>
        {!editingCartId && cartCount ? (
          <Button variant="outline" asChild><Link href="/cart"><ShoppingCart />Cart ({cartCount})</Link></Button>
        ) : null}
      </div>

      {!editingCartId ? (
        <div className="mt-8">
          <StepProgress active={active} done={completed} canOpen={canOpen} onOpen={(id) => goTo(id)} />
        </div>
      ) : null}

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {editingCartId ? (
            <div className="space-y-4">{fileCards}</div>
          ) : (
            <>
              {/* 1. Where to print */}
              <StepSection
                step={STEPS[0]}
                status={statusOf('shop')}
                summary={shopLine(shop)}
                onEdit={() => goTo('shop')}
                description="We picked the nearest shop for you. Change it from the list or the map, or scan the shop’s QR code."
                persistent={
                  // Hidden, not unmounted: the shop list keeps pricing the order
                  <div className={cn('space-y-3', !shopListOpen && shop && 'hidden')}>
                    <h3 className="text-sm font-semibold">Choose another shop</h3>
                    <ShopPicker
                      files={files}
                      autoSelect={shopFromLink === 'off'}
                      value={shop}
                      onChange={(choice, price) => {
                        const changed = choice.id !== shop?.id || choice.shopId !== shop?.shopId || choice.deliveryPoint !== shop?.deliveryPoint;
                        setShop(choice);
                        setPrintingPrice(price);
                        if (changed) {
                          setScheduledSlot(null);
                          if (choice.deliveryPoint) {
                            setDelivery({ type: 'pickup' });
                            setDeliveryCharge(0);
                          } else {
                            const delivers = Boolean(choice.delivery?.courier || choice.delivery?.self);
                            if (!delivers) setDelivery((d) => ({ ...d, type: 'pickup' }));
                            setDeliveryCharge(delivers && delivery.type === 'delivery' ? null : 0);
                          }
                        }
                      }}
                    />
                  </div>
                }
                footer={
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    {shop ? (
                      <Button variant="outline" aria-expanded={shopListOpen} onClick={() => setShopListOpen((o) => !o)}>
                        <Store aria-hidden />{shopListOpen ? 'Hide other shops' : 'Change shop'}
                      </Button>
                    ) : null}
                    <Button variant="outline" onClick={() => setScanOpen(true)}><QrCode aria-hidden />Scan shop QR</Button>
                    <div className="max-lg:hidden">{continueButton(continueFromShop, !shop)}</div>
                  </div>
                }
              >
                {shop ? (
                  <div className="rounded-xl border border-primary/25 bg-primary/5 p-4" data-testid="selected-shop">
                    <div className="flex items-start gap-3">
                      <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><Store className="size-5" aria-hidden /></span>
                      <div className="min-w-0 flex-1">
                        <p className="text-xs font-medium uppercase tracking-wide text-primary">Printing at</p>
                        <p className="truncate text-base font-semibold">{shopName}</p>
                        {shop.address && !shop.deliveryPoint ? <p className="truncate text-sm text-muted-foreground">{shop.address}</p> : null}
                        {shop.deliveryPoint ? <p className="text-sm text-muted-foreground">Free pickup point, delivered by {shop.name}</p> : null}
                      </div>
                      {shop.distance !== undefined ? (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                          <MapPin className="size-3" aria-hidden />
                          {shop.distance.toFixed(1)} km
                        </span>
                      ) : null}
                    </div>
                    {shopProducts === undefined ? (
                      <Skeleton className="mt-3 h-4 w-3/4" />
                    ) : priceLine ? (
                      <p className="mt-3 border-t border-primary/15 pt-3 text-sm text-foreground/80" data-testid="shop-prices">{priceLine}</p>
                    ) : null}
                    {pickupPlace ? <GetThere {...pickupPlace} className="mt-3" /> : null}
                  </div>
                ) : (
                  <div className="flex items-center gap-3 rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
                    <Loader2 className="size-4 animate-spin" aria-hidden />
                    {shopFromLink === 'loading' ? 'Opening the shop…' : 'Finding the nearest shop…'}
                  </div>
                )}
              </StepSection>

              {/* 2. What to print */}
              <StepSection
                step={STEPS[1]}
                status={statusOf('files')}
                summary={filesLine(files)}
                onEdit={canOpen('files') ? () => goTo('files') : undefined}
                description={files.length ? 'We picked the cheapest options. Tap a suggestion to change them, or change anything in the next step.' : 'PDF, Word or photos. We pick the print options for you.'}
                footerDesktopOnly
                footer={files.length ? <div className="flex justify-end">{continueButton(continueFromFiles, !filesReady, `Continue with ${files.length} ${files.length === 1 ? 'document' : 'documents'}`)}</div> : undefined}
              >
                {files.length ? (
                  <>
                    {/* Files first once something is uploaded; adding more is a small button */}
                    {smartRows}
                    <FileDropzone inputRef={fileInput} onFiles={(l) => addFiles(l)} busy={counting} compact />
                  </>
                ) : (
                  <>
                    <FileDropzone inputRef={fileInput} onFiles={(l) => addFiles(l)} busy={counting} />
                    <p className="text-center text-[13px] text-muted-foreground" data-testid="no-file-links">
                      No file?{' '}
                      <Link href={chatHref} className="font-medium text-primary underline-offset-4 hover:underline">Order in chat</Link>
                      {' · '}
                      <Link href="/templates" className="font-medium text-primary underline-offset-4 hover:underline">Fill a template</Link>
                    </p>
                  </>
                )}
              </StepSection>

              {/* 3. How to print */}
              <StepSection
                step={STEPS[2]}
                status={statusOf('options')}
                summary={pendingPhoto ? 'Set when you make the photo sheet' : optionsLine(files)}
                onEdit={canOpen('options') ? () => goTo('options') : undefined}
                description="A4, black & white, single-sided, 1 copy unless you change it."
                footer={
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <Button variant="link" className="h-auto p-0" onClick={() => goTo('files')}>+ Add more files</Button>
                    <div className="max-lg:hidden">{continueButton(continueFromOptions, !stepState.filesOk || !files.length)}</div>
                  </div>
                }
              >
                <div className="space-y-4">{fileCards}</div>
              </StepSection>

              {/* 4. Pickup & pay */}
              <StepSection
                step={STEPS[3]}
                status={statusOf('pickup')}
                summary={pickupLine({ type: delivery.type, deliveryPoint: shop?.deliveryPoint, shopName: shop?.name, city: delivery.type === 'delivery' ? delivery.city : undefined, slot: scheduledSlot })}
                onEdit={canOpen('pickup') ? () => goTo('pickup') : undefined}
                description={shop ? `From ${shopName}` : undefined}
              >
                {shop ? (
                  <>
                    {shop.deliveryPoint ? (
                      <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/20 bg-primary/5 p-4 text-sm">
                        <span className="flex items-center gap-2">
                          <Store className="size-4 shrink-0 text-primary" aria-hidden />
                          <span>Free pickup at <strong>{shop.deliveryPoint}</strong> (delivered by {shop.name})</span>
                        </span>
                        <span className="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">Free</span>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <h3 className="text-sm font-semibold">Pickup or delivery</h3>
                        <DeliveryChooser
                          partnerId={shop.id}
                          shop={shop.delivery}
                          shopName={shop.name}
                          weightKg={weightKg}
                          value={delivery}
                          speed={speed}
                          onChange={(next, nextSpeed, charge) => {
                            if (next.type !== delivery.type) setScheduledSlot(null);
                            setDelivery(next);
                            setSpeed(nextSpeed);
                            setDeliveryCharge(next.type === 'pickup' ? 0 : charge);
                          }}
                        />
                      </div>
                    )}
                    {delivery.type === 'pickup' ? (
                      <div className="space-y-3">
                        <h3 className="text-sm font-semibold">Pickup time</h3>
                        <SchedulePicker
                          partnerId={shop.id}
                          target={shop.deliveryPoint ? 'pickup_point' : 'store'}
                          pickupPoint={shop.deliveryPoint}
                          locationLabel={shop.deliveryPoint || shop.name}
                          value={scheduledSlot}
                          onChange={setScheduledSlot}
                        />
                        {pickupPlace && hasDestination(pickupPlace) ? (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/20 p-3" data-testid="pickup-get-there">
                            <p className="min-w-0 text-sm">
                              <span className="flex items-center gap-1.5 font-medium"><MapPin className="size-4 shrink-0 text-primary" aria-hidden />Collect at {pickupPlace.name}</span>
                              {pickupPlace.address ? <span className="block truncate text-muted-foreground">{pickupPlace.address}</span> : null}
                            </p>
                            <GetThere {...pickupPlace} />
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <Separator />
                    {paymentChoice}
                    <div className="space-y-3 rounded-xl border bg-muted/20 p-4">
                      {breakdown}
                      <Separator />
                      <div className="flex items-baseline justify-between">
                        <span className="font-medium">Total</span>
                        {totalText ? (
                          <span className="flex items-baseline gap-2">
                            {discountActive && fullTotal !== null ? (
                              <s className="text-sm tabular-nums text-muted-foreground" data-testid="order-full-total" aria-label={`was ${rupees(fullTotal)}`}>{rupeesExact(Math.round(fullTotal * 100))}</s>
                            ) : null}
                            <span className="text-2xl font-semibold tabular-nums" data-testid="order-total">{totalText}</span>
                          </span>
                        ) : <span className="text-sm text-muted-foreground">Calculating…</span>}
                      </div>
                      {discountActive && quote ? (
                        <p className="text-xs text-emerald-700 dark:text-emerald-400" data-testid="discount-note">
                          {discountBadge(discountPaise, quote.signedIn.percent, quote.signedIn.capped)} · first-order discount for signing in
                        </p>
                      ) : null}
                      {isAuthenticated ? (
                        <div className="space-y-2 max-lg:hidden">
                          {payButton}
                          {problem ? <p className="text-center text-xs text-muted-foreground">{problem}</p> : null}
                        </div>
                      ) : usingCod ? (
                        <div className="space-y-2" data-testid="cod-signin-note">
                          <p className="text-sm">Cash on pickup needs sign-in, so the shop can confirm the order with you in chat. Sign in to place a cash order, or choose Razorpay to pay online without signing in.</p>
                          <Button size="lg" className="h-11 w-full" onClick={openSignIn}>Sign in for cash on pickup</Button>
                        </div>
                      ) : (
                        <PayChoiceCards
                          quote={quote}
                          fallbackTotal={sums ? Math.round(sums.total * 100) : null}
                          paying={payingAs}
                          problem={problem}
                          onSignIn={openSignIn}
                          onGuestPay={(g) => void pay(g)}
                        />
                      )}
                      <p className="text-xs text-muted-foreground">
                        {usingCod
                          ? 'Cash on Pickup: confirm your order in chat with the shop, then pay cash at the counter when you collect. The shop confirms your payment.'
                          : 'The price is confirmed before you pay. Online payments are processed by Razorpay; the shop is paid when your order is printed.'}
                      </p>
                    </div>
                  </>
                ) : null}
              </StepSection>
            </>
          )}
        </div>

        {/* Summary: beside the steps on desktop; on phones only while editing a cart item */}
        <aside className={cn('lg:sticky lg:top-24 lg:self-start', !editingCartId && 'max-lg:hidden')}>{summary}</aside>
      </div>

      {/* Phone: the total and the current step's main button */}
      {!editingCartId ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur lg:hidden" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }} data-testid="mobile-step-bar">
          <div className="mx-auto flex max-w-6xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-xs text-muted-foreground">{pendingPhoto ? 'Price shows once the sheet is made' : mobileHint}</p>
              <p className="text-lg font-semibold tabular-nums">{(pendingPhoto ? null : totalText) ?? <span className="text-sm font-normal text-muted-foreground">Step {stepInfo(active).n} of 4</span>}</p>
            </div>
            {files.length && active === 'pickup' ? (
              <Button variant="outline" size="icon" onClick={addAllToCart} disabled={addingToCart || paying} aria-label="Save to cart for later"><ShoppingCart /></Button>
            ) : null}
            {mobileAction}
          </div>
        </div>
      ) : null}

      <ScanShopDialog
        open={scanOpen}
        onOpenChange={setScanOpen}
        onCode={(code) => {
          setScanOpen(false);
          openShopCode(code);
        }}
      />

      <Dialog open={Boolean(priceChange)} onOpenChange={(o) => !o && setPriceChange(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>The price changed to {priceChange ? rupees(priceChange.total) : ''}</DialogTitle>
            <DialogDescription>
              After uploading, the shop’s price for order #{priceChange?.orderId} is {priceChange ? rupees(priceChange.total) : ''} (it was shown as {sums ? rupees(sums.total) : '—'}). This usually means a page count was corrected.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setPriceChange(null); router.push('/my-orders'); }}>Not now</Button>
            <Button onClick={() => priceChange && goToPayment(priceChange.paymentUrl)}>Pay {priceChange ? rupees(priceChange.total) : ''}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <InlineAuthModal
        isOpen={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthSuccess={() => setAuthOpen(false)}
        initialMode={authMode}
        onBeforeGoogleSignIn={async () => {
          const kept = await saveOrderDraft(files, delivery);
          if (!kept && files.length) toast('Your files are too large to keep during sign-in. Please add them again afterwards.');
        }}
      />
      <Dialog open={photoOpen} onOpenChange={setPhotoOpen}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Passport & photo prints</DialogTitle>
            <DialogDescription>Crop your photo and we lay it out on A4 at the exact size, ready to cut.</DialogDescription>
          </DialogHeader>
          {photoOpen && <PhotoSheetBuilder onReady={addPhotoSheet} onCancel={() => setPhotoOpen(false)} initialProduct={photoChoice.product} products={photoChoice.products} initialFiles={photoChoice.files} />}
        </DialogContent>
      </Dialog>
      <InlinePhoneModal isOpen={phoneOpen} onClose={() => setPhoneOpen(false)} onPhoneSaved={(phone) => setCustomer((c) => ({ ...c, phone }))} />
    </div>
  );
}

export default function OrderPage() {
  return (
    <Suspense fallback={<div className="mx-auto max-w-6xl px-4 py-10"><Loader2 className="size-6 animate-spin text-muted-foreground" aria-label="Loading" /></div>}>
      <OrderPageContent />
    </Suspense>
  );
}
