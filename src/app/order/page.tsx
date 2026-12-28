'use client';

import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import toast from 'react-hot-toast';
import { Banknote, CalendarClock, CheckCircle2, FileText, Loader2, Lock, MapPin, ShoppingCart, Store, Truck } from 'lucide-react';
import { useAuth } from '@/hooks/useAuth';
import InlineAuthModal from '@/components/InlineAuthModal';
import InlinePhoneModal from '@/components/InlinePhoneModal';
import { DeliveryChooser, type DeliveryAddress, type DeliverySpeedChoice } from '@/components/order/DeliveryChooser';
import { ShopPicker, type ShopChoice } from '@/components/order/ShopPicker';
import { SchedulePicker } from '@/components/order/SchedulePicker';
import type { ScheduledSlotSelection } from '@/lib/scheduling';
import { FileCard } from '@/components/order/FileCard';
import { FileDropzone } from '@/components/order/FileDropzone';
import { PhotoSheetBuilder, type PhotoSheetReady } from '@/components/photo/PhotoSheetBuilder';
import { ServiceStep, type ShopProductsSeed } from '@/components/order/ServiceStep';
import { isPhotoProductId, type PhotoProductId } from '@/lib/photo/layout';
import { countPages, PageCountError, uploadFile } from '@/lib/order/client';
import { colorPagesOf, DEFAULT_OPTIONS, describeOptions, fileProblem, MAX_FILES, parcelWeight, splitFileName, totals, type Finishing, type OrderFile, type PrintOptions } from '@/lib/order/files';
import { saveOrderDraft, takeOrderDraft } from '@/lib/orderStatePersistence';
import { applyServiceToFile, EMPTY_SELECTION, finishingOptions, presetForNewFiles, selectService } from '@/lib/order/serviceStep';
import { useShopProducts } from '@/lib/order/useShopProducts';
import { getProduct, type ProductId } from '@/lib/catalog';
import { addToCart, dataUrlToFile, fileToDataUrl, generateCartId, getCart, getCartItem, removeFromCart, updateCartItem, type CartItem } from '@/lib/cartUtils';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
const newId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

interface Customer {
  name: string;
  email: string;
  phone: string;
}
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
  const { user, isAuthenticated } = useAuth();

  const [files, setFiles] = useState<OrderFile[]>([]);
  const [counting, setCounting] = useState(false);
  const [shop, setShop] = useState<ShopChoice | undefined>();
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
  const [addingToCart, setAddingToCart] = useState(false);
  const [priceChange, setPriceChange] = useState<PriceChange | null>(null);
  const [editingCartId, setEditingCartId] = useState<string | null>(null);
  const [cartCount, setCartCount] = useState(0);
  // Arriving from a shop's QR link (/s/<code> → /order?shop=<code>&product=<id>): that shop is chosen
  // A scanned or typed shop code (ServiceStep) asks again with a new n
  const shopCode = search.get('shop');
  const [shopRequest, setShopRequest] = useState(() => (shopCode ? { code: shopCode, n: 0 } : null));
  const [shopFromLink, setShopFromLink] = useState<'loading' | 'pinned' | 'off'>(shopCode ? 'loading' : 'off');
  const [shopSeed, setShopSeed] = useState<ShopProductsSeed | null>(null);
  // Binding types, lamination and plastic files the chosen shop offers, shown on each document
  const shopProducts = useShopProducts(shop, shopSeed);
  const finishing = useMemo(() => finishingOptions(shopProducts), [shopProducts]);
  // Step 1: the service card the customer tapped (preselected by ?product=) and the options it presets
  const [service, setService] = useState(() => selectService(EMPTY_SELECTION, search.get('product')));
  const productPreset = useMemo(() => presetForNewFiles(service), [service]);
  const fileInput = useRef<HTMLInputElement>(null);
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
    setFiles((prev) => [...prev, ...added]);
    setCounting(false);

    // Immediately preprocess & upload documents in the background
    if (isAuthenticated) {
      for (const doc of added) {
        uploadSingleFile(doc.id, doc.file).catch(() => {});
      }
    }
  }, [isAuthenticated, uploadSingleFile, productPreset]);

  // Photo sheets are a finished PDF: only the number of sheets (copies) can change
  const updateFile = (id: string, patch: Partial<PrintOptions>) =>
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...(isPhotoProductId(f.product) ? (patch.copies !== undefined ? { copies: patch.copies } : {}) : patch) } : f)));

  // ── Photo sheets (passport photos, ID card copies, mini prints) ─────
  const [photoOpen, setPhotoOpen] = useState(false);
  const [photoChoice, setPhotoChoice] = useState<{ product?: PhotoProductId; products?: PhotoProductId[] }>({});
  const addPhotoSheet = (sheet: PhotoSheetReady) => {
    if (filesRef.current.length >= MAX_FILES) return toast.error(`You can add up to ${MAX_FILES} documents per order.`);
    // The card shows the server's preview; checkout uses the receipt of the generated PDF
    const preview = dataUrlToFile(sheet.preview, sheet.fileName.replace(/\.pdf$/i, '.jpg'), 'image/jpeg');
    const doc: OrderFile = { ...makeFile(preview, sheet.pages, sheet.options), uploadStatus: 'uploaded', uploadProgress: 100, receipt: sheet.receipt };
    receipts.current.set(doc.id, sheet.receipt);
    setFiles((prev) => [...prev, doc]);
    setPhotoOpen(false);
  };
  const openPhotoSheet = (product?: PhotoProductId, products?: PhotoProductId[]) => {
    setPhotoChoice({ product, products });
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
  };

  // ── Step 1: choosing a service ────────────────────────────────────
  const chooseService = (id: ProductId) => {
    setService((s) => selectService(s, id));
    // Finishing (binding, lamination, plastic file) also applies to documents already added
    if (getProduct(id)?.category === 'finishing') setFiles((prev) => prev.map((f) => applyServiceToFile(f, id)));
  };
  const showShopPicker = () => {
    setShopFromLink('off');
    requestAnimationFrame(() => document.getElementById('shop-step')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  };
  const openShopCode = (code: string) => {
    setShopFromLink('loading');
    setShopRequest((r) => ({ code, n: (r?.n ?? 0) + 1 }));
    router.push(`/order?shop=${encodeURIComponent(code)}`, { scroll: false });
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
        setShop({ id: s.partnerId, shopId: s.id, code: s.code, name: s.name, address: [s.address?.street, s.address?.city].filter(Boolean).join(', ') || undefined });
        if (Array.isArray(data.products)) setShopSeed({ code: s.code, products: data.products });
        setShopFromLink('pinned');
      })
      .catch(() => {
        if (stale) return;
        toast.error('We could not find that shop. Choose a shop near you instead.');
        setShopFromLink('off');
      });
    return () => {
      stale = true;
    };
  }, [shopRequest]);

  // ── Arriving from elsewhere: Google sign-in, cart, a template ───────
  useEffect(() => {
    setCartCount(getCart().length);

    const draft = takeOrderDraft<DeliveryAddress>();
    if (draft) {
      setFiles(draft.files.map(({ file, pages, estimatedPages, ...options }) => makeFile(file, pages, options, estimatedPages)));
      setDelivery(draft.delivery);
      return;
    }

    const editId = search.get('editCartItem');
    if (editId) {
      const item = getCartItem(editId);
      if (!item) toast.error('That cart item no longer exists.');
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
  const shownFee = usingCod ? codInfo!.cashFee : (sums?.fee ?? 0);
  const shownTotal = usingCod ? Math.round((printingPrice! + codInfo!.cashFee) * 100) / 100 : (sums?.total ?? null);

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

  const pay = async () => {
    if (!isAuthenticated) {
      setAuthMode('signin');
      setAuthOpen(true);
      return;
    }
    if (problem) return toast.error(problem);
    if (!customer.phone || customer.phone.replace(/\D/g, '').length < 10) {
      setPhoneOpen(true);
      return;
    }
    setPaying(true);
    try {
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
          customerInfo: customer,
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
          paymentMethod: usingCod ? 'cod' : 'online',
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

      // 5. The server's price is final; ask again if it differs from what was shown
      const total = (data.amounts?.total ?? 0) / 100;
      if (sums && Math.abs(total - sums.total) >= 1) {
        setPriceChange({ orderId: data.orderId, total, paymentUrl: data.paymentUrl });
        return;
      }
      goToPayment(data.paymentUrl);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setPaying(false);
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
  const step = (n: number, done: boolean) => (
    <span className={cn('grid size-7 shrink-0 place-items-center rounded-full text-sm font-semibold', done ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground')} aria-hidden>
      {done ? <CheckCircle2 className="size-4" /> : n}
    </span>
  );

  return (
    <div className="mx-auto max-w-6xl px-4 pb-32 pt-10 sm:px-6 lg:pb-16">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">{editingCartId ? 'Edit cart item' : 'Order prints'}</h1>
          <p className="mt-1 text-muted-foreground">
            {editingCartId ? 'Change the print options, then save.' : 'Upload documents, choose a shop near you, and pick them up or get them delivered.'}
          </p>
        </div>
        {!editingCartId && cartCount ? (
          <Button variant="outline" asChild><Link href="/cart"><ShoppingCart />Cart ({cartCount})</Link></Button>
        ) : null}
      </div>

      <div className="mt-8 grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-6 min-w-0">
          {/* 1. Service */}
          {editingCartId ? null : (
            <ServiceStep
              shop={shop}
              shopLoading={shopFromLink === 'loading'}
              shopProductsSeed={shopSeed}
              selectedId={service.selectedId}
              onSelect={chooseService}
              onChooseFiles={() => fileInput.current?.click()}
              onChoosePhotos={(product, offered) => openPhotoSheet(product, offered)}
              onChooseShop={showShopPicker}
              onShopCode={openShopCode}
              hasFiles={files.length > 0}
              busy={counting}
              stepBadge={step(1, Boolean(service.selectedId))}
            />
          )}

          {/* 2. Documents */}
          <Card>
            <CardHeader className="flex flex-row items-start gap-3 space-y-0">
              {step(editingCartId ? 1 : 2, files.length > 0 && files.every((f) => !fileProblem(f)))}
              <div className="flex-1">
                <CardTitle>Documents</CardTitle>
                <CardDescription>Each document has its own print options.</CardDescription>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {files.map((f, i) => (
                <FileCard
                  key={f.id}
                  file={f}
                  index={i}
                  finishing={finishing}
                  onChange={(patch) => updateFile(f.id, patch)}
                  onRemove={() => removeFile(f.id)}
                  onRetryUpload={() => {
                    void uploadSingleFile(f.id, f.file).catch((err) => {
                      toast.error(err instanceof Error ? err.message : 'Upload failed');
                    });
                  }}
                />
              ))}
              {editingCartId ? null : files.length ? (
                <div className="flex flex-wrap items-center gap-3">
                  <FileDropzone compact inputRef={fileInput} onFiles={(l) => addFiles(l)} busy={counting} />
                  {counting ? <span className="text-sm text-muted-foreground">Counting pages…</span> : null}
                </div>
              ) : (
                <>
                  <FileDropzone inputRef={fileInput} onFiles={(l) => addFiles(l)} busy={counting} />
                  <p className="text-center text-sm text-muted-foreground">
                    Need a resume or form? <Link href="/templates" className="font-medium text-primary hover:underline">Fill in a template</Link>, then print it here.
                  </p>
                </>
              )}
            </CardContent>
          </Card>

          {/* 3. Shop */}
          {!editingCartId && (
            <Card id="shop-step" className="scroll-mt-24 overflow-hidden">
              <CardHeader className="flex flex-row items-start gap-3 space-y-0">
                {step(3, Boolean(shop))}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <CardTitle>Print shop & pickup location</CardTitle>
                    {shop?.distance !== undefined && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                        <MapPin className="size-3" />
                        {shop.distance.toFixed(1)} km away
                      </span>
                    )}
                  </div>
                  <CardDescription>
                    {shop
                      ? files.length
                        ? `Selected: ${shop.deliveryPoint ? `${shop.deliveryPoint} (${shop.name})` : shop.name} · Instant quote for your documents`
                        : `Selected: ${shop.deliveryPoint ? `${shop.deliveryPoint} (${shop.name})` : shop.name} · Upload documents to calculate total`
                      : 'Finding approved print shops & pickup locations near you…'}
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                {shopFromLink === 'pinned' && shop ? (
                  <div className="mb-3 flex items-center justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-sm">
                    <span className="flex min-w-0 items-center gap-2">
                      <Store className="size-4 shrink-0 text-primary" aria-hidden />
                      <span className="truncate">Printing at <strong>{shop.name}</strong></span>
                    </span>
                    <Button variant="link" size="sm" className="h-auto shrink-0 p-0" onClick={() => setShopFromLink('off')}>
                      Change
                    </Button>
                  </div>
                ) : null}
                {/* Stays mounted while a QR-link shop is shown, so it still prices the order */}
                <div className={cn(shopFromLink === 'pinned' && 'hidden')}>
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
                {shop?.deliveryPoint ? (
                  <div className="mt-3 flex items-center justify-between gap-3 rounded-lg border border-primary/20 bg-primary/5 p-3 text-xs text-foreground">
                    <span className="flex items-center gap-2">
                      <Store className="size-4 text-primary shrink-0" aria-hidden />
                      <span>Free pickup at <strong>{shop.deliveryPoint}</strong> (delivered by {shop.name})</span>
                    </span>
                    <span className="shrink-0 font-medium text-emerald-600 dark:text-emerald-400">Free Pickup</span>
                  </div>
                ) : null}
              </CardContent>
            </Card>
          )}

          {/* 4. Pickup or delivery (only shown when picking up at main shop or ordering home delivery) */}
          {shop && !shop.deliveryPoint && !editingCartId ? (
            <Card>
              <CardHeader className="flex flex-row items-start gap-3 space-y-0">
                {step(4, delivery.type === 'pickup' || deliveryCharge !== null)}
                <div className="flex-1 min-w-0">
                  <CardTitle>Pickup or delivery</CardTitle>
                  <CardDescription>From {shop.name}</CardDescription>
                </div>
              </CardHeader>
              <CardContent>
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
              </CardContent>
            </Card>
          ) : null}

          {/* 5 (or 4 for pickup point): Apple-style Day & Time-Slot Scheduler */}
          {shop && delivery.type === 'pickup' && !editingCartId ? (
            <Card>
              <CardHeader className="flex flex-row items-start gap-3 space-y-0">
                {step(shop.deliveryPoint ? 4 : 5, Boolean(scheduledSlot))}
                <div className="flex-1 min-w-0">
                  <CardTitle>Schedule pickup</CardTitle>
                  <CardDescription>
                    {shop.deliveryPoint
                      ? `Choose a date & time slot at ${shop.deliveryPoint}`
                      : `Choose a date & time slot at ${shop.name}`}
                  </CardDescription>
                </div>
              </CardHeader>
              <CardContent>
                <SchedulePicker
                  partnerId={shop.id}
                  target={shop.deliveryPoint ? 'pickup_point' : 'store'}
                  pickupPoint={shop.deliveryPoint}
                  locationLabel={shop.deliveryPoint || shop.name}
                  value={scheduledSlot}
                  onChange={setScheduledSlot}
                />
              </CardContent>
            </Card>
          ) : null}
        </div>

        {/* Summary */}
        <aside className="lg:sticky lg:top-24 lg:self-start">
          <Card>
            <CardHeader><CardTitle>Summary</CardTitle></CardHeader>
            <CardContent className="space-y-4 text-sm">
              {files.length ? (
                <ul className="space-y-2.5">
                  {files.map((f) => {
                    const { base, ext } = splitFileName(f.file.name);
                    return (
                      <li key={f.id} className="flex items-start gap-2.5 min-w-0">
                        <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate font-medium text-foreground text-xs sm:text-sm" title={f.file.name}>
                              {base}
                            </span>
                            {ext && (
                              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[9px] font-semibold uppercase text-muted-foreground">
                                {ext}
                              </span>
                            )}
                          </div>
                          <span className="text-xs text-muted-foreground block truncate">
                            {f.pages} {f.pages === 1 ? 'page' : 'pages'}{f.estimatedPages ? ' (est)' : ''} · {describeOptions(f)}
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <div className="rounded-lg border border-dashed p-4 text-center text-xs text-muted-foreground">
                  <FileText className="mx-auto size-5 mb-1 opacity-50" />
                  No documents added yet.
                </div>
              )}

              {!editingCartId ? (
                <>
                  <Separator />
                  <dl className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <dt className="flex items-center gap-1.5 text-muted-foreground shrink-0"><Store className="size-4" aria-hidden />{shop?.deliveryPoint ? 'Pickup' : 'Shop'}</dt>
                      <dd className="truncate text-right font-medium text-xs sm:text-sm">
                        {shop ? (
                          <span title={`${shop.deliveryPoint || shop.name}${shop.distance !== undefined ? ` (${shop.distance.toFixed(1)} km)` : ''}`}>
                            {shop.deliveryPoint ? (
                              <>
                                <span className="font-semibold text-foreground">{shop.deliveryPoint}</span>
                                <span className="text-[11px] text-muted-foreground block">via {shop.name}</span>
                              </>
                            ) : (
                              shop.name
                            )}
                            {shop.distance !== undefined && (
                              <span className="text-xs text-muted-foreground ml-1">({shop.distance.toFixed(1)} km)</span>
                            )}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground flex items-center gap-1 justify-end">
                            <Loader2 className="size-3 animate-spin" /> Locating nearest…
                          </span>
                        )}
                      </dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="text-muted-foreground">Printing</dt>
                      <dd className="tabular-nums font-medium">
                        {printingPrice !== null ? rupees(printingPrice) : files.length === 0 ? <span className="text-xs text-muted-foreground font-normal">Add document</span> : <span className="text-xs text-muted-foreground font-normal">Calculating…</span>}
                      </dd>
                    </div>
                    <div className="flex justify-between items-center">
                      <dt className="flex items-center gap-1.5 text-muted-foreground"><Truck className="size-4" aria-hidden />{delivery.type === 'delivery' ? 'Delivery' : 'Pickup'}</dt>
                      <dd className="tabular-nums">{delivery.type === 'pickup' ? 'Free' : deliveryCharge === null ? 'Choose' : rupees(deliveryCharge)}</dd>
                    </div>
                    {delivery.type === 'pickup' && scheduledSlot ? (
                      <div className="flex justify-between items-start gap-2">
                        <dt className="flex items-center gap-1.5 text-muted-foreground shrink-0"><CalendarClock className="size-4" aria-hidden />Schedule</dt>
                        <dd className="text-right text-xs font-medium text-foreground">
                          <span>{new Date(`${scheduledSlot.date}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}</span>
                          <span className="block text-[11px] text-muted-foreground">{scheduledSlot.label}</span>
                        </dd>
                      </div>
                    ) : null}
                    {sums && (!usingCod || shownFee > 0) ? (
                      <div className="flex justify-between">
                        <dt className="text-muted-foreground">{usingCod ? 'Cash handling fee' : 'Processing fee (3%)'}</dt>
                        <dd className="tabular-nums">{rupees(shownFee)}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {delivery.type === 'pickup' && shop ? (
                    <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
                      <p className="text-xs font-medium text-foreground">Payment method</p>
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          type="button"
                          onClick={() => setPaymentMethod('online')}
                          className={cn(
                            'rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                            paymentMethod === 'online' ? 'border-primary bg-primary/10 font-medium text-foreground' : 'bg-background text-muted-foreground hover:bg-muted/50'
                          )}
                        >
                          <div className="flex items-center gap-1.5">
                            <Lock className="size-3.5 text-primary" aria-hidden />
                            <span>Razorpay</span>
                          </div>
                          <span className="mt-0.5 block text-[10px] text-muted-foreground">UPI · Cards · NetBanking</span>
                        </button>
                        <button
                          type="button"
                          disabled={!codInfo?.eligible}
                          onClick={() => codInfo?.eligible && setPaymentMethod('cod')}
                          className={cn(
                            'rounded-md border px-2.5 py-2 text-left text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                            usingCod ? 'border-primary bg-primary/10 font-medium text-foreground' : 'bg-background text-muted-foreground hover:bg-muted/50'
                          )}
                        >
                          <div className="flex items-center gap-1.5">
                            <Banknote className="size-3.5 text-primary" aria-hidden />
                            <span>Cash on Pickup</span>
                          </div>
                          <span className="mt-0.5 block text-[10px] text-muted-foreground">
                            {codInfo?.eligible ? (codInfo.cashFee > 0 ? `+${rupees(codInfo.cashFee)} cash fee` : 'Approved in chat') : 'Unavailable'}
                          </span>
                        </button>
                      </div>
                      {codInfo && !codInfo.eligible && codInfo.reason ? (
                        <p className="text-[11px] text-muted-foreground">{codInfo.reason}</p>
                      ) : usingCod ? (
                        <p className="text-[11px] text-muted-foreground">
                          Shop approves in chat before printing. Pay cash at the counter when collecting; the shop confirms it.
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <Separator />
                  <div className="flex items-baseline justify-between">
                    <span className="font-medium">Total</span>
                    {shownTotal !== null ? (
                      <span className="text-2xl font-semibold tabular-nums">{rupees(shownTotal)}</span>
                    ) : (
                      <span className="text-sm text-muted-foreground">
                        {files.length ? (shop ? 'Calculating…' : 'Choose a shop') : 'Add document to calculate'}
                      </span>
                    )}
                  </div>

                  <div className="hidden space-y-2 lg:block">
                    <Button size="lg" className="w-full" onClick={pay} disabled={paying || (isAuthenticated && Boolean(problem))}>
                      {paying ? <Loader2 className="animate-spin" /> : <Lock />}{payLabel}
                    </Button>
                    {isAuthenticated && problem ? <p className="text-center text-xs text-muted-foreground">{problem}</p> : null}
                    {files.length ? (
                      <Button variant="outline" className="w-full" onClick={addAllToCart} disabled={addingToCart || paying}>
                        {addingToCart ? <Loader2 className="animate-spin" /> : <ShoppingCart />}Save to cart for later
                      </Button>
                    ) : null}
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  <Button className="w-full" onClick={saveCartEdit} disabled={!files.length}>Save changes</Button>
                  <Button variant="outline" className="w-full" asChild><Link href="/cart">Cancel</Link></Button>
                </div>
              )}

              {isAnyUploading ? (
                <div className="rounded-lg border bg-muted/40 p-2.5 text-xs text-muted-foreground flex items-center gap-2" role="status">
                  <div className="size-2 rounded-full bg-primary animate-ping shrink-0" />
                  <span className="truncate">Uploading documents in background…</span>
                </div>
              ) : null}

              <p className="text-xs text-muted-foreground">
                {usingCod
                  ? 'Cash on Pickup: confirm your order in chat with the shop, then pay cash at the counter when you collect. The shop confirms your payment.'
                  : 'The price is confirmed before you pay. Online payments are processed by Razorpay; the shop is paid when your order is printed.'}
              </p>
            </CardContent>
          </Card>
        </aside>
      </div>

      {/* Mobile pay bar */}
      {!editingCartId && files.length ? (
        <div className="fixed inset-x-0 bottom-0 z-40 border-t bg-background/95 p-3 backdrop-blur lg:hidden" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom))' }}>
          <div className="mx-auto flex max-w-6xl items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-xs text-muted-foreground">{problem && isAuthenticated ? problem : 'Total'}</p>
              <p className="text-lg font-semibold tabular-nums">{shownTotal !== null ? rupees(shownTotal) : <span className="text-sm font-normal text-muted-foreground">Choose a shop</span>}</p>
            </div>
            <Button variant="outline" size="icon" onClick={addAllToCart} disabled={addingToCart || paying} aria-label="Save to cart for later"><ShoppingCart /></Button>
            <Button onClick={pay} disabled={paying || (isAuthenticated && Boolean(problem))}>{paying ? <Loader2 className="animate-spin" /> : null}{payLabel}</Button>
          </div>
        </div>
      ) : null}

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
          {photoOpen && <PhotoSheetBuilder onReady={addPhotoSheet} onCancel={() => setPhotoOpen(false)} initialProduct={photoChoice.product} products={photoChoice.products} />}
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
